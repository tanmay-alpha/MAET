import { spawnSync } from 'node:child_process';
import type { SpawnSyncOptions } from 'node:child_process';

const productionHosts: Record<string, true> = {
  'aws-0-us-west-1.pooler.supabase.com': true,
  'db.sgmlqbplwoznxazebkka.supabase.co': true,
};

export function databaseEnvironment(value: string): NodeJS.ProcessEnv {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Expected a PostgreSQL connection URL (value withheld).');
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || !url.pathname.slice(1)) {
    throw new Error('Expected a PostgreSQL connection URL (value withheld).');
  }
  // Do not allow libpq query parameters to override the host checked by the guard.
  if ([...url.searchParams.keys()].some((key) => key !== 'sslmode')) {
    throw new Error('Only sslmode is supported as a connection URL query parameter.');
  }
  const host = decodeURIComponent(url.hostname).toLowerCase().replace(/\.$/, '');
  if (/[,/\s\\]/.test(host)) throw new Error('A single hostname is required.');
  const database = decodeURIComponent(url.pathname.slice(1));
  if (database.includes('=') || database.includes('://')) throw new Error('A database name, not nested connection parameters, is required.');
  return {
    PGHOST: host,
    PGPORT: url.port || '5432',
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: database,
    PGSSLMODE: url.searchParams.get('sslmode') || 'prefer',
    PGCONNECT_TIMEOUT: '20',
  };
}

export function restoreEnvironment(value: string): NodeJS.ProcessEnv {
  const env = databaseEnvironment(value);
  if (Object.hasOwn(productionHosts, env.PGHOST!)) {
    throw new Error('Refusing to restore to a production database host.');
  }
  return env;
}

export function run(command: string[], options: SpawnSyncOptions = {}): Buffer {
  const result = spawnSync(command[0]!, command.slice(1), {
    ...options,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
  });
  if (result.error || result.status !== 0) {
    // Tool diagnostics can contain credentials or decrypted rows. Never print them.
    throw new Error(`${command[0]} ${command[1] || ''} failed (diagnostics withheld to protect backup data).`);
  }
  return Buffer.from(result.stdout || '');
}

export function postgres(command: string[], env: NodeJS.ProcessEnv, options: SpawnSyncOptions = {}): Buffer {
  const keys = Object.keys(env);
  return run(['docker', 'run', '--rm', '-i', ...keys.flatMap((key) => ['-e', key]), 'postgres:17', ...command], {
    ...options,
    env: { ...process.env, ...env },
  });
}

// Git for Windows ships the MSYS build of GPG, which expects /c/... paths.
export function gpgPath(path: string): string {
  return process.platform === 'win32'
    ? path.replace(/^([a-z]):[\\/]/i, (_, drive: string) => `/${drive.toLowerCase()}/`).replace(/\\/g, '/')
    : path;
}

export function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable ${name}.`);
  return value;
}

export function maskSecrets(...values: string[]): void {
  if (process.env.GITHUB_ACTIONS === 'true') {
    for (const value of values.filter(Boolean)) {
      const escaped = value.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
      console.log(`::add-mask::${escaped}`);
    }
  }
}
