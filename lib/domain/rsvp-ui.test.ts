// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import fc from "fast-check";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RsvpFlow } from "@/components/guest/RsvpFlow";
import { saveRsvp } from "@/app/(guest)/rsvp/h/[token]/actions";
import en from "@/messages/en.json";
import es from "@/messages/es.json";
import viMessages from "@/messages/vi.json";

vi.mock("@/app/(guest)/rsvp/h/[token]/actions", () => ({
  saveRsvp: vi.fn(),
  rememberLocale: vi.fn(async () => {}),
}));

type Props = React.ComponentProps<typeof RsvpFlow>;
const props: Props = {
  token: "synthetic", revision: "1",
  household: { displayName: "Test Family", plusOneSlots: 1, maxPartySize: 2, preferredLocale: "en" },
  guests: [{ id: "person", first_name: "Taylor", last_name: "Test", origin: "named", age_type: "adult", dietary_restrictions: null }],
  events: ["Trip", "Party", "Reception"].map((name, sort_order) => ({
    id: name, name, sort_order, starts_at: null, venue_name: null, rsvp_enabled: true, seating_published_at: null,
  })),
  meals: [{ id: "meal", event_id: "Reception", name: "Chicken", is_kids_meal: false, is_active: true, name_i18n: {}, sort_order: 1 }],
  deadline: null, deadlinePassed: false, timeZone: "UTC", tableInfo: null, questions: [], responses: [],
};

let root: Root;
let container: HTMLDivElement;
const save = vi.mocked(saveRsvp);
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("scrollTo", vi.fn());
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  save.mockReset().mockResolvedValue({ ok: true, status: "completed", revision: "2" });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function render(extra: Partial<Props> = {}, locale = "en", messages = en) {
  await act(async () => root.render(h(NextIntlClientProvider, {
    locale, messages, timeZone: "UTC", children: h(RsvpFlow, { ...props, ...extra }),
  })));
}
const buttons = (text: string) => Array.from(container.querySelectorAll("button")).filter(
  (b) => b.textContent?.includes(text),
);
const click = async (text: string, i = 0) => act(async () => buttons(text)[i].click());

it("ignores late clicks on previous steps and preserves every choice through Review and Back", async () => {
  await fc.assert(fc.asyncProperty(fc.array(fc.boolean(), { minLength: 1, maxLength: 5 }), async (choices) => {
    act(() => root.render(null));
    const events = choices.map((_, i) => ({ ...props.events[0], id: String(i), name: `Event ${i}` }));
    await render({ events, meals: [] });
    for (const [i, yes] of choices.entries()) await click(yes ? en.flow.attending : en.flow.declining, i);
    const opposite = buttons(choices[0] ? en.flow.declining : en.flow.attending)[0];
    await click(en.flow.continue);
    act(() => opposite.click());
    if (choices.some(Boolean)) await click(en.flow.continue); // Dietary notes
    expect(container.textContent).toContain(en.flow.reviewTitle);
    const submit = buttons(en.flow.submit)[0];
    await click(en.flow.back);
    await act(async () => submit.click());
    if (choices.some(Boolean)) await click(en.flow.back);
    expect(save).not.toHaveBeenCalled();
    expect(buttons(en.flow.attending).map((b) => b.getAttribute("aria-pressed") === "true")).toEqual(choices);
  }), { numRuns: 25 });
});

it.each([["en", en], ["es", es], ["vi", viMessages]] as const)(
  "offers recovery instead of an empty review for missing guests or events (%s)", async (locale, messages) => {
    for (const extra of [{ guests: [] }, { events: [] }]) {
      act(() => root.render(null)); // Each invitation needs its own roster snapshot.
      await render(extra, locale, messages);
      expect(container.querySelector('[role="alert"]')?.textContent).toBe(messages.flow.errors.invitation_unavailable);
      expect(container.querySelector("a")?.getAttribute("href")).toBe("/rsvp");
      expect(buttons(messages.flow.reload)).toHaveLength(1);
      expect(buttons(messages.flow.continue)).toHaveLength(0);
      expect(buttons(messages.flow.submit)).toHaveLength(0);
      expect(save).not.toHaveBeenCalled();
    }
  },
);

it("requires every reply, returns from review to the three choices, then submits the edited meal", async () => {
  await render();
  expect(buttons(en.flow.attending)).toHaveLength(3);
  expect(buttons(en.flow.declining)).toHaveLength(3);
  await click("Continue");
  expect(container.textContent).toContain(en.flow.errors.incomplete_events);
  expect(save).not.toHaveBeenCalled();
  for (let i = 0; i < 3; i++) await click(en.flow.declining, i);
  await click("Continue");
  expect(container.textContent).toContain(en.flow.reviewTitle);
  expect(container.textContent).toContain("Taylor Test");
  expect(container.textContent).toContain(en.flow.saveOnSend);
  expect(save).not.toHaveBeenCalled();
  await click("Back");
  expect(buttons(en.flow.declining).every((b) => b.getAttribute("aria-pressed") === "true")).toBe(true);
  await click(en.flow.attending, 2);
  await click("Continue");
  await click("Continue");
  expect(container.textContent).toContain(en.flow.errors.incomplete_meals);
  await click("Chicken");
  await click("Continue");
  expect(container.textContent).toContain(en.flow.reviewTitle);
  await click("Back");
  expect(container.textContent).toContain(en.flow.mealsTitle);
  await click("Continue");
  expect(save).not.toHaveBeenCalled();
  await click(en.flow.submit);
  expect(container.textContent).toContain(en.flow.confirmedTitle);
  expect(container.textContent).not.toContain(en.flow.saveOnSend);
  expect(save).toHaveBeenCalledTimes(1);
  expect(save.mock.calls.at(-1)?.[1]).toMatchObject({
    complete: true,
    responses: [{ attending: "no" }, { attending: "no" }, { attending: "yes", meal_option_id: "meal" }],
  });
});

it("blocks edits during a delayed save and lets the guest retry after a rejected request", async () => {
  await render();
  for (let i = 0; i < 3; i++) await click(en.flow.declining, i);
  await click("Continue");
  let reject!: (error: Error) => void;
  save.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
  const submit = buttons(en.flow.submit)[0];
  act(() => submit.click());
  expect(buttons("Back")[0].matches(":disabled")).toBe(true);
  expect(submit.matches(":disabled")).toBe(true);
  await act(async () => reject(new Error("offline")));
  expect(container.textContent).toContain(en.flow.errors.unknown);
  await click(en.flow.submit);
  expect(container.textContent).toContain(en.flow.confirmedTitle);
  expect(save.mock.calls[0]).toEqual(save.mock.calls[1]);
});

it("does not insert a draft plus-one when Back removes them", async () => {
  await render();
  for (let i = 0; i < 3; i++) await click(en.flow.declining, i);
  await click(en.flow.addGuest);
  await click("Continue");
  expect(container.textContent).toContain(en.flow.errors.empty_name);
  for (const input of container.querySelectorAll("input")) {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Test");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  await click("Continue");
  expect(container.textContent).toContain(en.flow.mealsTitle);
  await click("Back");
  await click(en.flow.removeGuest);
  await click("Continue");
  await click(en.flow.submit);
  expect(save).toHaveBeenCalledTimes(1);
  expect(save.mock.calls[0][1].new_plus_ones).toEqual([]);
});

it("uses the original revision and preserves local choices for review after a stale save", async () => {
  await render();
  for (let i = 0; i < 3; i++) await click(en.flow.declining, i);
  await click("Continue");
  expect(save).not.toHaveBeenCalled();
  save.mockResolvedValueOnce({ ok: false, error: "rsvp_changed" });
  await click(en.flow.submit);
  expect(save.mock.calls[0][2]).toBe("1");
  expect(container.textContent).toContain(en.flow.errors.rsvp_changed);
  expect(container.textContent).toContain("Taylor Test");
  expect(buttons(en.flow.submit)[0].matches(":disabled")).toBe(true);
  expect(buttons(en.flow.reload)[0].matches(":disabled")).toBe(false);
});

it.each([
  ["guest", { guests: [...props.guests, { ...props.guests[0], id: "new", first_name: "Morgan" }] }],
  ["event", { events: [...props.events, { ...props.events[0], id: "new", name: "Brunch" }] }],
])("keeps the original choices when a language refresh adds one more %s", async (_, changes) => {
  await render();
  for (let i = 0; i < 3; i++) await click(en.flow.declining, i);
  await click("Continue");
  await render({ ...changes, revision: "2" }, "es", es);
  expect(container.textContent).toContain(es.flow.errors.rsvp_changed);
  expect(container.textContent?.split(es.flow.reviewDeclining)).toHaveLength(4);
  expect(container.textContent).not.toMatch(/Morgan|Brunch/);
  expect(buttons(es.flow.submit)[0].matches(":disabled")).toBe(true);
  expect(buttons(es.flow.reload)[0].matches(":disabled")).toBe(false);
  expect(save).not.toHaveBeenCalled();
});

it("preserves the confirmation on a language refresh after Send", async () => {
  await render();
  for (let i = 0; i < 3; i++) await click(en.flow.declining, i);
  await click("Continue");
  await click(en.flow.submit);
  await render({ revision: "2" }, "es", es);
  expect(container.textContent).toContain(es.flow.confirmedTitle);
  expect(container.textContent).not.toContain(es.flow.errors.rsvp_changed);
  expect(save).toHaveBeenCalledTimes(1);
});
