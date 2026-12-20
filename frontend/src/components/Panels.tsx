import { useEffect, useState } from "react";
import { useI18n } from "../i18n";
import { ageMinutesText, ageText, clockTime, duration, km, num, pct, simTime } from "../lib/format";
import { infeasibleText } from "../lib/explain";
import { segmentLength } from "../lib/geo";
import type { AccessView, CutOff, HistoryEvent, Recommendations, RuntimeStatus, SegmentTerrain, Selection, SessionView } from "../lib/types";
import { ConfidenceTag, StatusTag, UrgencyTag } from "./ui";

// ------------------------------------------------------------------ status strip
/** One row of key figures. Scenario figures are simulated; field-report figures are real submissions. */
export function StatusStrip({ session, pending, offline }: { session: SessionView; pending: number; offline: boolean; recs: Recommendations | null }) {
  const { t } = useI18n();
  const st = Object.values(session.segment_status);
  const blocked = st.filter((s) => s === "blocked" || s === "in_progress").length;
  const restricted = st.filter((s) => s === "restricted").length;
  const unknown = st.filter((s) => s === "unknown").length;
  const unmet = session.access.filter((a) => !a.accessible);
  const critical = unmet.filter((a) => a.urgency !== "moderate").length;
  const restored = session.access.filter((a) => a.accessible && !a.initially_accessible).length;
  const avail = session.machines.filter((m) => m.available);
  const idle = avail.filter((m) => !m.action_id).length;
  const ov = session.observation_overview;

  type Item = { label: string; value: string | number; sub?: string; tone?: string; title?: string; testid?: string };
  const scenario: Item[] = [
    { label: t("strip.unreachable"), value: unmet.length, sub: t("strip.criticalHigh", { n: critical }), tone: unmet.length ? "text-critical" : "text-ok" },
    { label: t("strip.restored"), value: restored, tone: restored ? "text-accent" : undefined },
    { label: t("strip.blocked"), value: blocked, tone: blocked ? "text-critical" : undefined },
    { label: t("strip.restricted"), value: restricted, tone: restricted ? "text-warn" : undefined },
    { label: t("strip.unknown"), value: unknown, tone: unknown ? "text-warn" : undefined },
    { label: t("strip.machines"), value: `${avail.length}/${session.machines.length}`, sub: t("strip.idle", { n: idle }), tone: avail.length ? undefined : "text-critical" },
  ];
  const field: Item[] = [
    { label: t("strip.pending"), title: t("strip.pendingTitle"), value: pending, tone: pending ? "text-warn" : undefined, testid: "ops-pending" },
    { label: t("strip.review"), title: t("strip.reviewTitle"), value: ov?.needs_review ?? 0, tone: ov?.needs_review ? "text-warn" : undefined },
    { label: t("strip.stale"), title: t("strip.staleTitle"), value: ov?.stale ?? 0, tone: ov?.stale ? "text-warn" : undefined },
    { label: t("strip.received"), title: t("strip.receivedTitle"), value: ov?.total ?? 0 },
  ];
  const Cell = ({ i }: { i: Item }) => (
    <div className="min-w-[4.5rem] shrink-0 border-r border-line px-2.5 py-1.5 last:border-r-0" data-testid={i.testid} title={i.title ?? i.label}>
      <div className="kpi-label truncate">{i.label}</div>
      <div className="flex items-baseline gap-1.5">
        <span className={`kpi-value tnum ${i.tone ?? "text-ink"}`}>{i.value}</span>
        {i.sub && <span className="truncate text-[11px] text-muted">{i.sub}</span>}
      </div>
    </div>
  );
  const Group = ({ label, meta, items }: { label: string; meta?: string; items: Item[] }) => (
    <div className="flex shrink-0 items-stretch border-r border-line-strong last:border-r-0">
      <div className="flex max-w-[6.5rem] shrink-0 flex-col justify-center border-r border-line bg-subtle px-2.5 py-1.5">
        <span className="eyebrow leading-tight">{label}</span>
        {meta && <span className="mt-0.5 text-[10.5px] leading-tight text-muted">{meta}</span>}
      </div>
      {items.map((i) => <Cell key={i.label} i={i} />)}
    </div>
  );
  return (
    <section aria-label={t("strip.label")} tabIndex={0} className="flex overflow-x-auto border-b border-line bg-surface">
      <Group label={t("strip.scenarioState")} items={scenario} />
      <Group label={t("strip.fieldReports")} meta={session.latest_update ? `${offline ? t("strip.lastSynced") : t("strip.updated")} ${ageText(session.latest_update)}` : undefined} items={field} />
    </section>
  );
}

// ------------------------------------------------------------------ machines
export function MachinesPanel({ session, onSelect, onAvailability, busy }: {
  session: SessionView;
  onSelect: (s: Selection) => void;
  onAvailability: (machineId: string, available: boolean, reason: string) => void;
  busy: boolean;
}) {
  const { t } = useI18n();
  const sc = session.scenario;
  const [editing, setEditing] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  return (
    <section aria-labelledby="mach-h" className="panel">
      <div className="panel-head"><h2 id="mach-h" className="h-section">{t("mach.title")}</h2></div>
      <ul className="divide-y divide-line">
        {session.machines.map((m) => {
          const spec = sc.machines.find((s) => s.id === m.machine_id)!;
          const node = sc.nodes.find((n) => n.id === m.node);
          const share = Math.min(1, m.clock_min / spec.operating_time_min);
          return (
            <li key={m.machine_id} className="px-4 py-3 text-[13px]">
              <button onClick={() => onSelect({ type: "machine", id: m.machine_id })} className="w-full text-left">
                <div className="flex items-center justify-between gap-2">
                  <span><b className="seg">{m.machine_id}</b> <span className="text-muted">{spec.name}</span></span>
                  <span className={`tag ${!m.available ? "tag-critical" : m.action_id ? "tag-info" : "tag-ok"}`}>
                    {!m.available ? t("mach.unavailable") : m.action_id ? t("mach.working", { action: m.action_id }) : t("mach.ready")}
                  </span>
                </div>
                <div className="mt-1 text-xs text-muted">{t("mach.line", { at: node?.name ?? m.node, clock: simTime(m.clock_min), cap: num(spec.capacity_m3_per_h) })}</div>
                <div className="mt-2 h-1.5 overflow-hidden rounded-[2px] bg-line" role="img" aria-label={t("mach.shiftUsed", { pct: pct(share) })}>
                  <div className="h-full bg-navy-2" style={{ width: pct(share) }} />
                </div>
                <div className="mt-0.5 flex justify-between text-[11px] text-muted">
                  <span>{t("mach.shiftUsed", { pct: pct(share) })}</span><span>{t("mach.shift", { d: duration(spec.operating_time_min) })}</span>
                </div>
              </button>
              {editing === m.machine_id ? (
                <form className="mt-2 space-y-2 rounded-[5px] border border-line bg-subtle p-2.5" onSubmit={(e) => { e.preventDefault(); onAvailability(m.machine_id, !m.available, reason); setEditing(null); setReason(""); }}>
                  <label className="field-label text-xs">
                    {t("common.reasonAudit")}
                    <input value={reason} onChange={(e) => setReason(e.target.value)} required minLength={3} maxLength={500}
                      placeholder={m.available ? t("mach.downPlaceholder") : t("mach.upPlaceholder")} className="field mt-0.5" />
                  </label>
                  {m.available && m.action_id && <p className="text-xs text-warn">{t("mach.abortWarning", { action: m.action_id })}</p>}
                  <div className="flex gap-2">
                    <button disabled={busy} className="btn btn-primary btn-sm">{t("common.confirm")}</button>
                    <button type="button" onClick={() => setEditing(null)} className="btn btn-ghost btn-sm">{t("common.cancel")}</button>
                  </div>
                </form>
              ) : (
                <button disabled={busy} onClick={() => { setEditing(m.machine_id); setReason(""); }} className={`btn btn-sm mt-2 ${m.available ? "btn-danger" : "btn-secondary"}`}>
                  {m.available ? t("mach.reportBreakdown") : t("mach.returnToService")}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// ------------------------------------------------------------------ patient access
export function routeSelection(session: SessionView, a: AccessView): Selection {
  const fac = session.scenario.facilities.find((f) => f.id === a.facility_id);
  const action = session.actions.find((x) => x.id === a.restored_by_action);
  return {
    type: "route",
    requirementId: a.requirement_id,
    segments: a.route_segment_ids,
    origin: a.origin_node,
    facility: fac?.node_id ?? "",
    bottleneck: action ? [action.segment_id] : [],
  };
}

/** The current simulated time: the earliest clock of an available machine. */
export function nowMin(session: SessionView): number {
  const clocks = session.machines.filter((m) => m.available).map((m) => m.clock_min);
  return clocks.length ? Math.min(...clocks) : 0;
}

/** The roads that would reconnect a cut-off patient, as a map selection. */
export function cutoffSelection(session: SessionView, a: AccessView, c: CutOff): Selection {
  const fac = session.scenario.facilities.find((f) => f.id === a.facility_id);
  return {
    type: "route", requirementId: a.requirement_id, segments: c.route_segment_ids, origin: a.origin_node,
    facility: fac?.node_id ?? "", bottleneck: c.kind === "unknown" ? c.unknown : c.blocked, cutoff: true,
  };
}

/** Plain-language reason a patient is cut off and what would reconnect them. */
export function CutOffText({ c, deadline, now, onShow, compact = false }: {
  c: CutOff; deadline: number; now: number; onShow?: () => void; compact?: boolean;
}) {
  const { t, tn } = useI18n();
  const ids = (xs: string[]) => <span className="seg">{xs.join(", ")}</span>;
  const over = c.work_min != null && c.kind === "blocked" && c.work_min > deadline - now;
  return (
    <span className="block space-y-0.5" data-testid="cutoff" data-kind={c.kind}>
      <span className="block font-semibold text-critical">
        {c.kind === "blocked" ? tn("cut.blocked", c.blocked.length)
          : c.kind === "being_cleared" ? (c.opens_at_min != null ? t("cut.being", { at: simTime(c.opens_at_min) }) : t("cut.beingNoTime"))
            : c.kind === "unknown" ? t("cut.unknown") : t("cut.noRoad")}
      </span>
      {c.kind === "blocked" && (
        <span className="block text-muted">
          {c.work_min != null ? t("cut.work", { dur: duration(c.work_min) }) : <>{t("cut.workUnknown")} {ids(c.no_depth)}</>}
          {!compact && <> · {t("cut.first")} {ids(c.blocked.slice(0, 3))}{c.blocked.length > 3 ? " …" : ""}</>}
        </span>
      )}
      {over && <span className="block text-warn">{t("cut.overDeadline")}</span>}
      {c.kind === "unknown" && <span className="block text-muted">{t("cut.unknownAction")} {ids(c.unknown)}</span>}
      {c.unknown_shortcut.length > 0 && (
        <span className="block text-[#143f66]" data-testid="cutoff-shortcut">
          {t("cut.shortcut")} {ids(c.unknown_shortcut)}{" "}
          {c.shortcut_work_min ? t("cut.shortcutWork", { dur: duration(c.shortcut_work_min) }) : t("cut.shortcutNone")}
        </span>
      )}
      {onShow && c.kind !== "no_road" && <button className="link" onClick={onShow}>{t(c.kind === "unknown" ? "cut.showUnknown" : "cut.show")}</button>}
    </span>
  );
}

/** One line above the patient table: how many are cut off, and what needs attention first. */
function CutOffSummary({ session }: { session: SessionView }) {
  const { tn } = useI18n();
  const cut = Object.values(session.cutoff ?? {});
  if (cut.length === 0) return null;
  const deadline = new Map(session.access.map((a) => [a.requirement_id, a.deadline_min]));
  const now = nowMin(session);
  const unknown = cut.filter((c) => c.kind === "unknown").length;
  const shortcut = cut.filter((c) => c.unknown_shortcut.length > 0).length;
  const over = cut.filter((c) => c.kind === "blocked" && c.work_min != null && c.work_min > (deadline.get(c.requirement_id) ?? Infinity) - now).length;
  const noRoad = cut.filter((c) => c.kind === "no_road").length;
  const points = [
    over > 0 && tn("cut.sumOver", over),
    unknown > 0 && tn("cut.sumUnknown", unknown),
    shortcut > 0 && tn("cut.sumShortcut", shortcut),
    noRoad > 0 && tn("cut.sumNoRoad", noRoad),
  ].filter(Boolean) as string[];
  return (
    <div className="note note-warn mb-2" role="status" data-testid="cutoff-summary">
      <b>{tn("cut.sum", cut.length)}</b>{points.length > 0 && <> {points.join(" ")}</>}
    </div>
  );
}

export function AccessTable({ session, onSelect }: { session: SessionView; onSelect: (s: Selection) => void }) {
  const { t, tk } = useI18n();
  const sc = session.scenario;
  const nodeName = (id: string) => sc.nodes.find((n) => n.id === id)?.name ?? id;
  const facName = (id: string) => sc.facilities.find((f) => f.id === id)?.name ?? id;
  const rows = [...session.access].sort((a, b) => Number(a.accessible) - Number(b.accessible) || a.deadline_min - b.deadline_min);
  if (rows.length === 0) return <p className="text-sm text-muted">{t("access.empty")}</p>;
  const now = nowMin(session);
  return (
    <div>
      <CutOffSummary session={session} />
      <div className="overflow-x-auto rounded-[5px] border border-line">
        <table className="data-table min-w-[720px]">
          <thead>
            <tr><th>{t("access.req")}</th><th>{t("access.urgency")}*</th><th>{t("access.from")}</th><th>{t("access.facility")}*</th><th>{t("access.journey")}</th><th>{t("access.deadline")}*</th><th>{t("access.status")}</th></tr>
          </thead>
          <tbody>
            {rows.map((a) => (
              <tr key={a.requirement_id}>
                <td className="seg whitespace-nowrap font-medium">{a.requirement_id}</td>
                <td><UrgencyTag u={a.urgency} /></td>
                <td><button className="link" onClick={() => onSelect({ type: "node", id: a.origin_node })}>{nodeName(a.origin_node)}</button></td>
                <td>{facName(a.facility_id)}</td>
                <td className="text-muted">{tk(`journey.${a.journey_type}`, a.journey_type.replace(/_/g, " "))}</td>
                <td className="seg whitespace-nowrap text-xs">{simTime(a.deadline_min)}</td>
                <td className="text-xs">
                  {!a.accessible ? (session.cutoff?.[a.requirement_id]
                    ? <CutOffText c={session.cutoff[a.requirement_id]} deadline={a.deadline_min} now={now}
                        onShow={() => onSelect(cutoffSelection(session, a, session.cutoff![a.requirement_id]))} />
                    : <span className="font-semibold text-critical">{t("access.noRoute")}</span>) : (
                    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
                      {a.initially_accessible ? <span className="text-muted">{t("access.fromStart")}</span>
                        : <span className={a.meets_deadline ? "text-ok" : "text-warn"}>
                            {t("access.restoredAt", { at: simTime(a.access_time_min), arrive: simTime(a.arrival_min) })} {a.meets_deadline ? t("access.onTime") : t("access.late")}
                          </span>}
                      <button onClick={() => onSelect(routeSelection(session, a))} className="link">{t("common.showRoute")}</button>
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-xs text-muted">{t("access.footnote")}</p>
    </div>
  );
}

// ------------------------------------------------------------------ history (audit log)
const EVENT_TONE: Record<string, string> = {
  approved: "tag-ok", overridden: "tag-info", rejected: "tag-critical", completed: "tag-accent", session_created: "tag-neutral",
  condition_resolved: "tag-warn", machine_unavailable: "tag-critical", machine_available: "tag-ok",
};

function valueText(tk: (k: string, f?: string) => string, v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "boolean") return tk(v ? "common.yes" : "common.no");
  const s = String(v);
  return tk(`status.${s}`, s);
}

export function HistoryList({ session }: { session: SessionView }) {
  const { t, tk } = useI18n();
  const [filter, setFilter] = useState<string>("all");
  const items = [...session.history].reverse().filter((h) => filter === "all" || h.type === filter);
  const types = [...new Set(session.history.map((h) => h.type))];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3 text-[13px]">
        <label className="flex items-center gap-2">
          <span className="text-muted">{t("hist.show")}</span>
          <select value={filter} onChange={(e) => setFilter(e.target.value)} className="field w-auto min-h-0 py-1">
            <option value="all">{t("hist.all")}</option>
            {types.map((k) => <option key={k} value={k}>{tk(`event.${k}`, k)}</option>)}
          </select>
        </label>
        <p className="text-xs text-muted">{t("hist.identityNote")}</p>
      </div>
      <ol className="divide-y divide-line rounded-[5px] border border-line bg-white">
        {items.map((h) => <HistoryRow key={h.seq} h={h} />)}
      </ol>
    </div>
  );
}

function HistoryRow({ h }: { h: HistoryEvent }) {
  const { t, tk, lang } = useI18n();
  return (
    <li className="px-3 py-2.5 text-[13px]">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`tag ${EVENT_TONE[h.type] ?? "tag-neutral"}`}>{tk(`event.${h.type}`, h.type.replace(/_/g, " "))}</span>
        {h.segment_id && <span className="seg">{h.segment_id}</span>}
        {h.machine_id && <span className="seg text-muted">{h.machine_id}</span>}
        {h.action_id && <span className="seg text-faint">{h.action_id}</span>}
        <span className="ml-auto flex items-center gap-3 text-xs text-muted">
          <span className="seg" title={t("hist.simTime")}>{simTime(h.sim_time_min)}</span>
          <span className="seg" title={h.at}>{clockTime(h.at)}</span>
          {h.state_version != null && <span className="seg" title={t("hist.versionTitle")}>v{h.state_version}</span>}
        </span>
      </div>
      <div className="mt-1 text-xs text-muted">
        {t("hist.by")}{" "}
        {h.actor ? <span className="text-ink">{h.actor}</span> : <span>{t("hist.unverified")}</span>}
        {h.actor && (h.actor_verified ? <span className="tag tag-ok ml-1">{t("hist.verified")}</span> : null)}
      </div>
      {h.reason && <div className="mt-1"><span className="text-muted">{t("common.reason")}:</span> {h.reason}</div>}
      {h.changes && h.changes.length > 0 && (
        <table className="mt-1.5 w-full text-xs">
          <caption className="sr-only">{t("hist.changes")}</caption>
          <tbody>
            {h.changes.map((c, i) => (
              <tr key={i} className="align-top">
                <td className="seg w-[45%] py-0.5 pr-2 text-muted">{c.field}</td>
                <td className="py-0.5"><span className="text-muted line-through decoration-1">{valueText(tk, c.before)}</span> → <b>{valueText(tk, c.after)}</b></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {(h.restored?.length || h.lost?.length) ? (
        <div className="mt-1 text-xs">
          {h.restored?.length ? <span className="text-ok">{t("toast.accessRestored", { ids: h.restored.join(", ") })} </span> : null}
          {h.lost?.length ? <span className="text-critical">{t("toast.accessLost", { ids: h.lost.join(", ") })}</span> : null}
        </div>
      ) : null}
      {h.detail && lang === "en" && <div className="mt-0.5 text-xs text-muted">{h.detail}</div>}
    </li>
  );
}

// ------------------------------------------------------------------ inspector
interface InspectProps {
  session: SessionView;
  selection: Selection;
  onClose: () => void;
  onReport: (segmentId: string) => void;
  onResolve: (segmentId: string, b: { status: "open" | "blocked" | "unknown" | "restricted"; reason: string; snow_depth_m?: number; observation_ids: string[] }) => void;
  readOnly: boolean;
  busy: boolean;
  /** The planner's candidates for the next machine, to say whether it can take the inspected road and why not. */
  recs?: Recommendations | null;
}

/** Can the next machine take this road? The planner's own answer: recommended, an option, or why not. */
function SegmentReach({ segmentId, session, recs }: { segmentId: string; session: SessionView; recs?: Recommendations | null }) {
  const i18n = useI18n();
  const { t } = i18n;
  if (!recs?.machine_id || recs.state_version !== session.version) return null;
  const machine = recs.machine_id;
  const alt = recs.alternatives.findIndex((a) => a.segment_id === segmentId);
  const rank = recs.recommendation?.segment_id === segmentId ? 1 : alt >= 0 ? alt + 2 : 0;
  const why = recs.infeasible.find((i) => i.segment_id === segmentId);
  const st = session.segment_status[segmentId];
  let text: string;
  let kind: "recommended" | "option" | "lower" | "not_feasible";
  if (rank === 1) [text, kind] = [t("reach.recommended"), "recommended"];
  else if (rank > 1) [text, kind] = [t("reach.option", { rank, machine, compare: t("rec.compareChoices") }), "option"];
  else if (why) [text, kind] = [`${t("reach.no")} ${infeasibleText(i18n, why, machine)}`, "not_feasible"];
  else if (st === "blocked") [text, kind] = [t("reach.lower", { machine }), "lower"];
  else return null;
  return (
    <div className="rounded-[5px] border border-line p-2.5 text-xs" data-testid="segment-reach" data-kind={kind}>
      <div className="font-medium">{t("reach.title", { machine })}</div>
      <p className={`mt-1 ${kind === "not_feasible" ? "text-ink" : "text-muted"}`}>
        {/* Road ids contain a hyphen; keep each on one line. */}
        {text.split(/([A-Z]+-\d+)/).map((part, i) => (i % 2 ? <span key={i} className="whitespace-nowrap">{part}</span> : part))}
      </p>
    </div>
  );
}

const RESOLVE_STATUSES = ["open", "restricted", "blocked", "unknown"] as const;

export function InspectCard({ session, selection, onClose, onReport, onResolve, readOnly, busy, recs }: InspectProps) {
  const { t, tk } = useI18n();
  const [resolving, setResolving] = useState(false);
  const [status, setStatus] = useState<(typeof RESOLVE_STATUSES)[number]>("open");
  const [depth, setDepth] = useState("");
  const [reason, setReason] = useState("");
  useEffect(() => {
    if (!selection) return;
    // Escape closes the card, unless a modal dialog is open: then Escape belongs to the modal.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector('[aria-modal="true"]')) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selection, onClose]);
  if (!selection) return null;
  const sc = session.scenario;
  const factor = sc.parameters.restricted_speed_factor ?? 0.4;
  let title = "";
  let body: React.ReactNode = null;
  if (selection.type === "segment") {
    const s = sc.segments.find((x) => x.id === selection.id);
    if (!s) return null;
    const L = segmentLength(s);
    const st = session.segment_status[s.id] as RuntimeStatus;
    const cond = session.conditions?.[s.id];
    const src = (k: "road_class" | "width_m" | "snow_depth_m" | "status" | "length_m") => tk(`src.${s.attribute_sources?.[k] ?? "synthetic"}`);
    const openIds = [...new Set([...(cond?.conflicting ?? []).map((o) => o.id), ...(cond?.latest ? [cond.latest.id] : [])])];
    title = `${s.id} · ${s.name ?? ""}`;
    const Row = ({ k, v, source }: { k: string; v: React.ReactNode; source?: string }) => (
      <tr><th scope="row" className="py-1 pr-2 text-left font-normal text-muted">{k}</th><td className="py-1">{v}</td><td className="py-1 pl-2 text-right text-[11px] text-faint">{source}</td></tr>
    );
    body = (
      <div className="space-y-3">
        <table className="w-full text-xs">
          <tbody className="divide-y divide-line">
            <Row k={t("insp.status")} v={<StatusTag s={st} />} source={src("status")} />
            <Row k={t("insp.roadClass")} v={s.road_class} source={src("road_class")} />
            <Row k={t("insp.width")} v={`${s.width_m} m`} source={src("width_m")} />
            <Row k={t("insp.depth")} v={`${s.snow_depth_m ?? 0} m`} source={src("snow_depth_m")} />
            <Row k={t("insp.length")} v={km(L)} source={s.length_m || s.attribute_sources?.length_m ? src("length_m") : t("insp.fromLine")} />
            <Row k={t("insp.volume")} v={s.snow_depth_m ? `${num(Math.round(L * s.width_m * s.snow_depth_m))} m³` : "—"} />
            <Row k={t("insp.geometry")} v={tk(`src.${s.geometry_status ?? "synthetic"}`)}
              source={s.geometry_status === "reconstructed" ? t("insp.geomReconstructed") : s.geometry_status === "verified" ? t("insp.geomVerified") : s.geometry_status === "mapped" ? t("insp.geomMapped") : t("insp.geomSynthetic")} />
          </tbody>
        </table>
        {st === "restricted" && <p className="note note-warn text-xs">{t("insp.restrictedNote", { pct: Math.round(factor * 100) })}</p>}
        <SegmentReach segmentId={s.id} session={session} recs={recs} />
        {s.terrain && <TerrainBlock terrain={s.terrain} lengthM={L} />}
        {cond && (
          <div className="rounded-[5px] border border-line bg-subtle p-2.5 text-xs" data-testid="segment-condition">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{t("insp.fieldCondition")}</span>
              <ConfidenceTag confidence={cond.confidence} category={cond.category} />
              {cond.needs_review && <span className="tag tag-warn">{t("insp.needsReview")}</span>}
            </div>
            {cond.latest && (
              <p className="mt-1.5 text-muted">
                {t("insp.latest")} <b className="text-ink">{tk(`cond.${cond.latest.condition}`, cond.latest.condition)}</b>
                {cond.latest.snow_depth_range && ` · ${cond.latest.snow_depth_range} cm`} · {t("insp.machinePasses")} {tk(cond.latest.machine_passable === "yes" ? "common.yes" : cond.latest.machine_passable === "no" ? "common.no" : "common.dontKnow")}
                {" · "}{ageMinutesText(cond.latest.age_min)} · {t("insp.reporter")} {cond.latest.reporter_id}
                {(cond.latest.hazards?.length ?? 0) > 0 && (
                  <span className="mt-1 flex flex-wrap gap-1" data-testid="hazard-tags">
                    {cond.latest.hazards!.map((h) => <span key={h} className="tag tag-warn">{t(`hazard.${h}`)}</span>)}
                  </span>
                )}
                {cond.latest.note && <span className="mt-1 block italic text-ink/80">“{cond.latest.note}”</span>}
              </p>
            )}
            {cond.conflicting.length > 0 && (
              <ul className="mt-1 space-y-0.5 text-warn">
                {cond.conflicting.map((o) => <li key={o.id}>{o.reporter_id}: {tk(`cond.${o.condition}`, o.condition)}, {ageMinutesText(o.age_min)}</li>)}
              </ul>
            )}
            {cond.resolved && <p className="mt-1">{t("insp.operatorSet", { status: tk(`status.${cond.resolved.status}`, cond.resolved.status), reason: cond.resolved.reason ?? "—", age: ageText(cond.resolved.resolved_at) })}</p>}
            <p className="mt-1 text-[11px] text-muted">{t("insp.reportsOnRecord", { n: cond.observations })}</p>
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <button onClick={() => onReport(s.id)} className="btn btn-secondary btn-sm">{t("insp.reportCondition")}</button>
          {!readOnly && st !== "in_progress" && (
            <button onClick={() => { setResolving(!resolving); setStatus(cond?.latest?.implied === "blocked" ? "blocked" : cond?.latest?.implied === "restricted" ? "restricted" : "open"); }}
              aria-expanded={resolving} className="btn btn-secondary btn-sm">{t("insp.setCondition")}</button>
          )}
        </div>
        {resolving && !readOnly && (
          <form className="space-y-2.5 rounded-[5px] border border-line p-2.5 text-xs" onSubmit={(e) => {
            e.preventDefault();
            onResolve(s.id, { status, reason, snow_depth_m: depth ? Number(depth) : undefined, observation_ids: openIds });
            setResolving(false); setReason(""); setDepth("");
          }}>
            <fieldset>
              <legend className="field-label text-xs">{t("insp.newCondition")}</legend>
              <div className="mt-1 grid grid-cols-2 gap-1.5">
                {RESOLVE_STATUSES.map((v) => (
                  <label key={v} className={`flex cursor-pointer items-center gap-1.5 rounded-[4px] border px-2 py-1.5 ${status === v ? "border-ink bg-subtle" : "border-line"}`}>
                    <input type="radio" name="resolve-status" checked={status === v} onChange={() => setStatus(v)} className="accent-[#12171e]" /> {t(`status.${v}`)}
                  </label>
                ))}
              </div>
            </fieldset>
            {status === "restricted" && <p className="text-muted">{t("insp.restrictedHelp", { pct: Math.round(factor * 100) })}</p>}
            {status === "blocked" && (
              <label className="field-label text-xs">{t("insp.depthM")}{s.snow_depth_m == null && ` — ${t("insp.required")}`}
                <input type="number" min={0} max={15} step={0.05} value={depth} onChange={(e) => setDepth(e.target.value)} required={s.snow_depth_m == null}
                  placeholder={s.snow_depth_m != null ? String(s.snow_depth_m) : "0.6"} className="field mt-0.5 w-28" />
              </label>
            )}
            <label className="field-label text-xs">{t("insp.reasonAudit")}
              <input value={reason} onChange={(e) => setReason(e.target.value)} required minLength={5} maxLength={500} placeholder={t("insp.reasonPlaceholder")} className="field mt-0.5" />
            </label>
            {openIds.length > 0 && <p className="text-[11px] text-muted">{t("insp.considered", { n: openIds.length })}</p>}
            <button disabled={busy} className="btn btn-primary btn-sm">{t("insp.confirmCondition")}</button>
          </form>
        )}
      </div>
    );
  } else if (selection.type === "route") {
    const nodeName = (id: string) => sc.nodes.find((n) => n.id === id)?.name ?? id;
    const cut = selection.cutoff ? session.cutoff?.[selection.requirementId] : undefined;
    title = t(cut ? "cut.routeTitle" : "insp.routeFor", { id: selection.requirementId });
    body = (
      <div className="space-y-1.5 text-xs">
        <div>{t("insp.fromTo", { from: nodeName(selection.origin), to: nodeName(selection.facility) })}</div>
        <div className="seg text-muted">{selection.segments.join(" → ") || "—"}</div>
        {selection.bottleneck.length > 0 && (
          <div><span className="text-muted">{t(cut ? (cut.kind === "unknown" ? "cut.toCheck" : "cut.toClear") : "insp.bottleneck")}</span> <b className="seg">{selection.bottleneck.join(", ")}</b></div>
        )}
        <p className="text-[11px] text-muted">{t(cut ? "cut.routeNote" : "insp.routeNote")}</p>
      </div>
    );
  } else if (selection.type === "node") {
    const n = sc.nodes.find((x) => x.id === selection.id);
    if (!n) return null;
    title = n.name;
    const reqs = session.access.filter((a) => a.origin_node === n.id);
    const fac = sc.facilities.find((f) => f.node_id === n.id);
    body = (
      <div className="space-y-1.5 text-xs">
        <div className="text-muted">{tk(`kind.${n.kind}`, n.kind)} · {n.lat.toFixed(4)}, {n.lon.toFixed(4)} ({t("insp.approximate")})</div>
        {fac && <div>{t("insp.facility")} <b>{fac.name}</b> ({tk(`fac.${fac.kind}`, fac.kind.replace(/_/g, " "))})</div>}
        {reqs.length === 0 && !fac && <div className="text-muted">{t("insp.noReq")}</div>}
        {reqs.map((a) => (
          <div key={a.requirement_id} className="flex flex-wrap items-center gap-2">
            <span className="seg">{a.requirement_id}</span>
            <UrgencyTag u={a.urgency} />
            <span className={a.accessible ? "text-ok" : "text-critical"}>{a.accessible ? t("insp.routeOpen") : t("insp.noRoute")}</span>
            <span className="text-muted">{t("access.deadline")} {simTime(a.deadline_min)}</span>
            {!a.accessible && session.cutoff?.[a.requirement_id] && (
              <span className="basis-full"><CutOffText c={session.cutoff[a.requirement_id]} deadline={a.deadline_min} now={nowMin(session)} compact /></span>
            )}
          </div>
        ))}
      </div>
    );
  } else {
    const m = session.machines.find((x) => x.machine_id === selection.id);
    const spec = sc.machines.find((x) => x.id === selection.id);
    if (!m || !spec) return null;
    title = `${spec.id} · ${spec.name}`;
    const rows: [string, string][] = [
      [t("insp.availability"), m.available ? (m.action_id ? t("mach.working", { action: m.action_id }) : t("mach.ready")) : t("mach.unavailable")],
      [t("insp.position"), sc.nodes.find((n) => n.id === m.node)?.name ?? m.node],
      [t("insp.depot"), sc.nodes.find((n) => n.id === spec.depot_node)?.name ?? spec.depot_node],
      [t("insp.capacity"), `${num(spec.capacity_m3_per_h)} m³/h (${t("insp.scenarioValue")})`],
      [t("insp.speed"), `${spec.travel_speed_kmh} km/h`],
      [t("insp.setupPer"), duration(spec.setup_min)],
      [t("insp.shiftLen"), duration(spec.operating_time_min)],
      [t("insp.busySoFar"), `${duration(m.busy_min)} (${t("common.travel")} ${duration(m.travel_min)})`],
    ];
    body = (
      <table className="w-full text-xs"><tbody className="divide-y divide-line">
        {rows.map(([k, v]) => <tr key={k}><th scope="row" className="py-1 pr-2 text-left font-normal text-muted">{k}</th><td className="py-1">{v}</td></tr>)}
      </tbody></table>
    );
  }
  return (
    <div className="absolute bottom-3 left-3 z-10 max-h-[calc(100%-1.5rem)] w-[min(24rem,calc(100%-1.5rem))] overflow-y-auto rounded-[6px] border border-line bg-white p-3 shadow-[0_4px_16px_rgb(15_37_55/0.14)]" role="dialog" aria-label={title}>
      <div className="mb-2 flex items-start justify-between gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        <button onClick={onClose} aria-label={t("common.close")} className="btn btn-ghost btn-sm min-h-0 px-1.5 py-0.5">×</button>
      </div>
      {body}
    </div>
  );
}


export const STEEP_GRADE_PCT = 10;
const PROFILE_MIN_SPAN_M = 150;

/** Elevation profile and grade along a road, from the elevation model. Terrain context only. */
function TerrainBlock({ terrain: tr, lengthM }: { terrain: SegmentTerrain; lengthM: number }) {
  const { t } = useI18n();
  const w = 280, h = 52, pad = 2;
  // A fixed minimum vertical span keeps a gentle road from looking like a cliff.
  const span = Math.max(tr.elev_max_m - tr.elev_min_m, PROFILE_MIN_SPAN_M);
  const lo = (tr.elev_max_m + tr.elev_min_m - span) / 2, hi = lo + span;
  const pts = tr.profile_m.map((e, i) => [
    pad + (i * (w - 2 * pad)) / Math.max(1, tr.profile_m.length - 1),
    h - pad - ((e - lo) / (hi - lo)) * (h - 2 * pad),
  ]);
  const line = pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const steep = tr.max_grade_pct >= STEEP_GRADE_PCT;
  return (
    <figure className="border-t border-line pt-2.5 text-xs" data-testid="terrain">
      <figcaption className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="kpi-label">{t("insp.terrain")}</span>
        {steep && <span className="tag tag-warn">{t("insp.steep")}</span>}
      </figcaption>
      <svg viewBox={`0 0 ${w} ${h}`} className="mt-1.5 h-[52px] w-full" role="img"
        aria-label={t("insp.profileAria", { from: Math.round(tr.elev_from_m), to: Math.round(tr.elev_to_m), km: (lengthM / 1000).toFixed(1) })}>
        <polygon points={`${pad},${h - pad} ${line} ${w - pad},${h - pad}`} fill="#e9e8e3" />
        <polyline points={line} fill="none" stroke="#12171e" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
      </svg>
      <dl className="mt-1 grid grid-cols-3 gap-x-3 gap-y-0.5">
        <dt className="text-muted">{t("insp.elevation")}</dt>
        <dt className="text-muted">{t("insp.climbDescent")}</dt>
        <dt className="text-muted">{t("insp.maxGrade")}</dt>
        <dd className="seg">{Math.round(tr.elev_from_m)}→{Math.round(tr.elev_to_m)} m</dd>
        <dd className="seg">+{Math.round(tr.climb_m)} / −{Math.round(tr.descent_m)} m</dd>
        <dd className={`seg ${steep ? "font-semibold text-warn" : ""}`}>{tr.max_grade_pct.toFixed(1)} %</dd>
      </dl>
      <p className="mt-1.5 text-[11px] text-muted">{t("insp.terrainNote")}</p>
    </figure>
  );
}
