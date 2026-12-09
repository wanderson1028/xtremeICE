import React, { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { learnerCall, learnerError } from "@/lib/cloudLearnerClient";

const controls = "rounded border border-slate-600 px-3 py-1.5 disabled:opacity-40";
const inputStyle = "block w-full rounded border border-slate-600 bg-slate-950 p-2 mt-1";
const steps = [
  ["evidence","Read incident logs"],["baseline","Check initial connectivity"],
  ["contain","Apply containment"],["paired","Test both services"],["restore","Restore the report"],["verify","Verify from client"],
];
const written = [["timeline","UTC timeline and evidence limits"],["decision","Containment decision and impact"],["handoff","Recovery evidence and follow-up"]];
const manual = ["correlation","impact","reason","handoff"];
const empty = {timeline:"",decision:"",handoff:""};

function Seat({ entry, instructor, reload }) {
  const [seat,setSeat]=useState(entry),[history,setHistory]=useState([]),[state,setState]=useState(""),[busy,setBusy]=useState(false);
  const [message,setMessage]=useState(""),[error,setError]=useState(""),[answers,setAnswers]=useState(empty),[marks,setMarks]=useState([]);
  const [op,setOp]=useState(""),[clock,setClock]=useState(Date.now),[confirming,setConfirming]=useState("");
  const call=useCallback((action,fields={})=>learnerCall("capstoneCase"+action,{case_id:entry.id,...fields}),[entry.id]);
  const read=useCallback(async()=>{
    const result=await call("Read");setSeat(result.seat);setHistory(result.history);
    return result;
  },[call]);
  useEffect(()=>{
    let live=true;
    call("Read").then(result=>{
      if (!live) return;
      setSeat(result.seat);setHistory(result.history);setAnswers({...empty,...result.seat.submission});
      setMarks(result.seat.grade?.criteria.filter(c=>manual.includes(c.check)&&c.earned).map(c=>c.check)||[]);
      const pending=result.history.find(o=>o.status==="pending");
      if (!instructor && pending && !result.seat.finished && Date.parse(result.seat.expires)>Date.now()) setOp(pending.id);
    }).catch(e=>{if(live)setError(learnerError(e));});
    const timer=setInterval(()=>setClock(Date.now()),1000);
    return ()=>{live=false;clearInterval(timer);};
  },[call,instructor]);
  const closed=!!seat.finished || Date.parse(seat.expires)<=clock;
  useEffect(()=>{
    if (!seat.started) return;
    let live=true,timer;
    const poll=async()=>{
      try {const d=await call("Status");if(!live)return;setState(d.status);
        if (["ABSENT","DELETE_COMPLETE"].includes(d.status) || (d.status==="CREATE_COMPLETE"&&!closed)) return;
      } catch(e){if(!live)return;setError(learnerError(e));}
      if(live)timer=setTimeout(poll,8000);
    };
    poll();return()=>{live=false;clearTimeout(timer);};
  },[call,seat.started,closed]);
  useEffect(()=>{
    if (!op || closed) return;
    let live=true,timer;
    const poll=async()=>{
      try {
        const result=await call("Poll",{operation_id:op});if(!live)return;
        if (result.status==="pending") {timer=setTimeout(poll,1800);return;}
        setOp("");setMessage(result.message||result.status);await read();
      } catch(e){if(live){setError(learnerError(e));setOp("");}}
    };
    poll();return()=>{live=false;clearTimeout(timer);};
  },[op,closed,call,read]);
  const perform=async(fn)=>{
    setBusy(true);setError("");setMessage("");
    try {await fn();await read();}catch(e){setError(learnerError(e));}finally{setBusy(false);}
  };
  const start=()=>perform(async()=>{const r=await call("Start",{confirm:"START_ONE_SEAT"});setState(r.status);});
  const finish=()=>perform(async()=>{const r=await call("Finish");setState(r.status);await reload();});
  const run=step=>perform(async()=>{const r=await call("Step",{step});setOp(r.operation_id);});
  const save=(final=false)=>perform(async()=>{await call("Submit",{...Object.fromEntries(written.map(([k])=>[k,answers[k]||""])),final});setMessage(final?"Final worksheet submitted.":"Worksheet saved.");});
  const grade=()=>perform(async()=>{const r=await call("Mark",{criteria:marks});setMessage("Score saved: "+r.grade.score+"/100.");await reload();});
  const allCriteria=seat.tasks.flatMap(t=>t.criteria);
  const locked=busy || (!!op && !closed);
  return <article className="space-y-3 rounded border border-slate-700 p-4" aria-label={"Capstone seat "+seat.seat}>
    <h4 className="font-semibold">Seat {seat.seat} · {seat.learner}</h4>
    {!instructor&&<Link className="text-sky-300 underline" to={"/LearnerWorkspace?capstone="+seat.id}>Open saved case</Link>}
    <p>{closed?"Window closed":"Window closes "+new Date(seat.expires).toLocaleTimeString()}{" · "}{state || (seat.started?"Checking AWS":"Awaiting launch")}</p>
    {!instructor && !closed && !seat.started && <button type="button" className={controls} disabled={locked} onClick={start}>Start my three-machine seat</button>}
    {!instructor && seat.started && !closed && !seat.submitted && <>
      <div>{seat.tasks.map(t=><p key={t.id} className="mb-2"><strong>{t.title}.</strong> {t.instructions}</p>)}</div>
      <div className="flex flex-wrap gap-2">{steps.map(([step,label])=><button type="button" className={controls} key={step} disabled={locked || state!=="CREATE_COMPLETE"} onClick={()=>run(step)}>{label}</button>)}</div>
      {op&&<p role="status">Waiting for the guest observation…</p>}
      {written.map(([key,label])=><label key={key} className="block">{label}<textarea className={inputStyle} maxLength={4000} value={answers[key]||""} onChange={e=>setAnswers(a=>({...a,[key]:e.target.value}))}/></label>)}
      <button type="button" className={controls} disabled={locked} onClick={()=>save()}>Save my worksheet</button>
      <button type="button" className={controls} disabled={locked} onClick={()=>setConfirming("submit")}>Submit final worksheet</button>
    </>}
    {seat.submission&&<details open={instructor||closed}><summary>{seat.submitted?"Final worksheet":"Saved worksheet"}</summary>{written.map(([k,label])=><p key={k} className="whitespace-pre-wrap"><strong>{label}.</strong> {seat.submission[k]||"No response"}</p>)}</details>}
    {!!history.length&&<details open><summary>Guest observations ({history.length})</summary><ul className="space-y-2">{history.map(h=><li key={h.id}><strong>{h.step} · {h.status}</strong><pre className="whitespace-pre-wrap break-words">{h.message}</pre>
      {!instructor && h.status==="pending" && !closed && !op && <button type="button" className={controls} onClick={()=>setOp(h.id)}>Check this observation</button>}</li>)}</ul></details>}
    {instructor && (closed || seat.submitted) && seat.submission && <fieldset className="space-y-2"><legend>Mark the written criteria</legend>
      {allCriteria.filter(c=>manual.includes(c.check)).map(c=><label key={c.check} className="block"><input type="checkbox" checked={marks.includes(c.check)} onChange={e=>setMarks(prev=>e.target.checked?[...prev,c.check]:prev.filter(k=>k!==c.check))}/> {c.description} ({c.points})</label>)}
      <p>Connectivity and recovery points use the saved AWS observations.</p>
      <button type="button" className={controls} disabled={locked} onClick={grade}>Save rubric score</button>
    </fieldset>}
    {seat.grade&&<section aria-label="Retained score"><strong>Score {seat.grade.score}/100 · {seat.grade.passed?"Pass":"Below passing score"}</strong>
      <ul>{seat.grade.criteria.map(c=><li key={c.check}>{c.description} · {c.earned}/{c.points}</li>)}</ul></section>}
    <div className="flex gap-2">
      <button type="button" className={controls} disabled={locked} onClick={()=>perform(async()=>{if(seat.started)setState((await call("Status")).status);})}>Refresh case</button>
      {!closed && <button type="button" className={controls} disabled={locked} onClick={()=>setConfirming("close")}>Close this seat</button>}
      {closed && seat.started && state==="DELETE_FAILED" && <button type="button" className={controls} disabled={locked} onClick={finish}>Retry AWS cleanup</button>}
    </div>
    {confirming && <div role="group" className="space-y-2 rounded border border-slate-600 p-3">
      <p>{confirming==="submit"?"Submit the final worksheet for marking and end guest actions?":"Close this seat and release its AWS resources? Saved work and observations remain available."}</p>
      <button type="button" className={controls} disabled={locked} onClick={()=>{const choice=confirming;setConfirming("");if(choice==="submit")save(true);else finish();}}>{confirming==="submit"?"Confirm final submission":"Confirm seat closure"}</button>
      <button type="button" className={controls} onClick={()=>setConfirming("")}>Cancel</button>
    </div>}
    {message&&<pre role="status" className="whitespace-pre-wrap">{message}</pre>}
    {error&&<p role="alert" className="text-amber-300">{error}</p>}
  </article>;
}

export default function CapstoneSeats({instructor=false,templateId}) {
  const [rows,setRows]=useState([]),[users,setUsers]=useState([]),[selected,setSelected]=useState(""),[slot,setSlot]=useState(1);
  const [busy,setBusy]=useState(false),[error,setError]=useState("");
  const [reviewedId,setReviewedId]=useState(""),[seatCount,setSeatCount]=useState(0);
  const [params]=useSearchParams();
  const requested=instructor ? null : params.get("capstone");
  const fetchCases=useCallback(async()=>{
    if(requested) {
      const d=await learnerCall("capstoneCaseRead",{case_id:requested});return {cases:[d.seat]};
    }
    return learnerCall("capstoneCaseList",{view:instructor?"instructor":"learner"});
  },[requested,instructor]);
  const load=useCallback(async()=>{const d=await fetchCases();setRows(d.cases);},[fetchCases]);
  useEffect(()=>{
    let live=true;setRows([]);setError("");
    fetchCases().then(d=>{if(live){setRows(d.cases);setReviewedId(d.template_id||"");setSeatCount(d.seat_count||0);}}).catch(e=>{if(live)setError(learnerError(e));});
    return()=>{live=false;};
  },[fetchCases]);
  useEffect(()=>{if(instructor)learnerCall("assignmentCatalog").then(d=>setUsers(d.users.filter(u=>u.role==="user"))).catch(e=>setError(learnerError(e)));},[instructor]);
  const open=async()=>{
    setBusy(true);setError("");
    try {await learnerCall("capstoneCaseOpen",{template_id:templateId,seat:slot,user_id:selected,confirm:"OPEN_ONE_WINDOW"});await load();}
    catch(e){setError(learnerError(e));}finally{setBusy(false);}
  };
  if(!instructor&&!rows.length&&!error)return null;
  if(instructor && reviewedId && reviewedId!==templateId) return <Link className="text-sky-300 underline" to={"/LabBuilder?id="+reviewedId}>Open the saved rehearsal to assign learner seats</Link>;
  return <section className="space-y-3 rounded border border-slate-700 p-4">
    <h3 className="text-lg font-semibold">{instructor?"Assigned capstone seats":"Security+ incident response capstone"}</h3>
    {instructor&&<><p>Open a 90-minute window for one learner. The learner starts the client, firewall and server from Assigned Labs.</p>
      <label className="block">Capstone learner<select className={inputStyle} value={selected} onChange={e=>setSelected(e.target.value)}><option value="">Choose a learner</option>{users.map(u=><option key={u.id} value={u.id}>{u.name} ({u.email})</option>)}</select></label>
      <label className="block">Rehearsal seat<select className={inputStyle} value={slot} onChange={e=>setSlot(Number(e.target.value))}>{Array.from({length:seatCount},(_,i)=><option key={i+1} value={i+1}>Seat {i+1}</option>)}</select></label>
      <button type="button" className={controls} disabled={busy||!selected||!reviewedId||reviewedId!==templateId} onClick={open}>Open learner window</button></>}
    {requested&&<Link className="text-sky-300 underline" to="/LearnerWorkspace">All my assigned labs</Link>}
    {rows.map(row=><Seat key={row.id} entry={row} instructor={instructor} reload={load}/>)}
    {error&&<p role="alert" className="text-amber-300">{error}</p>}
  </section>;
}
