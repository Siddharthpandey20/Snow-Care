import type { RuntimeStatus, Urgency } from "./types";

/** Simulation time as "T+2h 05m" (minutes after scenario start). */
export function simTime(min: number | null | undefined): string {
  if (min === null || min === undefined || !Number.isFinite(min)) return "—";
  const total = Math.round(min);
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `T+${h}h ${String(m).padStart(2, "0")}m`;
}

/** Duration as "45 min" or "2.4 h". */
export function duration(min: number | null | undefined): string {
  if (min === null || min === undefined || !Number.isFinite(min)) return "—";
  if (min >= 120) return `${(min / 60).toFixed(1)} h`;
  return `${Math.round(min)} min`;
}

export function km(m: number): string {
  return m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${Math.round(m)} m`;
}

export function pct(x: number): string {
  return `${Math.round(x * 100)}%`;
}

export const URGENCY_STYLE: Record<Urgency, string> = {
  critical: "bg-red-500/15 text-red-300 ring-1 ring-red-500/40",
  high: "bg-amber-500/15 text-amber-200 ring-1 ring-amber-500/40",
  moderate: "bg-sky-500/15 text-sky-200 ring-1 ring-sky-500/40",
};

export const STATUS_LABEL: Record<RuntimeStatus, string> = {
  open: "Open",
  blocked: "Blocked",
  in_progress: "Clearing",
  cleared: "Cleared",
};

// High-contrast map palette; status is also encoded by dash pattern for colour-blind readers.
export const COLORS = {
  open: "#94a3b8",
  blocked: "#ef4444",
  in_progress: "#f59e0b",
  cleared: "#22d3ee",
  recommended: "#facc15",
  route: "#a78bfa",
  village: "#f8fafc",
  facility: "#34d399",
  depot: "#64748b",
  machine: "#f59e0b",
};

export function journeyLabel(j: string): string {
  return j.replace(/_/g, " ");
}
