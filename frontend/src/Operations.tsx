import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { go, type Route } from "./App";
import AssumptionsView from "./components/AssumptionsView";
import FieldReport, { RoadsToCheck } from "./components/FieldReport";
import MapView from "./components/MapView";
import { AccessTable, HistoryList, InspectCard, MachinesPanel, StatusStrip } from "./components/Panels";
import RecommendationPanel from "./components/RecommendationPanel";
import SetupDialog from "./components/SetupDialog";
import TopBar from "./components/TopBar";
import { useI18n } from "./i18n";
import { api, ApiError } from "./lib/api";
import { errorText } from "./lib/explain";
import { ageText } from "./lib/format";
import { loadSnapshot, saveSnapshot, useFieldQueue, useOnline } from "./lib/useFieldQueue";
import type { Beneficiary, ClearanceAction, Comparison, Recommendations, Scenario, Selection, SensitivityReport, SessionEdits, SessionView, WhatIfReport, ScenarioSummary } from "./lib/types";

const ComparisonView = lazy(() => import("./components/ComparisonView"));

type Tab = "access" | "history" | "comparison" | "assumptions";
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

export default function Operations({ mode }: { mode: Exclude<Route, "landing"> }) {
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

  const scenarioPicker = (
    <label className="flex min-w-0 items-center gap-2 text-sm">
      <span className="text-muted">{t("app.scenario")}</span>
      <select aria-label={t("app.scenario")} value={scenarioId} onChange={(e) => setScenarioId(e.target.value)} disabled={busy || offline}
        className="field max-w-[22rem] py-1 min-h-0">
        {scenarios.length === 0 && <option value={scenarioId}>{scenarioId}</option>}
        {scenarios.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
      </select>
    </label>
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
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span className="text-muted">{t("field.operation")}: <b className="text-ink">{session.scenario.meta.title}</b></span>
                <button className="btn btn-secondary btn-sm" onClick={() => setFieldMap((v) => !v)} aria-expanded={fieldMap}>
                  {fieldMap ? t("field.hideMap") : t("field.pickOnMap")}
                </button>
              </div>
              {fieldMap && (
                <div className="relative h-[45vh] min-h-[280px] overflow-hidden rounded-[6px] border border-line">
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
  const tabs: [Tab, string][] = [
    ["access", `${t("tab.access")} (${session?.access.length ?? 0})`],
    ["history", `${t("tab.history")} (${session?.history.length ?? 0})`],
    ["comparison", t("tab.comparison")],
    ["assumptions", t("tab.assumptions")],
  ];
  return (
    <div className="flex min-h-screen flex-col">
      <TopBar route="console" online={online} busy={busy} pending={queue.counts.pending} />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-white px-3 py-2 sm:px-4">
        {scenarioPicker}
        <button onClick={openSetup} disabled={busy || offline} className="btn btn-secondary btn-sm">{t("app.editScenario")}</button>
        <button onClick={() => { if (confirm(t("app.resetConfirm"))) void openSession(scenarioId, undefined, true); }} disabled={busy || offline}
          className="btn btn-ghost btn-sm">{t("app.reset")}</button>
        <button onClick={() => (fieldOpen ? setFieldOpen(false) : openField(selection?.type === "segment" ? selection.id : null))}
          aria-pressed={fieldOpen} className={`btn btn-sm ${fieldOpen ? "btn-primary" : "btn-secondary"}`}>
          {t("app.fieldReport")}{queue.counts.pending ? ` (${tn("app.pendingCount", queue.counts.pending)})` : ""}
        </button>
        <span className="ml-auto hidden text-xs text-muted md:inline" title={t("common.simulationTitle")}>{t("app.decisionSupportOnly")}</span>
      </div>
      {banners}

      {!session && !fatal && <div className="flex flex-1 items-center justify-center text-muted" role="status">{t("app.loadingScenario")}</div>}

      {session && (
        <main id="main" tabIndex={-1} className="grid flex-1 grid-cols-1 items-start gap-3 p-3 outline-none lg:grid-cols-[minmax(0,64fr)_minmax(0,36fr)] lg:gap-4 lg:p-4">
          <div className="order-1 flex min-w-0 flex-col gap-3 lg:col-start-1 lg:row-start-1">
            <StatusStrip session={session} pending={queue.counts.pending} offline={offline} recs={recs} />
            <div className="relative h-[52vh] min-h-[340px] overflow-hidden rounded-[6px] border border-line bg-white lg:h-[58vh]">
              <MapView session={session} recommendation={rec} selection={selection} onSelect={onMapSelect} />
              <InspectCard session={session} selection={selection} onClose={() => setSelection(null)} onReport={openField}
                onResolve={resolve} readOnly={offline} busy={busy} />
            </div>
          </div>
          <section className="panel order-3 min-w-0 lg:order-none lg:col-start-1 lg:row-start-2">
            <div role="tablist" aria-label={t("tab.label")} className="flex overflow-x-auto border-b border-line text-sm">
              {tabs.map(([k, label]) => (
                <button key={k} role="tab" id={`tab-${k}`} aria-selected={tab === k} aria-controls={`panel-${k}`} onClick={() => setTab(k)}
                  className={`-mb-px whitespace-nowrap border-b-2 px-4 py-2.5 ${tab === k ? "border-accent font-medium text-ink" : "border-transparent text-muted hover:text-ink"}`}>
                  {label}
                </button>
              ))}
            </div>
            <div className="p-3 sm:p-4" role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
              {tab === "access" && <AccessTable session={session} onSelect={setSelection} />}
              {tab === "history" && <HistoryList session={session} />}
              {tab === "comparison" && (
                <Suspense fallback={<p className="text-sm text-muted" role="status">{t("common.loading")}</p>}>
                  <ComparisonView comparison={comparison} runner={runner} busy={busy || offline} onRun={runComparison} />
                </Suspense>
              )}
              {tab === "assumptions" && <AssumptionsView session={session} />}
            </div>
          </section>
          <aside aria-label={t("app.decisionPanel")} className="order-2 flex min-w-0 flex-col gap-3 lg:order-none lg:sticky lg:top-3 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:max-h-[calc(100vh-1.5rem)] lg:overflow-y-auto">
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
            <p className="px-1 text-xs leading-relaxed text-muted">{t("app.footerDisclaimer")}</p>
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

