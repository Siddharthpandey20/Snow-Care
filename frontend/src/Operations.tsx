import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { go, type Route } from "./App";
import AssumptionsView from "./components/AssumptionsView";
import FieldReport, { RoadsToCheck } from "./components/FieldReport";
import MapView, { useMapOff } from "./components/MapSlot";
import { AccessTable, HistoryList, InspectCard, MachinesPanel } from "./components/Panels";
import SituationBoard, { type Attention } from "./components/SituationBoard";
import RecommendationPanel from "./components/RecommendationPanel";
import SetupDialog from "./components/SetupDialog";
import TimelineView from "./components/TimelineView";
import TopBar from "./components/TopBar";
import { useI18n } from "./i18n";
import type { Key } from "./i18n/messages";
import { api, ApiError } from "./lib/api";
import { errorText } from "./lib/explain";
import { ageText, simTime } from "./lib/format";
import { currentLink, forgetLink, isLinkRefusal, linkFromLocation, markRefused, rememberLink, scrubbedHash, storedLink } from "./lib/fieldLink";
import { wallTime } from "./lib/format";
import { loadSnapshot, saveSnapshot, useFieldQueue, useOnline } from "./lib/useFieldQueue";
import { useOfflineReady } from "./lib/useOfflineReady";
import type { Beneficiary, ClearanceAction, Comparison, Recommendations, Scenario, Selection, SensitivityReport, SessionEdits, SessionView, WhatIfReport, ScenarioSummary, VersionChange } from "./lib/types";

const ComparisonView = lazy(() => import("./components/ComparisonView"));
const ShareDialog = lazy(() => import("./components/ShareDialog"));

type Tab = "access" | "timeline" | "history" | "comparison" | "assumptions";
type Toast = { kind: "ok" | "error"; text: string } | null;

const SESSION_KEY = "snowcare.session";
const POLL_MS = 20_000;
const SAVED_COPY_AFTER_MS = 1_500; // field page: show this phone's saved copy if the live one takes longer
const RETRY_SAVED_COPY_MS = 45_000;

const EMPTY_METRICS: SessionView["metrics"] = {
  requirements_total: 0, initially_accessible: 0, restored_access: 0, restored_before_deadline: 0, time_critical_total: 0,
  time_critical_before_deadline: 0, still_unreachable: 0, weighted_access_restored: 0, cleared_links: 0, total_clearance_min: 0,
  total_travel_min: 0, total_operational_min: 0, machine_utilisation: 0, makespan_min: 0,
};

/** The road-only view a field link returns carries no figures; give it empty ones so shared components render. */
function fieldLinkView(s: SessionView): SessionView {
  return { ...s, metrics: s.metrics ?? EMPTY_METRICS, access: s.access ?? [], history: s.history ?? [] };
}

/**
 * Field mode opened from a link the control room shared: read the key from the address, keep it on the device,
 * and take it out of the address bar. Without a link in the address, reopen the last linked operation, if any.
 */
function initialLinkOp(mode: string): string | null {
  if (mode !== "field") return null;
  const fromUrl = linkFromLocation(location);
  if (fromUrl) {
    rememberLink({ op: fromUrl.op, key: fromUrl.key });
    history.replaceState(null, "", location.pathname + location.search + scrubbedHash(fromUrl.op));
    return fromUrl.op;
  }
  const op = urlParam("op");
  if (op && storedLink(op)) return op;
  return currentLink()?.op ?? null;
}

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
    metrics: EMPTY_METRICS,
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
  const mapOff = useMapOff();
  const [busy, setBusy] = useState(false);
  const [fatal, setFatal] = useState<{ code: string; message: string } | null>(null);
  const [toast, setToast] = useState<Toast>(null);
  const [setupBase, setSetupBase] = useState<Scenario | null>(null);
  const [snapshotAt, setSnapshotAt] = useState<string | null>(null); // set while showing last-known state offline
  const [loadingLive, setLoadingLive] = useState(false); // a saved copy is shown while the live operation loads
  const [fieldOpen, setFieldOpen] = useState(false);
  const [fieldSegment, setFieldSegment] = useState<string | null>(null);
  // Counts picks, so choosing the same road again still brings the form back after a saved report.
  const [fieldPick, setFieldPick] = useState(0);
  const pickField = (id: string | null) => { setFieldSegment(id); setFieldPick((n) => n + 1); };
  const [remoteVersion, setRemoteVersion] = useState<number | null>(null); // a newer version seen on the server
  const [remoteChanges, setRemoteChanges] = useState<{ list: VersionChange[]; more: number }>({ list: [], more: 0 });
  const [fieldMap, setFieldMap] = useState(false);
  const [linkOp, setLinkOp] = useState<string | null>(() => initialLinkOp(mode));
  const [linkRefused, setLinkRefused] = useState<string | null>(() => (linkOp ? storedLink(linkOp)?.refused ?? null : null));
  const [shareOpen, setShareOpen] = useState(false);
  const [linkEpoch, setLinkEpoch] = useState(0); // changes each time a field link's key is accepted
  const online = useOnline();
  const readiness = useOfflineReady(online);
  const offline = !online || snapshotAt !== null;
  const shown = useRef<SessionView | null>(null);
  shown.current = session;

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

  const showSnapshot = useCallback(async (reason: { code: string; message: string }, onlyOperation?: string) => {
    const snap = await loadSnapshot().catch(() => undefined);
    if (onlyOperation !== undefined) {
      // A field link shows only its own operation, never another one saved on this device.
      if (snap && snap.session.id === onlyOperation) {
        setSessionState(snap.session);
        setRecs(null);
        setSnapshotAt(snap.savedAt);
        return true;
      }
      setFatal(reason);
      return false;
    }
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

  /** Load the road-only view of the operation a field link opens. Never creates or opens anything else. */
  const openFieldLink = useCallback(async (op: string, quiet = false) => {
    const link = storedLink(op);
    if (!link) {
      setLinkRefused("field_link_required");
      return;
    }
    if (!quiet) setBusy(true);
    setFatal(null);
    try {
      const live = api.fieldSession(op, link.key);
      // Weak signal: if the live copy is slow and this phone has its own saved copy of this operation,
      // show that straight away (labelled as such) so the crew can start reporting.
      if (!quiet && !shown.current) {
        const settled = await Promise.race([live.then(() => true, () => true), new Promise<boolean>((r) => setTimeout(() => r(false), SAVED_COPY_AFTER_MS))]);
        if (!settled) {
          const snap = await loadSnapshot().catch(() => undefined);
          if (snap && snap.session.id === op && !shown.current) {
            setSessionState(snap.session);
            setSnapshotAt(snap.savedAt);
            setLoadingLive(true);
          }
        }
      }
      const s = fieldLinkView(await live);
      setSessionState(s);
      setSnapshotAt(null);
      void saveSnapshot(s).catch(() => undefined);
      rememberLink({ op, key: link.key, label: s.field_link?.label, expires_at: s.field_link?.expires_at });
      setLinkRefused(null);
      setLinkEpoch((n) => n + 1);
    } catch (e) {
      if (e instanceof ApiError && isLinkRefusal(e.code)) {
        markRefused(op, e.code);
        setLinkRefused(e.code);
        if (!quiet) await showSnapshot({ code: e.code, message: e.message }, op);
      } else if (e instanceof ApiError && e.status === 0) {
        if (!quiet) await showSnapshot({ code: "offline_no_copy", message: "" }, op);
      } else if (!quiet) {
        setFatal(e instanceof ApiError ? { code: e.code, message: e.message } : { code: "", message: e instanceof Error ? e.message : String(e) });
      }
    } finally {
      setLoadingLive(false);
      if (!quiet) setBusy(false);
    }
  }, [showSnapshot]);

  // A new link opened in a tab that is already showing field mode changes only the fragment: pick it up.
  useEffect(() => {
    if (mode !== "field") return;
    const onHash = () => {
      const fromUrl = linkFromLocation(location);
      if (!fromUrl) return;
      rememberLink({ op: fromUrl.op, key: fromUrl.key });
      history.replaceState(null, "", location.pathname + location.search + scrubbedHash(fromUrl.op));
      setLinkRefused(null);
      if (fromUrl.op === linkOp) void openFieldLink(fromUrl.op);
      else {
        setSessionState(null);
        setLinkOp(fromUrl.op);
      }
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [mode, linkOp, openFieldLink]);

  const queue = useFieldQueue(session?.id || null, online, (s) => {
    if (linkOp) {
      const v = fieldLinkView(s);
      setSessionState(v);
      void saveSnapshot(v).catch(() => undefined);
      return;
    }
    setSession(s);
    void refreshRecs(s, machineId).catch(() => undefined);
  }, (op, code) => { if (op === linkOp) setLinkRefused(code); });
  // Reports kept on the phone while a link was refused go out as soon as a valid link is accepted.
  const syncQueue = queue.sync;
  useEffect(() => {
    if (linkEpoch > 0) void syncQueue();
  }, [linkEpoch, syncQueue]);

  useEffect(() => {
    if (mode === "field") return; // field mode needs no scenario list (and a field link may not read it)
    api.scenarios().then((r) => setScenarios(r.scenarios)).catch(() => undefined);
  }, [mode]);
  useEffect(() => {
    if (linkOp) void openFieldLink(linkOp);
    else void openSession(scenarioId);
  }, [scenarioId, openSession, linkOp, openFieldLink]);
  // Coming back online after showing the offline copy: reload the live operation.
  const wasOffline = useRef(false);
  useEffect(() => {
    if (!online) wasOffline.current = true;
    else if (wasOffline.current) {
      wasOffline.current = false;
      if (linkOp) void openFieldLink(linkOp, !!session && !snapshotAt);
      else if (snapshotAt || !session) void openSession(scenarioId);
    }
  }, [online, snapshotAt, session, scenarioId, openSession, linkOp, openFieldLink]);
  // Showing a saved copy although the device reports a connection (the server did not answer, often a
  // weak signal): keep trying in the background. Coming back "online" never fires in this case.
  useEffect(() => {
    if (!online || !snapshotAt || loadingLive || (linkOp && linkRefused)) return;
    const id = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      if (linkOp) void openFieldLink(linkOp, true);
      else void openSession(scenarioId);
    }, RETRY_SAVED_COPY_MS);
    return () => clearInterval(id);
  }, [online, snapshotAt, loadingLive, linkOp, linkRefused, scenarioId, openFieldLink, openSession]);
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), toast.kind === "error" ? 9000 : 5000);
    return () => clearTimeout(id);
  }, [toast]);

  // Another operator or device may change the operation: check the server's version periodically and say
  // so when this screen is out of date. Nothing is applied until the operator reloads.
  useEffect(() => {
    if (!linkOp || offline) return;
    // A field crew does not decide anything, so a newer road picture is applied as soon as it arrives.
    const id = setInterval(() => { if (document.visibilityState === "visible") void openFieldLink(linkOp, true); }, POLL_MS * 3);
    return () => clearInterval(id);
  }, [linkOp, offline, openFieldLink]);
  useEffect(() => {
    if (!session?.id || offline || linkOp) return;
    const check = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const s = await api.sessionVersion(session.id, session.version);
        if (s.version !== session.version) {
          setRemoteVersion(s.version);
          setRemoteChanges({ list: s.changes ?? [], more: s.more_changes ?? 0 });
        }
      } catch { /* the next check retries */ }
    };
    const id = setInterval(check, POLL_MS);
    return () => clearInterval(id);
  }, [session?.id, session?.version, offline, linkOp]);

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
    pickField(segmentId);
    if (mode === "field") return;
    setFieldOpen(true);
  };
  const onMapSelect = (s: Selection) => {
    setSelection(s);
    if ((fieldOpen || mode === "field") && s?.type === "segment") pickField(s.id);
  };

  const rec = recs?.recommendation ?? null;
  const stale = remoteVersion !== null && session !== null && remoteVersion !== session.version;

  const banners = (
    <>
      {offline && session && !(linkOp && linkRefused && online) && (
        <div role="status" data-testid="offline-banner" className="border-b border-warn-line bg-warn-soft px-4 py-2 text-sm text-[#5c3800]">
          <b>{!online ? t("common.offline") : loadingLive ? t("app.slowLoading") : t("app.noAnswer")}.</b>{" "}
          {snapshotAt === "bundled" ? t("app.offlineBundled") : snapshotAt ? t("app.offlineSnapshot", { age: ageText(snapshotAt) }) : ""}{" "}
          {t(mode === "field" ? "app.offlineExplainField" : "app.offlineExplain")}
          {online && !loadingLive && (
            <button onClick={() => (linkOp ? openFieldLink(linkOp) : openSession(scenarioId))} disabled={busy}
              className="btn btn-secondary btn-sm ml-2" data-testid="offline-retry">{t("common.retry")}</button>
          )}
        </div>
      )}
      {stale && !offline && (
        <div role="status" data-testid="stale-banner" className="flex flex-wrap items-center gap-3 border-b border-[#b9cfe5] bg-info-soft px-4 py-2 text-sm text-[#143f66]">
          <span>
            {t("app.staleBanner", { from: session!.version, to: remoteVersion! })}
            {remoteChanges.list.length > 0 && (
              <> {t("app.staleWhat")}{" "}
                <b data-testid="stale-changes">
                  {remoteChanges.list.map((c) => [i18n.tk(`event.${c.type}`, c.type), c.segment_id, c.machine_id && `(${c.machine_id})`]
                    .filter(Boolean).join(" ")).join("; ")}
                  {remoteChanges.more > 0 && ` ${tn("sit.more", remoteChanges.more)}`}
                </b>
              </>
            )}
          </span>
          <button onClick={reloadLatest} disabled={busy} className="btn btn-secondary btn-sm">{t("app.loadLatest")}</button>
        </div>
      )}
      {fatal && (
        <div className="m-4 note note-critical" role="alert">
          <b>{t("app.loadFailed")}</b>{" "}
          {fatal.code === "offline_no_copy" ? t("app.offlineNoCopy") : isLinkRefusal(fatal.code) ? t(`link.refused.${fatal.code}` as Key) : errorText(i18n, fatal.code, fatal.message)}
          <button onClick={() => (linkOp ? openFieldLink(linkOp) : openSession(scenarioId))} className="btn btn-secondary btn-sm ml-3">{t("common.retry")}</button>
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
    const linkInfo = linkOp ? (session?.field_link ?? storedLink(linkOp)) : null;
    const leaveLink = () => {
      if (!linkOp || !confirm(t("link.leaveConfirm"))) return;
      forgetLink(linkOp);
      setLinkOp(null);
      setLinkRefused(null);
      setSessionState(null);
      history.replaceState(null, "", location.pathname + location.search + "#/field");
    };
    return (
      <div className="flex min-h-screen flex-col">
        <TopBar route="field" online={online} busy={busy} pending={queue.counts.pending} minimal={!!linkOp} />
        {banners}
        <main id="main" tabIndex={-1} className="mx-auto w-full max-w-xl flex-1 space-y-4 p-3 outline-none sm:p-4">
          {linkOp && linkRefused && (
            <div className="note note-critical" role="alert" data-testid="link-refused">
              <b>{t(`link.refused.${linkRefused}` as Key)}</b> {t("link.refusedAction")}
            </div>
          )}
          {linkOp && linkInfo?.label && !linkRefused && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-l-[3px] border-ink bg-subtle px-3 py-2 text-[13px]" data-testid="link-banner">
              <span>{t("link.banner", { label: linkInfo.label, time: linkInfo.expires_at ? wallTime(linkInfo.expires_at) : "—" })}</span>
            </div>
          )}
          {session && !linkRefused && !offline && readiness.state !== "development" && (
            // One line; what it means is a tap away, so the report form starts higher on a small screen.
            <div role="status" data-testid="offline-ready" data-state={readiness.state} data-map={readiness.map ? "yes" : "no"}
              className={`note ${readiness.state === "ready" ? "note-ok" : "note-warn"} text-[13px]`}>
              <details open={readiness.state !== "ready" || undefined}>
                <summary className="cursor-pointer"><b>{readiness.state === "ready" ? "✓ " : ""}{t(`ready.${readiness.state}` as Key)}</b></summary>
                <p className="mt-1">{t(readiness.state === "ready" ? (readiness.map ? (linkOp ? "ready.readyHelp" : "ready.readyHelpPage") : "ready.readyNoMap") : `ready.${readiness.state}Help` as Key)}</p>
              </details>
            </div>
          )}
          {!session && !fatal && !linkRefused && <p className="text-muted" role="status">{t("app.loadingScenario")}</p>}
          {!session && linkOp && linkRefused && (
            <p className="text-sm text-muted">{t("link.scanHint")}</p>
          )}
          {session && (
            <>
              <div className="flex items-end justify-between gap-3 border-b-2 border-ink pb-2">
                <div className="min-w-0">
                  <div className="kpi-label">{t("field.operation")}</div>
                  <div className="display text-[18px] text-ink" lang="en">{session.scenario.meta.title}</div>
                </div>
                <button className="btn btn-secondary min-h-11 shrink-0" onClick={() => setFieldMap((v) => !v)} aria-expanded={fieldMap}>
                  {fieldMap ? t("field.hideMap") : t("field.pickOnMap")}
                </button>
              </div>
              {fieldMap && (
                <div className="relative h-[50vh] min-h-[300px] overflow-hidden border border-ink">
                  <MapView session={session} recommendation={null} selection={selection} onSelect={onMapSelect} compact />
                </div>
              )}
              <RoadsToCheck session={session} assigned={session.field_link?.segments ?? []} part="assigned" onPick={(id) => { pickField(id); document.getElementById("field-h")?.scrollIntoView({ block: "start" }); }} />
              <FieldReport scenario={session.scenario} segmentId={fieldSegment} pick={fieldPick} online={online} reporter={queue.reporter} records={queue.records}
                counts={queue.counts} syncing={queue.syncing} lastSync={queue.lastSync} onSave={queue.add} onSync={() => void queue.sync()}
                sessionId={session.id} onResend={queue.resend} onDiscard={queue.discard} variant="page" linkRefused={!!linkRefused} conditions={session.conditions} />
              <RoadsToCheck session={session} assigned={session.field_link?.segments ?? []} part="other" onPick={(id) => { pickField(id); document.getElementById("field-h")?.scrollIntoView({ block: "start" }); }} />
              {linkOp ? (
                <p className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
                  <span>{t("field.consoleHint")}</span>
                  <button className="link" onClick={leaveLink} data-testid="link-leave">{t("link.leave")}</button>
                </p>
              ) : (
                <p className="text-xs text-muted">
                  {t("field.consoleHint")}{" "}
                  <button className="link" onClick={() => go("console")}>{t("nav.console")}</button>
                </p>
              )}
            </>
          )}
          {!session && linkOp && (
            <p className="text-xs text-muted"><button className="link" onClick={leaveLink}>{t("link.leave")}</button></p>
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
  const goTo = (a: Attention) => {
    const tg = a.target;
    if (!tg) return;
    if ("segment" in tg) { setSelection({ type: "segment", id: tg.segment }); return; }
    if (tg.place === "access") {
      setTab("access"); setDrawer(true);
      requestAnimationFrame(() => document.getElementById("panel-access")?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
      return;
    }
    const el = document.getElementById(tg.place === "progress" ? "prog-h" : "rec-h");
    el?.scrollIntoView({ block: "start", behavior: "smooth" });
    if (tg.place === "recommendation") (document.querySelector("[data-approve]") as HTMLElement | null)?.focus({ preventScroll: true });
  };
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
          <button onClick={() => setShareOpen(true)} disabled={!session?.id || offline} className="btn btn-secondary btn-sm" data-testid="share-open">
            {t("share.button")}
          </button>
          <button onClick={openSetup} disabled={busy || offline} className="btn btn-ghost btn-sm">{t("app.editScenario")}</button>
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
            <div className="order-1 min-w-0 shrink-0"><SituationBoard session={session} pending={queue.counts.pending} offline={offline} recs={recs} onGo={goTo} /></div>
            <div className={`relative order-2 min-w-0 bg-[#e9e8e3] ${mapOff.off ? "shrink-0 lg:max-h-[50%] lg:overflow-y-auto" : "h-[58vh] min-h-[340px] lg:h-auto lg:min-h-[260px] lg:flex-1"}`}>
              <MapView session={session} recommendation={rec} selection={selection} onSelect={onMapSelect} mapOff={mapOff} />
              <InspectCard session={session} selection={selection} onClose={() => setSelection(null)} onReport={openField}
                onResolve={resolve} readOnly={offline} busy={busy} recs={recs} inline={mapOff.off} />
            </div>
            <section aria-label={t("tab.label")} className={`order-4 flex min-w-0 flex-col border-t border-line-strong bg-surface ${drawer ? (mapOff.off ? "lg:min-h-0 lg:flex-1" : "lg:h-[40%] lg:shrink-0 [@media(min-width:1024px)_and_(max-height:900px)]:h-[30%]") : ""}`}>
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
              <FieldReport scenario={session.scenario} segmentId={fieldSegment} pick={fieldPick} online={online} reporter={queue.reporter} records={queue.records}
                counts={queue.counts} syncing={queue.syncing} lastSync={queue.lastSync} onSave={queue.add} onSync={() => void queue.sync()}
                onClose={() => setFieldOpen(false)} sessionId={session.id} onResend={queue.resend} onDiscard={queue.discard} conditions={session.conditions} />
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
      {shareOpen && session?.id && (
        <Suspense fallback={null}>
          <ShareDialog session={session} online={online && !offline} onClose={() => setShareOpen(false)}
            onSession={(s) => { setSession(s); void refreshRecs(s, machineId).catch(() => undefined); }}
            onToast={(kind, text) => setToast({ kind, text })}
            recommended={recs ? [recs.recommendation?.segment_id, ...recs.alternatives.slice(0, 3).map((a) => a.segment_id)].filter((x): x is string => !!x) : []} />
        </Suspense>
      )}
      {setupBase && (
        <SetupDialog scenario={setupBase} busy={busy} onClose={() => setSetupBase(null)}
          onStart={async (edits) => { setSetupBase(null); await openSession(scenarioId, edits, true); }} />
      )}
    </div>
  );
}
