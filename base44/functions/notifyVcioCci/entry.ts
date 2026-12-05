import { createClientFromRequest } from "npm:@base44/sdk@0.8.54";
import { secrets } from "base44:runtime";
import { normalizeCciAssessment } from "../../shared/cciVcioExport.ts";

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

    const target = secrets.get("VCIO_CCI_WEBHOOK_URL") || "";
    const sharedSecret = secrets.get("VCIO_CCI_SHARED_SECRET") || "";
    if (!target || !sharedSecret) {
      return Response.json({ error: "vCIO CCI connection is not configured" }, { status: 503 });
    }

    const response = await fetch(target, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-vcio-cci-secret": sharedSecret,
      },
      body: JSON.stringify({
        event_type: "assessment.updated",
        occurred_at: new Date().toISOString(),
        source_organization_id: String(assessment.organization_id || ""),
        source_assessment_id: String(assessment.id),
        assessment: normalizeCciAssessment(assessment),
      }),
      signal: AbortSignal.timeout(15000),
    });

    const responseBody = await response.json().catch(() => ({}));
    if (!response.ok) {
      return Response.json({
        error: "vCIO intake rejected the assessment update",
        upstream_status: response.status,
        upstream_code: responseBody?.code || null,
      }, { status: 502 });
    }

    return Response.json({
      success: true,
      source_assessment_id: String(assessment.id),
      delivered_at: new Date().toISOString(),
      intake_status: responseBody?.status || "accepted",
    });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
