import type { SessionView } from "./types";

export type CheckReason = "review" | "unknown" | "contradicts" | "stale" | "blockedUnobserved";

export interface CheckRow {
  id: string;
  reason: CheckReason;
  rank: number;
  age?: number;
}

const RANK: Record<CheckReason, number> = { review: 0, unknown: 1, contradicts: 2, stale: 3, blockedUnobserved: 4 };

/**
 * Roads where a field report would help the control room most, most useful first: reports disagree, condition
 * unknown, a report contradicts the plan, the latest report is stale, then blocked roads nobody has reported on.
 */
export function roadsToCheck(session: SessionView): CheckRow[] {
  const conds = session.conditions ?? {};
  const rows: CheckRow[] = [];
  const add = (id: string, reason: CheckReason, age?: number) => rows.push({ id, reason, rank: RANK[reason], age });
  for (const s of session.scenario.segments) {
    const c = conds[s.id];
    const st = session.segment_status[s.id];
    if (c?.needs_review) add(s.id, "review", c.latest?.age_min);
    else if (st === "unknown") add(s.id, "unknown");
    else if (c?.contradicts_plan) add(s.id, "contradicts", c.latest?.age_min);
    else if (c?.stale) add(s.id, "stale", c.latest?.age_min);
    else if (st === "blocked" && !c?.observations) add(s.id, "blockedUnobserved");
  }
  return rows.sort((a, b) => a.rank - b.rank || a.id.localeCompare(b.id, undefined, { numeric: true }));
}

/**
 * Roads to suggest when the operator shares the operation with a crew: the recommended road and its
 * alternatives first (checking them helps the next decision), then roads whose condition is in doubt.
 * Blocked roads with no report are not suggested: on a large network that is nearly every road.
 */
export function suggestedForCrew(session: SessionView, recommended: string[], max = 8): string[] {
  const doubt = roadsToCheck(session).filter((r) => r.rank < RANK.blockedUnobserved).map((r) => r.id);
  return [...new Set([...recommended, ...doubt])].slice(0, max);
}
