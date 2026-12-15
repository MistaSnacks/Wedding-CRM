import { notFound } from "next/navigation";
import { defaultScope } from "@/lib/data/scope";
import { getRsvpContext } from "@/lib/data/rsvp";
import * as seating from "@/lib/data/seating";
import { RsvpFlow, RsvpUnavailable } from "@/components/guest/RsvpFlow";

export type GuestTableInfo = {
  guestName: string;
  tableName: string;
  mates: Array<{ first_name: string; last_name: string }>;
} | null;

export default async function HouseholdRsvpPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const scope = defaultScope();
  let context;
  try {
    context = await getRsvpContext(scope, token);
  } catch {
    return <RsvpUnavailable reason="loadFailed" />;
  }
  if (!context) notFound();
  const { household, guests, events } = context;

  let tableInfo: GuestTableInfo = null;
  const publishedEvent = events.find((e) => e.seating_published_at);
  if (publishedEvent) {
    for (const g of guests) {
      const t = await seating.guestTable(scope, g.id, publishedEvent.id);
      if (t) {
        tableInfo = { guestName: g.first_name, tableName: t.tableName, mates: t.mates };
        break;
      }
    }
  }

  return (
    <RsvpFlow
      key={token}
      token={token}
      revision={household.rsvp_revision}
      household={{
        displayName: household.display_name,
        maxPartySize: household.max_party_size,
        plusOneSlots: household.plus_one_slots,
        preferredLocale: household.preferred_locale,
      }}
      guests={guests.map(({ rsvp_client_id, ...guest }) => guest)}
      events={events}
      meals={context.meals}
      questions={context.questions}
      responses={context.responses}
      deadline={context.deadline}
      timeZone={context.timeZone}
      deadlinePassed={context.deadlinePassed}
      tableInfo={tableInfo}
    />
  );
}
