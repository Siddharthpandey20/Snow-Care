import { lazy, Suspense, useState } from "react";
import { useI18n } from "../i18n";
import { attentionItems, type Attention } from "../lib/attention";
import { ageText } from "../lib/format";
import type { Recommendations, SessionView } from "../lib/types";

export type { Attention };

const SummaryDialog = lazy(() => import("./SummaryDialog"));

const TONE: Record<Attention["tone"], { bar: string; text: string; glyph: string }> = {
  critical: { bar: "bg-critical", text: "text-critical", glyph: "!" },
  warn: { bar: "bg-warn-line", text: "text-warn", glyph: "▲" },
  accent: { bar: "bg-accent", text: "text-accent-strong", glyph: "→" },
  info: { bar: "bg-line-strong", text: "text-muted", glyph: "·" },
};

/**
 * The first thing the operator reads: who is cut off from care, what needs a decision, and the rest of the figures
 * kept small. Scenario figures are simulated; field-report figures are real submissions.
 */
export default function SituationBoard({ session, recs, pending, offline, onGo }: {
  session: SessionView; recs: Recommendations | null; pending: number; offline: boolean; onGo: (a: Attention) => void;
}) {
  const i18n = useI18n();
  const { t, tn } = i18n;
  const st = Object.values(session.segment_status);
  const count = (...s: string[]) => st.filter((x) => s.includes(x)).length;
  const unmet = session.access.filter((a) => !a.accessible);
  const critical = unmet.filter((a) => a.urgency !== "moderate").length;
  const restored = session.access.filter((a) => a.accessible && !a.initially_accessible).length;
  const avail = session.machines.filter((m) => m.available);
  const idle = avail.filter((m) => !m.action_id).length;
  const ov = session.observation_overview;
  // The age shown beside the count is the newest field report's, not the operation's last change of any kind:
  // "0 · just now" read as a report that never came.
  const newestReport = Object.values(session.conditions ?? {}).map((c) => c.latest?.observed_at).filter((x): x is string => !!x)
    .reduce<string | null>((a, b) => (a == null || Date.parse(b) > Date.parse(a) ? b : a), null);
  const items = attentionItems(i18n, session, recs, pending);
  const [all, setAll] = useState(false);
  const [summary, setSummary] = useState(false);
  const shown = all ? items : items.slice(0, 4);

  const Fig = ({ label, value, tone, testid }: { label: string; value: string | number; tone?: string; testid?: string }) => (
    <div className="flex items-baseline justify-between gap-3" data-testid={testid}>
      <dt className="text-muted">{label}</dt>
      <dd className={`seg tnum font-semibold ${tone ?? "text-ink"}`}>{value}</dd>
    </div>
  );

  return (
    <section aria-label={t("strip.label")} data-testid="situation" className="grid border-b border-line bg-surface sm:grid-cols-[minmax(11rem,auto)_minmax(0,1fr)] xl:grid-cols-[minmax(11rem,auto)_minmax(0,1fr)_15rem]">
      {/* 1. Patients cut off: the one number that matters most. */}
      <button onClick={() => onGo({ key: "access", tone: "critical", text: "", target: { place: "access" } })}
        data-testid="sit-cutoff" className={`group flex flex-col items-start justify-center border-b border-line px-4 py-2 text-left sm:border-b-0 sm:border-r ${unmet.length ? "bg-critical-soft/60" : "bg-ok-soft/60"}`}>
        <span className="kpi-label">{t("sit.cutoffLabel")}</span>
        <span className="flex items-baseline gap-2">
          <span className={`display tnum text-[34px] leading-none ${unmet.length ? "text-critical" : "text-ok"}`}>{unmet.length}</span>
          <span className="text-[13px] leading-tight text-ink">
            {unmet.length ? tn("sit.patients", unmet.length) : t("sit.allConnected")}
            {critical > 0 && <><br /><b className="text-critical">{t("strip.criticalHigh", { n: critical })}</b></>}
          </span>
        </span>
        <span className="mt-0.5 text-[11.5px] text-muted group-hover:text-ink group-hover:underline">
          {restored > 0 ? tn("sit.reconnected", restored) : t("sit.seeWho")}
        </span>
      </button>

      {/* 2. What needs the operator, most urgent first. */}
      <div className="min-w-0 px-3 py-1.5" data-testid="attention">
        <div className="mb-0.5 flex items-baseline justify-between gap-2">
          <span className="kpi-label">{t("sit.needsYou")}</span>
          <button onClick={() => setSummary(true)} className="link text-[11.5px]" data-testid="summary-open">{t("sum.open")}</button>
        </div>
        {shown.length === 0 ? (
          <p className="py-1 text-[13px] text-muted">{t("sit.nothing")}</p>
        ) : (
          <ul className="space-y-px">
            {shown.map((a) => {
              const tone = TONE[a.tone];
              const body = (
                <>
                  <span aria-hidden className={`mt-[3px] inline-block h-3 w-[3px] shrink-0 ${tone.bar}`} />
                  <span className={`w-3 shrink-0 text-center text-[11px] font-bold leading-[18px] ${tone.text}`} aria-hidden>{tone.glyph}</span>
                  <span className={`min-w-0 ${a.tone === "accent" ? "font-semibold text-ink" : a.tone === "critical" ? "font-medium text-critical" : "text-ink"}`}>{a.text}</span>
                </>
              );
              return (
                <li key={a.key} data-attn={a.key}>
                  {a.target ? (
                    <button onClick={() => onGo(a)} className="flex w-full items-start gap-1.5 rounded-sm px-1 py-0.5 text-left text-[13px] leading-[18px] hover:bg-subtle">{body}</button>
                  ) : (
                    <div className="flex items-start gap-1.5 px-1 py-0.5 text-[13px] leading-[18px]">{body}</div>
                  )}
                </li>
              );
            })}
            {items.length > shown.length && <li><button onClick={() => setAll(true)} className="link px-1 text-xs">{tn("sit.more", items.length - shown.length)}</button></li>}
          </ul>
        )}
      </div>

      {/* 3. Everything else, small. */}
      <div className="col-span-full flex flex-wrap items-baseline gap-x-5 gap-y-0.5 border-t border-line bg-subtle px-3 py-1 text-[12px] leading-[17px] xl:col-span-1 xl:block xl:border-l xl:border-t-0 xl:py-1.5" data-testid="figures">
        <div className="kpi-label xl:mb-0.5">{t("strip.scenarioState")}</div>
        <dl className="contents">
        <Fig label={t("strip.blocked")} value={count("blocked", "in_progress")} tone={count("blocked", "in_progress") ? "text-critical" : undefined} />
        <Fig label={t("sit.slowUnknown")} value={`${count("restricted")} / ${count("unknown")}`} />
        <Fig label={t("strip.machines")} value={`${avail.length}/${session.machines.length} · ${t("strip.idle", { n: idle })}`} tone={avail.length ? undefined : "text-critical"} />
        <Fig label={t("strip.fieldReports")} value={`${ov?.total ?? 0}${newestReport ? ` · ${t("strip.newest", { age: ageText(newestReport) })}` : ""}`} testid="ops-received" />
        </dl>
        {offline && <p className="text-[11px] text-warn">{t("strip.lastSynced")}</p>}
      </div>
      {summary && (
        <Suspense fallback={null}>
          <SummaryDialog session={session} recs={recs} pending={pending} onClose={() => setSummary(false)} />
        </Suspense>
      )}
    </section>
  );
}
