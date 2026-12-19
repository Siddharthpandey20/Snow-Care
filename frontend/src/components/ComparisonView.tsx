import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { simTime } from "../lib/format";
import type { Comparison } from "../lib/types";

interface Props {
  comparison: Comparison | null;
  runner: string | null;
  busy: boolean;
  onRun: () => void;
}

const BASE_COLOR = "#94a3b8";
const SHORT: Record<string, string> = {
  restored_access: "Restored",
  restored_before_deadline: "On time",
  time_critical_before_deadline: "Critical on time",
  still_unreachable: "Unreachable",
};
const SC_COLOR = "#22d3ee";

export default function ComparisonView({ comparison, runner, busy, onRun }: Props) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <button onClick={onRun} disabled={busy}
          className="rounded-md bg-sky-500 px-3 py-1.5 text-sm font-semibold text-sky-950 hover:bg-sky-400 disabled:opacity-50">
          {busy ? "Running…" : comparison ? "Re-run comparison" : "Run baseline vs SnowCare"}
        </button>
        <p className="text-xs text-slate-400">
          Replays both strategies automatically from this session's starting conditions with identical machines, shifts, blockages and time model.
          {runner && <> Ran via <b className="text-slate-300">{runner === "step-functions" ? "AWS Step Functions" : "in-process engine"}</b>.</>}
        </p>
      </div>
      {!comparison && <p className="text-sm text-slate-400">No comparison yet.</p>}
      {comparison && <Body c={comparison} />}
    </div>
  );
}

function Body({ c }: { c: Comparison }) {
  const bars = c.summary
    .filter((r) => ["restored_access", "restored_before_deadline", "time_critical_before_deadline", "still_unreachable"].includes(r.metric))
    .map((r) => ({ name: SHORT[r.metric] ?? r.metric, Baseline: r.baseline, SnowCare: r.snowcare }));
  const times = Array.from(new Set([...c.baseline.timeline, ...c.snowcare.timeline].map((p) => p.time_min))).sort((a, b) => a - b);
  const stepAt = (tl: Comparison["baseline"]["timeline"], t: number) => {
    let v = 0;
    for (const p of tl) if (p.time_min <= t) v = p.accessible_on_time;
    return v;
  };
  const line = times.map((t) => ({ t, Baseline: stepAt(c.baseline.timeline, t), SnowCare: stepAt(c.snowcare.timeline, t) }));
  return (
    <>
      <div className="rounded-md border border-slate-700 bg-slate-900/70 p-3 text-sm text-slate-200">{c.verdict}</div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-[11px] uppercase tracking-wide text-slate-500">
              <tr><th className="py-1">Metric</th><th className="text-right">A. Road-class baseline</th><th className="text-right">B. SnowCare</th></tr>
            </thead>
            <tbody>
              {c.summary.map((r) => {
                const diff = r.snowcare - r.baseline;
                const good = r.better === "neutral" || diff === 0 ? null : (diff > 0) === (r.better === "higher");
                const fmt = (v: number) => (r.metric === "machine_utilisation" ? `${Math.round(v * 100)}%` : Number.isInteger(v) ? v : v.toFixed(1));
                return (
                  <tr key={r.metric} className="border-t border-slate-800">
                    <td className="py-1.5 pr-2 text-slate-300">{r.label}</td>
                    <td className="text-right font-mono">{fmt(r.baseline)}</td>
                    <td className={`text-right font-mono ${good === null ? "" : good ? "text-emerald-300" : "text-red-300"}`}>{fmt(r.snowcare)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="h-56" aria-label="Access outcome bar chart">
          <ResponsiveContainer>
            <BarChart data={bars} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
              <CartesianGrid stroke="#1e293b" vertical={false} />
              <XAxis dataKey="name" tick={{ fill: "#94a3b8", fontSize: 10 }} interval={0} height={28} />
              <YAxis allowDecimals={false} tick={{ fill: "#94a3b8", fontSize: 11 }} />
              <Tooltip contentStyle={{ background: "#0f172a", border: "1px solid #334155", fontSize: 12 }} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              <Bar dataKey="Baseline" fill={BASE_COLOR} radius={[3, 3, 0, 0]} />
              <Bar dataKey="SnowCare" fill={SC_COLOR} radius={[3, 3, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
      <div className="h-56" aria-label="On-time access over simulated time">
        <div className="mb-1 text-xs text-slate-400">Medical requirements with on-time access over simulated time (incl. initially accessible)</div>
        <ResponsiveContainer>
          <LineChart data={line} margin={{ top: 4, right: 12, left: -18, bottom: 0 }}>
            <CartesianGrid stroke="#1e293b" />
            <XAxis dataKey="t" type="number" domain={[0, "dataMax"]} tickFormatter={(v) => simTime(v)} tick={{ fill: "#94a3b8", fontSize: 10 }} />
            <YAxis allowDecimals={false} tick={{ fill: "#94a3b8", fontSize: 11 }} />
            <Tooltip labelFormatter={(v) => simTime(Number(v))} contentStyle={{ background: "#0f172a", border: "1px solid #334155", fontSize: 12 }} />
            <Legend wrapperStyle={{ fontSize: 12 }} />
            <Line type="stepAfter" dataKey="Baseline" stroke={BASE_COLOR} strokeWidth={2} strokeDasharray="6 4" dot={false} />
            <Line type="stepAfter" dataKey="SnowCare" stroke={SC_COLOR} strokeWidth={2} dot={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        {[c.baseline, c.snowcare].map((r) => (
          <div key={r.policy} className="rounded-md border border-slate-800 p-2">
            <div className="mb-1 text-xs font-semibold uppercase text-slate-400">{r.policy === "baseline" ? "A. Road-class baseline" : "B. SnowCare"} clearance order</div>
            <ol className="space-y-0.5 text-xs">
              {r.actions.map((a) => (
                <li key={a.id} className="flex gap-2">
                  <span className="font-mono text-slate-300">{a.segment_id}</span>
                  <span className="text-amber-300">{a.machine_id}</span>
                  <span className="font-mono text-slate-500">{simTime(a.start_time_min)} → {simTime(a.finish_time_min)}</span>
                  {a.beneficiaries.some((b) => b.restores_now) && (
                    <span className="text-emerald-300">restores {a.beneficiaries.filter((b) => b.restores_now).map((b) => b.requirement_id).join(", ")}</span>
                  )}
                </li>
              ))}
            </ol>
          </div>
        ))}
      </div>
      <p className="text-[11px] leading-snug text-slate-500">{c.disclaimer}</p>
    </>
  );
}
