import crypto from 'node:crypto';
import { all, one, run, tx, setting, clearSettingsCache, ymd, hm, pad, hhmm, hash, verify, type Query } from './db';
import { windows, workDate, dayStatus, outAbs, type Windows } from './rules';
import type { DayRow, DbInfo, Goal, ItemKind, LeaveRequest, Leaves, Me, Meta, Notice, Notifications, Overview, OverviewRow, Payslip, Performance, PerformanceRow, Period, Place, Places, Recurring, Report, ReportRow, SessionUser, Shift, Summary, Task, Times, TodayRow, Trashed, UserInfo } from './types';

/** Request JSON: anything can arrive, so every handler checks the fields it uses. */
type Body = Record<string, any>;
/** `u` is the signed-in user; only POST /api/login runs without one. */
type Handler = (req: Request, res: { cookie?: string }, u: SessionUser, b: Body, q: URLSearchParams) => unknown;
/** A staff row as the reports need it. */
type Staff = Pick<UserInfo, 'id' | 'name' | 'role' | 'dept_id' | 'salary' | 'shift_id' | 'phone'> & { created: string };
interface AttendanceRow {
  user_id: number; date: string; check_in: string | null; check_out: string | null; leave: 'paid' | 'unpaid' | null;
  early_reason: string | null; early_status: 'pending' | 'approved' | 'rejected' | null; has_selfie?: boolean;
  in_lat: number | null; in_lng: number | null; in_acc: number | null; out_lat: number | null; out_lng: number | null; out_acc: number | null;
}
/** A handler result sent as a file download. */
interface FileOut { __file: string; type: string; body: string }
type Gps = Pick<Place, 'lat' | 'lng' | 'acc'>;
declare global { var __fails: Map<string, { n: number; until: number }> | undefined }

const WEEK_OFF = (process.env.WEEK_OFF ?? '0').split(',').filter(Boolean).map(Number); // 0 = Sunday holiday
const PRIORITIES = ['very_important', 'important', 'less_important', 'optional'];

const isOff = (d: string) => WEEK_OFF.includes(new Date(d + 'T00:00:00').getDay());
const addDays = (d: string, n: number) => { const x = new Date(d + 'T00:00:00'); x.setDate(x.getDate() + n); return ymd(x); };
const DATE = /^\d{4}-\d{2}-\d{2}$/;

// Each person's check-in / check-out windows: their shift, else the company times.
async function loadRules() {
  const shifts = new Map((await all<Shift>('SELECT * FROM shifts')).map(x => [x.id, x])), times = {} as Times;
  for (const k of TIME_KEYS) times[k] = await setting(k);
  return (u: { shift_id: number | null }) => windows(u.shift_id ? shifts.get(u.shift_id) : null, times);
}
const ruleFor = async (id: number) => (await loadRules())((await one<{ shift_id: number | null }>('SELECT shift_id FROM users WHERE id=?', id)) || { shift_id: null });

class HttpError extends Error { code: number; constructor(code: number, msg: string) { super(msg); this.code = code; } }
function need(c: unknown, m: string): asserts c { if (!c) throw new HttpError(400, m); }
function allow(c: unknown): asserts c { if (!c) throw new HttpError(403, 'forbidden'); }

// ---- sessions (stored in the DB so they survive reloads and multiple servers)
const getSid = (req: Request) => /(?:^|; )sid=([a-f0-9]+)/.exec(req.headers.get('cookie') || '')?.[1];
async function getUser(req: Request): Promise<SessionUser | null> {
  const t = getSid(req);
  if (!t) return null;
  const row = await one<SessionUser & { seen: number }>('SELECT u.id,u.name,u.username,u.role,u.dept_id,s.seen FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.exp>?', t, Date.now());
  if (!row) return null;
  const { seen, ...u } = row;
  if (Date.now() - seen > 30e3) await run('UPDATE sessions SET seen=? WHERE token=?', Date.now(), t); // heartbeat = online (online window is 2 min)
  return u;
}
const fails = (globalThis.__fails ??= new Map());

async function scopeUsers(u: SessionUser): Promise<Staff[]> {
  const cols = 'id,name,role,dept_id,created,salary,shift_id,phone';
  if (u.role === 'admin') return all(`SELECT ${cols} FROM users WHERE role!='admin' ORDER BY name`);
  if (u.role === 'manager') return all(`SELECT ${cols} FROM users WHERE dept_id=? AND role!='admin' ORDER BY name`, u.dept_id);
  return all(`SELECT ${cols} FROM users WHERE id=?`, u.id);
}
const canSee = async (u: SessionUser, id: number) => (await scopeUsers(u)).some(x => x.id === id);

/** Admins act on everything, managers on their own department. */
const sameDept = (u: SessionUser, r: { dept_id: number | null }) => u.role === 'admin' || (u.role === 'manager' && u.dept_id === r.dept_id);

// Count days in [from,to] for one user. Sundays are holidays; today only counts once decided. Overtime = time past shift end.
async function summarize(user: { id: number; created: string }, from: string, to: string, now: Date, rule: Windows): Promise<Summary> {
  const recs = Object.fromEntries<AttendanceRow | undefined>((await all<AttendanceRow>('SELECT * FROM attendance WHERE user_id=? AND date BETWEEN ? AND ?', user.id, from, to)).map(r => [r.date, r]));
  const s = { present: 0, half: 0, leave: 0, absent: 0, holidays: 0, working: 0, no_checkout: 0, ot_hours: 0, payable: 0 };
  const today = ymd(now);
  let ot = 0;
  for (let d = from < user.created ? user.created : from; d <= to; d = addDays(d, 1)) {
    if (isOff(d)) { s.holidays++; continue; }
    const st = dayStatus(recs[d], d, now, rule);
    if (st === 'pending') continue;
    s.working++; s[st]++;
    const r = recs[d];
    if (r?.check_in && !r.check_out && d < today) s.no_checkout++;
    if (r?.check_in && r.check_out && !r.leave) ot += Math.max(0, outAbs(r.check_in, r.check_out, rule) - rule.outTo); // overtime = after the check-out window
  }
  s.ot_hours = Math.round(ot / 6) / 10;
  s.payable = s.present + s.leave + s.half * 0.5;
  return s;
}
const otPay = async (salary: number, working: number, hours: number) => Math.round(working ? salary / working / +(await setting('std_hours')) * +(await setting('ot_mult')) * hours : 0);

// distance in metres between two lat/lng points
const metres = (a: number, b: number, c: number, d: number) => { const R = 6371000, r = (x: number) => x * Math.PI / 180, h = Math.sin(r(c - a) / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(r(d - b) / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };
// Exact GPS position sent by the phone. Required for check-in and check-out; mobile data is fine.
function position(b: Body): Gps {
  const lat = +b.lat, lng = +b.lng, acc = +b.acc;
  need(b.lat != null && b.lng != null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && Number.isFinite(lat) && Number.isFinite(lng), 'Location is required. Allow location for this site and turn on GPS, then try again.');
  return { lat, lng, acc: Number.isFinite(acc) ? Math.round(acc) : null };
}
async function officeCheck(pos: Gps) {
  const lat = await setting('office_lat'), lng = await setting('office_lng'), r = +(await setting('office_radius'));
  if (!lat || !lng) return;
  const d = Math.round(metres(+lat, +lng, pos.lat, pos.lng));
  need(d <= r + Math.min(pos.acc || 0, 100), `You are ${d} m from the office. Check-in works within ${r} m.`);
}
const place = async (lat: number | null, lng: number | null, acc: number | null): Promise<Place | null> => {
  if (lat == null || lng == null) return null;
  const olat = await setting('office_lat'), olng = await setting('office_lng');
  return { lat, lng, acc, dist: olat && olng ? Math.round(metres(+olat, +olng, lat, lng)) : null };
};
const locs = async (r?: AttendanceRow): Promise<Places> => !r ? {} : { in_loc: await place(r.in_lat, r.in_lng, r.in_acc), out_loc: await place(r.out_lat, r.out_lng, r.out_acc) };
const notify = (uid: number, text: string) => run('INSERT INTO notifications(user_id,text) VALUES(?,?)', uid, text);
const notifyBosses = async (deptId: number | null, text: string, exceptId: number) => { for (const x of await all<{ id: number }>("SELECT id FROM users WHERE (role='admin' OR (role='manager' AND dept_id=?)) AND id!=?", deptId, exceptId)) await notify(x.id, text); };

// Repeating tasks create themselves, once a day, the first time anyone loads tasks or the board.
async function runRecurring() {
  const now = new Date(), today = ymd(now);
  if (isOff(today)) return;
  const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  for (const r of await all<Recurring>('SELECT * FROM recurring WHERE last_run IS NULL OR last_run<?', today)) {
    const due = r.freq === 'daily' || (r.freq === 'weekly' && now.getDay() === r.dow) || (r.freq === 'monthly' && now.getDate() === Math.min(r.dom ?? 1, lastDay));
    if (!due) continue;
    if (!(await all('UPDATE recurring SET last_run=? WHERE id=? AND (last_run IS NULL OR last_run<?) RETURNING id', today, r.id, today)).length) continue;
    await run('INSERT INTO tasks(dept_id,title,assignee_id,priority,due,created_by,updated) VALUES(?,?,?,?,?,?,?)', r.dept_id, r.title, r.assignee_id, r.priority, today, r.created_by, today);
    await notify(r.assignee_id, `New repeating task: ${r.title}`);
  }
}

const workDays = (from: string, to: string) => { let n = 0; for (let d = from; d <= to; d = addDays(d, 1)) if (!isOff(d)) n++; return n; };
const usedPaid = async (uid: number) => (await one<{ n: number }>("SELECT COALESCE(SUM(days),0)::int AS n FROM leaves WHERE user_id=? AND type='paid' AND status IN('pending','approved') AND from_date LIKE ?", uid, ymd(new Date()).slice(0, 4) + '-%'))!.n;

const taskSelect = `SELECT t.id,t.dept_id,t.goal_id,t.title,t.assignee_id,t.priority,t.due,t.status,t.note,t.created_by,t.updated,(t.proof IS NOT NULL) AS has_proof, a.name AS assignee, d.name AS dept, g.title AS goal FROM tasks t
  JOIN users a ON a.id=t.assignee_id JOIN departments d ON d.id=t.dept_id LEFT JOIN goals g ON g.id=t.goal_id`;
const prioSort = `CASE t.priority WHEN 'very_important' THEN 0 WHEN 'important' THEN 1 WHEN 'less_important' THEN 2 ELSE 3 END`;
const upsertAtt = 'INSERT INTO attendance(user_id,date,check_in,selfie) VALUES(?,?,?,?) ON CONFLICT(user_id,date) DO UPDATE SET check_in=EXCLUDED.check_in, selfie=EXCLUDED.selfie';

// ---- delete / undo / redo. A delete saves the item and everything removed with it, so undo can put it all back.
interface Kind {
  t: string;
  label: (r: any) => string;
  can: (u: SessionUser, r: any) => boolean;
  /** Returns the reason when the item can't be deleted yet. */
  block?: (q: Query, r: any) => Promise<string | false>;
  /** Rows that point here: deleted with it, unlinked (set NULL), or dropped for good. */
  deps?: [table: string, column: string, op?: 'unlink' | 'drop'][];
}
type Snapshot = [table: string, rows: Record<string, any>[]][];
const KINDS: Record<ItemKind, Kind> = {
  task: { t: 'tasks', label: r => `task "${r.title}"`, can: sameDept },
  goal: { t: 'goals', label: r => `goal "${r.title}"`, can: sameDept, deps: [['tasks', 'goal_id', 'unlink']] },
  recurring: { t: 'recurring', label: r => `repeating task "${r.title}"`, can: sameDept },
  notice: { t: 'notices', label: () => 'notice', can: u => u.role !== 'worker' },
  shift: { t: 'shifts', label: r => `shift "${r.name}"`, can: u => u.role === 'admin', deps: [['users', 'shift_id', 'unlink']] },
  adjustment: { t: 'adjustments', label: r => `${r.kind} of ${r.amount}`, can: u => u.role === 'admin' },
  department: { t: 'departments', label: r => `department "${r.name}"`, can: u => u.role === 'admin',
    block: (q, r) => q('SELECT 1 AS x FROM users WHERE dept_id=?', r.id).then(x => x.length > 0 && 'Move or delete the people in this department first.'),
    deps: [['recurring', 'dept_id'], ['tasks', 'dept_id'], ['goals', 'dept_id']] },
  user: { t: 'users', label: r => `${r.name} (${r.username}) and all their records`, can: (u, r) => u.role === 'admin' && r.id !== u.id,
    deps: [['notifications', 'user_id'], ['sessions', 'user_id', 'drop'], ['attendance', 'user_id'], ['leaves', 'user_id'], ['adjustments', 'user_id'], ['recurring', 'assignee_id'], ['tasks', 'assignee_id']] },
};
const PK: Record<string, string[]> = { attendance: ['user_id', 'date'] };
// Remove an item (and what hangs off it) inside a transaction; returns what is needed to restore it.
async function removeItem(q: Query, u: SessionUser, kind: string, id: unknown) {
  const k: Kind | undefined = Object.hasOwn(KINDS, kind) ? KINDS[kind as ItemKind] : undefined;
  need(k, 'unknown item type');
  const [r] = await q(`SELECT * FROM ${k.t} WHERE id=?`, Number(id));
  need(r, 'This was already deleted.');
  allow(k.can(u, r));
  const blocked = k.block && await k.block(q, r);
  if (blocked) need(false, blocked);
  const snap: Snapshot = [];
  for (const [t, col, op] of k.deps || []) {
    if (op !== 'drop') snap.push([t, await q(`SELECT * FROM ${t} WHERE ${col}=?`, r.id)]);
    await q(op === 'unlink' ? `UPDATE ${t} SET ${col}=NULL WHERE ${col}=?` : `DELETE FROM ${t} WHERE ${col}=?`, r.id);
  }
  await q(`DELETE FROM ${k.t} WHERE id=?`, r.id);
  snap.push([k.t, [r]]);
  return { label: k.label(r), snap };
}
// Put rows back exactly as they were (parents first). Photos come back from their JSON form.
async function restoreRows(q: Query, snap: Snapshot) {
  for (const [t, rows] of [...snap].reverse()) for (const r of rows) {
    const cols = Object.keys(r), pk = PK[t] || ['id'];
    const vals = cols.map(c => r[c] && r[c].type === 'Buffer' && Array.isArray(r[c].data) ? Buffer.from(r[c].data) : r[c]);
    const upd = cols.filter(c => !pk.includes(c)).map(c => `${c}=EXCLUDED.${c}`).join(',');
    await q(`INSERT INTO ${t}(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')}) ON CONFLICT(${pk.join(',')}) DO ${upd ? 'UPDATE SET ' + upd : 'NOTHING'}`, ...vals);
  }
}

const myWindows = async (u: SessionUser): Promise<Times> => { const r = await ruleFor(u.id); return { in_from: hhmm(r.inFrom), in_to: hhmm(r.inTo), out_from: hhmm(r.outFrom), out_to: hhmm(r.outTo) }; };

const NUM_KEYS = ['pf_pct', 'esi_pct', 'tds_pct', 'prof_tax', 'leave_allowance', 'ot_mult', 'std_hours', 'office_radius'];
const TIME_KEYS = ['in_from', 'in_to', 'out_from', 'out_to'] as const;
const SETTING_KEYS = ['strict_checkin', ...TIME_KEYS, 'office_lat', 'office_lng', ...NUM_KEYS];

const routes: Record<string, Handler> = {
  'POST /api/login': async (req, res, u, b) => {
    // Count failures per username: an address header can be faked, a username can't be dodged.
    const key = String(b.username || '').toLowerCase(), f = fails.get(key);
    if (f && f.n >= 5 && f.until > Date.now()) throw new HttpError(429, 'too many attempts, wait 5 min');
    const row = await one('SELECT * FROM users WHERE username=?', String(b.username || ''));
    if (!row || !verify(String(b.password || ''), row.pass)) {
      fails.set(key, { n: (f?.n || 0) + 1, until: Date.now() + 5 * 60e3 });
      throw new HttpError(401, 'wrong username or password');
    }
    fails.delete(key);
    await run('DELETE FROM sessions WHERE exp<?', Date.now());
    const t = crypto.randomBytes(24).toString('hex');
    await run('INSERT INTO sessions(token,user_id,exp,seen) VALUES(?,?,?,?)', t, row.id, Date.now() + 12 * 3600e3, Date.now());
    const https = new URL(req.url).protocol === 'https:' || req.headers.get('x-forwarded-proto') === 'https';
    res.cookie = `sid=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${https ? '; Secure' : ''}`;
    return { ok: true };
  },
  'POST /api/logout': async (req, res, u) => {
    await run('DELETE FROM sessions WHERE token=?', getSid(req));
    res.cookie = 'sid=; Max-Age=0; Path=/';
    return { ok: true };
  },
  'GET /api/me': async (req, res, u): Promise<Me> => ({ ...u, config: { ...(await myWindows(u)), strict: (await setting('strict_checkin')) === '1', gps: !!(await setting('office_lat')) } }),

  'POST /api/checkin': async (req, res, u, b) => {
    allow(u.role !== 'admin');
    const now = new Date(), d = workDate(now, await ruleFor(u.id));
    need(!isOff(d), 'today is a holiday');
    const r = await one<AttendanceRow>('SELECT * FROM attendance WHERE user_id=? AND date=?', u.id, d);
    need(!r?.check_in, 'You already checked in today.');
    need(!r?.leave, 'you are on approved leave today');
    let selfie = null;
    if (b.selfie) {
      const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(b.selfie));
      need(m && m[1].length < 180000, 'selfie must be a small JPEG');
      selfie = Buffer.from(m[1], 'base64');
    }
    const pos = position(b);
    await officeCheck(pos);
    if ((await setting('strict_checkin')) === '1') need(selfie, 'Take a selfie first.');
    await run(upsertAtt, u.id, d, hm(now), selfie);
    await run('UPDATE attendance SET in_lat=?, in_lng=?, in_acc=? WHERE user_id=? AND date=?', pos.lat, pos.lng, pos.acc, u.id, d);
    return { ok: true };
  },
  'POST /api/checkout': async (req, res, u, b) => {
    allow(u.role !== 'admin');
    const pos = position(b);
    const now = new Date(), d = workDate(now, await ruleFor(u.id));
    const r = await one<AttendanceRow>('SELECT * FROM attendance WHERE user_id=? AND date=?', u.id, d);
    need(r?.check_in, 'Check in first.');
    need(!r.check_out, 'You already checked out today.');
    await run('UPDATE attendance SET check_out=?, out_lat=?, out_lng=?, out_acc=? WHERE user_id=? AND date=?', hm(now), pos.lat, pos.lng, pos.acc, u.id, d);
    return { ok: true };
  },
  'POST /api/early': async (req, res, u, b) => {
    allow(u.role !== 'admin');
    const d = workDate(new Date(), await ruleFor(u.id)), r = await one<AttendanceRow>('SELECT * FROM attendance WHERE user_id=? AND date=?', u.id, d);
    need(r?.check_in, 'Check in first.');
    need(!r.check_out, 'You already checked out today.');
    need(r.early_status !== 'approved', 'Already approved.');
    const reason = String(b.reason || '').trim().slice(0, 200);
    need(reason, 'Write a reason.');
    await run("UPDATE attendance SET early_reason=?, early_status='pending' WHERE user_id=? AND date=?", reason, u.id, d);
    await notifyBosses(u.dept_id, `${u.name} asks to leave early today: ${reason}`, u.id);
    return { ok: true };
  },
  'POST /api/early/decide': async (req, res, u, b) => {
    const x = await one("SELECT id,dept_id FROM users WHERE id=? AND role!='admin'", +b.user_id);
    need(x, 'no such person');
    allow(x.id !== u.id && (u.role === 'admin' || (u.role === 'manager' && u.dept_id === x.dept_id)));
    const d = workDate(new Date(), await ruleFor(x.id));
    const r = await one<AttendanceRow>("SELECT * FROM attendance WHERE user_id=? AND date=? AND early_status='pending'", x.id, d);
    need(r, 'No pending request.');
    await run('UPDATE attendance SET early_status=? WHERE user_id=? AND date=?', b.approve ? 'approved' : 'rejected', x.id, d);
    await notify(x.id, `Your request to leave early today was ${b.approve ? 'approved — it counts as a full day' : 'rejected'} by ${u.name}`);
    return { ok: true };
  },
  'GET /api/today': async (req, res, u): Promise<TodayRow[]> => {
    const now = new Date(), today = ymd(now);
    await runRecurring();
    const rules = await loadRules();
    const on = new Set((await all<{ user_id: number }>('SELECT DISTINCT user_id FROM sessions WHERE exp>? AND seen>?', Date.now(), Date.now() - 120e3)).map(r => r.user_id));
    const recs = Object.fromEntries<AttendanceRow | undefined>((await all<AttendanceRow>('SELECT user_id,date,check_in,check_out,leave,early_reason,early_status,in_lat,in_lng,in_acc,out_lat,out_lng,out_acc,(selfie IS NOT NULL) AS has_selfie FROM attendance WHERE date IN(?,?)', today, addDays(today, -1))).map(r => [r.user_id + r.date, r]));
    const out: TodayRow[] = [];
    for (const x of await scopeUsers(u)) {
      const d = workDate(now, rules(x)), r = recs[x.id + d];
      out.push({ id: x.id, date: d, name: x.name, dept_id: x.dept_id, phone: u.role === 'worker' ? undefined : x.phone, check_in: r?.check_in || null, check_out: r?.check_out || null, selfie: !!r?.has_selfie, early: r?.early_status ? { status: r.early_status, reason: r.early_reason } : null,
        status: isOff(d) ? 'holiday' : dayStatus(r, d, now, rules(x)), online: on.has(x.id), ...(await locs(r)) });
    }
    return out;
  },
  'GET /api/attendance': async (req, res, u, b, q): Promise<DayRow[]> => {
    const uid = Number(q.get('user')) || u.id, month = q.get('month') || ymd(new Date()).slice(0, 7);
    need(/^\d{4}-\d{2}$/.test(month), 'bad month');
    allow(await canSee(u, uid));
    const target = (await one<Pick<Staff, 'created' | 'shift_id'>>('SELECT created,shift_id FROM users WHERE id=?', uid))!;
    const rule = (await loadRules())(target);
    const now = new Date(), today = ymd(now);
    const recs = Object.fromEntries<AttendanceRow | undefined>((await all<AttendanceRow>('SELECT user_id,date,check_in,check_out,leave,early_status,in_lat,in_lng,in_acc,out_lat,out_lng,out_acc,(selfie IS NOT NULL) AS has_selfie FROM attendance WHERE user_id=? AND date LIKE ?', uid, month + '-%')).map(r => [r.date, r]));
    const out: DayRow[] = [], last = new Date(+month.slice(0, 4), +month.slice(5), 0).getDate();
    for (let i = 1; i <= last; i++) {
      const date = `${month}-${pad(i)}`;
      if (date > today || date < target.created) continue;
      const r = recs[date];
      out.push({ date, ...(await locs(r)), check_in: r?.check_in || null, check_out: r?.check_out || null, selfie: !!r?.has_selfie, status: isOff(date) ? 'holiday' : dayStatus(r, date, now, rule), no_checkout: !!r?.check_in && !r.check_out && date < today });
    }
    return out.reverse();
  },
  // Admin corrects a day (forgot to check in/out, wrong time). Empty times = no check-in that day.
  'POST /api/attendance/edit': async (req, res, u, b) => {
    allow(u.role === 'admin');
    need(await one("SELECT 1 AS x FROM users WHERE id=? AND role!='admin'", +b.user_id), 'pick a person');
    need(DATE.test(b.date || '') && b.date <= ymd(new Date()), 'pick a date up to today');
    const T = /^\d\d:\d\d$/;
    need(!b.check_in || T.test(b.check_in), 'check-in must look like 09:30');
    need(!b.check_out || T.test(b.check_out), 'check-out must look like 18:00');
    need(!b.check_out || b.check_in, 'check-out needs a check-in');
    await run('INSERT INTO attendance(user_id,date,check_in,check_out) VALUES(?,?,?,?) ON CONFLICT(user_id,date) DO UPDATE SET check_in=EXCLUDED.check_in, check_out=EXCLUDED.check_out, leave=NULL', +b.user_id, b.date, b.check_in || null, b.check_out || null);
    return { ok: true };
  },
  // Last-N-days report for salary. Money shown to admin only.
  'GET /api/report': async (req, res, u, b, q): Promise<Report> => {
    const days = Math.min(92, Math.max(7, Number(q.get('days')) || 30));
    const now = new Date(), to = ymd(now), from = addDays(to, -(days - 1));
    const rows: ReportRow[] = [], rules = await loadRules();
    for (const x of await scopeUsers(u)) {
      const s = await summarize(x, from, to, now, rules(x));
      const row: ReportRow = { id: x.id, name: x.name, dept_id: x.dept_id, ...s };
      if (u.role === 'admin') { row.salary = x.salary; row.ot_pay = await otPay(x.salary, s.working, s.ot_hours); row.pay = (s.working ? Math.round((x.salary / s.working) * s.payable) : 0) + row.ot_pay; }
      rows.push(row);
    }
    return { from, to, days, rows };
  },

  'GET /api/meta': async (req, res, u): Promise<Omit<Meta, 'users'> & { users: (Omit<UserInfo, 'salary'> & { salary?: number })[] }> => ({
    departments: await all('SELECT * FROM departments ORDER BY name'),
    shifts: await all('SELECT * FROM shifts ORDER BY start_time'),
    users: u.role === 'worker' ? [] : (await all<UserInfo>('SELECT id,name,username,role,dept_id,salary,shift_id,phone FROM users ORDER BY name'))
      .filter(x => u.role === 'admin' || x.dept_id === u.dept_id).map(x => u.role === 'admin' ? x : { ...x, salary: undefined }),
  }),
  'POST /api/departments': async (req, res, u, b) => {
    allow(u.role === 'admin');
    need(String(b.name || '').trim(), 'name required');
    try { await run('INSERT INTO departments(name) VALUES(?)', b.name.trim()); } catch { throw new HttpError(400, 'department exists'); }
    return { ok: true };
  },
  'POST /api/users': async (req, res, u, b) => {
    allow(u.role === 'admin');
    need(String(b.name || '').trim() && /^[\w.-]{3,30}$/.test(b.username || ''), 'name + username (3-30 chars) required');
    need(String(b.password || '').length >= 6, 'password min 6 chars');
    need(['admin', 'manager', 'worker'].includes(b.role), 'bad role');
    const salary = +b.salary || 0;
    need(salary >= 0, 'bad salary');
    if (b.role !== 'admin') need(await one('SELECT 1 AS x FROM departments WHERE id=?', +b.dept_id), 'pick a department');
    try {
      await run('INSERT INTO users(name,username,pass,role,dept_id,salary,phone,shift_id,created) VALUES(?,?,?,?,?,?,?,?,?)',
        b.name.trim(), b.username, hash(b.password), b.role, b.role === 'admin' ? null : +b.dept_id, salary, String(b.phone || '').replace(/[^\d]/g, '') || null, +b.shift_id || null, ymd(new Date()));
    } catch { throw new HttpError(400, 'username taken'); }
    return { ok: true };
  },
  'POST /api/users/update': async (req, res, u, b) => {
    allow(u.role === 'admin');
    const x = await one('SELECT * FROM users WHERE id=?', +b.id);
    need(x, 'no such person');
    if (b.salary !== undefined) { need(+b.salary >= 0, 'bad salary'); await run('UPDATE users SET salary=? WHERE id=?', +b.salary, x.id); }
    if (b.shift_id !== undefined) await run('UPDATE users SET shift_id=? WHERE id=?', +b.shift_id || null, x.id);
    if (b.created !== undefined) { need(DATE.test(b.created) && b.created <= ymd(new Date()), 'joining date must be a date up to today'); await run('UPDATE users SET created=? WHERE id=?', b.created, x.id); }
    if (b.password !== undefined) {
      need(String(b.password).length >= 6, 'password min 6 chars');
      await run('UPDATE users SET pass=? WHERE id=?', hash(String(b.password)), x.id);
      await run('DELETE FROM sessions WHERE user_id=? AND token!=?', x.id, getSid(req)); // signs out their other devices
      fails.delete(x.username.toLowerCase());
    }
    if (b.phone !== undefined) await run('UPDATE users SET phone=? WHERE id=?', String(b.phone).replace(/[^\d]/g, '') || null, x.id);
    return { ok: true };
  },
  // Change your own password; every other device is signed out.
  'POST /api/password': async (req, res, u, b) => {
    const x = (await one<{ pass: string }>('SELECT pass FROM users WHERE id=?', u.id))!;
    need(verify(String(b.old || ''), x.pass), 'Current password is wrong.');
    need(String(b.password || '').length >= 6, 'New password needs 6 or more characters.');
    await run('UPDATE users SET pass=? WHERE id=?', hash(String(b.password)), u.id);
    await run('DELETE FROM sessions WHERE user_id=? AND token!=?', u.id, getSid(req));
    return { ok: true };
  },
  'POST /api/shifts': async (req, res, u, b) => {
    allow(u.role === 'admin');
    need(String(b.name || '').trim() && /^\d\d:\d\d$/.test(b.start_time || '') && /^\d\d:\d\d$/.test(b.end_time || ''), 'name, start and end time required');
    try { await run('INSERT INTO shifts(name,start_time,end_time) VALUES(?,?,?)', b.name.trim(), b.start_time, b.end_time); } catch { throw new HttpError(400, 'shift name exists'); }
    return { ok: true };
  },

  // ---- settings (admin)
  // Where the data lives + a full backup download (admin). No passwords or photos in the file.
  'GET /api/dbinfo': async (req, res, u): Promise<DbInfo> => {
    allow(u.role === 'admin');
    const counts: Record<string, number> = {};
    for (const t of ['users', 'departments', 'attendance', 'tasks', 'goals', 'leaves', 'notices']) counts[t] = (await one(`SELECT COUNT(*)::int AS n FROM ${t}`)).n;
    const v = (await one('SELECT version() AS v')).v.split(' ').slice(0, 2).join(' ');
    const mb = Math.round((await one('SELECT pg_database_size(current_database()) AS b')).b / 1048576 * 10) / 10;
    const url = process.env.DATABASE_URL || '';
    return { engine: v, size_mb: mb, counts, where: /127\.0\.0\.1|localhost/.test(url) ? 'Local PostgreSQL on this computer (folder: pgdata)' : 'Hosted PostgreSQL (' + (url.split('@')[1] || '').split('/')[0] + ')' };
  },
  'GET /api/backup': async (req, res, u) => {
    allow(u.role === 'admin');
    const data: Record<string, unknown> = { exported: new Date().toISOString() };
    for (const t of ['departments', 'shifts', 'goals', 'recurring', 'leaves', 'adjustments', 'notices']) data[t] = await all(`SELECT * FROM ${t} ORDER BY id`);
    data.users = await all('SELECT id,name,username,role,dept_id,salary,shift_id,phone,created FROM users ORDER BY id');
    data.attendance = await all('SELECT user_id,date,check_in,check_out,leave,early_reason,early_status,in_lat,in_lng,in_acc,out_lat,out_lng,out_acc FROM attendance ORDER BY date,user_id');
    data.tasks = await all('SELECT id,dept_id,goal_id,title,assignee_id,priority,due,status,note,updated FROM tasks ORDER BY id');
    data.settings = await all("SELECT key,value FROM settings WHERE key!='office_secret'");
    return { __file: `rollcall-backup-${ymd(new Date())}.json`, type: 'application/json', body: JSON.stringify(data, null, 1) } satisfies FileOut;
  },
  'GET /api/settings': async (req, res, u) => {
    allow(u.role === 'admin');
    const out: Record<string, string> = {};
    for (const k of SETTING_KEYS) out[k] = await setting(k);
    return out;
  },
  'POST /api/settings': async (req, res, u, b) => {
    allow(u.role === 'admin');
    for (const k of NUM_KEYS) if (b[k] !== undefined) need(+b[k] >= 0 && +b[k] < 1e6, `bad ${k}`);
    for (const k of TIME_KEYS) if (b[k] !== undefined) need(/^\d\d:\d\d$/.test(b[k]), 'times must look like 09:00');
    for (const k of SETTING_KEYS) {
      if (b[k] === undefined) continue;
      const v = k === 'strict_checkin' ? (b[k] ? '1' : '0') : NUM_KEYS.includes(k) ? String(+b[k]) : String(b[k]).trim();
      await run('UPDATE settings SET value=? WHERE key=?', v, k);
    }
    clearSettingsCache();
    return { ok: true };
  },
  'GET /api/selfie': async (req, res, u, b, q) => {
    const uid = Number(q.get('user')), date = q.get('date') || '';
    allow(uid === u.id || (u.role !== 'worker' && await canSee(u, uid)));
    need(DATE.test(date), 'bad date');
    const r = await one('SELECT selfie FROM attendance WHERE user_id=? AND date=?', uid, date);
    need(r?.selfie, 'no selfie');
    return Buffer.from(r.selfie);
  },

  // ---- leave: worker asks, department head / admin decides, approval writes into attendance
  'GET /api/leaves': async (req, res, u): Promise<Leaves> => {
    const base = 'SELECT l.*, a.name AS person, a.dept_id FROM leaves l JOIN users a ON a.id=l.user_id';
    const rows: Omit<LeaveRequest, 'used'>[] = u.role === 'admin' ? await all(base + ' ORDER BY l.id DESC')
      : u.role === 'manager' ? await all(base + ' WHERE a.dept_id=? ORDER BY l.id DESC', u.dept_id)
      : await all(base + ' WHERE l.user_id=? ORDER BY l.id DESC', u.id);
    const allowance = +(await setting('leave_allowance'));
    const out: LeaveRequest[] = [];
    for (const r of rows) out.push({ ...r, used: await usedPaid(r.user_id) });
    return { allowance, left: allowance - await usedPaid(u.id), rows: out };
  },
  'POST /api/leaves': async (req, res, u, b) => {
    allow(u.role !== 'admin');
    need(DATE.test(b.from_date || '') && DATE.test(b.to_date || '') && b.to_date >= b.from_date, 'pick valid from and to dates');
    need(['paid', 'unpaid'].includes(b.type), 'pick paid or unpaid');
    need(b.from_date >= ymd(new Date()), 'leave must start today or later');
    const days = workDays(b.from_date, b.to_date);
    need(days > 0, 'those dates are all holidays');
    need(days <= 92, 'too long');
    need(!(await one("SELECT 1 AS x FROM leaves WHERE user_id=? AND status IN('pending','approved') AND from_date<=? AND to_date>=?", u.id, b.to_date, b.from_date)), 'you already have leave on those dates');
    if (b.type === 'paid') need(days <= +(await setting('leave_allowance')) - await usedPaid(u.id), 'not enough paid leave left');
    await run('INSERT INTO leaves(user_id,from_date,to_date,days,type,reason,created) VALUES(?,?,?,?,?,?,?)',
      u.id, b.from_date, b.to_date, days, b.type, String(b.reason || '').slice(0, 300), ymd(new Date()));
    await notifyBosses(u.dept_id, `${u.name} asked for ${days} day(s) of ${b.type} leave (${b.from_date} to ${b.to_date})`, u.id);
    return { ok: true };
  },
  'POST /api/leaves/cancel': async (req, res, u, b) => {
    const l = await one('SELECT * FROM leaves WHERE id=?', +b.id);
    need(l, 'no such request'); allow(l.user_id === u.id); need(l.status === 'pending', 'already decided');
    await run("UPDATE leaves SET status='cancelled' WHERE id=?", l.id);
    return { ok: true };
  },
  'POST /api/leaves/decide': async (req, res, u, b) => {
    const l = await one('SELECT l.*, a.dept_id FROM leaves l JOIN users a ON a.id=l.user_id WHERE l.id=?', +b.id);
    need(l, 'no such request'); need(l.status === 'pending', 'already decided');
    allow(l.user_id !== u.id && (u.role === 'admin' || (u.role === 'manager' && u.dept_id === l.dept_id)));
    if (b.approve) {
      if (l.type === 'paid') need(l.days <= +(await setting('leave_allowance')) - (await usedPaid(l.user_id) - l.days), 'not enough paid leave left');
      for (let d = l.from_date; d <= l.to_date; d = addDays(d, 1)) {
        if (isOff(d)) continue;
        await run('INSERT INTO attendance(user_id,date,leave) VALUES(?,?,?) ON CONFLICT(user_id,date) DO UPDATE SET leave=EXCLUDED.leave WHERE attendance.check_in IS NULL', l.user_id, d, l.type);
      }
    }
    await run('UPDATE leaves SET status=?, decided_by=? WHERE id=?', b.approve ? 'approved' : 'rejected', u.id, l.id);
    await notify(l.user_id, `Your leave ${l.from_date} to ${l.to_date} was ${b.approve ? 'approved' : 'rejected'} by ${u.name}`);
    return { ok: true };
  },

  // ---- notice board
  'GET /api/notices': () => all<Notice>('SELECT n.*, u.name AS author FROM notices n LEFT JOIN users u ON u.id=n.created_by ORDER BY n.pinned DESC, n.id DESC LIMIT 20'),
  'POST /api/notices': async (req, res, u, b) => {
    allow(u.role !== 'worker');
    need(String(b.text || '').trim(), 'write something');
    await run('INSERT INTO notices(text,pinned,created_by,created) VALUES(?,?,?,?)', String(b.text).trim().slice(0, 500), b.pinned ? 1 : 0, u.id, ymd(new Date()));
    return { ok: true };
  },

  // ---- advances & deductions (admin records; deducted from the payslip of the month chosen)
  'GET /api/adjustments': async (req, res, u, b, q) => {
    allow(u.role === 'admin');
    return all('SELECT a.*, p.name AS person FROM adjustments a JOIN users p ON p.id=a.user_id ORDER BY a.id DESC LIMIT 100');
  },
  'POST /api/adjustments': async (req, res, u, b) => {
    allow(u.role === 'admin');
    need(await one("SELECT 1 AS x FROM users WHERE id=? AND role!='admin'", +b.user_id), 'pick a person');
    need(/^\d{4}-\d{2}$/.test(b.month || ''), 'pick the month to deduct in');
    need(+b.amount > 0, 'amount must be more than 0');
    need(['advance', 'deduction'].includes(b.kind), 'pick advance or deduction');
    await run('INSERT INTO adjustments(user_id,month,amount,kind,note,created) VALUES(?,?,?,?,?,?)', +b.user_id, b.month, +b.amount, b.kind, String(b.note || '').slice(0, 200), ymd(new Date()));
    return { ok: true };
  },

  // ---- payslip: admin sees anyone, a person sees their own. Pay = salary / working days in the month * payable days (+ overtime).
  'GET /api/payslip': async (req, res, u, b, q): Promise<Payslip> => {
    const uid = Number(q.get('user')) || u.id, month = q.get('month') || ymd(new Date()).slice(0, 7);
    need(/^\d{4}-\d{2}$/.test(month), 'bad month');
    allow(u.role === 'admin' || uid === u.id);
    const x = await one<Staff>("SELECT id,name,role,dept_id,salary,created,shift_id FROM users WHERE id=? AND role!='admin'", uid);
    need(x, 'no such person');
    const now = new Date(), first = month + '-01', last = ymd(new Date(+month.slice(0, 4), +month.slice(5), 0));
    const s = await summarize(x, first, last < ymd(now) ? last : ymd(now), now, (await loadRules())(x));
    const monthWork = workDays(first, last);
    const base = Math.round(x.salary / monthWork * s.payable), ot = await otPay(x.salary, monthWork, s.ot_hours), gross = base + ot;
    const pct = async (k: string) => Math.round(base * +(await setting(k)) / 100);
    const pf = await pct('pf_pct'), esi = await pct('esi_pct'), tds = await pct('tds_pct'), pt = base > 0 ? +(await setting('prof_tax')) : 0;
    const adj = await all<Payslip['adj'][number]>('SELECT id,kind,amount,note FROM adjustments WHERE user_id=? AND month=? ORDER BY id', x.id, month);
    const adjTotal = adj.reduce((a, r) => a + r.amount, 0);
    const dept = (await one('SELECT name FROM departments WHERE id=?', x.dept_id))?.name;
    return { month, name: x.name, role: x.role, dept, salary: x.salary, monthWork, ...s, base, ot_pay: ot, gross, pf, esi, tds, pt, adj, net: gross - pf - esi - tds - pt - adjTotal, partial: last > ymd(now) };
  },

  // ---- performance: 50% attendance + 50% tasks finished (done / due in window), ranked per department
  'GET /api/performance': async (req, res, u, b, q): Promise<Performance> => {
    const days = Math.min(92, Math.max(7, Number(q.get('days')) || 30));
    const now = new Date(), to = ymd(now), from = addDays(to, -(days - 1));
    const rows: PerformanceRow[] = [], rules = await loadRules();
    for (const x of await scopeUsers(u)) {
      const s = await summarize(x, from, to, now, rules(x));
      const att = s.working ? Math.min(100, Math.round(s.payable / s.working * 100)) : null;
      const t = (await one<{ total: number; done: number }>("SELECT COUNT(*)::int AS total, COALESCE(SUM((status='done')::int),0)::int AS done FROM tasks WHERE assignee_id=? AND due BETWEEN ? AND ? AND (status='done' OR due<?)", x.id, from, to, to))!;
      const tasks = t.total ? Math.round(t.done / t.total * 100) : null;
      const parts = [att, tasks].filter(v => v !== null);
      rows.push({ id: x.id, name: x.name, dept_id: x.dept_id, att, tasks, task_total: t.total, task_done: t.done, score: parts.length ? Math.round(parts.reduce((a, v) => a + v, 0) / parts.length) : null, rank: null });
    }
    const rank = new Map<number | null, number>();
    rows.sort((a, b) => (b.score ?? -1) - (a.score ?? -1)).forEach(r => { const n = (rank.get(r.dept_id) || 0) + 1; rank.set(r.dept_id, n); r.rank = r.score === null ? null : n; });
    return { from, to, rows };
  },

  // Attendance + tasks per person for today, this week (from Monday) or this month.
  'GET /api/overview': async (req, res, u, b, q): Promise<Overview> => {
    allow(u.role !== 'worker');
    const asked = q.get('period'), period: Period = asked === 'week' || asked === 'month' ? asked : 'day';
    const now = new Date(), to = ymd(now);
    const from = period === 'day' ? to : period === 'week' ? addDays(to, -((now.getDay() + 6) % 7)) : to.slice(0, 8) + '01';
    const tasks = await all<{ assignee_id: number; status: Task['status']; n: number; overdue: number }>(`SELECT assignee_id, status, COUNT(*)::int AS n, COALESCE(SUM((due < ? AND status IN('open','not_done'))::int),0)::int AS overdue
      FROM tasks WHERE (due BETWEEN ? AND ?) OR (updated BETWEEN ? AND ?) OR (status IN('open','not_done','submitted') AND due < ?) GROUP BY assignee_id, status`, to, from, to, from, to, to);
    const rules = await loadRules(), rows: OverviewRow[] = [];
    for (const x of await scopeUsers(u)) {
      const s = await summarize(x, from, to, now, rules(x));
      const t = { open: 0, submitted: 0, done: 0, not_done: 0, overdue: 0 };
      for (const r of tasks) if (r.assignee_id === x.id) { t[r.status] += r.n; t.overdue += r.overdue; }
      rows.push({ id: x.id, name: x.name, dept_id: x.dept_id, present: s.present, half: s.half, leave: s.leave, absent: s.absent, working: s.working, ot_hours: s.ot_hours, payable: s.payable, tasks: t });
    }
    return { period, from, to, rows };
  },

  // goals: department + time period; progress comes from their tasks
  'GET /api/goals': async (req, res, u): Promise<Goal[]> => {
    const base = `SELECT g.*, d.name AS dept,
      (SELECT COUNT(*)::int FROM tasks WHERE goal_id=g.id) AS total,
      (SELECT COUNT(*)::int FROM tasks WHERE goal_id=g.id AND status='done') AS done,
      (SELECT COUNT(*)::int FROM tasks WHERE goal_id=g.id AND status='submitted') AS submitted,
      (SELECT COUNT(*)::int FROM tasks WHERE goal_id=g.id AND status='not_done') AS not_done
      FROM goals g JOIN departments d ON d.id=g.dept_id`;
    if (u.role === 'admin') return all(base + ' ORDER BY g.end_date');
    return all(base + ' WHERE g.dept_id=? ORDER BY g.end_date', u.dept_id);
  },
  'POST /api/goals': async (req, res, u, b) => {
    allow(u.role !== 'worker');
    need(String(b.title || '').trim(), 'title required');
    const dept = u.role === 'admin' ? +b.dept_id : u.dept_id;
    need(await one('SELECT 1 AS x FROM departments WHERE id=?', dept), 'pick a department');
    need(DATE.test(b.start_date || '') && DATE.test(b.end_date || ''), 'start and end date required');
    need(b.end_date >= b.start_date, 'end date is before start date');
    await run('INSERT INTO goals(dept_id,title,start_date,end_date,created_by) VALUES(?,?,?,?,?)', dept, b.title.trim(), b.start_date, b.end_date, u.id);
    return { ok: true };
  },

  'GET /api/tasks': async (req, res, u): Promise<Task[]> => {
    await runRecurring();
    if (u.role === 'admin') return all(`${taskSelect} ORDER BY ${prioSort}, t.due`);
    if (u.role === 'manager') return all(`${taskSelect} WHERE t.dept_id=? ORDER BY ${prioSort}, t.due`, u.dept_id);
    return all(`${taskSelect} WHERE t.assignee_id=? ORDER BY ${prioSort}, t.due`, u.id);
  },
  'POST /api/tasks': async (req, res, u, b) => {
    allow(u.role !== 'worker');
    need(String(b.title || '').trim(), 'title required');
    need(PRIORITIES.includes(b.priority), 'pick a priority');
    const a = await one("SELECT * FROM users WHERE id=? AND role!='admin'", +b.assignee_id);
    need(a, 'pick assignee');
    allow(u.role === 'admin' || a.dept_id === u.dept_id);
    need(!b.due || DATE.test(b.due), 'bad due date');
    let goal: Pick<Goal, 'id' | 'dept_id' | 'end_date'> | undefined;
    if (b.goal_id) { goal = await one('SELECT * FROM goals WHERE id=?', +b.goal_id); need(goal && goal.dept_id === a.dept_id, 'goal belongs to another department'); }
    await run('INSERT INTO tasks(dept_id,goal_id,title,assignee_id,priority,due,created_by,updated) VALUES(?,?,?,?,?,?,?,?)',
      a.dept_id, goal?.id ?? null, b.title.trim(), a.id, b.priority, b.due || goal?.end_date || null, u.id, ymd(new Date()));
    if (a.id !== u.id) await notify(a.id, `New task from ${u.name}: ${b.title.trim()}`);
    return { ok: true };
  },
  'POST /api/tasks/submit': async (req, res, u, b) => {
    const t = await one<Task>('SELECT * FROM tasks WHERE id=?', +b.id);
    need(t, 'no such task'); allow(t.assignee_id === u.id);
    need(t.status === 'open' || t.status === 'not_done', 'cannot submit now');
    let proof = null;
    if (b.proof) {
      const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(b.proof));
      need(m && m[1].length < 250000, 'proof must be a small JPEG photo');
      proof = Buffer.from(m[1], 'base64');
    }
    await run("UPDATE tasks SET status='submitted', updated=?, proof=COALESCE(?, proof) WHERE id=?", ymd(new Date()), proof, t.id);
    await notifyBosses(t.dept_id, `${u.name} marked done: ${t.title}`, u.id);
    return { ok: true };
  },
  'POST /api/tasks/review': async (req, res, u, b) => {
    const t = await one<Task>('SELECT * FROM tasks WHERE id=?', +b.id);
    need(t, 'no such task'); allow(sameDept(u, t));
    need(t.status === 'submitted', 'not submitted');
    need(typeof b.done === 'boolean', 'done must be true/false');
    await run('UPDATE tasks SET status=?, note=?, updated=? WHERE id=?', b.done ? 'done' : 'not_done', String(b.note || '').slice(0, 300), ymd(new Date()), t.id);
    await notify(t.assignee_id, `"${t.title}" was marked ${b.done ? 'Done' : 'Not done'} by ${u.name}${b.done || !b.note ? '' : ': ' + String(b.note).slice(0, 100)}`);
    return { ok: true };
  },
  'GET /api/proof': async (req, res, u, b, q) => {
    const t = await one<{ dept_id: number; assignee_id: number; proof: Uint8Array | null }>('SELECT dept_id,assignee_id,proof FROM tasks WHERE id=?', Number(q.get('id')));
    need(t?.proof, 'no proof');
    allow(t.assignee_id === u.id || sameDept(u, t));
    return Buffer.from(t.proof);
  },

  // ---- repeating tasks
  'GET /api/recurring': async (req, res, u): Promise<Recurring[]> => {
    allow(u.role !== 'worker');
    const base = 'SELECT r.*, a.name AS assignee, d.name AS dept FROM recurring r JOIN users a ON a.id=r.assignee_id JOIN departments d ON d.id=r.dept_id';
    return u.role === 'admin' ? all(base + ' ORDER BY r.id DESC') : all(base + ' WHERE r.dept_id=? ORDER BY r.id DESC', u.dept_id);
  },
  'POST /api/recurring': async (req, res, u, b) => {
    allow(u.role !== 'worker');
    need(String(b.title || '').trim(), 'title required');
    need(PRIORITIES.includes(b.priority), 'pick a priority');
    need(['daily', 'weekly', 'monthly'].includes(b.freq), 'pick how often');
    const a = await one("SELECT * FROM users WHERE id=? AND role!='admin'", +b.assignee_id);
    need(a, 'pick assignee'); allow(u.role === 'admin' || a.dept_id === u.dept_id);
    const dow = b.freq === 'weekly' ? Math.min(6, Math.max(0, +b.dow || 1)) : null, dom = b.freq === 'monthly' ? Math.min(31, Math.max(1, +b.dom || 1)) : null;
    await run('INSERT INTO recurring(dept_id,title,assignee_id,priority,freq,dow,dom,created_by) VALUES(?,?,?,?,?,?,?,?)', a.dept_id, b.title.trim(), a.id, b.priority, b.freq, dow, dom, u.id);
    return { ok: true };
  },

  'POST /api/delete': async (req, res, u, b): Promise<Trashed> => tx(async q => {
    const { label, snap } = await removeItem(q, u, String(b.kind), b.id);
    const [t] = await q('INSERT INTO trash(kind,item_id,label,data,by_user) VALUES(?,?,?,?,?) RETURNING id', b.kind, +b.id, label, JSON.stringify(snap), u.id);
    return { trash_id: t.id, label };
  }),
  'POST /api/undo': async (req, res, u, b): Promise<Trashed> => tx(async q => {
    const [t] = await q('SELECT * FROM trash WHERE id=? FOR UPDATE', +b.trash_id);
    need(t && t.state === 'deleted', 'Nothing to undo.');
    allow(t.by_user === u.id || u.role === 'admin');
    await restoreRows(q, JSON.parse(t.data));
    await q("UPDATE trash SET state='restored' WHERE id=?", t.id);
    return { trash_id: t.id, label: t.label };
  }),
  'POST /api/redo': async (req, res, u, b): Promise<Trashed> => tx(async q => {
    const [t] = await q('SELECT * FROM trash WHERE id=? FOR UPDATE', +b.trash_id);
    need(t && t.state === 'restored', 'Nothing to redo.');
    allow(t.by_user === u.id || u.role === 'admin');
    const { snap } = await removeItem(q, u, t.kind, t.item_id);
    await q("UPDATE trash SET state='deleted', data=? WHERE id=?", JSON.stringify(snap), t.id);
    return { trash_id: t.id, label: t.label };
  }),

  // ---- notifications (bell)
  'GET /api/notifications': async (req, res, u): Promise<Notifications> => ({
    unread: (await one<{ n: number }>('SELECT COUNT(*)::int AS n FROM notifications WHERE user_id=? AND NOT is_read', u.id))!.n,
    rows: await all('SELECT id,text,is_read,(extract(epoch from created)*1000)::float8 AS ts FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 25', u.id),
  }),
  'POST /api/notifications/read': async (req, res, u) => { await run('UPDATE notifications SET is_read=true WHERE user_id=?', u.id); return { ok: true }; },
};

export async function handle(req: Request, pathStr: string): Promise<Response> {
  const url = new URL(req.url);
  const route = `${req.method} /api/${pathStr}`;
  const res: { cookie?: string } = {};
  let status = 200, out: unknown;
  try {
    const h: Handler | undefined = Object.hasOwn(routes, route) ? routes[route] : undefined;
    if (!h) throw new HttpError(404, 'not found');
    const u = await getUser(req);
    if (!u && route !== 'POST /api/login') throw new HttpError(401, 'login required');
    let b: Body = {};
    if (req.method === 'POST') {
      need((req.headers.get('content-type') || '').startsWith('application/json'), 'json only');
      const s = await req.text();
      if (s.length > 3e5) throw new HttpError(413, 'too big');
      try { b = JSON.parse(s || '{}'); } catch { throw new HttpError(400, 'bad json'); }
    }
    out = await h(req, res, u as SessionUser, b, url.searchParams); // null only for login, which ignores it
  } catch (e) {
    if (!(e instanceof HttpError)) console.error(e);
    const err = e as { code?: unknown; message?: string };
    const down = ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', '57P01'].includes(String(err.code)) || /DATABASE_URL/.test(err.message || '');
    status = e instanceof HttpError ? e.code : down ? 503 : 500;
    out = { error: e instanceof HttpError ? e.message : down ? 'The database is not reachable. Restart the app with: npm run dev' : 'server error' };
  }
  const file = out as FileOut | null;
  if (file?.__file) return new Response(file.body, { headers: { 'Content-Type': file.type, 'Content-Disposition': `attachment; filename="${file.__file}"`, 'Cache-Control': 'no-store' } });
  if (Buffer.isBuffer(out)) return new Response(new Uint8Array(out), { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=3600' } });
  const headers = new Headers({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  if (res.cookie) headers.append('Set-Cookie', res.cookie);
  return new Response(JSON.stringify(out), { status, headers });
}
