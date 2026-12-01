export type UserRole = 'CUSTOMER' | 'STAFF';

export interface IUsersRepository {
  /** Role of a known user, or null when the user does not exist. */
  findRole(userId: string): Promise<UserRole | null>;
}

/** Access checks for the user who initiated the current request (from context). */
export interface IAccessService {
  /** Returns the initiator's id, or throws 400 (no x-user-id) / 403 (unknown or other role). */
  requireRole(role: UserRole): Promise<string>;
}
