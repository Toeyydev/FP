import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { sendEmail } from "@/lib/email";
import { callerKey, rateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

// PUBLIC: the B2B enquiry form on folkpaths.com/partnerships. It writes nothing to the
// database; the email to the office IS the record, so success is only answered once
// the mail server has accepted it.
const OFFICE = "admin@folkpaths.com";
const ORIGINS = new Set([
  "https://folkpaths.com",
  "https://www.folkpaths.com",
  "https://redesign-preview.folkpaths-travel.pages.dev",
]);
const COUNTRIES = ["United Kingdom", "Ireland", "France", "Germany", "Italy", "Netherlands", "Spain", "Other"] as const;

// One line: anything that could start a new header or fake a field is flattened.
const line = (max: number) => z.string().trim().max(max).transform((v) => v.replace(/[\u0000-\u001f\u007f]+/g, " "));

const Enquiry = z.object({
  company: line(150).pipe(z.string().min(1)),
  website: line(250).pipe(z.string().regex(/^\S+\.\S{2,}$/)),
  country: z.enum(COUNTRIES),
  email: z.string().trim().max(254).email(),
  requirements: z.string().trim().min(1).max(4000),
  utm_source: line(100).optional(),
  utm_medium: line(100).optional(),
  utm_campaign: line(150).optional(),
  utm_content: line(150).optional(),
  // Honeypot: hidden on the page, so only a script fills it in.
  fax: z.string().max(500).optional(),
});

function headers(origin: string | null): Record<string, string> {
  const base = { "Cache-Control": "no-store", Vary: "Origin" };
  if (!origin || !ORIGINS.has(origin)) return base;
  return {
    ...base,
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };
}

export function OPTIONS(req: NextRequest) {
  return new NextResponse(null, { status: 204, headers: headers(req.headers.get("origin")) });
}

export async function POST(req: NextRequest) {
  const origin = req.headers.get("origin");
  const h = headers(origin);
  const fail = (status: number, error: string) => NextResponse.json({ error }, { status, headers: h });

  if (!origin || !ORIGINS.has(origin)) return fail(403, "FORBIDDEN");
  if (!(req.headers.get("content-type") || "").includes("application/json")) return fail(415, "INVALID");
  if (!rateLimit(callerKey(req.headers, "partner-enquiry"), 5, 10 * 60_000).ok) return fail(429, "BUSY");

  const raw = await req.text();
  if (raw.length > 20_000) return fail(413, "INVALID");
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return fail(400, "INVALID");
  }
  const parsed = Enquiry.safeParse(data);
  if (!parsed.success) return fail(422, "INVALID");
  const e = parsed.data;

  // A filled honeypot is answered like any failure, so a browser that autofills it
  // still shows the visitor the email address to write to.
  if (e.fax) return fail(422, "INVALID");

  const ad = [e.utm_source, e.utm_medium, e.utm_campaign, e.utm_content].filter(Boolean).join(" / ");
  const { sent } = await sendEmail({
    to: OFFICE,
    replyTo: e.email,
    subject: `[B2B enquiry] ${e.company} (${e.country})`,
    text: [
      "New partnership enquiry from folkpaths.com/partnerships",
      "",
      `Company: ${e.company}`,
      `Website: ${e.website}`,
      `Country: ${e.country}`,
      `Email: ${e.email}`,
      `Came from: ${ad || "not from a tagged link"}`,
      "",
      "Requirements:",
      e.requirements,
    ].join("\n"),
  });
  if (!sent) return fail(502, "NOT_SENT");
  return NextResponse.json({ ok: true }, { headers: h });
}
