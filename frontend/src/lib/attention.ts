import type { T } from "./explain";
import { duration } from "./format";
import type { Recommendations, SessionView } from "./types";

export type Attention = {
  key: string;
  tone: "critical" | "warn" | "accent" | "info";
  text: string;
  /** Road to select, or a named destination in the console. */
  target?: { segment: string } | { place: "access" | "recommendation" | "progress" };
};


/**
 * What needs the operator, most urgent first. Every line comes from the operation state or the planner's own
 * output: nothing is inferred beyond it. Order: things that block a decision, then hazards and data problems, then
 * the next decision itself, then housekeeping.
 */
export function attentionItems(i18n: Pick<T, "t" | "tn">, session: SessionView, recs: Recommendations | null, pending: number): Attention[] {
  const { t, tn } = i18n;
  const out: Attention[] = [];
  const rec = recs?.recommendation ?? null;
  const conds = Object.values(session.conditions ?? {});
  const list = (ids: string[]) => (ids.length > 3 ? `${ids.slice(0, 3).join(", ")} +${ids.length - 3}` : ids.join(", "));

  const blocking = rec?.review_segments ?? [];
  if (blocking.length) out.push({ key: "blocking", tone: "critical", text: t("sit.blocking", { ids: list(blocking), seg: rec!.segment_id }), target: { segment: blocking[0] } });

  const unservable = session.network_quality?.unservable_requirements ?? [];
  if (unservable.length) out.push({ key: "unservable", tone: "critical", text: tn("sit.unservable", unservable.length, { ids: list(unservable) }), target: { place: "access" } });

  // Urgent patients the cut-off analysis says one machine cannot reach in time, and patients only a field check can help.
  const clocks = session.machines.filter((m) => m.available).map((m) => m.clock_min);
  const now = clocks.length ? Math.min(...clocks) : 0;
  const cut = session.cutoff ?? {};
  const urgentLate = session.access
    .filter((a) => !a.accessible && a.urgency !== "moderate")
    .filter((a) => { const c = cut[a.requirement_id]; return c?.kind === "blocked" && c.work_min != null && c.work_min > a.deadline_min - now; })
    .sort((a, b) => a.requirement_id.localeCompare(b.requirement_id))
    // Each with its own urgency ("P-04 (critical)"), not a shared "critical/high".
    .map((a) => `${a.requirement_id} (${t(a.urgency === "critical" ? "urgency.critical" : "urgency.high").toLocaleLowerCase()})`);
  if (urgentLate.length) out.push({ key: "late", tone: "critical", text: tn("sit.late", urgentLate.length, { ids: list(urgentLate) }), target: { place: "access" } });
  const checkOnly = Object.values(cut).filter((c) => c.kind === "unknown" && c.unknown.length).sort((a, b) => a.requirement_id.localeCompare(b.requirement_id));
  if (checkOnly.length) {
    const roads = [...new Set(checkOnly.flatMap((c) => c.unknown))].sort();
    out.push({ key: "check", tone: "warn", text: tn("sit.check", checkOnly.length, { ids: list(checkOnly.map((c) => c.requirement_id)), roads: list(roads) }), target: { segment: roads[0] } });
  }

  const disputed = conds.filter((c) => c.needs_review && !blocking.includes(c.segment_id)).map((c) => c.segment_id).sort();
  if (disputed.length) out.push({ key: "disputed", tone: "warn", text: tn("sit.disputed", disputed.length, { ids: list(disputed) }), target: { segment: disputed[0] } });

  const hazards = conds.filter((c) => c.latest?.hazards?.length).sort((a, b) => a.segment_id.localeCompare(b.segment_id));
  if (hazards.length) {
    const h = hazards[0];
    const what = h.latest!.hazards!.map((x) => t(`hazard.${x}`)).join(", ");
    out.push({
      key: "hazard", tone: "warn",
      text: hazards.length > 1 ? tn("sit.hazards", hazards.length - 1, { id: h.segment_id, what }) : t("sit.hazard", { id: h.segment_id, what }),
      target: { segment: h.segment_id },
    });
  }

  const inProgress = session.actions.filter((a) => a.status === "in_progress");
  if (rec && !blocking.length) {
    out.push({ key: "next", tone: "accent", text: t("sit.next", { seg: rec.segment_id, machine: rec.machine_id, time: duration(rec.estimate.total_min) }), target: { place: "recommendation" } });
  } else if (!rec && recs && inProgress.length) {
    out.push({ key: "busy", tone: "info", text: tn("sit.allBusy", inProgress.length), target: { place: "progress" } });
  }
  if (rec && inProgress.length) out.push({ key: "progress", tone: "info", text: tn("sit.inProgress", inProgress.length, { ids: list(inProgress.map((a) => a.segment_id)) }), target: { place: "progress" } });

  const stale = conds.filter((c) => c.stale).map((c) => c.segment_id).sort();
  if (stale.length) out.push({ key: "stale", tone: "info", text: tn("sit.stale", stale.length, { ids: list(stale) }), target: { segment: stale[0] } });
  if (pending) out.push({ key: "pending", tone: "info", text: tn("sit.pending", pending) });
  return out;
}
