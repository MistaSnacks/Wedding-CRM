import { describe, expect, it, vi } from "vitest";
import { DEFAULT_WEDDING_ID, type WeddingScope } from "@/lib/data/scope";
import { SheetAccessError } from "./sheet";
import { assertNotSuddenlyEmpty, isOpenForAutoApply, runSync } from "./run";

it.each([true, false])("restricts the sheet to its wedding before reading it (dryRun=%s)", async dryRun => {
  const db = {} as WeddingScope["db"];
  const reader = vi.fn().mockRejectedValue(new Error("reader invoked"));
  await expect(runSync({ weddingId: "other", db }, reader, { dryRun })).rejects.toThrow(SheetAccessError);
  expect(reader).not.toHaveBeenCalled();
  await expect(runSync({ weddingId: DEFAULT_WEDDING_ID, db }, reader, { dryRun })).rejects.toThrow("reader invoked");
  expect(reader).toHaveBeenCalledOnce();
});

describe("isOpenForAutoApply", () => {
  it("takes on a row it has never seen", () => {
    expect(isOpenForAutoApply(undefined)).toBe(true);
  });

  it("takes on a waiting row nobody has ruled on", () => {
    expect(isOpenForAutoApply({ status: "pending", everResolved: false })).toBe(true);
  });

  it("leaves an undone row alone — the human reversed that decision on purpose", () => {
    expect(isOpenForAutoApply({ status: "pending", everResolved: true })).toBe(false);
  });

  it("never revisits a resolved row", () => {
    expect(isOpenForAutoApply({ status: "matched", everResolved: true })).toBe(false);
    expect(isOpenForAutoApply({ status: "created", everResolved: true })).toBe(false);
    expect(isOpenForAutoApply({ status: "ignored", everResolved: true })).toBe(false);
  });
});

describe("assertNotSuddenlyEmpty", () => {
  it("raises when a previously-populated sheet reads empty", () => {
    expect(() => assertNotSuddenlyEmpty(0, 72)).toThrow(SheetAccessError);
    expect(() => assertNotSuddenlyEmpty(0, 72)).toThrow(/came back empty/i);
  });

  it("allows a genuinely empty first run", () => {
    expect(() => assertNotSuddenlyEmpty(0, 0)).not.toThrow();
  });

  it("allows a normal read", () => {
    expect(() => assertNotSuddenlyEmpty(72, 72)).not.toThrow();
  });

  it("allows the sheet to shrink, as long as it is not to nothing", () => {
    // Rows can legitimately be deleted by the owner; only total emptiness is
    // treated as an outage.
    expect(() => assertNotSuddenlyEmpty(1, 72)).not.toThrow();
  });
});
