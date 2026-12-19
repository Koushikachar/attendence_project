'use client';
import {createContext,useContext,useRef,useState} from 'react';
import type {AssignmentResource} from '../lib/types';
import {api,msgOf} from './client';

export const ResourceAdmin=createContext(false);
export type Draft={files:File[];links:string[]};
export const emptyDraft:Draft={files:[],links:['']};
const size=(bytes:number)=>bytes<1000000?Math.ceil(bytes/1000)+' KB':(bytes/1000000).toFixed(1)+' MB';
export async function prepareResources(draft:Draft){
  const links=draft.links.map(x=>x.trim()).filter(Boolean);
  if(links.length+draft.files.length>8)throw Error('Choose up to eight links and files per upload.');
  const files=await Promise.all(draft.files.map(async file=>{
    const payload=await new Promise<string>((resolve,reject)=>{
      const reader=new FileReader();
      reader.onload=()=>resolve(String(reader.result).split(',')[1]);
      reader.onerror=()=>reject(Error('Could not read '+file.name));
      reader.readAsDataURL(file);
    });
    return {name:file.name,payload};
  }));
  return [...links.map(url=>({url})),...files];
}
export function ResourcePicker({value,change}:{value:Draft;change:(d:Draft)=>void}){
 const [error,warn]=useState('');
 const input=useRef<HTMLInputElement>(null);
 return <fieldset className="wide resourcePicker">
  <legend>Links & files</legend>
  {value.links.map((url,i)=><div className="resourceField" key={i}>
    <input aria-label={'Resource link '+(i+1)} type="url" placeholder="https://…" value={url} maxLength={2048} onChange={e=>change({...value,links:value.links.map((v,j)=>j===i?e.target.value:v)})}/>
    {(url||value.links.length>1)&&<button type="button" aria-label="Remove link" onClick={()=>change({...value,links:value.links.length===1?['']:value.links.filter((_,j)=>j!==i)})}>×</button>}
  </div>)}
  {value.files.map((f,i)=><div className="resourceField" key={i}><span>{f.name} · {size(f.size)}</span>
    <button type="button" aria-label={'Remove '+f.name} onClick={()=>change({...value,files:value.files.filter((_,j)=>j!==i)})}>×</button></div>)}
  <input hidden ref={input} type="file" multiple accept=".jpg,.jpeg,.png,.webp,.pdf,.docx,.xlsx,.pptx,.csv,.txt" onChange={e=>{
    const files=[...value.files,...Array.from(e.target.files||[])];e.target.value='';
    if(files.reduce((n,f)=>n+f.size,0)>3000000)return warn('Select up to 3 MB of files at a time.');
    warn('');change({...value,files});
  }}/>
  <div className="row">
    <button type="button" className="b ghost sm" onClick={()=>input.current?.click()}>Attach files</button>
    <button type="button" className="b ghost sm" disabled={value.links.length>=8} onClick={()=>change({...value,links:[...value.links,'']})}>+ Link</button>
  </div>
  <small>JPG, PNG, WebP, PDF, DOCX, XLSX, PPTX, CSV or TXT · 3 MB total per upload</small>
  {error&&<div className="err" role="alert">{error}</div>}
 </fieldset>
}
export function Resources({item,kind,proposal=false}:{proposal?:boolean;item:{id:number;canShare?:boolean;status?:string;resources?:AssignmentResource[]};kind:'goal'|'task'}){
 const admin=useContext(ResourceAdmin)&&!proposal;
 const canShare=!proposal&&item.canShare&&(kind==='goal'||item.status==='open'||item.status==='not_done');
 const [output,setOutput]=useState(false);
 const [editing,edit]=useState(false),[draft,change]=useState(emptyDraft);
 const [busy,setBusy]=useState(false),[error,warn]=useState('');
 if(!admin&&!canShare&&!item.resources?.length)return null;
 async function save(remove?:number){
   if(remove&&!confirm('Remove this resource for all assignees?'))return;
   setBusy(true);warn('');
   try{
     await api('resources',{kind,id:item.id,remove,output,resources:remove?[]:await prepareResources(draft)});
     edit(false);change(emptyDraft);window.dispatchEvent(new Event('work-update'));
   }catch(e){warn(msgOf(e))}finally{setBusy(false)}
 }
 return <div className="resourceList">
  {item.resources?.map(r=>{
    const src='/api/attachment?id='+r.id+(proposal?'&proposal='+item.id:'');
    const image=r.mime?.startsWith('image/');
    return <div key={r.id} className="resourceField">
      {r.author&&<small>{r.output?'Output':'Reference'} · {r.author}</small>}
      {image&&<a href={src+'&preview=1'} target="_blank" rel="noreferrer"><img loading="lazy" alt={'Preview '+r.name} src={src+'&preview=1'}/></a>}
      {r.url?<a href={r.url} target="_blank" rel="noopener noreferrer" title={r.url}>{r.name} ↗</a>:
        <a href={src} download={r.name}>{r.name} ↓ <small>{size(r.size)}</small></a>}
      {admin&&<button type="button" aria-label={'Remove '+r.name} disabled={busy} onClick={()=>save(r.id)}>×</button>}
    </div>
  })}
  {(admin||canShare)&&(editing?<form onSubmit={e=>{e.preventDefault();void save()}}>
    <b>{output?'Add output':'Share resources'}</b><ResourcePicker value={draft} change={change}/>
    <div className="row"><button className="b sm" disabled={busy}>Share & notify</button>
    <button type="button" className="b ghost sm" onClick={()=>{edit(false);warn('');change(emptyDraft)}}>Cancel</button></div>
  </form>:<div className="row"><button type="button" className="addResources" onClick={()=>{setOutput(false);edit(true)}}>+ Add resources</button>
    {canShare&&kind==='goal'&&<button type="button" className="addResources" onClick={()=>{setOutput(true);edit(true)}}>+ Add output</button>}</div>)}
  {error&&<div role="alert" className="err">{error}</div>}
 </div>
}
