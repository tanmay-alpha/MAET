import { closeSync, mkdirSync, mkdtempSync, openSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { databaseEnvironment, gpgPath, maskSecrets, postgres, requiredEnvironment, run } from './backup-common';

export function backupDatabase(output: string): void {
  const source = requiredEnvironment('BACKUP_DATABASE_URL');
  const passphrase = requiredEnvironment('BACKUP_PASSPHRASE');
  maskSecrets(source, passphrase);
  const env = databaseEnvironment(source);
  maskSecrets(env.PGPASSWORD!);
  if (env.PGPORT !== '5432') throw new Error('Backups require the session pooler on port 5432.');
  if (passphrase.length < 40 || /[\r\n]/.test(passphrase)) throw new Error('Use a single-line passphrase generated from at least 32 random bytes.');
  const temporary = mkdtempSync(join(tmpdir(), 'maet-backup-'));
  const dump = join(temporary, 'database.dump');
  let succeeded = false;
  let outputDescriptor: number | undefined;
  try {
    // Exclusive creation also prevents an error from deleting an older backup.
    outputDescriptor = openSync(output, 'wx', 0o600);
    const descriptor = openSync(dump, 'wx', 0o600);
    try {
      postgres(['pg_dump', '--format=custom', '--compress=9', '--schema=public', '--schema=auth'], {
        ...env, PGOPTIONS: '-c default_transaction_read_only=on',
      }, { stdio: ['ignore', descriptor, 'pipe'] });
    } finally {
      closeSync(descriptor);
    }
    // Custom-format pg_dump compresses before encryption. Isolate GPG state and disable caching.
    run(['gpg', '--homedir', gpgPath(temporary), '--symmetric', '--cipher-algo', 'AES256', '--compress-algo', 'none', '--batch',
      '--pinentry-mode', 'loopback', '--no-symkey-cache', '--passphrase-fd', '0', '--output', '-', gpgPath(dump)], {
      input: `${passphrase}\n`,
      stdio: ['pipe', outputDescriptor, 'pipe'],
    });
    succeeded = true;
  } finally {
    if (outputDescriptor !== undefined) closeSync(outputDescriptor);
    rmSync(temporary, { recursive: true, force: true });
    if (!succeeded && outputDescriptor !== undefined) rmSync(output, { force: true });
  }
}

if (import.meta.main) {
  try {
    const directory = resolve(process.argv[2] || 'backup-output');
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    backupDatabase(join(directory, `maet-${new Date().toISOString().replace(/[:.]/g, '-')}.dump.gpg`));
    console.log('Encrypted database backup created.');
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Database backup failed.');
    process.exitCode = 1;
  }
}
