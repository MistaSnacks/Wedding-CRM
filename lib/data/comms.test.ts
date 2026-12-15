import { createHmac } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/webhooks/resend/route";

const { rpc, config } = vi.hoisted(() => ({
  rpc: vi.fn(), config: { RESEND_WEBHOOK_SECRET: undefined as string | undefined },
}));
vi.mock("@/lib/supabase/admin", () => ({ adminDb: () => ({ rpc }) }));
vi.mock("@/lib/env", () => ({ env: () => config }));

function callback(seconds = 0, valid = true) {
  const timestamp = String(Math.floor(Date.now() / 1000) + seconds);
  const body = JSON.stringify({ type: "email.opened", data: { email_id: "receipt" } });
  const digest = createHmac("sha256", valid ? "test" : "other")
    .update(`event.${timestamp}.${body}`).digest("base64");
  return POST(new Request("https://example.test", {
    method: "POST", body, headers: { "svix-id": "event", "svix-timestamp": timestamp, "svix-signature": "v1," + digest },
  }));
}

beforeEach(() => {
  rpc.mockReset().mockResolvedValue({ error: null });
  config.RESEND_WEBHOOK_SECRET = "whsec_" + Buffer.from("test").toString("base64");
});

it("skips callbacks without reading the body or writing to the database when tracking is off", async () => {
  config.RESEND_WEBHOOK_SECRET = undefined;
  const request = new Request("https://example.test", {
    method: "POST", body: JSON.stringify({ type: "email.bounced", data: { email_id: "receipt" } }),
  });
  const response = await POST(request);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ skipped: "not_configured" });
  expect(request.bodyUsed).toBe(false);
  expect(rpc).not.toHaveBeenCalled();
});

it("rejects unverified and stale events before any database access", async () => {
  expect((await POST(new Request("https://example.test", { method: "POST" }))).status).toBe(401);
  expect((await callback(0,false)).status).toBe(401);
  expect((await callback(-310)).status).toBe(401);
  expect((await callback(310)).status).toBe(401);
  expect(rpc).not.toHaveBeenCalled();
});

it("acknowledges the signed event only after durable receipt", async () => {
  rpc.mockResolvedValueOnce({ error: { message: "offline" } });
  expect((await callback()).status).toBe(503);
  expect((await callback()).status).toBe(200);
  expect(rpc).toHaveBeenCalledWith("record_email_callback", {
    p_id: "event", p_message: "receipt", p_type: "email.opened",
  });
});
