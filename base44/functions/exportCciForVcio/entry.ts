import { createClientFromRequest } from "npm:@base44/sdk@0.8.54";
import { secrets } from "base44:runtime";
import {
  normalizeCciAssessment,
  normalizeOrganizationDomain,
} from "../../shared/cciVcioExport.ts";

function rows(result) {
  if (Array.isArray(result)) return result;
  return Array.isArray(result?.items) ? result.items : [];
}

async function digest(value) {
  const bytes = new TextEncoder().encode(String(value || ""));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function authorized(req) {
  const expected = secrets.get("VCIO_CCI_SHARED_SECRET") || "";
  const supplied = req.headers.get("x-vcio-cci-secret") || "";
  if (!expected || !supplied) return false;
  return (await digest(expected)) === (await digest(supplied));
}

export default async function(req) {
  try {
    if (!(await authorized(req))) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json().catch(() => ({}));
    const mode = String(body?.mode || "organizations");
    const base44 = createClientFromRequest(req);

    if (mode === "organizations") {
      const [organizationResult, assessmentResult] = await Promise.all([
        base44.asServiceRole.entities.Organization.list({ sort: "name", limit: 500 }),
        base44.asServiceRole.entities.CCIAssessment.list({ sort: "-updated_date", limit: 500 }),
      ]);
      const organizations = rows(organizationResult);
      const assessments = rows(assessmentResult);
      const byId = new Map();

      for (const organization of organizations) {
        byId.set(String(organization.id), {
          source_organization_id: String(organization.id),
          source_organization_name: String(organization.name || "Unnamed organization"),
          source_organization_domain: normalizeOrganizationDomain(organization.domain),
          status: String(organization.status || "active"),
          assessment_count: 0,
          last_assessment_at: null,
        });
      }

      for (const assessment of assessments) {
        const id = String(assessment.organization_id || "");
        if (!id) continue;
        const existing = byId.get(id) || {
          source_organization_id: id,
          source_organization_name: String(assessment.business_name || "Unnamed organization"),
          source_organization_domain: "",
          status: "active",
          assessment_count: 0,
          last_assessment_at: null,
        };
        existing.assessment_count += 1;
        const occurredAt = assessment.analyzed_at || assessment.updated_date || assessment.created_date || null;
        if (occurredAt && (!existing.last_assessment_at || new Date(occurredAt) > new Date(existing.last_assessment_at))) {
          existing.last_assessment_at = occurredAt;
        }
        byId.set(id, existing);
      }

      return Response.json({
        source: "Xtreme I.C.E. CFRS/CCI",
        organizations: Array.from(byId.values()),
      });
    }

    if (mode !== "sync") {
      return Response.json({ error: "Unsupported mode" }, { status: 400 });
    }

    const sourceOrganizationId = String(body?.source_organization_id || "").trim();
    if (!sourceOrganizationId) {
      return Response.json({ error: "source_organization_id is required" }, { status: 400 });
    }

    const cursor = Math.max(0, Number(body?.cursor) || 0);
    const limit = Math.min(25, Math.max(1, Number(body?.limit) || 10));
    const changedAfter = body?.changed_after ? new Date(body.changed_after) : null;

    const [assessmentResult, organization] = await Promise.all([
      base44.asServiceRole.entities.CCIAssessment.filter(
        { organization_id: sourceOrganizationId },
        { sort: "-updated_date", limit: 500 },
      ),
      base44.asServiceRole.entities.Organization.get(sourceOrganizationId).catch((error) =>
        error?.status === 404 ? null : Promise.reject(error),
      ),
    ]);

    let assessments = rows(assessmentResult);
    if (changedAfter && !Number.isNaN(changedAfter.getTime())) {
      assessments = assessments.filter((row) => {
        const stamp = new Date(row.updated_date || row.analyzed_at || row.created_date || 0);
        return !Number.isNaN(stamp.getTime()) && stamp > changedAfter;
      });
    }

    const organizationDomain = normalizeOrganizationDomain(organization?.domain);
    const page = assessments
      .slice(cursor, cursor + limit)
      .map((assessment) => normalizeCciAssessment(assessment, organizationDomain));
    const nextCursor = cursor + page.length;

    return Response.json({
      source: "Xtreme I.C.E. CFRS/CCI",
      source_organization_id: sourceOrganizationId,
      source_organization_domain: organizationDomain,
      assessments: page,
      cursor,
      next_cursor: nextCursor < assessments.length ? nextCursor : null,
      has_more: nextCursor < assessments.length,
      total: assessments.length,
      generated_at: new Date().toISOString(),
    });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
