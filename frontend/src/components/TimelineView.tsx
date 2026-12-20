import { useI18n } from "../i18n";
import { simTime } from "../lib/format";
import type { ClearanceAction, SessionView } from "../lib/types";
import ScheduleChart, { type ScheduleBar, type ScheduleRow } from "./ScheduleChart";

const tag = (segmentId: string) => segmentId.replace(/^[A-Z]+-/, "");

/**
 * The operation so far, per machine: approved jobs (done, being cleared, aborted) and the job SnowCare
 * recommends next, drawn against each machine's shift. Times are the simulated clock of this operation.
 */
export default function TimelineView({ session, recommendation }: { session: SessionView; recommendation: ClearanceAction | null }) {
  const { t } = useI18n();
  const specs = new Map(session.scenario.machines.map((m) => [m.id, m]));
  const now = Math.min(...session.machines.filter((m) => m.available).map((m) => m.clock_min), Infinity);
  const tone = (s: string): "done" | "active" | "aborted" => (s === "completed" ? "done" : s === "aborted" ? "aborted" : "active");
  const bar = (a: ClearanceAction, planned = false): ScheduleBar => {
    const restores = a.beneficiaries.filter((b) => b.restores_now).map((b) => b.requirement_id);
    const state = planned ? t("sched.planned") : t(`sched.${tone(a.status)}` as const);
    return {
      key: `${a.id ?? "rec"}-${a.segment_id}`,
      label: tag(a.segment_id),
      title: `${a.segment_id} · ${a.machine_id} · ${simTime(a.start_time_min)}–${simTime(a.finish_time_min)} · ${state}` +
        (restores.length ? ` · ${t("compare.restores", { ids: restores.join(", ") })}` : ""),
      start: a.start_time_min,
      finish: a.finish_time_min,
      tone: planned ? "planned" : tone(a.status),
      restores: restores.length,
    };
  };
  const rows: ScheduleRow[] = session.machines.map((m) => {
    const spec = specs.get(m.machine_id);
    const bars = session.actions.filter((a) => a.machine_id === m.machine_id).map((a) => bar(a));
    if (recommendation && recommendation.machine_id === m.machine_id) bars.push(bar(recommendation, true));
    return {
      key: m.machine_id,
      label: m.machine_id,
      sub: m.available ? spec?.name.split(" ")[0] : t("mach.unavailable"),
      bars,
      shiftEnd: spec?.operating_time_min,
    };
  });
  const jobs = [...session.actions].sort((a, b) => a.start_time_min - b.start_time_min);

  return (
    <div className="space-y-3">
      <p className="text-[13px] text-muted">{t("timeline.intro")}</p>
      <ScheduleChart rows={rows} now={Number.isFinite(now) ? now : undefined} caption={t("timeline.caption")} />
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted" aria-hidden>
        <li className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-4 bg-[#15803D]" />{t("sched.done")}</li>
        <li className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-4 bg-[#1D5C96]" />{t("sched.active")}</li>
        <li className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-4 border border-[#B42318] bg-white" />{t("sched.aborted")}</li>
        <li className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-4 border border-dashed border-accent bg-accent-soft" />{t("sched.planned")}</li>
      </ul>
      {jobs.length === 0 ? (
        <p className="text-sm text-muted">{t("timeline.empty")}</p>
      ) : (
        <div className="overflow-x-auto border border-line">
          <table className="data-table">
            <caption className="sr-only">{t("timeline.tableCaption")}</caption>
            <thead><tr><th>{t("common.segment")}</th><th>{t("common.machine")}</th><th>{t("timeline.window")}</th><th>{t("timeline.state")}</th><th>{t("timeline.restores")}</th></tr></thead>
            <tbody>
              {jobs.map((a) => (
                <tr key={a.id}>
                  <td className="seg font-medium">{a.segment_id}</td>
                  <td className="seg">{a.machine_id}</td>
                  <td className="seg whitespace-nowrap text-xs">{simTime(a.start_time_min)} → {simTime(a.finish_time_min)}</td>
                  <td className="text-xs">{t(`sched.${tone(a.status)}` as const)}</td>
                  <td className="seg text-xs">{a.beneficiaries.filter((b) => b.restores_now).map((b) => b.requirement_id).join(", ") || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
