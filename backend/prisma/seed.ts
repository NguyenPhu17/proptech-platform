import { PrismaClient, UserRole } from '@prisma/client';
import * as bcrypt from 'bcrypt';

const BCRYPT_SALT_ROUNDS = 10;

interface SeedUserConfig {
  emailEnvKey: string;
  passwordEnvKey: string;
  fullName: string;
  role: UserRole;
}

const SEED_USERS: SeedUserConfig[] = [
  {
    emailEnvKey: 'SEED_OWNER_EMAIL',
    passwordEnvKey: 'SEED_OWNER_PASSWORD',
    fullName: 'System Owner',
    role: UserRole.OWNER,
  },
  {
    emailEnvKey: 'SEED_MANAGER_EMAIL',
    passwordEnvKey: 'SEED_MANAGER_PASSWORD',
    fullName: 'Building Manager',
    role: UserRole.MANAGER,
  },
  {
    emailEnvKey: 'SEED_TENANT_EMAIL',
    passwordEnvKey: 'SEED_TENANT_PASSWORD',
    fullName: 'Sample Tenant',
    role: UserRole.TENANT,
  },
];

function getRequiredEnv(key: string): string {
  const value = process.env[key]?.trim();
  if (!value) {
    throw new Error(`Missing required seed environment variable: ${key}`);
  }
  return value;
}

async function seed(): Promise<void> {
  const prisma = new PrismaClient();
  try {
    for (const userConfig of SEED_USERS) {
      const email = getRequiredEnv(userConfig.emailEnvKey).toLowerCase();
      const plainPassword = getRequiredEnv(userConfig.passwordEnvKey);
      const passwordHash = await bcrypt.hash(plainPassword, BCRYPT_SALT_ROUNDS);

      await prisma.user.upsert({
        where: { email },
        update: {
          passwordHash,
          fullName: userConfig.fullName,
          role: userConfig.role,
          isActive: true,
        },
        create: {
          email,
          passwordHash,
          fullName: userConfig.fullName,
          role: userConfig.role,
          isActive: true,
        },
      });

      console.log(
        JSON.stringify({
          action: 'seed.user.upserted',
          role: userConfig.role,
          email,
          status: 'SUCCESS',
        }),
      );
    }
  } finally {
    await prisma.$disconnect();
  }
}

seed().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(
    JSON.stringify({
      action: 'seed.failed',
      status: 'ERROR',
      error: message,
    }),
  );
  process.exit(1);
});
