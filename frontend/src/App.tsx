import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import AssumptionsView from "./components/AssumptionsView";
import FieldReport from "./components/FieldReport";
import MapView from "./components/MapView";
import { AccessTable, HistoryList, InspectCard, MachinesPanel, OpsOverview } from "./components/Panels";
import RecommendationPanel from "./components/RecommendationPanel";
import SetupDialog from "./components/SetupDialog";
import { api, ApiError } from "./lib/api";
import { ageText } from "./lib/format";
import { loadSnapshot, saveSnapshot, useFieldQueue, useOnline } from "./lib/useFieldQueue";
import type { Beneficiary, ClearanceAction, Comparison, Recommendations, Scenario, ScenarioSummary, Selection, SensitivityReport, SessionEdits, SessionView, WhatIfReport } from "./lib/types";

const ComparisonView = lazy(() => import("./components/ComparisonView"));

type Tab = "access" | "history" | "comparison" | "assumptions";
type Toast = { kind: "ok" | "error"; text: string } | null;

const SESSION_KEY = "snowcare.session";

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

function rememberedSession(scenarioId: string): string | null {
  const fromUrl = new URLSearchParams(location.search).get("session");
  if (fromUrl) return fromUrl;
  try {
    const saved = JSON.parse(localStorage.getItem(SESSION_KEY) ?? "null") as { id: string; scenarioId: string } | null;
    return saved && saved.scenarioId === scenarioId ? saved.id : null;
  } catch {
    return null;
  }
}

export default function App() {
  const [scenarios, setScenarios] = useState<ScenarioSummary[]>([]);
  const [scenarioId, setScenarioId] = useState<string>(() => new URLSearchParams(location.search).get("scenario") ?? "kupwara-1m");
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
  const [fatal, setFatal] = useState<string | null>(null);
  const [toast, setToast] = useState<Toast>(null);
  const [setupBase, setSetupBase] = useState<Scenario | null>(null);
  const [snapshotAt, setSnapshotAt] = useState<string | null>(null); // set while showing last-known state offline
  const [fieldOpen, setFieldOpen] = useState(false);
  const [fieldSegment, setFieldSegment] = useState<string | null>(null);
  const online = useOnline();
  const offline = !online || snapshotAt !== null;

  const setSession = useCallback((s: SessionView) => {
    setSessionState(s);
    setSnapshotAt(null);
    void saveSnapshot(s).catch(() => undefined);
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify({ id: s.id, scenarioId: s.scenario_id }));
    } catch { /* storage unavailable */ }
  }, []);

  const fail = useCallback((e: unknown) => {
    const msg = e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e);
    setToast({ kind: "error", text: msg });
  }, []);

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
    setSensitivity(null); setWhatIf(null);
    setSelection(null);
    setMachineId(null);
  };

  const showSnapshot = useCallback(async (reason: string) => {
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
      if (e instanceof ApiError && e.status === 0) await showSnapshot("You are offline and this device has no saved copy of an operation yet. Connect once to load it.");
      else setFatal(e instanceof Error ? e.message : String(e));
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
    const t = setTimeout(() => setToast(null), toast.kind === "error" ? 8000 : 4500);
    return () => clearTimeout(t);
  }, [toast]);

  type ActResult = { session: SessionView; newly_accessible?: string[]; lost_access?: string[]; aborted_action?: string | null };
  const act = async (fn: () => Promise<ActResult>, okText: (r: ActResult) => string) => {
    if (!session) return;
    setBusy(true);
    try {
      const r = await fn();
      setSession(r.session);
      setSensitivity(null); setWhatIf(null);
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

  const approve = (a: ClearanceAction) =>
    act(() => api.approve(session!.id, { machine_id: a.machine_id, segment_id: a.segment_id, state_version: recs!.state_version }),
      () => `Approved ${a.segment_id} for ${a.machine_id}. Mark it complete when the crew reports the road open.`);
  const reject = (a: ClearanceAction, reason: string) =>
    act(() => api.reject(session!.id, { machine_id: a.machine_id, segment_id: a.segment_id, reason, state_version: recs!.state_version }),
      () => `Rejected ${a.segment_id}. Recommendations re-ranked without it.`);
  const override = (mid: string, seg: string, reason: string) =>
    act(() => api.override(session!.id, { machine_id: mid, segment_id: seg, reason, state_version: recs!.state_version }),
      () => `Override recorded: ${seg} assigned to ${mid}.`);
  const complete = (actionId: string, actual?: number) =>
    act(() => api.complete(session!.id, { action_id: actionId, state_version: session!.version, actual_total_min: actual }),
      (r) => r.newly_accessible?.length ? `Road cleared. Facility access restored for ${r.newly_accessible.join(", ")}.` : "Road cleared. Access and recommendations recalculated.");
  const resolve = (segmentId: string, b: { status: "open" | "blocked" | "unknown"; reason: string; snow_depth_m?: number; observation_ids: string[] }) =>
    act(() => api.resolve(session!.id, segmentId, { ...b, state_version: session!.version }),
      (r) => [`${segmentId} set to ${b.status}. Recommendations recalculated.`,
        r.newly_accessible?.length ? `Access restored: ${r.newly_accessible.join(", ")}.` : "",
        r.lost_access?.length ? `Access lost: ${r.lost_access.join(", ")}.` : ""].filter(Boolean).join(" "));
  const availability = (mid: string, available: boolean, reason: string) =>
    act(() => api.machineAvailability(session!.id, mid, { available, reason, state_version: session!.version }),
      (r) => available ? `${mid} is back in service.` : `${mid} marked unavailable.${r.aborted_action ? ` ${r.aborted_action} aborted; its road is blocked again.` : ""} Plan recalculated.`);

  const runComparison = async () => {
    if (!session) return;
    setBusy(true);
    try {
      const r = await api.simulate(session.id);
      setComparison(r.comparison);
      setRunner(r.runner);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const runSensitivity = async () => {
    if (!session || !recs?.machine_id) return;
    setBusy(true);
    try {
      setSensitivity(await api.sensitivity(session.id, recs.machine_id));
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const runWhatIf = async () => {
    if (!session || !recs?.machine_id) return;
    setBusy(true);
    try {
      setWhatIf(await api.whatif(session.id, recs.machine_id));
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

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
    setFieldOpen(true);
  };
  const onMapSelect = (s: Selection) => {
    setSelection(s);
    if (fieldOpen && s?.type === "segment") setFieldSegment(s.id);
  };

  const rec = recs?.recommendation ?? null;

  return (
    <div className="flex min-h-screen flex-col">
      <header className="z-30 lg:sticky lg:top-0 flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-slate-800 bg-slate-950/95 px-3 py-2 backdrop-blur sm:px-4">
        <div className="flex items-center gap-2">
          <img src="/favicon.svg" alt="" className="h-7 w-7" />
          <div className="leading-tight">
            <h1 className="font-bold tracking-tight">SnowCare</h1>
            <div className="text-[11px] text-slate-400">District Operations</div>
          </div>
        </div>
        <label className="flex items-center gap-2 text-xs text-slate-400">
          <span className="hidden sm:inline">Scenario</span>
          <select aria-label="Scenario" value={scenarioId} onChange={(e) => setScenarioId(e.target.value)} disabled={busy || offline}
            className="max-w-[20rem] rounded border border-slate-700 bg-slate-900 px-2 py-1 text-sm text-slate-100">
            {scenarios.length === 0 && <option value={scenarioId}>{scenarioId}</option>}
            {scenarios.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
          </select>
        </label>
        <button onClick={openSetup} disabled={busy || offline} className="rounded border border-slate-700 px-2 py-1 text-xs hover:bg-slate-800 disabled:opacity-50">Edit scenario…</button>
        <button onClick={() => openSession(scenarioId, undefined, true)} disabled={busy || offline} className="rounded border border-slate-700 px-2 py-1 text-xs hover:bg-slate-800 disabled:opacity-50">Reset</button>
        <button onClick={() => (fieldOpen ? setFieldOpen(false) : openField(selection?.type === "segment" ? selection.id : null))}
          className={`rounded border px-2 py-1 text-xs ${fieldOpen ? "border-sky-400 bg-sky-500/15 text-sky-200" : "border-sky-500/50 text-sky-200 hover:bg-sky-500/10"}`}>
          Field report{queue.counts.pending ? ` (${queue.counts.pending} pending)` : ""}
        </button>
        <div className="ml-auto flex items-center gap-2 text-xs">
          <span data-testid="net-status" className={`rounded px-2 py-0.5 font-semibold ${online ? "text-emerald-300" : "bg-amber-500/20 text-amber-200"}`}>
            {online ? "● Online" : "● Offline"}
          </span>
          <span className="rounded border border-amber-500/50 bg-amber-500/10 px-2 py-0.5 font-semibold uppercase tracking-wide text-amber-200" title="All roads, machines and medical requirements are simulated">
            Simulation · synthetic data
          </span>
          {busy && <span className="text-slate-400" role="status">working…</span>}
        </div>
      </header>

      {offline && session && (
        <div role="status" data-testid="offline-banner" className="border-b border-amber-500/40 bg-amber-500/10 px-4 py-1.5 text-xs text-amber-100">
          {snapshotAt === "bundled" ? "Offline: showing the road network bundled with the app (no operation saved on this device yet)."
            : snapshotAt ? `Offline: showing the last copy saved on this device (${ageText(snapshotAt)}).` : "Offline."} Approvals and planning need a
          connection. Field reports are saved on this device and sent automatically when the connection returns.
        </div>
      )}

      {fatal && (
        <div className="m-4 rounded-lg border border-red-500/50 bg-red-500/10 p-4 text-sm text-red-200" role="alert">
          <b>Could not load SnowCare.</b> {fatal}
          <button onClick={() => openSession(scenarioId)} className="ml-3 rounded border border-red-400/60 px-2 py-0.5">Retry</button>
        </div>
      )}

      {!session && !fatal && <div className="flex flex-1 items-center justify-center text-slate-400" role="status">Loading scenario…</div>}

      {session && (
        <main className="grid flex-1 grid-cols-1 items-start gap-3 p-3 lg:grid-cols-[minmax(0,65fr)_minmax(0,35fr)]">
          <div className="order-1 flex min-w-0 flex-col gap-3 lg:col-start-1 lg:row-start-1">
            <OpsOverview session={session} pending={queue.counts.pending} offline={offline} />
            <div className="relative h-[55vh] min-h-[340px] overflow-hidden rounded-lg border border-slate-800 lg:h-[60vh]">
              <MapView session={session} recommendation={rec} selection={selection} onSelect={onMapSelect} />
              <InspectCard session={session} selection={selection} onClose={() => setSelection(null)} onReport={openField}
                onResolve={resolve} readOnly={offline} busy={busy} />
            </div>
          </div>
          <section className="order-3 min-w-0 rounded-lg border border-slate-800 bg-slate-950 lg:order-none lg:col-start-1 lg:row-start-2">
            <div role="tablist" className="flex overflow-x-auto border-b border-slate-800 text-sm">
              {([
                ["access", `Patient access (${session.access.length})`],
                ["history", `Clearance history (${session.history.length})`],
                ["comparison", "Baseline comparison"],
                ["assumptions", "Assumptions & data"],
              ] as [Tab, string][]).map(([k, label]) => (
                <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
                  className={`whitespace-nowrap px-4 py-2 ${tab === k ? "border-b-2 border-sky-400 text-slate-100" : "text-slate-400 hover:text-slate-200"}`}>
                  {label}
                </button>
              ))}
            </div>
            <div className="p-3">
              {tab === "access" && <AccessTable session={session} onSelect={setSelection} />}
              {tab === "history" && <HistoryList session={session} />}
              {tab === "comparison" && (
                <Suspense fallback={<p className="text-sm text-slate-400" role="status">Loading comparison…</p>}>
                  <ComparisonView comparison={comparison} runner={runner} busy={busy || offline} onRun={runComparison} />
                </Suspense>
              )}
              {tab === "assumptions" && <AssumptionsView session={session} />}
            </div>
          </section>
          <aside className="order-2 flex min-w-0 flex-col gap-4 lg:order-none lg:sticky lg:top-14 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:max-h-[calc(100vh-4.5rem)] lg:overflow-y-auto lg:pr-1">
            {fieldOpen && (
              <FieldReport scenario={session.scenario} segmentId={fieldSegment} online={online} reporter={queue.reporter} records={queue.records}
                counts={queue.counts} syncing={queue.syncing} lastSync={queue.lastSync} onSave={queue.add} onSync={() => void queue.sync()}
                onClose={() => setFieldOpen(false)} sessionId={session.id} onResend={queue.resend} />
            )}
            {offline && !recs ? (
              <div className="rounded-lg border border-slate-700 bg-slate-900/60 p-4 text-sm text-slate-300">
                Recommendations are computed by the server and need a connection. The map shows the last saved state of the operation.
              </div>
            ) : (
              <RecommendationPanel
                session={session}
                recs={recs}
                busy={busy}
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
            <p className="text-[11px] leading-snug text-slate-500">
              SnowCare recommends; people decide. It does not replace JKSDMA or district control rooms, triage patients or dispatch ambulances.
              Road lines are reconstructed or synthetic, and all medical requirements are synthetic.
            </p>
          </aside>
        </main>
      )}

      {toast && (
        <div role={toast.kind === "error" ? "alert" : "status"}
          className={`fixed bottom-4 left-1/2 z-50 w-[min(36rem,calc(100%-2rem))] -translate-x-1/2 rounded-lg border px-4 py-3 text-sm shadow-xl ${
            toast.kind === "error" ? "border-red-500/60 bg-red-950 text-red-100" : "border-emerald-500/50 bg-emerald-950 text-emerald-100"}`}>
          {toast.text}
        </div>
      )}

      {setupBase && (
        <SetupDialog scenario={setupBase} busy={busy} onClose={() => setSetupBase(null)}
          onStart={async (edits) => { setSetupBase(null); await openSession(scenarioId, edits, true); }} />
      )}
    </div>
  );
}
