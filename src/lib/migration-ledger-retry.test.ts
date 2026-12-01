import assert from "node:assert/strict";
import test from "node:test";
import { readMigrationLedgerWithRetry } from "./migration-ledger-retry.ts";

function failure(stage: string, message: string) {
  return Object.assign(new Error("schema readiness failed", { cause: new Error(message) }), { stage });
}

test("one migration ledger query timeout is recovered by a fresh read", async () => {
  let calls = 0;
  const rows = await readMigrationLedgerWithRetry(async () => {
    if (++calls === 1) throw failure("bootstrap", "Query read timeout");
    return [{ name: "001_initial.sql" }];
  });
  assert.deepEqual(rows, [{ name: "001_initial.sql" }]);
  assert.equal(calls, 2);
});

test("a second timeout fails closed without a third attempt", async () => {
  let calls = 0;
  const error = failure("bootstrap", "Query read timeout");
  await assert.rejects(readMigrationLedgerWithRetry(async () => { calls++; throw error; }), e => e === error);
  assert.equal(calls, 2);
});

test("connect, permission, missing ledger and schema lag failures are not retried", async () => {
  for (const error of [failure("connect", "Query read timeout"), failure("bootstrap", "permission denied"), failure("bootstrap", "relation does not exist"), failure("apply", "SCHEMA_LAG")]) {
    let calls = 0;
    await assert.rejects(readMigrationLedgerWithRetry(async () => { calls++; throw error; }), e => e === error);
    assert.equal(calls, 1);
  }
});

test("independent requests do not share a pending read or its retry", async () => {
  let finish!: (v: string) => void;
  const first = readMigrationLedgerWithRetry(() => new Promise<string>(resolve => { finish = resolve; }));
  assert.equal(await readMigrationLedgerWithRetry(async () => "second"), "second");
  finish("first");
  assert.equal(await first, "first");
});
