import React, { useState, useEffect } from "react";
import { useNavigate, Link } from "react-router-dom";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/components/ui/use-toast";
import { ChevronLeft, FileText, Server, BookOpen, Target, Download } from "lucide-react";

import Step1Basics from "@/components/labs/builder/Step1Basics";
import Step2Environment from "@/components/labs/builder/Step2Environment";
import LabContentEditor from "@/components/labs/builder/LabContentEditor";
import Step5NiceMapping from "@/components/labs/builder/Step5NiceMapping";
import StepExportConfig from "@/components/labs/builder/StepExportConfig";
import GeneratorPanel from "@/components/labs/builder/GeneratorPanel";
import SectionCard from "@/components/labs/builder/SectionCard";
import BuilderSidebar from "@/components/labs/builder/BuilderSidebar";
import { normalizeTasks, validateLabContent } from "@/lib/taskModel";
import { isGuidedTemplate, assessGuidedTemplate } from "@/lib/awsLearnerTemplate";

import securityPlusCapstone from "@/lib/securityPlusCapstone.json";

const DEFAULT_FORM = {
  title: "", description: "", difficulty: "Beginner",
  estimated_duration_minutes: 60, tags: [], status: "draft",
  environment_profile_id: "",
  objectives: [], prerequisites: [], passing_score: 70,
  nice_category: "", nice_work_role: "", nice_task_ids: [], nice_knowledge_ids: [], nice_skill_ids: [],
  lab_content: { scenario: "", tasks: [], success_criteria: "" },
};

const SECTIONS = [
  { id: "basics", label: "Basics & Objectives", icon: FileText },
  { id: "environment", label: "Environment", icon: Server },
  { id: "content", label: "Lab Content", icon: BookOpen },
  { id: "nice", label: "NICE Mapping", icon: Target },
  { id: "exports", label: "Export Config", icon: Download },
];

export default function LabBuilder() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const urlParams = new URLSearchParams(window.location.search);
  const editId = urlParams.get("id");

  const [form, setForm] = useState(() => {
    if (editId || urlParams.get("preset") !== "security-plus-ir") return DEFAULT_FORM;
    return { ...DEFAULT_FORM, ...structuredClone(securityPlusCapstone) };
  });
  const [saving, setSaving] = useState(false);
  const { toast } = useToast();

  const { data: existing } = useQuery({
    queryKey: ["lab-template", editId],
    queryFn: () => base44.entities.LabTemplate.filter({ id: editId }).then((r) => r[0]),
    enabled: !!editId,
  });

  useEffect(() => {
    if (existing) {
      const content = existing.lab_content || {};
      const savedTasks = existing.tags?.includes("aws-ir-capstone") && Array.isArray(content.tasks)
        ? content.tasks.map(task => {
            const original = securityPlusCapstone.lab_content.tasks.find(item => item.id === task.id);
            return original ? { ...task, points: task.points ?? original.points, task_type: task.task_type ?? original.task_type } : task;
          })
        : content.tasks;
      setForm({
        ...DEFAULT_FORM,
        ...existing,
        lab_content: { ...content, tasks: normalizeTasks(savedTasks) },
      });
    }
  }, [existing]);

  const updateForm = (updates) => setForm((prev) => ({ ...prev, ...updates }));

  const scrollToSection = (id) => {
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const handleSave = async (options = {}) => {
    setSaving(true);
    try {
      const labContent = {
        ...(form.lab_content || {}),
        tasks: normalizeTasks(form.lab_content?.tasks),
      };
      const validation = validateLabContent(labContent);
      if (validation.errors.length) {
        toast({ title: "Fix task validation errors before saving", description: validation.errors.join(" "), variant: "destructive" });
        return;
      }
      if (options.openLearner === true) {
        const assessment = assessGuidedTemplate({ ...form, lab_content: labContent });
        if (!assessment.ready) { toast({ title: "AWS profile needs changes", description: assessment.errors.join(" "), variant: "destructive" }); return; }
      }
      const payload = { ...form, lab_content: labContent };
      let savedId = editId;
      if (editId) {
        await base44.entities.LabTemplate.update(editId, payload);
      } else {
        const created = await base44.entities.LabTemplate.create(payload);
        savedId = created.id;
      }
      setForm(payload);
      queryClient.invalidateQueries({ queryKey: ["lab-templates"] });
      toast({ title: "Lab saved", description: "Your lab template has been saved successfully." });
      if (options.openLearner === true) navigate(`/CloudLearnerPoc?template_id=${savedId}`);
      else if (!editId) navigate(`/LabBuilder?id=${savedId}`, { replace: true });
    } catch (error) {
      toast({ title: "Lab could not be saved", description: error?.message || "Please try again.", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const labContent = form.lab_content || {};
  const taskCount = (labContent.tasks || []).length;
  const basicsComplete = !!form.title;
  const contentComplete = taskCount > 0;
  const niceComplete = !!(form.nice_category && form.nice_work_role);
  const awsProfile = isGuidedTemplate(form);
  const awsAssessment = awsProfile ? assessGuidedTemplate(form) : null;

  return (
    <div className="min-h-screen bg-gray-950 p-4 lg:p-6">
      <div className="max-w-7xl mx-auto">
        <Link
          to="/LabBuilderDashboard"
          className="inline-flex items-center gap-1 text-gray-400 hover:text-white text-sm mb-5 transition-colors"
        >
          <ChevronLeft className="h-4 w-4" /> Course Lab Builder
        </Link>

        <div className="mb-6">
          <h1 className="text-2xl font-bold text-white">
            {editId ? "Edit Lab Template" : "Create Lab Template"}
          </h1>
          <p className="text-gray-400 text-sm mt-1">
            Build a NICE Framework-aligned lab — all sections are editable below
          </p>
        </div>

        {awsProfile && <section className="border border-sky-800 rounded-lg p-4 mb-5 text-gray-200 space-y-2"><h2 className="font-semibold">AWS guided learner profile</h2><p>Review the AI-generated courseware below. Saving and opening the learner task uses this template for provisioning and freezes its instructions and validation criteria.</p><p className={awsAssessment.ready ? "text-green-300" : "text-amber-300"}>Deployment compatibility: {awsAssessment.ready ? "Ready" : "Needs changes"}</p>{awsAssessment.errors.map((error, i) => <p key={i} className="text-amber-300 text-sm">{error}</p>)}<button type="button" disabled={saving || !awsAssessment.ready} onClick={() => handleSave({ openLearner: true })} className="rounded bg-sky-800 px-4 py-2 disabled:opacity-40">Save & open AWS learner task</button></section>}
        <div className="grid grid-cols-1 lg:grid-cols-[260px_1fr] gap-6">
          {/* Sidebar */}
          <BuilderSidebar
            form={form}
            saving={saving}
            onSave={handleSave}
            sections={SECTIONS}
            onNavigate={scrollToSection}
          />

          {/* Main Canvas */}
          <div className="space-y-4 min-w-0">
            {!awsProfile && <GeneratorPanel updateForm={(updates) => updateForm({
              ...updates,
              ...(updates.lab_content ? {
                lab_content: {
                  ...updates.lab_content,
                  tasks: normalizeTasks(updates.lab_content.tasks),
                },
              } : {}),
            })} />}

            <SectionCard
              id="basics"
              icon={FileText}
              title="Basics & Objectives"
              subtitle="Title, description, difficulty, and learning objectives"
              tip="Clear learning objectives help students understand what they'll achieve and guide your assessment design. Aim for 3–5 measurable objectives."
              complete={basicsComplete}
            >
              <Step1Basics form={form} updateForm={updateForm} />
            </SectionCard>

            <SectionCard
              id="environment"
              icon={Server}
              title="Lab Environment"
              subtitle="Select the workspace image for this lab"
              tip="The environment provides students with a consistent, isolated workspace. You can skip this and configure it later."
              complete={true}
            >
              <Step2Environment form={form} updateForm={updateForm} />
            </SectionCard>

            <SectionCard
              id="content"
              icon={BookOpen}
              title="Lab Content"
              subtitle="Scenario narrative, step-by-step tasks, and success criteria"
              tip="This section holds the lab-specific courseware: the scenario students work through, the tasks they must complete, and how to verify success. Full course module structures are managed elsewhere."
              complete={contentComplete}
            >
              <LabContentEditor form={form} updateForm={updateForm} />
            </SectionCard>

            <SectionCard
              id="nice"
              icon={Target}
              title="NICE Framework Mapping"
              subtitle="Align with the NICE Cybersecurity Workforce Framework"
              tip="NICE mapping helps students and employers understand how this lab develops specific workforce competencies."
              complete={niceComplete}
            >
              <Step5NiceMapping form={form} updateForm={updateForm} />
            </SectionCard>

            <SectionCard
              id="exports"
              icon={Download}
              title="Export Artifacts"
              subtitle="Generate and download educational materials"
              tip="Click Generate on any artifact to create it on demand. Use Regenerate to refresh content after editing your lab."
              complete={true}
            >
              <StepExportConfig form={form} updateForm={updateForm} />
            </SectionCard>
          </div>
        </div>

      </div>
    </div>
  );
}