import { requireAdmin } from "@/lib/admin-auth";
import { forWedding } from "@/lib/data/scope";
import { reportData } from "@/lib/reports/guest";

export const dynamic = "force-dynamic";

/** Place cards: name + seat + meal marker, grouped by table. */
export default async function PlaceCardsPage() {
  const admin = await requireAdmin();
  const scope = forWedding(admin.weddingId);
  const { seated, events } = await reportData(scope, "seating");
  const byTable = new Map<string, Array<{ name: string; meal: string; seat: number | null }>>();
  for (const { g, event, seat, meal } of seated) {
    const label = events.length > 1 ? `${event} · ${seat.name}` : seat.name;
    if (!byTable.has(label)) byTable.set(label, []);
    byTable.get(label)!.push({ name: `${g.first_name} ${g.last_name}`, meal, seat: seat.seat_number });
  }

  const sorted = [...byTable.entries()].sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }));

  return (
    <div className="bg-white p-8">
      <div className="no-print mb-6 flex items-center gap-3">
        <h1 className="flex-1 text-lg font-semibold text-ink">Place cards</h1>
        <p className="text-sm text-muted">Print (⌘P) → Save as PDF</p>
      </div>
      {sorted.map(([tableName, cards]) => (
        <div key={tableName} className="mb-8" style={{ breakInside: "avoid" }}>
          <h2 className="no-print mb-3 text-sm font-semibold tracking-wider text-muted uppercase">{tableName}</h2>
          <div className="grid grid-cols-4 gap-4">
            {cards.map((c, i) => (
              <div
                key={i}
                className="flex aspect-[3.5/2] flex-col items-center justify-center gap-1 rounded border border-[#d8d4c2] p-4 text-center"
                style={{ breakInside: "avoid" }}
              >
                <span className="font-display text-lg font-medium text-olive-deep">{c.name}</span>
                <span className="text-[10px] font-semibold tracking-[0.12em] text-muted uppercase">
                  {tableName}
                  {c.seat ? ` · Seat ${c.seat}` : ""}
                </span>
                {c.meal && <span className="text-[10px] font-medium text-rose">{c.meal}</span>}
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
