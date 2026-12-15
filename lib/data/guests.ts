import type { WeddingScope } from "./scope";
import type { GuestRow, AgeType } from "@/lib/types";
import * as activity from "./activity";
import { invalidateCache } from "@/lib/limiter";

/**
 * Overview's numbers are cached for 60s (`metrics.overview`). Dropping that
 * cache belongs here, next to the write, rather than in the server actions:
 * a data-layer call site cannot be forgotten by the next feature that adds a
 * guest, and a dashboard that is a minute behind the edit the user just made
 * reads as a bug in the edit.
 */
function invalidateMetrics(scope: WeddingScope): void {
  invalidateCache(`metrics:${scope.weddingId}`);
}

export async function create(
  scope: WeddingScope,
  g: {
    householdId: string;
    firstName: string;
    lastName: string;
    ageType?: AgeType;
    relationship?: string;
    operationId?: string;
  },
  actorId?: string,
): Promise<GuestRow> {
  // The RPC locks the household, raises its cap and records the addition.
  // The RSVP trigger creates pending replies for each invitation.
  const { operationId, ...record } = g;
  const { data, error } = await scope.db.rpc("create_guest_atomic", {
    p_wedding_id: scope.weddingId,
    p_input: record,
    p_actor_id: actorId ?? null,
    p_operation_id: operationId ?? crypto.randomUUID(),
  });
  if (error) throw new Error(error.message);
  invalidateMetrics(scope);
  return data as GuestRow;
}

export async function countNamed(scope: WeddingScope, householdId: string): Promise<number> {
  const { count, error } = await scope.db
    .from("guests")
    .select("id", { count: "exact", head: true })
    .eq("wedding_id", scope.weddingId)
    .eq("household_id", householdId)
    .eq("origin", "named");
  if (error) throw new Error(error.message);
  return count ?? 0;
}

export async function remove(scope: WeddingScope, householdId: string, id: string, actorId?: string): Promise<void> {
  const { data, error } = await scope.db
    .from("guests")
    .delete()
    .eq("wedding_id", scope.weddingId)
    .eq("household_id", householdId)
    .eq("id", id)
    .select("household_id, first_name, last_name")
    .single();
  if (error) throw new Error(error.message);
  invalidateMetrics(scope);
  await activity.log(scope, {
    householdId: data.household_id,
    actorType: "admin",
    actorId,
    action: "guest.removed",
    payload: { name: `${data.first_name} ${data.last_name}` },
  });
}
