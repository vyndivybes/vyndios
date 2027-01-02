import { createServerFn } from "@tanstack/react-start";
import { optionalAuthMiddleware } from "@/lib/auth/middleware";
import { requireBusinessActor } from "@/lib/business-actor";
import { getSql } from "@/lib/db";
import { INVENTORY_SCOPE_SQL } from "@/lib/inventory-venture-source-guard.mjs";
import { readVaosIsolationDiagnostics } from "@/lib/vaos-isolation-diagnostics.mjs";

/**
 * Read-only venture-scope reconciliation diagnostics for Master Inventory HOLD.
 * Reuses the exact negative-control SQL and VAOS isolation diagnostic reader
 * without bypassing VYNDI_INVENTORY_VENTURE_SCOPE_HOLD or authorizing stock.
 */
export const getInventoryVentureScopeDiagnostics = createServerFn({ method: "GET" })
  .middleware([optionalAuthMiddleware])
  .handler(async ({ context }) => {
    await requireBusinessActor(
      "view",
      context.userId ? { userId: context.userId, email: context.userEmail } : undefined,
    );

    const sql = await getSql();
    const scopeRows = await sql.query<{
      venture_count: number | string;
      unscoped_venture_count: number | string;
    }>(INVENTORY_SCOPE_SQL);
    const ventureCount = Number(scopeRows?.[0]?.venture_count ?? 0);
    const unscopedVentureCount = Number(scopeRows?.[0]?.unscoped_venture_count ?? 0);
    const diagnostics = await readVaosIsolationDiagnostics({ sql });

    return {
      holdActive: ventureCount !== 1 || unscopedVentureCount !== 0,
      ventureCount,
      unscopedVentureCount,
      diagnostics,
      readOnlyDiagnostic: true as const,
      authorizesPhysicalStock: false as const,
    };
  });
