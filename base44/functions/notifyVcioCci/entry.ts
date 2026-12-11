import { createClientFromRequest } from "npm:@base44/sdk@0.8.54";
import {
  attemptCciDelivery,
  ensureCciDelivery,
  getOrganization,
} from "../../shared/cciVcioDelivery.ts";

export default async function(req) {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch((error) =>
      error?.status === 401 ? null : Promise.reject(error),
    );
    if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
    if (user.role !== "admin") return Response.json({ error: "Forbidden" }, { status: 403 });

    const body = await req.json().catch(() => ({}));
    const assessmentId = String(body?.assessment_id || "").trim();
    if (!assessmentId) {
      return Response.json({ error: "assessment_id is required" }, { status: 400 });
    }

    const assessment = await base44.asServiceRole.entities.CCIAssessment.get(assessmentId).catch((error) =>
      error?.status === 404 ? null : Promise.reject(error),
    );
    if (!assessment) return Response.json({ error: "Assessment not found" }, { status: 404 });

    const organization = await getOrganization(base44, assessment.organization_id);
    const organizationDomain = organization?.domain || "";
    const delivery = await ensureCciDelivery(base44, assessment, organizationDomain);
    const result = await attemptCciDelivery(
      base44,
      delivery,
      assessment,
      organizationDomain,
    );

    return Response.json({
      success: result.status === "delivered",
      status: result.status,
      event_key: result.event_key,
      source_assessment_id: String(assessment.id),
      source_organization_id: String(assessment.organization_id || ""),
      source_organization_domain: String(result.delivery?.organization_domain || ""),
      attempt_count: Number(result.delivery?.attempt_count || 0),
      delivered_at: result.delivered_at || result.delivery?.delivered_at || null,
      next_attempt_at: result.delivery?.next_attempt_at || null,
      upstream_status: result.upstream_status || null,
      intake_status: result.intake_status || null,
      error: result.error || result.delivery?.last_error || null,
    });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
