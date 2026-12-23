import { closeSync, mkdtempSync, openSync, readSync, readdirSync, rmSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gpgPath, maskSecrets, postgres, requiredEnvironment, restoreEnvironment, run } from './backup-common';

const prerequisites = `
DROP SCHEMA public;
CREATE SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA extensions;
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
END $$;
`;

// PG17's dump header sets a GUC absent on PG16. Comment only that header line,
// preserving file offsets and never rewriting a matching string in table data.
export function preparePostgres16Header(path: string): void {
  const fd = openSync(path, 'r+');
  try {
    const buffer = Buffer.alloc(16 * 1024);
    const size = readSync(fd, buffer, 0, buffer.length, 0);
    const marker = Buffer.from('\nSET transaction_timeout = 0;');
    const header = buffer.subarray(0, size);
    const index = header.indexOf(marker);
    const firstObject = header.indexOf(Buffer.from('-- Name:'));
    if (index < 0 || (firstObject >= 0 && index > firstObject)) {
      throw new Error('Expected PostgreSQL 17 dump header was not found.');
    }
    const comment = Buffer.from('--'.padEnd(marker.length - 1, ' '));
    writeSync(fd, comment, 0, comment.length, index + 1);
  } finally {
    closeSync(fd);
  }
}

function encryptedFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? encryptedFiles(path) : entry.name.endsWith('.dump.gpg') ? [path] : [];
  });
}

export function restoreBackup(args: string[]): void {
  const target = requiredEnvironment('RESTORE_DATABASE_URL');
  const passphrase = requiredEnvironment('BACKUP_PASSPHRASE');
  maskSecrets(target, passphrase);
  const env = restoreEnvironment(target); // Guard before any download, decryption, or DB access.
  maskSecrets(env.PGPASSWORD!);
  if (args.length !== 2 || !['--file', '--run-id'].includes(args[0]!)) {
    throw new Error('Usage: restore-backup.ts --file <dump.gpg> | --run-id <GitHub Actions run ID>');
  }
  if (args[0] === '--run-id' && !/^\d+$/.test(args[1]!)) throw new Error('Expected a numeric Actions run ID.');
  const temporary = mkdtempSync(join(tmpdir(), 'maet-restore-'));
  try {
    let encrypted = resolve(args[1]!);
    if (args[0] === '--run-id') {
      const artifacts = join(temporary, 'artifacts');
      run(['gh', 'run', 'download', args[1]!, '--repo', 'tanmay-alpha/MAET', '--pattern', 'database-backup-*', '--dir', artifacts]);
      const files = encryptedFiles(artifacts);
      if (files.length !== 1) throw new Error('Expected exactly one encrypted database backup artifact.');
      encrypted = files[0]!;
    }
    const dump = join(temporary, 'database.dump');
    run(['gpg', '--homedir', gpgPath(temporary), '--decrypt', '--batch', '--pinentry-mode', 'loopback', '--no-symkey-cache',
      '--passphrase-fd', '0', '--output', gpgPath(dump), gpgPath(encrypted)], { input: `${passphrase}\n` });

    const inspection = postgres(['psql', '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c', `
      SELECT current_setting('server_version_num');
      SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%';
      SELECT count(*) FROM pg_namespace WHERE nspname NOT IN ('public', 'pg_catalog', 'information_schema')
        AND nspname NOT LIKE 'pg_toast%' AND nspname NOT LIKE 'pg_temp%';
    `], env).toString().trim().split(/\r?\n/);
    const version = Number(inspection[0]);
    if (version < 160000) throw new Error('Restore requires PostgreSQL 16 or newer.');
    if (inspection[1] !== '0' || inspection[2] !== '0') throw new Error('Restore requires a fresh, empty database (create with template0).');

    const sql = join(temporary, 'restore.sql');
    const descriptor = openSync(sql, 'wx', 0o600);
    try {
      writeSync(descriptor, prerequisites);
      const input = openSync(dump, 'r');
      try {
        postgres(['pg_restore', '--no-owner', '--no-privileges', '--file=-'], {}, { stdio: [input, descriptor, 'pipe'] });
      } finally {
        closeSync(input);
      }
    } finally {
      closeSync(descriptor);
    }
    if (version < 170000) preparePostgres16Header(sql);
    const input = openSync(sql, 'r');
    try {
      postgres(['psql', '-X', '--single-transaction', '-v', 'ON_ERROR_STOP=1', '--file=-'], env, {
        stdio: [input, 'ignore', 'pipe'],
      });
    } finally {
      closeSync(input);
    }
    console.log('Backup restored successfully into the empty non-production database.');
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try {
    restoreBackup(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Backup restore failed.');
    process.exitCode = 1;
  }
}
