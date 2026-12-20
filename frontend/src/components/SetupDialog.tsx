import { useEffect, useMemo, useRef, useState } from "react";
import { useDialogFocus } from "../lib/useDialogFocus";
import { useI18n } from "../i18n";
import type { Scenario, SessionEdits, Urgency } from "../lib/types";

interface Props {
  scenario: Scenario; // the base scenario as loaded for the current session
  onClose: () => void;
  onStart: (edits: SessionEdits) => void;
  busy: boolean;
}

type SegStatus = "open" | "blocked" | "restricted" | "unknown";
type SegEdit = { status: SegStatus; depth: number; density: number | null };

/** Snow types an operator can pick, at the midpoint of the typical density range (Paterson, The Physics of Glaciers). */
export const SNOW_TYPES: ["fresh" | "damp" | "settled" | "packed", number][] = [["fresh", 60], ["damp", 150], ["settled", 250], ["packed", 375]];

export default function SetupDialog({ scenario, onClose, onStart, busy }: Props) {
  const { t, tn } = useI18n();
  const editable = scenario.segments.filter((s) => s.status !== "cleared");
  const baseStatus = (s: Scenario["segments"][number]): SegStatus => (s.status === "cleared" ? "open" : s.status);
  const [segs, setSegs] = useState<Record<string, SegEdit>>(() =>
    Object.fromEntries(editable.map((s) => [s.id, { status: baseStatus(s), depth: s.snow_depth_m ?? 0.4, density: s.snow_density_kg_m3 ?? null }])),
  );
  const [machines, setMachines] = useState(() => Object.fromEntries(scenario.machines.map((m) => [m.id, { available: m.available, capacity: m.capacity_m3_per_h }])));
  const [reqs, setReqs] = useState(() => Object.fromEntries(scenario.requirements.map((r) => [r.id, { deadline: r.deadline_min, active: r.active }])));
  const [added, setAdded] = useState<SessionEdits["added_requirements"]>([]);
  const villages = scenario.nodes.filter((n) => n.kind === "village");
  const [draft, setDraft] = useState({ origin: villages[0]?.id ?? "", urgency: "high" as Urgency, facility: scenario.facilities[0]?.id ?? "", deadline: 480 });
  const dialog = useRef<HTMLDivElement>(null);
  useDialogFocus(dialog);

  useEffect(() => {
    dialog.current?.querySelector<HTMLElement>("button, input, select")?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const edits = useMemo<SessionEdits>(() => {
    const out: SessionEdits = { segment_overrides: [], machine_overrides: [], requirement_overrides: [], added_requirements: added };
    for (const s of editable) {
      const e = segs[s.id];
      const densityChanged = e.status === "blocked" && e.density !== null && e.density !== (s.snow_density_kg_m3 ?? null);
      if (e.status !== baseStatus(s) || (e.status === "blocked" && e.depth !== s.snow_depth_m) || densityChanged) {
        out.segment_overrides!.push({
          segment_id: s.id, status: e.status,
          ...(e.status === "blocked" ? { snow_depth_m: e.depth } : {}),
          ...(densityChanged ? { snow_density_kg_m3: e.density! } : {}),
        });
      }
    }
    for (const m of scenario.machines) {
      const e = machines[m.id];
      if (e.available !== m.available || e.capacity !== m.capacity_m3_per_h)
        out.machine_overrides!.push({ machine_id: m.id, available: e.available, capacity_m3_per_h: e.capacity });
    }
    for (const r of scenario.requirements) {
      const e = reqs[r.id];
      if (e.deadline !== r.deadline_min || e.active !== r.active)
        out.requirement_overrides!.push({ requirement_id: r.id, deadline_min: e.deadline, active: e.active });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [segs, machines, reqs, added, scenario]);

  const changes = (edits.segment_overrides?.length ?? 0) + (edits.machine_overrides?.length ?? 0) + (edits.requirement_overrides?.length ?? 0) + (added?.length ?? 0);
  const nextId = `P-${String(90 + (added?.length ?? 0)).padStart(2, "0")}`;
  const small = "field min-h-0 py-1 text-[13px]";

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-[rgb(15_37_55/0.45)] p-2 sm:p-6" role="dialog" aria-modal="true" aria-labelledby="setup-h">
      <div ref={dialog} className="w-full max-w-5xl rounded-[6px] border border-line bg-white shadow-[0_8px_32px_rgb(15_37_55/0.2)]">
        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div>
            <h2 id="setup-h" className="text-lg font-semibold">{t("setup.title")}</h2>
            <p className="text-[13px] text-muted">{t("setup.intro", { title: scenario.meta.title })}</p>
          </div>
          <button onClick={onClose} aria-label={t("common.close")} className="btn btn-ghost btn-sm">×</button>
        </div>
        <div className="grid gap-6 p-5 lg:grid-cols-2">
          <section>
            <h3 className="h-section mb-2">{t("setup.roads")}</h3>
            <div className="max-h-80 overflow-y-auto rounded-[5px] border border-line">
              <table className="data-table">
                <thead className="sticky top-0"><tr><th>{t("common.segment")}</th><th>{t("insp.status")}</th><th>{t("setup.depth")}</th><th>{t("setup.snowType")}</th></tr></thead>
                <tbody>
                  {editable.map((s) => (
                    <tr key={s.id}>
                      <td><span className="seg">{s.id}</span> <span className="text-muted">{s.road_class}</span><div className="text-xs text-muted">{s.name}</div></td>
                      <td>
                        <label className="flex items-center gap-1.5 text-xs">
                          <input type="checkbox" aria-label={t("setup.blockedAria", { id: s.id })} checked={segs[s.id].status === "blocked"} className="accent-[#b42318]"
                            onChange={(e) => setSegs({ ...segs, [s.id]: { ...segs[s.id], status: e.target.checked ? "blocked" : "open" } })} />
                          {t("status.blocked")}
                        </label>
                        <select aria-label={t("setup.statusAria", { id: s.id })} value={segs[s.id].status} className={`${small} mt-1 w-auto`}
                          onChange={(e) => setSegs({ ...segs, [s.id]: { ...segs[s.id], status: e.target.value as SegStatus } })}>
                          {(["open", "blocked", "restricted", "unknown"] as const).map((v) => <option key={v} value={v}>{t(`status.${v}`)}</option>)}
                        </select>
                      </td>
                      <td><input type="number" aria-label={t("setup.depthAria", { id: s.id })} min={0} max={15} step={0.05} disabled={segs[s.id].status !== "blocked"} value={segs[s.id].depth}
                        onChange={(e) => setSegs({ ...segs, [s.id]: { ...segs[s.id], depth: Number(e.target.value) } })} className={`${small} w-20`} /></td>
                      <td><select aria-label={t("setup.snowTypeAria", { id: s.id })} disabled={segs[s.id].status !== "blocked"} value={segs[s.id].density ?? ""} className={`${small} w-auto`}
                        onChange={(e) => setSegs({ ...segs, [s.id]: { ...segs[s.id], density: e.target.value ? Number(e.target.value) : null } })}>
                        <option value="">{t("setup.snowAssumed", { d: scenario.parameters?.reference_snow_density_kg_m3 ?? 300 })}</option>
                        {SNOW_TYPES.map(([k, d]) => <option key={k} value={d}>{t(`snow.${k}` as const, { d })}</option>)}
                      </select></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <h3 className="h-section mb-2 mt-5">{t("mach.title")}</h3>
            <div className="space-y-2">
              {scenario.machines.map((m) => (
                <div key={m.id} className="flex flex-wrap items-center gap-4 text-[13px]">
                  <label className="flex items-center gap-1.5"><input type="checkbox" className="accent-[#12171e]" checked={machines[m.id].available}
                    onChange={(e) => setMachines({ ...machines, [m.id]: { ...machines[m.id], available: e.target.checked } })} /> {t("setup.available", { id: m.id })}</label>
                  <label className="flex items-center gap-1.5">{t("insp.capacity")}
                    <input type="number" min={50} max={20000} step={50} value={machines[m.id].capacity}
                      onChange={(e) => setMachines({ ...machines, [m.id]: { ...machines[m.id], capacity: Number(e.target.value) } })} className={`${small} w-24`} /> m³/h</label>
                </div>
              ))}
            </div>
          </section>
          <section>
            <h3 className="h-section mb-2">{t("setup.requirements")}</h3>
            <div className="max-h-56 overflow-y-auto rounded-[5px] border border-line">
              <table className="data-table">
                <thead className="sticky top-0"><tr><th>{t("access.req")}</th><th>{t("access.urgency")}</th><th>{t("setup.active")}</th><th>{t("setup.deadline")}</th></tr></thead>
                <tbody>
                  {scenario.requirements.map((r) => (
                    <tr key={r.id}>
                      <td className="seg">{r.id}</td><td>{t(`urgency.${r.urgency}`)}</td>
                      <td><input type="checkbox" aria-label={t("setup.activeAria", { id: r.id })} checked={reqs[r.id].active} className="accent-[#12171e]"
                        onChange={(e) => setReqs({ ...reqs, [r.id]: { ...reqs[r.id], active: e.target.checked } })} /></td>
                      <td><input type="number" aria-label={t("setup.deadlineAria", { id: r.id })} min={1} max={10080} step={10} value={reqs[r.id].deadline}
                        onChange={(e) => setReqs({ ...reqs, [r.id]: { ...reqs[r.id], deadline: Number(e.target.value) } })} className={`${small} w-24`} /></td>
                    </tr>
                  ))}
                  {added?.map((r) => (
                    <tr key={r.id} className="bg-accent-soft">
                      <td className="seg">{r.id}</td><td>{t(`urgency.${r.urgency}`)}</td><td>{t("setup.new")}</td><td className="seg">{r.deadline_min}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <fieldset className="mt-4 rounded-[5px] border border-line p-3 text-[13px]">
              <legend className="px-1 font-medium">{t("setup.addTitle")}</legend>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="field-label">{t("setup.village")}<select value={draft.origin} onChange={(e) => setDraft({ ...draft, origin: e.target.value })} className="field mt-1">
                  {villages.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></label>
                <label className="field-label">{t("setup.urgency")}<select value={draft.urgency} onChange={(e) => setDraft({ ...draft, urgency: e.target.value as Urgency })} className="field mt-1">
                  {(["critical", "high", "moderate"] as const).map((u) => <option key={u} value={u}>{t(`urgency.${u}`)}</option>)}</select></label>
                <label className="field-label">{t("access.facility")}<select value={draft.facility} onChange={(e) => setDraft({ ...draft, facility: e.target.value })} className="field mt-1">
                  {scenario.facilities.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select></label>
                <label className="field-label">{t("setup.deadlineFrom")}<input type="number" min={1} max={10080} value={draft.deadline} onChange={(e) => setDraft({ ...draft, deadline: Number(e.target.value) })}
                  className="field mt-1" /></label>
              </div>
              <p className="mt-2 text-xs text-muted">{t("setup.addNote")}</p>
              <button type="button" className="btn btn-secondary btn-sm mt-2"
                onClick={() => setAdded([...(added ?? []), { id: nextId, origin_node: draft.origin, urgency: draft.urgency, facility_id: draft.facility, deadline_min: draft.deadline, journey_type: "emergency_referral" }])}>
                {t("setup.add", { id: nextId })}
              </button>
            </fieldset>
          </section>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-5 py-3">
          <span className="mr-auto text-[13px] text-muted">{tn("setup.changes", changes)}</span>
          <button onClick={onClose} className="btn btn-ghost">{t("common.cancel")}</button>
          <button disabled={busy} onClick={() => onStart(edits)} className="btn btn-primary">{t("setup.start")}</button>
        </div>
      </div>
    </div>
  );
}
