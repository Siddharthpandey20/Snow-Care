// Number, time and distance formatting. Labels live in src/i18n; this module only needs to know the
// language for unit names. Digits stay Latin (as on Indian government dashboards) in both languages.
type Lang = "en" | "hi";
let LANG: Lang = "en";

export function setFormatLang(l: Lang) {
  LANG = l;
}

const UNITS = {
  en: { h: "h", m: "m", min: "min", hours: "h", km: "km", metre: "m", now: "just now", ago: "ago", old: "old", d: "d" },
  hi: { h: "घं", m: "मि", min: "मिनट", hours: "घंटे", km: "किमी", metre: "मी", now: "अभी", ago: "पहले", old: "पुरानी", d: "दिन" },
};

/** Simulation time as "T+2h 05m" (minutes after scenario start). */
export function simTime(min: number | null | undefined): string {
  if (min === null || min === undefined || !Number.isFinite(min)) return "—";
  const u = UNITS[LANG];
  const total = Math.round(min);
  const h = Math.floor(total / 60);
  const m = total % 60;
  return LANG === "en" ? `T+${h}h ${String(m).padStart(2, "0")}m` : `T+${h} ${u.h} ${String(m).padStart(2, "0")} ${u.m}`;
}

/** Duration as "45 min" or "2.4 h". */
export function duration(min: number | null | undefined): string {
  if (min === null || min === undefined || !Number.isFinite(min)) return "—";
  const u = UNITS[LANG];
  if (min >= 120) return `${(min / 60).toFixed(1)} ${u.hours}`;
  return `${Math.round(min)} ${u.min}`;
}

export function km(m: number): string {
  const u = UNITS[LANG];
  return m >= 1000 ? `${(m / 1000).toFixed(2)} ${u.km}` : `${Math.round(m)} ${u.metre}`;
}

export function pct(x: number): string {
  return `${Math.round(x * 100)}%`;
}

export function num(x: number, digits = 0): string {
  return x.toLocaleString("en-IN", { maximumFractionDigits: digits, minimumFractionDigits: digits });
}

function ago(min: number, suffix: "ago" | "old"): string {
  const u = UNITS[LANG];
  if (min < 1) return u.now;
  const tail = u[suffix];
  if (min < 90) return `${Math.round(min)} ${u.min} ${tail}`;
  if (min < 48 * 60) return `${(min / 60).toFixed(1)} ${u.hours} ${tail}`;
  return `${Math.round(min / 1440)} ${u.d} ${tail}`;
}

/** Wall-clock age, e.g. "12 min ago", "3.5 h ago". */
export function ageText(iso: string, now = new Date()): string {
  return ago(Math.max(0, (now.getTime() - new Date(iso).getTime()) / 60000), "ago");
}

export function ageMinutesText(min: number): string {
  return ago(min, "old");
}

/** Wall-clock time of day for audit entries, e.g. "14:05:09". */
export function clockTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleTimeString("en-GB", { hour12: false });
}

/** Map and chart palette, chosen for a light basemap. Status is also encoded by dash pattern, so colour is never the only cue. */
export const COLORS = {
  open: "#8E949B",
  blocked: "#B42318",
  in_progress: "#1D5C96",
  restricted: "#A16207",
  cleared: "#15803D",
  unknown: "#6D28D9",
  patientRoute: "#0F766E",
  recommended: "#F06A1A",
  route: "#12171E",
  baseline: "#8E949B",
  snowcare: "#C2410C",
  greedy: "#1D5C96",
};

/** Wall-clock date and time for expiry, e.g. "20 Dec 14:00" (device time zone). */
export function wallTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return `${d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} ${d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false })}`;
}
