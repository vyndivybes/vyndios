import { ExternalLink, FileSearch, Loader2, Printer, X } from "lucide-react";
import { useEffect, useState } from "react";
import { printControlledDocument } from "@/lib/controlled-document";
import {
  getTraceabilityPrintRecord,
  searchTraceability,
  type TraceabilityDocumentRef,
  type TraceabilityDocumentType,
  type TraceabilitySearchHit,
} from "@/lib/traceability-search";

export const OBJECT_DRAWER_EVENT = "vyndi:open-object-drawer";

const DIRECT_SEARCH_SENTINEL = "vyndi-direct-9f4c2a7b";

export type ObjectDrawerDetail = {
  id: string;
  type?: string;
  label?: string;
};

export function openObjectLineageDrawer(detail: ObjectDrawerDetail) {
  if (typeof window === "undefined" || !detail.id.trim()) return;
  window.dispatchEvent(new CustomEvent<ObjectDrawerDetail>(OBJECT_DRAWER_EVENT, { detail }));
}

type StageSpec = {
  label: string;
  types: TraceabilityDocumentType[];
};

const LINEAGE_STAGES: readonly StageSpec[] = [
  { label: "Commercial Order", types: ["commercial_order"] },
  { label: "Production Job Card", types: ["job_card"] },
  { label: "Material Requisition", types: ["material_requisition"] },
  { label: "Traveller / Serial", types: ["traveller"] },
  { label: "Purchase Order", types: ["purchase_order"] },
  { label: "GRN / Receiving", types: ["grn"] },
  { label: "Quality Release", types: ["quality_release"] },
  { label: "Dispatch", types: ["dispatch"] },
  { label: "Invoice", types: ["invoice"] },
  { label: "Collection", types: ["collection"] },
];

/**
 * Palantir-style 360° Slide-Over Object Lineage Drawer.
 * Queries the existing RBAC-filtered server-side Traceability engine and
 * never fabricates missing linked records.
 */
export function ObjectLineageDrawer() {
  const [target, setTarget] = useState<ObjectDrawerDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [hits, setHits] = useState<TraceabilitySearchHit[]>([]);

  useEffect(() => {
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<ObjectDrawerDetail | undefined>).detail;
      if (!detail?.id?.trim()) return;
      setTarget({
        id: detail.id.trim(),
        type: detail.type,
        label: detail.label,
      });
    };
    window.addEventListener(OBJECT_DRAWER_EVENT, onOpen);
    return () => window.removeEventListener(OBJECT_DRAWER_EVENT, onOpen);
  }, []);

  useEffect(() => {
    if (!target) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setTarget(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [target]);

  useEffect(() => {
    if (!target) return;
    let active = true;
    setLoading(true);
    setError("");
    setHits([]);
    void searchTraceability({
      data: { query: `${DIRECT_SEARCH_SENTINEL} ${target.id}`, limit: 10 },
    })
      .then((result) => {
        if (active) setHits(result.hits ?? []);
      })
      .catch((cause) => {
        if (active) {
          setError(
            cause instanceof Error
              ? cause.message
              : "Governed object lineage query could not be completed.",
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [target]);

  async function printDocument(doc: TraceabilityDocumentRef) {
    setError("");
    try {
      const record = await getTraceabilityPrintRecord({ data: { type: doc.type, id: doc.id } });
      printControlledDocument(record);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Controlled document could not be prepared.");
    }
  }

  function openInTraceabilityCentre() {
    if (!target) return;
    window.dispatchEvent(
      new CustomEvent("vyndi:traceability-search", { detail: { query: target.id } }),
    );
    setTarget(null);
  }

  if (!target) return null;

  const primaryHit = hits[0] ?? null;

  return (
    <div
      className="fixed inset-0 z-[84] bg-bg/50 backdrop-blur-[2px] print:hidden"
      onClick={() => setTarget(null)}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="360° Object Lineage Drawer"
        onClick={(event) => event.stopPropagation()}
        className="fixed inset-y-0 right-0 z-[85] flex w-full max-w-xl flex-col border-l border-border bg-bg shadow-2xl print:hidden"
      >
        <header className="shrink-0 border-b border-border bg-surface/50 px-4 py-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-green">
                360° Object Lineage · {target.type ? target.type.replaceAll("_", " ") : "Controlled record"}
              </p>
              <h2 className="mt-1 truncate font-mono text-base font-semibold text-fg" title={target.id}>
                {target.id}
              </h2>
              {target.label ? (
                <p className="mt-0.5 truncate text-xs text-muted">{target.label}</p>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={openInTraceabilityCentre}
                className="inline-flex items-center gap-1.5 rounded-md border border-accent/40 bg-accent/10 px-2.5 py-1.5 text-[11px] font-semibold text-accent hover:bg-accent/15"
              >
                <FileSearch className="size-3.5" />
                Open in Traceability Centre
              </button>
              <button
                type="button"
                onClick={() => setTarget(null)}
                aria-label="Close Object Lineage Drawer"
                className="flex size-8 items-center justify-center rounded-md border border-border text-muted hover:border-accent/50 hover:text-fg"
              >
                <X className="size-4" />
              </button>
            </div>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto p-4 space-y-4">
          {loading ? (
            <div className="flex items-center gap-2 rounded-xl border border-border bg-surface/30 p-4 text-xs text-muted">
              <Loader2 className="size-4 animate-spin text-accent" />
              Loading RBAC-filtered 10-stage lineage…
            </div>
          ) : null}

          {error ? (
            <div role="alert" className="rounded-xl border border-danger/40 bg-danger/5 p-4 text-xs text-danger">
              <p className="font-semibold">Lineage unavailable</p>
              <p className="mt-1 text-muted">{error}</p>
            </div>
          ) : null}

          {!loading && !error && !primaryHit ? (
            <div className="rounded-xl border border-dashed border-border bg-surface/20 p-5 text-center text-xs text-muted">
              No linked digital-thread records returned for <span className="font-mono text-fg">{target.id}</span> under your current role. No unverified links are fabricated.
            </div>
          ) : null}

          {primaryHit ? (
            <div className="space-y-3">
              <div className="rounded-lg border border-border bg-surface/30 px-3 py-2 text-xs">
                <span className="font-semibold text-fg">{primaryHit.variantName || primaryHit.variantId || primaryHit.salesOrderId}</span>
                <span className="mx-2 text-subtle">·</span>
                <span className="text-muted">Order R{primaryHit.salesOrderRevision || "—"}</span>
                {hits.length > 1 ? (
                  <span className="ml-2 text-subtle">(showing top match of {hits.length})</span>
                ) : null}
              </div>

              <ol className="relative space-y-2 border-l border-border pl-4">
                {LINEAGE_STAGES.map((stage) => {
                  const docs = primaryHit.documents.filter((doc) => stage.types.includes(doc.type));
                  const present = docs.length > 0;
                  return (
                    <li key={stage.label} className="relative rounded-lg border border-border bg-surface/25 p-3">
                      <span
                        aria-hidden="true"
                        className={`absolute -left-[21px] top-4 size-2.5 rounded-full border border-bg ${present ? "bg-ok" : "bg-subtle/60"}`}
                      />
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs font-semibold text-fg">{stage.label}</p>
                        <span className={`text-[10px] font-bold uppercase tracking-wide ${present ? "text-ok" : "text-subtle"}`}>
                          {present ? `${docs.length} linked` : "Pending"}
                        </span>
                      </div>
                      {present ? (
                        <div className="mt-2 space-y-1.5">
                          {docs.map((doc) => (
                            <div
                              key={`${doc.type}-${doc.id}`}
                              className="flex items-center justify-between gap-2 rounded-md border border-border/70 bg-bg/70 px-2.5 py-1.5 text-xs"
                            >
                              <div className="min-w-0">
                                <p className="truncate font-mono text-[11px] font-medium text-fg" title={doc.id}>
                                  {doc.label}
                                </p>
                                <p className="text-[10px] text-muted">{doc.status || "recorded"}</p>
                              </div>
                              <div className="flex shrink-0 items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => void printDocument(doc)}
                                  aria-label={`Print ${doc.label}`}
                                  className="rounded border border-border p-1 text-muted hover:border-accent hover:text-accent"
                                >
                                  <Printer className="size-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => window.location.assign(doc.route)}
                                  aria-label={`Open ${doc.label}`}
                                  className="rounded border border-border p-1 text-muted hover:border-accent hover:text-accent"
                                >
                                  <ExternalLink className="size-3.5" />
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ol>
            </div>
          ) : null}
        </div>
      </aside>
    </div>
  );
}
