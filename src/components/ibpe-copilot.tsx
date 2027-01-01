import { isVibpeContextualRequest } from "@/lib/vibpe-intent";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "@tanstack/react-router";
import { Bot, BrainCircuit, ChevronRight, ExternalLink, FileSearch, Mic, MicOff, Printer, Send, ShieldCheck, Sparkles, X } from "lucide-react";
import { createLocalDictation } from "@/lib/local-dictation.mjs";
import { VIBPE_COPILOT_NAME } from "@/lib/ibpe-brand";
import { VYNDI_PRINT_BRAND_CSS, vyndiPrintBrandMarkup } from "@/lib/print-brand";
import { askIbpeCopilot, type IbpeCopilotResponse } from "@/lib/ibpe-copilot";
import { getAdvancedPlanningVibpeEvidence } from "@/lib/advanced-planning-vibpe-evidence";
import type { IbpeScenarioRequest } from "@/lib/ibpe-scenario-lab";
import { askVibpeOperationalStatus } from "@/lib/vibpe-operational-status";
import { askTraceabilityCopilot } from "@/lib/traceability-search";
import { askVibpeGovernanceCopilot } from "@/lib/vibpe-governance-server";
import { workspaceForRoute, type CanonicalWorkspaceId } from "@/lib/operating-workflow";

type KnowledgeEvidence = NonNullable<IbpeCopilotResponse["knowledgeEvidence"]>[number];

type Message = {
  id: string;
  role: "user" | "assistant";
  text: string;
  question?: string;
  meta?: string;
  traceabilityQuery?: string;
  knowledgeEvidence?: KnowledgeEvidence[];
  diagnostics?: string[];
  supplementaryEvidence?: string[];
  methodNote?: string;
  evidenceAssessment?: string;
};

type ScenarioEvent = CustomEvent<IbpeScenarioRequest | null>;
type CopilotOpenEvent = CustomEvent<{ question?: string; source?: string; route?: string; department?: string } | null>;

type RoutedAnswer = {
  text: string;
  meta?: string;
  traceabilityQuery?: string;
  knowledgeEvidence?: KnowledgeEvidence[];
  diagnostics?: string[];
  supplementaryEvidence?: string[];
  methodNote?: string;
  evidenceAssessment?: string;
};

const suggestions = [
  "What are the current Control Tower blockers and which governed workspace owns each next action?",
  "Guide me through the current VIBPE operating review without granting or implying transaction authority.",
  "What is the biggest constraint to the current 36-month plan?",
  "What is the current VEDM geometry authority and what remains open before release?",
  "How do I run the governed ERP optimizer correctly?",
  "Which material shortages need management action first?",
  "What finance/accounting controls are available from the ADV knowledge baseline?",
  "Find the records related to a Job Card, serial number or PO reference.",
];

const COPILOT_WORKSPACE_LABELS: Record<CanonicalWorkspaceId, string> = {
  command: "Command",
  "plan-sales": "Plan & Commercial",
  engineering: "Product & Engineering",
  operations: "Supply & Operations",
  "people-office": "People & Office",
  finance: "Finance",
  governance: "Governance & Assurance",
  admin: "Admin",
};

function workspaceLabel(pathname: string) {
  return COPILOT_WORKSPACE_LABELS[workspaceForRoute(pathname) ?? "command"];
}

function numberedQuestions(text: string) {
  const questions = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .map((line) => line.match(/^(\d{1,2})[.)]\s+(.+?)\s*$/))
    .filter((match): match is RegExpMatchArray => Boolean(match))
    .map((match) => ({ number: Number(match[1]), question: match[2].trim() }))
    .filter((item) => item.question.length > 0);
  return questions.length >= 2 ? questions.slice(0, 12) : [];
}

function batchSynthesisInstruction(text: string) {
  const lines = text.split(/\r?\n/);
  let lastNumberedIndex = -1;
  for (let index = 0; index < lines.length; index += 1) {
    if (/^\s*\d{1,2}[.)]\s+/.test(lines[index])) lastNumberedIndex = index;
  }
  if (lastNumberedIndex < 0 || lastNumberedIndex >= lines.length - 1) return "";
  const trailing = lines
    .slice(lastNumberedIndex + 1)
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" ");
  if (!trailing) return "";
  const asksSynthesis = /finish with|overall assessment|overall operating status|primary blocker|secondary blocker|founder decision|highest-priority executable action|contradiction/i.test(trailing);
  return asksSynthesis ? trailing.slice(0, 1600) : "";
}

function printAssistantResult(message: Message, workspace: string) {
  const printWindow = window.open("", "_blank", "width=900,height=900");
  if (!printWindow) return;
  printWindow.opener = null;
  const includeQuestion = Boolean(message.question && numberedQuestions(message.question).length < 2);

  printWindow.document.write(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>VIBPE Co-Pilot Result</title>
  <style>
    @page { size: A4; margin: 16mm 15mm 18mm; }
    * { box-sizing: border-box; }
    body { margin: 0; color: #161616; background: #fff; font-family: Arial, Helvetica, sans-serif; font-size: 10.5pt; line-height: 1.5; }
    .document { max-width: 180mm; margin: 0 auto; }
    .header { display: flex; align-items: flex-end; justify-content: space-between; gap: 20px; border-bottom: 2px solid #232323; padding-bottom: 12px; margin-bottom: 18px; }
    ${VYNDI_PRINT_BRAND_CSS}
    .eyebrow { margin: 0 0 4px; font-size: 8pt; font-weight: 700; letter-spacing: .16em; text-transform: uppercase; }
    h1 { margin: 0; font-size: 20pt; line-height: 1.15; }
    h2 { margin: 0 0 7px; font-size: 9pt; line-height: 1.2; letter-spacing: .08em; text-transform: uppercase; }
    .context { margin-top: 7px; color: #555; font-size: 9pt; }
    .question { margin-bottom: 18px; border: 1px solid #d7d7d7; border-left: 3px solid #333; padding: 10px 12px; break-inside: avoid; }
    .question-text, .result { white-space: pre-wrap; overflow-wrap: anywhere; font-family: Arial, Helvetica, sans-serif; }
    .answer { margin-top: 0; }
    .meta { margin-top: 18px; border-top: 1px solid #bdbdbd; padding-top: 9px; color: #555; font-size: 8.5pt; }
    .footer { margin-top: 24px; border-top: 1px solid #ddd; padding-top: 9px; color: #666; font-size: 8pt; }
    .footer strong { color: #333; }
    @media print {
      body { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
      .document { max-width: none; }
    }
  </style>
</head>
<body>
  <main class="document">
    <header class="header">
      ${vyndiPrintBrandMarkup(window.location.origin)}
      <div><p class="eyebrow">Governed Intelligence</p><h1>VIBPE Co-Pilot 2.0 Result</h1><div id="context" class="context"></div></div>
    </header>
    <section id="question-section" class="question" hidden>
      <h2>Question</h2>
      <div id="question" class="question-text"></div>
    </section>
    <section class="answer">
      <h2>VIBPE Answer</h2>
      <div id="result" class="result"></div>
    </section>
    <div id="meta" class="meta"></div>
    <footer class="footer"><strong>Advisory / read-only analysis.</strong> Authorised transaction workspaces and governed records remain the controlling business authority.<br />© 2026 VĀYÚ SHASTR PVT. LTD. · VYNDI OS · VIBPE Co-Pilot 2.0 · VYNDI. All Rights Reserved.</footer>
  </main>
</body>
</html>`);
  printWindow.document.close();

  const context = printWindow.document.getElementById("context");
  const questionSection = printWindow.document.getElementById("question-section");
  const question = printWindow.document.getElementById("question");
  const result = printWindow.document.getElementById("result");
  const meta = printWindow.document.getElementById("meta");
  if (context) context.textContent = `${workspace} · Generated ${new Date().toLocaleString()}`;
  if (includeQuestion && questionSection && question) {
    questionSection.hidden = false;
    question.textContent = message.question ?? "";
  }
  if (result) result.textContent = message.text;
  if (meta) meta.textContent = message.meta ? `Evidence / lineage: ${message.meta}` : "Evidence / lineage: result displayed from the current governed VIBPE session.";

  printWindow.setTimeout(() => {
    printWindow.focus();
    printWindow.print();
  }, 150);
}

export function IbpeCopilot() {
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [scenario, setScenario] = useState<IbpeScenarioRequest | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const endRef = useRef<HTMLDivElement | null>(null);
  const dictationRef = useRef<ReturnType<typeof createLocalDictation> | null>(null);
  const [dictationSupported, setDictationSupported] = useState(false);
  const [dictationState, setDictationState] = useState("idle");
  const requestActive = useRef(false);
  const workspace = useMemo(() => workspaceLabel(pathname), [pathname]);

  useEffect(() => {
    const handler = (event: Event) => {
      const custom = event as ScenarioEvent;
      setScenario(custom.detail ?? null);
    };
    window.addEventListener("vyndi:ibpe-scenario", handler);
    return () => window.removeEventListener("vyndi:ibpe-scenario", handler);
  }, []);

  useEffect(() => {
    const handler = (event: Event) => {
      const custom = event as CopilotOpenEvent;
      const suggestedQuestion = custom.detail?.question?.trim();
      if (suggestedQuestion) setQuestion(suggestedQuestion);
      setOpen(true);
    };
    window.addEventListener("vyndi:copilot-open", handler);
    return () => window.removeEventListener("vyndi:copilot-open", handler);
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [messages, busy]);

  useEffect(() => {
    if (!open) return;
    type Recognition = NonNullable<Parameters<typeof createLocalDictation>[0]>["Recognition"];
    const browser = window as unknown as { SpeechRecognition?: Recognition; webkitSpeechRecognition?: Recognition };
    const Recognition = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
    setDictationSupported(typeof Recognition?.available === "function" && window.isSecureContext);
    let mounted = true;
    const voice = createLocalDictation({
      Recognition,
      onDraft: (text) => setQuestion((previous) => (previous.trim() ? previous.trimEnd() + " " + text : text).slice(0, 8000)),
      onState: (state) => { if (mounted) setDictationState(state); },
    });
    dictationRef.current = voice;
    setDictationState("idle");
    const stopWhenHidden = () => { if (document.visibilityState !== "visible") voice.stop(); };
    const stopOnExit = () => voice.stop();
    document.addEventListener("visibilitychange", stopWhenHidden);
    window.addEventListener("pagehide", stopOnExit);
    return () => {
      mounted = false;
      voice.stop();
      dictationRef.current = null;
      document.removeEventListener("visibilitychange", stopWhenHidden);
      window.removeEventListener("pagehide", stopOnExit);
    };
  }, [open, pathname]);

  function closeCopilot() {
    dictationRef.current?.stop();
    setOpen(false);
  }

  async function resolveOne(clean: string): Promise<RoutedAnswer> {
    if (!isVibpeContextualRequest(clean)) {
      const governance = await askVibpeGovernanceCopilot({ data: { question: clean } });
      if (governance.handled) {
        return {
          text: governance.answer,
          meta: "dataMode" in governance && governance.dataMode === "degraded" ? "Governed source unavailable · conclusion withheld" : "Governed VIBPE control state · live read-only sources",
        };
      }

      const operational = await askVibpeOperationalStatus({ data: { question: clean } });
      if (operational.handled) {
        return {
          text: operational.answer,
          meta: "Governed operational status · live read-only sources",
        };
      }

      const traceability = await askTraceabilityCopilot({ data: { question: clean } });
      if (traceability.handled) {
        return {
          text: traceability.answer,
          meta: "Governed traceability search · read-only · RBAC filtered",
          traceabilityQuery: traceability.query,
        };
      }

    }

    const response = await askIbpeCopilot({ data: { question: clean, scenario: scenario ?? undefined } });
    const responseText = response.ok ? response.answer ?? "No analysis returned." : response.error ?? `${VIBPE_COPILOT_NAME} is unavailable.`;
    const supplementaryEvidence: string[] = [];
    let advancedPacketId: string | null = null;
    if (response.ok && response.lineage && !response.scenarioId) {
      try {
        const advanced = await getAdvancedPlanningVibpeEvidence({
          data: { parentIbpeRunId: response.lineage.governedRunId, question: clean },
        });
        if (advanced.handled && advanced.text) {
          supplementaryEvidence.push(advanced.text);
          advancedPacketId = advanced.packetId;
        }
      } catch {
        // Advanced-planning evidence is supplementary. Existing governed VIBPE
        // remains available if the derived packet has not been deployed yet.
      }
    }

    return {
      text: responseText,
      meta: response.lineage
        ? `Governed R${response.lineage.approvedPlanRevision} · ${response.lineage.inputHash.slice(0, 8)}${response.scenarioId ? ` · scenario ${response.scenarioId}` : ""}${advancedPacketId ? " · advanced evidence linked" : ""}`
        : undefined,
      knowledgeEvidence: response.knowledgeEvidence,
      diagnostics: response.diagnostics,
      supplementaryEvidence,
      methodNote: response.methodNote,
      evidenceAssessment: response.evidenceAssessment,
    };
  }

  async function ask(text = question) {
    const clean = text.trim();
    if (!clean || busy || requestActive.current) return;
    requestActive.current = true;
    dictationRef.current?.stop();
    const userMessage: Message = { id: crypto.randomUUID(), role: "user", text: clean };
    setMessages((current) => [...current, userMessage]);
    setQuestion("");
    setBusy(true);
    try {
      const batch = numberedQuestions(clean);
      if (batch.length > 1) {
        const sections: string[] = [];
        for (const item of batch) {
          try {
            const routed = await resolveOne(item.question);
            sections.push(`${item.number}. ${item.question}\n${routed.text}`);
          } catch (error) {
            sections.push(`${item.number}. ${item.question}\nUnable to resolve this question: ${error instanceof Error ? error.message : "request failed"}.`);
          }
        }

        const synthesisInstruction = batchSynthesisInstruction(clean);
        if (synthesisInstruction) {
          try {
            const synthesis = await resolveOne(`Founder operating review synthesis. ${synthesisInstruction}`);
            sections.push(`Overall assessment\n${synthesis.text}`);
          } catch (error) {
            sections.push(`Overall assessment\nUnable to resolve the requested synthesis: ${error instanceof Error ? error.message : "request failed"}.`);
          }
        }

        setMessages((current) => [
          ...current,
          {
            id: crypto.randomUUID(),
            role: "assistant",
            text: sections.join("\n\n"),
            question: clean,
            meta: `Independent multi-intent review · ${batch.length} questions routed separately${synthesisInstruction ? " · overall synthesis included" : ""}`,
          },
        ]);
        return;
      }

      const routed = await resolveOne(clean);
      setMessages((current) => [
        ...current,
        {
          id: crypto.randomUUID(),
          role: "assistant",
          text: routed.text,
          question: clean,
          meta: routed.meta,
          traceabilityQuery: routed.traceabilityQuery,
          knowledgeEvidence: routed.knowledgeEvidence,
          diagnostics: routed.diagnostics,
          supplementaryEvidence: routed.supplementaryEvidence,
          methodNote: routed.methodNote,
          evidenceAssessment: routed.evidenceAssessment,
        },
      ]);
    } catch (error) {
      setMessages((current) => [
        ...current,
        {
          id: crypto.randomUUID(),
          role: "assistant",
          text: error instanceof Error ? error.message : `${VIBPE_COPILOT_NAME} request failed.`,
          question: clean,
        },
      ]);
    } finally {
      requestActive.current = false;
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="fixed bottom-4 right-5 z-40 flex min-h-10 items-center gap-2 rounded-full border border-accent/35 bg-bg/95 px-3.5 py-2 text-xs font-semibold text-fg shadow-xl backdrop-blur-xl transition hover:border-accent hover:bg-surface print:hidden"
        aria-label={`Open ${VIBPE_COPILOT_NAME}`}
      >
        <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent/12 text-accent"><BrainCircuit className="size-4" /></span>
        <span className="hidden sm:inline">{VIBPE_COPILOT_NAME}</span>
        {scenario ? <span className="size-2 rounded-full bg-green" title={`Scenario context: ${scenario.label}`} /> : null}
      </button>

      {open ? (
        <div className="fixed inset-0 z-50 flex justify-end bg-bg/55 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label={VIBPE_COPILOT_NAME}>
          <button type="button" aria-label={`Close ${VIBPE_COPILOT_NAME}`} className="absolute inset-0 cursor-default" onClick={closeCopilot} />
          <aside className="relative z-10 flex h-full w-full max-w-xl flex-col border-l border-border bg-bg shadow-2xl">
            <header className="border-b border-border bg-surface/55 px-5 py-4">
              <div className="flex items-start justify-between gap-4">
                <div className="flex min-w-0 items-start gap-3">
                  <span className="mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-xl border border-accent/25 bg-accent/10 text-accent"><Bot className="size-5" /></span>
                  <div className="min-w-0">
                    <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-green">VYNDI Intelligence</p>
                    <h2 className="font-display text-xl font-semibold text-fg">{VIBPE_COPILOT_NAME}</h2>
                    <p className="mt-1 text-xs leading-5 text-muted">{workspace} · Read-only advice, verified sources where available.</p>
                  </div>
                </div>
                <button type="button" onClick={closeCopilot} className="flex size-11 items-center justify-center rounded-lg border border-border text-muted transition hover:border-accent/50 hover:text-fg" aria-label="Close"><X className="size-4" /></button>
              </div>
              <div className="mt-3 flex flex-wrap gap-2 text-[10px] uppercase tracking-wider">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-bg/60 px-2.5 py-1 text-muted"><ShieldCheck className="size-3 text-green" /> Advisory only</span>
                {scenario ? <span className="inline-flex items-center gap-1.5 rounded-full border border-accent/30 bg-accent/8 px-2.5 py-1 text-accent"><Sparkles className="size-3" /> {scenario.label}</span> : <span className="rounded-full border border-border bg-bg/60 px-2.5 py-1 text-muted">Governed baseline</span>}
              </div>
            </header>

            <div className="flex-1 overflow-y-auto px-5 py-5">
              {messages.length === 0 ? (
                <div className="space-y-5">
                  <div className="rounded-xl border border-border bg-surface/35 p-4">
                    <p className="font-medium text-fg">Ask about the business or find a related record.</p>
                    <p className="mt-2 text-sm leading-6 text-muted">Ask about cash, demand, procurement, capacity, ERP optimization, finance controls or the current VEDM engineering configuration. Vernacular traceability supports ordinary shorthand and mixed Tamil-English wording. VIBPE can also use commit-pinned Vāyú repository evidence to trace an Order, Job Card, Traveller/serial, MR, PO, GRN, Quality Release, Dispatch or Invoice. Partial identifiers are accepted.</p>
                  </div>
                  <details className="rounded-xl border border-border p-3">
                    <summary className="cursor-pointer text-sm font-medium text-muted">Useful questions</summary>
                    <div className="mt-3 grid gap-2">
                      {suggestions.map((item) => (
                        <button key={item} type="button" onClick={() => void ask(item)} className="flex min-h-11 items-center justify-between gap-3 rounded-lg border border-border bg-surface/25 px-3 py-2.5 text-left text-sm text-muted transition hover:border-accent/40 hover:text-fg">
                          <span>{item}</span><ChevronRight className="size-4 shrink-0 text-accent" />
                        </button>
                      ))}
                    </div>
                  </details>
                </div>
              ) : (
                <div className="space-y-4">
                  {messages.map((message) => (
                    <article key={message.id} className={message.role === "user" ? "ml-8 rounded-xl border border-accent/25 bg-accent/8 p-4" : "mr-4 rounded-xl border border-border bg-surface/35 p-4"}>
                      <p className="mb-2 text-[10px] font-semibold uppercase tracking-[0.15em] text-green">{message.role === "user" ? "You" : VIBPE_COPILOT_NAME}</p>
                      <div className="whitespace-pre-wrap text-sm leading-6 text-fg">{message.text}</div>
                      {message.role === "assistant" && (
                        message.knowledgeEvidence?.length ||
                        message.supplementaryEvidence?.length ||
                        message.diagnostics?.length ||
                        message.methodNote ||
                        message.evidenceAssessment
                      ) ? (
                        <details className="mt-3 rounded-xl border border-border bg-bg/40">
                          <summary className="cursor-pointer select-none px-3 py-2.5 text-xs font-semibold text-muted hover:text-fg">
                            Evidence & diagnostics
                          </summary>
                          <div className="grid gap-3 border-t border-border px-3 py-3">
                            {message.methodNote ? <p className="text-xs leading-5 text-muted">{message.methodNote}</p> : null}
                            {message.evidenceAssessment ? <p className="text-xs leading-5 text-muted">{message.evidenceAssessment}</p> : null}
                            {message.diagnostics?.length ? (
                              <div className="grid gap-1.5">
                                {message.diagnostics.map((item) => (
                                  <p key={item} className="text-[11px] leading-5 text-subtle">{item}</p>
                                ))}
                              </div>
                            ) : null}
                            {message.supplementaryEvidence?.map((item, index) => (
                              <div key={`supplementary-${index}`} className="whitespace-pre-wrap rounded-lg border border-border bg-surface/30 p-3 text-xs leading-5 text-muted">
                                {item}
                              </div>
                            ))}
                            {message.knowledgeEvidence?.length ? (
                              <div className="grid gap-2">
                                <p className="text-[10px] font-semibold uppercase tracking-[0.15em] text-green">Governed knowledge evidence</p>
                                {message.knowledgeEvidence.map((evidence) => (
                                  <div key={`${evidence.documentId}-${evidence.sourceLocator ?? evidence.claimText}`} className="rounded-lg border border-border bg-bg/55 p-3">
                                    <div className="flex items-start justify-between gap-3">
                                      <div className="min-w-0">
                                        <p className="truncate text-xs font-semibold text-fg">{evidence.title}</p>
                                        <p className="mt-1 text-[10px] text-subtle">
                                          {evidence.sourceRevision ? `${evidence.sourceRevision} · ` : ""}{evidence.authority} · {evidence.knowledgeTier ?? evidence.sourceKind} · {evidence.reviewDate ?? "undated"}
                                        </p>
                                      </div>
                                      {evidence.externalUrl ? (
                                        <a href={evidence.externalUrl} target="_blank" rel="noreferrer" className="inline-flex shrink-0 items-center gap-1 rounded-md border border-accent/35 px-2 py-1 text-[10px] font-semibold text-accent hover:bg-accent/10">
                                          Open source <ExternalLink className="size-3" />
                                        </a>
                                      ) : null}
                                    </div>
                                    <p className="mt-2 text-xs leading-5 text-muted">{evidence.claimText}</p>
                                    {evidence.sourceRepository && evidence.sourceCommit ? (
                                      <p className="mt-2 break-all text-[10px] font-medium text-subtle">
                                        {evidence.sourceRepository}@{evidence.sourceCommit.slice(0, 12)}
                                      </p>
                                    ) : null}
                                    {evidence.sourcePath ? <p className="mt-1 break-all text-[10px] text-subtle">{evidence.sourcePath}</p> : null}
                                  </div>
                                ))}
                              </div>
                            ) : null}
                          </div>
                        </details>
                      ) : null}
                      {message.role === "assistant" ? (
                        <div className="mt-3 flex flex-wrap gap-2 border-t border-border/70 pt-3">
                          <button type="button" onClick={() => printAssistantResult(message, workspace)} className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-xs font-semibold text-muted transition hover:border-accent/40 hover:text-fg" aria-label="Print VIBPE result"><Printer className="size-3.5" /> Print Result</button>
                          {message.traceabilityQuery ? <button type="button" onClick={() => window.dispatchEvent(new CustomEvent("vyndi:traceability-search", { detail: { query: message.traceabilityQuery } }))} className="inline-flex items-center gap-2 rounded-lg border border-accent/40 px-3 py-2 text-xs font-semibold text-accent hover:bg-accent/10"><FileSearch className="size-3.5" /> Open Traceability & Print</button> : null}
                        </div>
                      ) : null}
                      {message.meta ? <p className="mt-3 text-[10px] text-subtle">{message.meta}</p> : null}
                    </article>
                  ))}
                  {busy ? <div className="mr-4 rounded-xl border border-border bg-surface/35 p-4 text-sm text-muted">Resolving governed control state, cross-repository evidence, operational status, traceability or analysing the IBPE packet…</div> : null}
                  <div ref={endRef} />
                </div>
              )}
            </div>

            <footer className="border-t border-border bg-surface/45 p-4">
              {scenario ? (
                <div className="mb-3 flex items-center justify-between rounded-lg border border-accent/25 bg-accent/8 px-3 py-2 text-xs">
                  <span className="text-muted">Scenario context: <strong className="text-fg">{scenario.label}</strong></span>
                  <button type="button" onClick={() => setScenario(null)} className="text-accent hover:text-fg">Use baseline</button>
                </div>
              ) : null}
              <form className="flex flex-col gap-2" onSubmit={(event) => { event.preventDefault(); void ask(); }}>
                <textarea
                  value={question}
                  onChange={(event) => setQuestion(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      void ask();
                    }
                  }}
                  rows={2}
                  maxLength={8000}
                  aria-label={`Message ${VIBPE_COPILOT_NAME}`}
                  placeholder={`Ask ${VIBPE_COPILOT_NAME}…`}
                  className="min-h-12 flex-1 resize-none rounded-xl border border-border bg-bg px-3 py-2.5 text-sm text-fg outline-none transition placeholder:text-subtle focus:border-accent/60"
                />
                <div className="flex items-center justify-end gap-2">
                  {dictationSupported ? <button type="button" disabled={busy} aria-label="Dictate question locally" aria-pressed={dictationState === "listening" || dictationState === "checking"} title="On-device dictation fills the draft; review before sending" onClick={() => {
                    if (dictationState === "listening" || dictationState === "checking") dictationRef.current?.stop();
                    else void dictationRef.current?.start();
                  }} className="flex size-11 items-center justify-center rounded-xl border border-border text-muted hover:text-fg focus-visible:outline focus-visible:outline-accent disabled:opacity-40">
                    {dictationState === "listening" ? <MicOff className="size-5" /> : <Mic className="size-5" />}
                  </button> : null}
                  <button type="submit" disabled={busy || !question.trim()} className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-accent text-bg transition hover:opacity-90 focus-visible:outline focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-40" aria-label={`Ask ${VIBPE_COPILOT_NAME}`}><Send className="size-4" /></button>
                </div>
              </form>
              {dictationState !== "idle" ? <p role="status" className="mt-2 text-xs text-muted">{dictationState === "checking" ? "Checking on-device speech…" : dictationState === "listening" ? "Listening locally. Review your draft before sending." : "Local speech unavailable. Type your question instead."}</p> : null}
              <p className="mt-2 text-[10px] leading-4 text-subtle">Read-only governance, commit-pinned repository knowledge, operational status and traceability can be queried here; numbered multi-question reviews are routed one question at a time. Authorised transaction and engineering-release workspaces remain the only places to approve or execute controlled actions.</p>
            </footer>
          </aside>
        </div>
      ) : null}
    </>
  );
}

