'use client';
import { useState, useEffect, useCallback, createContext, useContext, useRef } from 'react';
import type { ChangeEvent, ComponentType, CSSProperties, FormEvent, ReactNode } from 'react';
import type { Adjustment, DayRow, DbInfo, Goal, ItemKind, Leaves, Me, Meta, Notice, Notifications, Overview as OverviewData, Payslip as PayslipData, Performance as PerformanceData, Period, Place, Recurring, Report as ReportData, Summary, Task, TaskStatus, TodayRow, Trashed, UserInfo } from '../lib/types';

/** What every screen gets from App. */
interface ViewProps { me: Me; meta: Meta; dname: (id: number | null) => string; refreshMeta: () => Promise<void> }
type SetErr = (message: string) => void;

// del(kind, id, confirmText?) — deletes with undo; provided by App.
const Del = createContext<(kind: ItemKind, id: number, warn?: string) => void>(() => {});

class ApiError extends Error { status: number; constructor(message: string, status: number) { super(message); this.status = status; } }
const msgOf = (e: unknown) => e instanceof Error ? e.message : String(e);
async function api<T = { ok: true }>(path: string, body?: unknown): Promise<T> {
  const r = await fetch('/api/' + path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new ApiError(j.error || 'error', r.status);
  return j;
}
/** Loads `path` now and whenever it changes; a null path loads nothing. */
function useData<T>(path: string | null): [data: T | null, reload: () => Promise<void>, error: string] {
  const [d, setD] = useState<T | null>(null);
  const [err, setErr] = useState('');
  const load = useCallback(() => !path ? Promise.resolve() : api<T>(path).then(x => { setD(x); setErr(''); }).catch(e => setErr(msgOf(e))), [path]);
  useEffect(() => { load(); }, [load]);
  return [d, load, err];
}
const PRIO: Record<string, string> = { very_important: 'Very important', important: 'Important', less_important: 'Less important', optional: 'Optional' };
const label = (s: string) => PRIO[s] || String(s).replace('_', ' ');
const Pill = ({ s }: { s: string }) => <span className={`pill ${s}`}>{label(s)}</span>;
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const money = (n?: number) => Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 0 });
type Cell = string | number | undefined;
const csv = (name: string, head: Cell[], rows: Cell[][]) => {
  const q = (v: Cell) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([[head, ...rows].map(r => r.map(q).join(',')).join('\n')], { type: 'text/csv' }));
  a.download = name; a.click(); URL.revokeObjectURL(a.href);
};

interface DeleteHistory { undo: Trashed[]; redo: Trashed[] }

export default function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined); // undefined = loading, null = signed out
  const [meta, setMeta] = useState<Meta>({ departments: [], shifts: [], users: [] });
  const [tab, setTab] = useState<string | null>(null), [more, setMore] = useState(false);
  const main = useRef<HTMLElement>(null);
  const [hist, setHist] = useState<DeleteHistory>({ undo: [], redo: [] }), [toast, setToast] = useState<{ text: string; btn?: 'Undo' | 'Redo'; at: number } | null>(null), [rev, setRev] = useState(0);
  const keys = useRef<{ undo?: () => void; redo?: () => void }>({});
  // Phones show table rows as cards; each cell needs its column name (CSS prints data-label).
  useEffect(() => {
    if (!me || !main.current) return;
    const tag = () => main.current?.querySelectorAll('table').forEach(t => {
      const heads = [...t.querySelectorAll('thead th')].map(h => h.textContent);
      t.querySelectorAll<HTMLTableRowElement>('tbody tr, tfoot tr').forEach(tr => { let i = 0; for (const td of tr.cells) { const l = td.colSpan === 1 ? heads[i] || '' : ''; if (td.dataset.label !== l) td.dataset.label = l; i += td.colSpan; } });
    });
    tag();
    const o = new MutationObserver(tag); o.observe(main.current, { childList: true, subtree: true });
    return () => o.disconnect();
  }, [me]);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 7000); return () => clearTimeout(t); }, [toast]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName ?? '')) return;
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) { e.preventDefault(); keys.current.undo?.(); }
      else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); keys.current.redo?.(); }
    };
    window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey);
  }, []);

  const boot = useCallback(async () => {
    try { const m = await api<Me>('me'); setMeta(await api<Meta>('meta')); setMe(m); }
    catch { setMe(null); }
  }, []);
  useEffect(() => { boot(); }, [boot]);
  useEffect(() => { if (!me) return; const i = setInterval(() => api('me').catch(e => e.status === 401 && setMe(null)), 60000); return () => clearInterval(i); }, [me]); // heartbeat = online
  const refreshMeta = async () => setMeta(await api<Meta>('meta'));

  if (me === undefined) return null;
  if (me === null) return <Login onDone={boot} />;

  const tabs = me.role === 'worker' ? ['Today', 'My tasks', 'Leave', 'My report', 'Payslip', 'History']
    : me.role === 'manager' ? ['Dashboard', 'Today', 'Goals & tasks', 'Leave', 'Performance', 'Report', 'History']
    : ['Dashboard', 'Today', 'Goals & tasks', 'Leave', 'Performance', 'Report', 'Payslip', 'History', 'Setup'];
  const cur = tab && (tab === 'Account' || tabs.includes(tab)) ? tab : tabs[0];
  const dname = (id: number | null) => meta.departments.find(d => d.id === id)?.name || '';
  const ctx: ViewProps = { me, meta, dname, refreshMeta };
  const after = async (text: string, h: DeleteHistory, btn: 'Undo' | 'Redo') => { setHist(h); await refreshMeta(); setRev(r => r + 1); setToast({ text, btn, at: Date.now() }); };
  const del = async (kind: ItemKind, id: number, warn?: string) => {
    if (warn && !window.confirm(warn)) return;
    try { const r = await api<Trashed>('delete', { kind, id }); await after(`Deleted ${r.label}`, { undo: [...hist.undo, r], redo: [] }, 'Undo'); }
    catch (e) { setToast({ text: msgOf(e), at: Date.now() }); }
  };
  const undo = async () => { const r = hist.undo.at(-1); if (!r) return;
    try { await api('undo', { trash_id: r.trash_id }); await after(`Restored ${r.label}`, { undo: hist.undo.slice(0, -1), redo: [...hist.redo, r] }, 'Redo'); } catch (e) { setToast({ text: msgOf(e), at: Date.now() }); } };
  const redo = async () => { const r = hist.redo.at(-1); if (!r) return;
    try { await api('redo', { trash_id: r.trash_id }); await after(`Deleted ${r.label} again`, { undo: [...hist.undo, r], redo: hist.redo.slice(0, -1) }, 'Undo'); } catch (e) { setToast({ text: msgOf(e), at: Date.now() }); } };
  keys.current = { undo, redo };
  const views: Record<string, ComponentType<ViewProps>> = { Dashboard, Today, 'Goals & tasks': Work, 'My tasks': Work, Report, 'My report': Report, History, Setup, Leave, Performance, Payslip, Account };
  const View = views[cur];

  const icon: Record<string, string> = { Dashboard: 'M3 3h7v9H3zM14 3h7v5h-7zM14 12h7v9h-7zM3 16h7v5H3z', Today: 'M12 7v5l3 2M21 12a9 9 0 11-18 0 9 9 0 0118 0z',
    'Goals & tasks': 'M9 11l3 3 8-8M20 12v7a2 2 0 01-2 2H6a2 2 0 01-2-2V7a2 2 0 012-2h9', 'My tasks': 'M9 11l3 3 8-8M20 12v7a2 2 0 01-2 2H6a2 2 0 01-2-2V7a2 2 0 012-2h9',
    Report: 'M4 20V10M10 20V4M16 20v-7M22 20H2', 'My report': 'M4 20V10M10 20V4M16 20v-7M22 20H2', History: 'M8 2v4M16 2v4M3 9h18M5 4h14a2 2 0 012 2v13a2 2 0 01-2 2H5a2 2 0 01-2-2V6a2 2 0 012-2z',
    Setup: 'M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M14 4v4M8 10v4M16 16v4',
    Leave: 'M3 21h18M5 21V8l7-5 7 5v13M9 21v-6h6v6', Performance: 'M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z',
    Payslip: 'M6 2h9l5 5v15H6zM14 2v6h6M9 13h8M9 17h8' };
  const navBtn = (t: string) => <button key={t} className={t === cur ? 'on' : ''} aria-current={t === cur ? 'page' : undefined} onClick={() => { setTab(t); setMore(false); window.scrollTo(0, 0); }}><Ico d={icon[t]} />{t}</button>;
  return <div className="shell">
    <aside className="side">
      <div className="brand"><span className="mark"><Ico d="M5 12l4 4 10-10" /></span>Roll Call</div>
      <nav aria-label="Sections" className={more ? 'open' : ''}>
        {tabs.slice(0, 4).map(navBtn)}
        <button className={`more ${tabs.indexOf(cur) > 3 ? 'on' : ''}`} aria-expanded={more} onClick={() => setMore(!more)}><Ico d="M5 12h.01M12 12h.01M19 12h.01" />More</button>
        {tabs.slice(4).map(navBtn)}</nav>
      {more && <div className="scrim" onClick={() => setMore(false)} />}
      <div className="me"><button className="who" title="My account" aria-label="My account" onClick={() => setTab('Account')}><span className="avatar" aria-hidden="true" style={{ '--av': `hsl(${[...me.name].reduce((a, ch) => a + ch.charCodeAt(0) * 7, 0) % 360} 62% 46%)` } as CSSProperties}>{me.name.slice(0, 1).toUpperCase()}</span><div><b>{me.name}</b><span>{me.role}</span></div></button>
        <button aria-label="Sign out" title="Sign out" onClick={async () => { await api('logout', {}); setMe(null); }}><Ico d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4M16 17l5-5-5-5M21 12H9" /></button></div>
    </aside>
    <main className="content" ref={main}>
      <div className="top"><h1>{cur}</h1><time>{new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}</time>
        {me.role !== 'worker' && <div className="undo noprint"><button className="b ghost sm" disabled={!hist.undo.length} onClick={undo} title="Undo (Ctrl+Z)" aria-label="Undo"><Ico d="M9 14L4 9l5-5M4 9h10.5a5.5 5.5 0 010 11H11" /></button>
          <button className="b ghost sm" disabled={!hist.redo.length} onClick={redo} title="Redo (Ctrl+Y)" aria-label="Redo"><Ico d="M15 14l5-5-5-5M20 9H9.5a5.5 5.5 0 000 11H13" /></button></div>}<Bell /></div>
      <Del.Provider value={del}><View key={cur + ':' + rev} {...ctx} /></Del.Provider>
      {toast && <div className="toast noprint" role="status"><span>{toast.text}</span>{toast.btn && <button className="b sm" onClick={toast.btn === 'Undo' ? undo : redo}>{toast.btn}</button>}
        <button className="x" aria-label="Close" onClick={() => setToast(null)}>×</button></div>}
    </main>
  </div>;
}

const TRASH = 'M4 7h16M10 11v6M14 11v6M5 7l1 13a2 2 0 002 2h8a2 2 0 002-2l1-13M9 7V4h6v3';
const Ico = ({ d }: { d: string }) => <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d={d} /></svg>;

function Login({ onDone }: { onDone: () => void }) {
  const [u, setU] = useState(''), [p, setP] = useState(''), [err, setErr] = useState('');
  const go = async (e: FormEvent) => { e.preventDefault(); try { await api('login', { username: u, password: p }); onDone(); } catch (x) { setErr(msgOf(x)); } };
  return <div className="auth">
    <section className="auth-art">
      <div className="brand" style={{ padding: 0 }}><span className="mark"><Ico d="M5 12l4 4 10-10" /></span>Roll Call</div>
      <div><h2>Show up. Get it done. Get it counted.</h2><p>Attendance and department goals for the whole company, in one place.</p></div>
      <ul><li><Ico d="M12 7v5l3 2M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />Check in and out from your phone, with your exact location</li>
        <li><Ico d="M9 11l3 3 8-8M20 12v7a2 2 0 01-2 2H6a2 2 0 01-2-2V7a2 2 0 012-2h9" />Mark work complete, your manager reviews it</li>
        <li><Ico d="M4 20V10M10 20V4M16 20v-7M22 20H2" />Last 30 days of attendance ready for payroll</li></ul>
    </section>
    <section className="auth-form"><form onSubmit={go}>
      <h1>Sign in</h1><p className="mute" style={{ margin: 0 }}>Use the username and password your admin gave you.</p>
      <label className="f">Username<input autoComplete="username" value={u} onChange={e => setU(e.target.value)} autoFocus /></label>
      <label className="f">Password<input type="password" autoComplete="current-password" value={p} onChange={e => setP(e.target.value)} /></label>
      <button className="b">Sign in</button>
      <div className="err" role="alert">{err}</div>
    </form></section>
  </div>;
}

// ---- Today: check in (GPS + selfie), check out, notice board
const shrink = (file: File, max = 360) => new Promise<string>((ok, no) => {
  const img = new Image();
  img.onload = () => { const k = Math.min(1, max / Math.max(img.width, img.height)), c = document.createElement('canvas'); c.width = img.width * k; c.height = img.height * k;
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(img.src); ok(c.toDataURL('image/jpeg', 0.7)); };
  img.onerror = () => no(new Error('could not read that photo'));
  img.src = URL.createObjectURL(file);
});

// ---- exact GPS position from the phone (works on mobile data; needs HTTPS or localhost)
const where = () => new Promise<Pick<Place, 'lat' | 'lng' | 'acc'>>((ok, no) => {
  if (!window.isSecureContext) return no(new Error('Location needs a secure (https://) link. Open the app through its https address.'));
  if (!navigator.geolocation) return no(new Error('This browser cannot share location.'));
  navigator.geolocation.getCurrentPosition(p => ok({ lat: p.coords.latitude, lng: p.coords.longitude, acc: Math.round(p.coords.accuracy) }),
    e => no(new Error(e.code === 1 ? 'Location is blocked. Allow location for this site in the browser settings, then try again.' : 'Could not get your location. Turn on GPS / location and try again.')),
    { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
});
// One map link for a check-in or check-out point, with accuracy and distance from the office.
const Loc = ({ l, label: t }: { l?: Place | null; label: string }) => !l ? null : <a className="loc" href={`https://www.google.com/maps?q=${l.lat},${l.lng}`} target="_blank" rel="noreferrer" title={`${l.lat.toFixed(6)}, ${l.lng.toFixed(6)}`}>
  <Ico d="M12 21s-7-6.2-7-11a7 7 0 0114 0c0 4.8-7 11-7 11zM12 12.5a2.5 2.5 0 100-5 2.5 2.5 0 000 5z" />{t}{l.acc != null ? ` ±${l.acc} m` : ''}{l.dist != null ? ` · ${l.dist} m from office` : ''}</a>;

// ---- notification bell
function Bell() {
  const [d, load] = useData<Notifications>('notifications');
  const [open, setOpen] = useState(false);
  useEffect(() => { const i = setInterval(load, 60000); return () => clearInterval(i); }, [load]);
  const toggle = async () => { const o = !open; setOpen(o); if (o && d?.unread) await api('notifications/read', {}); if (!o) load(); };
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { // tap outside or Esc closes it
    if (!open) return;
    const off = (e: KeyboardEvent | PointerEvent) => { if (e instanceof KeyboardEvent ? e.key === 'Escape' : !box.current?.contains(e.target as Node)) { setOpen(false); load(); } };
    document.addEventListener('pointerdown', off); document.addEventListener('keydown', off);
    return () => { document.removeEventListener('pointerdown', off); document.removeEventListener('keydown', off); };
  }, [open, load]);
  const unread = open ? 0 : d?.unread || 0;
  return <div className="bell noprint" ref={box}>
    <button className="b ghost sm" aria-label={`Notifications, ${unread} unread`} aria-expanded={open} onClick={toggle}><Ico d="M6 8a6 6 0 1112 0c0 7 3 9 3 9H3s3-2 3-9M10 21a2 2 0 004 0" />{unread > 0 && <span className="badge">{unread}</span>}</button>
    {open && <div className="bell-panel" role="region" aria-label="Notifications">
      {d?.rows.length ? d.rows.map(n => <div key={n.id} className={`note ${n.is_read ? '' : 'new'}`}>{n.text}<div className="mute">{new Date(n.ts).toLocaleString()}</div></div>) : <div className="empty">No notifications yet</div>}</div>}
  </div>;
}

// ---- my account: change password
function Account({ me }: ViewProps) {
  const [f, setF] = useState({ old: '', password: '', again: '' }), [msg, setMsg] = useState<{ bad?: boolean; text: string } | null>(null);
  const save = async (e: FormEvent) => { e.preventDefault();
    if (f.password !== f.again) return setMsg({ bad: true, text: 'The two new passwords are different.' });
    try { await api('password', { old: f.old, password: f.password }); setF({ old: '', password: '', again: '' }); setMsg({ text: 'Password changed. Other devices were signed out.' }); } catch (x) { setMsg({ bad: true, text: msgOf(x) }); } };
  const field = (k: keyof typeof f, l: string, auto: string) => <label className="f">{l}<input type="password" required minLength={k === 'old' ? 1 : 6} autoComplete={auto} value={f[k]} onChange={e => setF({ ...f, [k]: e.target.value })} /></label>;
  return <div className="card slip"><h2>Change password</h2><p className="mute" style={{ marginTop: 0 }}>Signed in as <b>{me.username}</b> ({me.role}).</p>
    <form className="fields" onSubmit={save}>{field('old', 'Current password', 'current-password')}{field('password', 'New password (6+)', 'new-password')}{field('again', 'New password again', 'new-password')}<button className="b">Change password</button></form>
    <p role="status" className={msg?.bad ? 'err' : 'mute'}>{msg?.text}</p></div>;
}

function Notices({ me }: { me: Me }) {
  const del = useContext(Del);
  const [list, load] = useData<Notice[]>('notices');
  const [text, setText] = useState(''), [pin, setPin] = useState(false), [err, setErr] = useState('');
  if (!list) return null;
  const canPost = me.role !== 'worker';
  if (!list.length && !canPost) return null;
  const post = async () => { try { await api('notices', { text, pinned: pin }); setText(''); setPin(false); setErr(''); load(); } catch (e) { setErr(msgOf(e)); } };
  return <div className="card"><h2>Notice board</h2>
    {list.map(n => <div className="notice" key={n.id}><div>{n.pinned ? <span className="pill important">pinned</span> : null} {n.text}<div className="mute">{n.author} · {n.created}</div></div>
      {canPost && <button className="icon-btn" aria-label="Delete notice" title="Delete" onClick={() => del('notice', n.id)}><Ico d={TRASH} /></button>}</div>)}
    {!list.length && <div className="empty">No notices</div>}
    {canPost && <div className="row" style={{ marginTop: 12 }}><input aria-label="New notice" placeholder="Post a notice for everyone" style={{ flex: 1, minWidth: 200 }} value={text} onChange={e => setText(e.target.value)} />
      <label className="row"><input type="checkbox" checked={pin} onChange={e => setPin(e.target.checked)} style={{ minHeight: 0 }} />Pin</label><button className="b sm" onClick={post}>Post</button></div>}
    <div className="err" role="alert">{err}</div></div>;
}

function Today({ me, dname }: ViewProps) {
  const [rows, load] = useData<TodayRow[]>('today');
  const [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => new Date());
  const [selfie, setSelfie] = useState(''), [reason, setReason] = useState('');
  useEffect(() => { const i = setInterval(() => setNow(new Date()), 1000); return () => clearInterval(i); }, []);
  if (!rows) return null;
  const mine = rows.find(r => r.id === me.id), strict = me.config.strict;
  const done = () => { setErr(''); setSelfie(''); load(); };
  const checkout = async () => { setBusy(true); try { await api('checkout', await where()); done(); } catch (e) { setErr(msgOf(e)); } finally { setBusy(false); } };
  const checkin = async () => {
    setBusy(true);
    try {
      await api('checkin', { selfie, ...(await where()) }); done();
    } catch (e) { setErr(msgOf(e)); } finally { setBusy(false); }
  };
  const pick = async (e: ChangeEvent<HTMLInputElement>) => { const f = e.target.files?.[0]; if (f) { try { setSelfie(await shrink(f)); setErr(''); } catch (x) { setErr(msgOf(x)); } } };
  const wa = (r: TodayRow) => `https://wa.me/${r.phone}?text=${encodeURIComponent(`Hi ${r.name}, you have not checked in yet today. Please check in.`)}`;
  return <>
    {me.role !== 'admin' && <div className="card"><h2>My attendance today</h2>
      <div className="clock" aria-label="Current time">{now.toLocaleTimeString()}</div>
      {strict && !mine?.check_in && mine?.status !== 'holiday' && mine?.status !== 'leave' && <div className="row" style={{ marginBottom: 12 }}>
        <label className="f">Selfie<span className="b ghost" style={{ display: 'inline-flex', alignItems: 'center', cursor: 'pointer' }}>{selfie ? 'Retake' : 'Take selfie'}
          <input type="file" accept="image/*" capture="user" onChange={pick} style={{ display: 'none' }} /></span></label>
        {selfie && <img src={selfie} alt="Your selfie" className="thumb" />}</div>}
      <div className="row">
        <button className="b ok" disabled={busy || !!mine?.check_in || mine?.status === 'leave' || (strict && !selfie)} onClick={checkin}>{busy ? 'Checking in…' : 'Check in'}</button>
        <button className="b bad" disabled={busy || !mine?.check_in || !!mine?.check_out} onClick={checkout}>{mine?.check_out ? 'Checked out' : 'Check out'}</button>
        {mine && <Pill s={mine.status} />}
        <span className="mute">in: <span className="mono">{mine?.check_in || '—'}</span> · out: <span className="mono">{mine?.check_out || '—'}</span></span>
      </div>
      {mine?.check_in && !mine.check_out && (mine.early ? <p className="row" style={{ margin: '12px 0 0' }}><span className={`pill ${mine.early.status === 'approved' ? 'done' : mine.early.status === 'rejected' ? 'not_done' : 'submitted'}`}>leave early: {mine.early.status}</span><span className="mute">{mine.early.reason}</span></p>
        : <div className="row" style={{ marginTop: 12 }}><input aria-label="Reason for leaving early" placeholder="Need to leave early? Reason…" style={{ flex: 1, minWidth: 180 }} value={reason} onChange={e => setReason(e.target.value)} />
          <button className="b ghost" disabled={!reason.trim()} onClick={async () => { try { await api('early', { reason }); setReason(''); load(); } catch (e) { setErr(msgOf(e)); } }}>Ask to leave early</button></div>)}
      {(mine?.in_loc || mine?.out_loc) && <div className="row" style={{ marginTop: 10 }}><Loc l={mine.in_loc} label="Check-in place" /><Loc l={mine.out_loc} label="Check-out place" /></div>}
      <p className="mute" style={{ margin: '10px 0 0' }}>{strict ? 'Take a selfie, then check in. ' : ''}Allow location when asked: your exact place is saved with each check-in and check-out{me.config.gps ? ', and check-in works only near the office' : ''}. Mobile data is fine. <b>Full day:</b> check in {me.config.in_from}–{me.config.in_to} and check out {me.config.out_from}–{me.config.out_to} (later = overtime). Checking in after {me.config.in_to}, or leaving before {me.config.out_from} without approval = half day. No check-in = absent. Sunday is a holiday.</p>
      <div className="err" role="alert">{err}</div></div>}
    <Notices me={me} />
    {me.role !== 'worker' && rows.some(r => r.early?.status === 'pending' && r.id !== me.id) && <div className="card"><h2>Asking to leave early</h2><table><tbody>
      {rows.filter(r => r.early?.status === 'pending' && r.id !== me.id).map(r => <tr key={r.id}><td>{r.name}</td><td>{r.early?.reason}</td><td className="mono">in {r.check_in}</td>
        <td><div className="row"><button className="b ok sm" onClick={async () => { await api('early/decide', { user_id: r.id, approve: true }); load(); }}>Approve (full day)</button>
          <button className="b bad sm" onClick={async () => { await api('early/decide', { user_id: r.id, approve: false }); load(); }}>Reject</button></div></td></tr>)}</tbody></table></div>}
    {me.role !== 'worker' && <div className="card"><h2>Team today</h2>
      <table><thead><tr><th>Name</th><th>Dept</th><th>In</th><th>Out</th><th>Location</th><th>Photo</th><th>Status</th><th>Online</th><th></th></tr></thead><tbody>
        {rows.map(r => <tr key={r.id}><td>{r.name}</td><td>{dname(r.dept_id)}</td><td className="mono">{r.check_in || '—'}</td><td className="mono">{r.check_out || '—'}</td>
          <td><div className="locs"><Loc l={r.in_loc} label="In" /><Loc l={r.out_loc} label="Out" />{!r.in_loc && !r.out_loc && <span className="mute">—</span>}</div></td>
          <td>{r.selfie ? <a href={`/api/selfie?user=${r.id}&date=${r.date}`} target="_blank" rel="noreferrer"><img className="thumb" alt={`${r.name} selfie`} src={`/api/selfie?user=${r.id}&date=${r.date}`} /></a> : <span className="mute">—</span>}</td>
          <td><Pill s={r.status} />{r.early && <div className="mute" style={{ fontSize: 12 }}>leave early: {r.early.status}</div>}</td><td>{r.online ? <span className="pill present">online</span> : <span className="mute">offline</span>}</td>
          <td>{r.phone && (r.status === 'absent' || r.status === 'pending') ? <a className="b ghost sm" href={wa(r)} target="_blank" rel="noreferrer">Remind on WhatsApp</a> : null}</td></tr>)}
        {!rows.length && <tr><td colSpan={9} className="mute">No staff yet</td></tr>}</tbody></table></div>}
  </>;
}

function Dashboard({ me }: ViewProps) {
  const [rows] = useData<TodayRow[]>('today'), [tasks, loadT] = useData<Task[]>('tasks'), [goals, loadG] = useData<Goal[]>('goals');
  if (!rows || !tasks || !goals) return null;
  const n = (s: string) => rows.filter(r => r.status === s).length, c = (s: TaskStatus) => tasks.filter(t => t.status === s).length;
  const parts = [['present', 'Present'], ['half', 'Half day'], ['leave', 'On leave'], ['absent', 'Absent'], ['pending', 'Not in yet']];
  const total = rows.length || 1;
  const hr = new Date().getHours(), greet = hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening';
  const kpis: [name: string, value: number, tone: string, icon: string][] = [['Present', n('present'), 'ok', 'M5 12l4 4 10-10'], ['Half day', n('half'), 'warn', 'M12 7v5l3 2M21 12a9 9 0 11-18 0 9 9 0 0118 0z'],
    ['Absent', n('absent'), 'bad', 'M6 6l12 12M18 6L6 18'], ['On leave', n('leave'), 'info', 'M3 21h18M5 21V8l7-5 7 5v13M9 21v-6h6v6'],
    ['Waiting review', c('submitted'), 'vio', 'M9 11l3 3 8-8M20 12v7a2 2 0 01-2 2H6a2 2 0 01-2-2V7a2 2 0 012-2h9'], ['Not done', c('not_done'), 'bad', 'M12 8v5M12 17h.01M10.3 3.9L2.4 18a2 2 0 001.7 3h15.8a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z']];
  return <>
    <div className="hero"><h2>{greet}, {me.name.split(' ')[0]}</h2><p>{rows.length - n('absent') - n('pending')} of {rows.length} staff are in today · {c('submitted')} task{c('submitted') === 1 ? '' : 's'} waiting for review</p></div>
    <div className="kpis">{kpis.map(([k, v, t, d]) => <div className={`kpi t-${t}`} key={k}><span className="chip"><Ico d={d} /></span><div><b>{v}</b><span>{k}</span></div></div>)}</div>
    <div className="card"><div className="head"><h2>Attendance today</h2><span className="mute">{rows.filter(r => r.online).length} online now · {rows.length} staff</span></div>
      <div className="split" role="img" aria-label={parts.map(([k, l]) => `${n(k)} ${l}`).join(', ')}>{parts.map(([k]) => n(k) ? <i key={k} className={`s-${k}`} style={{ flex: n(k) / total }} /> : null)}</div>
      <div className="legend">{parts.map(([k, l]) => <div key={k}><span className={`sw s-${k}`} /><b>{n(k)}</b><span className="mute">{l}</span></div>)}</div>
      {n('absent') > 0 && <p style={{ margin: '14px 0 0' }}><b>Absent: </b>{rows.filter(r => r.status === 'absent').map(r => r.name).join(', ')}</p>}</div>
    <div className="cols">
      <div className="card"><h2>Waiting for your review ({c('submitted')})</h2><TaskTable list={tasks.filter(t => t.status === 'submitted')} review onChange={() => { loadT(); loadG(); }} /></div>
      <div className="card"><h2>Not done ({c('not_done')})</h2><TaskTable list={tasks.filter(t => t.status === 'not_done')} /></div>
    </div>
    <Overview goals={goals} />
  </>;
}

function Overview({ goals }: { goals: Goal[] }) {
  const [period, setPeriod] = useState<Period>('day');
  const [d] = useData<OverviewData>(`overview?period=${period}`);
  if (!d) return null;
  const S = (k: 'present' | 'half' | 'leave' | 'absent' | 'ot_hours') => d.rows.reduce((a, r) => a + r[k], 0), T = (k: TaskStatus | 'overdue') => d.rows.reduce((a, r) => a + r.tasks[k], 0);
  const tTotal = T('open') + T('submitted') + T('done') + T('not_done');
  const name = { day: 'Today', week: 'This week', month: 'This month' }[period];
  const kpis = [['Present days', S('present'), 'ok'], ['Half days', S('half'), 'warn'], ['Absent days', S('absent'), 'bad'], ['Leave days', S('leave'), 'info'],
    ['Tasks done', `${T('done')}/${tTotal}`, 'vio'], ['Not done', T('not_done'), 'bad'], ['Overdue', T('overdue'), 'warn'], ['Overtime hrs', Math.round(S('ot_hours') * 10) / 10, 'info']];
  const active = goals.filter(g => g.start_date <= d.to && g.end_date >= d.from);
  return <div className="card ov">
    <div className="head"><h2>{name} <span className="mute">({d.from === d.to ? d.from : `${d.from} → ${d.to}`})</span></h2>
      <div className="seg" role="tablist" aria-label="Period">{([['day', 'Today'], ['week', 'This week'], ['month', 'This month']] as const).map(([k, l]) =>
        <button key={k} role="tab" aria-selected={period === k} className={period === k ? 'on' : ''} onClick={() => setPeriod(k)}>{l}</button>)}</div></div>
    <div className="mini">{kpis.map(([k, v, t]) => <div key={k} className={`t-${t}`}><b>{v}</b><span>{k}</span></div>)}</div>
    <table><thead><tr><th>Name</th><th className="n">Present</th><th className="n">Half</th><th className="n">Leave</th><th className="n">Absent</th><th className="n">OT hrs</th><th>Tasks</th><th className="n">Overdue</th></tr></thead><tbody>
      {d.rows.map(r => { const tt = r.tasks.open + r.tasks.submitted + r.tasks.done + r.tasks.not_done; return <tr key={r.id}><td>{r.name}</td>
        <td className="n mono">{r.present}</td><td className="n mono">{r.half}</td><td className="n mono">{r.leave}</td><td className="n mono">{r.absent}</td><td className="n mono">{r.ot_hours}</td>
        <td>{tt ? <div className="row" style={{ flexWrap: 'nowrap' }}><div className="bar" style={{ width: 70 }}><i style={{ width: (r.tasks.done / tt * 100) + '%' }} /></div><span className="mono">{r.tasks.done}/{tt}</span>{r.tasks.submitted ? <span className="pill submitted">{r.tasks.submitted} to review</span> : null}{r.tasks.not_done ? <span className="pill not_done">{r.tasks.not_done} not done</span> : null}</div> : <span className="mute">—</span>}</td>
        <td className="n mono">{r.tasks.overdue || '—'}</td></tr>; })}
      {!d.rows.length && <tr><td colSpan={8} className="mute">No staff yet</td></tr>}</tbody></table>
    <h2 style={{ marginTop: 22 }}>Goals running {name.toLowerCase()}</h2><GoalList goals={active} />
  </div>;
}

function GoalList({ goals, canDelete }: { goals: Goal[]; canDelete?: boolean }) {
  const del = useContext(Del);
  const today = todayStr();
  if (!goals.length) return <div className="empty">No goals yet</div>;
  return goals.map(g => {
    const pct = g.total ? Math.round(g.done / g.total * 100) : 0, late = g.end_date < today && pct < 100;
    return <div className="goal" key={g.id}>
      <div className="gh"><span><b>{g.title}</b> {late && <span className="pill absent">overdue</span>}<span className="mute"> · {g.dept} · {g.start_date} → {g.end_date}</span></span>
        <span className="row"><span className="mute mono">{g.done}/{g.total} done{g.submitted ? ` · ${g.submitted} to review` : ''}{g.not_done ? ` · ${g.not_done} not done` : ''}</span>
          {canDelete && <button className="icon-btn" aria-label={`Delete goal ${g.title}`} title="Delete goal" onClick={() => del('goal', g.id)}><Ico d={TRASH} /></button>}</span></div>
      <div className="bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={`${g.title} progress`}><i style={{ width: pct + '%' }} /></div>
    </div>;
  });
}

function TaskTable({ list, review, mine, onChange }: { list: Task[]; review?: boolean; mine?: boolean; onChange?: () => void }) {
  const del = useContext(Del);
  const [err, setErr] = useState('');
  const run = async (fn: () => Promise<unknown>) => { try { await fn(); setErr(''); onChange?.(); } catch (e) { setErr(msgOf(e)); } };
  const withPhoto = (t: Task) => (e: ChangeEvent<HTMLInputElement>) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) run(async () => api('tasks/submit', { id: t.id, proof: await shrink(f, 900) })); };
  if (!list.length) return <div className="empty">Nothing here</div>;
  return <>
    <table><thead><tr><th>Task</th><th>Priority</th><th>Dept / goal</th><th>Assignee</th><th>Due</th><th>Status</th><th></th></tr></thead><tbody>
      {list.map(t => <tr key={t.id}>
        <td>{t.title}{t.note && <div className="mute">Note: {t.note}</div>}
          {t.has_proof && <a href={`/api/proof?id=${t.id}`} target="_blank" rel="noreferrer"><img className="thumb" style={{ marginTop: 6 }} alt={`Proof for ${t.title}`} src={`/api/proof?id=${t.id}`} /></a>}</td>
        <td><Pill s={t.priority} /></td>
        <td>{t.dept}{t.goal && <div className="mute">{t.goal}</div>}</td><td>{t.assignee}</td><td>{t.due || '—'}</td><td><Pill s={t.status} /></td>
        <td><div className="row">
          {review && t.status === 'submitted' && <>
            <button className="b ok sm" onClick={() => run(() => api('tasks/review', { id: t.id, done: true }))}>Done</button>
            <button className="b bad sm" onClick={() => { const note = window.prompt('Why not done? (shown to worker)'); if (note !== null) run(() => api('tasks/review', { id: t.id, done: false, note })); }}>Not done</button></>}
          {review && <button className="icon-btn" aria-label={`Delete task ${t.title}`} title="Delete task" onClick={() => del('task', t.id)}><Ico d={TRASH} /></button>}
          {mine && (t.status === 'open' || t.status === 'not_done') && <>
            <button className="b ok sm" onClick={() => run(() => api('tasks/submit', { id: t.id }))}>Mark complete</button>
            <label className="b ghost sm" style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center' }}>Complete with photo<input type="file" accept="image/*" hidden onChange={withPhoto(t)} /></label></>}
        </div></td></tr>)}</tbody></table>
    <div className="err" role="alert">{err}</div></>;
}

// ---- Goals & tasks (manager/admin) and My tasks (worker)
function Work({ me, meta, dname }: ViewProps) {
  const del = useContext(Del);
  const [tasks, loadT] = useData<Task[]>('tasks'), [goals, loadG] = useData<Goal[]>('goals'), [rec, loadR] = useData<Recurring[]>(me.role === 'worker' ? null : 'recurring');
  const [filter, setFilter] = useState<TaskStatus>('submitted');
  const [gf, setGf] = useState({ title: '', dept_id: String(meta.departments[0]?.id ?? ''), start_date: todayStr(), end_date: '' });
  const [tf, setTf] = useState({ title: '', assignee_id: '', priority: 'important', goal_id: '', due: '' });
  const [rf, setRf] = useState({ title: '', assignee_id: '', priority: 'important', freq: 'daily', dow: 1, dom: 1 });
  const [gErr, setGErr] = useState(''), [tErr, setTErr] = useState(''), [rErr, setRErr] = useState('');
  if (!tasks || !goals) return null;
  const reload = () => { loadT(); loadG(); loadR(); };
  const worker = me.role === 'worker';
  if (worker) return <div className="card"><h2>My tasks</h2><TaskTable list={tasks} mine onChange={reload} /></div>;

  const people = meta.users.filter(u => u.role !== 'admin');
  const assignee = people.find(p => p.id === +tf.assignee_id);
  const goalOpts = goals.filter(g => !assignee || g.dept_id === assignee.dept_id);
  const filters: TaskStatus[] = ['submitted', 'not_done', 'open', 'done'];
  const add = (path: string, body: unknown, setErr: SetErr, after?: () => void) => async () => { try { await api(path, body); setErr(''); after?.(); reload(); } catch (e) { setErr(msgOf(e)); } };
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  return <>
    <div className="card"><h2>New goal (department + period)</h2><div className="row">
      <input aria-label="Goal title" placeholder="Goal" style={{ flex: 1, minWidth: 200 }} value={gf.title} onChange={e => setGf({ ...gf, title: e.target.value })} />
      {me.role === 'admin' && <label className="f">Department<select value={gf.dept_id} onChange={e => setGf({ ...gf, dept_id: e.target.value })}>{!meta.departments.length && <option value="">None yet — add in Setup</option>}{meta.departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>}
      <label className="f">Start<input type="date" value={gf.start_date} onChange={e => setGf({ ...gf, start_date: e.target.value })} /></label>
      <label className="f">Finish by<input type="date" value={gf.end_date} onChange={e => setGf({ ...gf, end_date: e.target.value })} /></label>
      <button className="b" onClick={add('goals', gf, setGErr, () => setGf({ ...gf, title: '', end_date: '' }))}>Add goal</button></div>
      <div className="err" role="alert">{gErr}</div></div>
    <div className="card"><h2>Goals</h2><GoalList goals={goals} canDelete /></div>
    <div className="card"><h2>New task</h2><div className="row">
      <input aria-label="Task title" placeholder="Task" style={{ flex: 1, minWidth: 200 }} value={tf.title} onChange={e => setTf({ ...tf, title: e.target.value })} />
      <select aria-label="Assignee" value={tf.assignee_id} onChange={e => setTf({ ...tf, assignee_id: e.target.value, goal_id: '' })}>
        <option value="">Assign to…</option>{people.map(u => <option key={u.id} value={u.id}>{u.name} — {dname(u.dept_id)}</option>)}</select>
      <select aria-label="Priority" value={tf.priority} onChange={e => setTf({ ...tf, priority: e.target.value })}>{Object.entries(PRIO).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
      <select aria-label="Goal" value={tf.goal_id} onChange={e => setTf({ ...tf, goal_id: e.target.value })}><option value="">No goal</option>{goalOpts.map(g => <option key={g.id} value={g.id}>{g.title}</option>)}</select>
      <input aria-label="Due date" type="date" value={tf.due} onChange={e => setTf({ ...tf, due: e.target.value })} />
      <button className="b" onClick={add('tasks', tf, setTErr, () => setTf({ ...tf, title: '' }))}>Add task</button></div>
      <div className="err" role="alert">{tErr}</div></div>
    <div className="card"><h2>Repeating task</h2><div className="row">
      <input aria-label="Repeating task title" placeholder="e.g. Daily sales report" style={{ flex: 1, minWidth: 200 }} value={rf.title} onChange={e => setRf({ ...rf, title: e.target.value })} />
      <select aria-label="Assignee" value={rf.assignee_id} onChange={e => setRf({ ...rf, assignee_id: e.target.value })}><option value="">Assign to…</option>{people.map(u => <option key={u.id} value={u.id}>{u.name} — {dname(u.dept_id)}</option>)}</select>
      <select aria-label="Priority" value={rf.priority} onChange={e => setRf({ ...rf, priority: e.target.value })}>{Object.entries(PRIO).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
      <select aria-label="How often" value={rf.freq} onChange={e => setRf({ ...rf, freq: e.target.value })}><option value="daily">Every working day</option><option value="weekly">Every week</option><option value="monthly">Every month</option></select>
      {rf.freq === 'weekly' && <select aria-label="Day of week" value={rf.dow} onChange={e => setRf({ ...rf, dow: +e.target.value })}>{DAYS.slice(1, 7).map((d, i) => <option key={d} value={i + 1}>{d}</option>)}</select>}
      {rf.freq === 'monthly' && <input aria-label="Day of month" type="number" min="1" max="31" style={{ width: 90 }} value={rf.dom} onChange={e => setRf({ ...rf, dom: +e.target.value })} />}
      <button className="b" onClick={add('recurring', rf, setRErr, () => setRf({ ...rf, title: '' }))}>Add</button></div>
      <div className="err" role="alert">{rErr}</div>
      {rec && rec.length > 0 && <table><thead><tr><th>Task</th><th>Assignee</th><th>Priority</th><th>Repeats</th><th></th></tr></thead><tbody>
        {rec.map(r => <tr key={r.id}><td>{r.title}</td><td>{r.assignee}</td><td><Pill s={r.priority} /></td>
          <td>{r.freq === 'daily' ? 'Every working day' : r.freq === 'weekly' ? `Every ${DAYS[r.dow ?? 0]}` : `Day ${r.dom} of each month`}</td>
          <td><button className="icon-btn" aria-label={`Delete repeating task ${r.title}`} title="Delete" onClick={() => del('recurring', r.id)}><Ico d={TRASH} /></button></td></tr>)}</tbody></table>}</div>
    <div className="tabs">{filters.map(x => <button key={x} className={`b ${x === filter ? '' : 'ghost'}`} onClick={() => setFilter(x)}>{label(x)} ({tasks.filter(t => t.status === x).length})</button>)}</div>
    <div className="card"><h2>Tasks — {label(filter)}</h2><TaskTable list={tasks.filter(t => t.status === filter)} review onChange={reload} /></div>
  </>;
}

// ---- 30-day report for salary
function Report({ me, dname }: ViewProps) {
  const [days, setDays] = useState(30);
  const [rep] = useData<ReportData>(`report?days=${days}`);
  if (!rep) return null;
  const admin = me.role === 'admin', rows = rep.rows;
  const sum = (k: keyof Summary | 'salary' | 'pay') => rows.reduce((a, r) => a + (r[k] || 0), 0);
  return <div className="card">
    <div className="head">
      <h2>Last {days} days ({rep.from} → {rep.to})</h2>
      <select aria-label="Period" value={days} onChange={e => setDays(+e.target.value)}>{[7, 15, 30, 60, 90].map(d => <option key={d} value={d}>{d} days</option>)}</select>
      <button className="b ghost" onClick={() => csv(`report-${rep.to}.csv`, ['Name', 'Department', 'Present', 'Half day', 'Paid leave', 'Absent', 'Holidays', 'Payable days', 'Overtime hours', ...(admin ? ['Salary', 'Overtime pay', 'Estimated pay'] : [])],
        rows.map(r => [r.name, dname(r.dept_id), r.present, r.half, r.leave, r.absent, r.holidays, r.payable, r.ot_hours, ...(admin ? [r.salary, r.ot_pay, r.pay] : [])]))}>Download CSV</button></div>
    <table><thead><tr><th>Name</th><th>Dept</th><th>Present</th><th>Half day</th><th>Leave</th><th>Absent</th><th>Holidays</th><th>Payable days</th><th>Overtime hrs</th>{admin && <><th>Salary / month</th><th>Estimated pay</th></>}</tr></thead>
      <tbody>{rows.map(r => <tr key={r.id}><td>{r.name}{r.no_checkout ? <div className="mute">{r.no_checkout} day(s) without check-out</div> : null}</td><td>{dname(r.dept_id)}</td>
        <td>{r.present}</td><td>{r.half}</td><td>{r.leave}</td><td>{r.absent}</td><td>{r.holidays}</td><td><b>{r.payable}</b></td><td>{r.ot_hours}</td>{admin && <><td>{money(r.salary)}</td><td><b>{money(r.pay)}</b>{r.ot_pay ? <div className="mute">incl. {money(r.ot_pay)} overtime</div> : null}</td></>}</tr>)}
        {!rows.length && <tr><td colSpan={11} className="mute">No staff yet</td></tr>}</tbody>
      {admin && rows.length > 0 && <tfoot><tr><td>Total</td><td /><td>{sum('present')}</td><td>{sum('half')}</td><td>{sum('leave')}</td><td>{sum('absent')}</td><td /><td>{sum('payable')}</td><td>{Math.round(sum('ot_hours') * 10) / 10}</td><td>{money(sum('salary'))}</td><td>{money(sum('pay'))}</td></tr></tfoot>}</table>
    <p className="mute" style={{ marginBottom: 0 }}>Payable days = present + paid leave + ½ × half days. Sundays are holidays. Estimated pay = monthly salary ÷ working days in the period × payable days, plus overtime.</p>
  </div>;
}

// ---- History (month detail): list or printable calendar. Admin can correct a day.
function History({ me, meta }: ViewProps) {
  const people = me.role === 'worker' ? [{ id: me.id, name: me.name }] : meta.users.filter(u => u.role !== 'admin');
  const [uid, setUid] = useState(people[0]?.id), [month, setMonth] = useState(todayStr().slice(0, 7));
  const [view, setView] = useState('calendar'), [edit, setEdit] = useState<{ date: string; check_in: string; check_out: string } | null>(null), [eErr, setEErr] = useState('');
  const [rows, load] = useData<DayRow[]>(uid ? `attendance?user=${uid}&month=${month}` : null);
  if (!uid) return <div className="card mute">No staff yet</div>;
  if (!rows) return null;
  const n = (s: string) => rows.filter(r => r.status === s).length;
  const person = people.find(p => p.id === uid)?.name;
  const byDate = Object.fromEntries<DayRow | undefined>(rows.map(r => [r.date, r]));
  const y = +month.slice(0, 4), m = +month.slice(5), lead = new Date(y, m - 1, 1).getDay(), total = new Date(y, m, 0).getDate();
  const cells: (string | null)[] = [...Array<null>(lead).fill(null), ...Array.from({ length: total }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`)];
  const save = async () => { if (!edit) return; try { await api('attendance/edit', { user_id: uid, date: edit.date, check_in: edit.check_in, check_out: edit.check_out }); setEdit(null); setEErr(''); load(); } catch (e) { setEErr(msgOf(e)); } };
  return <div className="card"><div className="row noprint" style={{ marginBottom: 12 }}>
    {me.role !== 'worker' && <select aria-label="Person" value={uid} onChange={e => setUid(+e.target.value)}>{people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}
    <input type="month" aria-label="Month" value={month} onChange={e => e.target.value && setMonth(e.target.value)} />
    <button className={`b sm ${view === 'calendar' ? '' : 'ghost'}`} onClick={() => setView('calendar')}>Calendar</button>
    <button className={`b sm ${view === 'list' ? '' : 'ghost'}`} onClick={() => setView('list')}>List</button>
    <button className="b ghost sm" onClick={() => window.print()}>Print</button></div>
    <div className="head"><h2>{person} — {new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h2>
      <span className="mute">Present {n('present')} · Half {n('half')} · Leave {n('leave')} · Absent {n('absent')}</span></div>
    {edit && <div className="row noprint" style={{ margin: '0 0 12px', padding: 12, background: 'var(--soft)', borderRadius: 12 }}>
      <b>Fix {edit.date}</b>
      <label className="f">In<input type="time" value={edit.check_in} onChange={e => setEdit({ ...edit, check_in: e.target.value })} /></label>
      <label className="f">Out<input type="time" value={edit.check_out} onChange={e => setEdit({ ...edit, check_out: e.target.value })} /></label>
      <button className="b sm" onClick={save}>Save</button><button className="b ghost sm" onClick={() => setEdit(null)}>Cancel</button>
      <span className="mute">Clear both to mark absent.</span><span className="err" role="alert">{eErr}</span></div>}
    {view === 'calendar' ? <div className="cal" role="grid" aria-label="Attendance calendar">
      {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(d => <div key={d} className="cal-h">{d}</div>)}
      {cells.map((d, i) => { const r = d ? byDate[d] : undefined; return <div key={i} className={`cal-day ${d ? `c-${r?.status || 'none'}` : 'blank'}`} role="gridcell"
        onClick={() => d && r && me.role === 'admin' && setEdit({ date: d, check_in: r.check_in || '', check_out: r.check_out || '' })}>
        {d && <><b>{+d.slice(8)}</b>{r ? <><span>{label(r.status)}</span>{r.check_in && <small className="mono">{r.check_in}–{r.check_out || '…'}</small>}</> : null}</>}</div>; })}</div>
    : <table><thead><tr><th>Date</th><th>In</th><th>Out</th><th>Status</th><th className="noprint"></th></tr></thead><tbody>
      {rows.map(r => <tr key={r.date}><td className="mono">{r.date}{r.selfie && me.role !== 'worker' ? <> · <a href={`/api/selfie?user=${uid}&date=${r.date}`} target="_blank" rel="noreferrer">selfie</a></> : null}</td><td className="mono">{r.check_in || '—'}</td><td className="mono">{r.check_out || '—'}{r.no_checkout && <span className="mute"> (no check-out)</span>}<div className="locs"><Loc l={r.in_loc} label="In" /><Loc l={r.out_loc} label="Out" /></div></td><td><Pill s={r.status} /></td>
        <td className="noprint">{me.role === 'admin' && <button className="b ghost sm" onClick={() => setEdit({ date: r.date, check_in: r.check_in || '', check_out: r.check_out || '' })}>Fix</button>}</td></tr>)}
      {!rows.length && <tr><td colSpan={5} className="mute">No days</td></tr>}</tbody></table>}
    {me.role === 'admin' && <p className="mute noprint" style={{ marginBottom: 0 }}>Click a day (or Fix) to correct a forgotten or wrong check-in / check-out.</p>}
  </div>;
}

// ---- Admin setup
function UserRow({ u, me, meta, dname, onSaved }: Omit<ViewProps, 'refreshMeta'> & { u: UserInfo; onSaved: () => void }) {
  const del = useContext(Del);
  const [f, setF] = useState({ salary: String(u.salary), shift_id: String(u.shift_id ?? ''), phone: u.phone || '', created: '' });
  const [err, setErr] = useState('');
  const dirty = +f.salary !== u.salary || (+f.shift_id || 0) !== (u.shift_id || 0) || f.phone !== (u.phone || '') || f.created;
  const save = async () => {
    try { const b: { id: number; salary: number; shift_id: number; phone: string; created?: string } = { id: u.id, salary: +f.salary, shift_id: +f.shift_id || 0, phone: f.phone }; if (f.created) b.created = f.created; await api('users/update', b); setErr(''); setF({ ...f, created: '' }); onSaved(); } catch (e) { setErr(msgOf(e)); }
  };
  return <tr><td>{u.name}<div className="mute">{u.username}</div></td><td>{u.role}</td><td>{dname(u.dept_id)}</td>
    {u.role === 'admin' ? <td colSpan={5} className="mute">—</td> : <>
      <td><input aria-label={`Salary for ${u.name}`} type="number" min="0" style={{ width: 110 }} value={f.salary} onChange={e => setF({ ...f, salary: e.target.value })} /></td>
      <td><select aria-label={`Shift for ${u.name}`} value={f.shift_id} onChange={e => setF({ ...f, shift_id: e.target.value })}><option value="">Standard</option>{meta.shifts.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></td>
      <td><input aria-label={`WhatsApp number for ${u.name}`} placeholder="919876543210" style={{ width: 140 }} value={f.phone} onChange={e => setF({ ...f, phone: e.target.value })} /></td>
      <td><input aria-label={`Joining date for ${u.name}`} type="date" title="Joining date (leave empty to keep)" value={f.created} onChange={e => setF({ ...f, created: e.target.value })} /></td>
      <td>{dirty && <button className="b sm" onClick={save}>Save</button>}<div className="err" role="alert">{err}</div></td></>}
    <td>{u.id !== me.id && <button className="icon-btn" aria-label={`Reset password for ${u.name}`} title="Reset password" onClick={async () => { const p = window.prompt(`New password for ${u.name} (6 or more characters). They will be signed out.`); if (p) try { await api('users/update', { id: u.id, password: p }); window.alert(`Password changed for ${u.name}.`); } catch (e) { window.alert(msgOf(e)); } }}><Ico d="M15 7a4 4 0 11-3.9 5L4 19v2h3v-2h2v-2h2l1.5-1.5A4 4 0 0115 7zM16 10h.01" /></button>}{u.id !== me.id && <button className="icon-btn" aria-label={`Delete ${u.name}`} title="Delete person" onClick={() => del('user', u.id, `Delete ${u.name}? Their attendance, tasks, leave and pay records are removed too. You can undo this right after.`)}><Ico d={TRASH} /></button>}</td></tr>;
}

function Setup({ me, meta, dname, refreshMeta }: ViewProps) {
  const del = useContext(Del);
  const [dbi] = useData<DbInfo>('dbinfo');
  const [st, loadSt] = useData<Record<string, string>>('settings');
  const [stErr, setStErr] = useState('');
  const saveSt = (patch: Record<string, unknown>) => async () => { try { await api('settings', patch); setStErr(''); loadSt(); } catch (e) { setStErr(msgOf(e)); } };
  const [dn, setDn] = useState(''), [dErr, setDErr] = useState('');
  const [uf, setUf] = useState({ name: '', username: '', password: '', role: 'worker', dept_id: String(meta.departments[0]?.id ?? ''), salary: '', phone: '', shift_id: '' }), [uErr, setUErr] = useState('');
  useEffect(() => { if (!meta.departments.some(d => d.id === +uf.dept_id)) setUf(f => ({ ...f, dept_id: String(meta.departments[0]?.id ?? '') })); }, [meta.departments]);
  const [sf, setSf] = useState({ name: '', start_time: '09:00', end_time: '18:00' }), [sErr, setSErr] = useState('');
  const go = (path: string, body: unknown, setErr: SetErr, after?: () => void) => async () => { try { await api(path, body); setErr(''); after?.(); await refreshMeta(); } catch (e) { setErr(msgOf(e)); } };
  const here = () => navigator.geolocation.getCurrentPosition(p => saveSt({ office_lat: p.coords.latitude.toFixed(6), office_lng: p.coords.longitude.toFixed(6) })(), e => setStErr('Could not read location: ' + e.message + '. Location needs https:// or localhost.'), { enableHighAccuracy: true, timeout: 15000 });
  const form = (keys: [key: string, label: string, type?: string, width?: number][], extra?: ReactNode) => <form className="row" key={keys.join()} onSubmit={e => { e.preventDefault(); saveSt(Object.fromEntries(new FormData(e.currentTarget)))(); }}>
    {keys.map(([k, l, type = 'number', w = 130]) => <label className="f" key={k}>{l}<input name={k} type={type} min={type === 'number' ? '0' : undefined} step="any" defaultValue={st?.[k]} key={st?.[k]} style={{ width: w }} /></label>)}
    <button className="b" style={{ alignSelf: 'flex-end' }}>Save</button>{extra}</form>;
  return <>
    {dbi && <div className="card"><div className="head"><h2>Database</h2><a className="b ghost sm" href="/api/backup">Download backup (JSON)</a></div>
      <p style={{ margin: '0 0 8px' }}><b>{dbi.engine}</b> · {dbi.size_mb} MB · {dbi.where}</p>
      <p className="mute" style={{ margin: 0 }}>Everything you enter is saved here: {Object.entries(dbi.counts).map(([k, v]) => `${v} ${k}`).join(' · ')}. Selfies and task photos are stored too (not in the backup file). To keep a second copy, download a backup regularly or copy the pgdata folder while the app is stopped.</p></div>}
    {st && <div className="card"><h2>Check-in rules</h2>
      <label className="row" style={{ marginBottom: 14 }}><input type="checkbox" style={{ minHeight: 0 }} checked={st.strict_checkin === '1'} onChange={e => saveSt({ strict_checkin: e.target.checked })()} />
        <span><b>Selfie required</b><span className="mute"> — staff take a selfie when checking in. Being at the office is proved by GPS (office location below). Location is always recorded.</span></span></label>
      <h2 style={{ marginTop: 18 }}>Office location</h2>
      <p className="mute" style={{ marginTop: 0 }}>Every check-in and check-out saves the phone's exact GPS position (any internet, mobile data is fine). If you set the office position, check-in is allowed only within the radius. Leave latitude empty to allow check-in from anywhere (location is still recorded).</p>
      {form([['office_lat', 'Office latitude', 'text', 140], ['office_lng', 'Office longitude', 'text', 140], ['office_radius', 'Radius (metres)']],
        <><button type="button" className="b ghost" style={{ alignSelf: 'flex-end' }} onClick={here}>Use my location now</button>
          {st.office_lat && <a className="b ghost" style={{ alignSelf: 'flex-end' }} href={`https://www.google.com/maps?q=${st.office_lat},${st.office_lng}`} target="_blank" rel="noreferrer">See on map</a>}
          <button type="button" className="b ghost" style={{ alignSelf: 'flex-end' }} onClick={saveSt({ office_lat: '', office_lng: '' })}>Allow anywhere</button></>)}
      <h2 style={{ marginTop: 18 }}>Attendance times</h2>
      {form([['in_from', 'Check-in from', 'time', 130], ['in_to', 'Check-in until', 'time', 130], ['out_from', 'Check-out from', 'time', 130], ['out_to', 'Check-out until', 'time', 130]])}
      <p className="mute" style={{ marginBottom: 0 }}>Full day = check in inside the first window and check out inside or after the second. Check-in later, or leaving earlier without an approved "leave early" request = half day. Time after the check-out window = overtime. People on a shift use their shift instead: shift start to +1 hour, shift end to +1 hour.</p>
      <h2 style={{ marginTop: 18 }}>Pay rules</h2>
      {form([['ot_mult', 'Overtime pay × normal hour'], ['std_hours', 'Normal hours / day'], ['leave_allowance', 'Paid leave / year (days)'], ['pf_pct', 'PF %'], ['esi_pct', 'ESI %'], ['tds_pct', 'TDS %'], ['prof_tax', 'Professional tax / month']])}
      <p className="mute" style={{ marginBottom: 0 }}>PF, ESI, TDS and professional tax start at 0. Set your company's rates (check with your accountant); they appear on payslips. Overtime counts time after the check-out window.</p>
      <div className="err" role="alert">{stErr}</div></div>}
    <div className="card"><h2>Shifts</h2><div className="row">
      <input aria-label="Shift name" placeholder="e.g. Night shift" value={sf.name} onChange={e => setSf({ ...sf, name: e.target.value })} />
      <label className="f">Start<input type="time" value={sf.start_time} onChange={e => setSf({ ...sf, start_time: e.target.value })} /></label>
      <label className="f">End<input type="time" value={sf.end_time} onChange={e => setSf({ ...sf, end_time: e.target.value })} /></label>
      <button className="b" style={{ alignSelf: 'flex-end' }} onClick={go('shifts', sf, setSErr, () => setSf({ ...sf, name: '' }))}>Add shift</button></div>
      <div className="err" role="alert">{sErr}</div>
      {meta.shifts.length ? <table><tbody>{meta.shifts.map(s => <tr key={s.id}><td>{s.name}</td><td className="mono">{s.start_time} – {s.end_time}{s.end_time <= s.start_time ? ' (ends next day)' : ''}</td>
        <td><button className="icon-btn" aria-label={`Delete shift ${s.name}`} title="Delete" onClick={() => del('shift', s.id)}><Ico d={TRASH} /></button></td></tr>)}</tbody></table> : <p className="mute" style={{ marginBottom: 0 }}>No shifts: everyone uses the attendance times above. A shift gives its people their own windows (start to +1 h, end to +1 h). Night shifts that end after midnight are handled.</p>}</div>
    <div className="card"><h2>Departments</h2><div className="row">
      <input aria-label="New department" placeholder="New department" value={dn} onChange={e => setDn(e.target.value)} />
      <button className="b" onClick={go('departments', { name: dn }, setDErr, () => setDn(''))}>Add</button></div>
      <div className="chips">{meta.departments.map(d => <span className="chip" key={d.id}>{d.name}<button aria-label={`Delete department ${d.name}`} title="Delete department" onClick={() => del('department', d.id)}>×</button></span>)}{!meta.departments.length && <span className="mute">None yet — add one first</span>}</div><div className="err" role="alert">{dErr}</div></div>
    <div className="card"><h2>Add user</h2><form className="fields" onSubmit={e => { e.preventDefault(); go('users', uf, setUErr, () => setUf({ ...uf, name: '', username: '', password: '', salary: '', phone: '' }))(); }}>
      <label className="f">Full name<input required value={uf.name} onChange={e => setUf({ ...uf, name: e.target.value })} /></label>
      <label className="f">Username<input required autoComplete="off" placeholder="used to sign in" value={uf.username} onChange={e => setUf({ ...uf, username: e.target.value })} /></label>
      <label className="f">Password<input required type="password" minLength={6} autoComplete="new-password" placeholder="6 or more characters" value={uf.password} onChange={e => setUf({ ...uf, password: e.target.value })} /></label>
      <label className="f">Role<select value={uf.role} onChange={e => setUf({ ...uf, role: e.target.value })}><option value="worker">Worker</option><option value="manager">Manager</option><option value="admin">Admin</option></select></label>
      {uf.role !== 'admin' && <label className="f">Department<select required disabled={!meta.departments.length} value={uf.dept_id} onChange={e => setUf({ ...uf, dept_id: e.target.value })}>
        <option value="">{meta.departments.length ? 'Choose…' : 'None yet'}</option>{meta.departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>}
      {uf.role !== 'admin' && <label className="f">Shift<select value={uf.shift_id} onChange={e => setUf({ ...uf, shift_id: e.target.value })}><option value="">Standard times</option>{meta.shifts.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>}
      {uf.role !== 'admin' && <label className="f">Monthly salary<input type="number" min="0" placeholder="0" value={uf.salary} onChange={e => setUf({ ...uf, salary: e.target.value })} /></label>}
      <label className="f">WhatsApp number<input type="tel" placeholder="919876543210" value={uf.phone} onChange={e => setUf({ ...uf, phone: e.target.value })} /></label>
      <button className="b" disabled={uf.role !== 'admin' && !meta.departments.length}>Add user</button></form>
      {uf.role !== 'admin' && !meta.departments.length && <p className="note-warn">Add a department first (in the Departments box above). Every worker and manager belongs to one.</p>}
      <div className="err" role="alert">{uErr}</div></div>
    <div className="card"><h2>People</h2><table><thead><tr><th>Name</th><th>Role</th><th>Dept</th><th>Monthly salary</th><th>Shift</th><th>WhatsApp</th><th>Joined</th><th></th><th></th></tr></thead><tbody>
      {meta.users.map(u => <UserRow key={u.id + ':' + u.salary + ':' + u.shift_id + ':' + u.phone} u={u} me={me} meta={meta} dname={dname} onSaved={refreshMeta} />)}</tbody></table></div>
  </>;
}

// ---- Leave
function Leave({ me, dname }: ViewProps) {
  const [d, load] = useData<Leaves>('leaves');
  const next = () => { const x = new Date(); do { x.setDate(x.getDate() + 1); } while (x.getDay() === 0); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
  const [f, setF] = useState({ from_date: next(), to_date: next(), type: 'paid', reason: '' }), [err, setErr] = useState('');
  if (!d) return null;
  const act = (path: string, body: unknown) => async () => { try { await api(path, body); setErr(''); load(); } catch (e) { setErr(msgOf(e)); } };
  const mineRows = d.rows.filter(r => r.user_id === me.id), others = d.rows.filter(r => r.user_id !== me.id);
  const table = (rows: Leaves['rows'], decide: boolean) => rows.length ? <table><thead><tr><th>Person</th><th>Dates</th><th>Days</th><th>Type</th><th>Reason</th><th>Status</th><th></th></tr></thead><tbody>
    {rows.map(r => <tr key={r.id}><td>{r.person}{decide && <div className="mute">{r.used} paid days used</div>}</td><td className="mono">{r.from_date} → {r.to_date}</td><td>{r.days}</td><td>{r.type}</td><td>{r.reason}</td>
      <td><span className={`pill ${r.status === 'approved' ? 'done' : r.status === 'pending' ? 'submitted' : 'not_done'}`}>{r.status}</span></td>
      <td><div className="row">{decide && r.status === 'pending' && <><button className="b ok sm" onClick={act('leaves/decide', { id: r.id, approve: true })}>Approve</button><button className="b bad sm" onClick={act('leaves/decide', { id: r.id, approve: false })}>Reject</button></>}
        {!decide && r.status === 'pending' && <button className="b ghost sm" onClick={act('leaves/cancel', { id: r.id })}>Cancel</button>}</div></td></tr>)}</tbody></table> : <div className="empty">Nothing here</div>;
  return <>
    {me.role !== 'admin' && <div className="card"><h2>Ask for leave <span className="mute">· {d.left} of {d.allowance} paid days left this year</span></h2><div className="row">
      <label className="f">From<input type="date" value={f.from_date} onChange={e => setF({ ...f, from_date: e.target.value })} /></label>
      <label className="f">To<input type="date" value={f.to_date} onChange={e => setF({ ...f, to_date: e.target.value })} /></label>
      <label className="f">Type<select value={f.type} onChange={e => setF({ ...f, type: e.target.value })}><option value="paid">Paid</option><option value="unpaid">Unpaid</option></select></label>
      <label className="f" style={{ flex: 1, minWidth: 180 }}>Reason<input value={f.reason} onChange={e => setF({ ...f, reason: e.target.value })} /></label>
      <button className="b" style={{ alignSelf: 'flex-end' }} onClick={act('leaves', f)}>Send request</button></div>
      <p className="mute" style={{ marginBottom: 0 }}>Sundays inside the dates are not counted. Paid leave is paid in salary. Unpaid leave counts as absent.</p><div className="err" role="alert">{err}</div></div>}
    {me.role !== 'worker' && <div className="card"><h2>Requests to decide</h2>{table(others, true)}</div>}
    {me.role !== 'admin' && <div className="card"><h2>My requests</h2>{table(mineRows, false)}</div>}
  </>;
}

// ---- Performance (attendance + tasks, ranked per department)
function Performance({ dname }: ViewProps) {
  const [d] = useData<PerformanceData>('performance');
  if (!d) return null;
  const bar = (v: number | null) => v === null ? <span className="mute">—</span> : <div className="row" style={{ flexWrap: 'nowrap' }}><div className="bar" style={{ width: 80 }}><i style={{ width: v + '%' }} /></div><span className="mono">{v}</span></div>;
  return <div className="card"><div className="head"><h2>Last 30 days ({d.from} → {d.to})</h2></div>
    <table><thead><tr><th className="n">#</th><th>Name</th><th>Dept</th><th>Attendance</th><th>Tasks done</th><th>Score</th></tr></thead><tbody>
      {d.rows.map(r => <tr key={r.id}><td className="n mono">{r.rank ?? '—'}</td><td>{r.name}</td><td>{dname(r.dept_id)}</td><td>{bar(r.att)}</td>
        <td>{r.task_total ? `${r.task_done}/${r.task_total}` : <span className="mute">no tasks due</span>}</td><td><b className="mono">{r.score ?? '—'}</b></td></tr>)}
      {!d.rows.length && <tr><td colSpan={6} className="mute">No staff yet</td></tr>}</tbody></table>
    <p className="mute" style={{ marginBottom: 0 }}>Score out of 100 = average of attendance (payable days ÷ working days) and tasks finished (done ÷ due in the period). Rank is within the department.</p></div>;
}

// ---- Payslip (print = save as PDF) + advances & deductions (admin)
function Payslip({ me, meta }: ViewProps) {
  const del = useContext(Del);
  const admin = me.role === 'admin';
  const people = admin ? meta.users.filter(u => u.role !== 'admin') : [{ id: me.id, name: me.name }];
  const [uid, setUid] = useState(people[0]?.id), [month, setMonth] = useState(todayStr().slice(0, 7));
  const [p, loadP] = useData<PayslipData>(uid ? `payslip?user=${uid}&month=${month}` : null);
  const [adj, loadAdj] = useData<Adjustment[]>(admin ? 'adjustments' : null);
  const nextMonth = () => { const d = new Date(); d.setMonth(d.getMonth() + 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
  const [af, setAf] = useState({ user_id: '', month: nextMonth(), amount: '', kind: 'advance', note: '' }), [aErr, setAErr] = useState('');
  if (!uid) return <div className="card mute">No staff yet</div>;
  const addAdj = async () => { try { await api('adjustments', { ...af, user_id: +af.user_id || uid, amount: +af.amount }); setAf({ ...af, amount: '', note: '' }); setAErr(''); loadAdj(); loadP(); } catch (e) { setAErr(msgOf(e)); } };
  const row = (k: string, v: number, neg = false) => <tr><td>{k}</td><td className="n mono">{neg && v ? '− ' : ''}{money(v)}</td></tr>;
  return <>
    <div className="card noprint"><div className="row">
      {admin && <select aria-label="Person" value={uid} onChange={e => setUid(+e.target.value)}>{people.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select>}
      <input type="month" aria-label="Month" value={month} onChange={e => e.target.value && setMonth(e.target.value)} />
      <button className="b" onClick={() => window.print()}>Print / save PDF</button></div></div>
    {p && <div className="card slip"><div className="head"><h2>Payslip — {p.month}</h2><span className="mute">{p.name} · {p.dept ? p.dept + ' · ' : ''}{p.role}</span></div>
      <table><tbody>
        <tr><td>Working days in month</td><td className="n mono">{p.monthWork}</td></tr>
        <tr><td>Present</td><td className="n mono">{p.present}</td></tr>
        <tr><td>Half days</td><td className="n mono">{p.half}</td></tr><tr><td>Paid leave</td><td className="n mono">{p.leave}</td></tr><tr><td>Absent</td><td className="n mono">{p.absent}</td></tr>
        <tr><td><b>Payable days</b></td><td className="n mono"><b>{p.payable}</b></td></tr>
        {row('Monthly salary', p.salary)}{row('Pay for payable days', p.base)}{row(`Overtime (${p.ot_hours} h)`, p.ot_pay)}
        <tr><td><b>Gross pay</b></td><td className="n mono"><b>{money(p.gross)}</b></td></tr>
        {row('PF', p.pf, true)}{row('ESI', p.esi, true)}{row('TDS', p.tds, true)}{row('Professional tax', p.pt, true)}
        {p.adj.map(a => <tr key={a.id}><td>{a.kind === 'advance' ? 'Advance recovered' : 'Deduction'}{a.note ? ` — ${a.note}` : ''}</td><td className="n mono">− {money(a.amount)}</td></tr>)}</tbody>
        <tfoot><tr><td>Net pay</td><td className="n mono">{money(p.net)}</td></tr></tfoot></table>
      {p.partial && <p className="mute" style={{ marginBottom: 0 }}>Month still in progress: counted up to today.</p>}</div>}
    {admin && <div className="card noprint"><h2>Advances &amp; deductions</h2>
      <div className="row"><select aria-label="Person" value={af.user_id || uid} onChange={e => setAf({ ...af, user_id: e.target.value })}>{people.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
        <select aria-label="Type" value={af.kind} onChange={e => setAf({ ...af, kind: e.target.value })}><option value="advance">Salary advance</option><option value="deduction">Deduction</option></select>
        <input aria-label="Amount" type="number" min="0" placeholder="Amount" style={{ width: 120 }} value={af.amount} onChange={e => setAf({ ...af, amount: e.target.value })} />
        <label className="f">Deduct in<input type="month" value={af.month} onChange={e => setAf({ ...af, month: e.target.value })} /></label>
        <input aria-label="Note" placeholder="Note" value={af.note} onChange={e => setAf({ ...af, note: e.target.value })} />
        <button className="b" onClick={addAdj}>Record</button></div><div className="err" role="alert">{aErr}</div>
      {adj && adj.length > 0 && <table><thead><tr><th>Person</th><th>Type</th><th>Deduct in</th><th className="n">Amount</th><th>Note</th><th></th></tr></thead><tbody>
        {adj.map(a => <tr key={a.id}><td>{a.person}</td><td>{a.kind}</td><td className="mono">{a.month}</td><td className="n mono">{money(a.amount)}</td><td>{a.note}</td>
          <td><button className="icon-btn" aria-label={'Delete this entry'} title="Delete" onClick={() => del('adjustment', a.id)}><Ico d={TRASH} /></button></td></tr>)}</tbody></table>}</div>}
  </>;
}
