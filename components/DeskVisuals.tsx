'use client';
import {useState,useEffect} from 'react';
import type {Entry} from './DeskForms';
export const money=(n:number)=>n.toLocaleString('en-IN',{style:'currency',currency:'INR',maximumFractionDigits:2,minimumFractionDigits:0});
export type Invoice={day:string;direction:string;amount:number;reference:string;party:string};
// A consolidated figure supersedes its breakdown for the same month and basis.
export function consolidate(entries:Entry[]){
 const company=entries.find(r=>!r.fields.business);
 if(company)return [company];
 const businesses=new Set(entries.filter(r=>!r.fields.vertical).map(r=>r.fields.business));
 return entries.filter(r=>!r.fields.vertical||!businesses.has(r.fields.business));
}
export function totals(entries:Entry[]){
 const rows=consolidate(entries);
 const sum=(key:string)=>rows.reduce((n,r)=>n+Number(r.fields[key]||0),0);
 const sales=sum('sales'),gross=sales-sum('cost'),expenses=sum('expenses'),result=gross-expenses,cash=sum('cash');
 return {sales,gross,expenses,result,cash,margin:sales?gross/sales:0,receivable:sum('receivable'),payable:sum('payable'),threshold:sum('threshold')};
}
export function Financials({rows,ledger,mode,setMode,month,setMonth,more,edit,scoped}:{rows:Entry[];ledger:Invoice[];mode:string;setMode:(s:string)=>void;month:string;setMonth:(s:string)=>void;more:()=>void;edit:()=>void;scoped:boolean}){
 const report=consolidate(rows.filter(r=>r.kind===mode&&r.day.startsWith(month)));
 const {sales,gross,expenses,result,cash,margin,receivable,payable,threshold}=totals(report);
 const invoices=ledger.filter(i=>i.day.startsWith(month));
 const sum=(key:string)=>invoices.reduce((n,i)=>n+(i.direction===key?i.amount:0),0)/100;
 const ledgerOnly=mode==='Actual'&&!report.length&&!scoped;
 const breakeven=margin>0?expenses/margin:null;
 const cards:[string,string,string][]=[
  ['Monthly sales',money(sales),month],['Gross profit',money(gross),(margin*100).toFixed(1)+'% margin'],['Operating expenses',money(expenses),'Monthly'],['Operating result',money(result),result<0?'Loss':'Net operating income'],
  ['Available cash',money(cash),'Cash on hand'],['Break-even sales',breakeven===null?'—':money(breakeven),'At current margin'],['Receivables',money(receivable),'Outstanding'],['Payables',money(payable),'Outstanding'],['Cash runway',result<0?(cash/-result).toFixed(1)+' mo':'—','At current loss']
 ];
 return <section className="panel financePanel">
  <div className="deskHeading"><h2>Financial overview</h2><div className="deskActions"><input aria-label="Financial month" type="month" value={month} onChange={e=>e.target.value&&setMonth(e.target.value)}/><select aria-label="Financial basis" value={mode} onChange={e=>setMode(e.target.value)}><option>Actual</option><option>Forecast</option></select><button className="b ghost sm" onClick={more}>Accounts &amp; GST ↗</button></div></div>
  {!!report.length&&<p className="mute">{mode} · {report.length} monthly {report.length===1?'entry':'entries'}</p>}
  <div className="financeGrid">{cards.map(([label,value,hint],i)=><div key={label}><span>{label}</span><b className={report.length&&i===3&&result<0?'negative':''}>{report.length?value:ledgerOnly&&invoices.length&&i===0?money(sum('Sale')):'—'}</b><small>{report.length?hint:ledgerOnly&&invoices.length&&i===0?'Sales invoices':'No snapshot'}</small></div>)}</div>
  <div className="deskHeading"><span className="mute">{ledgerOnly?invoices.length+' invoices · Purchases '+money(sum('Purchase'))+' before GST':'Consolidated totals take precedence over their breakdowns.'}</span><button className="b sm" onClick={edit}>+ Monthly snapshot</button></div>
  {!!report.length&&cash<=threshold&&<p className="negative">Cash has reached the {money(threshold)} alert threshold.</p>}
  {!!report.length&&breakeven!==null&&sales<breakeven&&<p className="negative">Sales are {money(breakeven-sales)} below break-even.</p>}
 </section>
}

export function Timer({minutes}:{minutes:number}){
 const [end,setEnd]=useState(0),[remaining,setRemaining]=useState(minutes*60);
 useEffect(()=>{
  if(!end)return;
  const id=setInterval(()=>{const next=Math.max(0,Math.ceil((end-Date.now())/1000));setRemaining(next);if(!next)setEnd(0)},250);
  return ()=>clearInterval(id)
 },[end]);
 return <section className="panel timer"><span>Focus timer</span><b>{String(Math.floor(remaining/60)).padStart(2,'0')}:{String(remaining%60).padStart(2,'0')}</b>
 <div className="deskActions"><button className="b sm" disabled={!remaining} onClick={()=>setEnd(end?0:Date.now()+remaining*1000)}>{end?'Pause':remaining===minutes*60?'Start '+minutes+' min':'Resume'}</button><button className="b ghost sm" onClick={()=>{setEnd(0);setRemaining(minutes*60)}}>Reset</button></div></section>
}

export function Skyline(){
 return <svg className="skyline" aria-hidden="true" viewBox="0 0 480 190" preserveAspectRatio="xMaxYMax slice">
 <defs><linearGradient id="mist" x1="0" x2="1"><stop stopColor="#112f38"/><stop offset="1" stopColor="#287b78"/></linearGradient>
 <linearGradient id="glow" x2="0" y2="1"><stop stopColor="#ffe99f"/><stop offset="1" stopColor="#ff9d70"/></linearGradient></defs>
 <path fill="url(#mist)" d="M0 0h480v190H0z"/>
 {[80,108,144,188].map(r=><circle key={r} cx="337" cy="122" r={r} fill="none" stroke="#c3fff6" opacity=".14"/>)}
 <circle fill="url(#glow)" cx="337" cy="122" r="57"/>
 <path fill="#65b8a1" d="M100 190l95-59 42-6 41-24 49 24 54-17 25-3 74-44v129z"/>
 <path fill="#38938c" d="M40 190l144-75 35-3 55 32 63-13 37 11 106-52v100z"/>
 <path fill="#155d62" d="M0 190l132-50 63-4 72 23 76-9 51-21 36-4 50-22v87z"/>
 <path fill="#0e424c" d="M0 190l116-35 79 9 48 16 109-13 58-16 70-5v44z"/>
 <path fill="#102f38" d="M0 190V98l83 23 68 39 118 30z"/>
 <path stroke="#cef2d9" fill="none" strokeWidth="1.8" strokeLinecap="round" d="M217 61q7-2 11 5 2-8 9-9M250 43q5-2 8 3 2-6 7-7M265 69q4-1 7 3 2-5 6-5"/>
 </svg>
}
