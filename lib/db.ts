// PostgreSQL via DATABASE_URL. `npm run dev` supplies a free local Postgres (PGlite, data in ./pgdata);
// put DATABASE_URL in .env.local to use a hosted Postgres instead (Neon).
import crypto from 'node:crypto';
import pg from 'pg';
import { ymd } from './rules';

/** Runs SQL with ? placeholders and returns the rows. */
export type Query = <T = any>(sql: string, ...p: unknown[]) => Promise<T[]>;
interface Conn { pool: pg.Pool; query: (t: string, p?: unknown[]) => Promise<pg.QueryResult>; exec: (t: string) => Promise<unknown> }
declare global { var __attConn: Promise<Conn> | undefined } // one pool per server, also across dev reloads

// Dates/times are company-local even on a UTC cloud server (Vercel).
process.env.TZ = process.env.APP_TZ || 'Asia/Kolkata';

export { pad, ymd, hm, mins, hhmm } from './rules';

export function hash(pw: string, salt = crypto.randomBytes(16).toString('hex')) {
  return salt + ':' + crypto.scryptSync(pw, salt, 64).toString('hex');
}
export function verify(pw: string, stored: string) {
  const [salt, h] = stored.split(':');
  return crypto.timingSafeEqual(Buffer.from(h, 'hex'), crypto.scryptSync(pw, salt, 64));
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS departments(id SERIAL PRIMARY KEY, name TEXT UNIQUE NOT NULL);
CREATE TABLE IF NOT EXISTS users(id SERIAL PRIMARY KEY, name TEXT NOT NULL, username TEXT UNIQUE NOT NULL,
  pass TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN('admin','manager','worker')),
  dept_id INTEGER REFERENCES departments(id), salary DOUBLE PRECISION NOT NULL DEFAULT 0, created TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), exp DOUBLE PRECISION NOT NULL, seen DOUBLE PRECISION NOT NULL);
CREATE TABLE IF NOT EXISTS attendance(user_id INTEGER NOT NULL REFERENCES users(id), date TEXT NOT NULL,
  check_in TEXT, check_out TEXT, selfie BYTEA, leave TEXT, PRIMARY KEY(user_id,date));
CREATE TABLE IF NOT EXISTS goals(id SERIAL PRIMARY KEY, dept_id INTEGER NOT NULL REFERENCES departments(id),
  title TEXT NOT NULL, start_date TEXT NOT NULL, end_date TEXT NOT NULL, created_by INTEGER);
CREATE TABLE IF NOT EXISTS tasks(id SERIAL PRIMARY KEY, dept_id INTEGER NOT NULL REFERENCES departments(id),
  goal_id INTEGER REFERENCES goals(id), title TEXT NOT NULL, assignee_id INTEGER NOT NULL REFERENCES users(id),
  priority TEXT NOT NULL DEFAULT 'important' CHECK(priority IN('very_important','important','less_important','optional')),
  due TEXT, status TEXT NOT NULL DEFAULT 'open' CHECK(status IN('open','submitted','done','not_done')),
  note TEXT, created_by INTEGER, updated TEXT);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS leaves(id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), from_date TEXT NOT NULL, to_date TEXT NOT NULL,
  days INTEGER NOT NULL, type TEXT NOT NULL CHECK(type IN('paid','unpaid')), reason TEXT, status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN('pending','approved','rejected','cancelled')),
  decided_by INTEGER, created TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS shifts(id SERIAL PRIMARY KEY, name TEXT UNIQUE NOT NULL, start_time TEXT NOT NULL, end_time TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS adjustments(id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), month TEXT NOT NULL,
  amount DOUBLE PRECISION NOT NULL, kind TEXT NOT NULL CHECK(kind IN('advance','deduction')), note TEXT, created TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS recurring(id SERIAL PRIMARY KEY, dept_id INTEGER NOT NULL REFERENCES departments(id), title TEXT NOT NULL,
  assignee_id INTEGER NOT NULL REFERENCES users(id), priority TEXT NOT NULL, freq TEXT NOT NULL CHECK(freq IN('daily','weekly','monthly')),
  dow INTEGER, dom INTEGER, last_run TEXT, created_by INTEGER);
CREATE TABLE IF NOT EXISTS notifications(id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), text TEXT NOT NULL, created TIMESTAMPTZ NOT NULL DEFAULT now(), is_read BOOLEAN NOT NULL DEFAULT false);
ALTER TABLE users ADD COLUMN IF NOT EXISTS shift_id INTEGER REFERENCES shifts(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone TEXT;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS proof BYTEA;
ALTER TABLE attendance ADD COLUMN IF NOT EXISTS in_lat DOUBLE PRECISION, ADD COLUMN IF NOT EXISTS in_lng DOUBLE PRECISION, ADD COLUMN IF NOT EXISTS in_acc DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS out_lat DOUBLE PRECISION, ADD COLUMN IF NOT EXISTS out_lng DOUBLE PRECISION, ADD COLUMN IF NOT EXISTS out_acc DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS early_reason TEXT, ADD COLUMN IF NOT EXISTS early_status TEXT;
CREATE TABLE IF NOT EXISTS trash(id SERIAL PRIMARY KEY, kind TEXT NOT NULL, item_id INTEGER NOT NULL, label TEXT NOT NULL, data TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'deleted', by_user INTEGER, created TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS notices(id SERIAL PRIMARY KEY, text TEXT NOT NULL, pinned INTEGER NOT NULL DEFAULT 0, created_by INTEGER, created TEXT NOT NULL);
`;

async function connect(): Promise<Conn> {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set. Start the app with "npm run dev" (starts the free local Postgres for you) or point DATABASE_URL at any Postgres, e.g. a free Neon or Supabase database.');
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: process.env.DATABASE_URL.includes('127.0.0.1') ? 1 : 5 });
  pool.on('error', e => console.error('postgres connection error:', e.message)); // a dropped idle connection must not crash the app
  return { pool, query: (t, p) => pool.query(t, p), exec: t => pool.query(t) };
}

async function init() {
  const c = await connect();
  await c.exec(SCHEMA);
  const defaults = { strict_checkin: '1', pf_pct: '0', esi_pct: '0', prof_tax: '0', leave_allowance: '18', tds_pct: '0', in_from: '09:00', in_to: '10:00', out_from: '18:00', out_to: '19:00', ot_mult: '1.5', std_hours: '8', office_ips: '', office_lat: '', office_lng: '', office_radius: '100', office_secret: crypto.randomBytes(16).toString('hex') };
  for (const [k, v] of Object.entries(defaults)) await c.query('INSERT INTO settings(key,value) VALUES($1,$2) ON CONFLICT(key) DO NOTHING', [k, v]);
  if (!(await c.query('SELECT 1 FROM users LIMIT 1')).rows.length) {
    const pw = process.env.ADMIN_PASSWORD || crypto.randomBytes(6).toString('hex');
    await c.query("INSERT INTO users(name,username,pass,role,created) VALUES('Admin','admin',$1,'admin',$2)", [hash(pw), ymd(new Date())]);
    console.log(`\nFIRST RUN - login: admin / ${pw}   (shown once)\n`);
  }
  return c;
}
// Connect on first use (so `next build` needs no database); after a failed start, the next request tries again.
const conn = () => (globalThis.__attConn ??= init().catch(e => { globalThis.__attConn = undefined; throw e; }));

// '?' placeholders -> $1,$2 so queries stay readable.
const text = (sql: string) => { let i = 0; return sql.replace(/\?/g, () => '$' + ++i); };
export const all: Query = async (sql, ...p) => (await (await conn()).query(text(sql), p)).rows;
export const one = async <T = any>(sql: string, ...p: unknown[]): Promise<T | undefined> => (await all<T>(sql, ...p))[0];
// Run several statements as one unit: all of them happen, or none (used by delete / undo / redo).
export async function tx<T>(fn: (q: Query) => Promise<T>): Promise<T> {
  const c = await (await conn()).pool.connect();
  try {
    await c.query('BEGIN');
    const out = await fn(async (sql, ...p) => (await c.query(text(sql), p)).rows);
    await c.query('COMMIT');
    return out;
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
}
export const run = async (sql: string, ...p: unknown[]) => { await all(sql, ...p); };
// Settings are read many times per request: keep them in memory for a few seconds (cleared whenever they are saved).
let cache: Record<string, string> | null = null, cachedAt = 0;
export const setting = async (k: string): Promise<string> => {
  if (!cache || Date.now() - cachedAt > 3000) { cache = Object.fromEntries((await all('SELECT key,value FROM settings')).map(r => [r.key, r.value])); cachedAt = Date.now(); }
  return cache![k];
};
export const clearSettingsCache = () => { cache = null; };
