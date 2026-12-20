import { useI18n } from "../i18n";
import { simTime } from "../lib/format";

/** One bar on a machine's row: a clearance job from start to finish (simulated minutes from shift start). */
export interface ScheduleBar {
  key: string;
  label: string;          // short segment tag shown inside the bar when it fits
  title: string;          // full description (tooltip and screen-reader text)
  start: number;
  finish: number;
  tone: "done" | "active" | "aborted" | "planned" | "strategy";
  restores: number;       // requirements whose access this job restores (marker at the finish)
}

export interface ScheduleRow {
  key: string;
  label: string;
  sub?: string;
  color?: string;         // strategy colour for tone "strategy"
  bars: ScheduleBar[];
  shiftEnd?: number;
}

const ROW_H = 26;
const LABEL_W = 150;
const clip = (s: string, n = 24) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * A Gantt-style operational timeline drawn in plain SVG: one row per machine (optionally grouped by strategy),
 * bars for clearance jobs, a tick where a job restores patient access, the shift end, and the current clock.
 * It is a view of plan data the server computed; nothing here is predicted on the client.
 */
export default function ScheduleChart({ rows, now, caption, width = 760 }: { rows: ScheduleRow[]; now?: number; caption: string; width?: number }) {
  const { t } = useI18n();
  const end = Math.max(60, ...rows.flatMap((r) => [r.shiftEnd ?? 0, ...r.bars.map((b) => b.finish)]), now ?? 0);
  const span = Math.ceil(end / 60) * 60;
  const plotW = width - LABEL_W - 8;
  const x = (m: number) => LABEL_W + (m / span) * plotW;
  const height = rows.length * ROW_H + 22;
  const step = span <= 6 * 60 ? 60 : span <= 12 * 60 ? 120 : 180;
  const ticks = Array.from({ length: Math.floor(span / step) + 1 }, (_, i) => i * step);
  const fill = (b: ScheduleBar, color?: string) =>
    b.tone === "done" ? "#15803D" : b.tone === "active" ? "#1D5C96" : b.tone === "aborted" ? "#ffffff" : b.tone === "planned" ? "#fdeee4" : color ?? "#12171e";
  const stroke = (b: ScheduleBar) =>
    b.tone === "aborted" ? "#B42318" : b.tone === "planned" ? "#c2410c" : b.tone === "strategy" ? "#ffffff" : "none";
  const textFill = (b: ScheduleBar) => (b.tone === "aborted" ? "#B42318" : b.tone === "planned" ? "#9a3412" : "#ffffff");

  return (
    <figure className="min-w-0">
      <figcaption className="sr-only">{caption}</figcaption>
      <div className="overflow-x-auto" tabIndex={0} aria-label={caption} role="group">
        <svg viewBox={`0 0 ${width} ${height}`} width="100%" style={{ minWidth: 560 }} role="img" aria-label={caption} className="block font-sans">
          {ticks.map((m) => (
            <g key={m}>
              <line x1={x(m)} x2={x(m)} y1={0} y2={rows.length * ROW_H} stroke="#dedbd3" />
              <text x={x(m)} y={rows.length * ROW_H + 14} fontSize={10} fill="#555c66" textAnchor="middle" className="font-mono">{simTime(m)}</text>
            </g>
          ))}
          {rows.map((r, i) => {
            const y = i * ROW_H;
            return (
              <g key={r.key}>
                <line x1={0} x2={width} y1={y + ROW_H} y2={y + ROW_H} stroke="#ebe8e1" />
                {r.color && <rect x={0} y={y + 6} width={3} height={ROW_H - 12} fill={r.color} />}
                <text x={r.color ? 8 : 0} y={y + 12} fontSize={11} fontWeight={600} fill="#151a21">{clip(r.label)}</text>
                {r.sub && <text x={r.color ? 8 : 0} y={y + 22} fontSize={9.5} fill="#555c66">{r.sub}</text>}
                {r.shiftEnd !== undefined && (
                  <line x1={x(r.shiftEnd)} x2={x(r.shiftEnd)} y1={y + 3} y2={y + ROW_H - 3} stroke="#151a21" strokeWidth={1.5} strokeDasharray="2 2" />
                )}
                {r.bars.map((b) => {
                  const bx = x(b.start);
                  const bw = Math.max(2, x(b.finish) - bx);
                  return (
                    <g key={b.key}>
                      <title>{b.title}</title>
                      <rect x={bx} y={y + 5} width={bw} height={ROW_H - 10} fill={fill(b, r.color)} stroke={stroke(b)}
                        strokeWidth={b.tone === "planned" || b.tone === "aborted" ? 1.5 : b.tone === "strategy" ? 1 : 0} strokeDasharray={b.tone === "planned" ? "3 2" : undefined} />
                      {bw > b.label.length * 6.2 + 6 && (
                        <text x={bx + 4} y={y + ROW_H / 2 + 3.5} fontSize={10} fill={textFill(b)} className="font-mono" fontWeight={600}>{b.label}</text>
                      )}
                      {b.restores > 0 && (
                        <path d={`M${x(b.finish)} ${y + 1} l4 4 -4 4 -4 -4z`} fill="#0F766E" stroke="#fff" strokeWidth={1} />
                      )}
                    </g>
                  );
                })}
              </g>
            );
          })}
          {now !== undefined && now > 0 && (
            <g>
              <line x1={x(now)} x2={x(now)} y1={0} y2={rows.length * ROW_H} stroke="#c2410c" strokeWidth={1.5} />
              <text x={x(now) + 3} y={9} fontSize={9.5} fill="#9a3412" fontWeight={700}>{t("sched.now")}</text>
            </g>
          )}
        </svg>
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted" aria-hidden>
        <li className="flex items-center gap-1.5"><svg width="10" height="10"><path d="M5 0l5 5-5 5-5-5z" fill="#0F766E" /></svg>{t("sched.restores")}</li>
        <li className="flex items-center gap-1.5"><svg width="14" height="10"><line x1="7" x2="7" y1="0" y2="10" stroke="#151a21" strokeWidth="1.5" strokeDasharray="2 2" /></svg>{t("sched.shiftEnd")}</li>
      </ul>
    </figure>
  );
}
