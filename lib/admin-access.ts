// The server-controlled ID pins access to the existing account. An email alone,
// a display name, client claims or a newly registered replacement never suffice.
export function isAdminIdentity(user: { userId: string; email: string } | null, configuredId?: string, configuredEmail?: string) {
  return Boolean(user && configuredId && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(configuredId)
    && configuredEmail?.trim() && user.userId === configuredId
    && user.email.trim().toLowerCase() === configuredEmail.trim().toLowerCase());
}

export function canManageTitle(user: { userId: string; isAdmin: boolean }, ownerId: unknown) {
  return user.isAdmin || ownerId === user.userId;
}
