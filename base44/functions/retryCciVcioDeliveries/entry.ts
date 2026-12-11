import { createClientFromRequest } from "npm:@base44/sdk@0.8.54";
import {
  attemptCciDelivery,
  buildCciEventKey,
  ensureCciDelivery,
  entityRows,
  markDeliveryDeadLetter,
  MAX_CCI_DELIVERY_ATTEMPTS,
} from "../../shared/cciVcioDelivery.ts";
import { normalizeCciAssessment } from "../../shared/cciVcioExport.ts";

async function listAll(entity, sort, maximum = 5000) {
  const items = [];
  let cursor;
  do {
    const page = await entity.list({
      sort,
      limit: Math.min(100, maximum - items.length),
      ...(cursor ? { cursor } : {}),
    });
    const rows = entityRows(page);
    items.push(...rows);
    cursor = !Array.isArray(page) && page?.has_more ? page.next_cursor : null;
  } while (cursor && items.length < maximum);
  return items.slice(0, maximum);
}

function timestamp(value) {
  const parsed = new Date(value || 0);
  return Number.isNaN(parsed.getTime()) ? 0 : parsed.getTime();
}

function dueForRetry(delivery, now) {
  if (delivery.state === "pending") return true;
  if (delivery.state === "queued") {
    return !delivery.next_attempt_at || timestamp(delivery.next_attempt_at) <= now;
  }
  if (delivery.state === "processing") {
    return !delivery.last_attempt_at || timestamp(delivery.last_attempt_at) <= now - 10 * 60 * 1000;
  }
  return false;
}

export default async function(req) {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch((error) =>
      error?.status === 401 ? null : Promise.reject(error),
    );
    if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
    if (user.role !== "admin") return Response.json({ error: "Forbidden" }, { status: 403 });

    const body = await req.json().catch(() => ({}));
    const backfillLimit = Math.min(500, Math.max(1, Number(body?.backfill_limit) || 100));
    const retryLimit = Math.min(100, Math.max(1, Number(body?.retry_limit) || 25));

    const [assessments, organizations, existingDeliveries] = await Promise.all([
      listAll(base44.asServiceRole.entities.CCIAssessment, "-updated_date"),
      listAll(base44.asServiceRole.entities.Organization, "name"),
      listAll(base44.asServiceRole.entities.CciVcioDelivery, "-created_date"),
    ]);

    const organizationById = new Map(
      organizations.map((organization) => [String(organization.id), organization]),
    );
    const assessmentById = new Map(
      assessments.map((assessment) => [String(assessment.id), assessment]),
    );
    const deliveryByEvent = new Map(
      existingDeliveries.map((delivery) => [String(delivery.event_key), delivery]),
    );

    let backfilled = 0;
    for (const assessment of assessments) {
      if (backfilled >= backfillLimit) break;
      const organization = organizationById.get(String(assessment.organization_id || ""));
      const domain = organization?.domain || "";
      const eventKey = buildCciEventKey(normalizeCciAssessment(assessment, domain));
      if (deliveryByEvent.has(eventKey)) continue;
      const created = await ensureCciDelivery(base44, assessment, domain);
      deliveryByEvent.set(eventKey, created);
      backfilled += 1;
    }

    const now = Date.now();
    const due = Array.from(deliveryByEvent.values())
      .filter((delivery) => dueForRetry(delivery, now))
      .sort((left, right) =>
        timestamp(left.next_attempt_at || left.created_date) -
        timestamp(right.next_attempt_at || right.created_date)
      )
      .slice(0, retryLimit);

    const counts = {
      delivered: 0,
      queued: 0,
      dead_letter: 0,
      superseded: 0,
      skipped: 0,
    };
    const results = [];

    for (const delivery of due) {
      if (Number(delivery.attempt_count || 0) >= MAX_CCI_DELIVERY_ATTEMPTS) {
        const dead = await markDeliveryDeadLetter(
          base44,
          delivery,
          `Maximum delivery attempts (${MAX_CCI_DELIVERY_ATTEMPTS}) reached before retry.`,
        );
        counts.dead_letter += 1;
        results.push({
          event_key: delivery.event_key,
          status: "dead_letter",
          attempt_count: dead.attempt_count,
        });
        continue;
      }

      const assessment = assessmentById.get(String(delivery.assessment_id || ""));
      const organization = assessment
        ? organizationById.get(String(assessment.organization_id || ""))
        : null;
      const result = await attemptCciDelivery(
        base44,
        delivery,
        assessment,
        organization?.domain || delivery.organization_domain || "",
      );
      if (Object.prototype.hasOwnProperty.call(counts, result.status)) {
        counts[result.status] += 1;
      } else {
        counts.skipped += 1;
      }
      results.push({
        event_key: result.event_key,
        status: result.status,
        attempt_count: Number(result.delivery?.attempt_count || 0),
        upstream_status: result.upstream_status || null,
        error: result.error || result.delivery?.last_error || null,
      });
    }

    return Response.json({
      success: true,
      scanned_assessments: assessments.length,
      scanned_deliveries: existingDeliveries.length,
      backfilled,
      due_count: due.length,
      processed: results.length,
      counts,
      results,
      completed_at: new Date().toISOString(),
    });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
