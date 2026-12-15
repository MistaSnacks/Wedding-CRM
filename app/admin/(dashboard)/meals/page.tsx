import { requireAdmin } from "@/lib/admin-auth";
import { forWedding } from "@/lib/data/scope";
import { reportData } from "@/lib/reports/guest";

export const dynamic = "force-dynamic";

export default async function MealsPage() {
  const scope = forWedding((await requireAdmin()).weddingId);
  const { guests, attending, events, meals, seat } = await reportData(scope, "caterer");
  const missing = [...new Set(attending.filter(r => !r.meal_option_id).map(r => r.guest_id))]
    .map(id => guests.get(id)!.g);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center gap-3">
        <div className="flex-1">
          <h1 className="text-[22px] font-semibold text-ink">Meals</h1>
          <p className="mt-0.5 text-[13.5px] text-[#6b7167]">
            Tracked per guest · {missing.length} attending guests still missing a meal
          </p>
        </div>
        <a
          href="/api/export/caterer"
          className="rounded-lg bg-olive-deep px-4 py-2.5 text-[13.5px] font-semibold text-cream transition-all duration-200 hover:-translate-y-px hover:bg-rose hover:shadow-[0_8px_18px_rgba(177,117,101,0.35)] active:scale-[0.97] motion-reduce:transition-none"
        >
          Caterer export
        </a>
      </div>

      {events.map((event) => {
        const eventResponses = attending.filter(r => r.event_id === event.id);
        return (
          <div key={event.id} className="rounded-xl border border-hairline p-5">
            <h2 className="text-[14.5px] font-semibold text-ink">
              {event.name} <span className="font-normal text-muted">· {eventResponses.length} attending</span>
            </h2>
            <div className="mt-3 flex flex-col gap-2">
              {meals.map((m) => {
                const chosen = eventResponses.filter((r) => r.meal_option_id === m.id);
                if (!chosen.length && m.event_id && m.event_id !== event.id) return null;
                return (
                  <details key={m.id} className="group rounded-[10px] border border-[#f1f0ea] px-4 py-3">
                    <summary className="flex cursor-pointer list-none items-center gap-3">
                      <span className="w-28 text-[13.5px] font-medium text-ink">{m.name}</span>
                      <span className="h-1.5 flex-1 rounded-full bg-[#f0efe3]">
                        <span
                          className="block h-1.5 rounded-full bg-olive"
                          style={{ width: `${Math.min(100, (chosen.length / Math.max(1, eventResponses.length)) * 100)}%` }}
                        />
                      </span>
                      <span className="w-8 text-right text-[14px] font-semibold text-ink">{chosen.length}</span>
                    </summary>
                    <div className="mt-2.5 flex flex-col gap-1 border-t border-[#f1f0ea] pt-2.5">
                      {chosen.map((r) => {
                        const g = guests.get(r.guest_id)?.g;
                        if (!g) return null;
                        return (
                          <div key={r.guest_id} className="flex items-center gap-3 text-[12.5px]">
                            <span className="w-44 font-medium text-ink">{g.first_name} {g.last_name}</span>
                            <span className="w-24 text-muted">{seat(r)?.name ?? "—"}</span>
                            <span className="text-rose-deep">
                              {[g.dietary_restrictions, g.allergies].filter(Boolean).join(" · ")}
                            </span>
                          </div>
                        );
                      })}
                      {!chosen.length && <p className="text-[12.5px] text-muted">No one yet.</p>}
                    </div>
                  </details>
                );
              })}
            </div>
          </div>
        );
      })}

      {missing.length > 0 && (
        <div className="rounded-xl border border-blush-border bg-blush p-5">
          <h2 className="text-[14.5px] font-semibold text-rose-deep">Missing meal choices</h2>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {missing.map((g) => (
              <a
                key={g.id}
                href={`/admin/guests/${g.household_id}`}
                className="rounded-full bg-white px-3 py-1.5 text-[12.5px] font-medium text-rose-deep hover:text-rose"
              >
                {g.first_name} {g.last_name}
              </a>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
