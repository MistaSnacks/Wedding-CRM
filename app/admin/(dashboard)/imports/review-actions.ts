"use server";

import { revalidatePath } from "next/cache";
import { requireEditor } from "@/lib/admin-auth";
import { forWedding } from "@/lib/data/scope";
import * as households from "@/lib/data/households";
import * as submissions from "@/lib/data/submissions";
import { newInviteCode, newAccessToken } from "@/lib/data/imports";
import { parseSubmission } from "@/lib/sync/sheet";
import { resolveHouseholdPatch } from "@/lib/sync/apply";
import { configuredReader, runSync } from "@/lib/sync/run";

export type ActionResult = { ok: true; message: string } | { ok: false; message: string };

type Selection = { id: string; version: string | null };
const stale: ActionResult = { ok: false, message: "This response changed. Refresh the inbox and review it again." };

export async function decideSubmission(
  selection: Selection, action: "match" | "create" | "ignore" | "undo", householdId?: string,
): Promise<ActionResult> {
  const admin = await requireEditor();
  const scope = forWedding(admin.weddingId);
  try {
    const item = await submissions.byId(scope, selection.id);
    if (!item || selection.version !== item.resolved_at) return stale;
    const s = parseSubmission(item.raw);
    let message: string;
    let saved: boolean;
    if (action === "match" && householdId) {
      const target = await households.byId(scope, householdId);
      if (!target) return stale;
      const { applied, skipped } = resolveHouseholdPatch(target, s);
      saved = await submissions.decide(scope, item, action, admin.userId, { householdId, applied });
      const fields = Object.keys(applied);
      message = fields.length
        ? `Added ${describeFields(fields)} to ${target.display_name}.`
        : "No household fields changed.";
      if (skipped.length) message += " " + skipped.join(" ");
    } else if (action === "create") {
      if (!s.first) return { ok: false, message: "This response needs a first name. Add the guest by name before you match it." };
      const displayName = `${s.first} ${s.last}`.trim();
      saved = await submissions.decide(scope, item, action, admin.userId, { create: {
        displayName, first: s.first, last: s.last, email: s.email, phone: s.phone,
        locale: s.language, status: s.optOut ? "declined" : "pending",
        mailingAddress: s.address ? { raw: s.address, source: "save_the_date" } : null,
        notes: s.notes ? `[Save the Date ${s.receivedAt}] ${s.notes}` : null,
        inviteCode: newInviteCode(), accessToken: newAccessToken(),
      } });
      message = s.optOut ? `Added ${displayName} and marked them as not coming.` : `Added ${displayName} as a new household.`;
    } else if (action === "ignore" || action === "undo") {
      if (action === "undo" && item.status === "created") {
        return { ok: false, message: "This response created a household. Review it in the guest list." };
      }
      saved = await submissions.decide(scope, item, action, admin.userId);
      message = action === "undo" ? "Undone. The response is back in your inbox." : "Filed away.";
    } else return stale;
    if (!saved) return stale;
    revalidatePath("/admin/imports");
    revalidatePath("/admin/guests");
    revalidatePath("/admin");
    return { ok: true, message };
  } catch {
    return { ok: false, message: "We could not confirm this change. Refresh and check the household before you try again." };
  }
}

/** Pull the sheet now rather than waiting for the weekly run. */
export async function syncNow(): Promise<ActionResult> {
  const admin = await requireEditor();
  const scope = forWedding(admin.weddingId);
  const reader = configuredReader();
  if (!reader) {
    return {
      ok: false,
      message: "The Save-the-Date sheet isn't connected yet, so there's nothing to check.",
    };
  }
  try {
    const result = await runSync(scope, reader, { actorId: admin.userId });
    revalidatePath("/admin/imports");
    return {
      ok: true,
      message: result.inserted
        ? `Found ${result.inserted} new response${result.inserted === 1 ? "" : "s"}.`
        : "No new responses since last time.",
    };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "The check failed." };
  }
}

function describeFields(fields: string[]): string {
  const names: Record<string, string> = {
    email: "an email address",
    phone: "a phone number",
    mailing_address: "an address",
    preferred_locale: "a language preference",
    internal_notes: "a note",
    rsvp_status: "their reply",
  };
  const readable = fields.map((f) => names[f] ?? f.replace(/_/g, " "));
  if (readable.length === 1) return readable[0];
  return `${readable.slice(0, -1).join(", ")} and ${readable[readable.length - 1]}`;
}
