// Free local PostgreSQL (PGlite) served on a TCP port, so the app talks to it exactly like a real Postgres server.
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
const port = Number(process.env.PGPORT || 5433);
const db = await PGlite.create(process.env.PGLITE_DIR || './pgdata');
await new PGLiteSocketServer({ db, port, host: '127.0.0.1', maxConnections: 20 }).start();
console.log(`postgres ready on ${port}`);
