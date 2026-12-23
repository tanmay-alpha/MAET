import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { databaseEnvironment, restoreEnvironment } from './backup-common';
import { preparePostgres16Header } from './restore-backup';

describe('backup restore connection safety', () => {
  test.each([
    'aws-0-us-west-1.pooler.supabase.com',
    'AWS-0-US-WEST-1.POOLER.SUPABASE.COM.',
    '%61ws-0-us-west-1.pooler.supabase.com',
    'db.sgmlqbplwoznxazebkka.supabase.co',
    'localhost,aws-0-us-west-1.pooler.supabase.com',
  ])('refuses production host variant %s before running a restore', (host) => {
    expect(() => restoreEnvironment(`postgresql://postgres:secret@${host}:5432/postgres`)).toThrow(/production|single hostname/);
  });

  test('refuses libpq host overrides that bypass the URL hostname', () => {
    expect(() => restoreEnvironment('postgresql://postgres:secret@localhost/test?host=aws-0-us-west-1.pooler.supabase.com')).toThrow(/Only sslmode/);
  });

  test.each([
    'host=aws-0-us-west-1.pooler.supabase.com dbname=postgres',
    'postgresql://postgres@aws-0-us-west-1.pooler.supabase.com/postgres',
  ])('rejects nested libpq connection parameters in the database name', (database) => {
    expect(() => restoreEnvironment(`postgresql://postgres:secret@localhost/${encodeURIComponent(database)}`)).toThrow(/database name/);
  });

  test('passes decoded credentials only as environment values', () => {
    expect(restoreEnvironment('postgresql://postgres:p%40ss%3Aword@host.docker.internal:55432/maet_backups?sslmode=disable')).toEqual({
      PGHOST: 'host.docker.internal', PGPORT: '55432', PGUSER: 'postgres', PGPASSWORD: 'p@ss:word',
      PGDATABASE: 'maet_backups', PGSSLMODE: 'disable', PGCONNECT_TIMEOUT: '20',
    });
  });

  test('invalid URLs never expose connection values in errors', () => {
    expect(() => databaseEnvironment('secret-connection-value')).toThrow('Expected a PostgreSQL connection URL (value withheld).');
  });
});

describe('PostgreSQL 17 to 16 restore compatibility', () => {
  test('comments the unsupported setting without altering data or file offsets', () => {
    const directory = mkdtempSync(join(tmpdir(), 'maet-header-test-'));
    try {
      const file = join(directory, 'restore.sql');
      const data = '-- Name: notes; Type: TABLE DATA\nCOPY public.notes FROM stdin;\nSET transaction_timeout = 0;\n\\\\.\n';
      const original = `-- PostgreSQL database dump\nSET transaction_timeout = 0;\n${data}`;
      writeFileSync(file, original);
      preparePostgres16Header(file);
      const restored = readFileSync(file, 'utf8');
      expect(restored).toBe(`-- PostgreSQL database dump\n${'--'.padEnd('SET transaction_timeout = 0;'.length, ' ')}\n${data}`);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test('refuses to rewrite a data row when the expected header is missing', () => {
    const directory = mkdtempSync(join(tmpdir(), 'maet-header-test-'));
    try {
      const file = join(directory, 'restore.sql');
      const original = '-- Name: notes; Type: TABLE DATA\nCOPY public.notes FROM stdin;\nSET transaction_timeout = 0;\n\\\\.\n';
      writeFileSync(file, original);
      expect(() => preparePostgres16Header(file)).toThrow(/header/);
      expect(readFileSync(file, 'utf8')).toBe(original);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
