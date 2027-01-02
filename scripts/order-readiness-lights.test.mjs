import assert from "node:assert/strict";
import test from "node:test";
import { computeOrderReadinessLights } from "../src/lib/order-readiness-lights.ts";

test("cancelled order sets all three pills to Cancelled muted", () => {
  const result = computeOrderReadinessLights(
    { status: "cancelled" },
    { requirementLines: 4, shortageLines: 2, jobCardId: "JC-1", jobCardStatus: "completed", collectionCount: 1 },
    { inventoryHold: false },
  );
  assert.deepEqual(result.bomStock.label, "Cancelled");
  assert.deepEqual(result.build.label, "Cancelled");
  assert.deepEqual(result.payment.label, "Cancelled");
  assert.equal(result.bomStock.tone, "muted");
  assert.equal(result.build.tone, "muted");
  assert.equal(result.payment.tone, "muted");
});

test("inventoryHold true fails closed to Stock HOLD warn pill", () => {
  const result = computeOrderReadinessLights(
    { status: "confirmed" },
    { requirementLines: 5, shortageLines: 0, jobCardId: "JC-2", jobCardStatus: "released", invoiceCount: 1 },
    { inventoryHold: true },
  );
  assert.equal(result.bomStock.label, "Stock HOLD");
  assert.equal(result.bomStock.tone, "warn");
  assert.match(result.bomStock.title, /VYNDI_INVENTORY_VENTURE_SCOPE_HOLD/);
  assert.equal(result.build.label, "Built");
  assert.equal(result.build.tone, "ok");
  assert.equal(result.payment.label, "Invoiced");
  assert.equal(result.payment.tone, "warn");
});

test("bomStock reports shortage, BOM ready, No req, and Unchecked accurately", () => {
  assert.equal(
    computeOrderReadinessLights({ status: "confirmed" }, null, { inventoryHold: false }).bomStock.label,
    "Unchecked",
  );
  const short = computeOrderReadinessLights(
    { status: "confirmed" },
    { requirementLines: 4, shortageLines: 3 },
    { inventoryHold: false },
  );
  assert.equal(short.bomStock.label, "3 short");
  assert.equal(short.bomStock.tone, "danger");

  const ready = computeOrderReadinessLights(
    { status: "confirmed" },
    { requirementLines: 4, shortageLines: 0 },
    { inventoryHold: false },
  );
  assert.equal(ready.bomStock.label, "BOM ready");
  assert.equal(ready.bomStock.tone, "ok");

  const noReq = computeOrderReadinessLights(
    { status: "confirmed" },
    { requirementLines: 0, shortageLines: 0 },
    { inventoryHold: false },
  );
  assert.equal(noReq.bomStock.label, "No req");
  assert.equal(noReq.bomStock.tone, "muted");
});

test("build pill distinguishes Pipeline, Pending JC, in-progress status, and Built", () => {
  assert.equal(
    computeOrderReadinessLights({ status: "lead" }, null, { inventoryHold: false }).build.label,
    "Pipeline",
  );
  const pendingJc = computeOrderReadinessLights({ status: "confirmed" }, {}, { inventoryHold: false });
  assert.equal(pendingJc.build.label, "Pending JC");
  assert.equal(pendingJc.build.tone, "warn");

  const inProgress = computeOrderReadinessLights(
    { status: "confirmed" },
    { jobCardId: "JC-3", jobCardStatus: "in_progress" },
    { inventoryHold: false },
  );
  assert.equal(inProgress.build.label, "In Progress");
  assert.equal(inProgress.build.tone, "warn");

  const built = computeOrderReadinessLights(
    { status: "delivered" },
    { jobCardId: "JC-4", jobCardStatus: "completed" },
    { inventoryHold: false },
  );
  assert.equal(built.build.label, "Built");
  assert.equal(built.build.tone, "ok");
});

test("payment pill distinguishes Collected, Invoiced, Due invoice, and Unbilled", () => {
  assert.equal(
    computeOrderReadinessLights({ status: "delivered" }, { collectionCount: 1, invoiceCount: 1 }, { inventoryHold: false }).payment.label,
    "Collected",
  );
  assert.equal(
    computeOrderReadinessLights({ status: "delivered" }, { invoiceCount: 1, collectionCount: 0 }, { inventoryHold: false }).payment.label,
    "Invoiced",
  );
  const due = computeOrderReadinessLights({ status: "delivered" }, { invoiceCount: 0, collectionCount: 0 }, { inventoryHold: false });
  assert.equal(due.payment.label, "Due invoice");
  assert.equal(due.payment.tone, "danger");

  assert.equal(
    computeOrderReadinessLights({ status: "confirmed" }, { invoiceCount: 0, collectionCount: 0 }, { inventoryHold: false }).payment.label,
    "Unbilled",
  );
});
