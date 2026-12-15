import { readFileSync } from "node:fs";
import fc from "fast-check";
import { expect, it, vi } from "vitest";
import { sendMagicLink } from "@/app/admin/login/actions";

const auth = vi.hoisted(() => ({ site: "", signInWithOtp: vi.fn(async () => ({ error: null })) }));
vi.mock("@/lib/env", () => ({ env: () => ({ NEXT_PUBLIC_APP_URL: auth.site }) }));
vi.mock("@/lib/supabase/server", () => ({ serverClient: async () => ({ auth }) }));
vi.mock("@/lib/limiter", () => ({ rateLimit: async () => ({ ok: true }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

it("sends login links only to a configured callback across deployed and local origins", async () => {
  // Both fields in [auth] use one-line JSON-compatible TOML values.
  const lines = readFileSync("supabase/config.toml", "utf8").split("[auth]")[1].split("\n");
  const setting = (key: string) => JSON.parse(lines.find((s) => s.startsWith(key + " = "))!.slice(key.length + 3));
  const site = setting("site_url");
  const allowed: string[] = setting("additional_redirect_urls");
  expect(new URL(site).protocol).toBe("https:");
  for (const origin of [site, "http://localhost:3000", "http://localhost:3006"]) {
    auth.site = origin;
    const callback = origin + "/admin/auth/callback";
    expect(allowed).toContain(callback);
    await fc.assert(fc.asyncProperty(fc.emailAddress(), async (email) => {
      const form = new FormData();
      form.set("email", " " + email + " ");
      form.set("next", "https://example.invalid/");
      await expect(sendMagicLink(form)).rejects.toMatchObject({ digest: expect.stringContaining("/admin/login?sent=1") });
      expect(auth.signInWithOtp).toHaveBeenLastCalledWith({ email, options: { emailRedirectTo: callback } });
    }), { numRuns: 10 });
  }
});
