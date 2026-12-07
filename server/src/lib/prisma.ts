import { PrismaClient as PC } from '@prisma/client';

const globalForPrisma = globalThis as unknown as {
  prisma: PC | undefined;
};

export const prisma =
  globalForPrisma.prisma ??
  new PC({
    log: ['error', 'warn'],
  });

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = prisma;
