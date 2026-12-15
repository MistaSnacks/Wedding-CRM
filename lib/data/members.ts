import type { WeddingScope } from "./scope";

export type MemberRole = "owner" | "editor" | "viewer";

export type Member = {
  userId: string;
  email: string;
  role: MemberRole;
  createdAt: string;
  /** True for the row belonging to the admin viewing the page. */
  isSelf?: boolean;
};

const ROLES: MemberRole[] = ["owner", "editor", "viewer"];
export function isRole(v: string): v is MemberRole {
  return (ROLES as string[]).includes(v);
}

/**
 * Members of a wedding, joined to their auth email.
 *
 * `wedding_members` lives in the public schema but `auth.users` is not
 * reachable through PostgREST, so email is resolved via the Auth admin API
 * (service role) and joined in memory. Fine at wedding scale (a handful of
 * admins); revisit if membership ever grows large.
 */
export async function list(scope: WeddingScope): Promise<Member[]> {
  const { data: rows, error } = await scope.db
    .from("wedding_members")
    .select("user_id, role, created_at")
    .eq("wedding_id", scope.weddingId)
    .order("created_at", { ascending: true });
  if (error) throw new Error(error.message);

  const { data: userList, error: uErr } = await scope.db.auth.admin.listUsers({ perPage: 1000 });
  if (uErr) throw new Error(uErr.message);
  const emailById = new Map(userList.users.map((u) => [u.id, u.email ?? ""]));

  return (rows ?? []).map((r) => ({
    userId: r.user_id as string,
    email: emailById.get(r.user_id as string) ?? "(unknown)",
    role: r.role as MemberRole,
    createdAt: r.created_at as string,
  }));
}

export type InviteResult = { userId: string; created: boolean; emailed: boolean };

/**
 * Invite someone to this wedding's dashboard, idempotently.
 *
 * New address → create the auth user (Supabase sends the branded invite email,
 * routed through Resend SMTP). Existing address → skip the email and just grant
 * access. Either way the membership row is upserted, so re-inviting is safe and
 * never consumes a duplicate.
 */
export async function invite(
  scope: WeddingScope,
  args: { email: string; role: MemberRole; actorId: string; redirectTo?: string },
): Promise<InviteResult> {
  const email = args.email.trim().toLowerCase();
  if (!email.includes("@")) throw new Error("A valid email address is required.");

  let userId: string | null = null;
  let created = false;
  let emailed = false;

  const { data: invited, error: inviteErr } = await scope.db.auth.admin.inviteUserByEmail(email, {
    redirectTo: args.redirectTo,
  });

  if (!inviteErr && invited?.user) {
    userId = invited.user.id;
    created = true;
    emailed = true;
  } else {
    // Already registered (or invite blocked): find the existing user and just
    // grant access. Their sign-in path is the normal magic link at /admin/login.
    const { data: userList, error: listErr } = await scope.db.auth.admin.listUsers({ perPage: 1000 });
    if (listErr) throw new Error(inviteErr?.message ?? listErr.message);
    const existing = userList.users.find((u) => u.email?.toLowerCase() === email);
    if (!existing) throw new Error(inviteErr?.message ?? `Could not invite ${email}.`);
    userId = existing.id;
  }

  await changeMember(scope, userId, args.role, args.actorId);
  return { userId: userId!, created, emailed };
}

// The database locks the wedding before it counts owners. Re-inviting
// an existing account must respect the same rule as a change of role.
async function changeMember(scope: WeddingScope, userId: string, role: MemberRole | null, actorId: string) {
  const { error } = await scope.db.rpc("manage_wedding_member", {
    p_wedding_id: scope.weddingId,
    p_user_id: userId,
    p_role: role,
    p_actor_id: actorId,
    p_remove: role === null,
  });
  if (error) throw new Error(error.message);
}

export async function setRole(
  scope: WeddingScope,
  args: { userId: string; role: MemberRole; actorId: string },
) {
  const { error } = await scope.db.rpc("change_existing_role", {
    p_wedding: scope.weddingId, p_actor: args.actorId, p_user: args.userId, p_role: args.role,
  });
  if (error) throw new Error(error.message);
}

export async function remove(scope: WeddingScope, args: { userId: string; actorId: string }) {
  await changeMember(scope, args.userId, null, args.actorId);
}
