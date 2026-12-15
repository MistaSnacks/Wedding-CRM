"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { useLocale, useTranslations } from "next-intl";
import { saveRsvp, rememberLocale } from "@/app/(guest)/rsvp/h/[token]/actions";
import { openPlusOneSlots } from "@/lib/domain/invitation-rules";
import { mealName } from "@/lib/domain/meal-name";
import type { EventRow, MealOptionRow, QuestionRow, Attending, Locale } from "@/lib/types";
import { availableMeals, checkReplies, type RsvpGuest, type RsvpReply, type RsvpDraft } from "@/lib/domain/rsvp-flow";
import type { GuestTableInfo } from "@/app/(guest)/rsvp/h/[token]/page";

type Step = "guests" | "meals" | "extras" | "review" | "confirmed";

type GuestState = {
  byEvent: Record<string, { attending: Attending; mealOptionId: string | null }>;
  dietary: string;
};

type PlusOneState = {
  clientId: string;
  firstName: string;
  lastName: string;
  byEvent: Record<string, { attending: Attending; mealOptionId: string | null }>;
};

const spring = { type: "spring" as const, stiffness: 260, damping: 26 };

export function RsvpFlow(current: {
  token: string;
  revision: string;
  household: { displayName: string; maxPartySize: number; plusOneSlots: number; preferredLocale?: string };
  guests: RsvpGuest[];
  events: EventRow[];
  meals: MealOptionRow[];
  questions: QuestionRow[];
  responses: RsvpReply[];
  deadline: string | null;
  deadlinePassed: boolean;
  /** The venue's zone. Required: a default here would silently render a wrong date. */
  timeZone: string;
  tableInfo: GuestTableInfo;
}) {
  const t = useTranslations("flow");
  const locale = useLocale() as Locale;
  const [step, setStep] = useState<Step>("guests");
  const [pending, startTransition] = useTransition();
  const [saveError, setError] = useState<string | null>(null);
  // A language refresh preserves React state. Keep the roster that owns the draft.
  const [props] = useState(current);
  const { revision } = props;
  const error = step !== "confirmed" && current.revision !== revision ? "rsvp_changed" : saveError;
  const previousLocale = useRef(props.household.preferredLocale);
  useEffect(() => {
    if (previousLocale.current === locale) return;
    previousLocale.current = locale;
    void rememberLocale(props.token, locale).catch(() => {});
  }, [props.token, locale]);

  // Slots are only offered when the server would also accept them: both a
  // plus-one grant AND party-size headroom must exist.
  const openSlots = openPlusOneSlots(props.household, props.guests);

  const [guestState, setGuestState] = useState<Record<string, GuestState>>(() => {
    const init: Record<string, GuestState> = {};
    for (const g of props.guests) {
      const byEvent: GuestState["byEvent"] = {};
      for (const e of props.events) {
        const r = props.responses.find((r) => r.guest_id === g.id && r.event_id === e.id);
        byEvent[e.id] = { attending: r?.attending ?? "pending", mealOptionId: r?.attending === "yes" ? r.meal_option_id : null };
      }
      init[g.id] = { byEvent, dietary: g.dietary_restrictions ?? "" };
    }
    return init;
  });

  const [plusOnes, setPlusOnes] = useState<PlusOneState[]>([]);
  const [answers, setAnswers] = useState<Record<string, string | boolean>>({});

  const timeZone = props.timeZone;
  const deadlineText = useMemo(() => {
    if (!props.deadline) return "";
    return new Intl.DateTimeFormat(locale === "vi" ? "vi-VN" : locale === "es" ? "es-MX" : "en-US", {
      year: "numeric",
      month: "long",
      day: "numeric",
      timeZone,
    }).format(new Date(props.deadline));
  }, [props.deadline, locale, timeZone]);

  const intlLocale = locale === "vi" ? "vi-VN" : locale === "es" ? "es-MX" : "en-US";

  const eventNames = useMemo(() => {
    const names = props.events.map((e) => e.name);
    if (names.length <= 1) return names[0] ?? "";
    if (names.length === 2) return names.join(t("and"));
    return `${names.slice(0, -1).join(", ")}${t("and")}${names[names.length - 1]}`;
  }, [props.events, t]);

  function formatEventMeta(e: EventRow): string {
    const bits: string[] = [];
    if (e.starts_at) {
      const date = new Date(e.starts_at);
      const parts = new Intl.DateTimeFormat("en-US", {
        timeZone,
        hour12: false,
        hour: "2-digit",
        minute: "2-digit",
      }).formatToParts(date);
      const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "0") % 24;
      const minute = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
      const isMidnight = hour === 0 && minute === 0;
      bits.push(
        new Intl.DateTimeFormat(intlLocale, {
          month: "short",
          day: "numeric",
          ...(isMidnight ? {} : { hour: "numeric", minute: "2-digit" }),
          timeZone,
        }).format(date),
      );
    }
    if (e.venue_name && e.venue_name.toUpperCase() !== "TBD") bits.push(e.venue_name);
    return bits.join(" · ");
  }

  function mealsForEvent(eventId: string, ageType: RsvpGuest["age_type"]) {
    return availableMeals(props.meals, eventId, ageType);
  }

  function setAttending(guestId: string, eventId: string, attending: Attending) {
    setGuestState((s) => {
      const prev = s[guestId].byEvent[eventId];
      return {
        ...s,
        [guestId]: {
          ...s[guestId],
          byEvent: {
            ...s[guestId].byEvent,
            [eventId]: {
              attending,
              mealOptionId: attending === "yes" ? (prev?.mealOptionId ?? null) : null,
            },
          },
        },
      };
    });
  }

  function setMeal(guestId: string, eventId: string, mealOptionId: string) {
    setGuestState((s) => ({
      ...s,
      [guestId]: {
        ...s[guestId],
        byEvent: {
          ...s[guestId].byEvent,
          [eventId]: { ...s[guestId].byEvent[eventId], mealOptionId },
        },
      },
    }));
  }

  function setPlusOneAttending(index: number, eventId: string, attending: Attending) {
    setPlusOnes((ps) =>
      ps.map((x, j) => {
        if (j !== index) return x;
        const prev = x.byEvent[eventId];
        return {
          ...x,
          byEvent: {
            ...x.byEvent,
            [eventId]: {
              attending,
              mealOptionId: attending === "yes" ? (prev?.mealOptionId ?? null) : null,
            },
          },
        };
      }),
    );
  }

  function setPlusOneMeal(index: number, eventId: string, mealOptionId: string) {
    setPlusOnes((ps) =>
      ps.map((x, j) =>
        j === index
          ? {
              ...x,
              byEvent: {
                ...x.byEvent,
                [eventId]: { attending: "yes" as Attending, mealOptionId },
              },
            }
          : x,
      ),
    );
  }

  function buildPayload(complete: boolean): RsvpDraft {
    return {
      responses: props.guests.flatMap((g) =>
        props.events.map((e) => ({
          guest_id: g.id,
          event_id: e.id,
          attending: guestState[g.id].byEvent[e.id].attending,
          meal_option_id: guestState[g.id].byEvent[e.id].mealOptionId,
        })),
      ),
      new_plus_ones: plusOnes.map((p) => ({
        client_id: p.clientId,
        first_name: p.firstName,
        last_name: p.lastName,
        responses: props.events.map((e) => ({
          event_id: e.id,
          attending: p.byEvent[e.id]?.attending ?? "pending",
          meal_option_id: p.byEvent[e.id]?.mealOptionId ?? null,
        })),
      })),
      guest_fields: props.guests.map((g) => ({ guest_id: g.id, dietary_restrictions: guestState[g.id].dietary })),
      answers: props.questions.map((q) => ({
        question_id: q.id,
        value: answers[q.id] ?? null,
      })).filter((a) => a.value !== null && a.value !== ""),
      complete,
    };
  }

  const KNOWN_ERRORS = [
    "invitation_unavailable",
    "rsvp_changed",
    "no_plus_one_slot",
    "over_party_size",
    "unknown_guest",
    "duplicate_guest",
    "empty_name",
    "rate_limited",
    "deadline_passed",
    "not_found",
    "incomplete_events",
    "incomplete_meals",
    "incomplete_rsvp",
    "invalid_meal",
  ];

  function back(to: Step) {
    setError(null);
    setStep(to);
  }

  function advance(next: Step) {
    const draft = buildPayload(next === "confirmed");
    const stepError = checkReplies(props, draft, step !== "guests");
    if (stepError) {
      setError(stepError);
      return;
    }
    setError(null);
    // Any persisted reply can affect attendance, meals and reminders. Only Send commits.
    if (next !== "confirmed") {
      setStep(next);
      return;
    }
    startTransition(async () => {
      try {
        const result = await saveRsvp(props.token, draft, revision);
        if (!result.ok) {
          setError(KNOWN_ERRORS.includes(result.error) ? result.error : "unknown");
          return;
        }
        setStep(next);
        window.scrollTo({ top: 0, behavior: "smooth" });
      } catch {
        setError("unknown");
      }
    });
  }

  const namedPlusOnes = plusOnes.filter((p) => p.firstName.trim());
  const hasMealStep = props.guests.some((g) =>
    props.events.some((e) => guestState[g.id].byEvent[e.id].attending === "yes"),
  ) || namedPlusOnes.some((p) => props.events.some((e) =>
    p.byEvent[e.id]?.attending === "yes" && mealsForEvent(e.id, "adult").length > 0,
  ));
  const stepAfterGuests: Step = hasMealStep ? "meals" : props.questions.length ? "extras" : "review";
  const stepAfterMeals: Step = props.questions.length ? "extras" : "review";
  const stepsLeftFromGuests = (hasMealStep ? 1 : 0) + props.questions.length;

  if (current.deadlinePassed) {
    return <RsvpUnavailable reason="deadlinePassed" tableInfo={current.tableInfo} />;
  }
  if (!props.guests.length || !props.events.length || error === "invitation_unavailable") {
    return <RsvpUnavailable reason="errors.invitation_unavailable" />;
  }

  return (
    <div className="mx-auto flex w-full max-w-[420px] flex-col items-center px-6 pt-10 pb-6">
      <p className="text-[11px] font-medium tracking-[0.28em] text-rose">{t("welcome")}</p>
      <h1 className="font-display mt-2 text-center text-4xl font-medium text-olive-deep">
        {props.household.displayName}
      </h1>
      <p className="mt-2 text-center text-[13.5px] leading-relaxed text-[#5c6151]">
        {t("invitedTo", { events: eventNames })}
        <br />
        {deadlineText && t("deadline", { date: deadlineText })}
      </p>

      {current.tableInfo && step !== "confirmed" && (
        <TableReveal info={current.tableInfo} />
      )}

      {error === "rsvp_changed" && (
        <button type="button" onClick={() => window.location.reload()} className="mt-4 font-semibold text-olive-deep underline">
          {t("reload")}
        </button>
      )}
      <fieldset disabled={pending || error === "rsvp_changed"} aria-busy={pending} className="w-full min-w-0">
      <AnimatePresence mode="wait" initial={false}>
        {step === "guests" && (
          <motion.div key="guests" {...stepMotion} className="mt-7 flex w-full flex-col gap-4">
            {props.guests.map((g) => (
              <div key={g.id} className="rounded-2xl border border-[#e7e3d2] bg-white p-5">
                <div className="flex items-center gap-2.5">
                  <h3 className="font-display flex-1 text-xl font-semibold text-olive-deep">
                    {g.first_name} {g.last_name}
                  </h3>
                  <span className="rounded-full bg-sage-band px-2.5 py-1 text-[10.5px] font-semibold tracking-wider text-olive">
                    {t(g.age_type)}
                  </span>
                </div>
                <div className="mt-4 divide-y divide-[#f1f0ea]">
                  {props.events.map((e) => {
                    const meta = formatEventMeta(e);
                    const current = guestState[g.id].byEvent[e.id]?.attending;
                    return (
                      <div key={e.id} className="py-3 first:pt-0 last:pb-0">
                        {props.events.length > 1 && (
                          <div className="mb-2 flex items-baseline justify-between gap-2">
                            <span className="text-[13px] font-semibold text-olive-deep">{e.name}</span>
                            {meta && <span className="text-[11.5px] text-[#75796a]">{meta}</span>}
                          </div>
                        )}
                        <div className="flex gap-2" role="group" aria-label={`${g.first_name} — ${e.name}`}>
                          {(["yes", "no"] as const).map((v) => {
                            const active = current === v;
                            return (
                              <button
                                key={v}
                                type="button"
                                aria-pressed={active}
                                onClick={() => setAttending(g.id, e.id, v)}
                                className={`flex-1 rounded-[10px] py-2.5 text-[13px] font-semibold transition-all duration-200 active:scale-[0.98] ${
                                  active
                                    ? v === "yes"
                                      ? "bg-olive-deep text-cream"
                                      : "bg-rose text-blush"
                                    : "border-[1.5px] border-[#d8d4c2] text-[#4a5147] hover:border-rose"
                                }`}
                              >
                                {v === "yes" ? t("attending") : t("declining")}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}

            {plusOnes.map((p, i) => (
              <div key={p.clientId} className="rounded-2xl border border-[#e7e3d2] bg-white p-5">
                <div className="flex items-center justify-between">
                  <h3 className="font-display text-xl font-semibold text-olive-deep">{t("addGuest")}</h3>
                  <button
                    type="button"
                    onClick={() => setPlusOnes((ps) => ps.filter((_, j) => j !== i))}
                    className="text-[12px] font-medium text-rose underline underline-offset-2"
                  >
                    {t("removeGuest")}
                  </button>
                </div>
                <div className="mt-3 flex gap-2">
                  <input
                    value={p.firstName}
                    onChange={(ev) =>
                      setPlusOnes((ps) => ps.map((x, j) => (j === i ? { ...x, firstName: ev.target.value } : x)))
                    }
                    placeholder={t("firstName")}
                    className="w-1/2 rounded-[10px] border border-[#ddd9c4] bg-cream px-3.5 py-3 text-[13px] outline-none focus:border-olive"
                  />
                  <input
                    value={p.lastName}
                    onChange={(ev) =>
                      setPlusOnes((ps) => ps.map((x, j) => (j === i ? { ...x, lastName: ev.target.value } : x)))
                    }
                    placeholder={t("lastName")}
                    className="w-1/2 rounded-[10px] border border-[#ddd9c4] bg-cream px-3.5 py-3 text-[13px] outline-none focus:border-olive"
                  />
                </div>
                  <div className="mt-4 divide-y divide-[#f1f0ea]">
                    {props.events.map((e) => {
                      const meta = formatEventMeta(e);
                      const current = p.byEvent[e.id]?.attending ?? "yes";
                      return (
                        <div key={e.id} className="py-3 first:pt-0 last:pb-0">
                          <div className="mb-2 flex items-baseline justify-between gap-2">
                            <span className="text-[13px] font-semibold text-olive-deep">{e.name}</span>
                            {meta && <span className="text-[11.5px] text-[#75796a]">{meta}</span>}
                          </div>
                          <div className="flex gap-2">
                            {(["yes", "no"] as const).map((v) => {
                              const active = current === v;
                              return (
                                <button
                                  key={v}
                                  type="button"
                                  aria-pressed={active}
                                  onClick={() => setPlusOneAttending(i, e.id, v)}
                                  className={`flex-1 rounded-[10px] py-2.5 text-[13px] font-semibold transition-all duration-200 active:scale-[0.98] ${
                                    active
                                      ? v === "yes"
                                        ? "bg-olive-deep text-cream"
                                        : "bg-rose text-blush"
                                      : "border-[1.5px] border-[#d8d4c2] text-[#4a5147] hover:border-rose"
                                  }`}
                                >
                                  {v === "yes" ? t("attending") : t("declining")}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
              </div>
            ))}

            {plusOnes.length < openSlots && (
              <button
                type="button"
                onClick={() => {
                  const clientId = crypto.randomUUID();
                  setPlusOnes((ps) => [
                    ...ps,
                    {
                      clientId,
                      firstName: "",
                      lastName: "",
                      byEvent: Object.fromEntries(
                        props.events.map((e) => [e.id, { attending: "yes" as Attending, mealOptionId: null }]),
                      ),
                    },
                  ]);
                }}
                className="flex items-center gap-3.5 rounded-2xl border-[1.5px] border-dashed border-[#c68e86] p-4 text-left transition-colors hover:bg-blush/50"
              >
                <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-blush text-xl font-light text-rose">
                  +
                </span>
                <span>
                  <span className="block text-[14.5px] font-semibold text-olive-deep">{t("addGuest")}</span>
                  <span className="block text-[12.5px] text-rose">
                    {openSlots === 1 ? t("plusOneNote") : t("plusOneNotes", { count: openSlots })}
                  </span>
                </span>
              </button>
            )}

            {error && <p role="alert" className="text-center text-sm text-rose">{t(`errors.${error}`)}</p>}
            <button
              type="button"
              disabled={pending}
              onClick={() => advance(stepAfterGuests)}
              className="mt-2 w-full rounded-xl bg-olive-deep py-4 text-[15px] font-semibold text-cream transition-all duration-200 hover:-translate-y-px hover:bg-rose hover:shadow-[0_8px_18px_rgba(177,117,101,0.35)] active:scale-[0.97] disabled:opacity-60 motion-reduce:transition-none"
            >
              {pending ? "…" : stepsLeftFromGuests ? t("questionsLeft", { count: stepsLeftFromGuests }) : t("continue")}
            </button>
          </motion.div>
        )}

        {step === "meals" && (
          <motion.div key="meals" {...stepMotion} className="mt-7 flex w-full flex-col gap-4">
            <h2 className="font-display text-center text-2xl font-semibold text-olive-deep">{t("mealsTitle")}</h2>
            {props.guests
              .filter((g) => props.events.some((e) => guestState[g.id].byEvent[e.id].attending === "yes"))
              .map((g) => {
                const mealEvents = props.events.filter(
                  (e) =>
                    guestState[g.id].byEvent[e.id].attending === "yes" &&
                    (mealsForEvent(e.id, g.age_type).length > 0 || guestState[g.id].byEvent[e.id].mealOptionId),
                );
                return (
                  <div key={g.id} className="rounded-2xl border border-[#e7e3d2] bg-white p-5">
                    <div className="flex items-center gap-2.5">
                      <h3 className="font-display flex-1 text-xl font-semibold text-olive-deep">
                        {g.first_name} {g.last_name}
                      </h3>
                      <span className="rounded-full bg-sage-band px-2.5 py-1 text-[10.5px] font-semibold tracking-wider text-olive">
                        {t(g.age_type)}
                      </span>
                    </div>
                    {mealEvents.map((e) => {
                      const options = mealsForEvent(e.id, g.age_type);
                      const previous = props.meals.find((m) => !m.is_active && m.id === guestState[g.id].byEvent[e.id].mealOptionId);
                      return (
                        <div key={e.id} className="mt-3.5">
                          {props.events.length > 1 && (
                            <p className="mb-2 text-[11px] font-semibold tracking-[0.14em] uppercase text-rose">
                              {e.name}
                            </p>
                          )}
                          {previous && (
                            <p className="mb-2 text-sm text-olive-deep">{t("previousMeal", { meal: mealName(previous, locale)! })}</p>
                          )}
                          <div className="flex flex-wrap gap-1.5">
                            {options.map((m) => {
                              const selected = guestState[g.id].byEvent[e.id]?.mealOptionId === m.id;
                              return (
                                <button
                                  key={m.id}
                                  type="button"
                                  onClick={() => setMeal(g.id, e.id, m.id)}
                                  className={`whitespace-nowrap rounded-full px-3.5 py-2 text-[12.5px] font-medium transition-colors duration-150 ${
                                    selected
                                      ? "bg-olive-deep text-cream"
                                      : "border border-[#d8d4c2] text-[#4a5147] hover:border-rose hover:text-rose"
                                  }`}
                                >
                                  {mealName(m, locale)}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                    <input
                      value={guestState[g.id].dietary}
                      onChange={(ev) =>
                        setGuestState((s) => ({ ...s, [g.id]: { ...s[g.id], dietary: ev.target.value } }))
                      }
                      placeholder={t("dietaryPlaceholder")}
                      className="mt-3 w-full rounded-[10px] border border-[#ddd9c4] bg-cream px-3.5 py-3 text-[13px] outline-none focus:border-olive"
                    />
                  </div>
                );
              })}
            {plusOnes
              .map((p, i) => ({ p, i }))
              .filter(
                ({ p }) =>
                  p.firstName.trim() &&
                  props.events.some(
                    (e) =>
                      (p.byEvent[e.id]?.attending ?? "yes") === "yes" &&
                      mealsForEvent(e.id, "adult").length > 0,
                  ),
              )
              .map(({ p, i }) => {
                const mealEvents = props.events.filter(
                  (e) =>
                    (p.byEvent[e.id]?.attending ?? "yes") === "yes" &&
                    mealsForEvent(e.id, "adult").length > 0,
                );
                return (
                  <div key={`p1-${i}`} className="rounded-2xl border border-[#e7e3d2] bg-white p-5">
                    <div className="flex items-center gap-2.5">
                      <h3 className="font-display flex-1 text-xl font-semibold text-olive-deep">
                        {p.firstName} {p.lastName}
                      </h3>
                      <span className="rounded-full bg-sage-band px-2.5 py-1 text-[10.5px] font-semibold tracking-wider text-olive">
                        {t("adult")}
                      </span>
                    </div>
                    {mealEvents.map((e) => (
                      <div key={e.id} className="mt-3.5">
                        {props.events.length > 1 && (
                          <p className="mb-2 text-[11px] font-semibold tracking-[0.14em] uppercase text-rose">
                            {e.name}
                          </p>
                        )}
                        <div className="flex flex-wrap gap-1.5">
                          {mealsForEvent(e.id, "adult").map((m) => {
                            const selected = p.byEvent[e.id]?.mealOptionId === m.id;
                            return (
                              <button
                                key={m.id}
                                type="button"
                                onClick={() => setPlusOneMeal(i, e.id, m.id)}
                                className={`whitespace-nowrap rounded-full px-3.5 py-2 text-[12.5px] font-medium transition-colors ${
                                  selected
                                    ? "bg-olive-deep text-cream"
                                    : "border border-[#d8d4c2] text-[#4a5147] hover:border-rose hover:text-rose"
                                }`}
                              >
                                {mealName(m, locale)}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                );
              })}
            {error && <p role="alert" className="text-center text-sm text-rose">{t(`errors.${error}`)}</p>}
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => back("guests")}
                className="rounded-xl border-[1.5px] border-[#d8d4c2] px-6 py-4 text-[15px] font-medium text-[#4a5147] transition-colors hover:border-rose hover:text-rose"
              >
                {t("back")}
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={() => advance(stepAfterMeals)}
                className="flex-1 rounded-xl bg-olive-deep py-4 text-[15px] font-semibold text-cream transition-all duration-200 hover:-translate-y-px hover:bg-rose hover:shadow-[0_8px_18px_rgba(177,117,101,0.35)] active:scale-[0.97] disabled:opacity-60 motion-reduce:transition-none"
              >
                {pending ? "…" : t("continue")}
              </button>
            </div>
          </motion.div>
        )}

        {step === "extras" && (
          <motion.div key="extras" {...stepMotion} className="mt-7 flex w-full flex-col gap-4">
            <h2 className="font-display text-center text-2xl font-semibold text-olive-deep">{t("extrasTitle")}</h2>
            {props.questions.map((q) => (
              <div key={q.id} className="rounded-2xl border border-[#e7e3d2] bg-white p-5">
                <p className="text-[14px] font-medium text-ink">{q.label[locale] ?? q.label.en}</p>
                {q.type === "boolean" ? (
                  <div className="mt-3 flex gap-2">
                    {[true, false].map((v) => (
                      <button
                        key={String(v)}
                        type="button"
                        onClick={() => setAnswers((a) => ({ ...a, [q.id]: v }))}
                        className={`flex-1 rounded-[10px] py-2.5 text-[13.5px] font-semibold transition-colors ${
                          answers[q.id] === v
                            ? "bg-olive-deep text-cream"
                            : "border-[1.5px] border-[#d8d4c2] text-[#4a5147] hover:border-rose"
                        }`}
                      >
                        {v ? t("yes") : t("no")}
                      </button>
                    ))}
                  </div>
                ) : (
                  <input
                    value={(answers[q.id] as string) ?? ""}
                    onChange={(ev) => setAnswers((a) => ({ ...a, [q.id]: ev.target.value }))}
                    placeholder={t("answerPlaceholder")}
                    className="mt-3 w-full rounded-[10px] border border-[#ddd9c4] bg-cream px-3.5 py-3 text-[13px] outline-none focus:border-olive"
                  />
                )}
              </div>
            ))}
            {error && <p role="alert" className="text-center text-sm text-rose">{t(`errors.${error}`)}</p>}
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => back(hasMealStep ? "meals" : "guests")}
                className="rounded-xl border-[1.5px] border-[#d8d4c2] px-6 py-4 text-[15px] font-medium text-[#4a5147] transition-colors hover:border-rose hover:text-rose"
              >
                {t("back")}
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={() => advance("review")}
                className="flex-1 rounded-xl bg-olive-deep py-4 text-[15px] font-semibold text-cream transition-all duration-200 hover:-translate-y-px hover:bg-rose hover:shadow-[0_8px_18px_rgba(177,117,101,0.35)] active:scale-[0.97] disabled:opacity-60 motion-reduce:transition-none"
              >
                {pending ? "…" : t("continue")}
              </button>
            </div>
          </motion.div>
        )}

        {step === "review" && (
          <motion.div key="review" {...stepMotion} className="mt-7 flex w-full flex-col gap-4">
            <h2 className="font-display text-center text-2xl font-semibold text-olive-deep">{t("reviewTitle")}</h2>
            <div className="rounded-2xl border border-[#e7e3d2] bg-white p-5 divide-y divide-[#f1f0ea]">
              {props.guests.map((g) => (
                <div key={g.id} className="py-3.5 first:pt-0 last:pb-0">
                  <p className="text-[14px] font-semibold text-ink">
                    {g.first_name} {g.last_name}
                  </p>
                  <div className="mt-2 space-y-1.5">
                    {props.events.map((e) => {
                      const entry = guestState[g.id].byEvent[e.id];
                      const attending = entry?.attending === "yes";
                      const hasMeals = !!entry?.mealOptionId || mealsForEvent(e.id, g.age_type).length > 0;
                      const meal = props.meals.find((m) => m.id === entry?.mealOptionId);
                      return (
                        <div key={e.id} className="flex items-center justify-between gap-2 text-[13px]">
                          <span className="text-[#5c6151]">{e.name}</span>
                          <span className={`font-medium ${attending ? "text-olive" : "text-rose"}`}>
                            {attending
                              ? `${t("reviewAttending")}${
                                  hasMeals
                                    ? meal
                                      ? ` · ${mealName(meal, locale)}`
                                      : ` · ${t("reviewNoMeal")}`
                                    : ""
                                }`
                              : t("reviewDeclining")}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
              {plusOnes
                .filter((p) => p.firstName.trim())
                .map((p, i) => (
                  <div key={i} className="py-3.5 first:pt-0 last:pb-0">
                    <p className="text-[14px] font-semibold text-ink">
                      {p.firstName} {p.lastName}
                    </p>
                    <div className="mt-2 space-y-1.5">
                      {props.events.map((e) => {
                        const entry = p.byEvent[e.id];
                        const attending = (entry?.attending ?? "yes") === "yes";
                        const hasMeals = mealsForEvent(e.id, "adult").length > 0;
                        const meal = props.meals.find((m) => m.id === entry?.mealOptionId);
                        return (
                          <div key={e.id} className="flex items-center justify-between gap-2 text-[13px]">
                            <span className="text-[#5c6151]">{e.name}</span>
                            <span className={`font-medium ${attending ? "text-olive" : "text-rose"}`}>
                              {attending
                                ? `${t("reviewAttending")}${
                                    hasMeals
                                      ? meal
                                        ? ` · ${mealName(meal, locale)}`
                                        : ` · ${t("reviewNoMeal")}`
                                      : ""
                                  }`
                                : t("reviewDeclining")}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
            </div>
            {error && <p role="alert" className="text-center text-sm text-rose">{t(`errors.${error}`)}</p>}
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => back(props.questions.length ? "extras" : hasMealStep ? "meals" : "guests")}
                className="rounded-xl border-[1.5px] border-[#d8d4c2] px-6 py-4 text-[15px] font-medium text-[#4a5147] transition-colors hover:border-rose hover:text-rose"
              >
                {t("back")}
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={() => advance("confirmed")}
                className="flex-1 rounded-xl bg-olive-deep py-4 text-[15px] font-semibold text-cream transition-all duration-200 hover:-translate-y-px hover:bg-rose hover:shadow-[0_8px_18px_rgba(177,117,101,0.35)] active:scale-[0.97] disabled:opacity-60 motion-reduce:transition-none"
              >
                {pending ? "…" : t("submit")}
              </button>
            </div>
          </motion.div>
        )}

        {step === "confirmed" && (
          <motion.div
            key="confirmed"
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={spring}
            className="mt-10 flex w-full flex-col items-center gap-3 text-center"
          >
            <Petals />
            <h2 className="font-display text-4xl font-medium text-olive-deep">{t("confirmedTitle")}</h2>
            <p className="max-w-[300px] text-[14px] leading-relaxed text-[#5c6151]">
              {t("confirmedBody")}
            </p>
            {deadlineText && (
              <p className="text-[12.5px] text-[#75796a]">{t("confirmedEdit", { date: deadlineText })}</p>
            )}
          </motion.div>
        )}
      </AnimatePresence>
      </fieldset>
      {step !== "confirmed" && (
        <p className="mt-4 text-center text-xs text-[#5c6151]">{t("saveOnSend")}</p>
      )}
    </div>
  );
}

const stepMotion = {
  initial: { opacity: 0, x: 24 },
  animate: { opacity: 1, x: 0 },
  exit: { opacity: 0, x: -24 },
  transition: spring,
};

export function RsvpUnavailable({ reason, tableInfo }: {
  reason: "loadFailed" | "errors.invitation_unavailable" | "deadlinePassed";
  tableInfo?: GuestTableInfo;
}) {
  const t = useTranslations("flow");
  return (
    <div className="mx-auto flex w-full max-w-[420px] flex-col items-center gap-5 px-6 pt-16 text-center">
      <h1 className="font-display text-4xl font-medium text-olive-deep">Juliet &amp; Juan</h1>
      <p role="alert" className="text-[15px] leading-relaxed text-[#5c6151]">{t(reason)}</p>
      {tableInfo && <TableReveal info={tableInfo} />}
      {reason !== "deadlinePassed" && (
        <button type="button" onClick={() => window.location.reload()} className="w-full rounded-xl bg-olive-deep py-4 font-semibold text-cream">
          {t("reload")}
        </button>
      )}
      <a href="/rsvp" className="font-medium text-olive-deep underline underline-offset-4">{t("backToSearch")}</a>
    </div>
  );
}

function TableReveal({ info }: { info: NonNullable<GuestTableInfo> }) {
  const t = useTranslations("flow");
  const shown = info.mates.slice(0, 4);
  const extra = info.mates.length - shown.length;
  return (
    <div className="mt-6 w-full rounded-2xl border border-[#e7e3d2] bg-white p-5 text-center">
      <p className="text-[10.5px] font-semibold tracking-[0.18em] text-rose">{t("yourTable")}</p>
      <p className="font-display mt-1 text-2xl font-medium text-olive-deep">
        {t("yourTableTitle", { name: info.guestName, table: info.tableName })}
      </p>
      {shown.length > 0 && (
        <>
          <p className="mt-3 text-[10.5px] font-semibold tracking-widest text-muted">{t("seatedWith")}</p>
          <div className="mt-2 flex flex-wrap justify-center gap-1.5">
            {shown.map((m, i) => (
              <span key={i} className="rounded-full bg-cream px-3 py-1.5 text-[12px] font-medium text-olive-deep">
                {m.first_name} {m.last_name}
              </span>
            ))}
            {extra > 0 && (
              <span className="rounded-full border border-dashed border-[#d8d4c2] px-3 py-1.5 text-[12px] text-[#75796a]">
                {t("more", { count: extra })}
              </span>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/** One-time drifting petals on the confirmation screen (skipped under reduced motion). */
function Petals() {
  const petals = [0, 1, 2, 3, 4, 5];
  return (
    <div aria-hidden className="pointer-events-none relative h-0 w-full motion-reduce:hidden">
      {petals.map((i) => (
        <motion.span
          key={i}
          initial={{ opacity: 0, y: -30, x: (i - 2.5) * 44, rotate: 0 }}
          animate={{ opacity: [0, 1, 1, 0], y: 130, rotate: i % 2 ? 100 : -80 }}
          transition={{ duration: 2.6 + i * 0.25, delay: i * 0.12, ease: "easeInOut" }}
          className="absolute left-1/2 top-0 block h-3 w-2.5 rounded-full"
          style={{ backgroundColor: i % 2 ? "#C68E86" : "#E9B7AC", borderRadius: "60% 40% 55% 45%" }}
        />
      ))}
    </div>
  );
}
