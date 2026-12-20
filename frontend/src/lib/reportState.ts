import type { LocalObservation, SegmentCondition } from "./types";

/**
 * What has happened to a field report, in the words a field worker needs. Derived only from what the phone
 * knows: its own queue, whether it is online or sending, whether the field link was refused, and the
 * control room's latest condition summary for the road (which the field view includes).
 */
export type ReportState =
  | "on_phone"      // saved on this phone, no connection: it will be sent when there is signal
  | "waiting"       // saved, online, not yet sent (the next sync sends it)
  | "sending"       // being sent now
  | "link_refused"  // not sent: the field link expired or was withdrawn; the report stays on the phone
  | "received"      // the control room has it
  | "review"        // received, and reports about this road disagree: an operator must decide
  | "decided"       // received, and an operator has since set the road's condition
  | "not_accepted"; // the server refused this report; the reason is shown

export interface ReportContext {
  online: boolean;
  syncing: boolean;
  linkRefused: boolean;
  conditions?: Record<string, SegmentCondition>;
}

export function reportState(r: LocalObservation, ctx: ReportContext): ReportState {
  if (r.sync_state === "failed") return "not_accepted";
  if (r.sync_state === "pending") {
    if (ctx.linkRefused) return "link_refused";
    if (!ctx.online) return "on_phone";
    return ctx.syncing ? "sending" : "waiting";
  }
  const c = ctx.conditions?.[r.segment_id];
  if (c?.resolved && Date.parse(c.resolved.resolved_at) >= Date.parse(r.observed_at)) return "decided";
  if (c?.needs_review) return "review";
  return "received";
}

/** The tag colour for each state: done, attention needed, problem, or in progress. */
export const STATE_TONE: Record<ReportState, "ok" | "info" | "warn" | "critical"> = {
  on_phone: "warn",
  waiting: "warn",
  sending: "info",
  link_refused: "critical",
  received: "ok",
  review: "info",
  decided: "ok",
  not_accepted: "critical",
};
