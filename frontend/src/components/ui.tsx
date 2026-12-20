import { useI18n } from "../i18n";
import type { RuntimeStatus, Urgency } from "../lib/types";

const URGENCY_CLASS: Record<Urgency, string> = { critical: "tag-critical", high: "tag-warn", moderate: "tag-info" };

export function UrgencyTag({ u }: { u: Urgency }) {
  const { t } = useI18n();
  return <span className={`tag ${URGENCY_CLASS[u]}`}>{t(`urgency.${u}`)}</span>;
}

const STATUS_CLASS: Record<RuntimeStatus, string> = {
  open: "tag-neutral", blocked: "tag-critical", in_progress: "tag-info", cleared: "tag-accent", unknown: "tag-neutral", restricted: "tag-warn",
};

export function StatusTag({ s }: { s: RuntimeStatus }) {
  const { t } = useI18n();
  return <span className={`tag ${STATUS_CLASS[s]}`}>{t(`status.${s}`)}</span>;
}

const CONF_CLASS: Record<string, string> = { high: "tag-ok", medium: "tag-info", low: "tag-warn", none: "tag-neutral" };

export function ConfidenceTag({ confidence, category }: { confidence: string; category: string }) {
  const { t, tk } = useI18n();
  return (
    <span className={`tag ${CONF_CLASS[confidence] ?? "tag-neutral"}`} title={t("rec.confidenceNote")}>
      {tk(`cat.${category}`, category)} · {tk(`conf.${confidence}`, confidence)}
    </span>
  );
}
