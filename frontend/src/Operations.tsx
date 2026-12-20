import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { go, type Route } from "./App";
import AssumptionsView from "./components/AssumptionsView";
import FieldReport, { RoadsToCheck } from "./components/FieldReport";
import MapView from "./components/MapView";
import { AccessTable, HistoryList, InspectCard, MachinesPanel, StatusStrip } from "./components/Panels";
import RecommendationPanel from "./components/RecommendationPanel";
import SetupDialog from "./components/SetupDialog";
import TimelineView from "./components/TimelineView";
import TopBar from "./components/TopBar";
import { useI18n } from "./i18n";
import { api, ApiError } from "./lib/api";
import { errorText } from "./lib/explain";
import { ageText, simTime } from "./lib/format";
import { loadSnapshot, saveSnapshot, useFieldQueue, useOnline } from "./lib/useFieldQueue";
import type { Beneficiary, ClearanceAction, Comparison, Recommendations, Scenario, Selection, SensitivityReport, SessionEdits, SessionView, WhatIfReport, ScenarioSummary } from "./lib/types";

const ComparisonView = lazy(() => import("./components/ComparisonView"));

type Tab = "access" | "timeline" | "history" | "comparison" | "assumptions";
type Toast = { kind: "ok" | "error"; text: string } | null;

const SESSION_KEY = "snowcare.session";
const POLL_MS = 20_000;

/** A read-only view of the bundled scenario, used offline before any operation was saved on this device. */
function viewFromScenario(sc: Scenario): SessionView {
  return {
    id: "",
    scenario_id: sc.id,
    version: 0,
    created_at: new Date(0).toISOString(),
    scenario: sc,
    segment_status: Object.fromEntries(sc.segments.map((s) => [s.id, s.status])),
    machines: sc.machines.map((m) => ({ machine_id: m.id, node: m.depot_node, clock_min: 0, busy_min: 0, travel_min: 0, work_min: 0, action_id: null, available: m.available })),
    access: [],
    actions: [],
    rejected: {},
    metrics: {
      requirements_total: 0, initially_accessible: 0, restored_access: 0, restored_before_deadline: 0, time_critical_total: 0,
      time_critical_before_deadline: 0, still_unreachable: 0, weighted_access_restored: 0, cleared_links: 0, total_clearance_min: 0,
      total_travel_min: 0, total_operational_min: 0, machine_utilisation: 0, makespan_min: 0,
    },
    history: [],
    simulated: true,
  };
}

/** A link parameter, from the query string or from the hash ("#/console?scenario=kupwara-2m"). */
function urlParam(name: string): string | null {
  const inHash = location.hash.includes("?") ? location.hash.slice(location.hash.indexOf("?")) : "";
  return new URLSearchParams(location.search).get(name) ?? new URLSearchParams(inHash).get(name);
}

function rememberedSession(scenarioId: string): string | null {
  const fromUrl = urlParam("session");
  if (fromUrl) return fromUrl;
  try {
    const saved = JSON.parse(localStorage.getItem(SESSION_KEY) ?? "null") as { id: string; scenarioId: string } | null;
    return saved && saved.scenarioId === scenarioId ? saved.id : null;
  } catch {
    return null;
  }
}

function rememberedScenario(): string {
  const fromUrl = urlParam("scenario");
  if (fromUrl) return fromUrl;
  try {
    const saved = JSON.parse(localStorage.getItem(SESSION_KEY) ?? "null") as { scenarioId: string } | null;
    if (saved?.scenarioId) return saved.scenarioId;
  } catch { /* storage unavailable */ }
  return "kupwara-1m";
}

export default function Operations({ mode }: { mode: Exclude<Route, "landing" | "report"> }) {
  const i18n = useI18n();
  const { t, tn } = i18n;
  const [scenarios, setScenarios] = useState<ScenarioSummary[]>([]);
  const [scenarioId, setScenarioId] = useState<string>(rememberedScenario);
  const [session, setSessionState] = useState<SessionView | null>(null);
  const [recs, setRecs] = useState<Recommendations | null>(null);
  const [machineId, setMachineId] = useState<string | null>(null);
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [runner, setRunner] = useState<string | null>(null);
  const [sensitivity, setSensitivity] = useState<SensitivityReport | null>(null);
  const [whatIf, setWhatIf] = useState<WhatIfReport | null>(null);
  const [selection, setSelection] = useState<Selection>(null);
  const [tab, setTab] = useState<Tab>("access");
  const [drawer, setDrawer] = useState(true);
  const [busy, setBusy] = useState(false);
  const [fatal, setFatal] = useState<{ code: string; message: string } | null>(null);
  const [toast, setToast] = useState<Toast>(null);
  const [setupBase, setSetupBase] = useState<Scenario | null>(null);
  const [snapshotAt, setSnapshotAt] = useState<string | null>(null); // set while showing last-known state offline
  const [fieldOpen, setFieldOpen] = useState(false);
  const [fieldSegment, setFieldSegment] = useState<string | null>(null);
  const [remoteVersion, setRemoteVersion] = useState<number | null>(null); // a newer version seen on the server
  const [fieldMap, setFieldMap] = useState(false);
  const online = useOnline();
  const offline = !online || snapshotAt !== null;

  const setSession = useCallback((s: SessionView) => {
    setSessionState(s);
    setSnapshotAt(null);
    setRemoteVersion(null);
    void saveSnapshot(s).catch(() => undefined);
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify({ id: s.id, scenarioId: s.scenario_id }));
    } catch { /* storage unavailable */ }
  }, []);

  const fail = useCallback((e: unknown) => {
    const text = e instanceof ApiError ? errorText(i18n, e.code, e.message) : e instanceof Error ? e.message : String(e);
    setToast({ kind: "error", text });
  }, [i18n]);

  const refreshRecs = useCallback(async (s: SessionView, mid: string | null) => {
    try {
      setRecs(await api.recommendations(s.id, mid ?? undefined));
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && mid) {
        setMachineId(null);
        setRecs(await api.recommendations(s.id));
      } else throw e;
    }
  }, []);

  const resetView = () => {
    setComparison(null);
    setRunner(null);
    setSensitivity(null);
    setWhatIf(null);
    setSelection(null);
    setMachineId(null);
  };

  const showSnapshot = useCallback(async (reason: { code: string; message: string }) => {
    const snap = await loadSnapshot().catch(() => undefined);
    if (snap) {
      setSessionState(snap.session);
      setRecs(null);
      setSnapshotAt(snap.savedAt);
      return true;
    }
    // No saved operation: fall back to the road network bundled with the app (cached by the service worker).
    try {
      const r = await fetch("/data/kupwara-1m.json");
      if (r.ok) {
        setSessionState(viewFromScenario((await r.json()) as Scenario));
        setRecs(null);
        setSnapshotAt("bundled");
        return true;
      }
    } catch { /* not cached */ }
    setFatal(reason);
    return false;
  }, []);

  /** Open the operation remembered on this device, or start a new one. */
  const openSession = useCallback(async (id: string, edits?: SessionEdits, forceNew = false) => {
    setBusy(true);
    setFatal(null);
    try {
      let s: SessionView | null = null;
      const remembered = forceNew ? null : rememberedSession(id);
      if (remembered) {
        try {
          s = await api.session(remembered);
        } catch (e) {
          if (!(e instanceof ApiError && e.status === 404)) throw e;
        }
      }
      if (!s) s = await api.createSession(id, edits);
      setSession(s);
      resetView();
      await refreshRecs(s, null);
      const url = new URL(location.href);
      url.searchParams.set("scenario", id);
      url.searchParams.delete("session");
      history.replaceState(null, "", url);
    } catch (e) {
      if (e instanceof ApiError && e.status === 0) await showSnapshot({ code: "offline_no_copy", message: "" });
      else setFatal(e instanceof ApiError ? { code: e.code, message: e.message } : { code: "", message: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }, [refreshRecs, setSession, showSnapshot]);

  const queue = useFieldQueue(session?.id || null, online, (s) => {
    setSession(s);
    void refreshRecs(s, machineId).catch(() => undefined);
  });

  useEffect(() => {
    api.scenarios().then((r) => setScenarios(r.scenarios)).catch(() => undefined);
  }, []);
  useEffect(() => {
    void openSession(scenarioId);
  }, [scenarioId, openSession]);
  // Coming back online after showing the offline copy: reload the live operation.
  const wasOffline = useRef(false);
  useEffect(() => {
    if (!online) wasOffline.current = true;
    else if (wasOffline.current) {
      wasOffline.current = false;
      if (snapshotAt || !session) void openSession(scenarioId);
    }
  }, [online, snapshotAt, session, scenarioId, openSession]);
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), toast.kind === "error" ? 9000 : 5000);
    return () => clearTimeout(id);
  }, [toast]);

  // Another operator or device may change the operation: check the server's version periodically and say
  // so when this screen is out of date. Nothing is applied until the operator reloads.
  useEffect(() => {
    if (!session?.id || offline) return;
    const check = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const s = await api.session(session.id);
        if (s.version !== session.version) setRemoteVersion(s.version);
      } catch { /* the next check retries */ }
    };
    const id = setInterval(check, POLL_MS);
    return () => clearInterval(id);
  }, [session?.id, session?.version, offline]);

  const reloadLatest = async () => {
    if (!session) return;
    setBusy(true);
    try {
      const s = await api.session(session.id);
      setSession(s);
      setSensitivity(null);
      setWhatIf(null);
      await refreshRecs(s, machineId);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  type ActResult = { session: SessionView; newly_accessible?: string[]; lost_access?: string[]; aborted_action?: string | null };
  const act = async (fn: () => Promise<ActResult>, okText: (r: ActResult) => string) => {
    if (!session) return;
    setBusy(true);
    try {
      const r = await fn();
      setSession(r.session);
      setSensitivity(null);
      setWhatIf(null);
      await refreshRecs(r.session, machineId);
      setToast({ kind: "ok", text: okText(r) });
    } catch (e) {
      fail(e);
      if (e instanceof ApiError && e.status === 409) {
        const s = await api.session(session.id);
        setSession(s);
        await refreshRecs(s, null);
      }
    } finally {
      setBusy(false);
    }
  };

  const restoredText = (r: ActResult) => [
    r.newly_accessible?.length ? t("toast.accessRestored", { ids: r.newly_accessible.join(", ") }) : "",
    r.lost_access?.length ? t("toast.accessLost", { ids: r.lost_access.join(", ") }) : "",
  ].filter(Boolean).join(" ");

  const approve = (a: ClearanceAction) =>
    act(() => api.approve(session!.id, { machine_id: a.machine_id, segment_id: a.segment_id, state_version: recs!.state_version }),
      () => t("toast.approved", { seg: a.segment_id, machine: a.machine_id }));
  const reject = (a: ClearanceAction, reason: string) =>
    act(() => api.reject(session!.id, { machine_id: a.machine_id, segment_id: a.segment_id, reason, state_version: recs!.state_version }),
      () => t("toast.rejected", { seg: a.segment_id }));
  const override = (mid: string, seg: string, reason: string) =>
    act(() => api.override(session!.id, { machine_id: mid, segment_id: seg, reason, state_version: recs!.state_version }),
      () => t("toast.overridden", { seg, machine: mid }));
  const complete = (actionId: string, actual?: number) =>
    act(() => api.complete(session!.id, { action_id: actionId, state_version: session!.version, actual_total_min: actual }),
      (r) => `${t("toast.completed")} ${restoredText(r)}`.trim());
  const resolve = (segmentId: string, b: { status: "open" | "blocked" | "unknown" | "restricted"; reason: string; snow_depth_m?: number; observation_ids: string[] }) =>
    act(() => api.resolve(session!.id, segmentId, { ...b, state_version: session!.version }),
      (r) => `${t("toast.resolved", { seg: segmentId, status: t(`status.${b.status}` as const) })} ${restoredText(r)}`.trim());
  const availability = (mid: string, available: boolean, reason: string) =>
    act(() => api.machineAvailability(session!.id, mid, { available, reason, state_version: session!.version }),
      (r) => available ? t("toast.machineBack", { machine: mid })
        : `${t("toast.machineDown", { machine: mid })}${r.aborted_action ? ` ${t("toast.machineAborted", { action: r.aborted_action })}` : ""}`);

  const run = async (fn: () => Promise<void>) => {
    if (!session) return;
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const runComparison = () => run(async () => {
    const r = await api.simulate(session!.id);
    setComparison(r.comparison);
    setRunner(r.runner);
  });
  const runSensitivity = () => run(async () => {
    if (recs?.machine_id) setSensitivity(await api.sensitivity(session!.id, recs.machine_id));
  });
  const runWhatIf = () => run(async () => {
    if (recs?.machine_id) setWhatIf(await api.whatif(session!.id, recs.machine_id));
  });

  const openSetup = async () => {
    try {
      const r = await fetch(`${(import.meta.env.VITE_API_BASE as string | undefined) ?? ""}/api/scenarios/${scenarioId}`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      setSetupBase((await r.json()).scenario as Scenario);
    } catch (e) {
      fail(e);
    }
  };

  const showRoute = (b: Beneficiary, c: ClearanceAction) =>
    setSelection({
      type: "route",
      requirementId: b.requirement_id,
      segments: b.route_segment_ids,
      origin: b.origin_node,
      facility: b.facility_node,
      bottleneck: [c.segment_id, ...b.remaining_clearances],
    });
  const openField = (segmentId: string | null) => {
    setFieldSegment(segmentId);
    if (mode === "field") return;
    setFieldOpen(true);
  };
  const onMapSelect = (s: Selection) => {
    setSelection(s);
    if ((fieldOpen || mode === "field") && s?.type === "segment") setFieldSegment(s.id);
  };

  const rec = recs?.recommendation ?? null;
  const stale = remoteVersion !== null && session !== null && remoteVersion !== session.version;

  const banners = (
    <>
      {offline && session && (
        <div role="status" data-testid="offline-banner" className="border-b border-warn-line bg-warn-soft px-4 py-2 text-sm text-[#5c3800]">
          <b>{t("common.offline")}.</b>{" "}
          {snapshotAt === "bundled" ? t("app.offlineBundled") : snapshotAt ? t("app.offlineSnapshot", { age: ageText(snapshotAt) }) : ""}{" "}
          {t("app.offlineExplain")}
        </div>
      )}
      {stale && !offline && (
        <div role="status" data-testid="stale-banner" className="flex flex-wrap items-center gap-3 border-b border-[#b9cfe5] bg-info-soft px-4 py-2 text-sm text-[#143f66]">
          <span>{t("app.staleBanner", { from: session!.version, to: remoteVersion! })}</span>
          <button onClick={reloadLatest} disabled={busy} className="btn btn-secondary btn-sm">{t("app.loadLatest")}</button>
        </div>
      )}
      {fatal && (
        <div className="m-4 note note-critical" role="alert">
          <b>{t("app.loadFailed")}</b>{" "}
          {fatal.code === "offline_no_copy" ? t("app.offlineNoCopy") : errorText(i18n, fatal.code, fatal.message)}
          <button onClick={() => openSession(scenarioId)} className="btn btn-secondary btn-sm ml-3">{t("common.retry")}</button>
        </div>
      )}
    </>
  );

  const toastEl = toast && (
    <div role={toast.kind === "error" ? "alert" : "status"}
      className={`fixed bottom-4 left-1/2 z-50 w-[min(36rem,calc(100%-2rem))] -translate-x-1/2 rounded-[5px] border border-l-4 bg-white px-4 py-3 text-sm text-ink shadow-[0_4px_16px_rgb(15_37_55/0.12)] ${
        toast.kind === "error" ? "border-critical" : "border-ok"}`}>
      <div className="flex items-start gap-3">
        <span className="flex-1">{toast.text}</span>
        <button onClick={() => setToast(null)} aria-label={t("common.close")} className="text-muted hover:text-ink">×</button>
      </div>
    </div>
  );


  // ---------------------------------------------------------------- field mode (phones)
  if (mode === "field") {
    return (
      <div className="flex min-h-screen flex-col">
        <TopBar route="field" online={online} busy={busy} pending={queue.counts.pending} />
        {banners}
        <main id="main" tabIndex={-1} className="mx-auto w-full max-w-xl flex-1 space-y-4 p-3 outline-none sm:p-4">
          {!session && !fatal && <p className="text-muted" role="status">{t("app.loadingScenario")}</p>}
          {session && (
            <>
              <div className="flex flex-wrap items-end justify-between gap-3 border-b-2 border-ink pb-3">
                <div className="min-w-0">
                  <div className="kpi-label">{t("field.operation")}</div>
                  <div className="display text-[22px] text-ink">{session.scenario.meta.title}</div>
                </div>
                <button className="btn btn-secondary min-h-11" onClick={() => setFieldMap((v) => !v)} aria-expanded={fieldMap}>
                  {fieldMap ? t("field.hideMap") : t("field.pickOnMap")}
                </button>
              </div>
              {fieldMap && (
                <div className="relative h-[50vh] min-h-[300px] overflow-hidden border border-ink">
                  <MapView session={session} recommendation={null} selection={selection} onSelect={onMapSelect} compact />
                </div>
              )}
              <FieldReport scenario={session.scenario} segmentId={fieldSegment} online={online} reporter={queue.reporter} records={queue.records}
                counts={queue.counts} syncing={queue.syncing} lastSync={queue.lastSync} onSave={queue.add} onSync={() => void queue.sync()}
                sessionId={session.id} onResend={queue.resend} variant="page" />
              <RoadsToCheck session={session} onPick={(id) => { setFieldSegment(id); document.getElementById("field-h")?.scrollIntoView({ block: "start" }); }} />
              <p className="text-xs text-muted">
                {t("field.consoleHint")}{" "}
                <button className="link" onClick={() => go("console")}>{t("nav.console")}</button>
              </p>
            </>
          )}
        </main>
        {toastEl}
      </div>
    );
  }

  // ---------------------------------------------------------------- control-room console
  // Desktop: a full-height, map-first shell. The map and an operation drawer share the left column; the
  // decision rail on the right scrolls on its own. Narrow screens stack: figures, map, decision, details.
  const tabs: [Tab, string][] = [
    ["access", `${t("tab.access")} (${session?.access.length ?? 0})`],
    ["timeline", t("tab.timeline")],
    ["comparison", t("tab.comparison")],
    ["history", `${t("tab.history")} (${session?.history.length ?? 0})`],
    ["assumptions", t("tab.assumptions")],
  ];
  const clockVals = session?.machines.filter((m) => m.available).map((m) => m.clock_min) ?? [];
  const clock = clockVals.length ? Math.min(...clockVals) : 0;
  return (
    <div className="flex min-h-screen flex-col lg:h-[100dvh] lg:min-h-0 lg:overflow-hidden">
      <TopBar route="console" online={online} busy={busy} pending={queue.counts.pending} />
      <div className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-2 border-b border-line bg-surface px-3 py-1.5 sm:px-4">
        <label className="flex min-w-0 flex-col">
          <span className="kpi-label">{t("app.scenario")}</span>
          <select aria-label={t("app.scenario")} value={scenarioId} onChange={(e) => setScenarioId(e.target.value)} disabled={busy || offline}
            className="display -ml-1 max-w-[26rem] cursor-pointer truncate bg-transparent py-0.5 pr-1 text-[17px] text-ink outline-offset-1 disabled:cursor-default">
            {scenarios.length === 0 && <option value={scenarioId}>{scenarioId}</option>}
            {scenarios.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
          </select>
        </label>
        {session && (
          <div className="border-l border-line pl-4" title={t("strip.clockTitle")}>
            <div className="kpi-label">{t("strip.clock")}</div>
            <div className="seg text-[17px] font-semibold leading-snug" data-testid="sim-clock">{simTime(clock)}</div>
          </div>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <button onClick={() => (fieldOpen ? setFieldOpen(false) : openField(selection?.type === "segment" ? selection.id : null))}
            aria-pressed={fieldOpen} className={`btn btn-sm ${fieldOpen ? "btn-dark" : "btn-secondary"}`}>
            {t("app.fieldReport")}{queue.counts.pending ? ` (${tn("app.pendingCount", queue.counts.pending)})` : ""}
          </button>
          <button onClick={openSetup} disabled={busy || offline} className="btn btn-secondary btn-sm">{t("app.editScenario")}</button>
          <a href={`#/report${session?.id ? `?session=${encodeURIComponent(session.id)}` : ""}`} target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm no-underline">{t("report.open")}</a>
          <button onClick={() => { if (confirm(t("app.resetConfirm"))) void openSession(scenarioId, undefined, true); }} disabled={busy || offline}
            className="btn btn-ghost btn-sm">{t("app.reset")}</button>
        </div>
      </div>
      {banners}

      {!session && !fatal && <div className="flex flex-1 items-center justify-center text-muted" role="status">{t("app.loadingScenario")}</div>}

      {session && (
        <main id="main" tabIndex={-1} className="grid flex-1 grid-cols-1 outline-none lg:min-h-0 lg:grid-cols-[minmax(0,1fr)_420px] xl:grid-cols-[minmax(0,1fr)_468px]">
          <div className="contents lg:col-start-1 lg:row-start-1 lg:flex lg:min-h-0 lg:min-w-0 lg:flex-col">
            <div className="order-1 min-w-0 shrink-0"><StatusStrip session={session} pending={queue.counts.pending} offline={offline} recs={recs} /></div>
            <div className="relative order-2 h-[58vh] min-h-[340px] min-w-0 bg-[#e9e8e3] lg:h-auto lg:min-h-[260px] lg:flex-1">
              <MapView session={session} recommendation={rec} selection={selection} onSelect={onMapSelect} />
              <InspectCard session={session} selection={selection} onClose={() => setSelection(null)} onReport={openField}
                onResolve={resolve} readOnly={offline} busy={busy} />
            </div>
            <section aria-label={t("tab.label")} className={`order-4 flex min-w-0 flex-col border-t border-line-strong bg-surface ${drawer ? "lg:h-[40%] lg:shrink-0" : ""}`}>
              <div className="flex items-stretch border-b border-line bg-subtle">
                <div role="tablist" aria-label={t("tab.label")} className="flex min-w-0 flex-1 overflow-x-auto text-[13px]">
                  {tabs.map(([k, label]) => (
                    <button key={k} role="tab" id={`tab-${k}`} aria-selected={tab === k} aria-controls={`panel-${k}`}
                      onClick={() => { setTab(k); setDrawer(true); }}
                      className={`-mb-px whitespace-nowrap border-b-2 px-3.5 py-2 ${tab === k && drawer ? "border-ink bg-surface font-semibold text-ink" : "border-transparent text-muted hover:text-ink"}`}>
                      {label}
                    </button>
                  ))}
                </div>
                <button onClick={() => setDrawer((v) => !v)} aria-expanded={drawer} aria-controls={`panel-${tab}`}
                  className="hidden shrink-0 border-l border-line px-3 text-xs text-muted hover:text-ink lg:block">
                  {drawer ? t("app.drawerCollapse") : t("app.drawerExpand")}
                </button>
              </div>
              <div className={`min-h-0 flex-1 overflow-y-auto p-3 sm:p-4 ${drawer ? "" : "lg:hidden"}`} role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
                {tab === "access" && <AccessTable session={session} onSelect={setSelection} />}
                {tab === "timeline" && <TimelineView session={session} recommendation={rec} />}
                {tab === "history" && <HistoryList session={session} />}
                {tab === "comparison" && (
                  <Suspense fallback={<p className="text-sm text-muted" role="status">{t("common.loading")}</p>}>
                    <ComparisonView comparison={comparison} runner={runner} busy={busy || offline} onRun={runComparison} />
                  </Suspense>
                )}
                {tab === "assumptions" && <AssumptionsView session={session} />}
              </div>
            </section>
          </div>
          <aside aria-label={t("app.decisionPanel")} className="rail order-3 flex min-w-0 flex-col border-line bg-surface lg:col-start-2 lg:row-start-1 lg:min-h-0 lg:overflow-y-auto lg:border-l">
            {fieldOpen && (
              <FieldReport scenario={session.scenario} segmentId={fieldSegment} online={online} reporter={queue.reporter} records={queue.records}
                counts={queue.counts} syncing={queue.syncing} lastSync={queue.lastSync} onSave={queue.add} onSync={() => void queue.sync()}
                onClose={() => setFieldOpen(false)} sessionId={session.id} onResend={queue.resend} />
            )}
            {offline && !recs ? (
              <div className="panel p-4 text-sm text-muted">{t("app.offlineNoRecs")}</div>
            ) : (
              <RecommendationPanel
                session={session}
                recs={recs}
                busy={busy}
                stale={stale}
                machineId={machineId}
                onPickMachine={(id) => { setMachineId(id); setSensitivity(null); setWhatIf(null); void refreshRecs(session, id).catch(fail); }}
                onApprove={approve}
                onReject={reject}
                onOverride={override}
                onComplete={complete}
                onFocusSegment={(id) => setSelection({ type: "segment", id })}
                onShowRoute={showRoute}
                sensitivity={sensitivity}
                onSensitivity={runSensitivity}
                whatIf={whatIf}
                onWhatIf={runWhatIf}
                readOnly={offline}
              />
            )}
            <MachinesPanel session={session} onSelect={setSelection} onAvailability={availability} busy={busy || offline} />
            <p className="px-4 py-3 text-xs leading-relaxed text-muted"><b className="font-semibold text-ink">{t("app.decisionSupportOnly")}.</b> {t("app.footerDisclaimer")}</p>
          </aside>
        </main>
      )}

      {toastEl}
      {setupBase && (
        <SetupDialog scenario={setupBase} busy={busy} onClose={() => setSetupBase(null)}
          onStart={async (edits) => { setSetupBase(null); await openSession(scenarioId, edits, true); }} />
      )}
    </div>
  );
}
