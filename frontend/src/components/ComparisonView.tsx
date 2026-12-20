import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Text, Tooltip, XAxis, YAxis } from "recharts";
import { useI18n } from "../i18n";
import { comparisonVerdict, lookaheadNote } from "../lib/explain";
import { COLORS, num, simTime } from "../lib/format";
import type { Comparison, SimulationResult } from "../lib/types";
import ScheduleChart from "./ScheduleChart";

interface Props {
  comparison: Comparison | null;
  runner: string | null;
  busy: boolean;
  onRun: () => void;
}

const CHART_METRICS = ["restored_access", "restored_before_deadline", "time_critical_before_deadline", "still_unreachable"];
const AXIS = { fill: "#52606d", fontSize: 11 };
/** Category labels wrap onto two lines instead of overlapping (long Hindi labels too). */
function WrapTick({ x, y, payload }: { x?: number; y?: number; payload?: { value: string } }) {
  return <Text x={x} y={(y ?? 0) + 2} width={72} textAnchor="middle" verticalAnchor="start" fill={AXIS.fill} fontSize={AXIS.fontSize}>{payload?.value ?? ""}</Text>;
}
const TOOLTIP = { background: "#fff", border: "1px solid #d9dee2", borderRadius: 5, fontSize: 12, color: "#13212e" };

export default function ComparisonView({ comparison, runner, busy, onRun }: Props) {
  const { t } = useI18n();
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <button onClick={onRun} disabled={busy} className="btn btn-primary">
          {busy ? t("compare.running") : comparison ? t("compare.rerun") : t("compare.run")}
        </button>
        <p className="max-w-3xl text-[13px] text-muted">
          {t("compare.intro")}{" "}
          {runner && <>{t("compare.ranVia")} <b className="text-ink">{runner === "step-functions" ? "AWS Step Functions" : runner === "in-process-payload-limit" ? t("compare.inProcessLimit") : t("compare.inProcess")}</b>.</>}
        </p>
      </div>
      {!comparison && <p className="text-sm text-muted">{t("compare.none")}</p>}
      {comparison && <Body c={comparison} />}
    </div>
  );
}

function Body({ c }: { c: Comparison }) {
  const i18n = useI18n();
  const { t, tk } = i18n;
  const greedy = c.greedy ?? null;
  const nameA = t("compare.baseline");
  const nameB = t("compare.snowcare");
  const nameG = t("compare.greedy");
  const short = (m: string) => tk(`compare.short.${m}`, m);
  const bars = c.summary.filter((r) => CHART_METRICS.includes(r.metric)).map((r) => ({
    name: short(r.metric), [nameA]: r.baseline, [nameB]: r.snowcare, ...(greedy ? { [nameG]: r.greedy ?? 0 } : {}),
  }));
  const series: [string, SimulationResult, string, string | undefined][] = [
    [nameA, c.baseline, COLORS.baseline, "6 4"],
    ...(greedy ? [[nameG, greedy, COLORS.greedy, "2 3"] as [string, SimulationResult, string, string]] : []),
    [nameB, c.snowcare, COLORS.snowcare, undefined],
  ];
  const times = Array.from(new Set(series.flatMap(([, r]) => r.timeline.map((p) => p.time_min)))).sort((a, b) => a - b);
  const stepAt = (tl: SimulationResult["timeline"], at: number) => {
    let v = 0;
    for (const p of tl) if (p.time_min <= at) v = p.accessible_on_time;
    return v;
  };
  const line = times.map((at) => Object.fromEntries([["t", at], ...series.map(([n, r]) => [n, stepAt(r.timeline, at)])]));
  const fmt = (metric: string, v: number | undefined) => v === undefined ? "—" : metric === "machine_utilisation" ? `${Math.round(v * 100)}%` : num(v, Number.isInteger(v) ? 0 : 1);
  const note = lookaheadNote(i18n, c);

  return (
    <>
      <div className="note note-info text-sm">{comparisonVerdict(i18n, c)}</div>
      {note && <p className="text-[13px] text-muted" data-testid="lookahead-compare">{note}</p>}
      <div className="grid gap-5 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="overflow-x-auto border border-line">
          <table className="data-table">
            <caption className="sr-only">{t("compare.caption")}</caption>
            <thead>
              <tr>
                <th>{t("compare.metric")}</th>
                <th className="text-right">A. {nameA}</th>
                {greedy && <th className="text-right">{nameG}</th>}
                <th className="text-right">B. {nameB}</th>
              </tr>
            </thead>
            <tbody>
              {c.summary.map((r) => {
                const diff = r.snowcare - r.baseline;
                const good = r.better === "neutral" || diff === 0 ? null : (diff > 0) === (r.better === "higher");
                return (
                  <tr key={r.metric}>
                    <td>{tk(`metric.${r.metric}`, r.label)}</td>
                    <td className="seg text-right">{fmt(r.metric, r.baseline)}</td>
                    {greedy && <td className="seg text-right text-muted">{fmt(r.metric, r.greedy)}</td>}
                    <td className={`seg text-right font-medium ${good === null ? "" : good ? "text-ok" : "text-critical"}`}>
                      {fmt(r.metric, r.snowcare)}
                      {good !== null && <span className="sr-only"> ({good ? t("compare.better") : t("compare.worse")})</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <figure className="border border-line p-3">
          <figcaption className="mb-2 text-xs font-medium text-muted">{t("compare.barTitle")}</figcaption>
          <div className="h-56">
            <ResponsiveContainer>
              <BarChart data={bars} margin={{ top: 4, right: 4, left: -22, bottom: 0 }}>
                <CartesianGrid stroke="#e7eaec" vertical={false} />
                <XAxis dataKey="name" tick={<WrapTick />} interval={0} height={38} />
                <YAxis allowDecimals={false} tick={AXIS} />
                <Tooltip contentStyle={TOOLTIP} cursor={{ fill: "#f4f5f2" }} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey={nameA} fill={COLORS.baseline} radius={[2, 2, 0, 0]} />
                {greedy && <Bar dataKey={nameG} fill={COLORS.greedy} radius={[2, 2, 0, 0]} />}
                <Bar dataKey={nameB} fill={COLORS.snowcare} radius={[2, 2, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </figure>
      </div>
      <figure className="border border-line p-3">
        <figcaption className="mb-2 text-xs font-medium text-muted">{t("compare.lineTitle")}</figcaption>
        <div className="h-56">
          <ResponsiveContainer>
            <LineChart data={line} margin={{ top: 4, right: 12, left: -22, bottom: 0 }}>
              <CartesianGrid stroke="#e7eaec" />
              <XAxis dataKey="t" type="number" domain={[0, "dataMax"]} tickFormatter={(v) => simTime(v)} tick={AXIS} />
              <YAxis allowDecimals={false} tick={AXIS} />
              <Tooltip labelFormatter={(v) => simTime(Number(v))} contentStyle={TOOLTIP} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              {series.map(([n, , color, dash]) => (
                <Line key={n} type="stepAfter" dataKey={n} stroke={color} strokeWidth={2} strokeDasharray={dash} dot={false} />
              ))}
            </LineChart>
          </ResponsiveContainer>
        </div>
      </figure>
      <figure className="border border-line p-3">
        <figcaption className="mb-2 text-xs font-medium text-muted">{t("compare.scheduleTitle")}</figcaption>
        <ScheduleChart caption={t("compare.scheduleTitle")} rows={series.flatMap(([n, r, color]) => {
          const ids = Array.from(new Set(r.actions.map((a) => a.machine_id))).sort();
          return (ids.length ? ids : ["—"]).map((mid, i) => ({
            key: `${n}-${mid}`,
            label: i === 0 ? n : "",
            sub: mid,
            color,
            bars: r.actions.filter((a) => a.machine_id === mid).map((a) => {
              const restores = a.beneficiaries.filter((b) => b.restores_now).map((b) => b.requirement_id);
              return {
                key: `${a.id}-${a.segment_id}`,
                label: a.segment_id.replace(/^[A-Z]+-/, ""),
                title: `${n} · ${a.segment_id} · ${a.machine_id} · ${simTime(a.start_time_min)}–${simTime(a.finish_time_min)}` +
                  (restores.length ? ` · ${t("compare.restores", { ids: restores.join(", ") })}` : ""),
                start: a.start_time_min,
                finish: a.finish_time_min,
                tone: "strategy" as const,
                restores: restores.length,
              };
            }),
          }));
        })} />
      </figure>
      <details className="border border-line">
        <summary className="cursor-pointer bg-subtle px-3 py-2 text-xs font-semibold">{t("compare.orderText")}</summary>
      <div className={`grid gap-3 p-3 ${greedy ? "lg:grid-cols-3" : "md:grid-cols-2"}`}>
        {series.map(([n, r]) => (
          <div key={n} className="border border-line">
            <div className="border-b border-line bg-subtle px-3 py-1.5 text-xs font-semibold">{t("compare.order", { name: n })}</div>
            <ol className="divide-y divide-line text-xs">
              {r.actions.length === 0 && <li className="px-3 py-1.5 text-muted">—</li>}
              {r.actions.map((a) => (
                <li key={a.id} className="flex flex-wrap gap-x-2 px-3 py-1.5">
                  <span className="seg font-medium">{a.segment_id}</span>
                  <span className="seg text-muted">{a.machine_id}</span>
                  <span className="seg text-muted">{simTime(a.start_time_min)} → {simTime(a.finish_time_min)}</span>
                  {a.beneficiaries.some((b) => b.restores_now) && (
                    <span className="text-ok">{t("compare.restores", { ids: a.beneficiaries.filter((b) => b.restores_now).map((b) => b.requirement_id).join(", ") })}</span>
                  )}
                </li>
              ))}
            </ol>
          </div>
        ))}
      </div>
      </details>
      <p className="text-xs leading-relaxed text-muted">{t("compare.disclaimer")}</p>
    </>
  );
}
