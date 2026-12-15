import { cookies } from "next/headers";
import {
  GUEST_COOKIE,
  GUEST_SESSION_MAX_AGE_SEC,
  signGuestSession,
} from "./guest-session-core";

export async function createGuestSession(householdId: string, weddingId: string): Promise<void> {
  const token = await signGuestSession({ householdId, weddingId });
  const store = await cookies();
  store.set(GUEST_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: GUEST_SESSION_MAX_AGE_SEC,
    path: "/",
  });
}
