const STAGES = new Set([
  "planned", "scheduled", "data_collection", "testing_in_progress",
  "technical_validation", "draft_results", "finalized",
  "remediation_in_progress", "retest_required", "retest_completed",
  "closed", "archived",
]);

function text(value, max = 4000) {
  return String(value ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

export function normalizeOrganizationDomain(value) {
  const raw = text(value, 500).toLowerCase();
  if (!raw) return "";
  try {
    const parsed = new URL(raw.includes("://") ? raw : `https://${raw}`);
    return parsed.hostname.replace(/^www\./, "").replace(/\.$/, "");
  } catch {
    return raw
      .replace(/^https?:\/\//, "")
      .split("/")[0]
      .split(":")[0]
      .replace(/^www\./, "")
      .replace(/\.$/, "");
  }
}

function stageFrom(row) {
  const explicit = text(row?.lifecycle_stage, 64);
  if (STAGES.has(explicit)) return explicit;
  const status = text(row?.status, 64).toLowerCase();
  if (status === "draft") return "planned";
  if (status === "analyzing") return "technical_validation";
  if (status === "completed") return "finalized";
  return "technical_validation";
}

function severity(value) {
  const raw = text(value, 32).toLowerCase();
  if (["critical", "high", "medium", "low", "informational"].includes(raw)) return raw;
  if (raw === "info") return "informational";
  return "unspecified";
}

function stableId(parts) {
  const input = parts.map((part) => text(part, 500).toLowerCase()).join("|");
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return "cci-" + (hash >>> 0).toString(16).padStart(8, "0");
}

function normalizeFinding(item, assessmentId, kind, index) {
  const title = text(item?.title || item?.name || item?.finding || "Untitled finding", 500);
  return {
    source_finding_id: text(item?.id || item?.finding_id || item?.external_id, 200) ||
      stableId([assessmentId, kind, title, item?.severity, item?.affected_asset, item?.source_report, index]),
    source_type: kind,
    title,
    severity: severity(item?.severity || item?.risk || item?.priority),
    status: text(item?.status || "open", 64).toLowerCase(),
    description: text(item?.description || item?.summary || item?.evidence, 6000),
    business_impact: text(item?.business_impact || item?.business_relevance || item?.security_impact, 3000),
    recommendation: text(item?.recommendation || item?.remediation || item?.solution, 4000),
    affected_asset: text(item?.affected_asset || item?.host || item?.asset, 500),
    source_report: text(item?.source_report || item?.report_name, 500),
    first_observed_at: item?.created_at || item?.discovered_at || null,
    last_observed_at: item?.updated_at || item?.last_seen_at || null,
  };
}

function normalizeAttack(item, assessmentId, index) {
  return {
    source_finding_id: text(item?.id || item?.external_id, 200) ||
      stableId([assessmentId, "attack", item?.name, item?.status, item?.affected_asset, index]),
    source_type: "attack_path",
    title: text(item?.name || item?.attack_correlation_type || "Validated attack activity", 500),
    severity: item?.status === "successful" ? "critical" : "high",
    status: text(item?.status || "attempted", 64).toLowerCase(),
    description: text(item?.outcome || item?.evidence, 6000),
    business_impact: text(item?.business_relevance, 3000),
    recommendation: "",
    affected_asset: text(item?.affected_asset, 500),
    source_report: text(item?.source_report, 500),
    first_observed_at: null,
    last_observed_at: null,
  };
}

export function normalizeCciAssessment(row, sourceOrganizationDomain = "") {
  const assessmentId = text(row?.id, 200);
  const organizationDomain = normalizeOrganizationDomain(sourceOrganizationDomain);
  const vulnerabilityFindings = Array.isArray(row?.vulnerability_findings) ? row.vulnerability_findings : [];
  const pentestFindings = Array.isArray(row?.pentest_findings) ? row.pentest_findings : [];
  const attacks = Array.isArray(row?.attack_evidence) ? row.attack_evidence : [];
  const lifecycleEvents = (Array.isArray(row?.lifecycle_events) ? row.lifecycle_events : [])
    .slice(-200)
    .map((event) => ({
      stage: STAGES.has(text(event?.stage, 64)) ? text(event.stage, 64) : stageFrom(row),
      occurred_at: event?.occurred_at || event?.timestamp || null,
      note: text(event?.note || event?.description, 2000),
      actor: text(event?.actor || event?.updated_by, 300),
      source: text(event?.source || "Xtreme I.C.E.", 100),
    }));

  return {
    source_assessment_id: assessmentId,
    source_organization_id: text(row?.organization_id, 200),
    source_organization_name: text(row?.business_name, 500),
    source_organization_domain: organizationDomain,
    assessment_name: text(row?.business_name ? row.business_name + " Security Assessment" : "CCI Assessment", 500),
    source_status: text(row?.status, 64),
    lifecycle_stage: stageFrom(row),
    lifecycle_events: lifecycleEvents,
    source_mode: text(row?.source_mode, 64),
    assessment_date: row?.source_assessment_date || row?.assessment_dates?.penetration_test || row?.analyzed_at || row?.created_date || null,
    analyzed_at: row?.analyzed_at || null,
    finalized_at: row?.finalized_at || (row?.status === "completed" ? row?.analyzed_at || row?.updated_date || null : null),
    closed_at: row?.closed_at || null,
    source_updated_at: row?.updated_date || row?.profile_updated_at || row?.analyzed_at || row?.created_date || null,
    revision_number: Number(row?.revision_number || 1),
    is_current_rating: row?.is_current_rating === true,
    final_score: Number.isFinite(Number(row?.final_score)) ? Number(row.final_score) : null,
    rating_band: text(row?.rating_band, 100),
    score_change: Number.isFinite(Number(row?.score_change)) ? Number(row.score_change) : null,
    vulnerability_score: Number.isFinite(Number(row?.vulnerability_score)) ? Number(row.vulnerability_score) : null,
    penetration_test_score: Number.isFinite(Number(row?.penetration_test_score)) ? Number(row.penetration_test_score) : null,
    data_confidence: text(row?.data_confidence, 64),
    confidence_message: text(row?.confidence_message, 2000),
    executive_summary: text(row?.executive_summary, 8000),
    executive_score_explanation: row?.executive_score_explanation || {},
    primary_deduction: text(row?.primary_deduction, 2000),
    coverage_summary: text(row?.coverage_summary, 4000),
    remediation_status: text(row?.remediation_status || "not_started", 64),
    retest_status: text(row?.retest_status || "not_required", 64),
    calculation_version: text(row?.calculation_version, 100),
    finding_counts: {
      vulnerability: vulnerabilityFindings.length,
      penetration_test: pentestFindings.length,
      attack_paths: attacks.length,
      total: vulnerabilityFindings.length + pentestFindings.length + attacks.length,
    },
    findings: [
      ...vulnerabilityFindings.slice(0, 500).map((item, index) => normalizeFinding(item, assessmentId, "vulnerability", index)),
      ...pentestFindings.slice(0, 500).map((item, index) => normalizeFinding(item, assessmentId, "penetration_test", index)),
      ...attacks.slice(0, 250).map((item, index) => normalizeAttack(item, assessmentId, index)),
    ],
    report_metadata: (Array.isArray(row?.report_files) ? row.report_files : []).slice(0, 50).map((file) => ({
      name: text(file?.name || file?.file_name || file?.title, 500),
      category: text(file?.category || file?.report_type, 100),
      date: file?.report_date || file?.uploaded_at || null,
    })),
  };
}
