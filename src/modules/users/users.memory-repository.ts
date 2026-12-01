import type { InMemoryStore } from '../../db/memory-store';
import type { AppLogger } from '../../utils/logger';
import type { IUsersRepository, UserRole } from './users.types';

export class InMemoryUsersRepository implements IUsersRepository {
  constructor(
    private readonly store: InMemoryStore,
    private readonly logger: AppLogger,
  ) {}

  async findRole(userId: string): Promise<UserRole | null> {
    const role = this.store.users.get(userId) ?? null;
    this.logger.debug({ found: role !== null }, 'users.findRole');
    return role;
  }
}
