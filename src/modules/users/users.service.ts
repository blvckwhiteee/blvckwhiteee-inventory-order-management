import { AppError } from '../../utils/AppError';
import { requireUserId } from '../../utils/context';
import type { AppLogger } from '../../utils/logger';
import type { IAccessService, IUsersRepository, UserRole } from './users.types';

export class UsersService implements IAccessService {
  constructor(
    private readonly usersRepository: IUsersRepository,
    private readonly logger: AppLogger,
  ) {}

  async requireRole(role: UserRole): Promise<string> {
    const userId = requireUserId();
    const actual = await this.usersRepository.findRole(userId);
    if (actual !== role) {
      // Unknown users get the same 403 as other roles, so ids cannot be probed.
      this.logger.warn({ requiredRole: role, actualRole: actual }, 'access denied');
      throw new AppError(403, `This operation requires the ${role} role`, 'FORBIDDEN');
    }
    return userId;
  }
}
