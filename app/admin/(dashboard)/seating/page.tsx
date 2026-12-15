import { requireAdmin } from "@/lib/admin-auth";
import { forWedding } from "@/lib/data/scope";
import * as households from "@/lib/data/households";
import { liveResponses } from "@/lib/data/event-rules";
import * as seating from "@/lib/data/seating";
import { SeatingCanvas } from "@/components/admin/SeatingCanvas";
import * as facts from "@/lib/data/guest-facts";

export const dynamic = "force-dynamic";

export default async function SeatingPage({
  searchParams,
}: {
  searchParams: Promise<{ event?: string }>;
}) {
  const params = await searchParams;
  const scope = forWedding((await requireAdmin()).weddingId);

  const allEvents = await facts.events(scope);
  const event = allEvents.find((e) => e.id === params.event) ?? allEvents[allEvents.length - 1];

  if (!event) {
    return <p className="text-sm text-muted">Create an event first (seed data provides Ceremony + Reception).</p>;
  }

  const [tables, assignments, hhs, responses, invites, meals] = await Promise.all([
    seating.listTables(scope, event.id),
    seating.listAssignments(scope, event.id),
    households.list(scope),
    facts.replies(scope, event.id),
    facts.invites(scope, event.id),
    facts.meals(scope),
  ]);
  const live = liveResponses(responses, invites, hhs.flatMap(h => h.guests));

  return (
    <SeatingCanvas
      event={event}
      allEvents={allEvents}
      tables={tables}
      assignments={assignments}
      householdsWithGuests={hhs.map((h) => ({
        id: h.id,
        displayName: h.display_name,
        guests: h.guests.map((g) => ({
          id: g.id,
          name: `${g.first_name} ${g.last_name}`,
          ageType: g.age_type,
          origin: g.origin,
          dietary: Boolean(g.dietary_restrictions || g.allergies),
        })),
      }))}
      responses={live}
      meals={meals}
    />
  );
}
