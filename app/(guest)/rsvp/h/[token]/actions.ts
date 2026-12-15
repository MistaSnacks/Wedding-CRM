"use server";

import { defaultScope } from "@/lib/data/scope";
import { submitGuest, wantsHotelRecs, RsvpValidationError } from "@/lib/data/rsvp";
import { sendConfirmationEmail } from "@/lib/email/send";
import { env } from "@/lib/env";
import { rateLimit } from "@/lib/limiter";
import type { RsvpDraft } from "@/lib/domain/rsvp-flow";

export type SubmitResult =
  | { ok: true; status: string; revision: string }
  | { ok: false; error: string };

export async function saveRsvp(token: string, payload: RsvpDraft, revision: string): Promise<SubmitResult> {
  const limit = await rateLimit(`rsvp:${token}`, { limit: 30, windowSec: 60 });
  if (!limit.ok) return { ok: false, error: "rate_limited" };

  const scope = defaultScope();
  let result;
  try {
    result = await submitGuest(scope, token, payload, revision);
  } catch (e) {
    if (e instanceof RsvpValidationError) return { ok: false, error: e.code };
    console.error("Could not save RSVP.");
    return { ok: false, error: "unknown" };
  }

  // The RSVP committed. A mail failure must not invite the guest to submit it twice.
  const { household } = result;
  if (!result.replayed) {
    try {
      const hotel = await wantsHotelRecs(scope, household.id, result.questions);
      // The contact or token may have changed since this form loaded.
      const { data: contact, error } = await scope.db.rpc("campaign_eligible", { p_wedding: scope.weddingId })
        .select("id,email,preferred_locale").eq("access_token", token).eq("id", household.id).maybeSingle();
      if (error) throw new Error("Could not check RSVP contact.");
      if (contact?.email) {
        await sendConfirmationEmail({
          to: contact.email,
          accessToken: token,
          locale: contact.preferred_locale,
          hotelRecsUrl: hotel ? env().HOTEL_RECS_URL : null,
        });
      }
    } catch {
      console.error("Could not send RSVP confirmation.");
    }
  }
  return { ok: true, status: result.status, revision: result.revision };
}

export async function rememberLocale(token: string, locale: string): Promise<void> {
  if (!["en", "es", "vi"].includes(locale)) return;
  const { db, weddingId } = defaultScope();
  await db.from("households").update({ preferred_locale: locale })
    .eq("wedding_id", weddingId).eq("access_token", token).is("archived_at", null);
}
