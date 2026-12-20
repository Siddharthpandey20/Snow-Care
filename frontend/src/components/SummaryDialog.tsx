import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../i18n";
import { wallTime } from "../lib/format";
import { smsParts, textSummary } from "../lib/summary";
import { useDialogFocus } from "../lib/useDialogFocus";
import type { Recommendations, SessionView } from "../lib/types";

/** The situation as plain text, for SMS or a messaging group where the console cannot be opened. */
export default function SummaryDialog({ session, recs, pending, onClose }: {
  session: SessionView; recs: Recommendations | null; pending: number; onClose: () => void;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  const [short, setShort] = useState(true);
  const text = useMemo(() => textSummary(i18n, session, recs, pending, wallTime(new Date().toISOString()), short), [i18n, session, recs, pending, short]);
  const [copied, setCopied] = useState<"ok" | "failed" | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useDialogFocus(box);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    area.current?.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied("ok");
    } catch {
      area.current?.select();
      setCopied("failed");
    }
  };
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-[rgb(15_37_55/0.45)] p-2 sm:p-6"
      role="dialog" aria-modal="true" aria-labelledby="summary-h">
      <div ref={box} className="w-full max-w-2xl border border-ink bg-white">
        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div>
            <h2 id="summary-h" className="display text-xl">{t("sum.title")}</h2>
            <p className="mt-1 text-[13px] text-muted">{t("sum.intro")}</p>
          </div>
          <button onClick={onClose} aria-label={t("common.close")} className="btn btn-ghost btn-sm">×</button>
        </div>
        <div className="space-y-3 p-5">
          <fieldset className="flex flex-wrap gap-2 text-[13px]">
            <legend className="sr-only">{t("sum.length")}</legend>
            {([[true, t("sum.short")], [false, t("sum.full")]] as const).map(([v, label]) => (
              <label key={String(v)} className={`flex cursor-pointer items-center gap-2 border px-3 py-1.5 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-info ${short === v ? "border-ink bg-ink text-white" : "border-line-strong"}`}>
                <input type="radio" name="sum-length" className="sr-only" checked={short === v} onChange={() => { setShort(v); setCopied(null); }} />
                {label}
              </label>
            ))}
          </fieldset>
          <textarea ref={area} readOnly value={text} rows={Math.min(18, text.split("\n").length + 1)} aria-label={t("sum.title")}
            data-testid="summary-text" className="field font-mono text-[12.5px] leading-snug" />
          <div className="flex flex-wrap items-center gap-3">
            <button onClick={() => void copy()} className="btn btn-dark" data-testid="summary-copy">{t("sum.copy")}</button>
            <span className="text-xs text-muted" data-testid="summary-size">{t("sum.chars", { n: text.length })} · {t("sum.sms", { n: smsParts(text).parts })}</span>
            <span role="status" className="text-[13px]">{copied === "ok" ? t("sum.copied") : copied === "failed" ? t("sum.copyFailed") : ""}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
