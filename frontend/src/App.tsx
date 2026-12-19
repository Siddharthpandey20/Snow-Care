import { useCallback, useEffect, useState } from "react";
import AssumptionsView from "./components/AssumptionsView";
import ComparisonView from "./components/ComparisonView";
import MapView from "./components/MapView";
import { AccessTable, HistoryList, InspectCard, MachinesPanel, SituationStrip } from "./components/Panels";
import RecommendationPanel from "./components/RecommendationPanel";
import SetupDialog from "./components/SetupDialog";
import { api, ApiError } from "./lib/api";
import { simTime } from "./lib/format";
import type { ClearanceAction, Comparison, Recommendations, Scenario, ScenarioSummary, Selection, SessionEdits, SessionView } from "./lib/types";

type Tab = "access" | "history" | "comparison" | "assumptions";
type Toast = { kind: "ok" | "error"; text: string } | null;

export default function App() {
  const [scenarios, setScenarios] = useState<ScenarioSummary[]>([]);
  const [scenarioId, setScenarioId] = useState<string>(() => new URLSearchParams(location.search).get("scenario") ?? "kupwara-1m");
  const [session, setSession] = useState<SessionView | null>(null);
  const [recs, setRecs] = useState<Recommendations | null>(null);
  const [machineId, setMachineId] = useState<string | null>(null);
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [runner, setRunner] = useState<string | null>(null);
  const [selection, setSelection] = useState<Selection>(null);
  const [tab, setTab] = useState<Tab>("access");
  const [busy, setBusy] = useState(false);
  const [fatal, setFatal] = useState<string | null>(null);
  const [toast, setToast] = useState<Toast>(null);
  const [setupBase, setSetupBase] = useState<Scenario | null>(null);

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

  const startSession = useCallback(async (id: string, edits?: SessionEdits) => {
    setBusy(true);
    setFatal(null);
    try {
      const s = await api.createSession(id, edits);
      setSession(s);
      setComparison(null);
      setRunner(null);
      setSelection(null);
      setMachineId(null);
      await refreshRecs(s, null);
      const url = new URL(location.href);
      url.searchParams.set("scenario", id);
      history.replaceState(null, "", url);
    } catch (e) {
      setFatal(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [refreshRecs]);

  useEffect(() => {
    api.scenarios().then((r) => setScenarios(r.scenarios)).catch((e) => setFatal(e.message));
  }, []);
  useEffect(() => {
    void startSession(scenarioId);
  }, [scenarioId, startSession]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.kind === "error" ? 8000 : 4500);
    return () => clearTimeout(t);
  }, [toast]);

  const act = async (fn: () => Promise<{ session: SessionView; newly_accessible?: string[] }>, okText: (r: { newly_accessible?: string[] }) => string) => {
    if (!session) return;
    setBusy(true);
    try {
      const r = await fn();
      setSession(r.session);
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

  const openSetup = async () => {
    try {
      const r = await fetch(`${(import.meta.env.VITE_API_BASE as string | undefined) ?? ""}/api/scenarios/${scenarioId}`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      setSetupBase((await r.json()).scenario as Scenario);
    } catch (e) {
      fail(e);
    }
  };

  const clock = session ? Math.min(...session.machines.filter((m) => m.available).map((m) => m.clock_min), Infinity) : 0;
  const rec = recs?.recommendation ?? null;

  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-30 flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-slate-800 bg-slate-950/95 px-3 py-2 backdrop-blur sm:px-4">
        <div className="flex items-center gap-2">
          <img src="/favicon.svg" alt="" className="h-7 w-7" />
          <div className="leading-tight">
            <div className="font-bold tracking-tight">SnowCare</div>
            <div className="text-[11px] text-slate-400">District Operations</div>
          </div>
        </div>
        <label className="flex items-center gap-2 text-xs text-slate-400">
          <span className="hidden sm:inline">Scenario</span>
          <select value={scenarioId} onChange={(e) => setScenarioId(e.target.value)} disabled={busy}
            className="max-w-[20rem] rounded border border-slate-700 bg-slate-900 px-2 py-1 text-sm text-slate-100">
            {scenarios.length === 0 && <option value={scenarioId}>{scenarioId}</option>}
            {scenarios.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
          </select>
        </label>
        <button onClick={openSetup} disabled={busy} className="rounded border border-slate-700 px-2 py-1 text-xs hover:bg-slate-800">Edit scenario…</button>
        <button onClick={() => startSession(scenarioId)} disabled={busy} className="rounded border border-slate-700 px-2 py-1 text-xs hover:bg-slate-800">Reset</button>
        <div className="ml-auto flex items-center gap-2 text-xs">
          <span className="rounded border border-amber-500/50 bg-amber-500/10 px-2 py-0.5 font-semibold uppercase tracking-wide text-amber-200" title="All roads, machines and medical requirements are simulated">
            Simulation · synthetic data
          </span>
          {session && <span className="font-mono text-slate-300" title="Simulated time since scenario start">{simTime(clock === Infinity ? 0 : clock)}</span>}
          {busy && <span className="text-slate-400" role="status">working…</span>}
        </div>
      </header>

      {fatal && (
        <div className="m-4 rounded-lg border border-red-500/50 bg-red-500/10 p-4 text-sm text-red-200" role="alert">
          <b>Could not load SnowCare.</b> {fatal}
          <button onClick={() => startSession(scenarioId)} className="ml-3 rounded border border-red-400/60 px-2 py-0.5">Retry</button>
        </div>
      )}

      {!session && !fatal && <div className="flex flex-1 items-center justify-center text-slate-400" role="status">Loading scenario…</div>}

      {session && (
        <main className="grid flex-1 grid-cols-1 items-start gap-3 p-3 lg:grid-cols-[minmax(0,65fr)_minmax(0,35fr)]">
          <div className="order-1 flex min-w-0 flex-col gap-3 lg:col-start-1 lg:row-start-1">
            <SituationStrip session={session} />
            <div className="relative h-[55vh] min-h-[340px] overflow-hidden rounded-lg border border-slate-800 lg:h-[62vh]">
              <MapView session={session} recommendation={rec} selection={selection} onSelect={setSelection} />
              <InspectCard session={session} selection={selection} onClose={() => setSelection(null)} />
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
                {tab === "comparison" && <ComparisonView comparison={comparison} runner={runner} busy={busy} onRun={runComparison} />}
                {tab === "assumptions" && <AssumptionsView session={session} />}
              </div>
            </section>
          <aside className="order-2 flex min-w-0 flex-col gap-4 lg:order-none lg:sticky lg:top-14 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:max-h-[calc(100vh-4.5rem)] lg:overflow-y-auto lg:pr-1">
            <RecommendationPanel
              session={session}
              recs={recs}
              busy={busy}
              machineId={machineId}
              onPickMachine={(id) => { setMachineId(id); void refreshRecs(session, id).catch(fail); }}
              onApprove={approve}
              onReject={reject}
              onOverride={override}
              onComplete={complete}
              onFocusSegment={(id) => setSelection({ type: "segment", id })}
            />
            <MachinesPanel session={session} onSelect={setSelection} />
            <p className="text-[11px] leading-snug text-slate-500">
              SnowCare recommends; people decide. It does not replace JKSDMA or district control rooms, triage patients or dispatch ambulances.
              Road geometry is schematic and all medical requirements are synthetic.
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
          onStart={async (edits) => { setSetupBase(null); await startSession(scenarioId, edits); }} />
      )}
    </div>
  );
}
