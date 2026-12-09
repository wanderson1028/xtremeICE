import React, { useRef, useState } from "react";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";

const steps = [
  ["evidence","Read incident logs"], ["baseline","Check initial connectivity"],
  ["contain","Apply containment"], ["restore","Restore the report"], ["verify","Verify from client"],
];

export default function CapstoneRehearsal() {
  const { user } = useAuth();
  const [stack, setStack] = useState("");
  const [status, setStatus] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState(false);
  const token = useRef("");
  const locked = useRef(false);
  if (user?.role !== "admin") return null;

  async function invoke(action, params) {
    const { data } = await base44.functions.invoke("cloudLearnerAWS", {action,stackId:stack,...params});
    if (data?.error) throw new Error(data.detail || data.error);
    return data;
  }
  async function run(action, step) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    try {
      if (!token.current) token.current = crypto.randomUUID().replaceAll("-","");
      let result = await invoke(action,{step,confirm:"ONE_CAPSTONE_SEAT",runToken:token.current});
      if ("stackId" in result) setStack(result.stackId);
      if (result.status === "ABSENT") token.current = "";
      if (action === "capstonePreflight") setChecked(true);
      if (action === "capstoneStatus") setStatus(result.status);
      if (action === "capstoneStart") setStatus("CREATE_IN_PROGRESS");
      if (action === "capstoneFinish") { setStatus("DELETE_IN_PROGRESS"); setChecked(false); token.current = ""; }
      if (result.commandId) {
        const commandId = result.commandId;
        for (let poll = 0; poll < 25; poll++) {
          setMessage("Waiting for the " + step + " result…");
          await new Promise(resolve=>setTimeout(resolve,1500));
          result = await invoke("capstonePoll",{step,commandId});
          if (!["Pending","InProgress","Delayed"].includes(result.status)) break;
        }
      }
      setMessage([result.status,result.message].filter(Boolean).join("\n"));
    } catch (error) {
      setMessage(error.response?.data?.detail || error.response?.data?.error || error.message || "Rehearsal request failed.");
    } finally { locked.current=false; setBusy(false); }
  }
  const button = (label, action, disabled=false, step) => <button key={action+label} type="button" disabled={disabled || busy}
    className="rounded border border-slate-600 px-3 py-1.5 disabled:opacity-40" onClick={()=>run(action,step)}>{label}</button>;
  return <div className="space-y-3 border-t border-slate-700 pt-3">
    <h4 className="font-semibold text-white">Instructor rehearsal</h4>
    <p>One seat in Northern Virginia. Launch starts a 90-minute expiry schedule and incurs AWS charges for compute, disks and private management endpoints.</p>
    <div className="flex flex-wrap gap-2">
      {button("Check AWS access","capstonePreflight")}
      {button("Launch one seat","capstoneStart",!checked || ["CREATE_COMPLETE","CREATE_IN_PROGRESS","DELETE_IN_PROGRESS"].includes(status))}
      {button("Refresh seat","capstoneStatus")}
      {steps.map(([step,label])=>button(label,"capstoneRun",status!=="CREATE_COMPLETE",step))}
      {button("Finish and delete seat","capstoneFinish",!stack || status==="DELETE_IN_PROGRESS")}
    </div>
    {message && <pre aria-live="polite" className="whitespace-pre-wrap break-words">{message}</pre>}
  </div>;
}
