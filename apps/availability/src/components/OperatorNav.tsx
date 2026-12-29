"use client";

import { Fragment, useEffect, useState, type ReactNode } from "react";
import { signOut } from "next-auth/react";

// One shared sidebar for every operator page — same structure everywhere (as the
// Dashboard): the workflow-grouped rail, an optional footer slot (the Dashboard
// drops its Google Drive status here), and Sign out pinned at the bottom.
// Grouped Operations / Finance / Reporting / Settings — existing pages only
// (no dead links; Expenses / PEAK Sync / Logs pages join their groups when built).
// `upsell` items show only to someone /api/upsell/settings-visible says may open them: ADMIN,
// OPERATOR or ACCOUNTANT, and only while UPSELL_ENABLED is on.
const GROUPS: { label?: string; items: { key: string; label: string; href: string; adminOnly?: boolean; upsell?: boolean }[] }[] = [
  {
    items: [
      { key: "dashboard", label: "Dashboard", href: "/dashboard" },
      { key: "today", label: "Today & tomorrow", href: "/today" },
      { key: "process", label: "Job process", href: "/process" },
    ],
  },
  {
    label: "Operations",
    items: [
      { key: "bookings", label: "Bookings", href: "/bookings" },
      { key: "board", label: "Availability board", href: "/board" },
      { key: "jobs", label: "Jobs", href: "/jobs" },
      { key: "job-order", label: "Job order", href: "/job-order" },
      { key: "guides", label: "Guides", href: "/guides" },
      { key: "tours", label: "Tours", href: "/tours" },
      { key: "blocked-slots", label: "Block slots", href: "/blocked-slots" },
      { key: "calendar-sync", label: "Calendar sync", href: "/calendar-sync" },
      { key: "restore-bookings", label: "Restore archived bookings", href: "/admin/restore-bookings", adminOnly: true },
      { key: "create-job-sheets", label: "Create job sheets", href: "/admin/create-job-sheets", adminOnly: true },
      { key: "organize-drive", label: "Drive folders by job", href: "/admin/organize-drive", adminOnly: true },
    ],
  },
  {
    label: "Finance",
    items: [
      { key: "payments", label: "Payments", href: "/payments" },
      { key: "expense-review", label: "Guide expenses to review", href: "/expense-review" },
      { key: "payment-batches", label: "Payment batches", href: "/payment-batches" },
      { key: "payment-slips", label: "Payment slips", href: "/payment-slips" },
      { key: "bank-transfers", label: "Bank transfers", href: "/bank-transfers" },
      { key: "upsell-cash", label: "Extras cash", href: "/upsell-cash", upsell: true },
    ],
  },
  {
    label: "Accounting",
    items: [
      { key: "peak-sync", label: "PEAK sync", href: "/peak-sync" },
      { key: "accounting-logs", label: "Accounting logs", href: "/accounting-logs" },
      { key: "certificates", label: "Certificates to issue", href: "/admin/certificates", adminOnly: true },
    ],
  },
  {
    label: "Reporting",
    items: [
      { key: "reports", label: "Reports", href: "/reports" },
      { key: "tour-log", label: "Tour log", href: "/tour-log" },
    ],
  },
  {
    label: "Settings",
    items: [
      { key: "accounts", label: "Accounts", href: "/admin" },
      { key: "upsell-products", label: "Upsell products", href: "/admin/upsell-products", upsell: true },
    ],
  },
];

export function OperatorNav({ active, children }: { active?: string; children?: ReactNode }) {
  // Pending sign-ups badge on Accounts — self-fetched so any page can drop in
  // the sidebar without threading the count through props.
  const [pending, setPending] = useState(0);
  useEffect(() => {
    let ok = true;
    fetch("/api/admin/pending-count", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (ok && j && typeof j.count === "number") setPending(j.count); })
      .catch(() => {});
    return () => { ok = false; };
  }, []);

  // Admin-only pages are left out of an operator's menu (their pages refuse them anyway).
  const [admin, setAdmin] = useState(false);
  useEffect(() => {
    let ok = true;
    fetch("/api/auth/session", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((j) => { if (ok) setAdmin(j?.user?.role === "ADMIN"); }).catch(() => {});
    return () => { ok = false; };
  }, []);

  const [upsell, setUpsell] = useState(false);
  useEffect(() => {
    let ok = true;
    fetch("/api/upsell/settings-visible", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((j) => { if (ok) setUpsell(j?.visible === true); }).catch(() => {});
    return () => { ok = false; };
  }, []);

  return (
    <div className="op-side">
      <nav className="op-nav" aria-label="Sections">
        <a href="/" className="op-brand" title="Home">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/folkpaths-logo.svg" alt="Folkpaths" width={132} height={25} />
          <span>Operations</span>
        </a>
        {GROUPS.map((g, gi) => (
          <Fragment key={gi}>
            {g.label && <span className="op-nav-group">{g.label}</span>}
            {g.items.filter((s) => (!s.adminOnly || admin) && (!s.upsell || upsell)).map((s) => (
              <a
                key={s.key}
                href={s.href}
                className={`op-nav-link${active === s.key ? " active" : ""}`}
                aria-current={active === s.key ? "page" : undefined}
              >
                {s.label}
                {s.key === "accounts" && pending > 0 && <span className="navbadge op-nav-badge">{pending}</span>}
              </a>
            ))}
          </Fragment>
        ))}
      </nav>
      {children}
      <button
        type="button"
        className="btn sm ghost op-signout"
        onClick={async () => { await fetch("/api/session/logout", { method: "POST" }); signOut({ callbackUrl: "/start" }); }}
      >
        Sign out
      </button>
    </div>
  );
}

export default OperatorNav;
