import React from "react";
import CapstoneRehearsal from "./CapstoneRehearsal";
import CapstoneSeats from "../CapstoneSeats";
import { useAuth } from "@/lib/AuthContext";
import seatTemplateUrl from "../../../../base44/functions/cloudLearnerAWS/capstoneSeat.json?url";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Label } from "@/components/ui/label";
import { Cpu, MemoryStick, HardDrive } from "lucide-react";
import { isGuidedTemplate } from "@/lib/awsLearnerTemplate";

export default function Step2Environment({ form, updateForm }) {
  const { user } = useAuth();
  const awsProfile = isGuidedTemplate(form);
  const capstone = form.tags?.includes("aws-ir-capstone");
  const { data: profiles = [], isLoading } = useQuery({
    queryKey: ["environment-profiles"],
    queryFn: () => base44.entities.EnvironmentProfile.list(),
    enabled: !awsProfile && !capstone,
  });

  if (capstone) return (
    <section className="space-y-2 rounded border border-slate-700 p-4 text-sm text-gray-300">
      <h3 className="font-semibold text-white">Private AWS incident-response range</h3>
      <p>Client workstation → inline firewall → application server. Each learner seat uses three private t3.micro instances and three encrypted 8 GiB disks in one isolated VPC.</p>
      <p>Instructor rehearsal required before learner assignment. Score the timeline, containment decision and recovery evidence using the task rubric.</p>
      <a href={seatTemplateUrl} download="security-plus-ir-seat.json" className="text-sky-300 underline">Download the AWS seat template</a>
      <CapstoneRehearsal />
      {user?.role === "admin" && <CapstoneSeats instructor templateId={form.id} />}
    </section>
  );

  if (awsProfile) return <div className="rounded border border-sky-800 p-4 space-y-2 text-sm text-gray-300"><p className="font-semibold text-white">Private AWS Linux guest</p><p>Amazon Linux 2023 · t3.micro · 2 vCPU · 1 GiB RAM · 8 GiB encrypted disk</p><p>Guided browser file editor through private Systems Manager endpoints. One isolated network; no public IP or internet gateway.</p><p>Account 935838375949 · us-east-1 · Live preflight and explicit launch acknowledgment are required.</p></div>;
  return (
    <div className="space-y-5">
      {isLoading && <p className="text-gray-500 text-sm animate-pulse">Loading environments...</p>}

      {!isLoading && profiles.length === 0 && (
        <div className="text-center py-10 border border-dashed border-gray-700 rounded-lg">
          <p className="text-gray-400 text-sm mb-2">No environments configured yet.</p>
          <a href="/LabEnvironments" target="_blank" rel="noopener noreferrer"
            className="text-red-400 text-sm underline">Manage environments →</a>
        </div>
      )}

      <div className="space-y-2">
        {/* None option */}
        <div
          onClick={() => updateForm({ environment_profile_id: "" })}
          className={`flex items-center gap-3 p-4 rounded-lg border cursor-pointer transition-all ${
            !form.environment_profile_id ? "border-red-500 bg-red-950/20" : "border-gray-700 hover:border-gray-600"
          }`}
        >
          <div className={`h-4 w-4 rounded-full border-2 flex items-center justify-center ${!form.environment_profile_id ? "border-red-400" : "border-gray-600"}`}>
            {!form.environment_profile_id && <div className="h-2 w-2 rounded-full bg-red-400" />}
          </div>
          <span className="text-gray-300 text-sm">No environment / configure later</span>
        </div>

        {profiles.map(p => (
          <div key={p.id}
            onClick={() => updateForm({ environment_profile_id: p.id })}
            className={`flex items-start gap-3 p-4 rounded-lg border cursor-pointer transition-all ${
              form.environment_profile_id === p.id ? "border-red-500 bg-red-950/20" : "border-gray-700 hover:border-gray-600"
            }`}
          >
            <div className={`h-4 w-4 mt-0.5 rounded-full border-2 flex items-center justify-center ${form.environment_profile_id === p.id ? "border-red-400" : "border-gray-600"}`}>
              {form.environment_profile_id === p.id && <div className="h-2 w-2 rounded-full bg-red-400" />}
            </div>
            <div className="flex-1">
              <Label className="text-white font-medium cursor-pointer text-sm">{p.name}</Label>
              {p.description && <p className="text-gray-400 text-xs mt-0.5">{p.description}</p>}
              <div className="flex gap-3 mt-1.5 text-xs text-gray-500">
                <span className="flex items-center gap-1"><Cpu className="h-3 w-3" />{p.cpu_cores || 2} vCPU</span>
                <span className="flex items-center gap-1"><MemoryStick className="h-3 w-3" />{p.memory_mb || 4096}MB</span>
                <span className="flex items-center gap-1"><HardDrive className="h-3 w-3" />{p.storage_gb || 20}GB</span>
                <span>{p.os_type}</span>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}