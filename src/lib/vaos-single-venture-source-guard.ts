/** A01 P0 stop-gap: legacy inventory / ATP and shortage source views aggregate
 * across ventures, so NEVER describe those combined records as isolated
 * business evidence when more than one inventory venture exists.
 *
 * This is NOT a production tenant-selection or authorization primitive. It
 * only fails closed while the per-venture source schema remains unqualified.
 * Keep all existing A01 SOURCE_UNVERIFIED and write-denial flags unchanged.
 */
export const A01_SINGLE_VENTURE_GUARD_CTE = `
venture_guard AS MATERIALIZED (
  SELECT count(*)::integer AS venture_count
  FROM (
    SELECT venture FROM public.epr_inventory_ledger
    UNION
    SELECT venture FROM public.epr_inventory_cost_ledger
    LIMIT 2
  ) distinct_ventures
)
`;

/** Accept only the one-venture case, never coerce unknown SQL payloads. */
export function assertSingleVentureSource(value:unknown):void{
  if(value!==1)throw Error('VYNDI_ONTOLOGY_VENTURE_SCOPE_UNVERIFIED');
}

/** No active production job means no active shortage demand, regardless of
 * stock venture overlap. This is an observed empty demand set, not ATP.
 * A nonempty job set still requires the original single-venture guard.
 */
export function assertShortageVentureSource(ventureCount:unknown,activeJobCount:unknown,sourceCount:unknown):void{
  if(typeof activeJobCount!=="number"||!Number.isSafeInteger(activeJobCount)||activeJobCount<0||
     typeof sourceCount!=="number"||!Number.isSafeInteger(sourceCount)||sourceCount<0)
    throw Error("VYNDI_ONTOLOGY_SHORTAGE_SOURCE_INVALID");
  if(activeJobCount===0){
    if(sourceCount!==0)throw Error("VYNDI_ONTOLOGY_SHORTAGE_SOURCE_INVALID");
    return;
  }
  assertSingleVentureSource(ventureCount);
}
