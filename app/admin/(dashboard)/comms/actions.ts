"use server";

import { revalidatePath } from "next/cache";
import { requireEditor } from "@/lib/admin-auth";
import { DEFAULT_WEDDING_ID, forWedding, type WeddingScope } from "@/lib/data/scope";
import * as households from "@/lib/data/households";
import * as comms from "@/lib/data/comms";
import { sendEmail, invitationHtml, reminderHtml, emailShell } from "@/lib/email/send";
import { emailStrings, localeOf } from "@/lib/email/strings";
import { reviewToken, reviewedId, splitRecipients } from "@/lib/domain/campaign-review";
import { env } from "@/lib/env";
import type { CommType } from "@/lib/data/comms";
import type { HouseholdFilter, HouseholdRow } from "@/lib/types";

export type SendSummary = { sent: number; failed: number };

export type CampaignReview = {
  token: string;
  count: number;
  skippedNames: string[];
  previews: Array<{ locale: string; subject: string; html: string }>;
};

type Compose = {
  type: CommType;
  audience: HouseholdFilter | "not_responded";
  channel: "email" | "manual";
  customSubject: string;
  customBody: string;
};

function parseCompose(formData: FormData): Compose {
  return {
    type: String(formData.get("type") ?? "reminder") as CommType,
    audience: String(formData.get("audience") ?? "pending") as Compose["audience"],
    channel: String(formData.get("channel") ?? "email") as Compose["channel"],
    customSubject: String(formData.get("subject") ?? "").trim(),
    customBody: String(formData.get("body") ?? "").trim(),
  };
}

async function resolveAudience(scope: WeddingScope, c: Compose) {
  if (c.channel === "email" && scope.weddingId !== DEFAULT_WEDDING_ID) {
    throw new Error("Public RSVP links are only available for the configured wedding.");
  }
  const [targets, eligible] = await Promise.all([
    c.audience === "not_responded" ? comms.reminderCandidates(scope) : households.search(scope, { filter: c.audience }),
    comms.eligibleIds(scope),
  ]);
  return { targets, ...splitRecipients(targets, h => eligible.has(h.id)) };
}

function snapshot(scope: WeddingScope, actorId: string, c: Compose, recipients: HouseholdRow[]) {
  return {
    weddingId: scope.weddingId, actorId, type: c.type, audience: c.audience,
    recipients: recipients.map(h => ({ id: h.id, email: h.email, ...renderFor(h, c) })),
  };
}

function emailText(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function renderFor(h: Pick<HouseholdRow, "access_token" | "invite_code" | "preferred_locale">, c: Compose): { subject: string; html: string } {
  if (c.type === "invitation") {
    return invitationHtml({ accessToken: h.access_token, inviteCode: h.invite_code, locale: h.preferred_locale });
  }
  if (c.type === "reminder") {
    return reminderHtml({ accessToken: h.access_token, locale: h.preferred_locale });
  }
  const s = emailStrings[localeOf(h.preferred_locale)];
  return {
    subject: c.customSubject || s.reminderSubject,
    html: emailShell({
      heading: emailText(c.customSubject) || "A note from Juliet & Juan",
      body: emailText(c.customBody).replace(/\n/g, "<br/>"),
      cta: { label: s.reminderCta, url: `${env().NEXT_PUBLIC_APP_URL}/rsvp/h/${h.access_token}` },
    }),
  };
}

/** Computes who a campaign reaches and renders the exact email — sends nothing. */
export async function reviewCampaign(formData: FormData): Promise<CampaignReview> {
  const admin = await requireEditor();
  const scope = forWedding(admin.weddingId);
  const c = parseCompose(formData);

  const { emailable, skipped } = await resolveAudience(scope, c);

  const review = snapshot(scope, admin.userId, c, emailable);
  const seen = new Set<string>();
  const previews: CampaignReview["previews"] = [];
  for (const h of emailable) {
    const locale = localeOf(h.preferred_locale);
    if (seen.has(locale)) continue;
    seen.add(locale);
    previews.push({ locale, ...renderFor({ ...h, access_token: "preview", invite_code: "XXXX-XXXX" }, c) });
  }
  // A campaign to zero emailable households still deserves a truthful review.
  if (!previews.length) {
    previews.push({
      locale: "en",
      ...renderFor({ access_token: "preview", invite_code: "XXXX-XXXX", preferred_locale: "en" }, c),
    });
  }

  return {
    token: reviewToken(env().SESSION_SECRET, review),
    count: emailable.length,
    skippedNames: skipped.map((h) => h.display_name),
    previews,
  };
}

/** Sends the rendered campaign to the signed-in admin only; never recorded in History. */
export async function sendTestToMe(formData: FormData): Promise<void> {
  const admin = await requireEditor();
  const scope = forWedding(admin.weddingId);
  const c = parseCompose(formData);

  const { emailable } = await resolveAudience(scope, c);
  const sample =
    emailable[0] ??
    ({ access_token: "preview", invite_code: "XXXX-XXXX", preferred_locale: "en" } as HouseholdRow);
  const { subject, html } = renderFor({ ...sample, access_token: "preview", invite_code: "XXXX-XXXX" }, c);
  const result = await sendEmail({ to: admin.email, subject: `[Test] ${subject}`, html });
  if (!result.id) throw new Error("The provider did not confirm the test email.");
}

export async function sendCampaign(formData: FormData): Promise<SendSummary> {
  const admin = await requireEditor();
  const scope = forWedding(admin.weddingId);
  const c = parseCompose(formData);

  const { emailable, targets } = await resolveAudience(scope, c);

  const review = snapshot(scope, admin.userId, c, emailable);
  const id = reviewedId(env().SESSION_SECRET, String(formData.get("review_token") ?? ""), review);
  if (c.channel === "email" && (!id || !emailable.length)) {
    throw new Error("The message or recipients changed. Review the campaign again.");
  }

  const comm = await comms.create(scope, {
    id: c.channel === "email" ? id! : undefined,
    type: c.type,
    channel: c.channel,
    subject: c.customSubject || undefined,
    audienceFilter: { audience: c.audience },
    sentBy: admin.userId,
    recipients: c.channel === "email" ? emailable : targets,
  });

  const counts = { sent: 0, failed: 0 };
  if (c.channel === "email") {
    for (const message of review.recipients) {
      const { id: messageId } = await sendEmail({ to: message.email!, subject: message.subject, html: message.html })
        .catch(() => ({ id: null }));
      await comms.setRecipientMessageId(scope, comm.id, message.id, messageId);
      if (messageId) counts.sent++;
      else counts.failed++;
    }
  }
  revalidatePath("/admin/comms");
  return counts;
}
