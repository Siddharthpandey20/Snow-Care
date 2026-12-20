import { useI18n } from "../i18n";
import { duration } from "../lib/format";
import type { SessionView } from "../lib/types";

export default function AssumptionsView({ session }: { session: SessionView }) {
  const { t, tk } = useI18n();
  const sc = session.scenario;
  const p = sc.parameters;
  const prov = sc.meta.provenance;
  const nq = session.network_quality;
  const mode = p.planning_mode ?? "lookahead";
  const factor = p.restricted_speed_factor ?? 0.4;
  const warnings: string[] = nq ? [
    ...(nq.components > 1 ? [t("assume.wComponents", { n: nq.components })] : []),
    ...(nq.isolated_nodes.length ? [t("assume.wIsolated", { ids: nq.isolated_nodes.join(", ") })] : []),
    ...(nq.unservable_requirements.length ? [t("assume.wUnservable", { ids: nq.unservable_requirements.join(", ") })] : []),
    ...(nq.unknown_dependent_requirements.length ? [t("assume.wUnknownDependent", { ids: nq.unknown_dependent_requirements.join(", ") })] : []),
    ...(nq.possible_duplicates.length ? [t("assume.wDuplicates", { n: nq.possible_duplicates.length })] : []),
  ] : [];
  const H = ({ children }: { children: React.ReactNode }) => <h2 className="h-section mb-2 mt-5 first:mt-0">{children}</h2>;

  return (
    <div className="grid gap-x-8 gap-y-2 text-[13px] lg:grid-cols-2">
      <section>
        <H>{t("assume.modelTitle")}</H>
        <pre tabIndex={0} aria-label={t("assume.formulas")} className="overflow-x-auto rounded-[5px] border border-line bg-subtle p-3 font-mono text-xs leading-relaxed text-ink">{`V        = L × W × D            [m³]   ${t("assume.fV")}
T_clear  = V ÷ C × 60           [min]  ${t("assume.fClear")}
T_travel = route ÷ speed × 60   [min]  ${t("assume.fTravel")}
T_total  = T_travel + T_setup + T_clear
${t("assume.fRestricted", { f: factor })}`}</pre>
        <p className="mt-2 text-muted">{t("assume.modelNote")}</p>
        <div className="mt-3 overflow-x-auto rounded-[5px] border border-line">
          <table className="data-table">
            <thead><tr><th>{t("common.machine")}</th><th>{t("insp.capacity")}</th><th>{t("insp.speed")}</th><th>{t("common.setup")}</th><th>{t("insp.shiftLen")}</th></tr></thead>
            <tbody>
              {sc.machines.map((m) => (
                <tr key={m.id}>
                  <td><span className="seg">{m.id}</span> <span className="text-muted">{m.name}</span></td><td className="seg">{m.capacity_m3_per_h} m³/h</td>
                  <td className="seg">{m.travel_speed_kmh} km/h</td><td className="seg">{duration(m.setup_min)}</td><td className="seg">{duration(m.operating_time_min)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <H>{t("assume.rankTitle")}</H>
        <p className="mb-2"><span className="tag tag-accent">{mode === "lookahead" ? t("assume.modeLookahead") : t("assume.modeGreedy")}</span></p>
        <ul className="list-disc space-y-1.5 pl-5 text-ink">
          <li>{t("assume.r1")}</li>
          <li>{t("assume.r2")}</li>
          <li>{t("assume.r3")}</li>
          <li>{t("assume.r4")}</li>
          <li>{t("assume.r5")}</li>
          <li>{t("assume.r6")}</li>
          <li>{t("assume.r7")}</li>
          {mode === "lookahead" && <li>{t("assume.rLookahead")}</li>}
          <li>{t("assume.rRestricted", { pct: Math.round(factor * 100) })}</li>
          <li>{t("assume.rWeights", { weights: Object.entries(p.urgency_weights).map(([k, v]) => `${tk(`urgency.${k}`, k)} ${v}`).join(", "), late: p.late_access_value, speed: p.patient_travel_speed_kmh })}</li>
          <li>{t("assume.rTies", { order: p.road_class_priority.join(" > ") })}</li>
          <li>{t("assume.rBaseline")}</li>
        </ul>
      </section>

      <section>
        <H>{t("assume.networkTitle")}</H>
        {nq ? (
          <div data-testid="network-checks">
            <p>{nq.components === 1 ? t("assume.oneNetwork") : t("assume.manyNetworks", { n: nq.components })} · {t("assume.counts", { segs: sc.segments.length, places: sc.nodes.length })}</p>
            {warnings.length === 0 ? <p className="mt-1 text-ok">{t("assume.noProblems")}</p> : (
              <ul className="note note-warn mt-2 list-disc space-y-1 pl-6">{warnings.map((w) => <li key={w}>{w}</li>)}</ul>
            )}
          </div>
        ) : <p className="text-muted">{t("assume.offlineChecks")}</p>}

        <H>{t("assume.provTitle")}</H>
        <div className="overflow-x-auto rounded-[5px] border border-line">
          <table className="data-table" data-testid="provenance-table">
            <thead><tr><th>{t("assume.kind")}</th><th>{t("insp.geometry")}</th><th>{t("insp.roadClass")}</th><th>{t("insp.width")}</th><th>{t("insp.depth")}</th><th>{t("insp.status")}</th></tr></thead>
            <tbody>
              {(["verified", "mapped", "operator", "reconstructed", "synthetic", "unknown"] as const).map((k) => {
                const n = (attr: "road_class" | "width_m" | "snow_depth_m" | "status") => sc.segments.filter((s) => (s.attribute_sources?.[attr] ?? "synthetic") === k).length;
                const g = sc.segments.filter((s) => (s.geometry_status ?? "synthetic") === k).length;
                return (
                  <tr key={k}>
                    <td>{t(`src.${k}`)}</td>
                    <td className="seg">{k === "operator" || k === "unknown" ? "—" : g}</td><td className="seg">{n("road_class")}</td><td className="seg">{n("width_m")}</td><td className="seg">{n("snow_depth_m")}</td><td className="seg">{n("status")}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-muted">{t("assume.provNote", { n: sc.segments.length })}</p>

        <H>{t("assume.freshTitle")}</H>
        <p>{t("assume.fresh", { fresh: p.observation_fresh_min, stale: p.observation_stale_min })}</p>

        <H>{t("assume.dataTitle")}</H>
        <p className="mb-2 text-xs text-muted">{t("assume.dataLang")}</p>
        <dl className="space-y-2">
          <div><dt className="text-xs text-muted">{t("assume.roadData")}</dt><dd>{prov.road_data_source}</dd></div>
          <div><dt className="text-xs text-muted">{t("assume.geomStatus")}</dt><dd className="font-semibold uppercase text-warn">{prov.geometry_status}</dd></div>
          <div><dt className="text-xs text-muted">{t("assume.licence")}</dt><dd>{prov.licence}</dd></div>
          <div><dt className="text-xs text-muted">{t("assume.medical")}</dt><dd>{prov.medical_data}</dd></div>
          <div><dt className="text-xs text-muted">{t("assume.transform")}</dt><dd><ul className="list-disc pl-4">{prov.transformations.map((x) => <li key={x}>{x}</li>)}</ul></dd></div>
        </dl>
        {sc.meta.historical_anchor && <p className="note mt-3">{sc.meta.historical_anchor}</p>}
        <p className="note note-warn mt-3">{prov.disclaimer}</p>

        <H>{t("assume.notTitle")}</H>
        <p className="text-muted">{t("assume.not")}</p>
      </section>
    </div>
  );
}
