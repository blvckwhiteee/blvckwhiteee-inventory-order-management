import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { Pool } from 'pg';

export const createPrismaClient = (connectionString: string | undefined): PrismaClient =>
  new PrismaClient({ adapter: new PrismaPg(new Pool({ connectionString })) });
