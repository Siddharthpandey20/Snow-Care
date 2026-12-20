import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../i18n";
import { ageMinutesText, ageText, km } from "../lib/format";
import { discardable, retargetable, visibleReports } from "../lib/offline";
import { reportState, STATE_TONE, type ReportState } from "../lib/reportState";
import { roadChoices, roadsNear } from "../lib/roads";
import { roadsToCheck } from "../lib/roadsToCheck";
import type { Key } from "../i18n/messages";

const CHECK_LIMIT = 8;
import type { ObservationInput } from "../lib/useFieldQueue";
import { HAZARDS, type Hazard } from "../lib/types";
import type { DepthRange, LocalObservation, MachinePassable, RoadCondition, Scenario, SegmentCondition, SessionView } from "../lib/types";

const CONDITIONS: RoadCondition[] = ["blocked", "partially_passable", "passable", "unknown"];
const DEPTHS: DepthRange[] = ["0-15", "15-30", "30-60", "60-100", "100+"];

interface Props {
  scenario: Scenario;
  segmentId: string | null;
  /** Changes on every road pick (map, list), even of the same road again. */
  pick?: number;
  online: boolean;
  reporter: string;
  records: LocalObservation[];
  counts: { pending: number; failed: number; synced: number };
  syncing: boolean;
  lastSync: { at: string; synced: number; failed: number; networkError: boolean } | null;
  onSave: (input: ObservationInput) => Promise<unknown>;
  onSync: () => void;
  onClose?: () => void;
  sessionId: string | null;
  onResend: (records: LocalObservation[]) => Promise<number>;
  /** Delete a report saved by mistake; refused unless it was never sent. */
  onDiscard?: (id: string) => Promise<boolean>;
  /** The field link was refused (expired or withdrawn): unsent reports stay on the phone. */
  linkRefused?: boolean;
  /** The control room's condition summary per road, to show whether a received report still needs a decision. */
  conditions?: Record<string, SegmentCondition>;
  /** "panel" sits beside the console map; "page" is the full-width phone layout of field mode. */
  variant?: "panel" | "page";
}


/** A step number before each question on the phone, so a first-time user sees how short the form is. */
function Step({ n, on }: { n: number; on: boolean }) {
  if (!on) return null;
  return <span aria-hidden className="mr-2 inline-flex h-5 w-5 items-center justify-center bg-ink align-[1px] text-[11px] font-bold text-white">{n}</span>;
}

/** One-tap choice tiles (radio buttons): easier than a drop-down with gloves on and a small screen. */
function Choice({ legend, name, value, onChange, options, cols, tall }: {
  legend: React.ReactNode; name: string; value: string; onChange: (v: string) => void; options: [string, string][]; cols: string; tall: boolean;
}) {
  return (
    <fieldset>
      <legend className="field-label">{legend}</legend>
      <div className={`mt-1 grid gap-1.5 ${cols}`}>
        {options.map(([v, label]) => (
          <label key={v || "none"} className={`flex cursor-pointer has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-info items-center justify-center rounded-[2px] border px-1.5 text-center leading-tight ${tall ? "min-h-12 text-[15px]" : "min-h-8 text-[12.5px]"} ${value === v ? "border-ink bg-ink font-semibold text-white" : "border-line-strong bg-white text-ink"}`}>
            <input type="radio" name={name} value={v} checked={value === v} onChange={() => onChange(v)} className="sr-only" />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** The same line styles as the map legend, so a crew's report reads like the map it will change. */
const COND_STYLE: Record<string, [string, string | undefined]> = {
  blocked: ["#B42318", "3 2"],
  partially_passable: ["#A16207", "6 3"],
  passable: ["#15803D", undefined],
  unknown: ["#6D28D9", "1 3"],
};

type StepMark = "done" | "now" | "todo" | "fail";

/**
 * What the phone shows right after a report is saved: one large status that follows the report from
 * "saved on this phone" to "the control room has it" (or why not), then a clear choice of what to do next.
 * Sending and receipt are one event here: the phone counts a report as sent only when the server confirms it.
 */
function Receipt({ r, state, road, retrying, onAnother, onAgain }: {
  r: LocalObservation; state: ReportState; road: string; retrying: boolean; onAnother: () => void; onAgain: () => void;
}) {
  const { t, tk } = useI18n();
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    head.current?.scrollIntoView({ block: "center" });
    head.current?.focus({ preventScroll: true });
  }, []);
  const arrived = state === "received" || state === "review" || state === "decided";
  const steps: [string, StepMark, string?][] = [
    [t("rcpt.s1"), "done"],
    [t("rcpt.s2"),
      arrived || state === "not_accepted" ? "done" : state === "link_refused" ? "fail" : state === "on_phone" ? "todo" : "now",
      state === "on_phone" ? t("rcpt.waitSignal") : state === "waiting" ? (retrying ? t("rcpt.retrying") : t("rcpt.next")) : state === "sending" ? t("rs.sending")
        : state === "link_refused" ? t("rcpt.notSent") : undefined],
    [t("rcpt.s3"), arrived ? "done" : state === "not_accepted" ? "fail" : "todo", state === "not_accepted" ? t("rcpt.refused") : undefined],
  ];
  const tone = STATE_TONE[state];
  const help = state === "not_accepted"
    ? `${r.failure_code ? tk(`error.${r.failure_code}`, r.last_error ?? "") : (r.last_error ?? "")} ${t("rs.not_acceptedHelp")}`.trim()
    : state === "received" ? t("rcpt.receivedHelp")
      : state === "decided" ? t("rcpt.decidedHelp")
        : state === "waiting" && retrying ? t("rs.waitingRetryHelp")
          : t(`rs.${state}Help` as Key);
  const icon = arrived ? "✓" : tone === "critical" ? "!" : "…";
  const iconCls = arrived ? "bg-ok text-white" : tone === "critical" ? "bg-critical text-white" : "bg-warn-soft text-warn border-2 border-warn-line";
  return (
    <div className="p-4" data-testid="receipt" data-state={state}>
      <div role="status" aria-live="polite" className="flex items-start gap-3">
        <span aria-hidden className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[22px] font-bold ${iconCls}`}>{icon}</span>
        <div className="min-w-0">
          <h3 ref={head} tabIndex={-1} className="text-[19px] font-semibold leading-snug outline-none" data-testid="receipt-title">{t(`rs.${state}`)}</h3>
          <p className="mt-0.5 text-[14px] text-ink">
            <span className="seg font-medium">{r.segment_id}</span> {road} · <strong>{tk(`cond.${r.condition}`, r.condition)}</strong>
            {r.hazards?.length ? ` · ${r.hazards.map((h) => t(`hazard.${h}`)).join(", ")}` : ""}
          </p>
        </div>
      </div>
      <ol className="mt-4 grid grid-cols-3 gap-1.5" aria-label={t("field.fromDevice")} data-testid="receipt-steps">
        {steps.map(([label, mark, sub], i) => (
          <li key={i} data-mark={mark} className={`border-t-4 pt-1.5 text-[13px] leading-tight ${mark === "done" ? "border-ok text-ink" : mark === "now" ? "border-warn-line text-ink" : mark === "fail" ? "border-critical text-critical" : "border-line text-muted"}`}>
            <span className="font-semibold">{mark === "done" ? "✓ " : mark === "fail" ? "✕ " : ""}{label}</span>
            {sub && <span className="block text-xs">{sub}</span>}
          </li>
        ))}
      </ol>
      {help && <p className={`mt-3 text-[14px] leading-relaxed ${tone === "critical" ? "text-critical" : "text-muted"}`}>{help}</p>}
      <div className="mt-4 flex flex-col gap-2 sm:flex-row">
        <button type="button" onClick={onAnother} className="btn btn-dark min-h-12 flex-1 text-[15px]" data-testid="report-another">{t("rcpt.another")}</button>
        <button type="button" onClick={onAgain} className="btn btn-secondary min-h-12 text-[15px]">{t("rcpt.again")}</button>
      </div>
    </div>
  );
}

export default function FieldReport(p: Props) {
  const { t, tk, tn } = useI18n();
  const page = p.variant === "page";
  const [segment, setSegment] = useState(p.segmentId ?? "");
  const [condition, setCondition] = useState<RoadCondition | "">("");
  const [depth, setDepth] = useState<DepthRange | "">("");
  const [machine, setMachine] = useState<MachinePassable>("unknown");
  const [note, setNote] = useState("");
  const [hazards, setHazards] = useState<Hazard[]>([]);
  const [asking, setAsking] = useState<string | null>(null);
  const [discarded, setDiscarded] = useState(false);
  /** On the phone, the report just saved replaces the form until the worker chooses what to do next. */
  const [receipt, setReceipt] = useState<string | null>(null);
  /** A double tap on Save must not file the same observation twice (each save gets a new id). */
  const saving = useRef(false);
  // Released only once the cleared form is on screen, so a late second tap cannot reuse the old answers.
  useEffect(() => { if (condition === "") saving.current = false; }, [condition]);
  const [, tick] = useState(0);
  const ref = useRef<HTMLElement>(null);
  const choices = useMemo(() => roadChoices(p.scenario), [p.scenario]);
  const [near, setNear] = useState<{ id: string; m: number }[] | "locating" | "failed" | null>(null);

  /** The phone's position is used once, on the phone, to sort roads; it is never sent or stored. */
  const findNear = () => {
    if (!("geolocation" in navigator)) { setNear("failed"); return; }
    setNear("locating");
    navigator.geolocation.getCurrentPosition(
      (pos) => setNear(roadsNear([pos.coords.longitude, pos.coords.latitude], p.scenario, 5).map((x) => ({ id: x.segment.id, m: x.m }))),
      () => setNear("failed"),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 },
    );
  };
  // In a grouped list the group heading already names the place; elsewhere the place is added to the road.
  const choiceLabel = (c: (typeof choices)[number], grouped = false) =>
    `${c.id} · ${c.name}${c.near && !grouped ? ` · ${t("field.near", { place: c.near })}` : ""}`;

  // In the console the form opens below the map on a phone: bring it into view and focus it.
  useEffect(() => {
    if (page) return;
    ref.current?.scrollIntoView({ block: "start", behavior: "smooth" });
    ref.current?.querySelector<HTMLSelectElement>("select")?.focus({ preventScroll: true });
  }, [page]);

  useEffect(() => {
    if (p.segmentId) { setSegment(p.segmentId); setReceipt(null); }
  }, [p.segmentId, p.pick]);
  useEffect(() => {
    const id = setInterval(() => tick((x) => x + 1), 30_000); // keep ages current
    return () => clearInterval(id);
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!segment || !condition || saving.current) return;
    saving.current = true;
    let saved: unknown;
    try {
      saved = await p.onSave({ segment_id: segment, condition, snow_depth_range: depth || null, machine_passable: machine, note: note || null, hazards });
    } catch (err) {
      saving.current = false;
      throw err;
    }
    if (page && saved && typeof saved === "object" && "id" in saved) setReceipt(String((saved as { id: string }).id));
    setCondition("");
    setDepth("");
    setMachine("unknown");
    setNote("");
    setHazards([]);
  };

  const mine = visibleReports(p.records, page ? 10 : 6);
  const rctx = { online: p.online, syncing: p.syncing, linkRefused: !!p.linkRefused, conditions: p.conditions };
  const states = p.records.map((r) => reportState(r, rctx));
  const n = (...k: ReportState[]) => states.filter((x) => k.includes(x)).length;
  const summary: [string, "ok" | "info" | "warn" | "critical"] =
    n("link_refused") ? [tn("rs.sumLink", n("link_refused")), "critical"]
      : n("on_phone") ? [tn("rs.sumPhone", n("on_phone")), "warn"]
        : n("waiting", "sending") ? [tn("rs.sumWaiting", n("waiting", "sending")), "info"]
          : states.length ? [tn("rs.sumDone", n("received", "review", "decided")), "ok"]
            : [t("rs.sumNone"), "info"];
  const orphaned = retargetable(p.records, p.sessionId, new Set(p.scenario.segments.map((s) => s.id)));
  const segName = (id: string) => p.scenario.segments.find((s) => s.id === id)?.name ?? "";
  const big = page ? "min-h-11 text-[15px]" : "";
  // The last send got no answer although the phone is online: say so, instead of "in a moment".
  const retrying = !!p.lastSync?.networkError && p.online && !p.syncing;
  const shownReceipt = receipt ? p.records.find((r) => r.id === receipt) ?? null : null;

  return (
    <section ref={ref} aria-labelledby="field-h" className="panel scroll-mt-2">
      <div className="panel-head">
        <h2 id="field-h" className="h-section">{t("field.title")}</h2>
        {p.onClose && <button onClick={p.onClose} aria-label={t("field.close")} className="btn btn-ghost btn-sm min-h-0 px-1.5 py-0.5">×</button>}
      </div>
      <div className={`flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-subtle px-4 py-2 text-xs ${page ? `border-l-4 ${p.online ? "border-l-ok" : "border-l-warn-line"} text-[13px]` : ""}`}>
        <span data-testid="connection" className={`tag ${p.online ? "tag-ok" : "tag-warn"}`}>{p.online ? t("common.online") : t("common.offline")}</span>
        {/* Counts only once this phone has reports: "0 pending 0 sent" on a first visit is noise. */}
        {p.records.length > 0 && <>
          <span data-testid="pending-count">{tn("app.pendingCount", p.counts.pending)}</span>
          {p.counts.failed > 0 && <span className="text-critical">{t("field.refusedCount", { n: p.counts.failed })}</span>}
          <span className="text-muted">{t("field.sentCount", { n: p.counts.synced })}</span>
        </>}
        <span className="ml-auto text-muted" title={t("field.reporterTitle")}>{t("field.reporter")} <span className="seg">{p.reporter || "…"}</span></span>
      </div>

      {p.records.length > 0 && !(shownReceipt && p.records.length === 1) && (
        <p role="status" data-testid="report-summary" data-tone={summary[1]}
          className={`note mx-4 mt-3 text-[14px] ${summary[1] === "critical" ? "note-critical" : summary[1] === "warn" ? "note-warn" : summary[1] === "ok" ? "note-ok" : "note-info"}`}>
          {summary[0]}
        </p>
      )}

      {shownReceipt ? (
        <Receipt r={shownReceipt} state={reportState(shownReceipt, rctx)} road={segName(shownReceipt.segment_id)} retrying={retrying}
          onAnother={() => { setReceipt(null); setSegment(""); ref.current?.scrollIntoView({ block: "start" }); }}
          onAgain={() => { setSegment(shownReceipt.segment_id); setReceipt(null); }} />
      ) : (
      <form onSubmit={submit} className="space-y-3 p-4 text-[13px]">
        <label className="field-label">
          <Step n={1} on={page} />{t("common.segment")}
          <select aria-label={t("common.segment")} required value={segment} onChange={(e) => setSegment(e.target.value)} className={`field mt-1 ${big}`}>
            <option value="">{t("field.choose")}</option>
            {choices.some((c) => c.group)
              ? [...new Set(choices.map((c) => c.group))].map((g) => (
                <optgroup key={g ?? ""} label={t("field.near", { place: g ?? "" })}>
                  {choices.filter((c) => c.group === g).map((c) => <option key={c.id} value={c.id}>{choiceLabel(c, true)}</option>)}
                </optgroup>
              ))
              : choices.map((c) => <option key={c.id} value={c.id}>{choiceLabel(c)}</option>)}
          </select>
        </label>
        {page && (
          <div data-testid="near-me">
            <button type="button" onClick={findNear} disabled={near === "locating"} className="btn btn-secondary min-h-11 w-full text-[15px]">
              {near === "locating" ? t("field.locating") : t("field.nearMe")}
            </button>
            {near === "failed" && <p className="mt-1 text-xs text-critical">{t("field.noLocation")}</p>}
            {Array.isArray(near) && (
              <ul className="mt-1.5 divide-y divide-line border border-line" aria-label={t("field.nearMe")}>
                {near.map((x) => {
                  const c = choices.find((y) => y.id === x.id);
                  return (
                    <li key={x.id}>
                      <button type="button" onClick={() => setSegment(x.id)} aria-pressed={segment === x.id}
                        className={`flex min-h-12 w-full items-center gap-2 px-3 py-2 text-left text-[14px] ${segment === x.id ? "bg-subtle font-semibold" : "bg-white"}`}>
                        <span className="flex-1">{c ? choiceLabel(c) : x.id}</span>
                        <span className="seg text-muted">{t("field.away", { d: km(x.m) })}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            <p className="mt-1 text-xs text-muted">{t("field.nearMeHelp")}</p>
          </div>
        )}
        <fieldset>
          <legend className="field-label"><Step n={2} on={page} />{t("field.condition")}</legend>
          <div className="mt-1 grid grid-cols-2 gap-1.5">
            {CONDITIONS.map((v) => (
              <label key={v} className={`flex cursor-pointer items-center gap-2 rounded-[2px] border px-2.5 py-2 ${page ? "min-h-14 text-[15px]" : ""} ${condition === v ? "border-ink bg-subtle font-semibold shadow-[inset_0_0_0_1px_#12171e]" : "border-line-strong bg-white"}`}>
                <input type="radio" name="condition" value={v} checked={condition === v} onChange={() => setCondition(v)} required className="accent-[#12171e]" aria-label={t(`cond.${v}`)} />
                <span className="flex-1">{t(`cond.${v}`)}</span>
                <svg width="22" height="8" aria-hidden className="shrink-0"><line x1="1" y1="4" x2="21" y2="4" stroke={COND_STYLE[v][0]} strokeWidth="3.5" strokeDasharray={COND_STYLE[v][1]} /></svg>
              </label>
            ))}
          </div>
        </fieldset>
        <Choice legend={<><Step n={3} on={page} />{t("field.depth")}</>} name="depth" value={depth} onChange={(v) => setDepth(v as DepthRange | "")}
          cols={page ? "grid-cols-3" : "grid-cols-6"} tall={page}
          options={[["", t("field.notEstimated")], ...DEPTHS.map((d): [string, string] => [d, `${d.replace("-", "–")} cm`])]} />
        <Choice legend={<><Step n={4} on={page} />{t("field.machinePass")}</>} name="machine" value={machine} onChange={(v) => setMachine(v as MachinePassable)}
          cols="grid-cols-3" tall={page}
          options={[["yes", t("common.yes")], ["no", t("common.no")], ["unknown", t("common.dontKnow")]]} />
        <fieldset>
          <legend className="field-label"><Step n={5} on={page} />{t("field.hazards")}</legend>
          <div className="mt-1 flex flex-wrap gap-2" data-testid="hazards">
            {HAZARDS.map((h) => {
              const on = hazards.includes(h);
              return (
                <button key={h} type="button" aria-pressed={on} onClick={() => setHazards((xs) => (on ? xs.filter((x) => x !== h) : [...xs, h]))}
                  className={`btn btn-sm ${page ? "min-h-11 px-3 text-[14px]" : ""} ${on ? "btn-dark" : "btn-secondary"}`}>
                  {on && <span aria-hidden>✓ </span>}{t(`hazard.${h}`)}
                </button>
              );
            })}
          </div>
        </fieldset>
        <label className="field-label">
          <Step n={6} on={page} />{t("field.note")}
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder={t("field.notePlaceholder")} className={`field mt-1 ${big}`} />
        </label>
        <div className={`flex flex-wrap items-center gap-2 ${page ? "sticky bottom-0 z-10 -mx-4 -mb-4 border-t border-line bg-white px-4 py-3" : ""}`}>
          {(!segment || !condition) && (
            <p className="w-full text-[13px] text-muted" data-testid="save-hint">{!segment ? t("field.needRoad") : t("field.needCondition")}</p>
          )}
          <button disabled={!segment || !condition} className={`btn btn-dark ${page ? "min-h-12 flex-1 text-[15px]" : ""}`}>{t("field.save")}</button>
          {/* Offered only when it can do something: online with reports waiting (sending is automatic anyway). */}
          {p.online && !p.linkRefused && (p.counts.pending > 0 || p.syncing) && (
            <button type="button" onClick={p.onSync} disabled={p.syncing} className={`btn btn-secondary ${page ? "min-h-12" : ""}`}>
              {p.syncing ? t("field.sending") : t("field.sendNow")}
            </button>
          )}
        </div>
      </form>
      )}

      {orphaned.length > 0 && (
        <div role="alert" className="note note-critical mx-4 mb-3">
          {tn("field.orphaned", orphaned.length)}
          <button type="button" disabled={!p.online} onClick={() => void p.onResend(orphaned)} className="btn btn-secondary btn-sm ml-2">{t("field.resend")}</button>
          <span className="mt-1 block text-xs">{t("field.resendNote")}</span>
        </div>
      )}

      <p role="status" className="px-4 pb-2 text-xs text-muted empty:hidden" data-testid="discarded">{discarded ? t("field.discarded") : ""}</p>
      {mine.length > 0 && (
        <div className="border-t border-line px-4 py-3">
          <h3 className="eyebrow mb-1.5">{t("field.fromDevice")}</h3>
          <ul className="divide-y divide-line text-xs" aria-label={t("field.fromDevice")}>
            {mine.map((r) => (
              <li key={r.id} data-testid="local-report" data-sync={r.sync_state} className="flex flex-wrap items-center gap-x-2 py-1.5">
                <span className="seg font-medium">{r.segment_id}</span>
                <span className="text-muted">{segName(r.segment_id)}</span>
                <span>{tk(`cond.${r.condition}`, r.condition)}</span>
                {r.hazards?.map((h) => <span key={h} className="tag tag-warn">{t(`hazard.${h}`)}</span>)}
                <span className="text-muted">{ageText(r.observed_at)}</span>
                {(() => {
                  const st = reportState(r, rctx);
                  const help = st === "not_accepted"
                    ? `${r.failure_code ? tk(`error.${r.failure_code}`, r.last_error ?? "") : (r.last_error ?? "")} ${t("rs.not_acceptedHelp")}`.trim()
                    : st === "waiting" && retrying ? t("rs.waitingRetryHelp")
                      : st === "on_phone" || st === "waiting" || st === "link_refused" || st === "review" ? t(`rs.${st}Help`) : null;
                  return (
                    <>
                      <span data-testid="report-state" data-state={st} className={`tag ml-auto tag-${STATE_TONE[st]}`}>{t(`rs.${st}`)}</span>
                      {help && <span className={`w-full ${st === "not_accepted" || st === "link_refused" ? "text-critical" : "text-muted"}`}>{help}</span>}
                      {p.onDiscard && discardable(r) && !p.syncing && (asking === r.id ? (
                        <span role="group" aria-labelledby={`discard-${r.id}`} className="flex w-full flex-wrap items-center gap-2 pt-1" data-testid="discard-confirm">
                          <span id={`discard-${r.id}`} className="w-full text-ink">{t("field.discardAsk")}</span>
                          <button type="button" autoFocus className={`btn btn-secondary btn-sm ${page ? "min-h-10" : ""}`}
                            onClick={() => { setAsking(null); void p.onDiscard?.(r.id).then((ok) => setDiscarded(ok)); }}>{t("field.discardYes")}</button>
                          <button type="button" className={`btn btn-ghost btn-sm ${page ? "min-h-10" : ""}`} onClick={() => setAsking(null)}>{t("field.discardKeep")}</button>
                        </span>
                      ) : (
                        <button type="button" className={`link text-xs ${page ? "min-h-10" : ""}`} aria-label={t("field.discardAria", { id: r.segment_id })}
                          onClick={() => { setDiscarded(false); setAsking(r.id); }} data-testid="discard">{t("field.discard")}</button>
                      ))}
                    </>
                  );
                })()}
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="border-t border-line px-4 py-2.5 text-xs leading-relaxed text-muted">
        {t("field.footer")}
        {p.lastSync && !p.lastSync.networkError && p.lastSync.synced > 0 && ` ${t("field.lastSent", { age: ageText(p.lastSync.at), n: p.lastSync.synced })}`}
        {p.lastSync?.networkError && ` ${t("field.lastFailed", { age: ageText(p.lastSync.at) })}`}
      </p>
    </section>
  );
}

/** The crew's assigned roads first, then the roads where a field report would help most (capped, with "show all"). */
export function RoadsToCheck({ session, onPick, assigned = [], part = "both" }: {
  session: SessionView; onPick: (segmentId: string) => void; assigned?: string[];
  /** The crew's assigned roads go above the report form on a phone; the rest of the list below it. */
  part?: "assigned" | "other" | "both";
}) {
  const { t } = useI18n();
  const [all, setAll] = useState(false);
  const choices = useMemo(() => new Map(roadChoices(session.scenario, Infinity).map((c) => [c.id, c])), [session.scenario]);
  const mine = assigned.filter((id) => choices.has(id));
  const rows = roadsToCheck(session).filter((r) => !mine.includes(r.id));
  const shown = all ? rows : rows.slice(0, CHECK_LIMIT);
  const label = (id: string) => {
    const c = choices.get(id);
    return c ? `${c.name}${c.near ? ` · ${t("field.near", { place: c.near })}` : ""}` : "";
  };
  const statusText = (id: string) => {
    const r = roadsToCheck(session).find((x) => x.id === id);
    return r ? t(`check.${r.reason}`) : t(`status.${session.segment_status[id] ?? "unknown"}` as Key);
  };
  const row = (id: string, why: string, age?: number) => (
    <li key={id} className="flex items-center gap-3 px-4 py-2.5 text-[13px]">
      <div className="min-w-0 flex-1">
        <div><span className="seg font-medium">{id}</span> <span className="text-muted">{label(id)}</span></div>
        {(why || age != null) && <div className="text-xs text-muted">{[why, age != null ? ageMinutesText(age) : ""].filter(Boolean).join(" · ")}</div>}
      </div>
      <button className="btn btn-secondary btn-sm min-h-10" onClick={() => onPick(id)} aria-label={t("check.reportAria", { id })}>{t("check.report")}</button>
    </li>
  );
  return (
    <>
      {mine.length > 0 && part !== "other" && (
        <section aria-labelledby="assigned-h" className="panel border-l-4 border-l-ink" data-testid="assigned-roads">
          <div className="panel-head"><h2 id="assigned-h" className="h-section">{t("check.assigned")}</h2></div>
          <ul className="divide-y divide-line">{mine.map((id) => row(id, statusText(id)))}</ul>
          <p className="border-t border-line px-4 py-2 text-xs text-muted">{t("check.assignedNote")}</p>
        </section>
      )}
      {part !== "assigned" && <section aria-labelledby="check-h" className="panel">
        <div className="panel-head"><h2 id="check-h" className="h-section">{mine.length ? t("check.titleOther") : t("check.title")}</h2></div>
        {rows.length === 0 ? <p className="p-4 text-[13px] text-muted">{t("check.none")}</p> : (
          // Rows come sorted by reason: say each reason once, as a heading over its roads, not on every row.
          <div data-testid="check-groups">
            {[...new Set(shown.map((r) => r.reason))].map((reason) => (
              <div key={reason}>
                <h3 className="border-t border-line bg-subtle px-4 py-1.5 text-xs font-semibold text-ink">{t(`check.${reason}`)}</h3>
                <ul className="divide-y divide-line">{shown.filter((r) => r.reason === reason).map((r) => row(r.id, "", r.age))}</ul>
              </div>
            ))}
          </div>
        )}
        {rows.length > CHECK_LIMIT && (
          <button className="link block px-4 py-2 text-[13px]" onClick={() => setAll((x) => !x)} aria-expanded={all}>
            {all ? t("check.showFewer") : t("check.showAll", { n: rows.length })}
          </button>
        )}
        <p className="border-t border-line px-4 py-2 text-xs text-muted">{t("check.note")}</p>
      </section>}
    </>
  );
}
