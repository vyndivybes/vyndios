import assert from "node:assert/strict";
import test from "node:test";
import {
  ALLOWED_VYNDI_WEBHOOK_EVENTS,
  VYNDI_EVENT_WEBHOOK_VERSION,
  emitVaosOperationalEvent,
  signVyndiWebhookPayload,
} from "../src/lib/vaos-event-webhook.ts";

test("emitVaosOperationalEvent fails closed when unconfigured without calling fetch", async () => {
  let called = false;
  const result = await emitVaosOperationalEvent(
    { eventType: "SALES_ORDER_SAVED", entityId: "SO-100", revision: 1 },
    {
      url: "",
      secret: "",
      fetcher: async () => {
        called = true;
        return new Response("ok", { status: 202 });
      },
    },
  );
  assert.deepEqual(result, { dispatched: false, status: "DISABLED_UNCONFIGURED" });
  assert.equal(called, false);
});

test("emitVaosOperationalEvent rejects unknown event types and empty entity IDs", async () => {
  const unknown = await emitVaosOperationalEvent(
    { eventType: "UNKNOWN_MUTATION", entityId: "SO-100" },
    { url: "https://vaos.example.test/api/vyndi-event-hook", secret: "test-secret-12345" },
  );
  assert.deepEqual(unknown, { dispatched: false, status: "INVALID_EVENT" });

  const emptyId = await emitVaosOperationalEvent(
    { eventType: "SALES_ORDER_SAVED", entityId: "   " },
    { url: "https://vaos.example.test/api/vyndi-event-hook", secret: "test-secret-12345" },
  );
  assert.deepEqual(emptyId, { dispatched: false, status: "INVALID_EVENT" });
  assert.equal(ALLOWED_VYNDI_WEBHOOK_EVENTS.size, 5);
});

test("emitVaosOperationalEvent rejects non-HTTPS target URLs", async () => {
  let called = false;
  const result = await emitVaosOperationalEvent(
    { eventType: "SALES_ORDER_SAVED", entityId: "SO-100", revision: 2 },
    {
      url: "http://vaos.example.test/api/vyndi-event-hook",
      secret: "test-secret-12345",
      fetcher: async () => {
        called = true;
        return new Response("ok", { status: 202 });
      },
    },
  );
  assert.deepEqual(result, { dispatched: false, status: "REJECTED_INSECURE_URL" });
  assert.equal(called, false);
});

test("emitVaosOperationalEvent signs and posts verifiable HMAC-SHA256 payload", async () => {
  const secret = "vyndi-shared-event-secret-2027";
  const nowMs = 1_798_880_000_000;
  let captured = null;

  const result = await emitVaosOperationalEvent(
    { eventType: "SALES_ORDER_SAVED", entityId: "SO-42", revision: 3 },
    {
      url: "https://vaos.example.test/api/vyndi-event-hook",
      secret,
      now: () => nowMs,
      fetcher: async (url, init) => {
        captured = { url, init };
        return new Response(JSON.stringify({ ok: true }), { status: 202 });
      },
    },
  );

  assert.deepEqual(result, { dispatched: true, status: "DELIVERED", httpStatus: 202 });
  assert.equal(captured.url, "https://vaos.example.test/api/vyndi-event-hook");
  assert.equal(captured.init.method, "POST");
  assert.equal(captured.init.headers["x-vyndi-event-timestamp"], String(Math.floor(nowMs / 1000)));
  const expectedSig = await signVyndiWebhookPayload(
    secret,
    captured.init.headers["x-vyndi-event-timestamp"],
    captured.init.body,
  );
  assert.equal(captured.init.headers["x-vyndi-event-signature"], expectedSig);
  assert.match(expectedSig, /^[a-f0-9]{64}$/);
  const parsed = JSON.parse(captured.init.body);
  assert.equal(parsed.schemaVersion, VYNDI_EVENT_WEBHOOK_VERSION);
  assert.equal(parsed.eventType, "SALES_ORDER_SAVED");
  assert.equal(parsed.entityId, "SO-42");
  assert.equal(parsed.revision, 3);
  assert.equal(parsed.readOnlyAdvisory, true);
});

test("emitVaosOperationalEvent fails gracefully on network error or non-2xx status", async () => {
  const thrown = await emitVaosOperationalEvent(
    { eventType: "SALES_ORDER_SAVED", entityId: "SO-99" },
    {
      url: "https://vaos.example.test/api/vyndi-event-hook",
      secret: "test-secret-12345",
      fetcher: async () => {
        throw new Error("network down");
      },
    },
  );
  assert.deepEqual(thrown, { dispatched: false, status: "DELIVERY_FAILED" });

  const badStatus = await emitVaosOperationalEvent(
    { eventType: "SALES_ORDER_SAVED", entityId: "SO-99" },
    {
      url: "https://vaos.example.test/api/vyndi-event-hook",
      secret: "test-secret-12345",
      fetcher: async () => new Response("rejected", { status: 503 }),
    },
  );
  assert.deepEqual(badStatus, { dispatched: false, status: "DELIVERY_FAILED", httpStatus: 503 });
});
