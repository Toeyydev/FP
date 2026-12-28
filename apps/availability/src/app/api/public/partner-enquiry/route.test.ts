import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const sendEmail = vi.fn(async (_opts: unknown) => ({ sent: true }));
vi.mock("@/lib/email", () => ({ sendEmail: (o: unknown) => sendEmail(o) }));

import { OPTIONS, POST } from "./route";
import { __resetRateLimit } from "@/lib/rate-limit";
import { authConfig } from "@/auth.config";

const URL_ = "https://ops.folkpaths.com/api/public/partner-enquiry";
const good = { company: "Example Travel", website: "example.co.uk", country: "United Kingdom", email: "owner@example.co.uk", requirements: "Private tour for 8" };
const post = (body: unknown, origin = "https://folkpaths.com") =>
  POST(new NextRequest(URL_, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body) }));

beforeEach(() => {
  __resetRateLimit();
  sendEmail.mockReset();
  sendEmail.mockResolvedValue({ sent: true });
});

describe("partner enquiry", () => {
  it("is reachable without signing in", async () => {
    expect(await authConfig.callbacks.authorized({ auth: null, request: new NextRequest(URL_, { method: "POST" }) } as never)).toBe(true);
  });

  it("emails the office, with replies going to the sender", async () => {
    const res = await post({ ...good, utm_source: "linkedin" });
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe("https://folkpaths.com");
    expect(sendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: "admin@folkpaths.com", replyTo: "owner@example.co.uk", subject: "[B2B enquiry] Example Travel (United Kingdom)" }));
  });

  it("answers the browser's preflight for the website only", () => {
    const ok = OPTIONS(new NextRequest(URL_, { method: "OPTIONS", headers: { origin: "https://folkpaths.com" } }));
    expect(ok.status).toBe(204);
    expect(ok.headers.get("access-control-allow-origin")).toBe("https://folkpaths.com");
    const other = OPTIONS(new NextRequest(URL_, { method: "OPTIONS", headers: { origin: "https://evil.example" } }));
    expect(other.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("sends nothing for another site, bad fields or a filled honeypot", async () => {
    expect((await post(good, "https://evil.example")).status).toBe(403);
    expect((await post({ ...good, email: "nope" })).status).toBe(422);
    expect((await post({ ...good, fax: "x" })).status).toBe(422);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("does not report success when the mail was not sent", async () => {
    sendEmail.mockResolvedValue({ sent: false });
    expect((await post(good)).status).toBe(502);
  });

  it("keeps a company name on one line in the subject", async () => {
    await post({ ...good, company: "A\r\nBcc: x@y.z" });
    expect((sendEmail.mock.calls[0][0] as { subject: string }).subject).not.toMatch(/[\r\n]/);
  });

  it("limits repeats", async () => {
    for (let i = 0; i < 5; i++) expect((await post(good)).status).toBe(200);
    expect((await post(good)).status).toBe(429);
  });
});
