import { useEffect, useRef, useState } from "react";
import { ageText } from "../lib/format";
import { retargetable } from "../lib/offline";
import type { ObservationInput } from "../lib/useFieldQueue";
import type { DepthRange, LocalObservation, MachinePassable, RoadCondition, Scenario } from "../lib/types";

const CONDITIONS: [RoadCondition, string][] = [
  ["blocked", "Blocked"],
  ["partially_passable", "Partially passable"],
  ["passable", "Passable"],
  ["unknown", "Unknown"],
];
const DEPTHS: DepthRange[] = ["0-15", "15-30", "30-60", "60-100", "100+"];

interface Props {
  scenario: Scenario;
  segmentId: string | null;
  online: boolean;
  reporter: string;
  records: LocalObservation[];
  counts: { pending: number; failed: number; synced: number };
  syncing: boolean;
  lastSync: { at: string; synced: number; failed: number; networkError: boolean } | null;
  onSave: (input: ObservationInput) => Promise<unknown>;
  onSync: () => void;
  onClose: () => void;
  sessionId: string | null;
  onResend: (records: LocalObservation[]) => Promise<number>;
}

export default function FieldReport(p: Props) {
  const [segment, setSegment] = useState(p.segmentId ?? "");
  const [condition, setCondition] = useState<RoadCondition | "">("");
  const [depth, setDepth] = useState<DepthRange | "">("");
  const [machine, setMachine] = useState<MachinePassable>("unknown");
  const [note, setNote] = useState("");
  const [saved, setSaved] = useState<string | null>(null);
  const [, tick] = useState(0);
  const ref = useRef<HTMLElement>(null);

  // On a phone the form sits below the map: bring it into view and focus it when opened.
  useEffect(() => {
    ref.current?.scrollIntoView({ block: "start", behavior: "smooth" });
    ref.current?.querySelector<HTMLSelectElement>("select")?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (p.segmentId) setSegment(p.segmentId);
  }, [p.segmentId]);
  useEffect(() => {
    const t = setInterval(() => tick((x) => x + 1), 30_000); // keep ages current
    return () => clearInterval(t);
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!segment || !condition) return;
    await p.onSave({ segment_id: segment, condition, snow_depth_range: depth || null, machine_passable: machine, note: note || null });
    setSaved(p.online ? "Saved on this device and sending…" : "Saved on this device. It will be sent when the connection returns.");
    setCondition("");
    setDepth("");
    setMachine("unknown");
    setNote("");
  };

  const mine = [...p.records].reverse().slice(0, 6);
  const orphaned = retargetable(p.records, p.sessionId, new Set(p.scenario.segments.map((s) => s.id)));
  const segName = (id: string) => p.scenario.segments.find((s) => s.id === id)?.name ?? "";

  return (
    <section ref={ref} aria-labelledby="field-h" className="scroll-mt-2 lg:scroll-mt-16 rounded-lg border border-sky-500/40 bg-slate-900 p-3">
      <div className="flex items-center justify-between gap-2">
        <h2 id="field-h" className="text-sm font-semibold uppercase tracking-wide text-sky-300">Field road report</h2>
        <button onClick={p.onClose} aria-label="Close field report" className="rounded px-1.5 text-slate-400 hover:bg-slate-800">✕</button>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px]">
        <span data-testid="connection" className={`rounded px-1.5 py-0.5 font-semibold ${p.online ? "bg-emerald-500/15 text-emerald-300" : "bg-amber-500/20 text-amber-200"}`}>
          {p.online ? "Online" : "Offline"}
        </span>
        <span data-testid="pending-count" className="text-slate-300">{p.counts.pending} pending</span>
        {p.counts.failed > 0 && <span className="text-red-300">{p.counts.failed} refused</span>}
        <span className="text-slate-500">{p.counts.synced} sent</span>
        <span className="ml-auto text-slate-500" title="A random code for this device. It does not identify you.">Reporter {p.reporter || "…"}</span>
      </div>

      <form onSubmit={submit} className="mt-2 space-y-2 text-xs">
        <label className="block text-slate-300">
          Road segment
          <select aria-label="Road segment" required value={segment} onChange={(e) => setSegment(e.target.value)}
            className="mt-0.5 w-full rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm">
            <option value="">Choose on the map or from the list…</option>
            {p.scenario.segments.map((s) => <option key={s.id} value={s.id}>{s.id} · {s.name}</option>)}
          </select>
        </label>
        <fieldset>
          <legend className="text-slate-300">Condition</legend>
          <div className="mt-0.5 grid grid-cols-2 gap-1">
            {CONDITIONS.map(([v, label]) => (
              <label key={v} className={`flex cursor-pointer items-center gap-1.5 rounded border px-2 py-1.5 ${condition === v ? "border-sky-400 bg-sky-500/10" : "border-slate-700"}`}>
                <input type="radio" name="condition" value={v} checked={condition === v} onChange={() => setCondition(v)} required className="accent-sky-400" />
                {label}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="grid grid-cols-2 gap-2">
          <label className="block text-slate-300">
            Snow depth (cm, approx.)
            <select aria-label="Snow depth range" value={depth} onChange={(e) => setDepth(e.target.value as DepthRange | "")}
              className="mt-0.5 w-full rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm">
              <option value="">Not estimated</option>
              {DEPTHS.map((d) => <option key={d} value={d}>{d} cm</option>)}
            </select>
          </label>
          <label className="block text-slate-300">
            Can a machine pass now?
            <select aria-label="Machine can pass" value={machine} onChange={(e) => setMachine(e.target.value as MachinePassable)}
              className="mt-0.5 w-full rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm">
              <option value="unknown">Don't know</option>
              <option value="yes">Yes</option>
              <option value="no">No</option>
            </select>
          </label>
        </div>
        <label className="block text-slate-300">
          Note (optional, no names or phone numbers)
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="e.g. drift near the culvert"
            className="mt-0.5 w-full rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm" />
        </label>
        <div className="flex items-center gap-2">
          <button disabled={!segment || !condition} className="rounded-md bg-sky-500 px-3 py-1.5 text-sm font-semibold text-sky-950 disabled:opacity-50">
            Save report
          </button>
          <button type="button" onClick={p.onSync} disabled={!p.online || p.syncing || p.counts.pending === 0}
            className="rounded-md border border-slate-600 px-3 py-1.5 text-sm disabled:opacity-40">
            {p.syncing ? "Sending…" : "Send now"}
          </button>
        </div>
        {saved && <p role="status" className="text-[11px] text-sky-200">{saved}</p>}
      </form>

      {orphaned.length > 0 && (
        <div role="alert" className="mt-3 rounded border border-red-400/50 bg-red-500/10 p-2 text-[11px] text-red-100">
          {orphaned.length} report{orphaned.length === 1 ? " was" : "s were"} refused because the operation {orphaned.length === 1 ? "it was" : "they were"} filed
          for no longer exists on the server. The road segment{orphaned.length === 1 ? "" : "s"} exist{orphaned.length === 1 ? "s" : ""} in the operation open now.
          <button type="button" disabled={!p.online} onClick={() => void p.onResend(orphaned)}
            className="ml-1 rounded border border-red-300/60 px-2 py-0.5 font-semibold hover:bg-red-500/20 disabled:opacity-50">
            Send to current operation
          </button>
          <span className="block text-red-200/70">Original observation times are kept; the old operation is recorded on each report.</span>
        </div>
      )}

      {mine.length > 0 && (
        <ul className="mt-3 space-y-1 text-[11px]" aria-label="Reports from this device">
          {mine.map((r) => (
            <li key={r.id} data-testid="local-report" data-sync={r.sync_state} className="flex flex-wrap items-center gap-x-2 rounded bg-slate-800/60 px-2 py-1">
              <span className="font-mono text-slate-200">{r.segment_id}</span>
              <span className="text-slate-400">{segName(r.segment_id)}</span>
              <span className="capitalize">{r.condition.replace("_", " ")}</span>
              <span className="text-slate-500">{ageText(r.observed_at)}</span>
              <span className={`ml-auto rounded px-1 font-semibold ${r.sync_state === "synced" ? "text-emerald-300" : r.sync_state === "failed" ? "text-red-300" : "text-amber-200"}`}>
                {r.sync_state === "synced" ? "sent" : r.sync_state === "failed" ? "refused" : "pending"}
              </span>
              {r.sync_state === "failed" && r.last_error && <span className="w-full text-red-300/80">{r.last_error}</span>}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-2 text-[10px] leading-snug text-slate-500">
        Reports are evidence for the control room, not commands. An operator reviews them before the plan changes. Reports stay on this
        device until the server confirms them; offline use needs one earlier online visit.
        {p.lastSync && !p.lastSync.networkError && p.lastSync.synced > 0 && ` Last sent ${ageText(p.lastSync.at)} (${p.lastSync.synced}).`}
        {p.lastSync?.networkError && ` Last send attempt ${ageText(p.lastSync.at)} failed: no connection; will retry.`}
      </p>
    </section>
  );
}
