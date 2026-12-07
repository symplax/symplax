/**
 * One-time migration: encrypt all plain-text env vars in the database.
 *
 * Usage:
 *   ENCRYPTION_KEY=<your-key> npx ts-node scripts/encrypt-env-vars.ts
 *
 * Key rotation (old key → new key):
 *   OLD_ENCRYPTION_KEY=<old> ENCRYPTION_KEY=<new> npx ts-node scripts/encrypt-env-vars.ts --rotate
 *
 * Dry run (inspect without writing):
 *   ENCRYPTION_KEY=<your-key> npx ts-node scripts/encrypt-env-vars.ts --dry-run
 */

import dotenv from 'dotenv';
dotenv.config();

import { PrismaClient } from '@prisma/client';
import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';

const ALGORITHM = 'aes-256-gcm';
const ENC_PREFIX = 'enc:';

const isDryRun = process.argv.includes('--dry-run');
const isRotate = process.argv.includes('--rotate');

function getKey(envVar: string): Buffer {
  const hex = process.env[envVar];
  if (!hex || hex.length !== 64) {
    throw new Error(`${envVar} must be a 64-character hex string. Generate: openssl rand -hex 32`);
  }
  return Buffer.from(hex, 'hex');
}

function encrypt(plaintext: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
}

function decrypt(ciphertext: string, key: Buffer): string {
  const inner = ciphertext.slice(ENC_PREFIX.length);
  const parts = inner.split(':');
  if (parts.length !== 3) throw new Error('Invalid encrypted format');
  const [ivB64, authTagB64, encB64] = parts;
  const iv = Buffer.from(ivB64, 'base64');
  const authTag = Buffer.from(authTagB64, 'base64');
  const enc = Buffer.from(encB64, 'base64');
  const decipher = createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
}

function isEncrypted(value: string): boolean {
  return typeof value === 'string' && value.startsWith(ENC_PREFIX);
}

async function main() {
  const newKey = getKey('ENCRYPTION_KEY');
  const oldKey = isRotate ? getKey('OLD_ENCRYPTION_KEY') : null;

  const prisma = new PrismaClient();

  console.log(`\n=== Symplax Env Var Encryption Migration ===`);
  console.log(`Mode: ${isDryRun ? 'DRY RUN' : isRotate ? 'KEY ROTATION' : 'ENCRYPT'}\n`);

  try {
    // ── Backup ──────────────────────────────────────────────────────────────
    // Create a snapshot in a backup table so this is reversible
    if (!isDryRun) {
      try {
        await prisma.$executeRawUnsafe(`
          CREATE TABLE IF NOT EXISTS env_vars_backup AS
          SELECT id, "envVars", NOW() AS backed_up_at FROM deployments WHERE "envVars" IS NOT NULL
        `);
        console.log('✓ Backup table env_vars_backup created (or already exists)');
      } catch (e: any) {
        console.warn(`⚠ Could not create backup table: ${e.message}. Proceeding anyway.`);
      }
    }

    // ── Fetch all deployments with env vars ──────────────────────────────────
    const deployments = await prisma.deployment.findMany({
      select: { id: true, envVars: true },
    });

    const withVars = deployments.filter((d) => d.envVars && typeof d.envVars === 'object');
    console.log(`Found ${withVars.length} deployments with env vars.\n`);

    let encrypted = 0;
    let rotated = 0;
    let skipped = 0;
    let errors = 0;

    for (const d of withVars) {
      const vars = d.envVars as Record<string, string>;
      const updated: Record<string, string> = {};
      let changed = false;

      for (const [key, value] of Object.entries(vars)) {
        if (!value) {
          updated[key] = value;
          continue;
        }

        if (isRotate && oldKey && isEncrypted(value)) {
          // Re-encrypt: decrypt with old key, encrypt with new key
          try {
            const plain = decrypt(value, oldKey);
            updated[key] = encrypt(plain, newKey);
            changed = true;
            rotated++;
          } catch (e: any) {
            console.error(`  ✗ [${d.id}] ${key}: rotation failed — ${e.message}`);
            updated[key] = value; // keep old value
            errors++;
          }
        } else if (!isEncrypted(value)) {
          // Plain text - encrypt it
          updated[key] = encrypt(value, newKey);
          changed = true;
          encrypted++;
        } else {
          // Already encrypted with current key - skip
          updated[key] = value;
          skipped++;
        }
      }

      if (changed) {
        if (isDryRun) {
          console.log(`  [DRY] ${d.id}: ${Object.keys(vars).length} vars would be processed`);
        } else {
          await (prisma as any).deployment.update({
            where: { id: d.id },
            data: { envVars: updated },
          });
        }
      }
    }

    console.log(`\n=== Summary ===`);
    console.log(`  Newly encrypted : ${encrypted}`);
    if (isRotate) console.log(`  Key rotated     : ${rotated}`);
    console.log(`  Already enc.    : ${skipped}`);
    console.log(`  Errors          : ${errors}`);
    if (isDryRun) console.log(`\n  (Dry run — no changes written)`);

    if (errors > 0) {
      console.error('\n⚠ Some values failed. Check logs above.');
      process.exit(1);
    }

    console.log('\n✓ Migration complete.\n');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error('Fatal:', e.message);
  process.exit(1);
});
