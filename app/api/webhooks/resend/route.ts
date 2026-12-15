import { NextResponse } from "next/server";
import { createHmac, timingSafeEqual } from "crypto";
import { env } from "@/lib/env";
import { adminDb } from "@/lib/supabase/admin";

const EVENTS = new Set(["email.sent", "email.delivered", "email.opened", "email.bounced",
  "email.complained", "email.delivery_delayed"]);

function verifySvix(secret: string, id: string, timestamp: string, payload: string, signatures: string): boolean {
  const key = Buffer.from(secret.startsWith("whsec_") ? secret.slice(6) : secret, "base64");
  const signedContent = `${id}.${timestamp}.${payload}`;
  const expected = createHmac("sha256", key).update(signedContent).digest("base64");
  return signatures.split(" ").some((part) => {
    const sig = part.includes(",") ? part.split(",")[1] : part;
    try {
      return timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
    } catch {
      return false;
    }
  });
}

export async function POST(request: Request) {
  const secret = env().RESEND_WEBHOOK_SECRET;
  const payload = await request.text();

  if (!secret) return NextResponse.json({ error: "webhook not configured" }, { status: 503 });
  const id = request.headers.get("svix-id") ?? "";
  {
    const timestamp = request.headers.get("svix-timestamp") ?? "";
    const signatures = request.headers.get("svix-signature") ?? "";
    if (!id || !verifySvix(secret, id, timestamp, payload, signatures)) {
      return NextResponse.json({ error: "invalid signature" }, { status: 401 });
    }
    // Reject stale timestamps (>5 min) to prevent replay
    if (!Number.isFinite(Number(timestamp)) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) {
      return NextResponse.json({ error: "stale" }, { status: 401 });
    }
  }

  let body: { type?: string; data?: { email_id?: string } };
  try {
    body = JSON.parse(payload);
  } catch {
    return NextResponse.json({ error: "bad json" }, { status: 400 });
  }

  const messageId = body?.data?.email_id;
  if (body?.type && EVENTS.has(body.type) && messageId && typeof messageId === "string") {
    // Only a verified provider event can address a globally unique message ID.
    const { error } = await adminDb().rpc("record_email_callback", {
      p_id: id, p_message: messageId,
      p_type: body.type === "email.delivery_delayed" ? "email.sent" : body.type,
    });
    if (error) return NextResponse.json({ error: "record failed" }, { status: 503 });
  }
  return NextResponse.json({ ok: true });
}
