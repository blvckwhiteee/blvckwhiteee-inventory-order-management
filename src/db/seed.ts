import { createLogger } from '../utils/logger';
import { DEMO_INVENTORY, DEMO_STAFF, DEMO_USER } from './demo-data';
import { createPrismaClient } from './prisma';

/**
 * Idempotent demo seed (`npm run db:seed`): a demo customer, a staff user and inventory with
 * fixed ids from demo-data.ts. Existing rows are left untouched.
 */
const logger = createLogger();
const prisma = createPrismaClient(process.env.DATABASE_URL, logger);

const seed = async (): Promise<void> => {
  const users = await prisma.user.createMany({
    data: [DEMO_USER, DEMO_STAFF],
    skipDuplicates: true,
  });
  const items = await prisma.inventory.createMany({
    data: [...DEMO_INVENTORY],
    skipDuplicates: true,
  });
  logger.info({ usersCreated: users.count, itemsCreated: items.count }, 'demo data seeded');
};

seed()
  .then(() => prisma.$disconnect())
  .catch(async (err: unknown) => {
    logger.fatal({ err }, 'seed failed');
    await prisma.$disconnect();
    process.exit(1);
  });
