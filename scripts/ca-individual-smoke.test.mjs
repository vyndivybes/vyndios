import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { canPerform } from "../src/lib/page-access.ts";
import { getRouteMeta } from "../src/lib/page-metadata.ts";
import { prepareExternalCaCertificate, assessCaPortalCheck } from "../src/lib/finance/ca-certificate-controls.mjs";
import { pendingMigrations } from "./migration-plan.mjs";

// In-memory, disposable database only. No actual CA identity, portal, account,
// PDF signature, production credentials, external request or statutory opinion.
const authority = await readFile(new URL("../src/lib/finance/ca-certificate-authority.ts", import.meta.url), "utf8");
const sqlLiterals = authority.split("\x60");
function actualSql(prefix) {
  const matches = sqlLiterals.filter(s => s.trimStart().startsWith(prefix));
  assert.equal(matches.length, 1, "production SQL must be uniquely identified");
  return matches[0];
}
const registerSql = actualSql("with registered as (");
const checkSql = actualSql("with checked as (");
const page = getRouteMeta("/command/finance-control");
const maker = { userId: "synthetic-finance-maker", role: "finance" };
const checker = { userId: "synthetic-ca-reviewer", role: "finance" };
const reference = "SYNTHETIC-TEST-ONLY/NOT-ICAI";
const hash = createHash("sha256").update("SYNTHETIC TEST ONLY — NOT A SIGNED CERTIFICATE").digest("hex");
function fixture(id, suffix) {
  return { id, type:"financial_statements", periodFrom:"2024-04-01", periodTo:"2025-03-31",
    signedOn:"2025-04-30", caName:"SYNTHETIC TEST ACTOR", membershipNumber:"000000",
    udin:"25000000"+suffix, signedDocumentSha256:hash, signedDocumentReference:reference };
}

test("individual synthetic CA reviewer: actual role policy admits finance and denies unauthorized actors", () => {
  assert.ok(page);
  for (const permission of ["view", "edit", "approve"]) {
    assert.equal(canPerform(checker.role, permission, page), true);
    for (const role of [null, "viewer", "engineering", "operations", "qa", "compliance"]) {
      assert.equal(canPerform(role, permission, page), false, String(role)+"/"+permission);
    }
  }
  assert.equal(canPerform("management", "approve", page), false);
  assert.match(authority, /requireBusinessActor\("edit"\)/);
  assert.match(authority, /requireBusinessActor\("approve"\)/);
});

test("individual synthetic CA reviewer: full migrated database, production SQL evidence lifecycle, no ledger effects", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.waitReady;
  const directory = new URL("../migrations/", import.meta.url);
  for (const m of pendingMigrations(await readdir(directory), [])) {
    await db.exec(await readFile(new URL(m.path, directory), "utf8"));
  }
  async function counts() {
    const r = await db.query("select (select count(*)::int from epr_finance_journals) as journals, (select count(*)::int from epr_finance_journal_lines) as lines");
    return r.rows[0];
  }
  const baseline = await counts();
  async function register(data) {
    assert.equal(canPerform(maker.role,"edit",page),true);
    const r=prepareExternalCaCertificate(data);
    assert.equal(r.certificateIssuedBySystem,false);
    assert.equal(r.portalVerified,false);
    return db.query(registerSql,[r.id,r.type,r.periodFrom,r.periodTo,r.signedOn,r.caName,r.membershipNumber,r.udin,r.signedDocumentSha256,r.signedDocumentReference,maker.userId]);
  }
  async function verify(data, actor, outcome, observed="000000") {
    assert.equal(canPerform(actor.role,"approve",page),true);
    const check=assessCaPortalCheck({certificate:{...prepareExternalCaCertificate(data),recordedBy:maker.userId},
      checkerId:actor.userId,observedMembershipNumber:observed,outcome,verificationReference:reference});
    assert.equal(check.icaiApiVerified,false);
    assert.equal(check.certificateIssuedBySystem,false);
    return db.query(checkSql,[data.id,check.status,actor.userId,observed,outcome,reference]);
  }
  const good=fixture("SYNTHETIC-CA-A","TEST000001");
  const disputed=fixture("SYNTHETIC-CA-B","TEST000002");
  assert.equal((await register(good)).rows.length,1);
  await assert.rejects(register(good));
  await assert.rejects(register({...disputed,udin:"25000001TEST000002"}),/mismatch/i);
  assert.equal((await register(disputed)).rows.length,1);
  await assert.rejects(verify(good,maker,"match"),/self|independent/i);
  // Bypass the JS checker only inside the fixture to exercise the real SQL's own denial.
  assert.equal((await db.query(checkSql,[good.id,"portal_check_recorded",maker.userId,"000000","match",reference])).rows.length,0);
  await assert.rejects(verify(good,checker,"match","000001"),/mismatch/i);
  assert.equal((await verify(good,checker,"match")).rows[0].status,"portal_check_recorded");
  assert.equal((await verify(disputed,checker,"not_found")).rows[0].status,"disputed");
  assert.equal((await db.query(checkSql,[good.id,"portal_check_recorded","synthetic-other-checker","000000","match",reference])).rows.length,0);
  await assert.rejects(db.query("update epr_finance_ca_signed_certificates set signed_document_sha256=$1 where certificate_id=$2",["b".repeat(64),good.id]));
  await assert.rejects(db.query("delete from epr_finance_ca_certificate_events where certificate_id=$1",[good.id]));
  const events=(await db.query("select certificate_id,event_type,actor_user_id from epr_finance_ca_certificate_events order by event_id")).rows;
  assert.deepEqual(events,[
    {certificate_id:good.id,event_type:"recorded",actor_user_id:maker.userId},
    {certificate_id:disputed.id,event_type:"recorded",actor_user_id:maker.userId},
    {certificate_id:good.id,event_type:"portal_check_recorded",actor_user_id:checker.userId},
    {certificate_id:disputed.id,event_type:"disputed",actor_user_id:checker.userId},
  ]);
  assert.deepEqual(await counts(),baseline,"certificate review must not post or change accounting journals");
});
