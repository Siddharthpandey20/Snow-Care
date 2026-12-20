import { useEffect, useState } from "react";
import { useI18n } from "../i18n";
import { api } from "../lib/api";
import { clockTime, duration, pct, simTime } from "../lib/format";
import { accessCSV, auditCSV, download, roadStateGeoJSON } from "../lib/exporting";
import { loadSnapshot } from "../lib/useFieldQueue";
import type { SessionView } from "../lib/types";
import { CutOffText, nowMin } from "./Panels";
import { Mark } from "./TopBar";

/**
 * A printable shift report of one operation, laid out for A4. Every figure is read from the session the
 * server returned (or the last copy saved on this device); the report adds no estimates of its own.
 */
export default function Report() {
  const { t, tk } = useI18n();
  const [session, setSession] = useState<SessionView | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [generated] = useState(() => new Date().toISOString());

  useEffect(() => {
    const inHash = location.hash.includes("?") ? location.hash.slice(location.hash.indexOf("?")) : "";
    let id = new URLSearchParams(inHash).get("session");
    if (!id) {
      try { id = (JSON.parse(localStorage.getItem("snowcare.session") ?? "null") as { id: string } | null)?.id ?? null; } catch { id = null; }
    }
    const fallback = async () => {
      const snap = await loadSnapshot().catch(() => undefined);
      if (snap) { setSession(snap.session); setSavedAt(snap.savedAt); } else setError(t("report.none"));
    };
    if (!id) { void fallback(); return; }
    api.session(id).then(setSession).catch(() => void fallback());
  }, [t]);

  if (error) return <main id="main" className="mx-auto max-w-3xl p-8 text-sm">{error} <a className="link" href="#/console">{t("nav.console")}</a></main>;
  if (!session) return <main id="main" className="p-8 text-sm text-muted" role="status">{t("common.loading")}</main>;

  const sc = session.scenario;
  const m = session.metrics;
  const node = (id: string) => sc.nodes.find((n) => n.id === id)?.name ?? id;
  const fac = (id: string) => sc.facilities.find((f) => f.id === id)?.name ?? id;
  const clocks = session.machines.filter((x) => x.available).map((x) => x.clock_min);
  const clock = clocks.length ? Math.min(...clocks) : 0;
  const jobs = [...session.actions].sort((a, b) => a.start_time_min - b.start_time_min);
  const review = Object.values(session.conditions ?? {}).filter((c) => c.needs_review || c.stale);
  const base = `snowcare-${session.scenario_id}-v${session.version}`;
  const H = ({ children }: { children: React.ReactNode }) => <h2 className="mt-7 border-b-2 border-ink pb-1 text-[15px] font-bold uppercase tracking-wide">{children}</h2>;

  return (
    <main id="main" tabIndex={-1} className="report mx-auto max-w-[210mm] bg-white px-8 py-8 text-[12.5px] leading-snug text-ink outline-none print:px-0 print:py-0">
      <div className="no-print mb-6 flex flex-wrap items-center gap-2 border-b border-line pb-4">
        <button className="btn btn-dark btn-sm" onClick={() => window.print()}>{t("report.print")}</button>
        <button className="btn btn-secondary btn-sm" onClick={() => download(`${base}-roads.geojson`, JSON.stringify(roadStateGeoJSON(session, generated), null, 1), "application/geo+json")}>{t("report.geojson")}</button>
        <button className="btn btn-secondary btn-sm" onClick={() => download(`${base}-access.csv`, accessCSV(session), "text/csv")}>{t("report.accessCsv")}</button>
        <button className="btn btn-secondary btn-sm" onClick={() => download(`${base}-audit.csv`, auditCSV(session), "text/csv")}>{t("report.auditCsv")}</button>
        <a className="link ml-auto text-xs" href="#/console">{t("report.back")}</a>
      </div>

      <header className="flex items-start justify-between gap-6">
        <div className="flex items-center gap-3">
          <Mark size={40} />
          <div>
            <div className="display text-[26px]">{t("report.title")}</div>
            <div className="text-[13px] text-muted" lang="en">{sc.meta.title}</div>
          </div>
        </div>
        <dl className="grid grid-cols-[auto_auto] gap-x-3 text-right text-[11px]">
          <dt className="text-muted">{t("report.scenario")}</dt><dd className="seg">{session.scenario_id}</dd>
          <dt className="text-muted">{t("report.operation")}</dt><dd className="seg">{session.id ? session.id.slice(0, 12) : "—"} · v{session.version}</dd>
          <dt className="text-muted">{t("strip.clock")}</dt><dd className="seg">{simTime(clock)}</dd>
          <dt className="text-muted">{t("report.generated")}</dt><dd className="seg">{generated.slice(0, 16).replace("T", " ")} UTC</dd>
        </dl>
      </header>
      <p className="mt-4 border-l-4 border-warn-line bg-warn-soft px-3 py-2 text-[11.5px]">
        <b>{t("report.disclaimerTitle")}</b> {t("report.disclaimer")}
        {savedAt && <> {t("report.fromSnapshot", { at: savedAt === "bundled" ? "—" : clockTime(savedAt) })}</>}
      </p>

      <H>{t("report.summary")}</H>
      <dl className="mt-2 grid grid-cols-4 gap-px border border-line bg-line text-center">
        {([
          [t("report.mRestored"), m.restored_access],
          [t("report.mOnTime"), m.restored_before_deadline],
          [t("report.mUnreachable"), m.still_unreachable],
          [t("report.mCleared"), m.cleared_links],
          [t("report.mInitial"), m.initially_accessible],
          [t("report.mTotal"), m.requirements_total],
          [t("report.mOperational"), duration(m.total_operational_min)],
          [t("report.mUtil"), pct(m.machine_utilisation)],
        ] as [string, string | number][]).map(([k, v]) => (
          <div key={k} className="bg-white px-2 py-2"><dt className="text-[10.5px] text-muted">{k}</dt><dd className="seg text-[17px] font-bold">{v}</dd></div>
        ))}
      </dl>

      <H>{t("report.jobs")}</H>
      {jobs.length === 0 ? <p className="mt-2 text-muted">{t("timeline.empty")}</p> : (
        <table className="data-table mt-2">
          <thead><tr><th>{t("common.segment")}</th><th>{t("common.machine")}</th><th>{t("timeline.window")}</th><th>{t("report.estimate")}</th><th>{t("report.actual")}</th><th>{t("timeline.state")}</th><th>{t("timeline.restores")}</th></tr></thead>
          <tbody>
            {jobs.map((a) => (
              <tr key={a.id}>
                <td className="seg">{a.segment_id}</td><td className="seg">{a.machine_id}</td>
                <td className="seg whitespace-nowrap">{simTime(a.start_time_min)} → {simTime(a.finish_time_min)}</td>
                <td className="seg">{duration(a.estimate.total_min)}</td>
                <td className="seg">{a.actual_total_min != null ? duration(a.actual_total_min) : "—"}</td>
                <td>{t(a.status === "completed" ? "sched.done" : a.status === "aborted" ? "sched.aborted" : "sched.active")}{a.override_reason ? ` · ${t("report.override")}: ${a.override_reason}` : ""}</td>
                <td className="seg">{a.beneficiaries.filter((b) => b.restores_now).map((b) => b.requirement_id).join(", ") || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <H>{t("report.machines")}</H>
      <table className="data-table mt-2">
        <thead><tr><th>{t("common.machine")}</th><th>{t("report.location")}</th><th>{t("strip.clock")}</th><th>{t("report.state")}</th></tr></thead>
        <tbody>
          {session.machines.map((x) => (
            <tr key={x.machine_id}>
              <td className="seg">{x.machine_id}</td><td>{node(x.node)}</td><td className="seg">{simTime(x.clock_min)}</td>
              <td>{!x.available ? t("mach.unavailable") : x.action_id ? t("mach.working", { action: x.action_id }) : t("mach.ready")}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <H>{t("tab.access")}</H>
      <table className="data-table mt-2">
        <thead><tr><th>{t("access.req")}</th><th>{t("access.urgency")}</th><th>{t("access.from")}</th><th>{t("access.facility")}</th><th>{t("access.deadline")}</th><th>{t("access.status")}</th></tr></thead>
        <tbody>
          {[...session.access].sort((a, b) => Number(a.accessible) - Number(b.accessible) || a.deadline_min - b.deadline_min).map((a) => (
            <tr key={a.requirement_id}>
              <td className="seg whitespace-nowrap">{a.requirement_id}</td><td>{tk(`urgency.${a.urgency}`, a.urgency)}</td><td>{node(a.origin_node)}</td><td>{fac(a.facility_id)}</td>
              <td className="seg whitespace-nowrap">{simTime(a.deadline_min)}</td>
              <td>{!a.accessible ? (session.cutoff?.[a.requirement_id]
                ? <CutOffText c={session.cutoff[a.requirement_id]} deadline={a.deadline_min} now={nowMin(session)} />
                : t("access.noRoute")) : a.initially_accessible ? t("access.fromStart")
                : `${t("access.restoredAt", { at: simTime(a.access_time_min), arrive: simTime(a.arrival_min) })} ${a.meets_deadline ? t("access.onTime") : t("access.late")}`}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-1 text-[10.5px] text-muted">{t("access.footnote")}</p>

      {review.length > 0 && (
        <>
          <H>{t("report.attention")}</H>
          <ul className="mt-2 list-disc pl-5">
            {review.map((c) => <li key={c.segment_id}><span className="seg">{c.segment_id}</span>: {c.needs_review ? t("check.review") : t("check.stale")}</li>)}
          </ul>
        </>
      )}

      <H>{t("tab.history")}</H>
      <table className="data-table mt-2">
        <thead><tr><th>#</th><th>{t("report.event")}</th><th>{t("report.when")}</th><th>{t("report.by")}</th><th>{t("common.reason")}</th></tr></thead>
        <tbody>
          {session.history.map((h) => (
            <tr key={h.seq} className="break-inside-avoid">
              <td className="seg">{h.seq}</td>
              <td>{tk(`event.${h.type}`, h.type)} {h.segment_id && <span className="seg">{h.segment_id}</span>} {h.machine_id && <span className="seg text-muted">{h.machine_id}</span>}</td>
              <td className="seg whitespace-nowrap">{simTime(h.sim_time_min)} · {clockTime(h.at)}{h.state_version != null ? ` · v${h.state_version}` : ""}</td>
              <td>{h.actor ? `${h.actor}${h.actor_verified ? ` (${t("hist.verified")})` : ""}` : t("hist.unverified")}</td>
              <td>{h.reason ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <H>{t("report.provenance")}</H>
      <dl className="mt-2 grid grid-cols-[10rem_1fr] gap-x-4 gap-y-1 text-[11.5px]">
        <dt className="text-muted">{t("report.roads")}</dt><dd lang="en">{sc.meta.provenance.road_data_source} ({sc.meta.provenance.geometry_status}; {sc.meta.provenance.licence})</dd>
        <dt className="text-muted">{t("report.medical")}</dt><dd lang="en">{sc.meta.provenance.medical_data}</dd>
        <dt className="text-muted">{t("report.note")}</dt><dd lang="en">{sc.meta.provenance.disclaimer}</dd>
      </dl>
      <p className="mt-6 border-t border-line pt-2 text-[10.5px] text-muted">{t("app.footerDisclaimer")}</p>
    </main>
  );
}
