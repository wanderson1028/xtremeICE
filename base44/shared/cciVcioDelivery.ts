import { secrets } from "base44:runtime";
import { normalizeCciAssessment, normalizeOrganizationDomain } from "./cciVcioExport.ts";

export const MAX_CCI_DELIVERY_ATTEMPTS = 8;
const RETRY_MINUTES = [5, 15, 60, 180, 720, 1440, 1440, 1440];

export function entityRows(result) {
  if (Array.isArray(result)) return result;
  return Array.isArray(result?.items) ? result.items : [];
}

function clean(value, max = 1000) {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

function safeTimestamp(value) {
  const parsed = new Date(value || 0);
  return Number.isNaN(parsed.getTime()) ? "unknown" : parsed.toISOString();
}

export function buildCciEventKey(normalizedAssessment) {
  const assessmentId = clean(normalizedAssessment?.source_assessment_id, 200) || "unknown";
  const revision = Math.max(1, Number(normalizedAssessment?.revision_number) || 1);
  const updatedAt = safeTimestamp(
    normalizedAssessment?.source_updated_at || normalizedAssessment?.assessment_date,
  );
  return `cci:${assessmentId}:r${revision}:${updatedAt}`;
}

export async function getOrganization(base44, organizationId) {
  const id = clean(organizationId, 200);
  if (!id) return null;
  return base44.asServiceRole.entities.Organization.get(id).catch((error) =>
    error?.status === 404 ? null : Promise.reject(error),
  );
}

export function deliveryPayload(assessment, organizationDomain, eventKey, occurredAt) {
  const normalized = normalizeCciAssessment(assessment, organizationDomain);
  const key = eventKey || buildCciEventKey(normalized);
  return {
    event_type: "assessment.updated",
    event_key: key,
    occurred_at: occurredAt || normalized.source_updated_at || new Date().toISOString(),
    source_organization_id: normalized.source_organization_id,
    source_organization_domain: normalized.source_organization_domain,
    source_assessment_id: normalized.source_assessment_id,
    assessment: normalized,
  };
}

export async function ensureCciDelivery(base44, assessment, organizationDomain = "") {
  const normalized = normalizeCciAssessment(assessment, organizationDomain);
  const eventKey = buildCciEventKey(normalized);
  const found = entityRows(await base44.asServiceRole.entities.CciVcioDelivery.filter(
    { event_key: eventKey },
    { sort: "-created_date", limit: 10 },
  ));

  if (found.length) {
    const [primary, ...duplicates] = found;
    if (duplicates.length) {
      await Promise.allSettled(duplicates.map((row) =>
        base44.asServiceRole.entities.CciVcioDelivery.update(row.id, {
          state: "superseded",
          last_error: "Duplicate outbox event superseded by the primary event record.",
          next_attempt_at: null,
        })
      ));
    }
    const domain = normalizeOrganizationDomain(organizationDomain);
    if (domain && domain !== primary.organization_domain) {
      return base44.asServiceRole.entities.CciVcioDelivery.update(primary.id, {
        organization_domain: domain,
      });
    }
    return primary;
  }

  const occurredAt = normalized.source_updated_at || normalized.assessment_date || new Date().toISOString();
  return base44.asServiceRole.entities.CciVcioDelivery.create({
    event_key: eventKey,
    assessment_id: normalized.source_assessment_id,
    organization_id: normalized.source_organization_id,
    organization_domain: normalized.source_organization_domain,
    revision_number: normalized.revision_number,
    source_updated_at: normalized.source_updated_at || occurredAt,
    occurred_at: occurredAt,
    state: "pending",
    attempt_count: 0,
    next_attempt_at: new Date().toISOString(),
    last_error: "",
    response_code: "",
    payload_version: "1",
  });
}

function nextAttemptAt(attemptCount) {
  const minutes = RETRY_MINUTES[Math.min(Math.max(attemptCount - 1, 0), RETRY_MINUTES.length - 1)];
  return new Date(Date.now() + minutes * 60 * 1000).toISOString();
}

function responseDetails(body, fallback) {
  return clean(body?.error || body?.message || body?.code || body?.status || fallback, 2000);
}

function isTransientStatus(status) {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

async function markDelivery(base44, deliveryId, data) {
  return base44.asServiceRole.entities.CciVcioDelivery.update(deliveryId, data);
}

export async function markDeliveryDeadLetter(base44, delivery, message, status = 0, code = "") {
  const attempts = Number(delivery?.attempt_count || 0);
  return markDelivery(base44, delivery.id, {
    state: "dead_letter",
    attempt_count: attempts,
    next_attempt_at: null,
    last_http_status: status || null,
    response_code: clean(code, 200),
    last_error: clean(message, 2000),
  });
}

export async function attemptCciDelivery(base44, delivery, assessment, organizationDomain = "") {
  if (!delivery?.id) throw new Error("Delivery record is required");
  if (!assessment?.id) {
    const dead = await markDeliveryDeadLetter(base44, delivery, "Source CCI assessment no longer exists.");
    return { status: "dead_letter", delivery: dead, event_key: delivery.event_key };
  }
  if (delivery.state === "delivered" || delivery.state === "superseded") {
    return { status: delivery.state, delivery, event_key: delivery.event_key };
  }

  const normalizedDomain = normalizeOrganizationDomain(organizationDomain);
  const normalizedAssessment = normalizeCciAssessment(assessment, normalizedDomain);
  const currentEventKey = buildCciEventKey(normalizedAssessment);
  if (currentEventKey !== delivery.event_key) {
    const superseded = await markDelivery(base44, delivery.id, {
      state: "superseded",
      organization_domain: normalizedDomain,
      next_attempt_at: null,
      last_error: `Superseded by newer CCI event ${currentEventKey}`,
    });
    return { status: "superseded", delivery: superseded, event_key: delivery.event_key };
  }

  const attemptCount = Number(delivery.attempt_count || 0) + 1;
  if (attemptCount > MAX_CCI_DELIVERY_ATTEMPTS) {
    const dead = await markDeliveryDeadLetter(
      base44,
      delivery,
      `Maximum delivery attempts (${MAX_CCI_DELIVERY_ATTEMPTS}) reached.`,
    );
    return { status: "dead_letter", delivery: dead, event_key: delivery.event_key };
  }

  const attemptedAt = new Date().toISOString();
  await markDelivery(base44, delivery.id, {
    state: "processing",
    attempt_count: attemptCount,
    last_attempt_at: attemptedAt,
    next_attempt_at: null,
    organization_domain: normalizedDomain,
    last_error: "",
  });

  const target = clean(secrets.get("VCIO_CCI_WEBHOOK_URL"), 2000);
  const sharedSecret = String(secrets.get("VCIO_CCI_SHARED_SECRET") || "");
  if (!target || !sharedSecret) {
    const dead = await markDelivery(base44, delivery.id, {
      state: "dead_letter",
      attempt_count: attemptCount,
      last_attempt_at: attemptedAt,
      next_attempt_at: null,
      last_http_status: null,
      response_code: "connection_not_configured",
      last_error: "VCIO_CCI_WEBHOOK_URL or VCIO_CCI_SHARED_SECRET is not configured.",
    });
    return { status: "dead_letter", delivery: dead, event_key: delivery.event_key };
  }

  const payload = deliveryPayload(
    assessment,
    normalizedDomain,
    delivery.event_key,
    delivery.occurred_at || normalizedAssessment.source_updated_at || attemptedAt,
  );

  try {
    const response = await fetch(target, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-vcio-cci-secret": sharedSecret,
        "x-cci-event-key": delivery.event_key,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });

    const responseText = await response.text();
    let responseBody = {};
    try {
      responseBody = responseText ? JSON.parse(responseText) : {};
    } catch {
      responseBody = {};
    }

    if (response.ok) {
      const deliveredAt = new Date().toISOString();
      const delivered = await markDelivery(base44, delivery.id, {
        state: "delivered",
        attempt_count: attemptCount,
        last_attempt_at: attemptedAt,
        delivered_at: deliveredAt,
        next_attempt_at: null,
        last_http_status: response.status,
        response_code: clean(responseBody?.code || responseBody?.status || "accepted", 200),
        last_error: "",
      });
      return {
        status: "delivered",
        delivery: delivered,
        event_key: delivery.event_key,
        delivered_at: deliveredAt,
        upstream_status: response.status,
        intake_status: responseBody?.status || "accepted",
      };
    }

    const message = responseDetails(
      responseBody,
      responseText || `vCIO intake returned HTTP ${response.status}`,
    );
    const transient = isTransientStatus(response.status);
    const exhausted = attemptCount >= MAX_CCI_DELIVERY_ATTEMPTS;
    const state = transient && !exhausted ? "queued" : "dead_letter";
    const updated = await markDelivery(base44, delivery.id, {
      state,
      attempt_count: attemptCount,
      last_attempt_at: attemptedAt,
      next_attempt_at: state === "queued" ? nextAttemptAt(attemptCount) : null,
      last_http_status: response.status,
      response_code: clean(responseBody?.code || responseBody?.status, 200),
      last_error: message,
    });
    return {
      status: state,
      delivery: updated,
      event_key: delivery.event_key,
      upstream_status: response.status,
      error: message,
    };
  } catch (error) {
    const exhausted = attemptCount >= MAX_CCI_DELIVERY_ATTEMPTS;
    const state = exhausted ? "dead_letter" : "queued";
    const message = error?.name === "TimeoutError"
      ? "vCIO intake request timed out after 15 seconds."
      : clean(error instanceof Error ? error.message : String(error), 2000);
    const updated = await markDelivery(base44, delivery.id, {
      state,
      attempt_count: attemptCount,
      last_attempt_at: attemptedAt,
      next_attempt_at: state === "queued" ? nextAttemptAt(attemptCount) : null,
      last_http_status: null,
      response_code: error?.name === "TimeoutError" ? "timeout" : "network_error",
      last_error: message,
    });
    return {
      status: state,
      delivery: updated,
      event_key: delivery.event_key,
      error: message,
    };
  }
}
