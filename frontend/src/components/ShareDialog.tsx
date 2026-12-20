import qrcode from "qrcode-generator";
import { useDialogFocus } from "../lib/useDialogFocus";
import { authConfig } from "../lib/auth";
import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../i18n";
import type { Key } from "../i18n/messages";
import { api, ApiError } from "../lib/api";
import { errorText } from "../lib/explain";
import { buildLink } from "../lib/fieldLink";
import { wallTime } from "../lib/format";
import { roadChoices } from "../lib/roads";
import { suggestedForCrew } from "../lib/roadsToCheck";
import type { FieldLinkInfo, SessionView } from "../lib/types";

const HOURS = [4, 8, 12, 24, 72];
const LABEL = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,31}$/;

/** A QR code as SVG paths, drawn locally: the link never goes to a third-party QR service. */
export function QrCode({ text, title, size = 232 }: { text: string; title: string; size?: number }) {
  const { n, path } = useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(text, "Byte");
    qr.make();
    const count = qr.getModuleCount();
    let d = "";
    for (let r = 0; r < count; r++) for (let c = 0; c < count; c++) if (qr.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
    return { n: count, path: d };
  }, [text]);
  const q = 4; // quiet zone, in modules
  return (
    <svg role="img" aria-label={title} viewBox={`${-q} ${-q} ${n + 2 * q} ${n + 2 * q}`} width={size} height={size}
      shapeRendering="crispEdges" className="block bg-white" data-testid="share-qr">
      <title>{title}</title>
      <rect x={-q} y={-q} width={n + 2 * q} height={n + 2 * q} fill="#fff" />
      <path d={path} fill="#0b1620" />
    </svg>
  );
}

interface Props {
  session: SessionView;
  online: boolean;
  onClose: () => void;
  onSession: (s: SessionView) => void;
  onToast: (kind: "ok" | "error", text: string) => void;
  /** The recommended road and its alternatives, suggested first as roads for the crew to check. */
  recommended?: string[];
}

const MAX_ROADS = 20;

export default function ShareDialog({ session, online, onClose, onSession, onToast, recommended = [] }: Props) {
  const i18n = useI18n();
  const { t, tn } = i18n;
  const [label, setLabel] = useState("Field crew");
  const [hours, setHours] = useState(12);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<{ link: FieldLinkInfo; url: string } | null>(null);
  const [copied, setCopied] = useState<"ok" | "failed" | null>(null);
  const [roads, setRoads] = useState<string[]>([]);
  const choices = useMemo(() => roadChoices(session.scenario, Infinity), [session.scenario]);
  const suggested = useMemo(() => suggestedForCrew(session, recommended), [session, recommended]);
  const roadName = (id: string) => {
    const c = choices.find((x) => x.id === id);
    return c ? `${c.name}${c.near ? ` · ${t("field.near", { place: c.near })}` : ""}` : "";
  };
  const toggleRoad = (id: string) => setRoads((r) => (r.includes(id) ? r.filter((x) => x !== id) : r.length < MAX_ROADS ? [...r, id] : r));
  const dialog = useRef<HTMLDivElement>(null);
  useDialogFocus(dialog);
  const links = session.field_links ?? [];
  const labelOk = LABEL.test(label.trim());

  useEffect(() => {
    dialog.current?.querySelector<HTMLElement>("input, button")?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const fail = (e: unknown) => onToast("error", e instanceof ApiError ? errorText(i18n, e.code, e.message) : String(e));

  const create = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!labelOk || busy) return;
    setBusy(true);
    setCopied(null);
    try {
      const r = await api.createFieldLink(session.id, { label: label.trim(), hours, segments: roads });
      setCreated({ link: r.link, url: buildLink(location.origin + location.pathname.replace(/index\.html$/, ""), session.id, r.token) });
      onSession(r.session);
      onToast("ok", t("share.created", { label: r.link.label }));
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (l: FieldLinkInfo) => {
    if (!confirm(t("share.revokeConfirm", { label: l.label }))) return;
    setBusy(true);
    try {
      const r = await api.revokeFieldLink(session.id, l.id);
      onSession(r.session);
      if (created?.link.id === l.id) setCreated(null);
      onToast("ok", t("share.revoked", { label: l.label }));
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.url);
      setCopied("ok");
    } catch {
      setCopied("failed");
    }
  };

  return (
    <div className="share-dialog fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-[rgb(15_37_55/0.45)] p-2 sm:p-6"
      role="dialog" aria-modal="true" aria-labelledby="share-h">
      <div ref={dialog} className="w-full max-w-3xl border border-ink bg-white">
        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div>
            <h2 id="share-h" className="display text-xl">{t("share.title")}</h2>
            <p className="mt-1 text-[13px] text-muted"><span lang="en">{session.scenario.meta.title}</span> · <span className="font-mono">{session.id}</span></p>
          </div>
          <button onClick={onClose} aria-label={t("common.close")} className="btn btn-ghost btn-sm no-print">×</button>
        </div>

        <div className="grid gap-0 md:grid-cols-[minmax(0,1fr)_288px]">
          <div className="space-y-4 p-5">
            <p className="text-sm">{t("share.lead")}</p>
            <p className="note note-info">{t("share.scope")}</p>
            <p className="text-[13px] text-muted" data-testid="share-boundary">
              {t(authConfig().mode === "cognito" ? "share.boundarySignIn" : "share.boundaryOpen")}
            </p>
            {!created && (
              <form onSubmit={create} className="space-y-3 no-print" aria-label={t("share.create")}>
                <label className="block">
                  <span className="field-label">{t("share.label")}</span>
                  <input className="field mt-1 w-full" value={label} maxLength={32} onChange={(e) => setLabel(e.target.value)}
                    aria-invalid={!labelOk} aria-describedby="share-label-hint" data-testid="share-label" />
                  <span id="share-label-hint" className={`field-hint ${labelOk ? "" : "text-critical"}`}>{t("share.labelHint")}</span>
                </label>
                <label className="block">
                  <span className="field-label">{t("share.hours")}</span>
                  <select className="field mt-1 w-full" value={hours} onChange={(e) => setHours(Number(e.target.value))} data-testid="share-hours">
                    {HOURS.map((h) => <option key={h} value={h}>{tn("share.hoursValue", h)}</option>)}
                  </select>
                </label>
                <fieldset className="block" data-testid="share-roads">
                  <legend className="field-label">{t("share.roads")}</legend>
                  <p className="field-hint">{t("share.roadsHint")}</p>
                  {suggested.length > 0 && (
                    <div className="mt-1.5">
                      <p className="text-xs text-muted">{t("share.roadsSuggested")}</p>
                      <ul className="mt-1 divide-y divide-line border border-line">
                        {suggested.map((id) => (
                          <li key={id}>
                            <label className="flex cursor-pointer items-center gap-2 px-2.5 py-1.5 text-[13px]">
                              <input type="checkbox" checked={roads.includes(id)} onChange={() => toggleRoad(id)} className="accent-[#12171e]" />
                              <span className="seg font-medium">{id}</span><span className="truncate text-muted">{roadName(id)}</span>
                            </label>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  <select className="field mt-1.5 w-full" value="" aria-label={t("share.roadsAdd")} data-testid="share-road-add"
                    disabled={roads.length >= MAX_ROADS} onChange={(e) => { if (e.target.value) toggleRoad(e.target.value); }}>
                    <option value="">{t("share.roadsAdd")}</option>
                    {choices.filter((c) => !roads.includes(c.id)).map((c) => <option key={c.id} value={c.id}>{c.id} · {roadName(c.id)}</option>)}
                  </select>
                  {roads.filter((id) => !suggested.includes(id)).length > 0 && (
                    <ul className="mt-1.5 flex flex-wrap gap-1.5">
                      {roads.filter((id) => !suggested.includes(id)).map((id) => (
                        <li key={id}>
                          <button type="button" className="btn btn-secondary btn-sm" onClick={() => toggleRoad(id)} aria-label={t("share.roadsRemove", { id })}>
                            <span className="seg">{id}</span> ×
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </fieldset>
                {!online && <p className="note note-warn">{t("share.offline")}</p>}
                <button type="submit" className="btn btn-dark" disabled={busy || !online || !labelOk} data-testid="share-create">
                  {busy ? t("share.creating") : t("share.create")}
                </button>
              </form>
            )}
            {created && (
              <div className="space-y-3" data-testid="share-result">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <b className="text-[15px]">{created.link.label}</b>
                  <span className="seg text-sm">{t("share.validUntil", { time: wallTime(created.link.expires_at) })}</span>
                </div>
                {(created.link.segments?.length ?? 0) > 0 && (
                  <p className="text-[13px]">{t("share.roadsList")} <span className="seg">{created.link.segments!.join(", ")}</span></p>
                )}
                <label className="block">
                  <span className="sr-only">{t("share.copy")}</span>
                  <input readOnly value={created.url} onFocus={(e) => e.currentTarget.select()} data-testid="share-url"
                    className="field w-full font-mono text-[12px]" />
                </label>
                <div className="flex flex-wrap items-center gap-2 no-print">
                  <button className="btn btn-secondary btn-sm" onClick={copy}>{t("share.copy")}</button>
                  {copied && <span role="status" className="text-xs text-muted">{copied === "ok" ? t("share.copied") : t("share.copyFailed")}</span>}
                </div>
                <p className="note note-warn">{t("share.warning")}</p>
                <p className="text-xs text-muted">{t("share.once")} {t("share.printHint")}</p>
              </div>
            )}
          </div>
          <div className="flex items-center justify-center border-t border-line bg-subtle p-5 md:border-l md:border-t-0">
            {created ? (
              <QrCode text={created.url} title={t("share.qrAlt")} />
            ) : (
              <div aria-hidden className="grid h-[232px] w-[232px] place-items-center border border-dashed border-line-strong text-center text-xs text-faint">
                QR
              </div>
            )}
          </div>
        </div>

        <section className="border-t border-line px-5 py-4 no-print" aria-labelledby="share-list-h">
          <h3 id="share-list-h" className="kpi-label">{t("share.existing")}</h3>
          {links.length === 0 ? (
            <p className="mt-2 text-sm text-muted">{t("share.none")}</p>
          ) : (
            <ul className="mt-2 divide-y divide-line border-y border-line" data-testid="share-list">
              {links.map((l) => (
                <li key={l.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2 text-sm">
                  <span className="min-w-[8rem] font-semibold">{l.label}</span>
                  <span className="font-mono text-xs text-muted">{l.id}</span>
                  <span className={`tag ${l.state === "active" ? "tag-ok" : "tag-neutral"}`}>{t(`share.state.${l.state}` as Key)}</span>
                  <span className="text-xs text-muted">{t("share.expires", { time: wallTime(l.expires_at) })}</span>
                  <span className="text-xs text-muted">{tn("share.reports", l.reports)}</span>
                  {l.state === "active" && (
                    <button className="btn btn-danger btn-sm ml-auto" disabled={busy || !online} onClick={() => void revoke(l)}
                      aria-label={t("share.revokeAria", { label: l.label, id: l.id })}>
                      {t("share.revoke")}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
        <div className="flex justify-end border-t border-line px-5 py-3 no-print">
          <button className="btn btn-secondary" onClick={onClose}>{t("share.done")}</button>
        </div>
      </div>
    </div>
  );
}
