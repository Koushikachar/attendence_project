// npm run dev | npm start : starts the local Postgres (unless DATABASE_URL points elsewhere or it is already running), then Next.js.
import { spawn } from 'node:child_process';
import net from 'node:net';
import type { ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';

for (const f of ['.env.local', '.env']) try { process.loadEnvFile(f); } catch { /* file not there */ }
const mode = process.argv[2] || 'dev';
const appPort = +(process.env.PORT || 3000), dbPort = +(process.env.PGPORT || 5433);
const inUse = (port: number) => new Promise<boolean>(ok => { const s = net.connect(port, '127.0.0.1'); s.on('connect', () => { s.destroy(); ok(true); }); s.on('error', () => ok(false)); });

if (await inUse(appPort)) {
  console.log(`\nThe app is already running: open http://localhost:${appPort}\nTo restart it, stop it first (Ctrl+C in its terminal, or: taskkill /IM node.exe /F).\n`);
  process.exit(0);
}

const env: NodeJS.ProcessEnv = { ...process.env };
let dbProc: ChildProcessByStdio<null, Readable, null> | undefined;
if (env.DATABASE_URL) console.log('Using database from DATABASE_URL:', env.DATABASE_URL.split('@')[1]?.split('/')[0]);
else {
  if (await inUse(dbPort)) {
    console.log(`Local Postgres already running on ${dbPort}, reusing it.`);
  } else {
    const db = dbProc = spawn(process.execPath, ['scripts/db.mts'], { stdio: ['ignore', 'pipe', 'inherit'], env: { ...env, PGPORT: String(dbPort) } });
    await new Promise<void>((ok, no) => {
      db.stdout.on('data', d => { process.stdout.write(d); if (String(d).includes('ready')) ok(); });
      db.on('exit', c => no(new Error('database exited ' + c)));
    });
  }
  env.DATABASE_URL = `postgres://postgres@127.0.0.1:${dbPort}/postgres?sslmode=disable`;
}

const next = spawn(process.execPath, ['node_modules/next/dist/bin/next', mode, '-p', String(appPort)], { stdio: 'inherit', env });
let stopping = false;
dbProc?.on('exit', c => { if (stopping) return; console.error(`\nThe database stopped (code ${c}). Stopping the app. Start again with: npm run dev\n`); next.kill(); process.exit(1); });
const stop = () => { stopping = true; dbProc?.kill(); next.kill(); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
next.on('exit', c => { stopping = true; dbProc?.kill(); process.exit(c ?? 0); });
