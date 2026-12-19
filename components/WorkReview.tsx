'use client';
import {useContext,useState} from 'react';
import {api,msgOf,useData} from './client';
import {ResourceAdmin,Resources,ResourcePicker,emptyDraft,prepareResources} from './Resources';
import type {AssignmentResource,Priority} from '../lib/types';
import {Modal} from './DeskForms';

export const levels:Record<Priority,string>={urgent:'Urgent',very_important:'Very important',important:'Important',less_important:'Less important',optional:'Optional'};
const paths:Record<Priority,string>={
  urgent:'M14 2 4 14h7l-1 8 10-12h-7z',
  very_important:'m5 12 7-7 7 7M5 19l7-7 7 7',
  important:'M5 21V4h14l-4 5 4 5H5',
  less_important:'m5 9 7 7 7-7',
  optional:'M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0Z'
};

export function PriorityBadge({priority}:{priority:Priority}){
  return <span className="workPriority" data-level={priority}>
    <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24"
      stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"
      fill={priority==='urgent'?'currentColor':'none'}><path d={paths[priority]}/></svg>
    {levels[priority]}
  </span>;
}
export function PriorityField({item,kind}:{item:{id:number;priority:Priority;title:string};kind:'task'|'goal'}){
 const admin=useContext(ResourceAdmin);
 const [error,warn]=useState('');
 if(!admin)return <PriorityBadge priority={item.priority}/>;
 return <><select className={'prioritySelect '+item.priority} aria-label={'Priority for '+item.title} value={item.priority} onChange={async e=>{
  try{await api('priority',{kind,id:item.id,priority:e.target.value});warn('');window.dispatchEvent(new Event('work-update'))}catch(x){warn(msgOf(x))}
 }}>{Object.entries(levels).map(([v,t])=><option key={v} value={v}>{t}</option>)}</select>{error&&<span role="alert">{error}</span>}</>
}
export type Proposal={id:number;title:string;kind:'task'|'goal';author:string;project:string;goal?:string;start_date?:string;due?:string;status:string;priority?:Priority;feedback?:string;instructions:string;resources?:AssignmentResource[]};
export function ProposalQueue({review=false}:{review?:boolean}){
 const [rows,,error]=useData<Proposal[]>('proposals');
 const [busy,setBusy]=useState(false),[message,warn]=useState('');
 const pending=rows?.filter(r=>r.status==='pending')||[];
 if(!review&&!rows?.length&&!error)return null;
 return <section className="card requests"><h2>{review?'Employee proposals':'My proposals'} · {pending.length} pending</h2>
  {review&&!pending.length&&rows&&<p className="mute">No proposals awaiting approval.</p>}
  {(review?pending:rows)?.map(r=><article key={r.id}>
    <small>{[review&&r.author,r.project,r.goal,r.kind].filter(Boolean).join(' › ')}</small>
    <div className="head"><b>{r.title}</b><span className={'pill '+(r.status==='declined'?'not_done':r.status==='approved'?'done':'submitted')}>{r.status}</span></div>
    {r.due&&<small>{r.start_date&&r.start_date+' → '}{r.due}</small>}
    {r.instructions&&<div className="assignmentNote">{r.instructions}</div>}
    <Resources kind={r.kind} item={r} proposal/>
    {r.priority&&<span className={'pill '+r.priority}>{levels[r.priority]}</span>}
    {r.feedback&&<p>{r.feedback}</p>}
    {review&&<form className="row" onSubmit={async e=>{
      e.preventDefault();const form=new FormData(e.currentTarget);
      const approve=(e.nativeEvent as SubmitEvent).submitter?.getAttribute('value')==='approve';
      setBusy(true);warn('');
      try{await api('proposals/decide',{id:r.id,approve,...Object.fromEntries(form)});window.dispatchEvent(new Event('work-update'))}
      catch(x){warn(msgOf(x))}finally{setBusy(false)}
    }}>
      <label className="f">Priority<select name="priority" defaultValue="important">{Object.entries(levels).map(([v,t])=><option key={v} value={v}>{t}</option>)}</select></label>
      <label className="f">Feedback<input name="feedback" maxLength={500} placeholder="Optional"/></label>
      <button className="b sm" disabled={busy} value="approve">Approve</button><button className="b ghost sm" disabled={busy} value="decline">Decline</button>
    </form>}
  </article>)}
  {(error||message)&&<div role="alert" className="err">{error||message}</div>}
 </section>
}
export function SendOutput({id,reload}:{id:number;reload?:()=>void}){
 const [show,open]=useState(false),[draft,change]=useState(emptyDraft);
 const [busy,setBusy]=useState(false),[error,warn]=useState('');
 return <><button className="b ok sm" onClick={()=>open(true)}>Submit for review</button>
  {show&&<Modal title="Submit task output" close={()=>open(false)}>
   <form className="deskFields" onSubmit={async e=>{
      e.preventDefault();setBusy(true);
      try{await api('tasks/submit',{id,resources:await prepareResources(draft)});open(false);reload?.();window.dispatchEvent(new Event('work-update'))}
      catch(x){warn(msgOf(x))}finally{setBusy(false)}
   }}>
    <span className="wide">Attach your completed work or submit without files.</span>
    <ResourcePicker value={draft} change={change}/>
    {error&&<span role="alert" className="err wide">{error}</span>}
    <button disabled={busy} className="b wide">Submit output</button>
   </form>
  </Modal>}
 </>
}
