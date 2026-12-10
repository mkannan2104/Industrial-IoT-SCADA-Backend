/**
 * Seeds local development users. Idempotent: existing users are left untouched.
 * Plants, gateways, devices and tags are created through the API by `npm run demo:setup`,
 * which exercises the real provisioning path (including broker credentials).
 */
import argon2 from 'argon2';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, type Role } from '../generated/prisma/client.js';
import { loadEnvFiles } from '../config/load-env.js';
import { passwordSchema } from '@industrix/contracts';

loadEnvFiles();

const users: { email?: string; password?: string; fullName: string; role: Role }[] = [
  { email: process.env.SEED_ADMIN_EMAIL, password: process.env.SEED_ADMIN_PASSWORD, fullName: 'Platform Administrator', role: 'ADMIN' },
  { email: process.env.SEED_OPERATOR_EMAIL, password: process.env.SEED_OPERATOR_PASSWORD, fullName: 'Plant Operator', role: 'OPERATOR' },
];

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set');
  process.exit(1);
}
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });

try {
  for (const u of users) {
    if (!u.email || !u.password) {
      console.log(`Skipping ${u.role.toLowerCase()} seed user: SEED_${u.role}_EMAIL/PASSWORD not set`);
      continue;
    }
    const pw = passwordSchema.safeParse(u.password);
    if (!pw.success) {
      console.error(`Seed password for ${u.email} does not meet the password policy: ${pw.error.issues[0]?.message}`);
      process.exitCode = 1;
      continue;
    }
    const email = u.email.toLowerCase();
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      console.log(`User ${email} already exists, unchanged`);
      continue;
    }
    const passwordHash = await argon2.hash(u.password, { type: argon2.argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 });
    await prisma.user.create({ data: { email, fullName: u.fullName, role: u.role, passwordHash } });
    console.log(`Created ${u.role.toLowerCase()} ${email}`);
  }
} finally {
  await prisma.$disconnect();
}
