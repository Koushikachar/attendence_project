'use client';
import {PriorityField,ProposalQueue,type Proposal} from './WorkReview';
import {Resources} from './Resources';
import {Companies,Profiles} from './Portfolio';
import {useState,useEffect} from 'react';
import type {ReactNode} from 'react';
import type {Goal,Me,Meta,Task,TodayRow,Leaves} from '../lib/types';
import {api,msgOf,useData} from './client';
import {Assignment,blank,dateLabel,DaySelect,Editor,Modal,Reports,today,type Entry,type Project} from './DeskForms';
import {Financials,money,Skyline,Timer,totals,type Invoice} from './DeskVisuals';

export const groups:Record<string,string[]>={
 Workspace:['Overview','My workspace','Daily planner','Calendar','Inbox'],
 Management:['Task management','Employees','Daily reports','Meetings','Approvals','SOP library'],
 Business:['Business portfolio','Finance & cash flow','Goals & OKRs','Projects & roadmap','Content calendar','Accounts & GST'],
 'People operations':['Dashboard','Today','Register','Leave','Performance','Report','Payslip','History','Setup']
};
export const names:Record<string,string>={Dashboard:'Attendance overview',Employees:'Team management',Today:'Team attendance',Register:'Attendance register',Report:'Payroll report',History:'Attendance history',Setup:'Settings'};
export const paths:Record<string,string>={
 Overview:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
 'My workspace':'M3 8h18v12H3zM8 8V4h8v4M3 13h18M10 13v2h4v-2',
 'Daily planner':'M4 6l2 2 4-5M4 16l2 2 4-5M13 6h8M13 16h8',
 Calendar:'M4 5h16v16H4zM8 3v5M16 3v5M4 11h16',
 Inbox:'M3 13l3-9h12l3 9v7H3zM3 13h5l2 3h4l2-3h5',
 'Task management':'M9 11l3 3 8-8M20 12v8H4V4h11',
 'Daily reports':'M5 3h10l4 4v14H5zM9 11h6M9 15h6',
 Meetings:'M3 6h12v12H3zM15 10l6-3v10l-6-3',
 Approvals:'M3 12l9-9 9 9-9 9zM9 12l2 2 4-4',
 'SOP library':'M3 5q5-2 9 1 4-3 9-1v14q-5-2-9 1-4-3-9-1zM12 6v14',
 'Business portfolio':'M3 21h18M5 21V4h10v17M15 10h5v11M9 8h2M9 12h2M9 16h2',
 'Finance & cash flow':'M3 17l6-6 4 4 8-10M15 5h6v6',
 'Goals & OKRs':'M21 12a9 9 0 11-18 0 9 9 0 0118 0M16 12a4 4 0 11-8 0 4 4 0 018 0M12 12l8-8',
 'Projects & roadmap':'M3 5h6v5H3zM15 14h6v5h-6zM9 7h6v4M8 13v4h7'
};
type Props={me:Me;meta:Meta;page:string;go:(p:string)=>void;children:ReactNode;tools:ReactNode;table:(rows:Task[],reload:()=>void)=>ReactNode;remove:(id:number)=>void};
const privateActions=['Personal task','Schedule','Priority'];
const percent=(n:number,d:number)=>d?Math.round(n/d*100):0;
const complete=(e:Entry)=>e.status==='Completed';
const toProject=(p:Project):Entry=>({kind:'Project',id:p.id,title:p.title,day:p.due,status:p.finished?'Completed':p.details?.status==='Completed'?'Active':p.details?.status||'Active',fields:{...p.details,dept_id:String(p.dept_id)},departments:p.departments,members:p.members});
function NavigationDate(){
 const [clock,setClock]=useState(new Date());
 useEffect(()=>{const id=setInterval(()=>setClock(new Date()),30000);return()=>clearInterval(id)},[]);
 return <span>{clock.toLocaleString('en-IN',{weekday:'long',day:'numeric',month:'long',year:'numeric',hour:'2-digit',minute:'2-digit',timeZone:'Asia/Kolkata'})} IST</span>
}
export function AdminDesk({me,meta,page,go,children,tools,table,remove}:Props){
 const [records,refresh,error]=useData<Entry[]>('workspace');
 const [tasks,reloadTasks,taskError]=useData<Task[]>('tasks');
 const [plans,reloadPlans,projectError]=useData<Project[]>('plans');
 const [proposals]=useData<Proposal[]>('proposals');
 const [goals,reloadGoals]=useData<Goal[]>('goals');
 const refreshProgress=async()=>{await Promise.all([reloadTasks(),reloadGoals(),reloadPlans()])};
 const [attendance]=useData<TodayRow[]>('today');
 const [leave]=useData<Leaves>('leaves');
 const [ledger]=useData<Invoice[]>('ledger');
 const [day,setDay]=useState(today),[month,setMonth]=useState(today().slice(0,7)),[mode,setMode]=useState('Actual');
 const [business,setBusiness]=useState(''),[vertical,setVertical]=useState('');
 const [edit,open]=useState<Entry|null>(null),[message,warn]=useState('');
 const [assign,setAssign]=useState<Record<string,string>|null>(null),[feedback,confirmAction]=useState('');
 useEffect(()=>{if(feedback){const id=setTimeout(()=>confirmAction(''),4000);return()=>clearTimeout(id)}},[feedback]);
 const [search,showSearch]=useState(false),[query,find]=useState('');
 const [person,who]=useState(''),[dept,department]=useState(''),[status,filter]=useState(''),[project,pick]=useState(''),[sort,order]=useState('Due date'),[layout,view]=useState('List');
 const [agenda,setAgenda]=useState(false);
 const [night,toggle]=useState(false);
 useEffect(()=>{toggle(localStorage.getItem('admin-skin')==='night')},[]);
 useEffect(()=>{
  document.querySelector('.adminShell')?.classList.toggle('night',night);
  const key=(e:KeyboardEvent)=>{if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();showSearch(true)}};
  window.addEventListener('keydown',key);
  return()=>window.removeEventListener('keydown',key)
 },[night]);
 useEffect(()=>{if(page==='Projects & roadmap')setVertical('');who('');department('');filter('');pick('');warn('');view('List')},[page]);
 const list=records||[],businesses=list.filter(r=>r.kind==='Business'),verticals=list.filter(r=>r.kind==='Vertical'&&(!business||r.fields.business===business));
 function inScope(f?:Entry['fields']){return (!business||f?.business===business)&&(!vertical||f?.vertical===vertical)}
 const entries=list.filter(e=>inScope(e.fields)||['Review','Focus','Schedule','Priority','Daily report'].includes(e.kind));
 const projects=(plans||[]).filter(p=>p.kind==='project'&&inScope(p.details));
 const matchProject=(id:number|null)=>projects.some(p=>p.id===id);
 const work=(tasks||[]).filter(t=>(!business||String(t.business_id)===business)&&(!vertical||String(t.vertical_id)===vertical));
 const ctx={entries:list,meta,business,vertical,projects,tasks:work,open,erase,projectRow,
   assign:(business:string,vertical:string,id?:number)=>setAssign({business,vertical,project:id?String(id):''}),
   select:(company:string,area:string)=>{setBusiness(company);setVertical(area);go('Business portfolio')}
 };
 const team=meta.users.filter(u=>u.role!=='admin');
 const pending=work.filter(t=>t.status==='submitted');
 const absences=leave?.rows.filter(r=>r.status==='pending')||[];
 const approvals=entries.filter(r=>r.kind==='Approval'&&r.status==='Pending');
 const reports=entries.filter(r=>r.kind==='Daily report'&&r.day===day);
 const saving=()=>{confirmAction('Changes saved');open(null);warn('');void refresh();void reloadPlans();window.dispatchEvent(new Event('work-update'))};
 const add=(kind:string,date=day)=>{
   if(kind==='Priority'&&list.filter(r=>r.kind===kind&&r.day===date).length>=me.config.priorityLimit){warn('Daily priority limit reached ('+me.config.priorityLimit+')');return}
   open(blank(kind,date,{business,vertical}))
 };
 async function update(e:Entry,next:string){
   try{await api('workspace',{...e,status:next});await refresh()}catch(e){warn(msgOf(e))}
 }
 async function erase(e:Entry){
   if(!confirm('Permanently delete '+e.title+'?'))return;
   try{await api('workspace/remove',{id:e.id});await refresh();if(String(e.id)===business){setBusiness('');setVertical('')}if(String(e.id)===vertical)setVertical('');warn('')}catch(x){warn(msgOf(x))}
 }
 function row(e:Entry){
   const tick=privateActions.includes(e.kind);
   return <div key={e.id} className="deskRow">
    {tick&&<input type="checkbox" aria-label={'Complete '+e.title} checked={complete(e)} onChange={()=>update(e,complete(e)?'Active':'Completed')}/>}
    <div className="grow"><strong className={complete(e)&&tick?'strike':''}>{e.fields.start&&e.kind!=='Project'?e.fields.start+' – '+e.fields.end+'  ':''}{e.title}</strong>
    <small>{e.kind} · {dateLabel(e.day)}{!tick?' · '+e.status:''}</small>
    {e.fields.target&&<p>{e.fields.target}</p>}
    {e.fields.progress&&<progress max="100" value={+e.fields.progress}/>}
    {e.fields.notes&&<p>{e.fields.notes}</p>}
    {(e.fields.location||e.fields.attendees)&&<p>{[e.fields.location,e.fields.attendees].filter(Boolean).join(' · ')}</p>}
    {e.kind==='Review'&&<p>{[e.fields.achieved,e.fields.challenges,e.fields.tomorrow].filter(Boolean).join(' · ')}</p>}
    {['Forecast','Actual'].includes(e.kind)&&<p>{businesses.find(b=>String(b.id)===e.fields.business)?.title||'Company'} · {verticals.find(v=>String(v.id)===e.fields.vertical)?.title} · Sales {money(+e.fields.sales)} · Result {money(totals([e]).result)}</p>}
    {e.kind==='Approval'&&e.status==='Pending'&&<div className="deskActions">{['Approved','Rejected'].map(s=><button className="b ghost sm" key={s} onClick={()=>update(e,s)}>{s==='Approved'?'Approve':'Reject'}</button>)}</div>}
    </div>
    <button className="deskLink" onClick={()=>open(e)}>Edit</button><button aria-label={'Delete '+e.title} className="deskLink delete" onClick={()=>erase(e)}>×</button>
   </div>
 }
 function panel(title:string,kinds:string[],onDay=false,source=entries){
   const rows=source.filter(e=>kinds.includes(e.kind)&&(!onDay||e.day===day)).sort((a,b)=>(a.fields.start||a.day).localeCompare(b.fields.start||b.day));
   return <section className="panel"><div className="deskHeading"><h2>{title}</h2><div className="deskActions">{kinds.map(k=><button key={k} className="deskLink" onClick={()=>add(k,['Forecast','Actual'].includes(k)?month+'-01':day)}>+ {k}</button>)}</div></div>
    {rows.map(row)}{!rows.length&&<p className="deskEmpty">No entries {onDay?'for this date':'yet'}.</p>}</section>
 }
 const allPages=Object.values(groups).flat();
 const searchResults=[
  ...allPages.map(p=>({title:names[p]||p,type:'Page',run:()=>go(p)})),
  ...list.map(r=>({title:r.title,type:r.kind,run:()=>open(r)})),
  ...(tasks||[]).map(t=>({title:t.title+' · '+t.assignee,type:'Task',run:()=>go('Task management')})),
  ...(plans||[]).map(p=>({title:p.title,type:p.kind,run:()=>p.kind==='project'?open(toProject(p)):go('Content calendar')})),
  ...meta.users.map(p=>({title:p.name,type:'Employee',run:()=>go('Employees')})),
  ...(goals||[]).map(g=>({title:g.title,type:'Goal',run:()=>go('Goals & OKRs')})),
  ...(ledger||[]).map(i=>({title:i.reference+' '+i.party,type:'Invoice',run:()=>go('Accounts & GST')}))
 ].filter(r=>(r.title+' '+r.type).toLowerCase().includes(query.toLowerCase())).slice(0,35);
 const dateTools=<DaySelect day={day} select={setDay}/>;
 const finance=<Financials rows={entries} ledger={ledger||[]} mode={mode} setMode={setMode} month={month} setMonth={setMonth} more={()=>go('Accounts & GST')} edit={()=>add(mode,month+'-01')} scoped={!!business}/>;
 const quick=(name:string,text:string)=><button className="deskLink" onClick={()=>go(name)}>{text} →</button>;
 const schedule=entries.filter(r=>r.day===day&&r.kind==='Schedule');
 const priority=entries.filter(r=>r.day===day&&r.kind==='Priority');
 const attended=attendance?.filter(a=>a.check_in).length||0;
 const closed=work.filter(t=>t.status==='done').length;
 const progress=percent(closed,work.length);
 const currentDay=today();
 const urgent=work.filter(t=>t.due&&t.due<=currentDay&&['open','not_done'].includes(t.status));
 function overview(){
  const hr=Number(new Date().toLocaleString('en-GB',{hour:'2-digit',hourCycle:'h23',timeZone:'Asia/Kolkata'}));
  return <>
   <section className="deskHero"><Skyline/><div><NavigationDate/><h1>Good {hr<12?'morning':hr<17?'afternoon':'evening'}, {me.name.split(' ')[0]}</h1>
    <p>{attended} of {team.length} employees checked in · {urgent.length} tasks due or overdue</p>
    <div className="deskActions"><button className="b" onClick={()=>setAssign({business,vertical})}>＋ New task</button><button className="b" onClick={()=>go('Daily planner')}>Plan my day →</button></div></div></section>
   <div className="deskMetrics">{([
     ['Team attendance',attended+' / '+team.length,'Today','Checked in today'],
     ['Active projects',projects.filter(p=>!p.finished&&(!p.details?.status||['Active','Completed'].includes(p.details.status))).length,'Projects & roadmap','View roadmap'],
     ['Task completion',progress+'%','Task management',closed+' of '+work.length+' complete'],
     ['Needs approval',pending.length+approvals.length+absences.length+(proposals?.filter(p=>p.status==='pending').length||0),'Approvals','Review requests']
    ] as const).map(([label,value,link,help],i)=><button key={label} onClick={()=>go(link)}><span>{label}</span><i>{['◷','▤','✓','◇'][i]}</i><b>{value}</b><small>{help} ↗</small></button>)}</div>
   <Companies ctx={ctx} compact/>
   <div className="deskSplit"><section className="panel"><div className="deskHeading"><h2>Team activity</h2>{quick('Employees','Team')}</div>
    {attendance?.map(a=><div key={a.id} className="deskRow"><span className="monogram">{a.name.slice(0,1)}</span><div className="grow"><b>{a.name}</b><small>{meta.departments.find(d=>d.id===a.dept_id)?.name}</small></div><span className={'pill '+a.status}>{a.status}</span></div>)}
    {!team.length&&quick('Employees','Add employees')}</section>
    <section className="panel"><div className="deskHeading"><h2>Workload</h2>{quick('Task management','All tasks')}</div>
      <div className="workChart"><div className="ring" style={{background:'conic-gradient(var(--brand) '+progress+'%, #e6ecee 0)'}}><b>{progress}%</b></div>
      <div className="grow">{[['open','Open'],['submitted','In review'],['not_done','Revisions'],['done','Completed']].map(([s,t])=><div key={s}><span>{t}</span><b>{work.filter(x=>x.status===s).length}</b></div>)}</div></div>
      <div className="deskHeading"><b>Daily reports</b>{quick('Daily reports',list.filter(e=>e.kind==='Daily report'&&e.day===currentDay).length+' submitted')}</div>
    </section></div>
   {finance}
   <div className="deskSplit">{panel('My schedule',['Schedule'],true)}{panel('Ideas & decisions',['Idea','Decision'])}</div>
  </>
 }
 function portfolio(){
  const figures=entries.filter(r=>r.kind===mode&&r.day.startsWith(month));
  return <><Companies ctx={ctx}/><section className="panel"><h2>Monthly performance · {mode}</h2>
    {[...businesses,...verticals].filter(r=>r.kind==='Business'?(!business||String(r.id)===business):(!vertical||String(r.id)===vertical)).map(r=>{
      const amounts=figures.filter(f=>f.fields[r.kind==='Business'?'business':'vertical']===String(r.id));
      const values=totals(amounts);
      return <div className="deskRow" key={r.id}><strong>{r.title}</strong><span>{amounts.length?money(values.sales)+' sales · '+money(values.result)+' result':'—'}</span></div>
    })}</section>{finance}</>
 }
 function goalRow(g:Goal,nested=false){
   const active=projects.some(p=>p.id===g.project_id&&!p.finished);
   const children=work.filter(t=>t.goal_id===g.id);
   return <div className="goalBranch" key={g.id}>
    <div className="deskHeading">
      <div className="grow">{!nested&&<small>{g.project||'Unlinked goal'}</small>}<strong>{g.title}</strong><PriorityField item={g} kind="goal"/>
        <small>{[g.names.join(', '),dateLabel(g.end_date),g.done+'/'+g.total+' complete'].filter(Boolean).join(' · ')}</small>
      </div>
      {active&&<button className="b ghost sm" onClick={()=>setAssign({project:String(g.project_id),goal:String(g.id)})}>+ Task</button>}
    </div>
    {g.instructions&&<div className="assignmentNote">{g.instructions}</div>}<Resources kind="goal" item={g}/>
    {children.length>0&&<details><summary>Tasks ({children.length})</summary>
     {children.map(t=><div key={t.id} className="deskRow"><div className="grow">{t.title} <PriorityField item={t} kind="task"/><small>{t.assignee} · {t.status.replace('_',' ')}</small>{t.instructions&&<div className="assignmentNote">{t.instructions}</div>}<Resources kind="task" item={t}/></div></div>)}
    </details>}
   </div>
 }
 function projectRow(p:Project){
  const total=p.task_total,done=p.task_done;
  const owner=p.details?.owner;
  const lead=list.find(e=>'profile-'+e.id===owner)?.title||meta.users.find(u=>String(u.id)===owner)?.name||(owner==='0'?me.name:'');
  const pct=total?percent(done,total):0;
  const item=toProject(p);
  return <article className="projectTree" key={p.id}><div className="deskRow"><div className="grow"><strong>{p.title}</strong>
    <small>{[businesses.find(b=>String(b.id)===p.details?.business)?.title,meta.departments.filter(d=>p.departments.includes(d.id)).map(d=>d.name).join(', '),lead&&'Owner · '+lead,p.names.filter(n=>n!==lead).join(', '),p.due?dateLabel(p.due):'No deadline'].filter(Boolean).join(' · ')}</small>
    {p.details?.notes&&<p>{p.details.notes}</p>}
    {p.details?.instructions&&<div className="assignmentNote">{p.details.instructions}</div>}
    <progress aria-label="Approved tasks" max="100" value={pct}/><small>{pct}% · {item.status}{total?' · '+done+'/'+total+' tasks':' · No tasks yet'}</small></div>
    {!p.finished&&<button className="b ghost sm" onClick={()=>setAssign({project:String(p.id),mode:"goal"})}>+ Goal</button>}
    <button className="deskLink" onClick={()=>open(item)}>Edit</button><button className="deskLink delete" aria-label={'Delete '+p.title} onClick={()=>remove(p.id)}>×</button>
  </div>{goals?.filter(g=>g.project_id===p.id).map(g=>goalRow(g,true))}</article>
 }
 function management(roadmap:boolean){
  const rows=work.filter(t=>(!person||t.assignee_id===+person)&&(!dept||+dept===t.dept_id)&&(!status||t.status===status)&&(!project||t.project_id===+project));
  const current=projects.filter(p=>(!person||p.members.includes(+person))&&(!dept||p.departments.includes(+dept))&&(!status||status===toProject(p).status));
  const options=roadmap?['Active','Unconfirmed','On hold','Completed']:['open','submitted','not_done','done'];
  const controls=<div className="deskActions">
    {!roadmap&&quick('Goals & tasks','Goals & recurring tasks')}
    <select aria-label="Layout" value={layout} onChange={e=>view(e.target.value)}><option>List</option><option>Board</option></select>
    <select aria-label="Employee" value={person} onChange={e=>who(e.target.value)}><option value="">Everyone</option>{team.map(u=><option key={u.id} value={u.id}>{u.name}</option>)}</select>
    <select aria-label="Status" value={status} onChange={e=>filter(e.target.value)}><option value="">All statuses</option>{options.map(s=><option key={s} value={s}>{s==='not_done'?'Changes requested':s}</option>)}</select>
    <select aria-label="Sort" value={sort} onChange={e=>order(e.target.value)}><option>Due date</option><option>Title</option></select>
    <select aria-label="Department" value={dept} onChange={e=>department(e.target.value)}><option value="">All departments</option>{meta.departments.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select>
    {!roadmap&&<select aria-label="Project" value={project} onChange={e=>pick(e.target.value)}><option value="">All projects</option>{projects.map(p=><option key={p.id} value={p.id}>{p.title}</option>)}</select>}
   </div>;
  const compare=(a:{title:string;due:string|null},b:{title:string;due:string|null})=>sort==='Title'?a.title.localeCompare(b.title):(a.due||'9999').localeCompare(b.due||'9999');
  return <section className="panel"><div className="deskHeading"><h2>{roadmap?'Projects · '+current.length:'Tasks · '+rows.length}</h2>
   <button className="b" onClick={()=>roadmap?add('Project'):setAssign({business,vertical,project})}>{roadmap?'+ Project':'+ Task'}</button></div>{controls}
   {layout==='List'?roadmap?current.length?current.sort(compare).map(projectRow):<p>No matching projects.</p>:table(rows.sort(compare),refreshProgress):
    <div className="board">{options.filter(s=>!status||status===s).map(s=><section key={s}><h3>{s==='not_done'?'Changes requested':s}</h3>{roadmap?current.filter(p=>toProject(p).status===s).sort(compare).map(projectRow):rows.filter(t=>t.status===s).sort(compare).map(t=><article key={t.id}><strong>{t.title}</strong><PriorityField item={t} kind="task"/>{t.instructions&&<div className="assignmentNote">{t.instructions}</div>}<Resources kind="task" item={t}/><small>{t.assignee} · {t.due||'No deadline'}</small>{t.status==='submitted'&&quick('Approvals','Review')}</article>)}</section>)}</div>}
  </section>
 }
 function calendar(){
  const events=[...entries.filter(r=>['Meeting','Schedule','Event','Objective','Personal task'].includes(r.kind)).map(r=>({day:r.day,title:r.title,kind:r.kind,action:()=>open(r)})),
    ...work.map(t=>({day:t.due,title:t.title,kind:'Task',action:()=>go('Task management')})),
    ...projects.map(p=>({day:p.due,title:p.title,kind:'Project',action:()=>open(toProject(p))})),
    ...(plans||[]).filter(p=>p.kind==='post'&&!business).map(p=>({day:p.due,title:p.title,kind:'Content',action:()=>go('Content calendar')}))];
  const first=new Date(day.slice(0,7)+'-01T12:00:00');
  const length=new Date(first.getFullYear(),first.getMonth()+1,0).getDate();
  function move(n:number){first.setMonth(first.getMonth()+n);setDay(first.toLocaleDateString('sv-SE'))}
  return <section className="panel"><div className="deskHeading">{dateTools}<div className="deskActions"><button className="b ghost" onClick={()=>setAgenda(!agenda)}>{agenda?'Calendar':'Agenda'}</button><button className="b" onClick={()=>add('Event')}>+ Event</button></div></div>
   <div className="deskHeading"><button className="deskLink" onClick={()=>move(-1)}>← Previous</button><h2>{first.toLocaleDateString('en',{month:'long',year:'numeric'})}</h2><button className="deskLink" onClick={()=>move(1)}>Next →</button></div>
   {!agenda&&<div className="planner">{['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map(s=><b key={s}>{s}</b>)}
    {Array.from({length},(_,i)=>{const d=day.slice(0,8)+String(i+1).padStart(2,'0');return <button key={d} aria-pressed={d===day} style={!i?{gridColumnStart:first.getDay()+1}:undefined} onClick={()=>setDay(d)}>{i+1}{events.filter(x=>x.day===d).map((e,j)=><span className="scheduled" key={j}>{e.title}</span>)}</button>})}</div>}
   <h2>{agenda?'Monthly agenda':dateLabel(day)}</h2>
   {events.filter(x=>x.day?.startsWith(agenda?day.slice(0,7):day)).sort((a,b)=>a.day!.localeCompare(b.day!)).map((x,i)=><div className="deskRow" key={i}><span>{x.day} · {x.kind}</span><button className="deskLink" onClick={x.action}>{x.title}</button></div>)}
  </section>
 }
 function content(){
  switch(page){
   case 'Overview':return overview();
   case 'Employees':return <><Profiles ctx={ctx}/>{children}</>;
   case 'Daily planner':{
    const avg=Math.round([schedule,priority].reduce((n,s)=>n+percent(s.filter(complete).length,s.length),0)/Math.max(1,[schedule,priority].filter(s=>s.length).length));
    const monday=new Date(day+'T12:00:00');monday.setDate(monday.getDate()-(monday.getDay()+6)%7);
    const week=monday.toLocaleDateString('sv-SE'),focus=list.find(r=>r.kind==='Focus'&&r.day===week);
    return <>{dateTools}<div className="deskTriple"><section className="panel"><span>Completion</span><h1>{avg}%</h1><progress value={avg} max="100"/></section>
     <section className="panel"><span>Weekly focus</span><h2>{focus?.title||'Set a weekly goal'}</h2><button className="deskLink" onClick={()=>open(focus||blank('Focus',week))}>Edit focus</button></section><Timer key={me.config.focusMinutes} minutes={me.config.focusMinutes}/></div>
     <div className="deskSplit">{panel('Daily schedule',['Schedule'],true)}<div>{panel('Daily priorities',['Priority'],true)}{panel('Daily reflection',['Review'],true)}</div></div></>
   }
   case 'My workspace':return <>{dateTools}<div className="deskSplit">{panel('My tasks',['Personal task'],true)}{panel('My objectives',['Objective'])}{panel('Notes',['Note'])}{panel('Schedule',['Schedule'],true)}{panel('Ideas & decisions',['Idea','Decision'])}{panel('Today’s priorities',['Priority'],true)}</div></>;
   case 'Inbox':return <><div className="panel deskHeading"><b>{pending.length} task reviews · {approvals.length+absences.length} requests · {reports.length} reports on {dateLabel(day)}</b>{quick('Approvals','Review')}</div><Reports me={me} meta={meta}/></>;
   case 'Calendar':return calendar();
   case 'Daily reports':return <Reports me={me} meta={meta}/>;
   case 'Meetings':return <>{dateTools}{panel('Meeting schedule',['Meeting'],true)}{panel('All meetings',['Meeting'])}</>;
   case 'SOP library':return panel('Standard operating procedures',['Procedure']);
   case 'Approvals':return <><ProposalQueue review/>{panel('Approval requests',['Approval'])}<section className="panel"><div className="deskHeading"><h2>Leave requests · {absences.length}</h2>{quick('Leave','Manage leave')}</div>{absences.map(l=><p key={l.id}>{l.person} · {l.from_date} – {l.to_date}</p>)}</section><section className="panel"><h2>Task reviews · {pending.length}</h2>{table(pending,refreshProgress)}</section></>;
   case 'Task management':return management(false);
   case 'Projects & roadmap':return management(true);
   case 'Goals & OKRs':return <><section className="panel"><div className="deskHeading"><h2>Project goals</h2>{quick('Goals & tasks','Manage goals')}<button className="b" onClick={()=>setAssign({business,vertical,mode:'goal'})}>+ Goal</button></div>{goals?.filter(g=>!business||matchProject(g.project_id)).map(g=>goalRow(g))}</section>{panel('Objectives & key results',['Objective'])}</>;
   case 'Business portfolio':return portfolio();
   case 'Finance & cash flow':return <>{finance}{panel('Monthly snapshots',['Actual','Forecast'],false,entries.filter(r=>r.day.startsWith(month)))}</>;
   default:return children;
  }
 }
 const showScope=['Employees','Overview','Business portfolio','Projects & roadmap','Task management','Goals & OKRs','Finance & cash flow','Calendar','My workspace','Meetings','SOP library','Approvals'].includes(page);
 return <div className="desk">
  <div className="deskBar">
    {showScope&&<><select aria-label="Business filter" value={business} onChange={e=>{pick('');setBusiness(e.target.value);setVertical('')}}><option value="">All companies</option>{businesses.map(e=><option key={e.id} value={e.id}>{e.title}</option>)}</select>
    {page!=="Projects & roadmap"&&<select aria-label="Vertical filter" value={vertical} onChange={e=>{pick('');setVertical(e.target.value);if(e.target.value)setBusiness(verticals.find(v=>String(v.id)===e.target.value)!.fields.business)}}><option value="">All work areas</option>{verticals.map(e=><option key={e.id} value={e.id}>{e.title}</option>)}</select>}</>}
    <button aria-label="Search workspace" className="deskSearch" onClick={()=>{find('');showSearch(true)}}><svg className="ico" viewBox="0 0 24 24"><circle cx="10" cy="10" r="7"/><path d="M15 15l6 6"/></svg>Search workspace <kbd>Ctrl K</kbd></button>
    <button className="deskLink mode" aria-label="Toggle theme" onClick={()=>{localStorage.setItem('admin-skin',night?'light':'night');toggle(!night)}}>{night?'☀':'◐'}</button>
    <button className="b capture" onClick={()=>add('Capture',today())}>＋ Capture</button>{tools}
  </div>
  {page!=='Overview'&&<div className="deskTitle"><h1>{names[page]||page}</h1><NavigationDate/></div>}
  {(error||message||projectError||taskError)&&<div role="alert" className="err">{error||message||projectError||taskError}</div>}
  {content()}
  {feedback&&<div className="toast" role="status">{feedback}</div>}
  {assign&&plans&&goals&&<Assignment meta={meta} initial={assign} records={list} projects={plans} goals={goals} close={()=>setAssign(null)} saved={goal=>{setAssign(null);saving();confirmAction(goal?'Goal saved':'Task assigned and employees notified')}}/>}
  {edit&&<Editor me={me} meta={meta} item={edit} records={list} saved={saving} close={()=>open(null)}/>}
  {search&&<Modal title="Search workspace" close={()=>showSearch(false)}><input autoFocus type="search" aria-label="Search" placeholder="Find employees, tasks, pages or records" value={query} onChange={e=>find(e.target.value)}/>
   {searchResults.map((r,i)=><button key={i} className="result" onClick={()=>{showSearch(false);r.run()}}>{r.title}<small>{r.type}</small></button>)}{!searchResults.length&&<p>No matching items</p>}</Modal>}
 </div>
}
