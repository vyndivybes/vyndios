export type ReadinessTone = "ok" | "warn" | "danger" | "muted";

export type ReadinessPill = {
  label: string;
  tone: ReadinessTone;
  title: string;
};

export type OrderReadinessLights = {
  bomStock: ReadinessPill;
  build: ReadinessPill;
  payment: ReadinessPill;
};

export type OrderReadinessOrderInput = {
  status: string;
};

export type OrderReadinessLineageInput = {
  requirementLines?: number;
  shortageLines?: number;
  jobCardId?: string;
  jobCardStatus?: string;
  invoiceCount?: number;
  collectionCount?: number;
} | null | undefined;

export type OrderReadinessOptions = {
  inventoryHold: boolean;
};

const BUILT_JOB_CARD_STATUSES = new Set(["completed", "released", "closed"]);

function humanizeStatus(value: string): string {
  return value.replaceAll("_", " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
}

/**
 * Katana-style 3-pill order readiness summary (BOM Stock · Build · Payment).
 * Pure projection from persisted Commercial order status and Operating Lineage.
 * Fails closed when VYNDI_INVENTORY_VENTURE_SCOPE_HOLD is active.
 */
export function computeOrderReadinessLights(
  order: OrderReadinessOrderInput,
  lineage: OrderReadinessLineageInput,
  options: OrderReadinessOptions,
): OrderReadinessLights {
  if (order.status === "cancelled") {
    return {
      bomStock: { label: "Cancelled", tone: "muted", title: "Order cancelled; stock check inactive." },
      build: { label: "Cancelled", tone: "muted", title: "Order cancelled; production build inactive." },
      payment: { label: "Cancelled", tone: "muted", title: "Order cancelled; billing inactive." },
    };
  }

  let bomStock: ReadinessPill;
  if (options.inventoryHold) {
    bomStock = {
      label: "Stock HOLD",
      tone: "warn",
      title: "VYNDI_INVENTORY_VENTURE_SCOPE_HOLD active: stock and shortage status cannot be certified.",
    };
  } else if (!lineage) {
    bomStock = {
      label: "Unchecked",
      tone: "muted",
      title: "No operating lineage record loaded yet for BOM stock verification.",
    };
  } else if ((lineage.shortageLines ?? 0) > 0) {
    const count = lineage.shortageLines ?? 0;
    bomStock = {
      label: `${count} short`,
      tone: "danger",
      title: `${count} BOM requirement line(s) currently show a material shortage.`,
    };
  } else if ((lineage.requirementLines ?? 0) > 0) {
    bomStock = {
      label: "BOM ready",
      tone: "ok",
      title: `All ${lineage.requirementLines ?? 0} BOM requirement line(s) covered without shortage.`,
    };
  } else {
    bomStock = {
      label: "No req",
      tone: "muted",
      title: "No BOM material requirement lines recorded yet.",
    };
  }

  let build: ReadinessPill;
  if (order.status === "lead") {
    build = {
      label: "Pipeline",
      tone: "muted",
      title: "Lead demand; production job card is not required until confirmed.",
    };
  } else if (lineage?.jobCardId) {
    const jobStatus = String(lineage.jobCardStatus ?? "").trim();
    if (BUILT_JOB_CARD_STATUSES.has(jobStatus)) {
      build = {
        label: "Built",
        tone: "ok",
        title: `Job card ${lineage.jobCardId} status: ${jobStatus}.`,
      };
    } else {
      build = {
        label: jobStatus ? humanizeStatus(jobStatus) : "In progress",
        tone: "warn",
        title: `Job card ${lineage.jobCardId} is currently ${jobStatus || "in progress"}.`,
      };
    }
  } else {
    build = {
      label: "Pending JC",
      tone: "warn",
      title: "Confirmed order has no synchronized production job card yet.",
    };
  }

  let payment: ReadinessPill;
  if ((lineage?.collectionCount ?? 0) > 0) {
    payment = {
      label: "Collected",
      tone: "ok",
      title: `${lineage?.collectionCount} posted payment collection(s) linked to this order.`,
    };
  } else if ((lineage?.invoiceCount ?? 0) > 0) {
    payment = {
      label: "Invoiced",
      tone: "warn",
      title: `${lineage?.invoiceCount} invoice(s) recorded; collection not yet posted.`,
    };
  } else if (order.status === "delivered") {
    payment = {
      label: "Due invoice",
      tone: "danger",
      title: "Delivered order has no linked sales invoice recorded yet.",
    };
  } else {
    payment = {
      label: "Unbilled",
      tone: "muted",
      title: "No sales invoice posted yet.",
    };
  }

  return { bomStock, build, payment };
}
