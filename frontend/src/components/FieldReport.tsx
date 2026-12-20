import { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n";
import { ageMinutesText, ageText } from "../lib/format";
import { retargetable } from "../lib/offline";
import type { ObservationInput } from "../lib/useFieldQueue";
import type { DepthRange, LocalObservation, MachinePassable, RoadCondition, Scenario, SessionView } from "../lib/types";

const CONDITIONS: RoadCondition[] = ["blocked", "partially_passable", "passable", "unknown"];
const DEPTHS: DepthRange[] = ["0-15", "15-30", "30-60", "60-100", "100+"];

interface Props {
  scenario: Scenario;
  segmentId: string | null;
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
  /** "panel" sits beside the console map; "page" is the full-width phone layout of field mode. */
  variant?: "panel" | "page";
}


/** The same line styles as the map legend, so a crew's report reads like the map it will change. */
const COND_STYLE: Record<string, [string, string | undefined]> = {
  blocked: ["#B42318", "3 2"],
  partially_passable: ["#A16207", "6 3"],
  passable: ["#15803D", undefined],
  unknown: ["#6D28D9", "1 3"],
};

export default function FieldReport(p: Props) {
  const { t, tk, tn } = useI18n();
  const page = p.variant === "page";
  const [segment, setSegment] = useState(p.segmentId ?? "");
  const [condition, setCondition] = useState<RoadCondition | "">("");
  const [depth, setDepth] = useState<DepthRange | "">("");
  const [machine, setMachine] = useState<MachinePassable>("unknown");
  const [note, setNote] = useState("");
  const [saved, setSaved] = useState<string | null>(null);
  const [, tick] = useState(0);
  const ref = useRef<HTMLElement>(null);

  // In the console the form opens below the map on a phone: bring it into view and focus it.
  useEffect(() => {
    if (page) return;
    ref.current?.scrollIntoView({ block: "start", behavior: "smooth" });
    ref.current?.querySelector<HTMLSelectElement>("select")?.focus({ preventScroll: true });
  }, [page]);

  useEffect(() => {
    if (p.segmentId) setSegment(p.segmentId);
  }, [p.segmentId]);
  useEffect(() => {
    const id = setInterval(() => tick((x) => x + 1), 30_000); // keep ages current
    return () => clearInterval(id);
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!segment || !condition) return;
    await p.onSave({ segment_id: segment, condition, snow_depth_range: depth || null, machine_passable: machine, note: note || null });
    setSaved(p.online ? t("field.savedOnline") : t("field.savedOffline"));
    setCondition("");
    setDepth("");
    setMachine("unknown");
    setNote("");
  };

  const mine = [...p.records].reverse().slice(0, page ? 10 : 6);
  const orphaned = retargetable(p.records, p.sessionId, new Set(p.scenario.segments.map((s) => s.id)));
  const segName = (id: string) => p.scenario.segments.find((s) => s.id === id)?.name ?? "";
  const big = page ? "min-h-11 text-[15px]" : "";

  return (
    <section ref={ref} aria-labelledby="field-h" className="panel scroll-mt-2">
      <div className="panel-head">
        <h2 id="field-h" className="h-section">{t("field.title")}</h2>
        {p.onClose && <button onClick={p.onClose} aria-label={t("field.close")} className="btn btn-ghost btn-sm min-h-0 px-1.5 py-0.5">×</button>}
      </div>
      <div className={`flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-subtle px-4 py-2 text-xs ${page ? `border-l-4 ${p.online ? "border-l-ok" : "border-l-warn-line"} text-[13px]` : ""}`}>
        <span data-testid="connection" className={`tag ${p.online ? "tag-ok" : "tag-warn"}`}>{p.online ? t("common.online") : t("common.offline")}</span>
        <span data-testid="pending-count">{tn("app.pendingCount", p.counts.pending)}</span>
        {p.counts.failed > 0 && <span className="text-critical">{t("field.refusedCount", { n: p.counts.failed })}</span>}
        <span className="text-muted">{t("field.sentCount", { n: p.counts.synced })}</span>
        <span className="ml-auto text-muted" title={t("field.reporterTitle")}>{t("field.reporter")} <span className="seg">{p.reporter || "…"}</span></span>
      </div>

      <form onSubmit={submit} className="space-y-3 p-4 text-[13px]">
        <label className="field-label">
          {t("common.segment")}
          <select aria-label={t("common.segment")} required value={segment} onChange={(e) => setSegment(e.target.value)} className={`field mt-1 ${big}`}>
            <option value="">{t("field.choose")}</option>
            {p.scenario.segments.map((s) => <option key={s.id} value={s.id}>{s.id} · {s.name}</option>)}
          </select>
        </label>
        <fieldset>
          <legend className="field-label">{t("field.condition")}</legend>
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
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="field-label">
            {t("field.depth")}
            <select aria-label={t("field.depthAria")} value={depth} onChange={(e) => setDepth(e.target.value as DepthRange | "")} className={`field mt-1 ${big}`}>
              <option value="">{t("field.notEstimated")}</option>
              {DEPTHS.map((d) => <option key={d} value={d}>{d} cm</option>)}
            </select>
          </label>
          <label className="field-label">
            {t("field.machinePass")}
            <select aria-label={t("field.machinePassAria")} value={machine} onChange={(e) => setMachine(e.target.value as MachinePassable)} className={`field mt-1 ${big}`}>
              <option value="unknown">{t("common.dontKnow")}</option>
              <option value="yes">{t("common.yes")}</option>
              <option value="no">{t("common.no")}</option>
            </select>
          </label>
        </div>
        <label className="field-label">
          {t("field.note")}
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder={t("field.notePlaceholder")} className={`field mt-1 ${big}`} />
        </label>
        <div className={`flex flex-wrap items-center gap-2 ${page ? "sticky bottom-0 z-10 -mx-4 -mb-4 border-t border-line bg-white/95 px-4 py-3 backdrop-blur" : ""}`}>
          <button disabled={!segment || !condition} className={`btn btn-dark ${page ? "min-h-12 flex-1 text-[15px]" : ""}`}>{t("field.save")}</button>
          <button type="button" onClick={p.onSync} disabled={!p.online || p.syncing || p.counts.pending === 0} className={`btn btn-secondary ${page ? "min-h-12" : ""}`}>
            {p.syncing ? t("field.sending") : t("field.sendNow")}
          </button>
        </div>
        {saved && <p role="status" className="note note-info">{saved}</p>}
      </form>

      {orphaned.length > 0 && (
        <div role="alert" className="note note-critical mx-4 mb-3">
          {tn("field.orphaned", orphaned.length)}
          <button type="button" disabled={!p.online} onClick={() => void p.onResend(orphaned)} className="btn btn-secondary btn-sm ml-2">{t("field.resend")}</button>
          <span className="mt-1 block text-xs">{t("field.resendNote")}</span>
        </div>
      )}

      {mine.length > 0 && (
        <div className="border-t border-line px-4 py-3">
          <h3 className="eyebrow mb-1.5">{t("field.fromDevice")}</h3>
          <ul className="divide-y divide-line text-xs" aria-label={t("field.fromDevice")}>
            {mine.map((r) => (
              <li key={r.id} data-testid="local-report" data-sync={r.sync_state} className="flex flex-wrap items-center gap-x-2 py-1.5">
                <span className="seg font-medium">{r.segment_id}</span>
                <span className="text-muted">{segName(r.segment_id)}</span>
                <span>{tk(`cond.${r.condition}`, r.condition)}</span>
                <span className="text-muted">{ageText(r.observed_at)}</span>
                <span className={`tag ml-auto ${r.sync_state === "synced" ? "tag-ok" : r.sync_state === "failed" ? "tag-critical" : "tag-warn"}`}>
                  {r.sync_state === "synced" ? t("field.stSent") : r.sync_state === "failed" ? t("field.stRefused") : t("field.stPending")}
                </span>
                {r.sync_state === "failed" && r.last_error && <span className="w-full text-critical">{r.failure_code ? tk(`error.${r.failure_code}`, r.last_error) : r.last_error}</span>}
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

/** Roads where a field report would help most: disputed, contradicted, stale or of unknown condition. */
export function RoadsToCheck({ session, onPick }: { session: SessionView; onPick: (segmentId: string) => void }) {
  const { t } = useI18n();
  const conds = session.conditions ?? {};
  type Row = { id: string; why: string; rank: number; age?: number };
  const rows: Row[] = [];
  for (const s of session.scenario.segments) {
    const c = conds[s.id];
    const st = session.segment_status[s.id];
    if (c?.needs_review) rows.push({ id: s.id, why: t("check.review"), rank: 0, age: c.latest?.age_min });
    else if (st === "unknown") rows.push({ id: s.id, why: t("check.unknown"), rank: 1 });
    else if (c?.contradicts_plan) rows.push({ id: s.id, why: t("check.contradicts"), rank: 2, age: c.latest?.age_min });
    else if (c?.stale) rows.push({ id: s.id, why: t("check.stale"), rank: 3, age: c.latest?.age_min });
    else if (st === "blocked" && !c?.observations) rows.push({ id: s.id, why: t("check.blockedUnobserved"), rank: 4 });
  }
  rows.sort((a, b) => a.rank - b.rank || a.id.localeCompare(b.id));
  const name = (id: string) => session.scenario.segments.find((s) => s.id === id)?.name ?? "";
  return (
    <section aria-labelledby="check-h" className="panel">
      <div className="panel-head"><h2 id="check-h" className="h-section">{t("check.title")}</h2></div>
      {rows.length === 0 ? <p className="p-4 text-[13px] text-muted">{t("check.none")}</p> : (
        <ul className="divide-y divide-line">
          {rows.map((r) => (
            <li key={r.id} className="flex items-center gap-3 px-4 py-2.5 text-[13px]">
              <div className="min-w-0 flex-1">
                <div><span className="seg font-medium">{r.id}</span> <span className="text-muted">{name(r.id)}</span></div>
                <div className="text-xs text-muted">{r.why}{r.age != null ? ` · ${ageMinutesText(r.age)}` : ""}</div>
              </div>
              <button className="btn btn-secondary btn-sm min-h-10" onClick={() => onPick(r.id)} aria-label={t("check.reportAria", { id: r.id })}>{t("check.report")}</button>
            </li>
          ))}
        </ul>
      )}
      <p className="border-t border-line px-4 py-2 text-xs text-muted">{t("check.note")}</p>
    </section>
  );
}
