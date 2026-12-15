"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireEditor } from "@/lib/admin-auth";
import { forWedding } from "@/lib/data/scope";
import * as households from "@/lib/data/households";
import * as guests from "@/lib/data/guests";
import * as rsvpData from "@/lib/data/rsvp";
import { normalizeHouseholdRules } from "@/lib/domain/invitation-rules";
import { resolveAddressUpdate } from "@/lib/domain/mailing-address";
import type { AgeType } from "@/lib/types";

export async function createHousehold(formData: FormData): Promise<void> {
  const admin = await requireEditor();
  const scope = forWedding(admin.weddingId);

  const displayName = String(formData.get("display_name") ?? "").trim();
  if (!displayName) redirect("/admin/guests?new=1");

  const guestNames = String(formData.get("guest_names") ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      const [first, ...rest] = line.split(/\s+/);
      return { firstName: first, lastName: rest.join(" ") || "—" };
    });

  if (!guestNames.length) redirect("/admin/guests?new=1&error=missing_guests");

  // A household must always be able to use what it was granted: raise
  // max_party_size so named guests + plus-one slots fit.
  const rules = normalizeHouseholdRules(
    {
      maxPartySize: Number(formData.get("max_party_size") ?? 2),
      plusOneSlots: Number(formData.get("plus_one_slots") ?? 0),
    },
    guestNames.length,
  );

  await households.createWithGuests(
    scope,
    {
      displayName,
      primaryContactName: String(formData.get("primary_contact_name") ?? "").trim() || undefined,
      email: String(formData.get("email") ?? "").trim() || undefined,
      phone: String(formData.get("phone") ?? "").trim() || undefined,
      ...rules,
      preferredLocale: String(formData.get("preferred_locale") ?? "en"),
      guests: guestNames,
      operationId: String(formData.get("operation_id") ?? crypto.randomUUID()),
    },
    admin.userId,
  );

  revalidatePath("/admin/guests");
  redirect("/admin/guests");
}

export async function updateHousehold(householdId: string, revision: string, formData: FormData): Promise<void> {
  const admin = await requireEditor();
  const scope = forWedding(admin.weddingId);
  const rules = normalizeHouseholdRules(
    {
      maxPartySize: Number(formData.get("max_party_size") ?? 2),
      plusOneSlots: Number(formData.get("plus_one_slots") ?? 0),
    },
    await guests.countNamed(scope, householdId),
  );
  // The form carries the address it was rendered with; comparing against it
  // means an untouched textarea never overwrites (or re-sources) the stored value.
  const addressUpdate = resolveAddressUpdate(
    { raw: String(formData.get("mailing_address_prev") ?? ""), source: "admin" },
    String(formData.get("mailing_address") ?? ""),
  );
  const result = await households.update(
    scope,
    householdId,
    {
      display_name: String(formData.get("display_name") ?? "").trim() || undefined,
      email: String(formData.get("email") ?? "") || null,
      phone: String(formData.get("phone") ?? "") || null,
      max_party_size: rules.maxPartySize,
      plus_one_slots: rules.plusOneSlots,
      internal_notes: String(formData.get("internal_notes") ?? "") || null,
      ...(addressUpdate !== undefined ? { mailing_address: addressUpdate } : {}),
    },
    admin.userId, revision,
  );
  if (result !== "saved") redirect(`/admin/guests/${householdId}?error=${result}`);
  revalidatePath(`/admin/guests/${householdId}`);
}

export async function addGuest(householdId: string, formData: FormData): Promise<void> {
  const admin = await requireEditor();
  const scope = forWedding(admin.weddingId);
  const firstName = String(formData.get("first_name") ?? "").trim();
  if (!firstName) return;
  await guests.create(
    scope,
    {
      householdId,
      operationId: String(formData.get("operation_id") ?? crypto.randomUUID()),
      firstName,
      lastName: String(formData.get("last_name") ?? "").trim() || "—",
      ageType: (String(formData.get("age_type") ?? "adult") as AgeType) ?? "adult",
      relationship: String(formData.get("relationship") ?? "") || undefined,
    },
    admin.userId,
  );
  revalidatePath("/admin/guests");
  revalidatePath(`/admin/guests/${householdId}`);
}

export async function deleteHousehold(householdId: string): Promise<void> {
  const admin = await requireEditor();
  const scope = forWedding(admin.weddingId);
  await households.remove(scope, householdId, admin.userId);
  revalidatePath("/admin/guests");
  redirect("/admin/guests");
}

export async function removeGuest(householdId: string, guestId: string): Promise<void> {
  const admin = await requireEditor();
  const scope = forWedding(admin.weddingId);
  try {
    await guests.remove(scope, householdId, guestId, admin.userId);
  } catch (error) {
    if (error instanceof Error && error.message === "last_guest") {
      redirect(`/admin/guests/${householdId}?error=last_guest`);
    }
    throw error;
  }
  revalidatePath("/admin/guests");
  revalidatePath(`/admin/guests/${householdId}`);
}

/** Admin RSVPs on a household's behalf — same rules engine, via 'admin'. */
export async function adminSetResponse(
  householdId: string,
  guestId: string,
  eventId: string,
  attending: "yes" | "no" | "pending",
  mealOptionId: string | null,
  revision: string,
): Promise<void> {
  const admin = await requireEditor();
  const scope = forWedding(admin.weddingId);
  try {
    await rsvpData.submitAdminResponse(scope, householdId, {
      guest_id: guestId, event_id: eventId, attending, meal_option_id: attending === "yes" ? mealOptionId : null,
    }, revision, admin.userId);
  } catch (error) {
    if (error instanceof rsvpData.RsvpValidationError && error.code === "rsvp_changed") {
      redirect(`/admin/guests/${householdId}?error=changed`);
    }
    throw error;
  }
  revalidatePath(`/admin/guests/${householdId}`);
}
