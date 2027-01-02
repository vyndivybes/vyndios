import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const drawer = readFileSync(new URL("../src/components/object-lineage-drawer.tsx", import.meta.url), "utf8");
const route = readFileSync(new URL("../src/routes/command/route.tsx", import.meta.url), "utf8");
const sales = readFileSync(new URL("../src/routes/command/sales.tsx", import.meta.url), "utf8");
const purchase = readFileSync(new URL("../src/routes/command/purchase-execution.tsx", import.meta.url), "utf8");
const production = readFileSync(new URL("../src/routes/command/production.tsx", import.meta.url), "utf8");

test("ObjectLineageDrawer reuses governed Traceability search and fail-closed UI states", () => {
  assert.match(drawer, /OBJECT_DRAWER_EVENT = "vyndi:open-object-drawer"/);
  assert.match(drawer, /openObjectLineageDrawer/);
  assert.match(drawer, /searchTraceability\(/);
  assert.match(drawer, /getTraceabilityPrintRecord\(/);
  assert.match(drawer, /printControlledDocument\(/);
  assert.match(drawer, /Open in Traceability Centre/);
  assert.match(drawer, /vyndi:traceability-search/);
  assert.match(drawer, /No unverified links are fabricated/);
  for (const stage of [
    "Commercial Order",
    "Production Job Card",
    "Material Requisition",
    "Traveller / Serial",
    "Purchase Order",
    "GRN / Receiving",
    "Quality Release",
    "Dispatch",
    "Invoice",
    "Collection",
  ]) {
    assert.ok(drawer.includes(stage), `missing drawer stage: ${stage}`);
  }
});

test("Command shell mounts LazyObjectLineageDrawer without removing TraceabilityDocumentCentreV2", () => {
  assert.match(route, /LazyObjectLineageDrawer/);
  assert.match(route, /@\/components\/object-lineage-drawer/);
  assert.match(route, /<LazyTraceabilityDocumentCentre \/>/);
  assert.match(route, /<LazyObjectLineageDrawer \/>/);
});

test("Sales, Purchase Execution, and Production wire click-to-inspect into ObjectLineageDrawer", () => {
  assert.match(sales, /openObjectLineageDrawer\(/);
  assert.match(sales, /computeOrderReadinessLights\(/);
  assert.match(sales, /VYNDI_INVENTORY_VENTURE_SCOPE_HOLD/);
  assert.match(purchase, /openObjectLineageDrawer\(/);
  assert.match(production, /openObjectLineageDrawer\(/);
});
