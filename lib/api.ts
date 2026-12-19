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
interface AttendanceRow { manual?: import('./types').DayStatus | null;
  user_id: number; date: string; check_in: string | null; check_out: string | null; leave: 'paid' | 'unpaid' | null;
  early_reason: string | null; early_status: 'pending' | 'approved' | 'rejected' | null; has_selfie?: boolean;
  in_lat: number | null; in_lng: number | null; in_acc: number | null; out_lat: number | null; out_lng: number | null; out_acc: number | null;
}
/** A handler result sent as a file download. */
interface FileOut { __file: string; type: string; body: string }
type Gps = Pick<Place, 'lat' | 'lng' | 'acc'>;


const WEEK_OFF = (process.env.WEEK_OFF ?? '0').split(',').filter(Boolean).map(Number); // 0 = Sunday holiday
const PRIORITIES = ['urgent','very_important', 'important', 'less_important', 'optional'];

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
const digest=(value:string)=>crypto.createHash('sha256').update(value).digest('hex');
const getSid=(req:Request)=>{
  const raw=/(?:^|;\s*)sid=([a-f0-9]{48}|[a-f0-9]{64})(?:;|$)/.exec(req.headers.get('cookie')||'')?.[1];
  // Legacy 12-hour sessions expire naturally. New cookies are never stored verbatim.
  return raw?.length===64?'v2:'+digest(raw):raw;
};
const secureCookie=(req:Request)=>new URL(req.url).protocol==='https:'||req.headers.get('x-forwarded-proto')==='https'||process.env.VERCEL==='1';
const cookieFor=(req:Request,value:string)=>'sid='+value+'; HttpOnly; SameSite=Strict; Path=/; Max-Age='+(value?'43200':'0')+(secureCookie(req)?'; Secure':'');
function newPassword(value:unknown){
  need(typeof value==='string'&&value.trim().length>=15&&value.length<=128,'Use a password of 15 to 128 characters.');
}
async function checkLimit(bucket:string){
  const now=Date.now();
  const allowed=await one(`INSERT INTO sign_in_limits(bucket,attempts,expires) VALUES(?,1,?)
    ON CONFLICT(bucket) DO UPDATE SET
    attempts=CASE WHEN sign_in_limits.expires<=? THEN 1 ELSE sign_in_limits.attempts+1 END,
    expires=CASE WHEN sign_in_limits.expires<=? THEN excluded.expires ELSE sign_in_limits.expires END
    WHERE sign_in_limits.attempts<5 OR sign_in_limits.expires<=? RETURNING attempts`,bucket,now+300000,now,now,now);
  if(!allowed)throw new HttpError(429,'Too many attempts. Try again in five minutes.');
}
async function readBody(req:Request,limit:number):Promise<Body>{
  const origin=req.headers.get('origin');
  const site=req.headers.get('sec-fetch-site');
  // Next may construct req.url with an internal hostname even for a direct request.
  const url=new URL(req.url);
  const host=req.headers.get('host')||url.host;
  const protocol=process.env.VERCEL&&req.headers.has('host')?'https:':url.protocol;
  allow((!site||site==='same-origin'||site==='none')&&(!origin||origin===protocol+'//'+host.toLowerCase()));
  need(req.headers.get('content-type')?.split(';')[0].trim().toLowerCase()==='application/json','JSON required');
  if(Number(req.headers.get('content-length'))>limit)throw new HttpError(413,'Request is too large');
  const reader=req.body?.getReader();
  if(!reader)return {};
  const decoder=new TextDecoder();
  let text='',size=0;
  for(;;){
    const chunk=await reader.read();
    if(chunk.done)break;
    size+=chunk.value.byteLength;
    if(size>limit){await reader.cancel();throw new HttpError(413,'Request is too large')}
    text+=decoder.decode(chunk.value,{stream:true});
  }
  let data;
  try{data=JSON.parse((text+decoder.decode())||'{}')}catch{throw new HttpError(400,'Invalid JSON')}
  need(data&&typeof data==='object'&&!Array.isArray(data),'Expected a JSON object');
  return data;
}

async function getUser(req: Request): Promise<SessionUser | null> {
  const t = getSid(req);
  if (!t) return null;
  const row = await one<SessionUser & { seen: number }>('SELECT u.id,u.name,coalesce(u.d2h_id,u.username) AS username,u.role,u.dept_id,u.hr,u.remote,d.name AS department,s.seen FROM sessions s JOIN users u ON u.id=s.user_id LEFT JOIN departments d ON d.id=u.dept_id WHERE s.token=? AND s.exp>?', t, Date.now());
  if (!row) return null;
  const { seen, ...u } = row;
  if (Date.now() - seen > 30e3) await run('UPDATE sessions SET seen=? WHERE token=?', Date.now(), t); // heartbeat = online (online window is 2 min)
  return u;
}


// HR and Finance are a single administrator-assigned role. Department names alone never grant financial access.
const finance = (u:SessionUser) => u.role==='admin' || (u.role==='manager' && u.hr);
const marketing = (u:SessionUser) => u.role==='admin' || u.department?.trim().toLowerCase()==='marketing';
const canManagePlan = (u:SessionUser,p:{kind:string;dept_id:number}) =>
  p.kind==='post' ? marketing(u) && (u.role==='admin'||u.dept_id===p.dept_id) : sameDept(u,p);

async function scopeUsers(u: SessionUser): Promise<Staff[]> {
  const cols = 'id,name,role,dept_id,created,salary,shift_id,phone';
  if (finance(u)) return all(`SELECT ${cols} FROM users WHERE role!='admin' ORDER BY name`);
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
  for (let d = from; d <= to; d = addDays(d, 1)) {
    if (d < user.created && !recs[d]) continue;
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
// Enforce attendance rules using the authenticated account, never a submitted mode.
const locationRequired=async(u:SessionUser)=>!u.remote||(await setting('remote_gps'))!=='0';
const selfieRequired=async(u:SessionUser)=>u.remote?(await setting('remote_selfie'))!=='0':(await setting('strict_checkin'))==='1';
const attendancePosition=async(u:SessionUser,b:Body)=>await locationRequired(u)?position(b):{lat:null,lng:null,acc:null};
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
const notifyBosses = async (deptId: number | null, text: string, exceptId: number, includeHR=true) => { for (const x of await all<{ id: number }>("SELECT id FROM users WHERE (role='admin' OR (role='manager' AND (dept_id=? OR (hr AND ?)))) AND id!=?", deptId,includeHR,exceptId)) await notify(x.id, text); };

// Repeating tasks create themselves, once a day, the first time anyone loads tasks or the board.
async function runRecurring() {
  const now = new Date(), today = ymd(now);
  if (isOff(today)) return;
  const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  for (const r of await all<Recurring>('SELECT r.* FROM recurring r LEFT JOIN goals g ON r.goal_id=g.id LEFT JOIN plans p ON p.id=g.project_id WHERE (r.last_run IS NULL OR r.last_run<?) AND (r.goal_id IS NULL OR p.finished=false)', today)) {
    const due = r.freq === 'daily' || (r.freq === 'weekly' && now.getDay() === r.dow) || (r.freq === 'monthly' && now.getDate() === Math.min(r.dom ?? 1, lastDay));
    if (!due) continue;
    if (!(await all('UPDATE recurring SET last_run=? WHERE id=? AND (last_run IS NULL OR last_run<?) RETURNING id', today, r.id, today)).length) continue;
    await run('INSERT INTO tasks(dept_id,title,assignee_id,priority,due,created_by,updated,goal_id,instructions,project_id) VALUES(?,?,?,?,?,?,?,?,?,(SELECT project_id FROM goals WHERE id=?))', r.dept_id, r.title, r.assignee_id, r.priority, today, r.created_by, today,r.goal_id,r.instructions,r.goal_id);
    await notify(r.assignee_id, `New repeating task: ${r.title}`);
  }
}

const workDays = (from: string, to: string) => { let n = 0; for (let d = from; d <= to; d = addDays(d, 1)) if (!isOff(d)) n++; return n; };
const usedPaid = async (uid: number) => (await one<{ n: number }>("SELECT COALESCE(SUM(days),0)::int AS n FROM leaves WHERE user_id=? AND type='paid' AND status IN('pending','approved') AND from_date LIKE ?", uid, ymd(new Date()).slice(0, 4) + '-%'))!.n;

const taskSelect = `SELECT ARRAY(SELECT m.name FROM tasks sibling JOIN users m ON m.id=sibling.assignee_id WHERE sibling.batch=t.batch ORDER BY m.name) team,t.id,t.dept_id,t.goal_id,t.title,t.assignee_id,t.priority,t.due,t.status,t.note,t.instructions,t.created_by,t.updated,(t.proof IS NOT NULL) AS has_proof, a.name AS assignee, d.name AS dept, g.title AS goal,coalesce(t.project_id,g.project_id) AS project_id,pr.title AS project,
 coalesce(nullif(pr.details->>'business','')::int,t.business_id) AS business_id,coalesce(nullif(pr.details->>'vertical','')::int,t.vertical_id) AS vertical_id,
 org.title AS company,unit.title AS area FROM tasks t
  JOIN users a ON a.id=t.assignee_id JOIN departments d ON d.id=t.dept_id LEFT JOIN goals g ON g.id=t.goal_id
  LEFT JOIN plans pr ON pr.id=coalesce(t.project_id,g.project_id)
  LEFT JOIN workspace org ON org.id=coalesce(nullif(pr.details->>'business','')::int,t.business_id)
  LEFT JOIN workspace unit ON unit.id=coalesce(nullif(pr.details->>'vertical','')::int,t.vertical_id)`;
const prioSort = `CASE t.priority WHEN 'urgent' THEN -1 WHEN 'very_important' THEN 0 WHEN 'important' THEN 1 WHEN 'less_important' THEN 2 ELSE 3 END`;
const upsertAtt = 'INSERT INTO attendance(user_id,date,check_in,selfie) VALUES(?,?,?,?) ON CONFLICT(user_id,date) DO UPDATE SET check_in=EXCLUDED.check_in, selfie=EXCLUDED.selfie,manual=NULL';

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
  plan: { t:'plans', label:r=>r.title, can:canManagePlan, deps:[['goals','project_id','unlink'],['tasks','project_id','unlink']] },
  invoice: { t:'ledger', label:r=>r.reference, can:finance },
  notification:{ t:'notifications', label:()=> 'notification', can:(u,r)=>r.user_id===u.id },
  leave:{ t:'leaves', label:r=>'leave '+r.from_date, can:u=>u.role==='admin' },
  task: { t: 'tasks', label: r => `task "${r.title}"`, can: sameDept, deps:[['assignment_resources','task_id']] },
  goal: { t: 'goals', label: r => `goal "${r.title}"`, can: sameDept, deps: [['assignment_resources','goal_id'],['tasks', 'goal_id', 'unlink'],['recurring','goal_id']] },
  recurring: { t: 'recurring', label: r => `repeating task "${r.title}"`, can: sameDept },
  notice: { t: 'notices', label: () => 'notice', can: (u,r) => u.role === 'admin'||u.id===r.created_by },
  shift: { t: 'shifts', label: r => `shift "${r.name}"`, can: u => u.role === 'admin', deps: [['users', 'shift_id', 'unlink']] },
  adjustment: { t: 'adjustments', label: r => `${r.kind} of ${r.amount}`, can: u => u.role === 'admin' },
  department: { t: 'departments', label: r => `department "${r.name}"`, can: u => u.role === 'admin',
    block: (q, r) => q(`SELECT 1 AS x FROM users WHERE dept_id=? UNION SELECT 1 FROM plans WHERE dept_id=? OR details->>'departments' IS NOT NULL AND (details->'departments') @> jsonb_build_array(?::int)`, r.id,r.id,r.id).then(x => x.length > 0 && 'This department still has people or plans.'),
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
  if(kind==='leave' && r.status==='approved'){
    const rows=await q('DELETE FROM attendance WHERE user_id=? AND date BETWEEN ? AND ? AND leave=? AND check_in IS NULL RETURNING *',r.user_id,r.from_date,r.to_date,r.type);
    snap.push(['attendance',rows]);
  }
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
const plannerDefaults:Record<string,string>={report_due:'17:30',focus_minutes:'25',priority_limit:'3',remote_gps:'1',remote_selfie:'1'};
const SETTING_KEYS = [...Object.keys(plannerDefaults),'strict_checkin', ...TIME_KEYS, 'office_lat', 'office_lng', ...NUM_KEYS];

async function taskParent(q:Query,u:SessionUser,b:Body){
  need(+b.goal_id>0,'Choose a goal for this task');
  const [goal]=await q('SELECT * FROM goals WHERE id=? FOR SHARE',+b.goal_id);
  need(goal?.project_id,'Choose a goal under an active project');
  allow(sameDept(u,goal));
  const projectId=goal.project_id;
  need(!b.project_id||+b.project_id===projectId,'Choose a goal in this project');
  const [plan]=await q("SELECT * FROM plans WHERE kind='project' AND id=? AND NOT finished FOR SHARE",projectId);
  need(plan,'Choose an active project');
  allow(sameDept(u,plan)||(u.role==='manager'&&plan.details.departments?.includes(u.dept_id)));
  return {goal,projectId};
}
function assignmentNotes(b:Body) {
  const notes=String(b.instructions??'').trim();
  need(notes.length<=3000,'Keep instructions within 3,000 characters');
  return notes;
}
async function recipients(q:Query,u:SessionUser,b:Body,required=false) {
  const input=b.members ?? (b.assignee_id?[b.assignee_id]:[]);
  need(Array.isArray(input) && input.every(Number.isSafeInteger),'Select employees');
  const ids=[...new Set<number>(input)];
  need(!required || ids.length,'Select at least one person');
  const people=await q<{id:number;dept_id:number}>("SELECT id,dept_id FROM users WHERE id=ANY(?::int[]) AND role!='admin'",ids);
  allow(people.length===ids.length && people.every(p=>sameDept(u,p)));
  return people;
}
const alertMember=(q:Query,id:number,text:string)=>q('INSERT INTO notifications(user_id,text) VALUES(?,?)',id,text);
type ResourceInput={name:string;url:string|null;mime:string|null;payload:string|null;size:number;key:string};
function validateResources(b:Body):ResourceInput[]{
  const items=b.resources??[];
  need(Array.isArray(items)&&items.length<=8,'Add up to eight resources at a time');
  let total=0;
  return items.map((item:Body)=>{
    need(item&&typeof item==='object','Invalid attachment');
    const key=crypto.randomUUID();
    const name=String(item.name||'').trim();
    need(name.length<=150&&!/[\x00-\x1f\x7f\\/]/.test(name),'Use a shorter file name without slashes');
    if(item.url){
      need(typeof item.url==='string'&&item.url.length<=2048&&URL.canParse(item.url),'Enter a valid link');
      const url=new URL(item.url);
      need(['https:','http:'].includes(url.protocol)&&!url.username&&!url.password,'Use an HTTP or HTTPS link without credentials');
      return {key,name:name||url.hostname,url:url.href,mime:null,payload:null,size:0};
    }
    const payload=item.payload;
    need(typeof payload==='string'&&payload.length>0&&/^[a-zA-Z0-9+/]+={0,2}$/.test(payload),'Invalid file');
    const bytes=Buffer.from(payload,'base64');
    total+=bytes.length;
    need(total<=3000000&&bytes.toString('base64')===payload,'Files must total 3 MB or less');
    const ext=name.split('.').pop()?.toLowerCase();
    const sig=bytes.subarray(0,12).toString('hex');
    let mime='application/octet-stream';
    if((ext==='jpg'||ext==='jpeg')&&sig.startsWith('ffd8ff'))mime='image/jpeg';
    else if(ext==='png'&&sig.startsWith('89504e470d0a1a0a'))mime='image/png';
    else if(ext==='webp'&&sig.startsWith('52494646')&&sig.slice(16)==='57454250')mime='image/webp';
    else if(ext==='pdf'&&sig.startsWith('255044462d'))mime='application/pdf';
    else if(['docx','xlsx','pptx'].includes(ext||'')&&sig.startsWith('504b0304'))mime='application/zip';
    else need((ext==='txt'||ext==='csv')&&!bytes.includes(0),'Unsupported file type or incorrect extension');
    return {key,name,url:null,mime,payload,size:bytes.length};
  });
}
async function attach(q:Query,kind:'task'|'goal',id:number,items:ResourceInput[],output=false,contributor:number|null=null){
  for(const r of items)await q('INSERT INTO assignment_resources(task_id,goal_id,group_key,name,url,mime,payload,size,output,contributor) VALUES(?,?,?,?,?,?,?,?,?,?)',
    kind==='task'?id:null,kind==='goal'?id:null,r.key,r.name,r.url,r.mime,r.payload,r.size,output,contributor);
}
async function resourcesFor<T extends {id:number}>(rows:T[],kind:'task'|'goal',u:SessionUser){
  const target=kind==='task'?'tasks':'goals';
  const member=kind==='task'?'a.assignee_id=?':'?=ANY(a.members)';
  const files=await all<{id:number;parent:number}>(`SELECT r.id,r.name,r.url,r.mime,r.size,r.output,(SELECT name FROM users WHERE id=r.contributor) AS author,a.id AS parent
    FROM assignment_resources r JOIN ${target} a ON a.id=r.${kind}_id
    WHERE a.id=ANY(?::int[]) AND (? OR a.created_by=? OR ${member}) ORDER BY r.id`,rows.map(r=>r.id),u.role==='admin',u.id,u.id);
  return rows.map(row=>({...row,canShare:kind==='goal'?(row as Body).members.includes(u.id):(row as Body).assignee_id===u.id,resources:files.filter(file=>file.parent===row.id)}));
}
async function proposalParent(q:Query,goal:boolean,parent:number,author:number){
  const [record]=await q(`SELECT p.id AS project_id,p.dept_id AS project_dept,a.dept_id AS author_dept,g.end_date
    FROM users a JOIN plans p ON p.kind='project' AND NOT p.finished
    LEFT JOIN goals g ON g.project_id=p.id AND g.id=?
    WHERE a.id=? AND a.role='worker' AND ${goal?
      "(p.id=? AND (a.dept_id=p.dept_id OR a.id=ANY(p.members) OR (p.details->'departments') @> jsonb_build_array(a.dept_id)))":
      "(g.id=? AND (a.dept_id=g.dept_id OR a.id=ANY(g.members) OR (p.details->'departments') @> jsonb_build_array(a.dept_id)))"}
    FOR SHARE OF p,a`,parent,author,parent);
  need(record,'Select an accessible, active project or goal');
  return record;
}
const dummyHash=hash(crypto.randomBytes(32).toString('hex'));
const routes: Record<string, Handler> = {
  'POST /api/login': async (req, res, u, b) => {
    const login=String(b.username||'').trim();
    need(typeof b.password==='string'&&typeof b.username==='string','Enter your ID and password.');
    const row=await one('SELECT * FROM users WHERE username=? OR d2h_id=?',login,login);
    // Bound storage for unknown IDs and share the counter across account aliases.
    const bucket=row?'account:'+row.id:'unknown:'+digest(login.toLowerCase()).slice(0,3);
    await checkLimit(bucket);
    const valid=verify(String(b.password||''),row?.pass??dummyHash);
    if(!valid||!row)throw new HttpError(401,'Incorrect employee ID or password.');
    const raw=crypto.randomBytes(32).toString('hex');
    await tx(async q=>{
      const [current]=await q('SELECT pass FROM users WHERE id=? FOR SHARE',row.id);
      allow(current?.pass===row.pass);
      await q('DELETE FROM sign_in_limits WHERE bucket=? OR expires<=?',bucket,Date.now());
      await q('DELETE FROM sessions WHERE exp<? OR token=?',Date.now(),getSid(req)??'');
      await q('INSERT INTO sessions(token,user_id,exp,seen) VALUES(?,?,?,?)','v2:'+digest(raw),row.id,Date.now()+43200000,Date.now());
    });
    res.cookie=cookieFor(req,raw);
    return { ok: true };
  },
  'POST /api/logout': async (req, res, u) => {
    await run('DELETE FROM sessions WHERE token=?', getSid(req));
    res.cookie=cookieFor(req,'');
    return { ok: true };
  },
  'POST /api/sessions/revoke':async(req,res,u)=>{
    await run('DELETE FROM sessions WHERE user_id=? AND token<>?',u.id,getSid(req));
    return {ok:true};
  },
  'GET /api/me': async (req, res, u): Promise<Me> => ({ ...u, finance:finance(u),marketing:marketing(u),technology:/^(tech|technology|engineering|it)$/i.test(u.department?.trim()||""),config: { ...(await myWindows(u)), reportDue:await setting('report_due')||plannerDefaults.report_due,focusMinutes:Number(await setting('focus_minutes')||plannerDefaults.focus_minutes),priorityLimit:Number(await setting('priority_limit')||plannerDefaults.priority_limit),locationRequired:await locationRequired(u),strict:await selfieRequired(u),gps:!u.remote&&!!(await setting('office_lat'))&&!!(await setting('office_lng')) } }),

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
    const pos = await attendancePosition(u,b);
    if (!u.remote && pos.lat!==null) await officeCheck(pos);
    if (await selfieRequired(u)) need(selfie, 'Take a selfie first.');
    await run(upsertAtt, u.id, d, hm(now), selfie);
    await run('UPDATE attendance SET in_lat=?, in_lng=?, in_acc=? WHERE user_id=? AND date=?', pos.lat, pos.lng, pos.acc, u.id, d);
    return { ok: true };
  },
  'POST /api/checkout': async (req, res, u, b) => {
    allow(u.role !== 'admin');
    const pos = await attendancePosition(u,b);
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
    need(x, 'Employee not found');
    allow(x.id !== u.id && (finance(u) || (u.role === 'manager' && u.dept_id === x.dept_id)));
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
    const recs = Object.fromEntries<AttendanceRow | undefined>((await all<AttendanceRow>('SELECT user_id,date,check_in,check_out,leave,manual,early_reason,early_status,in_lat,in_lng,in_acc,out_lat,out_lng,out_acc,(selfie IS NOT NULL) AS has_selfie FROM attendance WHERE date IN(?,?)', today, addDays(today, -1))).map(r => [r.user_id + r.date, r]));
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
    const recs = Object.fromEntries<AttendanceRow | undefined>((await all<AttendanceRow>('SELECT user_id,date,check_in,check_out,leave,manual,early_status,in_lat,in_lng,in_acc,out_lat,out_lng,out_acc,(selfie IS NOT NULL) AS has_selfie FROM attendance WHERE user_id=? AND date LIKE ?', uid, month + '-%')).map(r => [r.date, r]));
    const out: DayRow[] = [], last = new Date(+month.slice(0, 4), +month.slice(5), 0).getDate();
    for (let i = 1; i <= last; i++) {
      const date = `${month}-${pad(i)}`;
      if (date > today || (date < target.created && !recs[date])) continue;
      const r = recs[date];
      out.push({ date, ...(await locs(r)), check_in: r?.check_in || null, check_out: r?.check_out || null, selfie: !!r?.has_selfie, status: isOff(date) ? 'holiday' : dayStatus(r, date, now, rule), no_checkout: !!r?.check_in && !r.check_out && date < today });
    }
    return out.reverse();
  },
  'GET /api/register': async (req,res,u,b,q) => {
    const month=q.get('month')||'';
    need(/^\d{4}-(0[1-9]|1[012])$/.test(month),'Choose a month');
    const now=new Date(), rules=await loadRules(), staff=await scopeUsers(u);
    const records=await all<AttendanceRow & {user_id:number;date:string}>('SELECT user_id,date,check_in,check_out,manual,leave,early_status FROM attendance WHERE user_id=ANY(?::int[]) AND date LIKE ?',staff.map(x=>x.id),month+'-%');
    const byKey=new Map(records.map(r=>[r.user_id+'-'+r.date,r]));
    const days:string[]=[];
    for(let d=month+'-01';d.startsWith(month)&&d<=ymd(now);d=addDays(d,1)) days.push(d);
    return {days,rows:staff.map(x=>({id:x.id,name:x.name,days:days.map(date=>{
      const r=byKey.get(x.id+'-'+date);
      const status=isOff(date)?'holiday':!r&&date<x.created?'unknown':dayStatus(r,date,now,rules(x));
      return {status,saved:!!r,leave:r?.leave,manual:r?.manual,in:r?.check_in,out:r?.check_out};
    })}))};
  },
  'POST /api/register': async(req,res,u,b)=>{
    allow(u.role==='admin');
    const now=new Date();
    need(DATE.test(b.date)&&ymd(new Date(b.date+'T12:00:00'))===b.date&&b.date<=ymd(now)&&!isOff(b.date),'Choose a working day up to today');
    need(await one("SELECT id FROM users WHERE id=? AND role!='admin'",+b.user_id),'Select an employee');
    if(b.status==='clear'){
      need(await one('DELETE FROM attendance WHERE user_id=? AND date=? AND leave IS NULL RETURNING date',+b.user_id,b.date),'Cannot clear leave or missing attendance');
    }else{
      need(['present','half','absent'].includes(b.status),'Choose attendance');
      need(await one('INSERT INTO attendance(user_id,date,manual) VALUES(?,?,?) ON CONFLICT(user_id,date) DO UPDATE SET manual=EXCLUDED.manual WHERE attendance.leave IS NULL RETURNING date',+b.user_id,b.date,b.status),'Approved leave cannot be overwritten');
    }
    return {ok:true};
  },
  // Admin corrects a day (forgot to check in/out, wrong time). Empty times = no check-in that day.
  'POST /api/attendance/edit': async (req, res, u, b) => {
    allow(u.role === 'admin');
    need(await one("SELECT 1 AS x FROM users WHERE id=? AND role!='admin'", +b.user_id), 'Select an employee');
    need(!await one('SELECT 1 FROM attendance WHERE user_id=? AND date=? AND leave IS NOT NULL',+b.user_id,b.date),'Remove approved leave before changing attendance');
    need(DATE.test(b.date || '') && b.date <= ymd(new Date()), 'Select today or an earlier date');
    const T = /^\d\d:\d\d$/;
    need(!b.check_in || T.test(b.check_in), 'check-in must look like 09:30');
    need(!b.check_out || T.test(b.check_out), 'check-out must look like 18:00');
    need(!b.check_out || b.check_in, 'check-out needs a check-in');
    await run('INSERT INTO attendance(user_id,date,check_in,check_out) VALUES(?,?,?,?) ON CONFLICT(user_id,date) DO UPDATE SET check_in=EXCLUDED.check_in, check_out=EXCLUDED.check_out, manual=NULL WHERE attendance.leave IS NULL', +b.user_id, b.date, b.check_in || null, b.check_out || null);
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
    users: u.role === 'worker' ? [] : (await all<UserInfo>('SELECT id,name,coalesce(d2h_id,username) AS username,role,dept_id,hr,remote,salary,shift_id,phone FROM users ORDER BY name'))
      .filter(x => u.role === 'admin' || (u.hr && x.role!=='admin') || x.dept_id === u.dept_id).map(x => u.role === 'admin' ? x : { ...x, salary: undefined }),
  }),
  'POST /api/departments': async (req, res, u, b) => {
    allow(u.role === 'admin');
    need(String(b.name || '').trim(), 'name required');
    try { await run('INSERT INTO departments(name) VALUES(?)', b.name.trim()); } catch { throw new HttpError(400, 'department exists'); }
    return { ok: true };
  },
  'POST /api/users': async (req, res, u, b) => {
    allow(u.role === 'admin' || (u.hr && b.role === 'worker' && !+b.salary));
    b.username=String(b.username||'').trim();
    if (!b.username && (b.role==='worker'||b.role==='manager')){
      const prefix=b.role==='worker'?'D2H-':b.hr===true?'D2H-HR-':'D2H-MGR-';
      b.username=prefix+crypto.randomBytes(4).toString('hex').toUpperCase();
    }
    need(!/^EMP-/i.test(b.username),'Use D2H- instead of EMP- or leave the ID blank to generate one.');
    need(!await one('SELECT id FROM users WHERE lower(d2h_id)=lower(?) OR lower(username)=lower(?)',b.username,b.username),'This employee ID is already in use.');
    need(String(b.name || '').trim() && /^[\w.-]{3,30}$/.test(b.username || ''), 'Enter a name and an employee ID of 3 to 30 characters.');
    newPassword(b.password);
    need(['admin', 'manager', 'worker'].includes(b.role), 'bad role');
    const salary = +b.salary || 0;
    need(salary >= 0, 'bad salary');
    if (b.role !== 'admin') need(await one('SELECT 1 AS x FROM departments WHERE id=?', +b.dept_id), 'Select a department');
    try {
      await run('INSERT INTO users(name,username,pass,role,dept_id,salary,phone,shift_id,created,hr,remote) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
        b.name.trim(), b.username, hash(b.password), b.role, b.role === 'admin' ? null : +b.dept_id, salary, String(b.phone || '').replace(/[^\d]/g, '') || null, +b.shift_id || null, ymd(new Date()), b.role === 'manager' && b.hr === true, b.role === 'worker' && b.remote === true);
    } catch { throw new HttpError(400, 'This employee ID is already in use.'); }
    return { ok: true, username: b.username };
  },
  'POST /api/users/mode': async (req,res,u,b) => {
    const target = await one("SELECT dept_id,role FROM users WHERE id=?", +b.id);
    allow(target && (u.role === 'admin' || (u.hr && target.role==='worker')));
    if (target.role === 'manager') {
      allow(u.role === 'admin');
      need(typeof b.hr==='boolean','Choose HR access');
      await tx(async q=>{
        const changed=await q('UPDATE users SET hr=? WHERE id=? AND hr<>? RETURNING id',b.hr,+b.id,b.hr);
        if(changed.length)await q('DELETE FROM sessions WHERE user_id=?',+b.id);
      });
    } else {
      allow(target.role === 'worker');
      await run('UPDATE users SET remote=? WHERE id=?', b.remote === true, +b.id);
    }
    return { ok:true };
  },
  'POST /api/users/update': async (req, res, u, b) => {
    allow(u.role === 'admin');
    const x = await one('SELECT * FROM users WHERE id=?', +b.id);
    need(x, 'Employee not found');
    if(b.password!==undefined){allow(x.id!==u.id);newPassword(b.password)}
    if (b.salary !== undefined) { need(+b.salary >= 0, 'bad salary'); await run('UPDATE users SET salary=? WHERE id=?', +b.salary, x.id); }
    if (b.shift_id !== undefined) await run('UPDATE users SET shift_id=? WHERE id=?', +b.shift_id || null, x.id);
    if (b.created !== undefined) { need(DATE.test(b.created) && b.created <= ymd(new Date()), 'joining date must be a date up to today'); await run('UPDATE users SET created=? WHERE id=?', b.created, x.id); }
    if (b.password !== undefined) {
      await tx(async q=>{
        await q('UPDATE users SET pass=? WHERE id=?',hash(b.password),x.id);
        await q('DELETE FROM sessions WHERE user_id=?',x.id);
        await q('DELETE FROM sign_in_limits WHERE bucket=?','account:'+x.id);
      });
    }
    if (b.phone !== undefined) await run('UPDATE users SET phone=? WHERE id=?', String(b.phone).replace(/[^\d]/g, '') || null, x.id);
    return { ok: true };
  },
  // Change your own password; every other device is signed out.
  'POST /api/password': async (req, res, u, b) => {
    const x = (await one<{ pass: string }>('SELECT pass FROM users WHERE id=?', u.id))!;
    newPassword(b.password);
    const bucket='change:'+u.id;
    await checkLimit(bucket);
    need(verify(String(b.old||''),x.pass),'Current password is wrong.');
    need(b.password!==b.old,'Choose a different password.');
    await tx(async q=>{
      need((await q('UPDATE users SET pass=? WHERE id=? AND pass=? RETURNING id',hash(b.password),u.id,x.pass)).length,'Sign in again.');
      await q('DELETE FROM sessions WHERE user_id=? AND token<>?',u.id,getSid(req));
      await q('DELETE FROM sign_in_limits WHERE bucket=? OR bucket=?',bucket,'account:'+u.id);
    });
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
    for (const t of ['departments', 'shifts', 'goals', 'recurring', 'leaves', 'adjustments', 'notices', 'plans', 'ledger','workspace']) data[t] = await all(`SELECT * FROM ${t} ORDER BY id`);
    data.users = await all('SELECT id,name,coalesce(d2h_id,username) AS username,role,dept_id,hr,remote,salary,shift_id,phone,created FROM users ORDER BY id');
    data.attendance = await all('SELECT user_id,date,check_in,check_out,leave,manual,early_reason,early_status,in_lat,in_lng,in_acc,out_lat,out_lng,out_acc FROM attendance ORDER BY date,user_id');
    data.tasks = await all('SELECT id,batch,dept_id,goal_id,project_id,business_id,vertical_id,title,assignee_id,priority,due,status,note,instructions,updated FROM tasks ORDER BY id');
    data.settings = await all("SELECT key,value FROM settings WHERE key!='office_secret'");
    return { __file: `ems-backup-${ymd(new Date())}.json`, type: 'application/json', body: JSON.stringify(data, null, 1) } satisfies FileOut;
  },
  'GET /api/settings': async (req, res, u) => {
    allow(u.role === 'admin');
    const out: Record<string, string> = {};
    for (const k of SETTING_KEYS) out[k] = await setting(k)??plannerDefaults[k];
    return out;
  },
  'POST /api/settings': async (req, res, u, b) => {
    allow(u.role === 'admin');
    for (const k of NUM_KEYS) if (b[k] !== undefined) need(+b[k] >= 0 && +b[k] < 1e6, `bad ${k}`);
    for (const k of [...TIME_KEYS,'report_due']) if (b[k] !== undefined) need(/^([01]\d|2[0-3]):[0-5]\d$/.test(b[k]), 'Use a valid time');
    for(const key of ['priority_limit','focus_minutes'])if(b[key]!==undefined)need(Number.isInteger(+b[key])&&+b[key]>=1&&+b[key]<=1440,'Enter a whole number from 1 to 1440');
    for(const key of ['remote_gps','remote_selfie'])if(b[key]!==undefined)need(typeof b[key]==='boolean','Choose an attendance rule');
    for (const k of SETTING_KEYS) {
      if (b[k] === undefined) continue;
      const v = ['strict_checkin','remote_selfie','remote_gps'].includes(k) ? (b[k] ? '1' : '0') : NUM_KEYS.includes(k) ? String(+b[k]) : String(b[k]).trim();
      await run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', k, v);
    }
    clearSettingsCache();
    return { ok: true };
  },
  'POST /api/selfie/remove': async (req,res,u,b) => {
    allow(finance(u));
    const uid=Number(b.user_id);
    need(Number.isSafeInteger(uid) && DATE.test(b.date),'Select an employee and date.');
    allow(await canSee(u,uid));
    const removed=await one('UPDATE attendance SET selfie=NULL WHERE user_id=? AND date=? AND selfie IS NOT NULL RETURNING date',uid,b.date);
    need(removed,'There is no saved selfie for this date.');
    return {ok:true};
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
    const rows: Omit<LeaveRequest, 'used'>[] = finance(u) ? await all(base + ' ORDER BY l.id DESC')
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
    allow(l.user_id !== u.id && (finance(u) || (u.role === 'manager' && u.dept_id === l.dept_id)));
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
    need(await one("SELECT 1 AS x FROM users WHERE id=? AND role!='admin'", +b.user_id), 'Select an employee');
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
    const x = await one<Staff & {hr:boolean}>("SELECT id,name,role,hr,dept_id,salary,created,shift_id FROM users WHERE id=? AND role!='admin'", uid);
    need(x, 'Employee not found');
    const now = new Date(), first = month + '-01', last = ymd(new Date(+month.slice(0, 4), +month.slice(5), 0));
    const s = await summarize(x, first, last < ymd(now) ? last : ymd(now), now, (await loadRules())(x));
    const monthWork = workDays(first, last);
    const base = Math.round(x.salary / monthWork * s.payable), ot = await otPay(x.salary, monthWork, s.ot_hours), gross = base + ot;
    const pct = async (k: string) => Math.round(base * +(await setting(k)) / 100);
    const pf = await pct('pf_pct'), esi = await pct('esi_pct'), tds = await pct('tds_pct'), pt = base > 0 ? +(await setting('prof_tax')) : 0;
    const adj = await all<Payslip['adj'][number]>('SELECT id,kind,amount,note FROM adjustments WHERE user_id=? AND month=? ORDER BY id', x.id, month);
    const adjTotal = adj.reduce((a, r) => a + r.amount, 0);
    const dept = (await one('SELECT name FROM departments WHERE id=?', x.dept_id))?.name;
    return { month, name: x.name, role: x.role, hr: x.hr, dept, salary: x.salary, monthWork, ...s, base, ot_pay: ot, gross, pf, esi, tds, pt, adj, net: gross - pf - esi - tds - pt - adjTotal, partial: last > ymd(now) };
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
  'GET /api/workspace': (req,res,u) => {
    const sql='SELECT w.*,a.name AS author FROM workspace w LEFT JOIN users a ON a.id=w.owner';
    return u.role==='admin'?all(sql+" WHERE w.kind NOT IN ('Note','Priority','Personal task','Idea','Decision','Schedule','Review','Focus') OR w.owner=? ORDER BY w.day,w.id",u.id)
      :all(sql+" WHERE w.kind='Daily report' AND w.owner=? ORDER BY w.day,w.id",u.id);
  },
  'POST /api/workspace': async(req,res,u,b)=>{
    const {id,kind,day}=b;
    const report=kind==='Daily report';
    allow(u.role==='admin'||report);
    need(['Daily report','Note','Priority','Personal task','Idea','Decision','Schedule','Review','Focus','Meeting','Approval','Procedure','Business','Vertical','Team profile','Objective','Forecast','Actual','Event'].includes(kind),'Invalid entry');
    need(DATE.test(day)&&ymd(new Date(day+'T12:00:00'))===day,'Choose a valid date');
    const title=String(b.title||'').trim();
    need(title&&title.length<=240,'Enter a title of up to 240 characters');
    const fields=report?{achieved:b.fields?.achieved||'',challenges:b.fields?.challenges||'',tomorrow:b.fields?.tomorrow||''}:b.fields;
    need(fields&&typeof fields==='object'&&!Array.isArray(fields)&&Object.values(fields).every(v=>typeof v==='string'&&v.length<=12000),'Check entry fields');
    const owner=report&&u.role==='admin'?Number(b.owner):u.id;
    if(report)need(await one("SELECT id FROM users WHERE id=? AND role!='admin'",owner),'Select an employee');
    if(kind==='Schedule'||kind==='Meeting')need(fields.start&&fields.end>fields.start,'End time must follow start time');
    if(kind==='Vertical'||kind==='Team profile')need(fields.business,'Choose a business');
    if(kind==='Team profile'){
      need(fields.job?.trim(),'Enter a job title');
      if(fields.link)need(await one('SELECT id FROM users WHERE id=?',+fields.link),'Select a valid login');
    }
    if(['Business','Vertical'].includes(kind)){
      need(!await one("SELECT id FROM workspace WHERE id<>? AND kind=? AND lower(trim(title))=lower(?) AND coalesce(fields->>'business','')=?",+id||0,kind,title,fields.business||''),'This name already exists. Edit the existing entry instead.');
    }
    if(!report&&fields.business)need(await one("SELECT id FROM workspace WHERE kind='Business' AND id=?",+fields.business),'Business not found');
    if(!report&&fields.vertical)need(await one("SELECT id FROM workspace WHERE kind='Vertical' AND id=? AND fields->>'business'=?",+fields.vertical,fields.business),'Choose a matching vertical');
    if(kind==='Forecast'||kind==='Actual'){
      for(const key of ['sales','cost','expenses','cash','receivable','payable','threshold'])need(Number.isFinite(+fields[key])&&+fields[key]>=0,'Enter non-negative financial values');
    }
    if(kind==='Priority'){
      const n=await one("SELECT count(*)::int AS count FROM workspace WHERE owner=? AND kind='Priority' AND day=? AND id<>?",owner,day,+id||0);
      const limit=Number(await setting('priority_limit')||plannerDefaults.priority_limit);
      need(n.count<limit,'Daily priority limit reached ('+limit+')');
    }
    const status=String(b.status||'Active').slice(0,40);
    try{
      if(id){
        const old=await one('SELECT kind,owner,fields FROM workspace WHERE id=?',+id);
        if(old?.kind==='Vertical'&&old.fields.business!==fields.business){
          need(!await one("SELECT id FROM workspace WHERE fields->>'vertical'=? UNION ALL SELECT id FROM plans WHERE details->>'vertical'=? UNION ALL SELECT id FROM tasks WHERE vertical_id=? LIMIT 1",String(id),String(id),+id),'Move linked work before changing the company.');
        }
        allow(old && old.kind===kind && (old.owner===u.id||u.role==='admin'));
        if(['Note','Priority','Personal task','Idea','Decision','Schedule','Review','Focus'].includes(kind))allow(old.owner===u.id);
        await run('UPDATE workspace SET title=?,day=?,status=?,fields=?::jsonb WHERE id=?',title,day,status,JSON.stringify(fields),+id);
      }else{
        await run('INSERT INTO workspace(owner,kind,day,title,status,fields) VALUES(?,?,?,?,?,?::jsonb)',owner,kind,day,title,status,JSON.stringify(fields));
        if(report&&u.role!=='admin')await run("INSERT INTO notifications(user_id,text) SELECT id,? FROM users WHERE role='admin'",u.name+' submitted a daily report for '+day);
      }
    }catch(e){
      if((e as {code?:string}).code==='23505')need(false,'An entry already exists for this period. Edit it instead.');
      throw e;
    }
    return {ok:true};
  },
  'POST /api/workspace/remove':async(req,res,u,b)=>{
    allow(u.role==='admin');
    const record=await one('SELECT kind,owner FROM workspace WHERE id=?',+b.id);
    need(record,'Entry no longer exists');
    if(['Note','Priority','Personal task','Idea','Decision','Schedule','Review','Focus'].includes(record.kind))allow(record.owner===u.id);
    if(record.kind==='Team profile')need(!await one("SELECT id FROM plans WHERE details->>'owner'=?", 'profile-'+b.id),'Change the project owner first');
    if(['Business','Vertical'].includes(record.kind)){
      need(!await one('SELECT id FROM tasks WHERE business_id=? OR vertical_id=?',+b.id,+b.id),'Linked tasks exist. Reassign them first.');
      const key=record.kind.toLowerCase();
      need(!await one("SELECT id FROM workspace WHERE fields->>?::text=? UNION ALL SELECT id FROM plans WHERE details->>?::text=? LIMIT 1",key,String(b.id),key,String(b.id)),'Reassign linked records before deleting this entry.');
    }
    await run('DELETE FROM workspace WHERE id=?',+b.id);
    return {ok:true};
  },
  'POST /api/roadmap': async(req,res,u,b)=>{
    allow(u.role==='admin');
    const {details,due}=b;
    need(String(b.title||'').trim()&&(due===''||DATE.test(due))&&details&&(!details.start||!due||details.start<=due),'Enter a title and valid project dates');
    const selected=b.departments??[+b.dept_id];
    need(Array.isArray(selected)&&selected.length&&selected.every(Number.isSafeInteger),'Select at least one department');
    const departments=[...new Set<number>(selected)];
    const instructions=assignmentNotes(b);
    delete details.progress;
    details.departments=departments;
    details.instructions=instructions;
    if(String(details.owner).startsWith('profile-'))need(await one("SELECT id FROM workspace WHERE kind='Team profile' AND id=?",+details.owner.slice(8)),'Select a valid profile');
    if(details.business)need(await one("SELECT id FROM workspace WHERE kind='Business' AND id=?",+details.business),'Choose a business');
    if(details.vertical)need(await one("SELECT id FROM workspace WHERE kind='Vertical' AND id=? AND fields->>'business'=?",+details.vertical,String(details.business)),'Choose a matching vertical');
    await tx(async q=>{
      const people=await recipients(q,u,b);
      const members=people.map(p=>p.id);
      const valid=await q('SELECT id FROM departments WHERE id=ANY(?::int[]) FOR SHARE',departments);
      need(valid.length===departments.length,'Select valid departments');
      need(!instructions||members.length,'Select an employee or a linked owner to receive the note');
      let changed=false;
      let primary=departments[0];
      let previous:number[]=[];
      if(b.id){
        const [old]=await q("SELECT * FROM plans WHERE id=? AND kind='project' FOR UPDATE",+b.id);
        need(old,'Project not found');
        if(departments.includes(old.dept_id))primary=old.dept_id;
        need(!(await q('SELECT id FROM goals WHERE project_id=? AND NOT (dept_id=ANY(?::int[]))',old.id,departments)).length,'Keep departments that have linked goals');
        changed=old.details.instructions!==instructions;
        previous=old.members;
        await q('UPDATE plans SET title=?,due=?,finished=?,members=?,details=?::jsonb,dept_id=? WHERE id=?',b.title.trim(),due,details.status==='Completed',members,JSON.stringify(details),primary,old.id);
      }else await q("INSERT INTO plans(title,due,finished,members,details,dept_id,kind,channel) VALUES(?,?,?,?,?::jsonb,?,'project','')",b.title.trim(),due,details.status==='Completed',members,JSON.stringify(details),primary);
      for(const id of members){
        const added=!previous.includes(id);
        if(added||(changed&&instructions))await alertMember(q,id,(added?'New project from ':'Project note from ')+u.name+' · '+b.title+(instructions?' — '+instructions:''));
      }
    });
    return {ok:true};
  },
  'GET /api/plans': (req,res,u) => {
    const base=`SELECT coalesce(p.details->'departments',jsonb_build_array(p.dept_id)) AS departments,
      CASE WHEN ? OR ?=ANY(p.members) THEN p.details->>'instructions' END AS instructions,
      (SELECT count(*)::int FROM tasks t WHERE t.project_id=p.id) AS task_total,
      (SELECT count(*)::int FROM tasks t WHERE t.project_id=p.id AND t.status='done') AS task_done,
      p.id,p.dept_id,p.kind,p.title,p.due,p.channel,p.finished,p.members,(SELECT title FROM workspace WHERE id::text=p.details->>\'business\') AS company,(SELECT title FROM workspace WHERE id::text=p.details->>\'vertical\') AS area,p.details->>\'status\' AS stage,`+(u.role==='admin'?'p.details,':'')+'ARRAY(SELECT name FROM users WHERE id=ANY(p.members) ORDER BY name) names FROM plans p';
    if(u.role==='admin') return all(base+' ORDER BY due,id',true,u.id);
    return all(base+" WHERE (kind='project' AND (dept_id=? OR (p.details->'departments') @> jsonb_build_array(?::int) OR ?=ANY(members))) OR (kind='post' AND ? AND dept_id=?) ORDER BY due,id",false,u.id,u.dept_id,u.dept_id,u.id,marketing(u),u.dept_id);
  },
  'POST /api/plans': async (req,res,u,b) => {
    const post=b.kind==='post';
    allow(post ? marketing(u) : u.role!=='worker');
    const dept = u.role === 'admin' ? +b.dept_id : u.dept_id;
    const department=await one('SELECT name FROM departments WHERE id=?',dept);
    need(department,'Choose a department');
    if(post) need(department.name.trim().toLowerCase()==='marketing','Choose the Marketing department');
    need(['project','post'].includes(b.kind) && String(b.title || '').trim(), 'Enter a title');
    need(DATE.test(b.due), 'Choose a date');
    await tx(async q=>{
      const people=u.role==='worker'?[{id:u.id,dept_id:u.dept_id}]:await recipients(q,u,b);
      if(post) allow(people.every(p=>p.dept_id===dept));
      await q('INSERT INTO plans(dept_id,kind,title,due,channel,members) VALUES(?,?,?,?,?,?)',dept,b.kind,String(b.title).trim(),b.due,String(b.channel||''),people.map(p=>p.id));
      for(const p of people) await alertMember(q,p.id,'New '+b.kind+' from '+u.name+' · '+b.title);
    });
    return {ok:true};
  },
  'POST /api/plans/status': async (req,res,u,b) => {
    const plan = await one('SELECT dept_id,kind FROM plans WHERE id=?', +b.id);
    allow(plan && canManagePlan(u,plan));
    await run('UPDATE plans SET finished=? WHERE id=?', b.finished === true,+b.id);
    return {ok:true};
  },
  'GET /api/ledger': (req,res,u) => {
    allow(finance(u));
    return all('SELECT *,rate::float8 AS rate FROM ledger ORDER BY day DESC,id DESC');
  },
  'POST /api/ledger': async (req,res,u,b) => {
    allow(finance(u));
    const amount = Math.round(Number(b.amount)*100), rate = Number(b.rate);
    need(Number.isInteger(amount) && amount>0 && amount<=2147483647 && Number.isFinite(rate) && Math.abs(rate*100-Math.round(rate*100))<1e-7 && rate>=0 && rate<=100,'Check amount and GST rate');
    need(['Sale','Purchase'].includes(b.direction) && DATE.test(b.day) && String(b.reference || '').trim(),'Enter date, type and invoice reference');
    const entry = await one('INSERT INTO ledger(day,reference,direction,amount,rate,tax,party,interstate) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(reference) DO NOTHING RETURNING id',
      b.day,String(b.reference).trim(),b.direction,amount,rate,Math.round(amount*Math.round(rate*100)/10000),String(b.party||"").trim(),b.interstate===undefined?null:b.interstate===true);
    need(entry,'That reference is already recorded');
    return {ok:true};
  },
  'GET /api/proposals':async(req,res,u)=>{
    return all(`SELECT w.id,w.kind,w.title,w.status,w.instructions,w.start_date,w.due,w.feedback,w.priority,
      a.name AS author,p.title AS project,g.title AS goal,
      (SELECT json_agg(json_build_object('id',n,'name',f->>'name','mime',f->>'mime','url',f->>'url','size',f->'size'))
        FROM jsonb_array_elements(w.files) WITH ORDINALITY AS x(f,n)) AS resources
      FROM work_proposals w JOIN users a ON a.id=w.author
      LEFT JOIN goals g ON w.kind='task' AND g.id=w.parent
      LEFT JOIN plans p ON p.id=CASE WHEN w.kind='goal' THEN w.parent ELSE g.project_id END
      WHERE (w.author=? OR ?) ORDER BY (w.status='pending') DESC,w.id DESC`,u.id,finance(u));
  },
  'POST /api/proposals':async(req,res,u,b)=>{
    allow(u.role==='worker');
    const goal=b.kind==='goal',parent=Number(goal?b.project_id:b.goal_id);
    need((goal||b.kind==='task')&&Number.isSafeInteger(parent)&&parent>0,'Choose a project or goal');
    const title=String(b.title||'').trim(),due=goal?b.end_date:b.due;
    need(title&&title.length<=240,'Enter a title');
    need(!due||DATE.test(due),'Invalid due date');
    if(goal)need(DATE.test(b.start_date||'')&&due&&due>=b.start_date,'Choose valid goal dates');
    await tx(async q=>{
      await proposalParent(q,goal,parent,u.id);
      await q('INSERT INTO work_proposals(author,kind,parent,title,instructions,start_date,due,files) VALUES(?,?,?,?,?,?,?,?::jsonb)',
        u.id,b.kind,parent,title,assignmentNotes(b),goal?b.start_date:null,due||null,JSON.stringify(validateResources(b)));
      await q("INSERT INTO notifications(user_id,text) SELECT id,? FROM users WHERE role='admin' OR (role='manager' AND hr)",u.name+' proposed a '+b.kind+' · '+title);
    });
    return {ok:true};
  },
  'POST /api/proposals/decide':async(req,res,u,b)=>{
    allow(finance(u));
    need(typeof b.approve==='boolean','Choose approve or decline');
    await tx(async q=>{
      const [w]=await q("SELECT * FROM work_proposals WHERE id=? AND status='pending' FOR UPDATE",+b.id);
      need(w,'Proposal already reviewed or unavailable');
      const status=b.approve?'approved':'declined',feedback=String(b.feedback||'').trim().slice(0,500);
      if(b.approve){
        need(PRIORITIES.includes(b.priority),'Choose a priority');
        const goal=w.kind==='goal';
        const parent=await proposalParent(q,goal,w.parent,w.author);
        const [created]=goal?
          await q('INSERT INTO goals(dept_id,title,start_date,end_date,created_by,project_id,members,instructions,priority) VALUES(?,?,?,?,?,?,?,?,?) RETURNING id',
            parent.project_dept,w.title,w.start_date,w.due,u.id,parent.project_id,[w.author],w.instructions,b.priority):
          await q('INSERT INTO tasks(dept_id,goal_id,title,assignee_id,priority,due,created_by,updated,project_id,instructions) VALUES(?,?,?,?,?,?,?,?,?,?) RETURNING id',
            parent.author_dept,w.parent,w.title,w.author,b.priority,w.due||parent.end_date,u.id,ymd(new Date()),parent.project_id,w.instructions);
        await attach(q,w.kind,created.id,w.files);
      }
      await q("UPDATE work_proposals SET status=?,reviewer=?,priority=?,feedback=?,files='[]' WHERE id=?",status,u.id,b.approve?b.priority:null,feedback,w.id);
      await alertMember(q,w.author,u.name+' '+status+' your '+w.kind+' · '+w.title+(feedback?' · '+feedback:''));
    });
    return {ok:true};
  },
  'POST /api/priority':async(req,res,u,b)=>{
    allow(u.role==='admin');
    need(PRIORITIES.includes(b.priority),'Choose a priority');
    need(b.kind==='goal'||b.kind==='task','Invalid item');
    const updated=b.kind==='goal'?await one('UPDATE goals SET priority=? WHERE id=? RETURNING id',b.priority,+b.id):
      await one('UPDATE tasks SET priority=? WHERE id=? OR batch=(SELECT batch FROM tasks WHERE id=?) RETURNING id',b.priority,+b.id,+b.id);
    need(updated,'Assignment not found');
    return {ok:true};
  },
  'GET /api/goals': async (req, res, u): Promise<Goal[]> => {
    const base = `SELECT g.*, (SELECT title FROM plans WHERE id=g.project_id) AS project, ARRAY(SELECT name FROM users WHERE id=ANY(g.members) ORDER BY name) names, d.name AS dept,
      (SELECT COUNT(*)::int FROM tasks WHERE goal_id=g.id) AS total,
      (SELECT COUNT(*)::int FROM tasks WHERE goal_id=g.id AND status='done') AS done,
      (SELECT COUNT(*)::int FROM tasks WHERE goal_id=g.id AND status='submitted') AS submitted,
      (SELECT COUNT(*)::int FROM tasks WHERE goal_id=g.id AND status='not_done') AS not_done
      FROM goals g JOIN departments d ON d.id=g.dept_id`;
    const rows=u.role==='admin'?await all<Goal>(base+' ORDER BY g.end_date'):await all<Goal>(base + " WHERE g.dept_id=? OR ?=ANY(g.members) OR EXISTS(SELECT 1 FROM plans p WHERE p.id=g.project_id AND (p.details->'departments') @> jsonb_build_array(?::int)) ORDER BY g.end_date", u.dept_id,u.id,u.dept_id);
    return resourcesFor(rows,'goal',u);
  },
  'POST /api/goals': async (req, res, u, b) => {
    allow(u.role !== 'worker');
    need(String(b.title || '').trim(), 'title required');
    need(PRIORITIES.includes(b.priority??'important'),'Choose a priority');
    need(+b.project_id>0,'Choose a project for this goal');
    need(DATE.test(b.start_date || '') && DATE.test(b.end_date || ''), 'start and end date required');
    need(b.end_date >= b.start_date, 'end date is before start date');
    await tx(async q=>{
      const [project]=await q("SELECT * FROM plans WHERE id=? AND kind='project' AND NOT finished FOR SHARE",+b.project_id);
      need(project,'Choose an active project');
      allow(sameDept(u,project)||(u.role==='manager'&&project.details.departments?.includes(u.dept_id)));
      const dept=u.role==='admin'?project.dept_id:u.dept_id;
      const people=await recipients(q,u,b);
      const [created]=await q('INSERT INTO goals(dept_id,title,start_date,end_date,created_by,project_id,members,instructions,priority) VALUES(?,?,?,?,?,?,?,?,?) RETURNING id',dept,b.title.trim(),b.start_date,b.end_date,u.id,project.id,people.map(p=>p.id),assignmentNotes(b),b.priority??'important');
      await attach(q,'goal',created.id,validateResources(b));
      for(const p of people) await alertMember(q,p.id,'New goal from '+u.name+' · '+b.title);
    });
    return { ok: true };
  },

  'GET /api/tasks': async (req, res, u): Promise<Task[]> => {
    await runRecurring();
    const scope=u.role==='admin'?'':u.role==='manager'?' WHERE t.dept_id=?':' WHERE t.assignee_id=?';
    const rows=await all<Task>(taskSelect+scope+' ORDER BY '+prioSort+', t.due',...(scope?[u.role==='manager'?u.dept_id:u.id]:[]));
    return resourcesFor(rows,'task',u);
  },
  'POST /api/tasks': async (req, res, u, b) => {
    allow(u.role !== 'worker');
    need(String(b.title || '').trim(), 'title required');
    need(PRIORITIES.includes(b.priority), 'Select a priority');
    need(!b.due || DATE.test(b.due),'Choose a due date');
    await tx(async q=>{
      const people=await recipients(q,u,b,true);
      const {goal,projectId}=await taskParent(q,u,b);
      const instructions=assignmentNotes(b);
      const items=validateResources(b);
      const batch=crypto.randomUUID();
      for(const person of people){
        const [created]=await q('INSERT INTO tasks(dept_id,goal_id,title,assignee_id,priority,due,created_by,updated,batch,project_id,instructions) VALUES(?,?,?,?,?,?,?,?,?,?,?) RETURNING id',
          person.dept_id,goal?.id||null,b.title.trim(),person.id,b.priority,b.due||goal?.end_date||null,u.id,ymd(new Date()),batch,projectId,instructions);
        await attach(q,'task',created.id,items);
        await alertMember(q,person.id,'New task from '+u.name+' · '+b.title.trim());
      }
    });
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
    await tx(async q=>{
    need((await q("UPDATE tasks SET status='submitted', updated=?, proof=COALESCE(?, proof) WHERE id=? AND status IN ('open','not_done') RETURNING id", ymd(new Date()),proof,t.id)).length,'Already submitted');
    await attach(q,'task',t.id,validateResources(b),true,u.id);
    });
    await notifyBosses(t.dept_id, `${u.name} submitted for review: ${t.title}`, u.id,false);
    return { ok: true };
  },
  'POST /api/tasks/review': async (req, res, u, b) => {
    const t = await one<Task>('SELECT * FROM tasks WHERE id=?', +b.id);
    need(t, 'no such task'); allow(sameDept(u, t));
    need(t.status === 'submitted', 'not submitted');
    need(typeof b.done === 'boolean', 'done must be true/false');
    need(await one("UPDATE tasks SET status=?, note=?, updated=? WHERE id=? AND status='submitted' RETURNING id", b.done ? 'done' : 'not_done', String(b.note || '').slice(0, 300), ymd(new Date()), t.id),'Already reviewed');
    await notify(t.assignee_id, `"${t.title}" ${b.done ? "was approved" : "was returned for revision"} by ${u.name}${b.done || !b.note ? '' : ': ' + String(b.note).slice(0, 100)}`);
    return { ok: true };
  },
  'GET /api/attachment':async(req,res,u,b,params)=>{
    const id=Number(params.get('id'));
    need(Number.isSafeInteger(id),'Invalid attachment');
    const proposal=Number(params.get('proposal'));
    const file=proposal?await one(`SELECT f->>'name' AS name,f->>'mime' AS mime,f->>'payload' AS payload
      FROM work_proposals w CROSS JOIN jsonb_array_elements(w.files) WITH ORDINALITY AS x(f,n)
      WHERE w.id=? AND n=? AND (? OR w.author=?) AND f->>'payload' IS NOT NULL`,proposal,id,finance(u),u.id):
      await one(`SELECT r.name,r.mime,r.payload FROM assignment_resources r
      LEFT JOIN goals g ON g.id=r.goal_id LEFT JOIN tasks t ON t.id=r.task_id
      WHERE r.id=? AND r.payload IS NOT NULL AND (? OR t.assignee_id=? OR t.created_by=? OR g.created_by=? OR ?=ANY(g.members))`,
      id,u.role==='admin',u.id,u.id,u.id,u.id);
    allow(file);
    const preview=params.get('preview')==='1'&&file.mime.startsWith('image/');
    return new Response(new Uint8Array(Buffer.from(file.payload,'base64')),{headers:{
      'Content-Type':preview?file.mime:'application/octet-stream',
      'Content-Disposition':(preview?'inline':'attachment')+"; filename*=UTF-8''"+encodeURIComponent(file.name).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16)),
      'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; sandbox"
    }});
  },
  'POST /api/resources':async(req,res,u,b)=>{
    need(['goal','task'].includes(b.kind)&&Number.isSafeInteger(b.id),'Choose a task or goal');
    const items=validateResources(b);
    const goal=b.kind==='goal';
    await tx(async q=>{
      if(u.role!=='admin'){
        const [record]=goal?await q('SELECT * FROM goals WHERE id=? AND ?=ANY(members) FOR SHARE',b.id,u.id):
          await q("SELECT * FROM tasks WHERE id=? AND assignee_id=? AND status IN ('open','not_done') FOR SHARE",b.id,u.id);
        allow(record&&!b.remove);
        need(items.length,'Add a file or link');
        await attach(q,b.kind,b.id,items,b.output===true,u.id);
        await q("INSERT INTO notifications(user_id,text) SELECT id,? FROM users WHERE (role='admin' OR id=?) AND id<>?",u.name+' added '+(b.output?'output':'resources')+' · '+record.title,record.created_by,u.id);
        return;
      }
      const records=goal?await q('SELECT id,title,members FROM goals WHERE id=? FOR UPDATE',b.id):
        await q('SELECT id,title,ARRAY[assignee_id] members FROM tasks WHERE id=? OR batch=(SELECT batch FROM tasks WHERE id=?) ORDER BY id FOR UPDATE',b.id,b.id);
      need(records.length,'Assignment no longer available');
      if(b.remove){
        const [file]=await q(`SELECT group_key FROM assignment_resources WHERE id=? AND ${goal?'goal':'task'}_id=?`,+b.remove,b.id);
        need(file,'Resource no longer available');
        await q('DELETE FROM assignment_resources WHERE group_key=?',file.group_key);
      }else{
        need(items.length,'Choose files or add a link');
        for(const record of records){
          await attach(q,b.kind,record.id,items);
          for(const id of record.members)await alertMember(q,id,'New resources · '+record.title);
        }
      }
    });
    return {ok:true};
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
    need(PRIORITIES.includes(b.priority), 'Select a priority');
    need(['daily', 'weekly', 'monthly'].includes(b.freq), 'pick how often');
    const dow = b.freq === 'weekly' ? Math.min(6, Math.max(0, +b.dow || 1)) : null, dom = b.freq === 'monthly' ? Math.min(31, Math.max(1, +b.dom || 1)) : null;
    await tx(async q=>{
      const {goal}=await taskParent(q,u,b);
      for(const a of await recipients(q,u,b,true)) await q('INSERT INTO recurring(dept_id,title,assignee_id,priority,freq,dow,dom,created_by,goal_id,instructions) VALUES(?,?,?,?,?,?,?,?,?,?)', a.dept_id, b.title.trim(), a.id, b.priority, b.freq, dow, dom, u.id,goal.id,assignmentNotes(b));
    });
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
    const snapshot:Snapshot=JSON.parse(t.data);
    if(t.kind==='invoice')allow(finance(u));
    if(t.kind==='plan')allow(canManagePlan(u,snapshot.find(([table])=>table==='plans')![1][0] as {kind:string;dept_id:number}));
    await restoreRows(q,snapshot);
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
    const upload=['POST /api/goals','POST /api/tasks','POST /api/resources','POST /api/proposals','POST /api/tasks/submit'].includes(route);
    const b=req.method==='POST'?await readBody(req,upload?4200000:route==='POST /api/login'?4096:300000):{};
    out = await h(req, res, u as SessionUser, b, url.searchParams); // null only for login, which ignores it
  } catch (e) {
    if (!(e instanceof HttpError)) console.error("API request failed",route,(e as {code?:string}).code);
    const err = e as { code?: unknown; message?: string };
    const down = ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', '57P01'].includes(String(err.code)) || /DATABASE_URL/.test(err.message || '');
    status = e instanceof HttpError ? e.code : down ? 503 : 500;
    out = { error: e instanceof HttpError ? e.message : down ? 'The database is not reachable. Restart the app with: npm run dev' : 'server error' };
  }
  if(out instanceof Response)return out;
  const file = out as FileOut | null;
  if (file?.__file) return new Response(file.body, { headers: { 'Content-Type': file.type, 'Content-Disposition': `attachment; filename="${file.__file}"`, 'Cache-Control': 'no-store' } });
  if (Buffer.isBuffer(out)) return new Response(new Uint8Array(out), { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, no-store' } });
  const headers = new Headers({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  if (res.cookie) headers.append('Set-Cookie', res.cookie);
  return new Response(JSON.stringify(out), { status, headers });
}
