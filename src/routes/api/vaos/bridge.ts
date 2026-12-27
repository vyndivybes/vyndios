import { observeVaosFactoryRead } from "@/lib/vaos-factory-read-observation";
import { runtimeSourceCommitSha } from "@/lib/observability/server";
import { createOntologyReadReceipt } from "@/lib/vaos-ontology-read-receipt";
import {VAOS_WIP_ATOMIC_SOURCE_SQL, assertVaosWipSource} from "@/lib/vaos-wip-source-read.mjs";
import {validateInternalDraftWrite, VAOS_INTERNAL_DRAFT_ACTION} from "@/lib/vaos-internal-draft-write";
import { readManagingDirectorIdentityEvidence } from "@/lib/vaos-md-identity-read.mjs";
import { readVaosIsolationDiagnostics } from "@/lib/vaos-isolation-diagnostics.mjs";
import {A01_SINGLE_VENTURE_GUARD_CTE,assertShortageVentureSource} from "@/lib/vaos-single-venture-source-guard";
import {VYNDI_VENTURE_INVENTORY_SHADOW_SQL} from "@/lib/vaos-venture-inventory-shadow.mjs";
import { createFileRoute } from "@tanstack/react-router";
import { getSql } from "@/lib/db";
import {readEnterpriseBi} from "@/lib/vaos-enterprise-bi-read";
import {projectVedmAuthorityGraphForVaos} from "@/lib/vaos-knowledge-graph-export";
import { readVaosFinancialStatements } from "@/lib/finance/vaos-financial-statements-export";
import {classifyEngineeringBaselines, type BaselineSourceRow} from "@/lib/engineering-baseline-reconciliation";
import {normalizeVaosScheduleExport,validateScheduleProjectInput} from "@/lib/vaos-schedule-export";
import {
  sha256Hex,
  validateVaosBridgeSignedContext,
  verifyVaosBridgeSignature,
  VAOS_BRIDGE_MAX_SKEW_SECONDS,
} from "@/lib/vaos-bridge-auth";

const WRITE_QUALIFICATION_PROFILE = "COMMERCIAL_WRITE_CANARY_V1";
const OPERATIONAL_WRITE_PROFILE = "PEOPLE_DRAFT_MASTER_V1";
const OPERATIONAL_WRITE_ACTION = "PEOPLE.CHANGE_EMPLOYEE_MASTER";
// Scalar subqueries use the same MVCC snapshot as the source rows and full count.
// Missing witness is a hard error, not an invented generation or revision.
const A01_DATABASE_REVISION_COLUMNS = `(SELECT generation_id::text FROM vyndi_vaos_authority.source_revision WHERE source_key='A01_ONTOLOGY_V1') AS database_generation,
  (SELECT revision::text FROM vyndi_vaos_authority.source_revision WHERE source_key='A01_ONTOLOGY_V1') AS database_revision`;

const READ_ACTIONS = new Set([
  "ORCHESTRATOR.OBSERVE_ENTERPRISE_BI",
  "KNOWLEDGE.OBSERVE_VEDM_GRAPH",
  "COMMERCIAL.OBSERVE_PIPELINE",
  "PROCUREMENT.OBSERVE_SHORTAGE",
  "PROCUREMENT.OBSERVE_OPEN_POS",
  "INVENTORY.OBSERVE_STOCK",
  "INVENTORY.OBSERVE_ISOLATION_DIAGNOSTICS",
  "GOVERNANCE.OBSERVE_MD_IDENTITY",
  "PRODUCTION.OBSERVE_WIP",
  "MAINTENANCE.OBSERVE_ASSET",
  "FINANCE.OBSERVE_LEDGER",
  "FINANCE.OBSERVE_STATEMENTS",
  "PEOPLE.OBSERVE_WORKFORCE",
  "ENGINEERING.OBSERVE_CONFIGURATION",
  "PROJECT.OBSERVE_SCHEDULE",
  "COPILOT.QUERY_VIBPE",
]);

const EXPECTED_EMPLOYEE: Record<string, string> = {
  "ORCHESTRATOR.OBSERVE_ENTERPRISE_BI": "orchestrator",
  "KNOWLEDGE.OBSERVE_VEDM_GRAPH": "engineering-configuration",
  "COMMERCIAL.OBSERVE_PIPELINE": "commercial",
  "PROCUREMENT.OBSERVE_SHORTAGE": "procurement",
  "PROCUREMENT.OBSERVE_OPEN_POS": "procurement",
  "INVENTORY.OBSERVE_STOCK": "inventory",
  "INVENTORY.OBSERVE_ISOLATION_DIAGNOSTICS": "inventory",
  "GOVERNANCE.OBSERVE_MD_IDENTITY": "people",
  "PRODUCTION.OBSERVE_WIP": "production",
  "MAINTENANCE.OBSERVE_ASSET": "maintenance",
  "FINANCE.OBSERVE_LEDGER": "finance",
  "FINANCE.OBSERVE_STATEMENTS": "finance",
  "PEOPLE.OBSERVE_WORKFORCE": "people",
  "ENGINEERING.OBSERVE_CONFIGURATION": "engineering-configuration",
  "PROJECT.OBSERVE_SCHEDULE": "project",
  "COPILOT.QUERY_VIBPE": "knowledge",
};

const SOURCE_AUTHORITY: Record<string, string> = {
  "ORCHESTRATOR.OBSERVE_ENTERPRISE_BI": "getEnterpriseBusinessIntelligence",
  "KNOWLEDGE.OBSERVE_VEDM_GRAPH": "compileVedmAuthorityGraph",
  "COMMERCIAL.OBSERVE_PIPELINE": "listSalesOrders",
  "PROCUREMENT.OBSERVE_SHORTAGE": "getConfiguredDemandShortages",
  "PROCUREMENT.OBSERVE_OPEN_POS": "listOpenPurchaseOrders",
  "INVENTORY.OBSERVE_STOCK": "getAuthoritativeInventory",
  "INVENTORY.OBSERVE_ISOLATION_DIAGNOSTICS": "getInventoryIsolationDiagnostics",
  "GOVERNANCE.OBSERVE_MD_IDENTITY": "readManagingDirectorIdentityEvidence",
  "PRODUCTION.OBSERVE_WIP": "getProductionJobCards",
  "MAINTENANCE.OBSERVE_ASSET": "getAssetMaintenanceState",
  "FINANCE.OBSERVE_LEDGER": "getAccountingWorkbench",
  "FINANCE.OBSERVE_STATEMENTS": "buildFinancialStatements",
  "PEOPLE.OBSERVE_WORKFORCE": "listPeopleOfficeAuthority",
  "ENGINEERING.OBSERVE_CONFIGURATION": "getEngineeringChangeControlState",
  "PROJECT.OBSERVE_SCHEDULE": "readGovernedProgramSchedule",
  "COPILOT.QUERY_VIBPE": "queryVibpeGovernanceCopilot",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

function boundedLimit(value: unknown) {
  const candidate = Number(value ?? 50);
  if (!Number.isInteger(candidate)) return 50;
  return Math.max(1, Math.min(100, candidate));
}

async function executeRead(
  sql: Awaited<ReturnType<typeof getSql>>,
  actionType: string,
  limit: number,
  input: Record<string, unknown> = {},
) {
  if (actionType === "KNOWLEDGE.OBSERVE_VEDM_GRAPH") {
    // Repository-pinned engineering authority graph; never current ERP release authority.
    return observeVaosFactoryRead(observedAt => projectVedmAuthorityGraphForVaos(observedAt.slice(0,10)));
  }
  if (actionType === "ORCHESTRATOR.OBSERVE_ENTERPRISE_BI") {
    const packet=await readEnterpriseBi(sql,input);
    if(packet.scope!=='all'||input.executiveOnly===true)return packet;
    // Reuse the same signed founder read boundary; no new write or role grant.
    // Independent planning availability must not suppress department evidence.
    try {
      const [{readApprovedOperatingProjection},{buildModelWithInputs},{buildAccountingModel}]=await Promise.all([
        import("@/lib/vaos-approved-operating-projection"),import("@/lib/finance/model"),import("@/lib/finance/accounting")
      ]);
      return {...packet,approvedOperatingProjection:await readApprovedOperatingProjection(sql,buildModelWithInputs,buildAccountingModel)};
    }catch{
      return {...packet,approvedOperatingProjection:{schemaVersion:'VYNDI_APPROVED_OPERATING_PROJECTION_V1',status:'UNAVAILABLE',readOnly:true}};
    }
  }

  if (actionType === "PROJECT.OBSERVE_SCHEDULE") {
    const {projectId}=validateScheduleProjectInput(input);
    const rows=await sql.query<{record:Record<string,unknown>;captured_at:string}>(
      `select to_jsonb(t) as record, current_timestamp as captured_at
         from vyndi_program_tasks t where t.program_id=$1
         order by t.id limit $2`,
      [projectId,limit],
    );
    const capturedAt=rows.length?new Date(rows[0].captured_at).toISOString():new Date().toISOString();
    return normalizeVaosScheduleExport({projectId,capturedAt,records:rows.map(row=>row.record)});
  }

  if (actionType === "COMMERCIAL.OBSERVE_PIPELINE") {
    const rows = await sql.query<{ record: unknown }>(
      "select to_jsonb(s) as record from vyndi_sales_orders s order by s.updated_at desc limit $1",
      [limit],
    );
    return { records: rows.map((row) => row.record) };
  }

  if (actionType === "PROCUREMENT.OBSERVE_SHORTAGE") {
    // One statement gives the bounded page and source count the same SQL snapshot.
    const [snapshot] = await sql.query<{source_count: number; records: unknown[]; extracted_at: string;scope_fingerprint:string;source_mvcc_snapshot:string;database_generation:string;database_revision:string; venture_count:number;active_job_count:number}>(
      `WITH ${A01_SINGLE_VENTURE_GUARD_CTE}, eligible AS MATERIALIZED (
         SELECT job_card_id,job_card_line_id,sales_order_id,product_label,variant_id,
                units,due_month,sku,category,item,required_quantity,
                physical_quantity AS available_quantity,reserved_quantity,
                shortage_quantity,available_to_promise,unit,bom_revision,sales_order_revision
           from vyndi_live_job_card_requirements
          where job_card_status in ('released','in_progress')
            and sku is not null and shortage_quantity > 0
       ), page AS (
         SELECT * FROM eligible ORDER BY due_month,shortage_quantity DESC,sku,job_card_line_id limit $1
       )
       SELECT (SELECT count(*)::integer FROM eligible) AS source_count,
              (SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.due_month,p.shortage_quantity DESC,p.sku,p.job_card_line_id),'[]'::jsonb) FROM page p) AS records,
              (SELECT venture_count FROM venture_guard) AS venture_count,
              (SELECT count(*)::integer FROM public.epr_production_job_cards WHERE status IN ('released','in_progress')) AS active_job_count,
              (SELECT encode(sha256(convert_to(
                   coalesce(jsonb_agg(to_jsonb(e) ORDER BY e.due_month,e.shortage_quantity DESC,e.sku,e.job_card_line_id),
                     '[]'::jsonb)::text,'UTF8')),'hex')
                 FROM eligible e) AS scope_fingerprint,
              pg_current_snapshot()::text AS source_mvcc_snapshot,
              ${A01_DATABASE_REVISION_COLUMNS},
              transaction_timestamp() AS extracted_at`,
      [limit],
    );
    if (!snapshot || !Array.isArray(snapshot.records)) throw Error("VYNDI_ONTOLOGY_SHORTAGE_SOURCE_INVALID");
    assertShortageVentureSource(snapshot.venture_count,snapshot.active_job_count,snapshot.source_count);
    return createOntologyReadReceipt({sourceKind:"shortages",records:snapshot.records,
      sourceCount:Number(snapshot.source_count),limit,asOf:new Date(snapshot.extracted_at).toISOString(),
      sourceScopeFingerprint:snapshot.scope_fingerprint,
      sourceMvccSnapshot:snapshot.source_mvcc_snapshot,
      databaseGeneration:snapshot.database_generation??'',databaseRevision:snapshot.database_revision??''});
  }

  if (actionType === "PROCUREMENT.OBSERVE_OPEN_POS") {
    // One SQL snapshot: deterministic bounded page and exact scoped row count.
    const [snapshot] = await sql.query<{source_count:number;records:unknown[];extracted_at:string;scope_fingerprint:string;source_mvcc_snapshot:string;database_generation:string;database_revision:string}>(
      `WITH eligible AS MATERIALIZED (
         SELECT p.id,p.supplier_id,p.source_action_id,p.requirement_month,p.sku,p.unit,
                p.quantity,p.unit_price_inr,p.order_date,p.expected_receipt_on,
                p.payment_terms_days,p.status,p.source_reference,p.job_card_id,
                p.record_revision,p.created_at,p.updated_at,
                j.status AS job_card_status,s.status AS sales_order_status,
                CASE WHEN j.status='cancelled' OR s.status='cancelled'
                  THEN 'CANCELLED_UPSTREAM_DEMAND'
                  ELSE 'UPSTREAM_DEMAND_UNVERIFIED' END AS demand_lineage_state
           FROM vyndi_purchase_orders p
           LEFT JOIN epr_production_job_cards j ON j.id=p.job_card_id
           LEFT JOIN vyndi_sales_orders s ON s.id=j.sales_order_id
          WHERE p.status IN ('draft','pending_approval','approved','issued','part_received')
       ), page AS (
         SELECT * FROM eligible ORDER BY updated_at DESC,id LIMIT $1
       )
       SELECT (SELECT count(*)::integer FROM eligible) AS source_count,
              (SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.updated_at DESC,p.id),'[]'::jsonb) FROM page p) AS records,
              (SELECT encode(sha256(convert_to(
                   coalesce(jsonb_agg(to_jsonb(e) ORDER BY e.updated_at DESC,e.id),
                     '[]'::jsonb)::text,'UTF8')),'hex')
                 FROM eligible e) AS scope_fingerprint,
              pg_current_snapshot()::text AS source_mvcc_snapshot,
              ${A01_DATABASE_REVISION_COLUMNS},
              transaction_timestamp() AS extracted_at`,
      [limit],
    );
    if (!snapshot || !Array.isArray(snapshot.records)) throw Error("VYNDI_ONTOLOGY_PO_SOURCE_INVALID");
    return createOntologyReadReceipt({sourceKind:"purchaseOrders",records:snapshot.records,
      sourceCount:Number(snapshot.source_count),limit,asOf:new Date(snapshot.extracted_at).toISOString(),
      sourceScopeFingerprint:snapshot.scope_fingerprint,
      sourceMvccSnapshot:snapshot.source_mvcc_snapshot,
      databaseGeneration:snapshot.database_generation??'',databaseRevision:snapshot.database_revision??''});
  }
  if (actionType === "INVENTORY.OBSERVE_STOCK") {
    // Internal venture is a stock dimension, not legal tenant authority.
    // Same-snapshot full outer join retains quantity-only and value-only rows.
    const [snapshot] = await sql.query<{source_count:number; records:unknown[]; extracted_at:string;scope_fingerprint:string;source_mvcc_snapshot:string;database_generation:string;database_revision:string;invalid_identity_count:number}>(
      `SELECT q.*, ${A01_DATABASE_REVISION_COLUMNS} FROM (${VYNDI_VENTURE_INVENTORY_SHADOW_SQL}) q`,[limit],
    );
    if (!snapshot || !Array.isArray(snapshot.records) || snapshot.invalid_identity_count!==0)
      throw Error("VYNDI_ONTOLOGY_INVENTORY_SOURCE_INVALID");
    return createOntologyReadReceipt({sourceKind:"inventory",inventoryScope:"vyndi_inventory_by_venture:observation_v2",records:snapshot.records,
      sourceCount:Number(snapshot.source_count),limit,asOf:new Date(snapshot.extracted_at).toISOString(),
      sourceScopeFingerprint:snapshot.scope_fingerprint,
      sourceMvccSnapshot:snapshot.source_mvcc_snapshot,
      databaseGeneration:snapshot.database_generation??'',databaseRevision:snapshot.database_revision??''});
  }
  if (actionType === "GOVERNANCE.OBSERVE_MD_IDENTITY") {
    // Existing service-signed P-256 and DB replay nonce are verified at route
    // boundary; no caller-selected email or tenant or interactive login.
    if(Object.keys(input).some(key=>key!=="limit"))
      throw Error("VYNDI_MD_IDENTITY_SCOPE_FORBIDDEN");
    return readManagingDirectorIdentityEvidence({sql});
  }
  if (actionType === "INVENTORY.OBSERVE_ISOLATION_DIAGNOSTICS") {
    // Signed, nonce-claimed, employee-bound, read-only aggregate HOLD only.
    // Never permit a client-selected venture, tenant, principal or source.
    if (Object.keys(input).some(key => key !== "limit")) {
      throw Error("VYNDI_ISOLATION_DIAGNOSTIC_SCOPE_FORBIDDEN");
    }
    return readVaosIsolationDiagnostics({sql});
  }

  if (actionType === "PRODUCTION.OBSERVE_WIP") {
    return observeVaosFactoryRead(async () => {
      // Historical cancellation/consumption anomalies invalidate active-WIP
      // source authority. Never turn a cancelled card into productive progress.
      // Both exception flags and eligible rows derive from one SQL statement.
      const rows = await sql.query<{
        records: unknown[];
        active_cancelled_traveller: boolean;
        consumed_cancelled_reservation: boolean;
      }>(VAOS_WIP_ATOMIC_SOURCE_SQL, [limit]);
      return assertVaosWipSource(rows[0]);
    });
  }

  if (actionType === "MAINTENANCE.OBSERVE_ASSET") {
    return observeVaosFactoryRead(async () => {
      const [equipment, workOrders] = await Promise.all([
        sql.query<{ record: unknown }>("select to_jsonb(e) as record from epr_equipment e limit $1", [limit]),
        sql.query<{ record: unknown }>("select to_jsonb(w) as record from vyndi_maintenance_work_orders w limit $1", [limit]),
      ]);
      return {
        equipment: equipment.map((row) => row.record),
        workOrders: workOrders.map((row) => row.record),
      };
    });
  }

  if (actionType === "FINANCE.OBSERVE_LEDGER") {
    const [ledger, journals] = await Promise.all([
      sql.query<{ record: unknown }>("select to_jsonb(g) as record from epr_finance_general_ledger g limit $1", [limit]),
      sql.query<{ record: unknown }>("select to_jsonb(j) as record from epr_finance_journals j limit $1", [limit]),
    ]);
    return {
      ledger: ledger.map((row) => row.record),
      journals: journals.map((row) => row.record),
    };
  }

  if (actionType === "FINANCE.OBSERVE_STATEMENTS") {
    return readVaosFinancialStatements(sql, input);
  }

  if (actionType === "PEOPLE.OBSERVE_WORKFORCE") {
    const [people, authority] = await Promise.all([
      sql.query<{ record: unknown }>("select to_jsonb(p) as record from vyndi_people_records p limit $1", [limit]),
      sql.query<{ record: unknown }>("select to_jsonb(a) as record from vyndi_people_office_authority_summary a limit $1", [limit]),
    ]);
    return {
      people: people.map((row) => row.record),
      authority: authority.map((row) => row.record),
    };
  }

  if (actionType === "ENGINEERING.OBSERVE_CONFIGURATION") {
    return observeVaosFactoryRead(async () => {
      const [changeOrders, baselines, bomReleases, manifests] = await Promise.all([
        sql.query<{ record: unknown }>(
          "select to_jsonb(e) as record from vyndi_engineering_change_orders e order by e.updated_at desc limit $1",
          [limit],
        ),
        sql.query<{ record: BaselineSourceRow }>(
          "select to_jsonb(b) as record from vyndi_engineering_baselines b order by b.updated_at desc limit $1",
          [limit],
        ),
        sql.query<{ id:string;bom_revision:string }>(
          "select id,bom_revision from vyndi_bom_revision_releases order by released_at desc limit $1",[limit]
        ),
        sql.query<{ baseline_id:string;bom_release_id:string|null;finalized:boolean }>(
          "select baseline_id,bom_release_id,finalized from vyndi_engineering_configuration_manifests order by created_at desc limit $1",[limit]
        ),
      ]);
      const dispositions=classifyEngineeringBaselines({
        baselines:baselines.map(row=>row.record),bomReleases,manifests
      });
      return {
        changeOrders: changeOrders.map((row) => row.record),
        baselines: baselines.map((row,index) => ({
          ...row.record,
          release_disposition:dispositions[index].releaseDisposition,
          record_origin:dispositions[index].recordOrigin,
          bom_link_qualified:dispositions[index].bomLinkQualified,
          production_release_qualified:false,
        })),
      };
    });
  }

  if (actionType === "COPILOT.QUERY_VIBPE") {
    const rawQuestion = String(input.question ?? "").trim().slice(0, 1800);
    if (rawQuestion.length < 3 || /[\x00-\x1f\x7f]/.test(rawQuestion)) {
      throw new Error("VIBPE_QUESTION_REQUIRED");
    }
    const question = rawQuestion.replaceAll("\u2019", "'").replaceAll("\u2018", "'").replace(/\s+/g, " ").trim();
    return observeVaosFactoryRead(async () => {
      const [
        { tryVibpePriorityOperationalControl },
        { tryVibpeOperationalControlCompletion },
        { tryVibpeOperationalControlAudit },
        { tryVibpeLiveSpecialistAnswer },
        { tryGovernanceDataAnswer },
        { answerGovernedOptimizerExecutionRequest },
      ] = await Promise.all([
        import("@/lib/vibpe-operational-control-priority"),
        import("@/lib/vibpe-operational-control-completion"),
        import("@/lib/vibpe-operational-control-audit"),
        import("@/lib/vibpe-live-specialist-queries"),
        import("@/lib/vibpe-governance-queries"),
        import("@/lib/vibpe-optimizer-copilot"),
      ]);
      const checks: Array<[string, () => Promise<string | null | undefined>]> = [
        ["priority_operational_control", () => tryVibpePriorityOperationalControl(sql, question)],
        ["operational_control_completion", () => tryVibpeOperationalControlCompletion(sql, question)],
        ["operational_control_audit", () => tryVibpeOperationalControlAudit(sql, question)],
        ["live_specialist", () => tryVibpeLiveSpecialistAnswer(sql, question)],
        ["governance_data", () => tryGovernanceDataAnswer(sql, rawQuestion)],
        ["optimizer_copilot", () => answerGovernedOptimizerExecutionRequest(sql, question)],
      ];
      for (const [handler, run] of checks) {
        const answer = await run();
        if (answer) {
          return {
            handled: true,
            readOnly: true,
            advisoryOnly: true,
            handler,
            sourceAuthority: "queryVibpeGovernanceCopilot",
            answer,
          };
        }
      }
      return {
        handled: false,
        readOnly: true,
        advisoryOnly: true,
        handler: null,
        sourceAuthority: "queryVibpeGovernanceCopilot",
        answer: null,
        note: "No exact ViBPE governed-record specialist handler matched; zero inferred or fabricated output.",
      };
    });
  }

  throw new Error("READ_ACTION_NOT_COMMISSIONED");
}

export const Route = createFileRoute("/api/vaos/bridge")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const keyId = request.headers.get("x-vaos-key-id")?.trim() ?? "";
        const timestamp = request.headers.get("x-vaos-timestamp")?.trim() ?? "";
        const nonce = request.headers.get("x-vaos-nonce")?.trim() ?? "";
        const signature = request.headers.get("x-vaos-signature")?.trim() ?? "";
        const declaredHash = request.headers.get("x-vaos-body-sha256")?.trim().toLowerCase() ?? "";

        const bodyText = await request.text();
        const bodySha256 = await sha256Hex(bodyText);
        if (!declaredHash || declaredHash !== bodySha256) {
          return json({ ok: false, error: "body_hash_mismatch" }, 401);
        }

        const signatureCheck = await verifyVaosBridgeSignature({
          keyId,
          timestamp,
          nonce,
          signature,
          bodySha256,
        });
        if (!signatureCheck.ok) {
          return json({ ok: false, error: signatureCheck.error }, 401);
        }

        let payload: Record<string, unknown>;
        try {
          payload = JSON.parse(bodyText || "{}") as Record<string, unknown>;
        } catch {
          return json({ ok: false, error: "invalid_json" }, 400);
        }

        const purpose = String(payload.purpose ?? "").trim();
        const requestedAction = String(payload.actionType ?? "").trim();
        // Real production writes are authorized ONLY for pre-operational internal drafts
        // and the Stage-4 People master draft route. All other ERP mutations stay blocked.
        if (
          purpose === "write-execute"
          && requestedAction !== VAOS_INTERNAL_DRAFT_ACTION
          && requestedAction !== OPERATIONAL_WRITE_ACTION
        ) {
          return json({ ok: false, error: "write_execution_not_commissioned" }, 403);
        }

        const expectedPurpose = purpose === "write-qualify" ? "write-qualify"
          : purpose === "write-execute" ? "write-execute" : "read-observe";
        const signedContext = validateVaosBridgeSignedContext({
          payload,
          requestMethod: request.method,
          requestPath: new URL(request.url).pathname,
          expectedPurpose,
        });
        if (!signedContext.ok) {
          return json({ ok: false, error: "signed_context_invalid" }, 401);
        }

        const actionType = String(payload.actionType ?? "").trim();
        const sql = await getSql();
        const timestampMs = Number(timestamp.length === 10 ? Number(timestamp) * 1000 : Number(timestamp));
        const expiresAt = new Date(timestampMs + VAOS_BRIDGE_MAX_SKEW_SECONDS * 1000).toISOString();

        if (purpose === "write-execute") {
          if (actionType === VAOS_INTERNAL_DRAFT_ACTION) {
            const check = validateInternalDraftWrite(payload);
            if (!check.ok) return json({ok:false,error:"internal_draft_scope_denied"},403);
            const input = check.value;
            const claimed = await sql.query<{claimed:boolean}>(
              "select claim_vyndi_vaos_bridge_nonce($1,$2,$3,$4,$5::timestamptz) as claimed",
              [nonce,keyId,bodySha256,actionType,expiresAt],
            );
            if (claimed[0]?.claimed !== true)
              return json({ok:false,error:"replay_detected"},409);
            const contentSha = await sha256Hex(input.content);
            const sourceReference = `VAOS|${input.missionId}|${input.intentId}`;
            const rows = await sql.query<{result:Record<string,unknown>}>(
              "select persist_vaos_internal_draft($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) as result",
              [
                input.recordId,input.intentId,input.executionJobId,input.idempotencyKey,
                input.approvalId,input.category,input.title,input.content,contentSha,sourceReference,
              ],
            );
            const receipt=rows[0]?.result;
            if (!receipt || receipt.status!=="DRAFT_PERSISTED" ||
                receipt.recordId!==input.recordId ||
                receipt.contentSha256!==contentSha ||
                receipt.classification!=="INTERNAL_DRAFT" ||
                receipt.state!==input.state ||
                receipt.revision!==1)
              return json({ok:false,error:"internal_draft_readback_failed"},503);
            return json({
              ok:true,protocolVersion:payload.protocolVersion,
              actionType,effectClass:"internal-draft-mutation",
              readOnly:false,sourceAuthority:"persist_vaos_internal_draft",
              classification:"INTERNAL_DRAFT",
              recordId:input.recordId,category:input.category,
              state:receipt.state,revision:receipt.revision,
              idempotencyReplay:receipt.replay===true,
              contentSha256:contentSha,bodySha256,nonce,
              externalDispatchExecuted:false,purchaseCommitted:false,
              operationalErpWritesEnabled:false,
            });
          }

          if (
            actionType !== OPERATIONAL_WRITE_ACTION
            || String(payload.employeeId ?? "").trim() !== "people"
            || payload.operationalWriteProfile !== OPERATIONAL_WRITE_PROFILE
          ) {
            return json({ ok: false, error: "operational_write_scope_denied" }, 403);
          }

          const executionJobId = String(payload.executionJobId ?? "").trim();
          const intentId = String(payload.intentId ?? "").trim();
          const approvalId = String(payload.approvalId ?? "").trim();
          const idempotencyKey = String(payload.idempotencyKey ?? "").trim();
          const requestedByHash = String(payload.requestedByHash ?? "").trim().toLowerCase();
          const approvedByHash = String(payload.approvedByHash ?? "").trim().toLowerCase();
          const input = payload.input && typeof payload.input === "object" && !Array.isArray(payload.input)
            ? payload.input as Record<string, unknown>
            : {};

          const expectedKeys = [
            "displayName","endMonth","engagementType","expectedRevision","functionName",
            "id","notes","roleTitle","sourceReference","startMonth",
          ].sort().join(",");
          const inputKeys = Object.keys(input).sort().join(",");
          const expectedRevision = Number(input.expectedRevision);
          const startMonth = input.startMonth == null ? null : Number(input.startMonth);
          const endMonth = input.endMonth == null ? null : Number(input.endMonth);
          const expectedSourceReference = `VAOS|${intentId}|${executionJobId}`;

          if (
            !executionJobId
            || !intentId
            || !approvalId
            || idempotencyKey.length < 4
            || idempotencyKey.length > 160
            || !/^[0-9a-f]{64}$/.test(requestedByHash)
            || !/^[0-9a-f]{64}$/.test(approvedByHash)
            || requestedByHash === approvedByHash
            || inputKeys !== expectedKeys
            || typeof input.id !== "string"
            || !input.id.trim()
            || !Number.isInteger(expectedRevision)
            || expectedRevision < 1
            || typeof input.displayName !== "string"
            || !input.displayName.trim()
            || typeof input.functionName !== "string"
            || !input.functionName.trim()
            || typeof input.roleTitle !== "string"
            || !input.roleTitle.trim()
            || !["employee","contractor","consultant","planned_role"].includes(String(input.engagementType ?? ""))
            || (startMonth !== null && (!Number.isInteger(startMonth) || startMonth < 1 || startMonth > 36))
            || (endMonth !== null && (!Number.isInteger(endMonth) || endMonth < 1 || endMonth > 36))
            || (startMonth !== null && endMonth !== null && endMonth < startMonth)
            || input.sourceReference !== expectedSourceReference
            || typeof input.notes !== "string"
          ) {
            return json({ ok: false, error: "operational_write_input_invalid" }, 422);
          }

          const claimed = await sql.query<{ claimed: boolean }>(
            "select claim_vyndi_vaos_bridge_nonce($1,$2,$3,$4,$5::timestamptz) as claimed",
            [nonce, keyId, bodySha256, actionType, expiresAt],
          );
          if (claimed[0]?.claimed !== true) {
            return json({ ok: false, error: "replay_detected" }, 409);
          }

          const rows = await sql.query<{ result: Record<string, unknown> }>(
            `select execute_vaos_people_master_draft_change(
              $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17
            ) as result`,
            [
              executionJobId,
              intentId,
              approvalId,
              idempotencyKey,
              requestedByHash,
              approvedByHash,
              OPERATIONAL_WRITE_PROFILE,
              String(input.id).trim(),
              expectedRevision,
              String(input.displayName),
              String(input.functionName),
              String(input.roleTitle),
              String(input.engagementType),
              startMonth,
              endMonth,
              String(input.sourceReference),
              String(input.notes),
            ],
          );
          const result = rows[0]?.result;
          if (
            !result
            || result.outcome !== "EXECUTED"
            || result.finalState !== "draft"
            || result.resourceId !== String(input.id).trim()
            || Number(result.initialRevision) !== expectedRevision
            || Number(result.finalRevision) <= expectedRevision
          ) {
            return json({ ok: false, error: "operational_write_verification_failed" }, 500);
          }

          return json({
            ok: true,
            protocolVersion: payload.protocolVersion,
            actionType,
            effectClass: "operational-mutation",
            sourceAuthority: "savePeopleRecordDraft",
            operationalWrite: true,
            operationalWriteProfile: OPERATIONAL_WRITE_PROFILE,
            readOnly: false,
            nonce,
            bodySha256,
            resourceId: result.resourceId,
            outcome: result.outcome,
            finalState: result.finalState,
            initialRevision: result.initialRevision,
            finalRevision: result.finalRevision,
            replay: result.replay === true,
          });
        }

        if (purpose === "write-qualify") {
          if (
            actionType !== "COMMERCIAL.COMMIT_ORDER"
            || String(payload.employeeId ?? "").trim() !== "commercial"
            || payload.qualificationProfile !== WRITE_QUALIFICATION_PROFILE
          ) {
            return json({ ok: false, error: "write_qualification_scope_denied" }, 403);
          }

          const executionJobId = String(payload.executionJobId ?? "").trim();
          const intentId = String(payload.intentId ?? "").trim();
          const approvalId = String(payload.approvalId ?? "").trim();
          const idempotencyKey = String(payload.idempotencyKey ?? "").trim();
          const requestedByHash = String(payload.requestedByHash ?? "").trim().toLowerCase();
          const approvedByHash = String(payload.approvedByHash ?? "").trim().toLowerCase();
          const input = payload.input && typeof payload.input === "object" && !Array.isArray(payload.input)
            ? payload.input as Record<string, unknown>
            : {};
          const canaryId = `VAOS-CANARY-SO-${executionJobId}`;
          const inputKeys = Object.keys(input).sort().join(",");
          const expectedKeys = ["aspLakh","channel","id","month","product","status","units"].sort().join(",");

          if (
            !executionJobId
            || !intentId
            || !approvalId
            || idempotencyKey.length < 4
            || idempotencyKey.length > 160
            || !/^[0-9a-f]{64}$/.test(requestedByHash)
            || !/^[0-9a-f]{64}$/.test(approvedByHash)
            || requestedByHash === approvedByHash
            || inputKeys !== expectedKeys
            || input.id !== canaryId
            || input.month !== 36
            || input.product !== "aluminium"
            || input.units !== 1
            || input.aspLakh !== 0
            || input.channel !== "direct"
            || input.status !== "lead"
          ) {
            return json({ ok: false, error: "write_qualification_input_invalid" }, 422);
          }

          const claimed = await sql.query<{ claimed: boolean }>(
            "select claim_vyndi_vaos_bridge_nonce($1,$2,$3,$4,$5::timestamptz) as claimed",
            [nonce, keyId, bodySha256, actionType, expiresAt],
          );
          if (claimed[0]?.claimed !== true) {
            return json({ ok: false, error: "replay_detected" }, 409);
          }

          const rows = await sql.query<{ result: Record<string, unknown> }>(
            "select qualify_vaos_commercial_write_canary($1,$2,$3,$4,$5,$6,$7,$8) as result",
            [
              executionJobId,
              intentId,
              approvalId,
              idempotencyKey,
              requestedByHash,
              approvedByHash,
              canaryId,
              WRITE_QUALIFICATION_PROFILE,
            ],
          );
          const result = rows[0]?.result;
          if (
            !result
            || result.outcome !== "COMPENSATED"
            || result.finalState !== "cancelled"
            || result.canaryId !== canaryId
          ) {
            return json({ ok: false, error: "write_qualification_verification_failed" }, 500);
          }

          return json({
            ok: true,
            protocolVersion: payload.protocolVersion,
            actionType,
            effectClass: "qualification-mutation",
            sourceAuthority: "saveSalesOrder",
            qualificationOnly: true,
            qualificationProfile: WRITE_QUALIFICATION_PROFILE,
            readOnly: false,
            nonce,
            bodySha256,
            canaryId,
            outcome: result.outcome,
            finalState: result.finalState,
            initialRevision: result.initialRevision,
            finalRevision: result.finalRevision,
          });
        }

        if (!READ_ACTIONS.has(actionType)) {
          return json({ ok: false, error: "action_not_commissioned" }, 403);
        }
        if (String(payload.employeeId ?? "").trim() !== EXPECTED_EMPLOYEE[actionType]) {
          return json({ ok: false, error: "employee_context_mismatch" }, 403);
        }

        const claimed = await sql.query<{ claimed: boolean }>(
          "select claim_vyndi_vaos_bridge_nonce($1,$2,$3,$4,$5::timestamptz) as claimed",
          [nonce, keyId, bodySha256, actionType, expiresAt],
        );
        if (claimed[0]?.claimed !== true) {
          return json({ ok: false, error: "replay_detected" }, 409);
        }

        const input = payload.input && typeof payload.input === "object" && !Array.isArray(payload.input)
          ? payload.input as Record<string, unknown>
          : {};
        let data: Awaited<ReturnType<typeof executeRead>>;
        try{
          data = await executeRead(sql, actionType, boundedLimit(input.limit), input);
        }catch(error){
          if(error instanceof Error && error.message === "VYNDI_ONTOLOGY_VENTURE_SCOPE_UNVERIFIED"){
            return json({ok:false,error:"source_venture_scope_unverified"},409);
          }
          if(error instanceof Error && error.message === "VYNDI_WIP_CANCELLED_LINEAGE_UNRECONCILED"){
            return json({ok:false,error:"source_wip_provenance_unverified"},409);
          }
          throw error;
        }

        return json({
          ok: true,
          protocolVersion: payload.protocolVersion,
          actionType,
          effectClass: "read",
          sourceAuthority: SOURCE_AUTHORITY[actionType],
          readOnly: true,
          nonce,
          bodySha256,
          vyndiCommitSha: await runtimeSourceCommitSha(),
          data,
        });
      },
    },
  },
});
