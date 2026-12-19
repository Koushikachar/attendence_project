'use client';
import {ProposalQueue,PriorityBadge,PriorityField,SendOutput,levels} from './WorkReview';
import {Resources,ResourceAdmin} from './Resources';
import {AdminDesk,groups,names,paths} from './AdminDesk';
import {Modal,Assignment,Reports,type Fields} from './DeskForms';
import { useState, useEffect, useCallback, createContext, useContext, useRef } from 'react';
import type { ChangeEvent, ComponentType, CSSProperties, FormEvent, ReactNode } from 'react';
import type { Adjustment, DayRow, DbInfo, Goal, ItemKind, Leaves, Me, Meta, Notice, Notifications, Overview as OverviewData, Payslip as PayslipData, Performance as PerformanceData, Period, Place, Recurring, Report as ReportData, Summary, Task, TaskStatus, TodayRow, Trashed, UserInfo } from '../lib/types';

/** What every screen gets from App. */
interface ViewProps { me: Me; meta: Meta; dname: (id: number | null) => string; refreshMeta: () => Promise<void> }
type SetErr = (message: string) => void;

// del(kind, id, confirmText?) — deletes with undo; provided by App.
const Del = createContext<(kind: ItemKind, id: number, warn?: string) => void>(() => {});

import {api,useData,msgOf} from './client';
const idPrefix=(role:string)=>role==='manager'?'D2H-MGR-':role==='hr'?'D2H-HR-':'D2H-';
const roleLabel = (role: Me['role'], hr = false) =>
  hr ? 'HR & Finance' : ({ admin: 'Administrator', manager: 'Manager', worker: 'Employee' })[role];

const PRIO: Record<string,string> = levels;
const label = (s: string) => ({ not_done: 'Changes requested', done: 'Completed', submitted: 'Pending review' } as Record<string,string>)[s] || PRIO[s] || String(s).replace('_', ' ');
const Pill = ({ s }: { s: string }) => <span className={`pill ${s}`}>{label(s)}</span>;
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const money = (n?: number) => Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 0 });
type Cell = string | number | undefined;
const csv = (name: string, head: Cell[], rows: Cell[][]) => {
  const q = (v: Cell) => `"${typeof v === "string" && /^[\s]*[=+@-]/.test(v) ? "'" : ""}${String(v ?? '').replace(/"/g, '""')}"`;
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
  // Compact layouts show table rows as cards; each cell needs its column name (CSS prints data-label).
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
  useEffect(() => { if (!me) return; const i = setInterval(() => api<Me>('me').then(m=>{if(m.role!==me.role||m.hr!==me.hr||m.remote!==me.remote||m.department!==me.department||JSON.stringify(m.config)!==JSON.stringify(me.config)){setMe(m);void refreshMeta()}}).catch(e => e.status === 401 && setMe(null)), 60000); return () => clearInterval(i); }, [me]); // heartbeat = online
  const refreshMeta = async () => {setMeta(await api<Meta>('meta'));setMe(await api<Me>('me'))};

  if (me === undefined) return <div className="startup" role="status">Opening Employee Management System…</div>;
  if (me === null) return <Login onDone={boot} />;

  const tabs = me.role === 'worker' ? ['Today', 'My tasks', 'Leave', 'My report', 'Payslip', 'History']
    : me.role === 'manager' ? ['Dashboard', 'Today', 'Goals & tasks', 'Leave', 'Performance', 'Report', 'History']
    : ['Dashboard', 'Today', 'Goals & tasks', 'Leave', 'Performance', 'Report', 'Payslip', 'History', 'Setup'];
  tabs.push('Register');
  tabs.splice(2,0,'Projects');
  if(me.marketing) tabs.splice(me.role==='admin'?4:1,0,'Content calendar');
  if(me.finance) tabs.splice(2,0,'Employees','Accounts & GST');
  if(me.role==='manager') tabs.push('Payslip');
  if(me.technology) tabs.unshift('Tech overview');
  if(me.role==='worker'){
    const primary=['Dashboard','Today','Projects','My tasks'];
    tabs.splice(0,tabs.length,...primary,...tabs.filter(t=>!primary.includes(t)));
  }
  const isAdmin=me.role==='admin';
  if(isAdmin) tabs.splice(0,tabs.length,...Object.values(groups).flat());
  else tabs.push('Daily reports');
  const cur = tab && (tab === 'Account' || (isAdmin&&tab==='Goals & tasks') || tabs.includes(tab)) ? tab : tabs[0];
  const dname = (id: number | null) => meta.departments.find(d => d.id === id)?.name || '';
  const ctx: ViewProps = { me, meta, dname, refreshMeta };
  const after = async (text: string, h: DeleteHistory, btn: 'Undo' | 'Redo') => { setHist(h); await refreshMeta(); window.dispatchEvent(new Event("work-update")); setRev(r => r + 1); setToast({ text, btn, at: Date.now() }); };
  const del = async (kind: ItemKind, id: number, warn = 'Delete this '+kind+'?') => {
    if (warn && !window.confirm(warn)) return;
    try { const r = await api<Trashed>('delete', { kind, id }); await after(`Deleted ${r.label}`, { undo: [...hist.undo, r], redo: [] }, 'Undo'); }
    catch (e) { setToast({ text: msgOf(e), at: Date.now() }); }
  };
  const undo = async () => { const r = hist.undo.at(-1); if (!r) return;
    try { await api('undo', { trash_id: r.trash_id }); await after(`Restored ${r.label}`, { undo: hist.undo.slice(0, -1), redo: [...hist.redo, r] }, 'Redo'); } catch (e) { setToast({ text: msgOf(e), at: Date.now() }); } };
  const redo = async () => { const r = hist.redo.at(-1); if (!r) return;
    try { await api('redo', { trash_id: r.trash_id }); await after(`Deleted ${r.label} again`, { undo: [...hist.undo, r], redo: hist.redo.slice(0, -1) }, 'Undo'); } catch (e) { setToast({ text: msgOf(e), at: Date.now() }); } };
  keys.current = { undo, redo };
  const views: Record<string, ComponentType<ViewProps>> = { "Daily reports":Reports, "Tech overview":TechOverview, Register, Projects, Employees, "Content calendar":Calendar, "Accounts & GST":Ledger, Dashboard, Today, 'Goals & tasks': Work, 'My tasks': Work, Report, 'My report': Report, History, Setup, Leave, Performance, Payslip, Account };
  const View = views[cur];

  const icon: Record<string, string> = { Dashboard: 'M3 3h7v9H3zM14 3h7v5h-7zM14 12h7v9h-7zM3 16h7v5H3z', Today: 'M12 7v5l3 2M21 12a9 9 0 11-18 0 9 9 0 0118 0z',
    'Goals & tasks': 'M9 11l3 3 8-8M20 12v7a2 2 0 01-2 2H6a2 2 0 01-2-2V7a2 2 0 012-2h9', 'My tasks': 'M9 11l3 3 8-8M20 12v7a2 2 0 01-2 2H6a2 2 0 01-2-2V7a2 2 0 012-2h9',
    Report: 'M4 20V10M10 20V4M16 20v-7M22 20H2', 'My report': 'M4 20V10M10 20V4M16 20v-7M22 20H2', History: 'M8 2v4M16 2v4M3 9h18M5 4h14a2 2 0 012 2v13a2 2 0 01-2 2H5a2 2 0 01-2-2V6a2 2 0 012-2z',
    Setup: 'M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M14 4v4M8 10v4M16 16v4',
    Leave: 'M3 21h18M5 21V8l7-5 7 5v13M9 21v-6h6v6', Performance: 'M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z',
    Payslip: 'M6 2h9l5 5v15H6zM14 2v6h6M9 13h8M9 17h8' };
  icon['Tech overview']='M7 6l-5 6 5 6M17 6l5 6-5 6M14 3l-4 18';
  icon.Register='M4 3h16v18H4zM4 9h16M4 15h16M10 3v18';
  icon.Projects='M2 6a2 2 0 012-2h6l2 3h8a2 2 0 012 2v9a2 2 0 01-2 2H4a2 2 0 01-2-2z';
  icon.Employees='M16 21v-2a4 4 0 00-4-4H6a4 4 0 00-4 4v2M13 7a4 4 0 11-8 0 4 4 0 018 0M17 4a4 4 0 010 7.5M22 21v-2a4 4 0 00-3-4';
  icon['Content calendar']=icon.History;
  icon['Accounts & GST']='M5 4h14M5 9h14M8 4a5 5 0 010 10H5l9 7';
  Object.assign(icon,paths);
  const navBtn = (t: string) => <button key={t} className={t === cur ? 'on' : ''} aria-current={t === cur ? 'page' : undefined} onClick={() => { setTab(t); setMore(false); window.scrollTo(0, 0); }}><Ico d={icon[t]} />{isAdmin?names[t]||t:t}</button>;
  const renderView=me.role==='worker'&&cur==='Dashboard'?<EmployeeDashboard me={me} go={setTab}/>:View?<View key={cur+':'+rev} {...ctx}/>:null;
  const openPage=(p:string)=>{setTab(p);setMore(false);window.scrollTo(0,0)};
  return <div className={isAdmin?'shell adminShell':'shell'}>
    <aside className="side">
      <div className="brand"><span className="mark"><Ico d="M5 12l4 4 10-10" /></span><span className="systemName">Employee Management System</span></div>
      <nav aria-label="Sections" className={more ? 'open' : ''}>
        {isAdmin&&<div className="deskGroups">{Object.entries(groups).map(([label,items])=><section key={label}><h3>{label}</h3>{items.map(navBtn)}</section>)}</div>}
        {tabs.slice(0, 4).map(navBtn)}
        <button className={`more ${tabs.indexOf(cur) > 3 ? 'on' : ''}`} aria-expanded={more} onClick={() => setMore(!more)}><Ico d="M5 12h.01M12 12h.01M19 12h.01" />More</button>
        {tabs.slice(4).map(navBtn)}</nav>
      {more && <div className="scrim" onClick={() => setMore(false)} />}
      <div className="me"><button className="who" title="My account" aria-label="My account" onClick={() => setTab('Account')}><span className="avatar" aria-hidden="true" style={{ '--av': `hsl(${[...me.name].reduce((a, ch) => a + ch.charCodeAt(0) * 7, 0) % 360} 62% 46%)` } as CSSProperties}>{me.name.slice(0, 1).toUpperCase()}</span><div><b>{me.name}</b><span>{roleLabel(me.role, me.hr)}</span></div></button>
        <button aria-label="Sign out" title="Sign out" onClick={async () => { await api('logout', {}); setTab(null); setMe(null); }}><Ico d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4M16 17l5-5-5-5M21 12H9" /></button></div>
    </aside>
    <main className="content" ref={main}>
      {isAdmin?<Del.Provider value={del}><ResourceAdmin.Provider value={true}><AdminDesk me={me} meta={meta} page={cur} go={openPage}
        remove={id=>del('plan',id,'Delete this project? Linked goals will be kept.')}
        table={(rows,reload)=><TaskTable list={rows} review onChange={reload}/>}
        tools={<><div className="undo noprint">{!!hist.undo.length&&<button className="b ghost sm" onClick={undo}>Undo</button>}{!!hist.redo.length&&<button className="b ghost sm" onClick={redo}>Redo</button>}</div><Bell/></>}>
        {renderView}</AdminDesk></ResourceAdmin.Provider></Del.Provider>:<>
      <div className="top"><h1>{cur==='Dashboard'?(me.role==='worker'?'My dashboard':me.hr?'HR & Finance dashboard':me.role==='admin'?'Administrator dashboard':'Team dashboard'):cur}</h1><time>{new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}</time>
        {(me.role !== 'worker'||me.marketing) && <div className="undo noprint"><button className="b ghost sm" disabled={!hist.undo.length} onClick={undo} title="Undo (Ctrl+Z)" aria-label="Undo"><Ico d="M9 14L4 9l5-5M4 9h10.5a5.5 5.5 0 010 11H11" /></button>
          <button className="b ghost sm" disabled={!hist.redo.length} onClick={redo} title="Redo (Ctrl+Y)" aria-label="Redo"><Ico d="M15 14l5-5-5-5M20 9H9.5a5.5 5.5 0 000 11H13" /></button></div>}<Bell /></div>
      <Del.Provider value={del}>{renderView}</Del.Provider></>}
      {toast && <div className="toast noprint" role="status"><span>{toast.text}</span>{toast.btn && <button className="b sm" onClick={toast.btn === 'Undo' ? undo : redo}>{toast.btn}</button>}
        <button className="x" aria-label="Close" onClick={() => setToast(null)}>×</button></div>}
    </main>
  </div>;
}

const TRASH = 'M4 7h16M10 11v6M14 11v6M5 7l1 13a2 2 0 002 2h8a2 2 0 002-2l1-13M9 7V4h6v3';
const Ico = ({ d }: { d: string }) => <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d={d} /></svg>;

function Login({ onDone }: { onDone: () => void }) {
  const [u, setU] = useState(''), [p, setP] = useState(''), [err, setErr] = useState('');
  const [visible,show]=useState(false), [busy,setBusy]=useState(false);
  const go = async (e: FormEvent) => { e.preventDefault(); setBusy(true); try { await api('login', { username: u, password: p }); onDone(); } catch (x) { setErr(msgOf(x)); setBusy(false); } };
  return <div className="auth">
    <section className="auth-art">
      <div className="brand" style={{ padding: 0 }}><span className="mark"><Ico d="M5 12l4 4 10-10" /></span><span className="systemName">Employee Management System</span></div>
      <div className="welcome"><h2>One team.<br/>One workspace.</h2>
        <p>Attendance, projects and goals in one place.</p></div>
    </section>
    <section className="auth-form"><form onSubmit={go}>
      <header><h1>Welcome back</h1><p className="mute">Sign in with your employee ID and password.</p></header>
      <label className="field">Employee ID<span><Ico d="M20 21v-2a5 5 0 00-5-5H9a5 5 0 00-5 5v2M16 7a4 4 0 11-8 0 4 4 0 018 0"/><input placeholder="Enter your employee ID" autoComplete="username" required value={u} onChange={e=>setU(e.target.value)}/></span></label>
      <div className="field"><label htmlFor="password">Password</label><span><Ico d="M5 10h14v11H5zM8 10V7a4 4 0 018 0v3M12 15v2"/><input id="password" placeholder="Enter your password" type={visible?'text':'password'} autoComplete="current-password" required value={p} onChange={e=>setP(e.target.value)}/>
      <button type="button" aria-label={visible?'Hide password':'Show password'} onClick={()=>show(!visible)}><Ico d={visible?'M3 3l18 18M2 12Q12 -3 22 12Q12 27 2 12':'M2 12Q12 -3 22 12Q12 27 2 12M15 12a3 3 0 11-6 0 3 3 0 016 0'}/></button></span></div>
      <button className="b enter" disabled={busy}>{busy?'Signing in…':'Sign in'}<Ico d="M4 12h16m-6-6 6 6-6 6"/></button>
      {err&&<div className="err" role="alert">{err}</div>}
      <small>Need access? Contact your HR team or admin.</small>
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
  const sound=useRef<AudioContext|null>(null);
  const latest=useRef<number|null>(null);
  const [muted,mute]=useState(false);
  const [notice,setNotice]=useState('');
  function play(){
    const ctx=sound.current;
    if(!ctx||ctx.state!=='running')return;
    for(const [offset,note] of [[0,660],[.13,880]]){
      const osc=ctx.createOscillator(),gain=ctx.createGain(),start=ctx.currentTime+offset;
      osc.frequency.value=note;
      gain.gain.setValueAtTime(.001,start);
      gain.gain.exponentialRampToValueAtTime(.13,start+.018);
      gain.gain.exponentialRampToValueAtTime(.001,start+.36);
      osc.connect(gain).connect(ctx.destination);
      osc.start(start);osc.stop(start+.37);
    }
  }
  useEffect(()=>{
    mute(localStorage.getItem('quiet')==='yes');
    const unlock=()=>{
      if(!window.AudioContext)return;
      sound.current??=new AudioContext();
      if(sound.current.state==='suspended')void sound.current.resume();
    };
    document.addEventListener('pointerdown',unlock);
    document.addEventListener('keydown',unlock);
    const timer=setInterval(load,6000);
    window.addEventListener('focus',load);
    return ()=>{clearInterval(timer);window.removeEventListener('focus',load);document.removeEventListener('pointerdown',unlock);document.removeEventListener('keydown',unlock);void sound.current?.close();sound.current=null};
  },[load]);
  useEffect(()=>{
    if(!d)return;
    const first=d.rows[0];
    if(first&&!first.is_read&&latest.current!==null&&first.id>latest.current){
      if(!muted)play();
      setNotice(first.text);
      window.dispatchEvent(new Event('work-update'));
      if(open)void api('notifications/read',{}).then(load);
    }
    latest.current=Math.max(latest.current||0,first?.id||0);
  },[d,muted,open,load]);
  useEffect(()=>{if(!notice)return;const id=setTimeout(()=>setNotice(''),6000);return ()=>clearTimeout(id)},[notice]);

  const toggle = async () => { const o = !open;setNotice(''); setOpen(o); if (o && d?.unread) await api('notifications/read', {}); if (!o) load(); };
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
    {notice&&!open&&<div role="status" className="soundNote">{notice}</div>}
    {open && <div className="bell-panel" role="region" aria-label="Notifications">
      <button className="b ghost sm" onClick={()=>{localStorage.setItem('quiet',muted?'no':'yes');mute(!muted);if(muted)play()}}>{muted?'Enable sound':'Mute sound'}</button>
      {d?.rows.length ? d.rows.map(n => <div key={n.id} className={`note ${n.is_read ? '' : 'new'}`}><button className="icon-btn remove" aria-label="Delete notification" onClick={async()=>{await api("delete",{kind:"notification",id:n.id});await load()}}><Ico d={TRASH}/></button>{n.text}<div className="mute">{new Date(n.ts).toLocaleString()}</div></div>) : <div className="empty">No notifications yet</div>}</div>}
  </div>;
}

// ---- my account: change password
function Account({ me }: ViewProps) {
  const [f, setF] = useState({ old: '', password: '', again: '' }), [msg, setMsg] = useState<{ bad?: boolean; text: string } | null>(null);
  const save = async (e: FormEvent) => { e.preventDefault();
    if (f.password !== f.again) return setMsg({ bad: true, text: 'The two new passwords are different.' });
    try { await api('password', { old: f.old, password: f.password }); setF({ old: '', password: '', again: '' }); setMsg({ text: 'Password changed. Other devices were signed out.' }); } catch (x) { setMsg({ bad: true, text: msgOf(x) }); } };
  const field = (k: keyof typeof f, l: string, auto: string) => <label className="f">{l}<input type="password" required minLength={k === 'old' ? 1 : 15} maxLength={k==='old'?undefined:128} autoComplete={auto} value={f[k]} onChange={e => setF({ ...f, [k]: e.target.value })} /></label>;
  return <div className="card slip"><h2>Change password</h2><p className="mute" style={{ marginTop: 0 }}>Signed in as <b>{me.username}</b> ({roleLabel(me.role, me.hr)}).</p>
    <form className="fields" onSubmit={save}>{field('old', 'Current password', 'current-password')}{field('password', 'New password (15–128 characters)', 'new-password')}{field('again', 'New password again', 'new-password')}<button className="b">Change password</button></form>
    <button type="button" className="b ghost sm" style={{marginTop:16}} onClick={async()=>{
      try{await api('sessions/revoke',{});setMsg({bad:false,text:'All other sessions signed out.'})}
      catch(e){setMsg({bad:true,text:msgOf(e)})}
    }}>Sign out other devices</button>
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
      {canPost && (me.role==="admin"||n.created_by===me.id) && <button className="icon-btn" aria-label="Delete notice" title="Delete" onClick={() => del('notice', n.id)}><Ico d={TRASH} /></button>}</div>)}
    {!list.length && <div className="empty">No notices</div>}
    {canPost && <div className="row" style={{ marginTop: 12 }}><input aria-label="New notice" placeholder="Post a notice for everyone" style={{ flex: 1, minWidth: 200 }} value={text} onChange={e => setText(e.target.value)} />
      <label className="row"><input type="checkbox" checked={pin} onChange={e => setPin(e.target.checked)} style={{ minHeight: 0 }} />Pin</label><button className="b sm" onClick={post}>Post</button></div>}
    <div className="err" role="alert">{err}</div></div>;
}

function RemoveSelfie({uid,date,name,reload}:{uid:number;date:string;name:string;reload:()=>Promise<void>}){
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  async function remove(){
    if(!window.confirm('Permanently remove the selfie for '+name+' on '+date+'? Attendance and location records will be kept.'))return;
    setBusy(true);
    setError('');
    try{
      await api('selfie/remove',{user_id:uid,date});
      await reload();
    }catch(e){setError(msgOf(e))}
    finally{setBusy(false)}
  }
  return <div className="noprint">
    <button type="button" className="b ghost sm" disabled={busy} onClick={remove} aria-label={'Remove selfie for '+name+' on '+date}>{busy?'Removing…':'Remove selfie'}</button>
    {error&&<div role="alert" className="err">{error}</div>}
  </div>
}

function EmployeeDashboard({me,go}:{me:Me;go:(tab:string)=>void}){
  const [plans,,projectError]=useData<Plan[]>('plans');
  const [goals,,goalError]=useData<Goal[]>('goals');
  const [tasks,,taskError]=useData<Task[]>('tasks');
  const [attendance]=useData<TodayRow[]>('today');
  const [section,select]=useState('Tasks');
  const [showDone,toggle]=useState(false);
  const error=taskError||goalError||projectError;
  if(error)return <div role="alert" className="card err">{error}</div>;
  if(!tasks||!goals||!plans)return <div role="status" className="card">Loading your work…</div>;
  const projects=plans.filter(p=>p.kind==='project'&&!p.finished);
  const active=goals.filter(g=>!g.total||g.done<g.total);
  const open=tasks.filter(t=>t.status==='open'||t.status==='not_done');
  const submitted=tasks.filter(t=>t.status==='submitted');
  const mine=attendance?.find(r=>r.id===me.id);
  const today=todayStr();
  const due=open.filter(t=>t.due===today).length;
  const late=open.filter(t=>t.due&&t.due<today).length;
  const sections=[
    {name:'Projects',count:projects.length,detail:'Active projects',path:'M3 19V5h6l2 3h10v11H3Z'},
    {name:'Goals',count:active.length,detail:'In progress',path:'M21 12a9 9 0 11-18 0 9 9 0 0118 0M16 12a4 4 0 11-8 0 4 4 0 018 0M12 12 21 3'},
    {name:'Tasks',count:open.length,detail:due+' due today · '+late+' overdue',path:'M9 11l3 3 8-8M20 12v7a2 2 0 01-2 2H6a2 2 0 01-2-2V7a2 2 0 012-2h9'}
  ];
  return <div className="employeeHome">
    <header className="employeeWelcome">
      <div><small>{me.department||'Employee'} · {me.remote?'Work from home':'Office'}</small>
        <h2>Welcome, {me.name.split(' ')[0]}</h2>
        <span>{open.length?open.length+' open '+(open.length===1?'task':'tasks'):'No open tasks'} · {submitted.length} awaiting review</span>
      </div>
      <button className="b" onClick={()=>go('Today')}>{!mine||mine.check_out||mine.status==='leave'?'Attendance':mine.check_in?'Check out':'Check in'} →</button>
    </header>
    <nav className="employeeStats" aria-label="Work summary">
      {sections.map(s=><button key={s.name} aria-pressed={section===s.name} onClick={()=>select(s.name)}>
        <span><Ico d={s.path}/>{s.name}</span><strong>{s.count}</strong><small>{s.detail}</small>
      </button>)}
    </nav>
    <section className="card employeeList">
      <button className="addResources" onClick={()=>go('My tasks')}>+ Propose a goal or task</button>
      <div className="head"><h2>{section==='Tasks'?'My tasks':section==='Goals'?'Goals in progress':'Active projects'}</h2>
        <button className="b ghost sm" onClick={()=>go(section==='Projects'?'Projects':'My tasks')}>View all →</button></div>
      {section==='Projects'&&(projects.length?projects.map(p=><article key={p.id}><b>{p.title}</b>
        <div className="mute">{[p.company,p.names.join(', '),p.due&&'Due '+p.due].filter(Boolean).join(' · ')}</div>
        {p.instructions&&<p className="assignmentNote">{p.instructions}</p>}
        <div className="projectCompletion"><progress aria-label={p.title} value={p.task_done} max={p.task_total||1}/>{p.task_done}/{p.task_total} tasks complete</div></article>):<p>No active projects.</p>)}
      {section==='Goals'&&<GoalList goals={active}/>}
      {section==='Tasks'&&<>
        <div className="row"><button className="b sm" aria-pressed={!showDone} onClick={()=>toggle(false)}>To do · {open.length}</button>
        <button className="b sm" aria-pressed={showDone} onClick={()=>toggle(true)}>In review · {submitted.length}</button></div>
        {(showDone?submitted:open).length===0&&<p className="mute">{showDone?'No tasks awaiting review.':'You’re up to date.'}</p>}
        {(showDone?submitted:open).map(t=><article key={t.id}>
          <div className="mute">{[t.project,t.goal].filter(Boolean).join(' › ')}</div>
          <div className="head"><h3>{t.title}</h3><PriorityBadge priority={t.priority}/></div>
          {t.instructions&&<div className="assignmentNote">{t.instructions}</div>}<Resources kind="task" item={t}/>
          {t.note&&<p>Review feedback · {t.note}</p>}
          <div className="row"><span className={t.due&&t.due<today&&!showDone?'lateText':'mute'}>{!t.due?'No deadline':t.due===today?'Due today':(t.due<today&&!showDone?'Overdue · ':'Due ')+t.due}</span>
          <Pill s={t.status}/><button className="b ghost sm" onClick={()=>go('My tasks')}>Open tasks →</button></div>
        </article>)}
      </>}
    </section>
  </div>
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
  const checkout = async () => { setBusy(true); try { await api('checkout', me.config.locationRequired?await where():{}); done(); } catch (e) { setErr(msgOf(e)); } finally { setBusy(false); } };
  const checkin = async () => {
    setBusy(true);
    try {
      await api('checkin', { selfie, ...(me.config.locationRequired?await where():{}) }); done();
    } catch (e) { setErr(msgOf(e)); } finally { setBusy(false); }
  };
  const pick = async (e: ChangeEvent<HTMLInputElement>) => { const f = e.target.files?.[0]; e.target.value=''; if (f) { try { setSelfie(await shrink(f)); setErr(''); } catch (x) { setErr(msgOf(x)); } } };
  const wa = (r: TodayRow) => `https://wa.me/${r.phone}?text=${encodeURIComponent(`Hi ${r.name}, you have not checked in yet today. Please check in.`)}`;
  return <>
    {me.role !== 'admin' && <div className="card"><div className="head"><h2>My attendance today</h2><span className="pill done">{me.remote?'Work from home':'Office'}</span></div>
      <p className="mute">{strict?'Selfie required at check-in. ':''}{!me.config.locationRequired?'No GPS needed for check-in or check-out.':me.config.gps?'Check in within the configured office radius. GPS is recorded at check-in and check-out.':'GPS is recorded at check-in and check-out.'}</p>
      <div className="clock" aria-label="Current time">{now.toLocaleTimeString()}</div>
      {strict && !mine?.check_in && mine?.status !== 'holiday' && mine?.status !== 'leave' && <div className="row" style={{ marginBottom: 12 }}>
        <label className="f">Selfie<span className="b ghost" style={{ display: 'inline-flex', alignItems: 'center', cursor: 'pointer' }}>{selfie ? 'Retake' : 'Take selfie'}
          <input type="file" accept="image/*" capture="user" onChange={pick} style={{ display: 'none' }} /></span></label>
        {selfie && <><img src={selfie} alt="Your selfie" className="thumb" /><button type="button" className="b ghost sm" disabled={busy} onClick={()=>{setSelfie('');setErr('')}}>Remove selfie</button></>}</div>}
      <div className="row">
        <button className="b ok" disabled={busy || !!mine?.check_in || mine?.status === 'leave' || (strict && !selfie)} onClick={checkin}>{busy ? 'Checking in…' : 'Check in'}</button>
        <button className="b bad" disabled={busy || !mine?.check_in || !!mine?.check_out} onClick={checkout}>{mine?.check_out ? 'Checked out' : 'Check out'}</button>
        {mine && <Pill s={mine.status} />}
        <span className="mute">in: <span className="mono">{mine?.check_in || '—'}</span> · out: <span className="mono">{mine?.check_out || '—'}</span></span>
      </div>
      {mine?.check_in && !mine.check_out && (mine.early ? <p className="row" style={{ margin: '12px 0 0' }}><span className={`pill ${mine.early.status === 'approved' ? 'done' : mine.early.status === 'rejected' ? 'not_done' : 'submitted'}`}>leave early: {mine.early.status}</span><span className="mute">{mine.early.reason}</span></p>
        : <div className="row" style={{ marginTop: 12 }}><input aria-label="Reason for leaving early" placeholder="Reason for leaving early" style={{ flex: 1, minWidth: 180 }} value={reason} onChange={e => setReason(e.target.value)} />
          <button className="b ghost" disabled={!reason.trim()} onClick={async () => { try { await api('early', { reason }); setReason(''); load(); } catch (e) { setErr(msgOf(e)); } }}>Request early departure</button></div>)}
      {(mine?.in_loc || mine?.out_loc) && <div className="row" style={{ marginTop: 10 }}><Loc l={mine.in_loc} label="Check-in place" /><Loc l={mine.out_loc} label="Check-out place" /></div>}
      <p className="mute" style={{ margin: '10px 0 0' }}><b>Full day</b> · check in {me.config.in_from}–{me.config.in_to} and check out {me.config.out_from}–{me.config.out_to} (later = overtime). Checking in after {me.config.in_to}, or leaving before {me.config.out_from} without approval = half day.</p>
      <div className="err" role="alert">{err}</div></div>}
    <Notices me={me} />
    {me.role !== 'worker' && rows.some(r => r.early?.status === 'pending' && r.id !== me.id) && <div className="card"><h2>Early departure requests</h2><table><tbody>
      {rows.filter(r => r.early?.status === 'pending' && r.id !== me.id).map(r => <tr key={r.id}><td>{r.name}</td><td>{r.early?.reason}</td><td className="mono">in {r.check_in}</td>
        <td><div className="row"><button className="b ok sm" onClick={async () => { await api('early/decide', { user_id: r.id, approve: true }); load(); }}>Approve (full day)</button>
          <button className="b bad sm" onClick={async () => { await api('early/decide', { user_id: r.id, approve: false }); load(); }}>Reject</button></div></td></tr>)}</tbody></table></div>}
    {me.role !== 'worker' && <div className="card"><h2>Team attendance</h2>
      <table><thead><tr><th>Name</th><th>Department</th><th>In</th><th>Out</th><th>Location</th><th>Photo</th><th>Status</th><th>Online</th><th></th></tr></thead><tbody>
        {rows.map(r => <tr key={r.id}><td>{r.name}</td><td>{dname(r.dept_id)}</td><td className="mono">{r.check_in || '—'}</td><td className="mono">{r.check_out || '—'}</td>
          <td><div className="locs"><Loc l={r.in_loc} label="In" /><Loc l={r.out_loc} label="Out" />{!r.in_loc && !r.out_loc && <span className="mute">—</span>}</div></td>
          <td>{r.selfie ? <><a href={`/api/selfie?user=${r.id}&date=${r.date}`} target="_blank" rel="noreferrer"><img className="thumb" alt={`${r.name} selfie`} src={`/api/selfie?user=${r.id}&date=${r.date}`} /></a>{me.finance&&<RemoveSelfie uid={r.id} date={r.date} name={r.name} reload={load}/>}</> : <span className="mute">—</span>}</td>
          <td><Pill s={r.status} />{r.early && <div className="mute" style={{ fontSize: 12 }}>leave early: {r.early.status}</div>}</td><td>{r.online ? <span className="pill present">online</span> : <span className="mute">offline</span>}</td>
          <td>{r.phone && (r.status === 'absent' || r.status === 'pending') ? <a className="b ghost sm" href={wa(r)} target="_blank" rel="noreferrer">Remind on WhatsApp</a> : null}</td></tr>)}
        {!rows.length && <tr><td colSpan={9} className="mute">No employees found</td></tr>}</tbody></table></div>}
  </>;
}

function Dashboard({ me,meta,dname }: ViewProps) {
  const [rows] = useData<TodayRow[]>('today'), [tasks, loadT] = useData<Task[]>('tasks'), [goals, loadG] = useData<Goal[]>('goals');
  if (!rows || !tasks || !goals) return null;
  const n = (s: string) => rows.filter(r => r.status === s).length, c = (s: TaskStatus) => tasks.filter(t => t.status === s).length;
  const parts = [['present', 'Present'], ['half', 'Half day'], ['leave', 'On leave'], ['absent', 'Absent'], ['pending', 'Not in yet']];
  const total = rows.length || 1;
  const hr = new Date().getHours(), greet = hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening';
  const kpis: [name: string, value: number, tone: string, icon: string][] = [['Present', n('present'), 'ok', 'M5 12l4 4 10-10'], ['Half day', n('half'), 'warn', 'M12 7v5l3 2M21 12a9 9 0 11-18 0 9 9 0 0118 0z'],
    ['Absent', n('absent'), 'bad', 'M6 6l12 12M18 6L6 18'], ['On leave', n('leave'), 'info', 'M3 21h18M5 21V8l7-5 7 5v13M9 21v-6h6v6'],
    ['Pending review', c('submitted'), 'vio', 'M9 11l3 3 8-8M20 12v7a2 2 0 01-2 2H6a2 2 0 01-2-2V7a2 2 0 012-2h9'], ['Changes requested', c('not_done'), 'bad', 'M12 8v5M12 17h.01M10.3 3.9L2.4 18a2 2 0 001.7 3h15.8a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z']];
  return <>
    <div className="hero"><h2>{greet}, {me.name.split(' ')[0]}</h2><p>{rows.filter(r=>r.check_in).length} of {rows.length} employees have checked in today · {c('submitted')} task{c('submitted') === 1 ? '' : 's'} waiting for review</p></div>
    {me.hr&&<ProposalQueue review/>}
    <div className="card"><div className="head"><h2>{me.hr?'Company attendance':'Work locations'}</h2><span className="mute">Assigned locations</span></div>
      <div className="row"><strong>{meta.users.filter(u=>u.role!=='admin'&&!u.remote).length} in office</strong>
      <strong>{meta.users.filter(u=>u.remote).length} working from home</strong>{meta.users.filter(u=>u.remote).map(u=>u.name).join(', ')}</div></div>
    <div className="kpis">{kpis.map(([k, v, t, d]) => <div className={`kpi t-${t}`} key={k}><span className="chip"><Ico d={d} /></span><div><b>{v}</b><span>{k}</span></div></div>)}</div>
    <div className="card"><div className="head"><h2>Attendance today</h2><span className="mute">{rows.filter(r => r.online).length} online now · {rows.length} employees</span></div>
      <div className="split" role="img" aria-label={parts.map(([k, l]) => `${n(k)} ${l}`).join(', ')}>{parts.map(([k]) => n(k) ? <i key={k} className={`s-${k}`} style={{ flex: n(k) / total }} /> : null)}</div>
      <div className="legend">{parts.map(([k, l]) => <div key={k}><span className={`sw s-${k}`} /><b>{n(k)}</b><span className="mute">{l}</span></div>)}</div>
      {n('absent') > 0 && <p style={{ margin: '14px 0 0' }}><b>Absent: </b>{rows.filter(r => r.status === 'absent').map(r => r.name).join(', ')}</p>}</div>
    <div className="cols">
      <div className="card"><h2>Awaiting your review ({c('submitted')})</h2><TaskTable list={tasks.filter(t => t.status === 'submitted')} review onChange={() => { loadT(); loadG(); }} /></div>
      <div className="card"><h2>Changes requested ({c('not_done')})</h2><TaskTable review list={tasks.filter(t => t.status === 'not_done')} /></div>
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
    ['Tasks completed', `${T('done')}/${tTotal}`, 'vio'], ['Changes requested', T('not_done'), 'bad'], ['Overdue', T('overdue'), 'warn'], ['Overtime hrs', Math.round(S('ot_hours') * 10) / 10, 'info']];
  const active = goals.filter(g => g.start_date <= d.to && g.end_date >= d.from);
  return <div className="card ov">
    <div className="head"><h2>{name} <span className="mute">({d.from === d.to ? d.from : `${d.from} → ${d.to}`})</span></h2>
      <div className="seg" role="tablist" aria-label="Period">{([['day', 'Today'], ['week', 'This week'], ['month', 'This month']] as const).map(([k, l]) =>
        <button key={k} role="tab" aria-selected={period === k} className={period === k ? 'on' : ''} onClick={() => setPeriod(k)}>{l}</button>)}</div></div>
    <div className="mini">{kpis.map(([k, v, t]) => <div key={k} className={`t-${t}`}><b>{v}</b><span>{k}</span></div>)}</div>
    <table><thead><tr><th>Name</th><th className="n">Present</th><th className="n">Half</th><th className="n">Leave</th><th className="n">Absent</th><th className="n">OT hrs</th><th>Tasks</th><th className="n">Overdue</th></tr></thead><tbody>
      {d.rows.map(r => { const tt = r.tasks.open + r.tasks.submitted + r.tasks.done + r.tasks.not_done; return <tr key={r.id}><td>{r.name}</td>
        <td className="n mono">{r.present}</td><td className="n mono">{r.half}</td><td className="n mono">{r.leave}</td><td className="n mono">{r.absent}</td><td className="n mono">{r.ot_hours}</td>
        <td>{tt ? <div className="row" style={{ flexWrap: 'nowrap' }}><div className="bar" style={{ width: 70 }}><i style={{ width: (r.tasks.done / tt * 100) + '%' }} /></div><span className="mono">{r.tasks.done}/{tt}</span>{r.tasks.submitted ? <span className="pill submitted">{r.tasks.submitted} to review</span> : null}{r.tasks.not_done ? <span className="pill not_done">{r.tasks.not_done} require revision</span> : null}</div> : <span className="mute">—</span>}</td>
        <td className="n mono">{r.tasks.overdue || '—'}</td></tr>; })}
      {!d.rows.length && <tr><td colSpan={8} className="mute">No employees found</td></tr>}</tbody></table>
    <h2 style={{ marginTop: 22 }}>Goals running {name.toLowerCase()}</h2><GoalList goals={active} />
  </div>;
}

function GoalList({ goals, canDelete, assign }: { goals: Goal[]; canDelete?: boolean; assign?:(g:Goal)=>void }) {
  const del = useContext(Del);
  const today = todayStr();
  if (!goals.length) return <div className="empty">No goals yet</div>;
  return goals.map(g => {
    const pct = g.total ? Math.round(g.done / g.total * 100) : 0, late = g.end_date < today && pct < 100;
    return <div className="goal" key={g.id}>
      <div className="gh"><span>{g.project&&<div className="mute">{g.project}</div>}<b>{g.title}</b> <PriorityField kind="goal" item={g}/>{g.instructions&&<div className="assignmentNote">{g.instructions}</div>}<Resources kind="goal" item={g}/>{g.names.length>0&&<div className='mute'>{g.names.join(', ')}</div>} {late && <span className="pill absent">overdue</span>}<span className="mute"> · {g.dept} · {g.start_date} → {g.end_date}</span></span>
        <span className="row"><span className="mute mono">{g.done}/{g.total} done{g.submitted ? ` · ${g.submitted} to review` : ''}{g.not_done ? ` · ${g.not_done} require revision` : ''}</span>
          {assign&&g.project_id&&<button className="b ghost sm" onClick={()=>assign(g)}>+ Task</button>}{canDelete && <button className="icon-btn" aria-label={`Delete goal ${g.title}`} title="Delete goal" onClick={() => del('goal', g.id)}><Ico d={TRASH} /></button>}</span></div>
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
    <table><thead><tr><th>Task</th><th>Priority</th><th>Department / goal</th><th>Assignee</th><th>Due</th><th>Status</th><th></th></tr></thead><tbody>
      {list.map(t => <tr key={t.id}>
        <td>{t.title}{t.instructions&&<div className="assignmentNote">{t.instructions}</div>}<Resources kind="task" item={t}/>{t.note && <div className="mute">Note: {t.note}</div>}
          {t.has_proof && <a href={`/api/proof?id=${t.id}`} target="_blank" rel="noreferrer"><img className="thumb" style={{ marginTop: 6 }} alt={`Proof for ${t.title}`} src={`/api/proof?id=${t.id}`} /></a>}</td>
        <td><PriorityField kind="task" item={t}/></td>
        <td>{t.dept}<div className='mute'>{[t.company,t.area,t.project].filter(Boolean).join(' · ')}</div>{t.goal && <div className="mute">{t.goal}</div>}</td><td><b>{t.assignee}</b>{t.team.length>1&&<div className='mute'>Team · {t.team.join(', ')}</div>}</td><td>{t.due || '—'}</td><td><Pill s={t.status} /></td>
        <td><div className="row">
          {review && t.status === 'submitted' && <>
            <button className="b ok sm" onClick={() => run(() => api('tasks/review', { id: t.id, done: true }))}>Approve</button>
            <button className="b bad sm" onClick={() => { const note = window.prompt('Describe the changes required. Your feedback will be shared with the employee.'); if (note !== null) run(() => api('tasks/review', { id: t.id, done: false, note })); }}>Request changes</button></>}
          {review && <button className="icon-btn" aria-label={`Delete task ${t.title}`} title="Delete task" onClick={() => del('task', t.id)}><Ico d={TRASH} /></button>}
          {mine && (t.status === 'open' || t.status === 'not_done') && <>
            <SendOutput id={t.id} reload={onChange}/>
            <label className="b ghost sm" style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center' }}>Submit with photo<input type="file" accept="image/*" hidden onChange={withPhoto(t)} /></label></>}
        </div></td></tr>)}</tbody></table>
    <div className="err" role="alert">{err}</div></>;
}

// ---- Goals & tasks (manager/admin) and My tasks (employee)
function Work({ me, meta, dname }: ViewProps) {
  const del = useContext(Del);
  const [tasks, loadT] = useData<Task[]>('tasks'), [goals, loadG] = useData<Goal[]>('goals'), [rec, loadR] = useData<Recurring[]>(me.role === 'worker' ? null : 'recurring');
  const [filter, setFilter] = useState<TaskStatus>('open');
  const [plans]=useData<Plan[]>('plans');
  const [assignment,assign]=useState<Fields|null>(null);
  const [rf, setRf] = useState({ goal_id:'',instructions:'',title: '', members:[] as number[], priority: 'important', freq: 'daily', dow: 1, dom: 1 });
  const [rErr, setRErr] = useState('');
  if (!tasks || !goals) return null;
  const reload = () => { loadT(); loadG(); loadR(); window.dispatchEvent(new Event('work-update')); };
  const worker = me.role === 'worker';
  if (worker) return <>
    <div className="card"><div className="head"><h2>Propose work</h2>
      <button className="b ghost sm" onClick={()=>assign({mode:'goal',propose:'yes'})}>+ Goal</button>
      <button className="b sm" onClick={()=>assign({propose:'yes'})}>+ Task</button></div>
      <span className="mute">New work needs approval from Admin or HR &amp; Finance.</span></div>
    {assignment&&plans&&<Assignment initial={assignment} records={[]} meta={meta} projects={plans} goals={goals} close={()=>assign(null)} saved={()=>{assign(null);reload()}}/>}
    <ProposalQueue/>
    <div className="card"><h2>Department goals</h2><GoalList goals={goals}/></div><div className="card"><h2>My tasks</h2><TaskTable list={tasks} mine onChange={reload} /></div></>;

  const team=me.role==='admin'?meta:{...meta,users:meta.users.filter(u=>u.dept_id===me.dept_id)};
  const goalOpts = goals.filter(g=>me.role==='admin'||me.dept_id===g.dept_id);
  const activeGoals=goalOpts.filter(g=>plans?.some(p=>p.id===g.project_id&&!p.finished));
  const filters: TaskStatus[] = ['submitted', 'not_done', 'open', 'done'];
  const add = (path: string, body: unknown, setErr: SetErr, after?: () => void) => async () => { try { await api(path, body); setErr(''); after?.(); reload(); } catch (e) { setErr(msgOf(e)); } };
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  return <>
    {tasks.some(t=>t.assignee_id===me.id)&&<div className="card"><h2>Assigned to me</h2><TaskTable list={tasks.filter(t=>t.assignee_id===me.id)} mine onChange={reload}/></div>}
    <div className="card"><div className="head"><h2>Project goals</h2>
      <button className="b ghost" onClick={()=>assign({mode:'goal'})}>+ Goal</button>
      <button className="b" onClick={()=>assign({})}>+ Task</button></div>
      <GoalList goals={goalOpts} canDelete assign={g=>assign({project:String(g.project_id),goal:String(g.id)})}/></div>
    {assignment&&plans&&<Assignment initial={assignment} records={[]} meta={team} projects={plans.filter(p=>me.role==='admin'||p.departments.includes(me.dept_id??-1))} goals={goalOpts} close={()=>assign(null)} saved={()=>{assign(null);setFilter('open');reload()}}/>}
    <div className="card"><h2>Repeating task</h2><div className="row">
      <select aria-label="Repeating task goal" value={rf.goal_id} onChange={e=>setRf({...rf,goal_id:e.target.value})}><option value="">Choose a goal</option>{activeGoals.map(g=><option value={g.id} key={g.id}>{g.project} / {g.title}</option>)}</select>
      <input aria-label="Repeating task title" placeholder="e.g. Daily sales report" style={{ flex: 1, minWidth: 200 }} value={rf.title} onChange={e => setRf({ ...rf, title: e.target.value })} />
      <MemberPicker meta={team} selected={rf.members} onChange={members=>setRf({...rf,members})}/>
      <select aria-label="Priority" value={rf.priority} onChange={e => setRf({ ...rf, priority: e.target.value })}>{Object.entries(PRIO).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
      <select aria-label="How often" value={rf.freq} onChange={e => setRf({ ...rf, freq: e.target.value })}><option value="daily">Every working day</option><option value="weekly">Every week</option><option value="monthly">Every month</option></select>
      {rf.freq === 'weekly' && <select aria-label="Day of week" value={rf.dow} onChange={e => setRf({ ...rf, dow: +e.target.value })}>{DAYS.slice(1, 7).map((d, i) => <option key={d} value={i + 1}>{d}</option>)}</select>}
      {rf.freq === 'monthly' && <input aria-label="Day of month" type="number" min="1" max="31" style={{ width: 90 }} value={rf.dom} onChange={e => setRf({ ...rf, dom: +e.target.value })} />}
      <label className="f" style={{flexBasis:'100%'}}>Assignment notes (optional)<textarea className="repeatNotes" maxLength={3000} rows={2} value={rf.instructions} onChange={e=>setRf({...rf,instructions:e.target.value})}/></label>
      <button className="b" onClick={add('recurring', rf, setRErr, () => setRf({ ...rf, title: '', instructions:'' }))}>Add</button></div>
      <div className="err" role="alert">{rErr}</div>
      {rec && rec.length > 0 && <table><thead><tr><th>Task</th><th>Assignee</th><th>Priority</th><th>Repeats</th><th></th></tr></thead><tbody>
        {rec.map(r => <tr key={r.id}><td>{r.title}<div className="mute">{goals.find(g=>g.id===r.goal_id)?.title}</div>{r.instructions&&<div className="assignmentNote">{r.instructions}</div>}</td><td>{r.assignee}</td><td><PriorityBadge priority={r.priority} /></td>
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
    <table><thead><tr><th>Name</th><th>Department</th><th>Present</th><th>Half day</th><th>Leave</th><th>Absent</th><th>Holidays</th><th>Payable days</th><th>Overtime hrs</th>{admin && <><th>Salary / month</th><th>Estimated pay</th></>}</tr></thead>
      <tbody>{rows.map(r => <tr key={r.id}><td>{r.name}{r.no_checkout ? <div className="mute">{r.no_checkout} day(s) without check-out</div> : null}</td><td>{dname(r.dept_id)}</td>
        <td>{r.present}</td><td>{r.half}</td><td>{r.leave}</td><td>{r.absent}</td><td>{r.holidays}</td><td><b>{r.payable}</b></td><td>{r.ot_hours}</td>{admin && <><td>{money(r.salary)}</td><td><b>{money(r.pay)}</b>{r.ot_pay ? <div className="mute">incl. {money(r.ot_pay)} overtime</div> : null}</td></>}</tr>)}
        {!rows.length && <tr><td colSpan={11} className="mute">No employees found</td></tr>}</tbody>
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
  if (!uid) return <div className="card mute">No employees found</div>;
  if (!rows) return null;
  const n = (s: string) => rows.filter(r => r.status === s).length;
  const person = people.find(p => p.id === uid)?.name;
  const byDate = Object.fromEntries<DayRow | undefined>(rows.map(r => [r.date, r]));
  const y = +month.slice(0, 4), m = +month.slice(5), lead = new Date(y, m - 1, 1).getDay(), total = new Date(y, m, 0).getDate();
  const cells: (string | null)[] = [...Array<null>(lead).fill(null), ...Array.from({ length: total }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`)];
  const save = async () => { if (!edit) return; try { await api('attendance/edit', { user_id: uid, date: edit.date, check_in: edit.check_in, check_out: edit.check_out }); setEdit(null); setEErr(''); load(); } catch (e) { setEErr(msgOf(e)); } };
  return <div className="card"><div className="row noprint" style={{ marginBottom: 12 }}>
    {me.role !== 'worker' && <select aria-label="Employee" value={uid} onChange={e => setUid(+e.target.value)}>{people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}
    <input type="month" aria-label="Month" value={month} onChange={e => e.target.value && setMonth(e.target.value)} />
    <button className={`b sm ${view === 'calendar' ? '' : 'ghost'}`} onClick={() => setView('calendar')}>Calendar</button>
    <button className={`b sm ${view === 'list' ? '' : 'ghost'}`} onClick={() => setView('list')}>List</button>
    <button className="b ghost sm" onClick={() => window.print()}>Print</button></div>
    <div className="head"><h2>{person} — {new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h2>
      <span className="mute">Present {n('present')} · Half {n('half')} · Leave {n('leave')} · Absent {n('absent')}</span></div>
    {edit && <div className="row noprint" style={{ margin: '0 0 12px', padding: 12, background: 'var(--soft)', borderRadius: 12 }}>
      <b>Edit attendance for {edit.date}</b>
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
      {rows.map(r => <tr key={r.date}><td className="mono">{r.date}{r.selfie && me.role !== 'worker' ? <> · <a href={`/api/selfie?user=${uid}&date=${r.date}`} target="_blank" rel="noreferrer">View selfie</a>{me.finance&&<RemoveSelfie uid={uid} date={r.date} name={person||"employee"} reload={load}/>}</> : null}</td><td className="mono">{r.check_in || '—'}</td><td className="mono">{r.check_out || '—'}{r.no_checkout && <span className="mute"> (no check-out)</span>}<div className="locs"><Loc l={r.in_loc} label="In" /><Loc l={r.out_loc} label="Out" /></div></td><td><Pill s={r.status} /></td>
        <td className="noprint">{me.role === 'admin' && <button className="b ghost sm" onClick={() => setEdit({ date: r.date, check_in: r.check_in || '', check_out: r.check_out || '' })}>Edit</button>}</td></tr>)}
      {!rows.length && <tr><td colSpan={5} className="mute">No days</td></tr>}</tbody></table>}
    {me.role === 'admin' && <p className="mute noprint" style={{ marginBottom: 0 }}>Click a day (or Edit) to correct a forgotten or wrong check-in / check-out.</p>}
  </div>;
}

function ResetPassword({user}:{user:UserInfo}){
  const [open,show]=useState(false),[busy,setBusy]=useState(false),[error,warn]=useState('');
  return <>
    <button className="icon-btn" aria-label={'Reset password for '+user.name} title="Reset password" onClick={()=>{warn('');show(true)}}><Ico d="M15 7a4 4 0 11-3.9 5L4 19v2h3v-2h2v-2h2l1.5-1.5A4 4 0 0115 7zM16 10h.01"/></button>
    {open&&<Modal title={'Reset password for '+user.name} close={()=>show(false)}>
      <form className="deskFields" onSubmit={async e=>{
        e.preventDefault();const data=new FormData(e.currentTarget);
        if(data.get('password')!==data.get('confirm'))return warn('Passwords do not match.');
        setBusy(true);
        try{await api('users/update',{id:user.id,password:data.get('password')});show(false);window.alert('Password reset. All sessions for this account were signed out.')}
        catch(e){warn(msgOf(e))}finally{setBusy(false)}
      }}>
        <label className="wide">New password (15–128 characters)<input type="password" autoComplete="new-password" name="password" required minLength={15} maxLength={128}/></label>
        <label className="wide">Confirm password<input type="password" autoComplete="new-password" name="confirm" required minLength={15} maxLength={128}/></label>
        <span className="wide">This signs the employee out on all devices.</span>
        {error&&<span role="alert" className="wide err">{error}</span>}
        <button disabled={busy} className="b wide">Reset password</button>
      </form>
    </Modal>}
  </>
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
  return <tr><td>{u.name}<div className="mute">{u.username}</div></td><td>{roleLabel(u.role, u.hr)}</td><td>{dname(u.dept_id)}</td>
    {u.role === 'admin' ? <td colSpan={5} className="mute">—</td> : <>
      <td><input aria-label={`Salary for ${u.name}`} type="number" min="0" style={{ width: 110 }} value={f.salary} onChange={e => setF({ ...f, salary: e.target.value })} /></td>
      <td><select aria-label={`Shift for ${u.name}`} value={f.shift_id} onChange={e => setF({ ...f, shift_id: e.target.value })}><option value="">Standard</option>{meta.shifts.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></td>
      <td><input aria-label={`WhatsApp number for ${u.name}`} placeholder="919876543210" style={{ width: 140 }} value={f.phone} onChange={e => setF({ ...f, phone: e.target.value })} /></td>
      <td><input aria-label={`Joining date for ${u.name}`} type="date" title="Joining date (leave empty to keep)" value={f.created} onChange={e => setF({ ...f, created: e.target.value })} /></td>
      <td>{dirty && <button className="b sm" onClick={save}>Save</button>}<div className="err" role="alert">{err}</div></td></>}
    <td>{u.id !== me.id && <ResetPassword user={u}/>}{u.id !== me.id && <button className="icon-btn" aria-label={`Delete ${u.name}`} title="Delete employee" onClick={() => del('user', u.id, `Delete ${u.name}? Their attendance, tasks, leave and pay records are removed too. You can undo this right after.`)}><Ico d={TRASH} /></button>}</td></tr>;
}

function Setup({ me, meta, dname, refreshMeta }: ViewProps) {
  const del = useContext(Del);
  const [dbi] = useData<DbInfo>('dbinfo');
  const [st, loadSt] = useData<Record<string, string>>('settings');
  const [stErr, setStErr] = useState('');
  const [savedRule,setSavedRule]=useState(false);
  const saveSt = (patch: Record<string, unknown>) => async () => { try { setSavedRule(false);await api('settings', patch); setStErr(''); await loadSt(); await refreshMeta(); setSavedRule(true); } catch (e) { setStErr(msgOf(e)); } };
  const [dn, setDn] = useState(''), [dErr, setDErr] = useState('');
  const [createdId,setCreatedId]=useState('');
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
    {st && <div className="card"><h2>Workspace preferences</h2>
      {form([['report_due','Daily report deadline (IST)','time',170],['focus_minutes','Focus timer (minutes)'],['priority_limit','Daily priority limit']])}
      {savedRule&&<p role="status">Settings saved</p>}
      <h2 style={{marginTop:20}}>Work from home</h2>
      <p className="mute">{meta.users.filter(u=>u.remote).map(u=>u.name).join(', ')||'No remote employees'} · Manage individual access under Employees.</p>
      <label className="row"><input type="checkbox" checked={st.remote_selfie==='1'} onChange={e=>saveSt({remote_selfie:e.target.checked})()}/>Require a selfie at remote check-in</label>
      <label className="row"><input type="checkbox" checked={st.remote_gps==='1'} onChange={e=>saveSt({remote_gps:e.target.checked})()}/>Record GPS at remote check-in and check-out</label>
      <h2 style={{marginTop:20}}>Office check-in rules</h2>
      <label className="row" style={{ marginBottom: 14 }}><input type="checkbox" style={{ minHeight: 0 }} checked={st.strict_checkin === '1'} onChange={e => saveSt({ strict_checkin: e.target.checked })()} />
        <span><b>Selfie required</b><span className="mute"> — Employees take a photo at check-in. The system records location and checks office attendance against the configured radius.</span></span></label>
      <h2 style={{ marginTop: 18 }}>Office location</h2>
      <p className="mute" style={{ marginTop: 0 }}>For office employees, each check-in and check-out saves the phone's exact GPS position (any internet, mobile data is fine). If you set the office position, check-in is allowed only within the radius. Leave latitude empty to allow check-in from anywhere (location is still recorded).</p>
      {form([['office_lat', 'Office latitude', 'text', 140], ['office_lng', 'Office longitude', 'text', 140], ['office_radius', 'Radius (metres)']],
        <><button type="button" className="b ghost" style={{ alignSelf: 'flex-end' }} onClick={here}>Use my location now</button>
          {st.office_lat && <a className="b ghost" style={{ alignSelf: 'flex-end' }} href={`https://www.google.com/maps?q=${st.office_lat},${st.office_lng}`} target="_blank" rel="noreferrer">See on map</a>}
          <button type="button" className="b ghost" style={{ alignSelf: 'flex-end' }} onClick={saveSt({ office_lat: '', office_lng: '' })}>Allow anywhere</button></>)}
      <h2 style={{ marginTop: 18 }}>Attendance times</h2>
      {form([['in_from', 'Check-in from', 'time', 130], ['in_to', 'Check-in until', 'time', 130], ['out_from', 'Check-out from', 'time', 130], ['out_to', 'Check-out until', 'time', 130]])}
      <p className="mute" style={{ marginBottom: 0 }}>Full day = check in inside the first window and check out inside or after the second. Check-in later, or leaving earlier without an approved "leave early" request = half day. Time after the check-out window = overtime. Employees on a shift use their shift instead: shift start to +1 hour, shift end to +1 hour.</p>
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
    <div className="card"><h2>Create account</h2><form className="fields" onSubmit={async e=>{
        e.preventDefault();setCreatedId('');setUErr('');
        try{
          const result=await api<{username:string}>('users',{...uf,hr:uf.role==='hr',role:uf.role==='hr'?'manager':uf.role});
          setCreatedId(result.username);
          setUf({...uf,name:'',username:'',password:'',salary:'',phone:''});
          await refreshMeta();
        }catch(error){setUErr(msgOf(error))}
      }}>
      <label className="f">Full name<input required value={uf.name} onChange={e => setUf({ ...uf, name: e.target.value })} /></label>
      <label className="f">Employee ID<input required={uf.role==='admin'} autoComplete="off" placeholder={uf.role==='admin'?'Used to sign in':idPrefix(uf.role)+'… (auto)'} value={uf.username} onChange={e => setUf({ ...uf, username: e.target.value })} /></label>
      <label className="f">Password<input required type="password" minLength={15} maxLength={128} autoComplete="new-password" placeholder="15–128 characters" value={uf.password} onChange={e => setUf({ ...uf, password: e.target.value })} /></label>
      <label className="f">Role<select value={uf.role} onChange={e => setUf({ ...uf, role: e.target.value })}><option value="worker">Employee</option><option value="manager">Manager</option><option value="hr">HR &amp; Finance</option><option value="admin">Administrator</option></select></label>
      {uf.role !== 'admin' && <label className="f">Department<select required disabled={!meta.departments.length} value={uf.dept_id} onChange={e => setUf({ ...uf, dept_id: e.target.value })}>
        <option value="">{meta.departments.length ? 'Choose…' : 'None yet'}</option>{meta.departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>}
      {uf.role !== 'admin' && <label className="f">Shift<select value={uf.shift_id} onChange={e => setUf({ ...uf, shift_id: e.target.value })}><option value="">Standard times</option>{meta.shifts.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>}
      {uf.role !== 'admin' && <label className="f">Monthly salary<input type="number" min="0" placeholder="0" value={uf.salary} onChange={e => setUf({ ...uf, salary: e.target.value })} /></label>}
      <label className="f">WhatsApp number<input type="tel" placeholder="919876543210" value={uf.phone} onChange={e => setUf({ ...uf, phone: e.target.value })} /></label>
      <button className="b" disabled={uf.role !== 'admin' && !meta.departments.length}>Create account</button></form>
      {uf.role !== 'admin' && !meta.departments.length && <p className="note-warn">Add a department first (in the Departments box above). Every employee and manager belongs to one.</p>}
      {createdId&&<p role="status">Account created · Sign-in ID <strong>{createdId}</strong></p>}
      <div className="err" role="alert">{uErr}</div></div>
    <div className="card"><h2>Employees</h2><table><thead><tr><th>Name</th><th>Role</th><th>Department</th><th>Monthly salary</th><th>Shift</th><th>WhatsApp</th><th>Joined</th><th></th><th></th></tr></thead><tbody>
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
  const table = (rows: Leaves['rows'], decide: boolean) => rows.length ? <table><thead><tr><th>Employee</th><th>Dates</th><th>Days</th><th>Type</th><th>Reason</th><th>Status</th><th></th></tr></thead><tbody>
    {rows.map(r => <tr key={r.id}><td>{r.person}{decide && <div className="mute">{r.used} paid days used</div>}</td><td className="mono">{r.from_date} → {r.to_date}</td><td>{r.days}</td><td>{r.type}</td><td>{r.reason}</td>
      <td><span className={`pill ${r.status === 'approved' ? 'done' : r.status === 'pending' ? 'submitted' : 'not_done'}`}>{r.status}</span></td>
      <td><div className="row">{decide && r.status === 'pending' && <><button className="b ok sm" onClick={act('leaves/decide', { id: r.id, approve: true })}>Approve</button><button className="b bad sm" onClick={act('leaves/decide', { id: r.id, approve: false })}>Reject</button></>}
        {me.role==='admin'&&<Remove kind='leave' id={r.id} name={'leave for '+r.person+' and linked leave days'}/>}
        {!decide && r.status === 'pending' && <button className="b ghost sm" onClick={act('leaves/cancel', { id: r.id })}>Cancel</button>}</div></td></tr>)}</tbody></table> : <div className="empty">Nothing here</div>;
  return <>
    {me.role !== 'admin' && <div className="card"><h2>Request leave <span className="mute">· {d.left} of {d.allowance} paid days left this year</span></h2><div className="row">
      <label className="f">From<input type="date" value={f.from_date} onChange={e => setF({ ...f, from_date: e.target.value })} /></label>
      <label className="f">To<input type="date" value={f.to_date} onChange={e => setF({ ...f, to_date: e.target.value })} /></label>
      <label className="f">Type<select value={f.type} onChange={e => setF({ ...f, type: e.target.value })}><option value="paid">Paid</option><option value="unpaid">Unpaid</option></select></label>
      <label className="f" style={{ flex: 1, minWidth: 180 }}>Reason<input value={f.reason} onChange={e => setF({ ...f, reason: e.target.value })} /></label>
      <button className="b" style={{ alignSelf: 'flex-end' }} onClick={act('leaves', f)}>Send request</button></div>
      <p className="mute" style={{ marginBottom: 0 }}>Sundays inside the dates are not counted. Paid leave is paid in salary. Unpaid leave counts as absent.</p><div className="err" role="alert">{err}</div></div>}
    {me.role !== 'worker' && <div className="card"><h2>Leave requests</h2>{table(others, true)}</div>}
    {me.role !== 'admin' && <div className="card"><h2>My requests</h2>{table(mineRows, false)}</div>}
  </>;
}

// ---- Performance (attendance + tasks, ranked per department)
function Performance({ dname }: ViewProps) {
  const [d] = useData<PerformanceData>('performance');
  if (!d) return null;
  const bar = (v: number | null) => v === null ? <span className="mute">—</span> : <div className="row" style={{ flexWrap: 'nowrap' }}><div className="bar" style={{ width: 80 }}><i style={{ width: v + '%' }} /></div><span className="mono">{v}</span></div>;
  return <div className="card"><div className="head"><h2>Last 30 days ({d.from} → {d.to})</h2></div>
    <table><thead><tr><th className="n">#</th><th>Name</th><th>Department</th><th>Attendance</th><th>Tasks completed</th><th>Score</th></tr></thead><tbody>
      {d.rows.map(r => <tr key={r.id}><td className="n mono">{r.rank ?? '—'}</td><td>{r.name}</td><td>{dname(r.dept_id)}</td><td>{bar(r.att)}</td>
        <td>{r.task_total ? `${r.task_done}/${r.task_total}` : <span className="mute">no tasks due</span>}</td><td><b className="mono">{r.score ?? '—'}</b></td></tr>)}
      {!d.rows.length && <tr><td colSpan={6} className="mute">No employees found</td></tr>}</tbody></table>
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
  if (!uid) return <div className="card mute">No employees found</div>;
  const addAdj = async () => { try { await api('adjustments', { ...af, user_id: +af.user_id || uid, amount: +af.amount }); setAf({ ...af, amount: '', note: '' }); setAErr(''); loadAdj(); loadP(); } catch (e) { setAErr(msgOf(e)); } };
  const row = (k: string, v: number, neg = false) => <tr><td>{k}</td><td className="n mono">{neg && v ? '− ' : ''}{money(v)}</td></tr>;
  return <>
    <div className="card noprint"><div className="row">
      {admin && <select aria-label="Employee" value={uid} onChange={e => setUid(+e.target.value)}>{people.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select>}
      <input type="month" aria-label="Month" value={month} onChange={e => e.target.value && setMonth(e.target.value)} />
      <button className="b" onClick={() => window.print()}>Print / save PDF</button></div></div>
    {p && <div className="card slip"><div className="head"><h2>Payslip — {p.month}</h2><span className="mute">{p.name} · {p.dept ? p.dept + ' · ' : ''}{roleLabel(p.role, p.hr)}</span></div>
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
      <div className="row"><select aria-label="Employee" value={af.user_id || uid} onChange={e => setAf({ ...af, user_id: e.target.value })}>{people.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
        <select aria-label="Type" value={af.kind} onChange={e => setAf({ ...af, kind: e.target.value })}><option value="advance">Salary advance</option><option value="deduction">Deduction</option></select>
        <input aria-label="Amount" type="number" min="0" placeholder="Amount" style={{ width: 120 }} value={af.amount} onChange={e => setAf({ ...af, amount: e.target.value })} />
        <label className="f">Deduct in<input type="month" value={af.month} onChange={e => setAf({ ...af, month: e.target.value })} /></label>
        <input aria-label="Note" placeholder="Note" value={af.note} onChange={e => setAf({ ...af, note: e.target.value })} />
        <button className="b" onClick={addAdj}>Record</button></div><div className="err" role="alert">{aErr}</div>
      {adj && adj.length > 0 && <table><thead><tr><th>Employee</th><th>Type</th><th>Deduct in</th><th className="n">Amount</th><th>Note</th><th></th></tr></thead><tbody>
        {adj.map(a => <tr key={a.id}><td>{a.person}</td><td>{a.kind}</td><td className="mono">{a.month}</td><td className="n mono">{money(a.amount)}</td><td>{a.note}</td>
          <td><button className="icon-btn" aria-label={'Delete this entry'} title="Delete" onClick={() => del('adjustment', a.id)}><Ico d={TRASH} /></button></td></tr>)}</tbody></table>}</div>}
  </>;
}

type Plan = { departments:number[];instructions:string|null;task_done:number;task_total:number; members:number[]; company?:string;area?:string;stage?:string;names:string[]; id:number; dept_id:number; kind:'project'|'post'; title:string; due:string; channel:string; finished:boolean };

function Employees({me,meta,dname,refreshMeta}:ViewProps) {
  const del=useContext(Del);
  const [message,setMessage] = useState('');
  const [access,setAccess]=useState('worker');
  const [search,setSearch] = useState('');
  async function enroll(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form=e.currentTarget;
    try {
      const result=await api<{username:string}>('users',{...Object.fromEntries(new FormData(form)),role:access==='hr'?'manager':access,hr:access==='hr'});
      form.reset();
      setMessage('Account created · Sign-in ID '+result.username);
      setAccess('worker');
      await refreshMeta();
    } catch(error){setMessage(msgOf(error))}
  }
  return <>
    {me.role==='admin'&&<div className="card"><h2>Department access</h2>
      <p>HR &amp; Finance managers can manage employee onboarding, attendance, leave requests and Accounts &amp; GST. Marketing employees manage the content calendar. Tech employees see their projects and deadlines.</p>
      <span className="mute">Use the HR &amp; Finance access checkbox beside a manager to grant or revoke access.</span></div>}
    <div className="card"><h2>Add an employee</h2>
      <p className="mute">The sign-in ID will start with <strong>{idPrefix(access)}</strong> and appear here after creation.</p>
      <form className="fields" onSubmit={enroll}>
        {me.role==='admin'&&<label className="f">Account role<select value={access} onChange={e=>setAccess(e.target.value)}>
          <option value="worker">Employee</option><option value="manager">Manager</option><option value="hr">HR &amp; Finance</option>
        </select></label>}
        <label className="f">Full name<input name="name" required /></label>
        <label className="f">Department<select required name="dept_id">{meta.departments.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
        <label className="f">Initial password (15–128 characters)<input type="password" autoComplete="new-password" name="password" minLength={15} maxLength={128} required /></label>
        <button className="b">Create account &amp; generate ID</button>
      </form>
      {!meta.departments.length && <p>Create a department in Setup first.</p>}
      <p role="status">{message}</p>
    </div>
    <div className="card"><div className="head"><h2>Employees & departments</h2><input aria-label="Search employees" placeholder="Search name, ID or team" value={search} onChange={e=>setSearch(e.target.value)}/></div>
      <table><thead><tr><th>Name</th><th>Employee ID</th><th>Department</th><th>Role</th><th>Access & location</th></tr></thead>
      <tbody>{meta.users.filter(u=>[u.name,u.username,dname(u.dept_id)].join(' ').toLowerCase().includes(search.toLowerCase())).map(u=>
        <tr key={u.id}><td>{u.name}</td><td>{u.username}</td><td>{dname(u.dept_id)||'All'}</td><td>{roleLabel(u.role, u.hr)}</td>
        <td>{(u.role==='worker'||(u.role==='manager'&&me.role==='admin')) && <label><input type="checkbox" checked={u.role==='worker'?u.remote:u.hr} onChange={async e=>{
          const value=e.target.checked;
          try {await api('users/mode',{id:u.id,remote:value,hr:value});await refreshMeta()}catch(error){setMessage(msgOf(error))}
        }}/>{u.role==='worker'?' Work from home':' HR & Finance access'}</label>}{me.role==='admin'&&u.id!==me.id&&<button className='icon-btn remove' aria-label={'Delete '+u.name} onClick={()=>del('user',u.id,'Delete '+u.name+' and their attendance, leave, payroll and task records?')}><Ico d={TRASH}/></button>}</td></tr>)}</tbody></table>
    </div>
  </>
}

function Projects(props:ViewProps){return <Planner {...props} kind="project"/>}
function Calendar(props:ViewProps){return <Planner {...props} kind="post"/>}
function Planner({kind,me,meta,dname}:ViewProps & {kind:Plan['kind']}) {
  const [data,load,error]=useData<Plan[]>('plans');
  const [goals]=useData<Goal[]>(kind==='project'?'goals':null);
  const [date,setDate]=useState(todayStr());
  const [message,setMessage]=useState('');
  const [members,setMembers]=useState<number[]>([]);
  const [channel,filterChannel]=useState('');
  const [dayOnly,only]=useState(false);
  const posts=kind==='post', month=date.slice(0,7);
  const items=data?.filter(p=>p.kind===kind && (!posts||(p.due.startsWith(month)&&(!channel||p.channel===channel))))||[];
  const first=new Date(month+'-01T12:00:00');
  const days=new Date(first.getFullYear(),first.getMonth()+1,0).getDate();
  const [assignment,assign]=useState<Fields|null>(null);
  const edit=posts?me.marketing:me.role!=='worker';
  const shift=(n:number)=>{first.setMonth(first.getMonth()+n);setDate(first.toLocaleDateString('sv-SE'))};
  async function save(path:string,body:unknown,form?:HTMLFormElement){
    try{await api(path,body);form?.reset();if(form){setMembers([]);filterChannel('')}setMessage('');await load()}catch(e){setMessage(msgOf(e))}
  }
  return <>
    {assignment&&data&&goals&&<Assignment initial={assignment} records={[]} meta={me.role==='admin'?meta:{...meta,users:meta.users.filter(u=>u.dept_id===me.dept_id)}} projects={data} goals={goals} close={()=>assign(null)} saved={()=>{assign(null);window.dispatchEvent(new Event('work-update'))}}/>}
    {posts&&<div className="head"><h2>Marketing schedule</h2><span className="mute">Content calendar · Marketing</span></div>}
    <div className="stats">{[[posts?'Posts this month':'Projects',items.length],[posts?'Scheduled':'In progress',items.filter(p=>!p.finished).length],[posts?'Published':'Completed',items.filter(p=>p.finished).length],['Overdue',items.filter(p=>!p.finished&&p.due&&p.due<todayStr()).length]].map(([title,total])=><div key={title}><span>{title}</span><b>{total}</b></div>)}</div>
    {edit&&<details className="card composer" open={!posts}><summary>{posts?'Schedule content':'New project'}</summary>
      <form className="fields" onSubmit={e=>{e.preventDefault();save('plans',{...Object.fromEntries(new FormData(e.currentTarget)),kind,due:date,members},e.currentTarget)}}>
        <label className="f">Title<input required name="title"/></label>
        {posts&&<label className="f">Channel<input name="channel" required placeholder="Instagram, blog…"/></label>}
        {me.role==='admin'&&<label className="f">Department<select required name="dept_id">{meta.departments.filter(d=>!posts||d.name.trim().toLowerCase()==="marketing").map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select></label>}
        <label className="f">{posts?'Publish date':'Deadline'}<input type="date" required value={date} onChange={e=>e.target.value&&setDate(e.target.value)}/></label>
        {me.role==='worker'?<p>Assigned to {me.name}</p>:<MemberPicker meta={posts?{...meta,users:meta.users.filter(u=>dname(u.dept_id).trim().toLowerCase()==='marketing')}:me.role==='admin'?meta:{...meta,users:meta.users.filter(u=>u.dept_id===me.dept_id)}} selected={members} onChange={setMembers}/>}
        <button className="b">{posts?'Schedule':'Add project'}</button>
      </form></details>}
    <div className="card">
      {posts?<><div className="head"><button className="b ghost" aria-label="Previous month" onClick={()=>shift(-1)}>‹</button><h2>{first.toLocaleString('en',{month:'long',year:'numeric'})}</h2><button className="b ghost" aria-label="Next month" onClick={()=>shift(1)}>›</button></div>
        <div className="row"><button className="b ghost sm" onClick={()=>{setDate(todayStr());only(true)}}>Today</button>
          <select aria-label="Filter channel" value={channel} onChange={e=>filterChannel(e.target.value)}><option value="">All channels</option>{[...new Set(data?.filter(p=>p.kind==='post').map(p=>p.channel))].map(c=><option key={c}>{c}</option>)}</select>
          <span className="mute">Select a day to see its posts or schedule one.</span></div>
        <div className="planner">{['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map(d=><b key={d}>{d}</b>)}
        {Array.from({length:days},(_,i)=>{
          const day=month+'-'+String(i+1).padStart(2,'0');
          const scheduled=items.filter(p=>p.due===day);
          return <button key={day} style={i===0?{gridColumnStart:first.getDay()+1}:undefined} aria-pressed={day===date} onClick={()=>{setDate(day);only(true)}}>{i+1}{scheduled.map(p=><span key={p.id} className={p.finished?"published":"scheduled"} title={p.channel+" · "+p.title}>{p.finished?'✓ ':''}{p.channel} · {p.title}</span>)}</button>
        })}</div><div className="head"><h2>{dayOnly?date:'Monthly schedule'}</h2><button className="b ghost sm" onClick={()=>only(!dayOnly)}>{dayOnly?'Show full month':'Selected day'}</button></div>
        {dayOnly&&items.length>0&&!items.some(p=>p.due===date)&&<p>No posts on this date.</p>}</>:<h2>Project progress</h2>}
      <div role="alert" className="err">{message||error}</div>
      {!items.length&&<p className="mute">{!data?'Loading…':posts?'No content scheduled this month.':'No projects yet. Add a project, then link goals in Goals & tasks.'}</p>}
      {items.filter(p=>!posts||!dayOnly||p.due===date).map(p=>{
        const linked=goals?.filter(g=>g.project_id===p.id)||[];
        return <article className="plan" key={p.id}>
          <div><strong>{p.title}</strong><div>{[p.company,p.area,p.names.join(', ')].filter(Boolean).join(' · ')}</div><div className="mute">{p.due||'No deadline'} · {p.departments.map(id=>dname(id)).join(', ')} {p.channel} · {p.finished?(posts?'Published':'Completed'):(posts?'Scheduled':p.stage==='Completed'?'Active':p.stage||'Active')}</div>
          {!posts&&<>{p.instructions&&<div className="assignmentNote">{p.instructions}</div>}
            <div className="projectCompletion"><progress aria-label="Project progress" value={p.task_done} max={p.task_total||1}/>{p.task_total?Math.round(100*p.task_done/p.task_total)+'% · '+p.task_done+'/'+p.task_total+' tasks':'No tasks yet'}</div>
            {edit&&!p.finished&&p.departments.includes(me.dept_id??-1)&&<button className="b sm" onClick={()=>assign({mode:"goal",project:String(p.id)})}>+ Goal</button>}</>}
          {!posts&&(!linked.length?'No goals linked':linked.map(g=><div className="goalBranch" key={g.id}><b>{g.title}</b> <PriorityField kind="goal" item={g}/> · {g.done}/{g.total} tasks complete
            {g.instructions&&<div className="assignmentNote">{g.instructions}</div>}<Resources kind="goal" item={g}/>
            {edit&&!p.finished&&g.dept_id===me.dept_id&&<button className="b ghost sm" onClick={()=>assign({project:String(p.id),goal:String(g.id)})}>+ Task</button>}</div>))}</div>
          {edit&&(me.role==='admin'||p.dept_id===me.dept_id)&&<div className="row"><Remove kind="plan" id={p.id} name={p.title}/><button className="b ghost sm" onClick={()=>save('plans/status',{id:p.id,finished:!p.finished})}>{p.finished?'Reopen':posts?'Mark published':'Complete'}</button></div>}
        </article>
      })}
    </div>
  </>
}

type Entry={id:number;day:string;reference:string;party:string;direction:string;amount:number;rate:number;tax:number;interstate:boolean|null};
const rupees=(value:number)=>(value/100).toLocaleString('en-IN',{style:'currency',currency:'INR'});
function Ledger(){
  const [data,load,error]=useData<Entry[]>('ledger');
  const [month,setMonth]=useState(todayStr().slice(0,7));
  const [message,setMessage]=useState('');
  const [query,search]=useState('');
  const [direction,filter]=useState('');
  const [base,setBase]=useState('');
  const [rate,setRate]=useState('');
  const [busy,setBusy]=useState(false);
  const entries=data?.filter(r=>r.day.startsWith(month))||[];
  const rows=entries.filter(r=>(!direction||r.direction===direction)&&[r.reference,r.party].join(' ').toLowerCase().includes(query.toLowerCase()));
  const sum=(type:string,key:'tax'|'amount')=>entries.reduce((n,r)=>n+(r.direction===type?r[key]:0),0);
  const headers=['Date','Reference','Party','Type','Taxable ₹','GST %','CGST ₹','SGST ₹','IGST ₹','GST ₹','Total ₹'];
  const split=(r:Entry)=>r.interstate===null?[undefined,undefined,undefined]:r.interstate?[0,0,r.tax]:[Math.floor(r.tax/2),Math.ceil(r.tax/2),0];
  const amount=Math.round(+base*100),tax=Math.round(amount*Math.round(+rate*100)/10000);
  return <>
    <div className="card">
      <div className="head"><h2>Monthly accounts</h2><input type="month" aria-label="Reporting month" value={month} onChange={e=>e.target.value&&setMonth(e.target.value)}/></div>
      <div className="stats">{(['Sale','Purchase'] as const).flatMap(d=>[<div key={d}><span>{d}s before tax</span><b>{rupees(sum(d,'amount'))}</b></div>,<div key={d+'gst'}><span>GST on {d.toLowerCase()}s</span><b>{rupees(sum(d,'tax'))}</b></div>])}</div>
      <div className="head"><strong>Sales less purchases before tax</strong><strong>{rupees(sum('Sale','amount')-sum('Purchase','amount'))}</strong></div>
    </div>
    <details className="card composer" open={!entries.length}><summary>Record an invoice</summary>
      <form className="fields" onSubmit={async e=>{
        e.preventDefault();const form=e.currentTarget,entry=Object.fromEntries(new FormData(form));
        setBusy(true);
        try{await api('ledger',{...entry,interstate:entry.supply==='Interstate'});setMonth(String(entry.day).slice(0,7));form.reset();setBase('');setRate('');filter('');search('');setMessage('');await load()}catch(err){setMessage(msgOf(err))}finally{setBusy(false)}
      }}>
        <label className="f">Type<select name="direction"><option>Sale</option><option>Purchase</option></select></label>
        <label className="f">Date<input type="date" name="day" defaultValue={todayStr()} required/></label>
        <label className="f">Invoice reference<input name="reference" required/></label>
        <label className="f">Customer or vendor<input name="party" required/></label>
        <label className="f">Supply<select name="supply"><option>Within state</option><option>Interstate</option></select></label>
        <label className="f">Before tax (₹)<input type="number" min=".01" step=".01" name="amount" value={base} onChange={e=>setBase(e.target.value)} required/></label>
        <label className="f">GST (%)<input name="rate" type="number" min="0" step=".01" max="100" value={rate} onChange={e=>setRate(e.target.value)} required/></label>
        <div>GST {rupees(tax)}<br/><b>Total {rupees(amount+tax)}</b></div>
        <button disabled={busy} className="b">Save invoice</button>
      </form>
    </details>
    <div className="err" role="alert">{message||error}</div>
    <div className="card"><div className="head"><h2>Invoices · {rows.length}</h2>
      <input type="search" placeholder="Search invoice or party" aria-label="Search invoices" value={query} onChange={e=>search(e.target.value)}/>
      <select aria-label="Invoice type" value={direction} onChange={e=>filter(e.target.value)}><option value="">All invoices</option><option>Sale</option><option>Purchase</option></select>
      <button className="b ghost" disabled={!rows.length} onClick={()=>csv('accounts-'+month+'.csv',headers,rows.map(r=>[r.day,r.reference,r.party,r.direction,r.amount/100,r.rate,...split(r).map(n=>n===undefined?n:n/100),r.tax/100,(r.amount+r.tax)/100]))}>Export CSV</button></div>
      {!!rows.length&&<table><thead><tr><th>Invoice</th><th>Party</th><th>Type</th><th>Taxable</th><th>GST</th><th>Total</th><th></th></tr></thead>
      <tbody>{rows.map(r=><tr key={r.id}><td><b>{r.reference}</b><div className="mute">{r.day}</div></td><td>{r.party||'—'}</td><td><Pill s={r.direction==='Sale'?'sale':'purchase'}/></td><td>{rupees(r.amount)}</td><td>{rupees(r.tax)} · {r.rate}%
        <div className="mute">{r.interstate===null?'Supply unspecified':r.interstate?'IGST':split(r).slice(0,2).map((v,i)=>(i?'SGST ':'CGST ')+rupees(v!)).join(' · ')}</div></td>
        <td><strong>{rupees(r.amount+r.tax)}</strong></td><td><Remove kind="invoice" id={r.id} name={r.reference}/></td></tr>)}</tbody></table>}
      {!rows.length&&<p>{data?'No matching invoices this month.':'Loading…'}</p>}
    </div>
  </>
}

function MemberPicker({meta,selected,onChange}:{meta:Meta;selected:number[];onChange:(ids:number[])=>void}){
  const [query,setQuery]=useState('');
  const people=meta.users.filter(p=>p.role!=='admin');
  return <fieldset className="members"><legend>Assign to {selected.length?' · '+selected.length:''}</legend>
    {people.length>6&&<input type="search" placeholder="Find an employee" value={query} onChange={e=>setQuery(e.target.value)}/>}
    {!people.length&&<span>Add an employee in the Employees section first.</span>}
    {people.filter(p=>selected.includes(p.id)||p.name.toLowerCase().includes(query.toLowerCase())).map(p=>
      <label key={p.id} title={p.username}><input type="checkbox" checked={selected.includes(p.id)} onChange={e=>onChange(e.target.checked?[...selected,p.id]:selected.filter(id=>id!==p.id))}/>{p.name}</label>)}
  </fieldset>
}

function Remove({kind,id,name}:{kind:ItemKind;id:number;name:string}){
  const del=useContext(Del);
  return <button type="button" className="icon-btn remove" title={'Delete '+name} aria-label={'Delete '+name} onClick={()=>del(kind,id,'Delete '+name+'?')}><Ico d={TRASH}/></button>
}

type Mark={status:string;saved:boolean;manual?:string;leave?:string;in?:string;out?:string};
type RegisterRow={id:number;name:string;days:Mark[]};
function Register({me}:ViewProps){
  const [month,setMonth]=useState('2026-12');
  const [day,chooseDay]=useState(0);
  const [data,load,error]=useData<{days:string[];rows:RegisterRow[]}>('register?month='+month);
  const [selection,select]=useState<{person:RegisterRow;mark:Mark;date:string}|null>(null);
  const [message,setMessage]=useState('');
  const [query,search]=useState('');
  const [pending,setPending]=useState(false);
  const rows=data?.rows.filter(r=>r.name.toLowerCase().includes(query.toLowerCase()))||[];
  const codes:Record<string,string>={present:'P',absent:'A',half:'½',holiday:'Off',unknown:'—',leave:'L',pending:'…'};
  async function mark(status:string){
    if(!selection)return;
    if(status==='clear'&&!confirm('Delete this day’s punches, location, photo and manual status? This cannot be undone.'))return;
    setPending(true);
    try{await api('register',{date:selection.date,user_id:selection.person.id,status});await load();select(null);setMessage('')}
    catch(e){setMessage(msgOf(e))}finally{setPending(false)}
  }
  return <section className="card">
    <div className="head"><h2>Attendance register</h2>
      <input type="month" aria-label="Register month" value={month} onChange={e=>{if(e.target.value){setMonth(e.target.value);select(null);chooseDay(0)}}}/>
      <input placeholder="Search employees" aria-label="Search employees" value={query} onChange={e=>search(e.target.value)}/>
      <button className="b ghost sm" disabled={!data} onClick={()=>data&&csv('attendance-'+month+'.csv',['Name',...data.days],rows.map(r=>[r.name,...r.days.map(m=>m.status)]))}>Export CSV</button></div>
    <p className="mute">P present · A absent · ½ half day · L paid leave · Off holiday · … pending · — unrecorded before joining. An asterisk marks a manual correction.</p>
    <div role="alert" className="err">{error||message}</div>
    {selection&&<div className="editMark">
      <b>{selection.person.name} · {selection.date}</b>
      <p>{selection.mark.leave?selection.mark.leave+' leave':selection.mark.status} · {selection.mark.in||'No check-in'} / {selection.mark.out||'No check-out'}</p>
      <div className="row">{me.role==='admin'&&!selection.mark.leave&&selection.mark.status!=='holiday'&&<>
        {['present','half','absent'].map(s=><button className="b sm" disabled={pending} key={s} onClick={()=>mark(s)}>{s==='half'?'Half day':s==='present'?'Present':'Absent'}</button>)}
        {selection.mark.saved&&<button className="b bad sm" disabled={pending} onClick={()=>mark('clear')}>Delete record</button>}</>}
        <button className="b ghost sm" onClick={()=>select(null)}>Close</button></div></div>}
    {!!data?.days.length&&<div className="dailyRegister">
      <div className="head"><button className="b ghost sm" aria-label="Previous day" disabled={day===0} onClick={()=>{chooseDay(day-1);select(null)}}>‹</button>
      <select aria-label="Select day" value={day} onChange={e=>{chooseDay(+e.target.value);select(null)}}>{data.days.map((date,i)=><option key={date} value={i}>{new Date(date+'T12:00:00').toLocaleDateString('en-IN',{day:'numeric',weekday:'short',month:'short'})}</option>)}</select>
      <button className="b ghost sm" aria-label="Next day" disabled={day>=data.days.length-1} onClick={()=>{chooseDay(day+1);select(null)}}>›</button></div>
      {rows.map(person=>{const mark=person.days[day];return mark&&<button className="dayStaff" key={person.id} onClick={()=>{select({person,date:data.days[day],mark});setMessage('')}}><b>{person.name}</b><span className={'pill '+mark.status}>{mark.status==='unknown'?'Unrecorded':mark.status}{mark.manual?'*':''}</span></button>})}
    </div>}
    <div className="scrollGrid">
      <div className="registerGrid" style={{gridTemplateColumns:'minmax(138px,1fr) repeat('+((data?.days.length||0)+3)+',40px)'}}>
        <b>Employee</b>{['P','½','A',...data?.days.map(d=>d.slice(-2))||[]].map(d=><strong key={d}>{d}</strong>)}
        {rows.map(r=><div className="registerRow" key={r.id}><b>{r.name}</b>
          {['present','half','absent'].map(s=><strong key={s}>{r.days.filter(d=>d.status===s).length}</strong>)}
          {r.days.map((m,i)=><button key={i} className={'pill '+m.status} title={r.name+' · '+data!.days[i]+' · '+m.status} onClick={()=>{setMessage('');chooseDay(i);select({person:r,date:data!.days[i],mark:m})}}>{codes[m.status]}{m.manual?'*':''}</button>)}</div>)}
      </div>
    </div>
    {!data?<p>Loading attendance…</p>:!rows.length?<p>No matching employees</p>:<p className="mute">Select a day to see details. Absences after joining follow the configured shift rules. Use History for punch times.</p>}
  </section>
}

function TechOverview({me}:ViewProps){
  const [plans,,planError]=useData<Plan[]>('plans');
  const [tasks,refresh,error]=useData<Task[]>('tasks');
  const [filter,setFilter]=useState('Active');
  if(error||planError)return <p role="alert">{error||planError}</p>;
  if(!tasks||!plans)return <p role="status">Loading project work…</p>;
  const mine=tasks.filter(t=>t.assignee_id===me.id);
  const open=mine.filter(t=>t.status==='open'||t.status==='not_done');
  const today=todayStr();
  const groups:Record<string,Task[]>={
    Active:open,
    Overdue:open.filter(t=>t.due&&t.due<today),
    'Due today':open.filter(t=>t.due===today),
    'In review':mine.filter(t=>t.status==='submitted'),
    Completed:mine.filter(t=>t.status==='done')
  };
  const active=plans.filter(p=>p.kind==='project'&&!p.finished);
  return <>
    <section className="card">
      <div className="head"><h2>My delivery schedule</h2><span className="mute">{me.department} · {me.name}</span></div>
      <div className="tabs">{Object.entries(groups).map(([name,items])=>
        <button key={name} aria-pressed={filter===name} className={filter===name?'b':'b ghost'} onClick={()=>setFilter(name)}>{name} ({items.length})</button>)}</div>
      <TaskTable list={[...groups[filter]].sort((a,b)=>(a.due||'9999').localeCompare(b.due||'9999'))} mine onChange={refresh}/>
    </section>
    <section className="card"><h2>Active projects</h2>
      {active.length===0&&<p className="mute">No active projects assigned to you or your department.</p>}
      {active.map(p=><article className="plan" key={p.id}><div><strong>{p.title}</strong><div className="mute">{[p.company,p.area,p.names.join(', ')].filter(Boolean).join(' · ')}</div></div>
        <span className={p.due&&p.due<today?'pill absent':'pill submitted'}>{p.due&&p.due<today?'Overdue':p.due?'Due':'No deadline'} {p.due}</span></article>)}
    </section>
  </>
}
