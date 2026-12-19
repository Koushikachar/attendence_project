'use client';
import {ResourcePicker,emptyDraft,prepareResources} from './Resources';
import {useState,useRef,useEffect} from 'react';
import type {FormEvent,ReactNode} from 'react';
import type {Goal,Me,Meta} from '../lib/types';
import {api,msgOf,useData} from './client';

export type Fields=Record<string,string>;
export type Entry={departments?:number[];id?:number;kind:string;day:string;title:string;status:string;fields:Fields;owner?:number;author?:string;members?:number[]};
export type Project={departments:number[];task_done:number;task_total:number;company?:string;area?:string;id:number;kind:string;title:string;due:string;finished:boolean;members:number[];names:string[];dept_id:number;details?:Fields};
export const today=()=>new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Kolkata'});
export const dateLabel=(d:string)=>new Date(d+'T12:00:00').toLocaleDateString('en-IN',{day:'numeric',month:'short',year:'numeric'});
export const blank=(kind:string,day=today(),fields:Fields={}):Entry=>({kind,day,title:'',fields,status:''});
export const scoped=['Team profile','Meeting','Event','Procedure','Approval','Objective','Vertical','Forecast','Actual','Project','Note','Decision','Idea','Personal task'];
const statuses:Record<string,string[]>={
  'Team profile':['Active','Inactive'],Business:['Active','Planning','Paused'],Vertical:['Idea','Unconfirmed','Active','Paused'],
  Approval:['Pending','Approved','Rejected'],Procedure:['Draft','Published','Archived'],
  Project:['Active','Unconfirmed','On hold','Completed'],Objective:['Active','At risk','Completed'],
  Meeting:['Scheduled','Completed','Cancelled'],Event:['Scheduled','Completed','Cancelled']
};
const inputs:Record<string,string[]>={
 'Daily report':['achieved|Completed today|area','challenges|Challenges|area','tomorrow|Tomorrow’s priorities|area'],
 Schedule:['start|Start|time','end|End|time'],Review:['achieved|Achievements|area','challenges|Challenges|area','tomorrow|Tomorrow|area'],
 Meeting:['start|Start|time','end|End|time','attendees|Attendees','location|Location or meeting link','notes|Agenda and decisions|area'],
 Business:['focus|Suggested focus (%)|percent','notes|Business description|area'],
 'Team profile':['job|Job title','notes|Responsibilities|area'],Vertical:['notes|Work description|area'],Objective:['target|Key result','progress|Progress (%)|percent','notes|Action plan|area'],
 Project:['notes|Description|area','instructions|Assignment note|area'],
 Procedure:['category|Department or category','notes|Procedure steps|area'],Approval:['requester|Requested by','notes|Request and decision notes|area']
};
const moneyFields=['sales|Sales','cost|Cost of sales','expenses|Operating expenses','cash|Available cash','receivable|Receivables','payable|Payables','threshold|Low cash threshold'].map(x=>x+' (₹)|money');
export function Modal({children,close,title}:{children:ReactNode;close:()=>void;title:string}){
 const ref=useRef<HTMLDialogElement>(null);
 useEffect(()=>{ref.current?.showModal()},[]);
 return <dialog className="deskDialog" ref={ref} onCancel={close} aria-label={title}>
   <div className="deskHeading"><h2>{title}</h2><button type="button" aria-label="Close" onClick={close}>×</button></div>{children}</dialog>
}
export function Editor({item,records,meta,me,close,saved}:{item:Entry;records:Entry[];meta:Meta;me:Me;close:()=>void;saved:()=>void}){
 const [kind,choose]=useState(item.kind==='Capture'?'Note':item.kind);
 const [business,setBusiness]=useState(item.fields.business||'');
 const [error,setError]=useState(''),[busy,setBusy]=useState(false);
 const project=kind==='Project',finance=kind==='Forecast'||kind==='Actual',report=kind==='Daily report';
 const employees=meta.users.filter(u=>u.role!=='admin'&&!u.hr);
 const options=(name:string)=>records.filter(e=>e.kind===name&&(name!=='Vertical'||e.fields.business===business)).map(e=><option key={e.id} value={e.id}>{e.title}</option>);
 async function submit(ev:FormEvent<HTMLFormElement>){
  ev.preventDefault();setBusy(true);setError('');
  const data=new FormData(ev.currentTarget);
  const {title,day,status,owner,dept_id,member,instructions,...fields}=Object.fromEntries(data) as Fields;
  try{
   if(project)await api('roadmap',{id:item.id,title,departments:data.getAll("dept_id").map(Number),instructions,due:day,members:[...new Set([...data.getAll('member').map(Number),owner.startsWith('profile-')?Number(records.find(r=>'profile-'+r.id===owner)?.fields.link):+owner].filter(Boolean))],details:{...fields,status,owner,vertical:business===item.fields.business?item.fields.vertical||'':''}});
   else await api('workspace',{id:item.id,title:title||kind,day,kind,status:status||item.status||'Active',owner:owner||item.owner||me.id,fields});
   saved();
  }catch(e){setError(msgOf(e))}finally{setBusy(false)}
 }
 return <Modal title={(item.id?'Edit ':'New ')+(kind==='Business'?'company':kind==='Vertical'?'work area':kind.toLowerCase())} close={close}>
  {item.kind==='Capture'&&<select aria-label="Capture type" value={kind} onChange={e=>choose(e.target.value)}>{['Note','Personal task','Idea','Decision','Priority','Meeting','Event','Approval','Objective','Project','Business','Vertical','Team profile'].map(k=><option key={k}>{k}</option>)}</select>}
  <form className={project?"deskFields projectFields":"deskFields"} key={kind} onSubmit={submit}>
    {!finance&&<label className="wide">{report?'Daily summary':kind==='Review'?'Day in review':kind==='Business'?'Company name':kind==='Vertical'?'Work area name':kind==='Team profile'?'Full name':'Title'}<input required autoFocus maxLength={240} name="title" defaultValue={item.title}/></label>}
    {project&&<label>Start date<input type="date" name="start" defaultValue={item.fields.start}/></label>}
    <label>{project||kind==='Objective'||kind==='Approval'?(project?'Due date (optional)':'Due date'):finance?'Reporting date':'Date'}<input required={!project} type="date" name="day" defaultValue={item.day}/></label>
    {statuses[kind]&&<label className={project?"wide":""}>Status<select name="status" defaultValue={item.status||statuses[kind][0]}>{statuses[kind].map(s=><option key={s}>{s}</option>)}</select></label>}
    {scoped.includes(kind)&&<label>Company<select name="business" required={kind==='Vertical'||kind==='Team profile'} value={business} onChange={e=>setBusiness(e.target.value)}><option value="">{kind==='Vertical'||kind==='Team profile'?'Choose company':'Company-wide'}</option>{options('Business')}</select></label>}
    {!project&&scoped.includes(kind)&&kind!=='Vertical'&&business&&<label>Work area<select name="vertical" key={business} defaultValue={item.fields.vertical||''}><option value="">All work areas</option>{options('Vertical')}</select></label>}
    {kind==='Team profile'&&<label>Link employee (optional)<select name="link" defaultValue={item.fields.link||''}>
      <option value="">Profile only · no login</option>{meta.users.map(u=><option key={u.id} value={u.id}>{u.name} · {u.username}</option>)}</select></label>}
    {(project||(report&&me.role==='admin'))&&<label>{project?'Owner':'Employee'}<select name="owner" required defaultValue={project?item.fields.owner:item.owner} disabled={report&&!!item.id}>
      {project&&<><option value="0">{me.name} (Admin)</option>
       <optgroup label="Team profiles">{records.filter(r=>r.kind==='Team profile'&&!meta.users.some(u=>u.hr&&u.id===Number(r.fields.link))).map(r=><option key={r.id} value={'profile-'+r.id}>{r.title} · {r.fields.job}</option>)}</optgroup></>}{employees.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
    {project&&<><fieldset className="members wide projectDepartments"><legend>Departments</legend>
      {meta.departments.map(d=><label key={d.id}><input type="checkbox" name="dept_id" value={d.id} defaultChecked={item.departments?.includes(d.id)??String(d.id)===item.fields.dept_id}/>{d.name}</label>)}
    </fieldset>
      <fieldset className="members wide"><legend>Project team</legend>{employees.map(p=><label key={p.id}><input type="checkbox" name="member" value={p.id} defaultChecked={item.members?.includes(p.id)}/>{p.name}</label>)}</fieldset></>}
    {(finance?moneyFields:inputs[kind]||['notes|Details|area']).map(def=>{
      const [key,text,type]=def.split('|'),num=type==='percent'||type==='money';
      return <label key={key} className={type==='area'?'wide':''}>{text}
        {type==='area'?<textarea name={key} rows={project?2:3} maxLength={key==='instructions'?3000:undefined} placeholder={key==='instructions'?'Send instructions to the project team and linked owner':undefined} defaultValue={item.fields[key]}/>:<input name={key} type={num?'number':type||'text'} min={num?0:undefined} max={type==='percent'?100:undefined} step={num?'0.01':undefined} required={num||type==='time'||key==='job'} defaultValue={item.fields[key]??(num?'0':'')}/>}</label>
    })}
    {error&&<div className="err wide" role="alert">{error}</div>}
    <div className="wide deskActions"><button type="button" className="b ghost" onClick={close}>Cancel</button><button disabled={busy} className="b">{busy?'Saving…':report?'Submit report':project?'Save & notify team':'Save '+(kind==='Vertical'?'work area':kind==='Business'?'company':kind.toLowerCase())}</button></div>
  </form>
 </Modal>
}
export function DaySelect({day,select}:{day:string;select:(day:string)=>void}){
 function move(n:number){const d=new Date(day+'T12:00:00');d.setDate(d.getDate()+n);select(d.toLocaleDateString('sv-SE'))}
 return <div className="deskActions"><button aria-label="Previous day" className="b ghost sm" onClick={()=>move(-1)}>‹</button><input aria-label="Selected date" type="date" value={day} onChange={e=>e.target.value&&select(e.target.value)}/><button className="b ghost sm" aria-label="Next day" onClick={()=>move(1)}>›</button><button className="b ghost sm" onClick={()=>select(today())}>Today</button></div>
}
export function Reports({me,meta}:{me:Me;meta:Meta}){
 const [rows,load,error]=useData<Entry[]>('workspace');
 const [day,select]=useState(today()),[edit,open]=useState<Entry|null>(null);
 const admin=me.role==='admin';
 const reports=rows?.filter(r=>r.kind==='Daily report'&&r.day===day)||[];
 const waiting=meta.users.filter(u=>u.role!=='admin'&&!u.hr&&!reports.some(r=>r.owner===u.id));
 return <div className="desk">
  <section className="panel"><div className="deskHeading"><DaySelect day={day} select={select}/>{(admin||!reports.length)&&<button className="b" onClick={()=>open(blank('Daily report',day))}>+ Report</button>}</div>
    <h2>Daily reports · due by {me.config.reportDue} IST</h2>
    {reports.map(r=><article key={r.id} className="deskRow"><div><strong>{r.author} · {r.title}</strong>{['achieved','challenges','tomorrow'].map(k=>r.fields[k]&&<p key={k}>{k} · {r.fields[k]}</p>)}</div><button className="b ghost sm" onClick={()=>open(r)}>Edit</button></article>)}
    {error||(!reports.length&&<p className="mute">No reports submitted for this date.</p>)}
  </section>
  {admin&&<section className="panel"><h2>Awaiting submission · {waiting.length}</h2>{waiting.map(u=><div className="deskRow" key={u.id}><b>{u.name}</b><button className="b ghost sm" onClick={()=>open({...blank('Daily report',day),owner:u.id})}>Record report</button></div>)}</section>}
  {edit&&<Editor item={edit} me={me} meta={meta} records={rows||[]} close={()=>open(null)} saved={()=>{open(null);void load();window.dispatchEvent(new Event('work-update'))}}/>}
 </div>
}

export function Assignment({meta,goals,close,saved,records,projects,initial}:{meta:Meta;goals:Goal[];records:Entry[];projects:Project[];initial:Fields;close:()=>void;saved:(goal:boolean)=>void}){
 const [error,warn]=useState(''),[busy,setBusy]=useState(false);
 const [draft,change]=useState(emptyDraft);
 const available=projects.filter(p=>p.kind==='project'&&!p.finished&&(!initial.business||p.details?.business===initial.business)&&(!initial.vertical||p.details?.vertical===initial.vertical)&&(!initial.project||p.id===+initial.project));
 const eligible=goals.filter(g=>available.some(p=>p.id===g.project_id)&&(!initial.goal||g.id===+initial.goal));
 const proposing=initial.propose==='yes';
 const creating=initial.mode==='goal'||!eligible.length;
 const parents=creating?available:eligible;
 const [choice,choose]=useState('');
 const parent=parents.find(p=>String(p.id)===choice)??(parents.length===1?parents[0]:undefined);
 const goal=creating?undefined:eligible.find(g=>g.id===parent?.id);
 const project=available.find(p=>p.id===(creating?parent?.id:goal?.project_id));
 const context=[project?.company,project?.area,project?.title,goal?.title].filter(Boolean);
 async function submit(ev:FormEvent<HTMLFormElement>){
   ev.preventDefault();
   if(!parent)return;
   const data=new FormData(ev.currentTarget);
   setBusy(true);
   try{
     await api(proposing?'proposals':creating?'goals':'tasks',{...Object.fromEntries(data),kind:creating?'goal':'task',resources:await prepareResources(draft),[creating?'project_id':'goal_id']:parent.id,members:data.getAll('members').map(Number)});
     saved(creating);
   }catch(e){warn(msgOf(e))}finally{setBusy(false)}
 }
 return <Modal title={proposing?(creating?'Propose a goal':'Propose a task'):creating?'Add goal':'Assign task'} close={close}>
  {!available.length?<p>Create or reopen a project in this work area before adding goals and tasks.</p>:
   <form className="deskFields" onSubmit={submit}>
    {creating&&initial.mode!=='goal'&&<div className="wide">Create the first goal for this project before assigning tasks.</div>}
    {parents.length>1&&<label className="wide">{creating?'Project':'Goal'}
      <select required value={choice} onChange={e=>choose(e.target.value)}>
        <option value="">Choose {creating?'a project':'a goal'}</option>
        {parents.map(p=><option key={p.id} value={p.id}>{['project' in p?p.project:p.company,p.title].filter(Boolean).join(' / ')}</option>)}
      </select></label>}
    {project&&<div className="wide workPath">{context.join('  ›  ')}</div>}
    <label className="wide">{creating?'Goal':'Task'} title<input required autoFocus name="title" maxLength={240}/></label>
    {creating?<><label>Start date<input required type="date" name="start_date" defaultValue={today()}/></label>
      <label>Finish by<input required type="date" name="end_date" key={project?.id} defaultValue={project?.due&&project.due>=today()?project.due:''}/></label></>:
     <>
     <label>Due date<input type="date" name="due" key={goal?.id} defaultValue={goal?.end_date||''}/></label></>}
    {proposing?<p className="wide mute">Assigned to you after administrator approval. The reviewer sets the priority.</p>:<>
    <label>Priority<select name="priority" defaultValue="important"><option value="urgent">Urgent</option><option value="very_important">Very important</option><option value="important">Important</option><option value="less_important">Less important</option><option value="optional">Optional</option></select></label>
    <fieldset className="members wide"><legend>Assign to employees</legend>
     {meta.users.filter(u=>u.role!=='admin'&&!u.hr).map(u=><label key={u.id}><input type="checkbox" name="members" value={u.id}/>{u.name} · {records.find(p=>p.kind==="Team profile"&&p.fields.link===String(u.id))?.fields.job||meta.departments.find(d=>d.id===u.dept_id)?.name}</label>)}
    </fieldset></>}
    <label className="wide">Assignment notes (optional)<textarea name="instructions" rows={3} maxLength={3000} placeholder="Key details, links or instructions for the team"/></label>
    <ResourcePicker value={draft} change={change}/>
    {error&&<div role="alert" className="err wide">{error}</div>}
    <div className="deskActions wide"><button className="b ghost" type="button" onClick={close}>Cancel</button><button disabled={busy} className="b">{busy?'Saving…':proposing?'Send for approval':creating?'Save goal':'Assign task'}</button></div>
   </form>}
 </Modal>
}
