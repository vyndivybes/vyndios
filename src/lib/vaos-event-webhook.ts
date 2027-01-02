export const VYNDI_EVENT_WEBHOOK_VERSION = "vyndi.operational.event.v1";

export const ALLOWED_VYNDI_WEBHOOK_EVENTS = new Set([
  "SALES_ORDER_SAVED",
  "PURCHASE_ORDER_TRANSITIONED",
  "GOODS_RECEIPT_POSTED",
  "JOB_CARD_RELEASED",
  "JOURNAL_POSTED",
]);

export type VyndiOperationalEventType =
  | "SALES_ORDER_SAVED"
  | "PURCHASE_ORDER_TRANSITIONED"
  | "GOODS_RECEIPT_POSTED"
  | "JOB_CARD_RELEASED"
  | "JOURNAL_POSTED";

export type VyndiOperationalEventInput = {
  eventType: string;
  entityId: string;
  revision?: number | null;
};

export type VyndiWebhookDispatchResult =
  | { dispatched: true; status: "DELIVERED"; httpStatus: number }
  | {
      dispatched: false;
      status:
        | "INVALID_EVENT"
        | "DISABLED_UNCONFIGURED"
        | "REJECTED_INSECURE_URL"
        | "DELIVERY_FAILED";
      httpStatus?: number;
    };

export type VyndiWebhookOptions = {
  url?: string;
  secret?: string;
  fetcher?: typeof fetch;
  now?: () => number;
};

const WEBHOOK_TIMEOUT_MS = 3000;

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Signs `${timestamp}.${rawBody}` using Web Crypto HMAC-SHA256.
 * Compatible with Cloudflare Workers and Node 22.
 */
export async function signVyndiWebhookPayload(
  secret: string,
  timestamp: string,
  rawBody: string,
): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(`${timestamp}.${rawBody}`),
  );
  return toHex(signature);
}

/**
 * Fail-closed, non-blocking event-driven operational webhook emitter for VAOS.
 * Emits only minimal advisory metadata (never raw PII, secrets, or financial rows)
 * and silently disables itself when URL/secret bindings are absent.
 */
export async function emitVaosOperationalEvent(
  input: VyndiOperationalEventInput,
  options: VyndiWebhookOptions = {},
): Promise<VyndiWebhookDispatchResult> {
  const eventType = String(input?.eventType ?? "").trim();
  const entityId = String(input?.entityId ?? "").trim();
  if (!ALLOWED_VYNDI_WEBHOOK_EVENTS.has(eventType) || !entityId) {
    return { dispatched: false, status: "INVALID_EVENT" };
  }

  const envUrl =
    typeof process !== "undefined" ? process.env?.VAOS_EVENT_WEBHOOK_URL?.trim() : undefined;
  const envSecret =
    typeof process !== "undefined" ? process.env?.VAOS_EVENT_WEBHOOK_SECRET?.trim() : undefined;

  const url = (options.url ?? envUrl ?? "").trim();
  const secret = (options.secret ?? envSecret ?? "").trim();
  if (!url || !secret) {
    return { dispatched: false, status: "DISABLED_UNCONFIGURED" };
  }

  if (!url.startsWith("https://")) {
    return { dispatched: false, status: "REJECTED_INSECURE_URL" };
  }

  const nowMs = (options.now ?? Date.now)();
  const timestamp = String(Math.floor(nowMs / 1000));
  const payload = {
    schemaVersion: VYNDI_EVENT_WEBHOOK_VERSION,
    eventType,
    entityId,
    revision: input.revision ?? null,
    emittedAt: new Date(nowMs).toISOString(),
    readOnlyAdvisory: true as const,
  };
  const rawBody = JSON.stringify(payload);
  const fetcher = options.fetcher ?? fetch;

  try {
    const signature = await signVyndiWebhookPayload(secret, timestamp, rawBody);
    const response = await fetcher(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-vyndi-event-timestamp": timestamp,
        "x-vyndi-event-signature": signature,
      },
      body: rawBody,
      redirect: "manual",
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
    });
    if (!response.ok) {
      return { dispatched: false, status: "DELIVERY_FAILED", httpStatus: response.status };
    }
    return { dispatched: true, status: "DELIVERED", httpStatus: response.status };
  } catch {
    return { dispatched: false, status: "DELIVERY_FAILED" };
  }
}
