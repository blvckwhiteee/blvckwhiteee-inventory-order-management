import type { PrismaUnitOfWork } from '../../db/prisma-unit-of-work';
import type { AppLogger } from '../../utils/logger';
import type { IUsersRepository, UserRole } from './users.types';

export class PrismaUsersRepository implements IUsersRepository {
  constructor(
    private readonly unitOfWork: PrismaUnitOfWork,
    private readonly logger: AppLogger,
  ) {}

  async findRole(userId: string): Promise<UserRole | null> {
    const user = await this.unitOfWork.client.user.findUnique({
      where: { id: userId },
      select: { role: true },
    });
    this.logger.debug({ found: Boolean(user) }, 'users.findRole');
    return user?.role ?? null;
  }
}
