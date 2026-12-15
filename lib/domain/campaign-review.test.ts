import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { reviewToken, splitRecipients, reviewedId } from "./campaign-review";

const h = (name: string, email: string | null) => ({ display_name: name, email });

describe("splitRecipients", () => {
  it("separates households with and without an email", () => {
    const { emailable, skipped } = splitRecipients([
      h("A", "a@x.com"),
      h("B", null),
      h("C", ""),
      h("D", "d@x.com"),
    ]);
    expect(emailable.map((x) => x.display_name)).toEqual(["A", "D"]);
    expect(skipped.map((x) => x.display_name)).toEqual(["B", "C"]);
  });

  it("handles an empty list", () => {
    expect(splitRecipients([])).toEqual({ emailable: [], skipped: [] });
  });
});

describe("review tokens", () => {
  const key = "test-only";
  const draft = { weddingId: "w", actorId: "a", audience: "all", type: "reminder" };
  const recipient = fc.record({ id: fc.uuid(), email: fc.emailAddress(), subject: fc.string(), html: fc.string() });

  it("pins every recipient and rendered message, independent of row order", () => {
    fc.assert(fc.property(fc.uniqueArray(recipient, { minLength: 1, maxLength: 10, selector: r => r.id }), recipients => {
      const review = { ...draft, recipients };
      const token = reviewToken(key, review);
      const id = reviewedId(key, token, review);
      expect(id).toBeTruthy();
      expect(reviewedId(key, token, { ...draft, recipients: [...recipients].reverse() })).toBe(id);
      expect(reviewedId(key, token, { ...draft, recipients: recipients.slice(1) })).toBeNull();
      for (const field of ["id", "email", "subject", "html"] as const) {
        const next = { ...recipients[0], [field]: recipients[0][field] + "!" };
        expect(reviewedId(key, token, { ...draft, recipients: [next, ...recipients.slice(1)] })).toBeNull();
      }
    }));
  });

  it("rejects changes to the wedding, actor, audience or type", () => {
    const review = { ...draft, recipients: [] };
    const token = reviewToken(key, review);
    for (const field of Object.keys(draft)) expect(reviewedId(key, token, { ...review, [field]: "changed" })).toBeNull();
  });

  it("rejects malformed tokens and a different key", () => {
    const review = { ...draft, recipients: [] };
    for (const bad of ["", "nonsense", "a.b.c", reviewToken("other", review)]) expect(reviewedId(key, bad, review)).toBeNull();
  });

  it("gives two separate reviews different send keys", () => {
    const review = { ...draft, recipients: [] };
    expect(reviewToken(key, review)).not.toBe(reviewToken(key, review));
  });
});
