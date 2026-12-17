'use client';
import {useState} from 'react';
import type {ReactNode} from 'react';
import type {Meta,Task} from '../lib/types';
import {blank,today,type Entry,type Project} from './DeskForms';

type Context={
 entries:Entry[];projects:Project[];tasks:Task[];meta:Meta;business:string;vertical:string;
 open:(e:Entry)=>void;erase:(e:Entry)=>void;assign:(company:string,area:string,project?:number)=>void;
 projectRow:(p:Project)=>ReactNode;select:(business:string,vertical:string)=>void;
};
const count=(n:number,label:string)=>n+' '+label+(n===1?'':'s');
export function Profiles({ctx,embedded=false}:{ctx:Context;embedded?:boolean}){
 const {entries,meta,business,vertical,open,erase}=ctx;
 const [query,search]=useState('');
 const label=(id:string)=>entries.find(e=>String(e.id)===id)?.title;
 const people=entries.filter(p=>p.kind==='Team profile'&&(!business||p.fields.business===business)&&(!vertical||p.fields.vertical===vertical)&&[p.title,p.fields.job,label(p.fields.business)].join(' ').toLowerCase().includes(query.toLowerCase()));
 return <section className="panel profileList">
   <div className="deskHeading"><h2>Team profiles · {people.length}</h2>
   <div className="deskActions">{!embedded&&<input aria-label="Find a team profile" type="search" placeholder="Name, role or company" value={query} onChange={e=>search(e.target.value)}/>}
   <button className="b sm" onClick={()=>open(blank('Team profile',today(),{business,vertical}))}>+ Add person</button></div></div>
   {!embedded&&<p className="mute">Profiles describe responsibilities. Link an employee ID to an existing account for task assignments. Create sign-in access separately below.</p>}
   {people.map(p=>{
    const login=meta.users.find(u=>String(u.id)===p.fields.link);
    return <article className="deskRow" key={p.id}>
     <span className="monogram">{p.title[0]}</span>
     <div className="grow"><strong>{p.title}</strong><small>{[label(p.fields.business),label(p.fields.vertical),p.fields.job].filter(Boolean).join(' · ')}</small>
      {p.fields.notes&&<p>{p.fields.notes}</p>}
      {login&&<small>Linked to {login.name} · {login.username}</small>}
     </div>
     <span className={'pill '+(p.status==='Active'?'present':'pending')}>{p.status}</span>
     <button className="deskLink" onClick={()=>open(p)}>Edit</button>
     <button className="deskLink delete" aria-label={'Delete profile '+p.title} onClick={()=>erase(p)}>×</button></article>
   })}
   {!people.length&&<p className="mute">No matching profiles.</p>}
 </section>
}
export function Companies({ctx,compact=false}:{ctx:Context;compact?:boolean}){
 const {entries,projects,tasks,open,erase,assign,projectRow,select,business,vertical}=ctx;
 const companies=entries.filter(r=>r.kind==='Business'&&(!business||String(r.id)===business));
 return <>
  <div className="deskHeading"><h2>{compact?'Your companies':'Companies & work areas'}</h2>
    <button className="b sm" onClick={()=>open(blank('Business'))}>+ Add company</button></div>
  <div className={compact?'companyTiles':''}>
  {companies.map(b=>{
   const id=String(b.id);
   const units=entries.filter(e=>e.kind==='Vertical'&&e.fields.business===id&&(!vertical||String(e.id)===vertical));
   const portfolio=projects.filter(p=>p.details?.business===id);
   const jobs=tasks.filter(t=>String(t.business_id)===id);
   const profiles=entries.filter(r=>r.kind==='Team profile'&&r.fields.business===id);
   function start(kind:string,area=''){open(blank(kind,kind==='Project'?'':today(),{business:id,vertical:area}))}
   return <section className="panel companyCard" key={id}>
    <div className="deskHeading">
      <span className="companyIcon">{b.title.slice(0,1)}</span>
      <div className="grow"><h2>{b.title}</h2><small>{count(units.length,'work area')} · {count(portfolio.length,'project')} · {count(jobs.length,'task')}</small></div>
      {compact?<button className="deskLink" onClick={()=>select(id,'')}>Open →</button>:<>
       <button className="deskLink" onClick={()=>open(b)}>Edit company</button>
       <button className="deskLink delete" aria-label={'Delete '+b.title} onClick={()=>erase(b)}>×</button></>}
    </div>
    <p>{b.fields.notes}</p>
    <div className="focusLine"><span>Suggested focus</span><progress max={100} value={Number(b.fields.focus)||0}/><b>{b.fields.focus||0}%</b></div>
    {compact?<><div className="workChips">{units.map(v=><button key={v.id} onClick={()=>select(id,String(v.id))}>{v.title}</button>)}</div>
     {portfolio.map(p=><div className="deskRow" key={p.id}><button className="deskLink grow" style={{textAlign:'left'}} onClick={()=>open({...blank('Project',p.due,p.details),fields:{...p.details,dept_id:String(p.dept_id)},id:p.id,departments:p.departments,members:p.members,title:p.title,status:p.finished?'Completed':p.details?.status||'Active'})}>{p.title}</button>
       <small>{p.finished?'Completed':p.details?.status||'Active'}</small></div>)}</>:<>
     <div className="deskActions companyActions">
       <button className="b sm" onClick={()=>start('Vertical')}>+ Work area</button>
       <button className="b ghost sm" onClick={()=>start('Project',vertical)}>+ Project</button>
       <button className="b ghost sm" onClick={()=>assign(id,vertical)}>+ Task</button>
       <button className="b ghost sm" onClick={()=>start('Team profile',vertical)}>+ Person</button>
     </div>
     <div className="workChips">{profiles.map(p=><button key={p.id} onClick={()=>open(p)}>{p.title} · {p.fields.job}</button>)}</div>
     <h3>Work areas</h3>
     {units.map(v=>{
       const area=String(v.id);
       const linked=portfolio.filter(p=>p.details?.vertical===area);
       const assigned=jobs.filter(t=>String(t.vertical_id)===area);
       return <div className="unit" key={v.id}>
        <div className="deskRow">
         <div className="grow"><strong>{v.title}</strong><small>{v.status} · {count(linked.length,'project')} · {count(assigned.length,'task')}</small>
          {v.fields.notes&&<p>{v.fields.notes}</p>}</div>
         <div className="deskActions">
          <button className="deskLink" onClick={()=>start('Project',area)}>+ Project</button>
          <button className="deskLink" onClick={()=>assign(id,area)}>+ Task</button>
          <button className="deskLink" onClick={()=>open(v)}>Edit</button>
          <button className="deskLink delete" aria-label={'Delete '+v.title} onClick={()=>erase(v)}>×</button>
         </div>
        </div>
        {linked.map(projectRow)}
        {assigned.map(t=><small key={t.id}>{t.title} · {t.assignee} · {t.status.replace('_',' ')}</small>)}
       </div>
     })}
     {portfolio.filter(p=>!p.details?.vertical).map(projectRow)}
     {jobs.filter(t=>!t.vertical_id).map(t=><p key={t.id}>{t.title} · {t.assignee}</p>)}
    </>}
   </section>
  })}
  </div>
  {!companies.length&&<section className="panel">Add a company to begin.</section>}
 </>
}
