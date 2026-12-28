import type { NextAuthConfig } from "next-auth";
import { returnTarget } from "@/lib/auth-redirect";
import { canonicalHostFor } from "@/lib/retired-hosts";
import { PUBLIC_HOST } from "@/lib/site";
import { NextResponse } from "next/server";

const ACCESS_TTL_SEC = 8 * 60 * 60; // keep in sync with lib/sessionTokens (edge can't import it — pulls prisma)
const REFRESH_COOKIE = "folkpath_rt";

// Edge-safe base config (NO database / Node-only imports here). Used by the
// middleware. Providers that touch the DB are added in auth.ts.
export const authConfig = {
  // Use the browser's Host header (ops.folkpaths.com) for redirects/cookies,
  // not the Railway upstream hostname baked into AUTH_URL.
  trustHost: true,
  session: { strategy: "jwt", maxAge: ACCESS_TTL_SEC },
  jwt: { maxAge: ACCESS_TTL_SEC },
  pages: { signIn: "/start" },
  providers: [],
  callbacks: {
    // Gate every route except the pre-login entry, sign-in, and provisioning flows.
    authorized({ auth, request }) {
      // A retired domain lands on the live one before anything else is decided —
      // public pages included, or a guide could sign in on the old host and end up
      // with a session tied to the very origin we are emptying out. Webhooks from
      // LINE/Bokun and the cron are the exception (lib/retired-hosts). Temporary
      // (307) on purpose: a permanent redirect sticks in browser caches long after
      // we might want the old host back for something.
      const moved = canonicalHostFor(request.headers.get("x-forwarded-host") || request.headers.get("host"), PUBLIC_HOST, request.nextUrl.pathname);
      if (moved) {
        const movedTo = new URL(request.url);
        movedTo.protocol = "https:";
        movedTo.host = moved; // assigning a bare hostname drops any port with it
        return NextResponse.redirect(movedTo, 307);
      }
      const p = request.nextUrl.pathname;
      const isPublic =
        p === "/start" || p.startsWith("/signin") || p.startsWith("/claim") || p.startsWith("/request") ||
        p.startsWith("/forgot") || p.startsWith("/reset") ||
        p.startsWith("/api/auth") || p.startsWith("/api/claim") || p.startsWith("/api/request") ||
        p.startsWith("/api/session") || p.startsWith("/api/password") || p.startsWith("/api/version") ||
        p === "/api/line/webhook" || p === "/api/offers/sweep" || p === "/api/bokun/webhook" || p === "/api/push/health" || p === "/api/email/health" || p === "/api/google/health" ||
        p.startsWith("/api/passkey") || p.startsWith("/api/offers/respond") ||
        // The guest QR for a walk-in seat (lib/upsell/walk-in-qr): a guest has no account. Every
        // route under it answers 404 while UPSELL_WALKIN_QR_ENABLED is off and checks its own token.
        p.startsWith("/w/") || p.startsWith("/api/public/walk-in/") ||
        // The enquiry form on folkpaths.com/partnerships: a travel business has no account.
        // The route checks the calling site, limits repeats and only ever emails the office.
        p === "/api/public/partner-enquiry" ||
        // FolkOPS Mobile sends a bearer token, not a cookie. Every /api/mobile route
        // checks that token itself (lib/mobile-auth) and answers 401 without one.
        p.startsWith("/api/mobile/");
      if (isPublic) return true;
      if (auth?.user) {
        // Accountant is a finance-only role: confine page navigation to the money
        // screens (APIs enforce their own per-action role checks).
        const role = (auth.user as { role?: string }).role;
        if (role === "ACCOUNTANT" && !p.startsWith("/api") &&
            !(p.startsWith("/payments") || p.startsWith("/tour-log") || p.startsWith("/job-sheet") ||
              // Upsell products: read only for the accountant (the page and its API refuse edits).
              p === "/admin/upsell-products" || p.startsWith("/admin/upsell-products/"))) {
          const h = request.headers.get("x-forwarded-host") || request.headers.get("host") || request.nextUrl.host;
          const pr = request.headers.get("x-forwarded-proto") || request.nextUrl.protocol.replace(":", "") || "https";
          return NextResponse.redirect(new URL("/payments", `${pr}://${h}`));
        }
        return true;
      }

      // Build redirects from the REAL public host (the browser's Host header), so
      // the user is never bounced onto the Railway upstream hostname / AUTH_URL —
      // they stay on whatever domain they're using (e.g. ops.folkpaths.com).
      const host = request.headers.get("x-forwarded-host") || request.headers.get("host") || request.nextUrl.host;
      const proto = request.headers.get("x-forwarded-proto") || (request.nextUrl.protocol.replace(":", "")) || "https";
      const base = `${proto}://${host}`;

      // No valid access session, but a "remember me" refresh token is present:
      // bounce through the refresh route to silently re-mint the access session.
      // Pass the real host (Node routes only see Railway's internal host) so the
      // re-minted Secure cookie + redirect stay on this domain (no redirect loop).
      // Carry the query string too, or every deep link into a filtered view
      // (e.g. /bookings?date=…) comes back as a bare page and looks like the
      // link did nothing.
      const target = returnTarget(p, request.nextUrl.search);
      const isApi = p.startsWith("/api/");
      // The silent re-mint only serves a GET: /api/session/refresh exports GET only,
      // and a 307 preserves the method, so bouncing a PUT there lands on 405 and
      // refreshes nothing. Pages keep bouncing on any method, exactly as before.
      if (request.cookies.get(REFRESH_COOKIE) && (!isApi || request.method === "GET")) {
        return NextResponse.redirect(new URL(`/api/session/refresh?next=${encodeURIComponent(target)}&h=${encodeURIComponent(host)}`, base));
      }
      // An API request gets a status code, not a login page. fetch() follows the
      // redirect by default and /start answers 200, so redirecting an expired API
      // call read as a SUCCESS at every client site that checks res.ok, and as a
      // JSON parse error at the ones that do not — a save that silently did nothing.
      if (isApi) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
      // Otherwise send them to sign in — on the same domain.
      return NextResponse.redirect(new URL(`/start?callbackUrl=${encodeURIComponent(target)}`, base));
    },
    jwt({ token, user }) {
      if (user) {
        const u = user as { role?: string; guideId?: string | null; name?: string | null };
        (token as Record<string, unknown>).role = u.role;
        (token as Record<string, unknown>).guideId = u.guideId ?? null;
        (token as Record<string, unknown>).displayName = u.name ?? null;
      }
      return token;
    },
    session({ session, token }) {
      const t = token as Record<string, unknown>;
      const su = session.user as unknown as Record<string, unknown>;
      su.id = token.sub;
      su.role = t.role;
      su.guideId = t.guideId;
      su.displayName = t.displayName;
      return session;
    },
  },
} satisfies NextAuthConfig;
