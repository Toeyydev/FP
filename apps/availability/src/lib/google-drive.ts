import { googleEnabled, googleAccessToken } from "@/lib/google-calendar";
import { prisma } from "@/lib/db";
import { decrypt } from "@/lib/crypto";

// Save documents to Google Drive using the SAME OAuth connection as Calendar
// (a per-user refresh token with the drive.file scope). Files are owned by the
// connected Google account (e.g. admin@folkpaths.com). No service account, so no
// org-policy/key hurdles. Drive is "available" whenever Google OAuth is configured.
export const googleDriveEnabled = googleEnabled;

// Every job sheet and e-slip belongs in ONE place — the Folkpaths company Drive —
// no matter which operator is signed in. Resolve that single account's refresh
// token here so all Drive saves land in the same Drive. Resolution order:
//   1. the account pinned by FOLKPATHS_DRIVE_EMAIL (the canonical company Drive),
//   2. the acting operator's OWN connection (preserves the behaviour that worked
//      before centralising — never a regression),
//   3. the earliest connection (typically the owner's Folkpaths account).
// Returns null only when no Google account is connected at all.
export async function folkpathsDriveToken(actingUserId?: string): Promise<string | null> {
  const want = process.env.FOLKPATHS_DRIVE_EMAIL?.trim().toLowerCase();
  const conns = await prisma.googleCalendar.findMany({ orderBy: { connectedAt: "asc" } }).catch(() => []);
  if (!conns.length) return null;
  const chosen =
    (want && conns.find((c) => c.email?.toLowerCase() === want)) ||
    (actingUserId && conns.find((c) => c.userId === actingUserId)) ||
    conns[0];
  return chosen.refreshToken ? decrypt(chosen.refreshToken) : null;
}

// The company Shared Drive these files live in (Google Drive → Shared drives, owned
// by the organisation rather than one person). Set FOLKPATHS_SHARED_DRIVE_ID to the id
// in the shared drive's URL (drive.google.com/drive/folders/<id>); the connected
// account (admin@folkpaths.com) must be a Content manager or Manager of it, since
// re-saves trash the copy they replace. Unset: the connected account's My Drive, as
// before. Files already saved keep their ids and links either way.
export const SHARED_DRIVE_ID = (process.env.FOLKPATHS_SHARED_DRIVE_ID || "").trim();
// Every call must say it understands shared drives, or Drive answers 404 for their files.
export const ALL_DRIVES = "supportsAllDrives=true";
// Searches look inside the shared drive when there is one, otherwise in My Drive.
const searchScope = (drive?: string) => (drive ? `&corpora=drive&driveId=${encodeURIComponent(drive)}&includeItemsFromAllDrives=true&${ALL_DRIVES}` : "&spaces=drive");

// Certificates and signature images go to a second Shared Drive of their own (FOLKPATHS_PRIVATE_DRIVE_ID),
// never the one above: anyone made a member of a shared drive can open everything in it, and
// no folder can take that away. These files are admin-only, and the check before filing
// (certificates/access) refuses a place with any other member. Set the id only after the
// "Folkpaths Finance" folder has been moved there: a file is found by this one location.
// Unset: the connected account's My Drive, as before.
export const privateDriveId = () => (process.env.FOLKPATHS_PRIVATE_DRIVE_ID || "").trim() || undefined;
export const privateDriveScope = () => searchScope(privateDriveId());

// The switch-over month, "YYYY-MM" (FOLKPATHS_SHARED_DRIVE_FROM, e.g. 2026-11). A month's
// documents live in ONE place, so a month closes from one folder: folders of months
// before it stay in My Drive — even a late October receipt uploaded in November — and
// that month onward goes to the shared drive. Unset: everything goes to the shared drive.
export const SHARED_DRIVE_FROM = (process.env.FOLKPATHS_SHARED_DRIVE_FROM || "").trim();

/** The month a folder path is filed under: "2026-10 October", "2026" / "11 November" or Accounting's "2026" / "11NOV". */
export function folderMonth(folderPath: string[]): string | null {
  for (let i = 0; i < folderPath.length; i++) {
    const m = folderPath[i].match(/^(\d{4})-(\d{2})(\b|$)/);
    if (m) return `${m[1]}-${m[2]}`;
    const y = folderPath[i].match(/^(\d{4})$/);
    const mm = folderPath[i + 1]?.match(/^(\d{2})(?:[A-Z]{3}$| [A-Z])/);
    if (y && mm) return `${y[1]}-${mm[1]}`;
  }
  return null;
}

const bangkokMonth = (now: Date) => new Date(now.getTime() + 7 * 3600_000).toISOString().slice(0, 7);

/** The shared drive this path belongs in, or undefined for My Drive. A path with no month
 *  in it (e.g. unmatched e-slips) goes by the month it is saved in. */
export function sharedDriveFor(folderPath: string[], now = new Date()): string | undefined {
  if (!SHARED_DRIVE_ID) return undefined;
  if (!SHARED_DRIVE_FROM) return SHARED_DRIVE_ID;
  const month = folderMonth(folderPath) ?? bangkokMonth(now);
  return month >= SHARED_DRIVE_FROM ? SHARED_DRIVE_ID : undefined;
}

// Accounting / partner accounts that must be able to SEE every job sheet + e-slip.
// Comma-separated in FOLKPATHS_DRIVE_SHARE (e.g. "account@folkpaths.com"). They get
// reader access to the TOP-LEVEL company folders, so all files inside are visible.
const SHARE_EMAILS = (process.env.FOLKPATHS_DRIVE_SHARE || "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
const sharedFolders = new Set<string>(); // per-process cache — share each folder once

async function shareFolderWith(token: string, folderId: string): Promise<void> {
  for (const email of SHARE_EMAILS) {
    const cacheKey = `${folderId}:${email}`;
    if (sharedFolders.has(cacheKey)) continue;
    try {
      const r = await fetch(`https://www.googleapis.com/drive/v3/files/${folderId}/permissions?sendNotificationEmail=false&fields=id&${ALL_DRIVES}`, {
        method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ role: "reader", type: "user", emailAddress: email }),
      });
      if (r.ok) sharedFolders.add(cacheKey); // only cache on success, so a failure retries next save
    } catch { /* best-effort */ }
  }
}

async function findFolder(token: string, name: string, parentId: string | undefined, drive: string | undefined): Promise<string | null> {
  const safe = name.replace(/'/g, "\\'");
  const q = [`name = '${safe}'`, "mimeType = 'application/vnd.google-apps.folder'", "trashed = false"];
  if (parentId) q.push(`'${parentId}' in parents`);
  const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q.join(" and "))}&fields=files(id)${searchScope(drive)}`;
  const r = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
  const j = (await r.json().catch(() => ({}))) as { files?: { id?: string }[] };
  return j.files?.[0]?.id ?? null;
}

// Find a folder this app created (drive.file scope) by name under an optional
// parent, creating it if missing. Top-level company folders are shared with the
// accounting account(s) so they can see all job sheets + e-slips.
async function findOrCreateFolder(token: string, name: string, parentId: string | undefined, drive: string | undefined): Promise<string> {
  const topLevel = !parentId;
  // A top-level company folder sits at the root of the shared drive (whose id is its own root).
  parentId = parentId || drive || undefined;
  const found = await findFolder(token, name, parentId, drive);
  let id: string;
  if (found) id = found;
  else {
    const cr = await fetch(`https://www.googleapis.com/drive/v3/files?fields=id&${ALL_DRIVES}`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ name, mimeType: "application/vnd.google-apps.folder", parents: parentId ? [parentId] : undefined }),
    });
    const cj = (await cr.json().catch(() => ({}))) as { id?: string };
    if (!cr.ok || !cj.id) throw new Error(`drive-folder ${cr.status}: ${JSON.stringify(cj).slice(0, 160)}`);
    id = cj.id;
  }
  // Give the accounting account(s) reader access to the top-level company folders
  // ("Folkpaths Job Sheets" / "Folkpaths E-slips"), so every file inside is visible.
  if (topLevel && SHARE_EMAILS.length) await shareFolderWith(token, id);
  return id;
}

// Upload HTML, converting it to a native Google Doc, into the nested folderPath
// of the connected account's Drive. Returns the file id + a shareable link.
export async function saveHtmlToDrive(opts: { refreshToken: string; name: string; html: string; folderPath: string[]; clearParentCopy?: boolean }): Promise<{ id: string; link: string }> {
  const token = await googleAccessToken(opts.refreshToken);
  if (!token) throw new Error("drive-auth: could not refresh Google token (reconnect needed)");
  let parent: string | undefined;
  let above: string | undefined;
  const drive = sharedDriveFor(opts.folderPath);
  for (const seg of opts.folderPath) { above = parent; parent = await findOrCreateFolder(token, seg, parent, drive); }
  // Resave should replace, not pile up: trash any existing same-named copies first.
  for (const d of await findFilesInFolder(token, opts.name, parent, drive)) await trashFile(token, d);
  const meta = { name: opts.name, mimeType: "application/vnd.google-apps.document", parents: parent ? [parent] : undefined };
  const boundary = `folkpaths-${Math.random().toString(36).slice(2)}`;
  const body =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n` +
    `--${boundary}\r\nContent-Type: text/html; charset=UTF-8\r\n\r\n${opts.html}\r\n--${boundary}--`;
  const r = await fetch(`https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink&${ALL_DRIVES}`, {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": `multipart/related; boundary=${boundary}` }, body,
  });
  const j = (await r.json().catch(() => ({}))) as { id?: string; webViewLink?: string };
  if (!r.ok || !j.id) throw new Error(`drive-upload ${r.status}: ${JSON.stringify(j).slice(0, 160)}`);
  if (opts.clearParentCopy) await trashParentCopies(token, opts.name, above, drive);
  return { id: j.id, link: j.webViewLink ?? `https://docs.google.com/document/d/${j.id}/edit` };
}


// Upload raw bytes (e.g. a PDF rendered in the browser) to the connected account's
// Drive without any conversion. `base64` is the file content base64-encoded.
// Find an existing file (any type) by exact name in a folder, so a re-save can
// replace it instead of creating a duplicate. drive.file scope sees app-created files.
async function findFilesInFolder(token: string, name: string, parentId: string | undefined, drive: string | undefined): Promise<string[]> {
  const safe = name.replace(/'/g, "\\'");
  const q = [`name = '${safe}'`, "mimeType != 'application/vnd.google-apps.folder'", "trashed = false"];
  if (parentId) q.push(`'${parentId}' in parents`);
  const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q.join(" and "))}&fields=files(id)${searchScope(drive)}&orderBy=modifiedTime desc`;
  const r = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
  const j = (await r.json().catch(() => ({}))) as { files?: { id: string }[] };
  return (j.files ?? []).map((f) => f.id);
}

async function trashFile(token: string, id: string): Promise<void> {
  await fetch(`https://www.googleapis.com/drive/v3/files/${id}?${ALL_DRIVES}`, {
    method: "PATCH", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ trashed: true }),
  }).catch(() => {});
}

// `clearParentCopy`: a document that used to be filed one folder up (job sheets, in the month
// folder until 2026-12-25). Once the new copy is safely saved, the old same-named one goes to
// the Drive bin, so a job never shows two versions of its sheet. Best-effort.
async function trashParentCopies(token: string, name: string, folderId: string | undefined, drive: string | undefined): Promise<void> {
  if (!folderId) return;
  try { for (const id of await findFilesInFolder(token, name, folderId, drive)) await trashFile(token, id); } catch { /* the saved copy stands */ }
}

export async function saveBufferToDrive(opts: { refreshToken: string; name: string; base64: string; mimeType: string; folderPath: string[]; clearParentCopy?: boolean }): Promise<{ id: string; link: string; folderId?: string | null }> {
  const token = await googleAccessToken(opts.refreshToken);
  if (!token) throw new Error("drive-auth: could not refresh Google token (reconnect needed)");
  let parent: string | undefined;
  let above: string | undefined;
  const drive = sharedDriveFor(opts.folderPath);
  for (const seg of opts.folderPath) { above = parent; parent = await findOrCreateFolder(token, seg, parent, drive); }

  // Replace mode: if same-named file(s) already exist in this folder, update the
  // newest in place (no duplicate, same link) and trash any older duplicates so a
  // re-save always overwrites the one canonical copy.
  const existing = await findFilesInFolder(token, opts.name, parent, drive);
  if (existing.length) {
    const [keep, ...dupes] = existing;
    for (const d of dupes) await trashFile(token, d);
    const ur = await fetch(`https://www.googleapis.com/upload/drive/v3/files/${keep}?uploadType=media&fields=id,webViewLink&${ALL_DRIVES}`, {
      method: "PATCH", headers: { authorization: `Bearer ${token}`, "content-type": opts.mimeType }, body: Buffer.from(opts.base64, "base64"),
    });
    const uj = (await ur.json().catch(() => ({}))) as { id?: string; webViewLink?: string };
    if (ur.ok && uj.id && opts.clearParentCopy) await trashParentCopies(token, opts.name, above, drive);
    if (ur.ok && uj.id) return { id: uj.id, link: uj.webViewLink ?? `https://drive.google.com/file/d/${uj.id}/view`, folderId: parent ?? null };
    // if the update failed, fall through and create a fresh file
  }

  const meta = { name: opts.name, parents: parent ? [parent] : undefined };
  const boundary = `folkpaths-${Math.random().toString(36).slice(2)}`;
  const body =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n` +
    `--${boundary}\r\nContent-Type: ${opts.mimeType}\r\nContent-Transfer-Encoding: base64\r\n\r\n${opts.base64}\r\n--${boundary}--`;
  const r = await fetch(`https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink&${ALL_DRIVES}`, {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": `multipart/related; boundary=${boundary}` }, body,
  });
  // Typed where it is read: under the worker's stricter config an untyped `j`
  // is `unknown`, and the file only escaped that because nothing there imported it.
  const j = (await r.json().catch(() => ({}))) as { id?: string; webViewLink?: string };
  if (!r.ok || !j.id) throw new Error(`drive-upload ${r.status}: ${JSON.stringify(j).slice(0, 160)}`);
  if (opts.clearParentCopy) await trashParentCopies(token, opts.name, above, drive);
  return { id: j.id, link: j.webViewLink ?? `https://drive.google.com/file/d/${j.id}/view`, folderId: parent ?? null };
}

/** Rename a file this app saved (e.g. VOID_ on a withdrawn certificate's job copy). */
export async function renameDriveFile(refreshToken: string, fileId: string, name: string): Promise<void> {
  const token = await googleAccessToken(refreshToken);
  if (!token) throw new Error("drive-auth: could not refresh Google token (reconnect needed)");
  const r = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id&${ALL_DRIVES}`, {
    method: "PATCH", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ name }),
  });
  if (!r.ok) throw new Error(`drive-rename ${r.status}`);
}

/** The Drive file id inside a link this app stored ("…/file/d/<id>/view", "…?id=<id>"). */
export function driveFileIdOf(link: string | null | undefined): string | null {
  const m = (link ?? "").match(/\/(?:file\/)?d\/([A-Za-z0-9_-]{10,})/) ?? (link ?? "").match(/[?&]id=([A-Za-z0-9_-]{10,})/);
  return m ? m[1] : null;
}

/**
 * Read back a file this app saved to Drive (drive.file scope sees only those), as base64.
 * Null when the link is not a Drive file, the token cannot be refreshed, or Drive refuses.
 */
export async function downloadDriveFile(refreshToken: string, link: string): Promise<{ base64: string; mime: string; name: string } | null> {
  const id = driveFileIdOf(link);
  if (!id) return null;
  const token = await googleAccessToken(refreshToken);
  if (!token) return null;
  const meta = await fetch(`https://www.googleapis.com/drive/v3/files/${id}?fields=mimeType,name&${ALL_DRIVES}`, { headers: { authorization: `Bearer ${token}` } }).catch(() => null);
  if (!meta?.ok) return null;
  const m = (await meta.json().catch(() => ({}))) as { mimeType?: string; name?: string };
  const r = await fetch(`https://www.googleapis.com/drive/v3/files/${id}?alt=media&${ALL_DRIVES}`, { headers: { authorization: `Bearer ${token}` } }).catch(() => null);
  if (!r?.ok) return null;
  const buf = Buffer.from(await r.arrayBuffer());
  return { base64: buf.toString("base64"), mime: m.mimeType || "application/octet-stream", name: m.name || id };
}

// ── Filing documents that are already in Drive (lib/drive-organize) ─────────────────────

/** Where a file is: the company shared drive, the connected account's My Drive, or anywhere else. */
export type DrivePlace = "shared" | "my" | "other";
export type FiledDoc = { id: string; name: string; parents: string[]; trashed: boolean; place: DrivePlace };
export type DriveFiler = {
  /** Null when Drive has no such file for this app. */
  get(id: string): Promise<FiledDoc | null>;
  /** The folder at this path; null when it is missing and `create` is false. */
  folder(path: string[], place: "shared" | "my", create: boolean): Promise<string | null>;
  /** The files (not folders) directly in a folder. */
  list(folderId: string): Promise<{ id: string; name: string; modifiedTime?: string }[]>;
  /** Same file, same id and link — only its folder changes. */
  move(id: string, from: string[], to: string): Promise<void>;
  copy(id: string, name: string, to: string): Promise<string>;
};

export function googleDriveFiler(refreshToken: string): DriveFiler {
  const api = "https://www.googleapis.com/drive/v3/files";
  const call = async (url: string, init: { method?: string; body?: string } = {}) => {
    const token = await googleAccessToken(refreshToken);
    if (!token) throw new Error("drive-auth: could not refresh Google token (reconnect needed)");
    return fetch(url, { ...init, headers: { authorization: `Bearer ${token}`, ...(init.body ? { "content-type": "application/json" } : {}) } });
  };
  const driveOf = (place: "shared" | "my") => (place === "shared" ? SHARED_DRIVE_ID : undefined);
  return {
    async get(id) {
      const r = await call(`${api}/${encodeURIComponent(id)}?fields=id,name,parents,trashed,driveId&${ALL_DRIVES}`);
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`drive-read ${r.status}`);
      const j = (await r.json()) as { id: string; name?: string; parents?: string[]; trashed?: boolean; driveId?: string };
      const place: DrivePlace = !j.driveId ? "my" : SHARED_DRIVE_ID && j.driveId === SHARED_DRIVE_ID ? "shared" : "other";
      return { id: j.id, name: j.name ?? "", parents: j.parents ?? [], trashed: !!j.trashed, place };
    },
    async folder(path, place, create) {
      const token = await googleAccessToken(refreshToken);
      if (!token) throw new Error("drive-auth: could not refresh Google token (reconnect needed)");
      const drive = driveOf(place);
      if (place === "shared" && !drive) return null;
      let parent: string | undefined;
      for (const seg of path) {
        const found = await findFolder(token, seg, parent || drive, drive);
        if (!found && !create) return null;
        parent = found ?? await findOrCreateFolder(token, seg, parent, drive);
      }
      return parent ?? null;
    },
    async list(folderId) {
      const out: { id: string; name: string; modifiedTime?: string }[] = [];
      let page = "";
      do {
        const q = `'${folderId}' in parents and mimeType != 'application/vnd.google-apps.folder' and trashed = false`;
        const r = await call(`${api}?q=${encodeURIComponent(q)}&pageSize=1000&fields=nextPageToken,files(id,name,modifiedTime)&includeItemsFromAllDrives=true&${ALL_DRIVES}${page ? `&pageToken=${encodeURIComponent(page)}` : ""}`);
        if (!r.ok) throw new Error(`drive-list ${r.status}`);
        const j = (await r.json()) as { files?: { id: string; name: string; modifiedTime?: string }[]; nextPageToken?: string };
        out.push(...(j.files ?? []));
        page = j.nextPageToken ?? "";
      } while (page);
      return out;
    },
    async move(id, from, to) {
      const r = await call(`${api}/${encodeURIComponent(id)}?addParents=${encodeURIComponent(to)}&removeParents=${encodeURIComponent(from.join(","))}&fields=id&${ALL_DRIVES}`, { method: "PATCH", body: "{}" });
      if (!r.ok) throw new Error(`drive-move ${r.status}`);
    },
    async copy(id, name, to) {
      const r = await call(`${api}/${encodeURIComponent(id)}/copy?fields=id&${ALL_DRIVES}`, { method: "POST", body: JSON.stringify({ name, parents: [to] }) });
      const j = (await r.json().catch(() => ({}))) as { id?: string };
      if (!r.ok || !j.id) throw new Error(`drive-copy ${r.status}`);
      return j.id;
    },
  };
}
