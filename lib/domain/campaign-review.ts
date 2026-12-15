import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

/**
 * Review-before-send: the composer must show who a campaign reaches before
 * anything goes out. The token pins what was reviewed; send refuses when the
 * audience shifted underneath it.
 */
export function splitRecipients<T extends { email: string | null }>(
  households: T[], eligible: (h: T) => boolean = () => true,
): { emailable: T[]; skipped: T[] } {
  const emailable: T[] = [];
  const skipped: T[] = [];
  for (const h of households) (h.email && eligible(h) ? emailable : skipped).push(h);
  return { emailable, skipped };
}

export type Review = {
  weddingId: string;
  actorId: string;
  audience: string;
  type: string;
  recipients: Array<{ id: string; email: string | null; subject: string; html: string }>;
};

function sign(key: string, id: string, review: Review) {
  const recipients = review.recipients.map(r => [r.id, r.email, r.subject, r.html])
    .sort(([a], [b]) => a!.localeCompare(b!));
  return createHmac("sha256", key).update(JSON.stringify([
    "campaign", id, review.weddingId, review.actorId, review.audience, review.type, recipients,
  ])).digest("base64url");
}

/** The random id also serves as the unique campaign key on a double click. */
export function reviewToken(key: string, review: Review): string {
  const id = randomUUID();
  return id + "." + sign(key, id, review);
}

export function reviewedId(key: string, token: string, review: Review): string | null {
  const [id, digest, extra] = token.split(".");
  if (extra !== undefined || !id || !digest) return null;
  const expected = Buffer.from(sign(key, id, review));
  const actual = Buffer.from(digest);
  return actual.length === expected.length && timingSafeEqual(actual, expected) ? id : null;
}
