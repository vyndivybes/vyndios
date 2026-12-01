-- A01 commissioning: production-capable private aggregate witness.
-- No raw records, identities, tenant claims, production grants or ERP writes.
-- Independent reader access is provisioned separately after review.
CREATE SCHEMA vyndi_a01_shadow;
REVOKE ALL ON SCHEMA vyndi_a01_shadow FROM PUBLIC;

CREATE VIEW vyndi_a01_shadow.source_observation
WITH (security_barrier=true)
AS
WITH keys AS MATERIALIZED (
 SELECT venture,sku,public.vyndi_canonical_unit(unit) AS unit FROM public.epr_inventory_ledger
 UNION
 SELECT venture,sku,public.vyndi_canonical_unit(unit) AS unit FROM public.epr_inventory_cost_ledger
), overlap AS (
 SELECT sku,unit FROM keys GROUP BY sku,unit HAVING count(DISTINCT venture)>1
), open_po AS MATERIALIZED (
 SELECT p.id,p.supplier_id,p.source_action_id,p.requirement_month,p.sku,p.unit,
 p.quantity,p.unit_price_inr,p.order_date,p.expected_receipt_on,
 p.payment_terms_days,p.status,p.source_reference,p.job_card_id,p.record_revision,p.created_at,p.updated_at,
 j.status AS job_card_status,s.status AS sales_order_status,
 CASE WHEN j.status='cancelled' OR s.status='cancelled' THEN 'CANCELLED_UPSTREAM_DEMAND'
 ELSE 'UPSTREAM_DEMAND_UNVERIFIED' END AS demand_lineage_state
 FROM public.vyndi_purchase_orders p
 LEFT JOIN public.epr_production_job_cards j ON j.id=p.job_card_id
 LEFT JOIN public.vyndi_sales_orders s ON s.id=j.sales_order_id
 WHERE p.status IN ('draft','pending_approval','approved','issued','part_received')
), normalized AS (
 SELECT jsonb_set(jsonb_set(to_jsonb(p),'{quantity}',to_jsonb(trim_scale(p.quantity::numeric))),
 '{unit_price_inr}',to_jsonb(trim_scale(p.unit_price_inr::numeric))) AS row_data
 FROM open_po p
)
SELECT transaction_timestamp() AS observed_at,
 current_setting('TimeZone') AS observation_timezone,
 (SELECT count(DISTINCT venture) FROM keys)::integer AS internal_venture_count,
 (SELECT count(*) FROM overlap)::integer AS overlapping_sku_units,
 (SELECT count(*) FROM public.epr_inventory_reservations WHERE status='active')::integer AS active_reservations,
 (SELECT count(*) FROM public.epr_production_job_cards WHERE status IN ('released','in_progress'))::integer AS eligible_job_cards,
 (SELECT count(*) FROM public.epr_production_job_cards j JOIN public.epr_travellers t ON t.job_card_id=j.id
  WHERE j.status='cancelled' AND t.status IN ('released','in_build','completed'))::integer AS active_cancelled_travellers,
 (SELECT count(*) FROM public.epr_production_job_cards j JOIN public.epr_inventory_reservations r ON r.job_card_id=j.id
  WHERE j.status='cancelled' AND r.status='consumed')::integer AS consumed_cancelled_reservations,
 (SELECT count(*) FROM public.vyndi_purchase_orders p
  LEFT JOIN public.epr_production_job_cards j ON j.id=p.job_card_id
  LEFT JOIN public.vyndi_sales_orders s ON s.id=j.sales_order_id
  WHERE p.job_card_id IS NULL OR j.id IS NULL OR s.id IS NULL OR j.sales_order_revision IS DISTINCT FROM s.revision)::integer AS po_unqualified_lineage,
 (SELECT count(*) FROM open_po)::integer AS open_po_count,
 (SELECT encode(sha256(convert_to(coalesce(jsonb_agg(row_data ORDER BY row_data->>'id' COLLATE "C"),'[]'::jsonb)::text,'UTF8')),'hex') FROM normalized) AS open_po_content_sha256,
 'HOLD'::text AS status,
 true::boolean AS read_only,
 false::boolean AS tenant_identity_verified,
 false::boolean AS source_completeness_verified,
 false::boolean AS production_write_authorized;
REVOKE ALL ON vyndi_a01_shadow.source_observation FROM PUBLIC;
COMMENT ON VIEW vyndi_a01_shadow.source_observation IS
 'Private aggregate-only point-in-time witness. PO digest uses exact existing signed read scope, ID C-collation order, normalized quantity and unit-price numeric scale. UTC observation required for comparison. Not source revision, tenant identity, physical disposition or action authority.';
