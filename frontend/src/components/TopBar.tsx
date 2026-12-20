import type { ReactNode } from "react";
import { go, type Route } from "../App";
import { LanguageSelect, useI18n } from "../i18n";
import { AccountBadge } from "./AuthGate";

/**
 * The SnowCare mark: a switchback mountain road (white) that ends at a medical cross (orange).
 * Drawn on a 32-unit grid with square caps and mitred joins so it stays legible at 16 px.
 * The same geometry is the favicon (public/favicon.svg) and the PWA icons.
 */
export function Mark({ size = 28, title }: { size?: number; title?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" role={title ? "img" : undefined} aria-hidden={title ? undefined : true} className="shrink-0">
      {title && <title>{title}</title>}
      <rect width="32" height="32" rx="3" fill="#12171e" />
      <path d="M4.5 27.5 20 22 8.5 15.8 21.5 9.6" fill="none" stroke="#fff" strokeWidth="3.4" strokeLinejoin="miter" strokeMiterlimit="4" strokeLinecap="square" />
      <path d="M22.4 3.5h4.2v4.1h4v4.2h-4v4.1h-4.2v-4.1h-4V7.6h4z" fill="#f06a1a" />
    </svg>
  );
}

/** Mark plus wordmark. On dark backgrounds the tile gets a hairline so it does not dissolve into the bar. */
export function Logo({ sub, onDark = true, size = 28 }: { sub?: ReactNode; onDark?: boolean; size?: number }) {
  return (
    <span className="flex items-center gap-2.5">
      <span className={onDark ? "rounded-[4px] ring-1 ring-white/25" : ""}><Mark size={size} /></span>
      <span className="leading-none">
        <span className={`display block text-[19px] tracking-[-0.005em] ${onDark ? "text-white" : "text-ink"}`}>
          Snow<span className="font-[800]">Care</span>
        </span>
        {sub && <span className={`mt-0.5 block text-[10.5px] ${onDark ? "text-white/65" : "text-muted"}`}>{sub}</span>}
      </span>
    </span>
  );
}

/** The ink product bar shared by the landing page, console and field mode. */
export default function TopBar({ route, online, busy, pending, minimal }: { route: Route; online?: boolean; busy?: boolean; pending?: number; minimal?: boolean }) {
  const { t, tn } = useI18n();
  const nav: [Route, string][] = [["landing", t("nav.overview")], ["console", t("nav.console")], ["field", t("nav.field")]];
  return (
    <header className="shrink-0 border-b border-black bg-navy text-white">
      <div className="flex min-h-12 flex-wrap items-stretch gap-x-6 px-3 sm:px-4">
        <a href="#/" onClick={(e) => { e.preventDefault(); go("landing"); }} className="flex items-center py-2">
          <Logo sub={<span className="hidden sm:inline">{t("nav.tagline")}</span>} />
        </a>
        {!minimal && <nav aria-label={t("nav.label")} className="order-3 -mx-3 flex w-[calc(100%+1.5rem)] items-stretch overflow-x-auto border-t border-white/10 sm:order-none sm:mx-0 sm:w-auto sm:border-0">
          {nav.map(([r, label]) => (
            <a key={r} href={r === "landing" ? "#/" : `#/${r}`} aria-current={route === r ? "page" : undefined}
              className={`flex items-center whitespace-nowrap border-b-2 px-3 py-2 text-[13.5px] ${route === r ? "border-white font-semibold text-white" : "border-transparent text-white/70 hover:text-white"}`}>
              {label}
            </a>
          ))}
        </nav>}
        <div className="ml-auto flex items-center gap-3 py-2 text-xs">
          {online !== undefined && (
            <span data-testid="net-status" className="flex items-center gap-1.5">
              <span aria-hidden className={`inline-block h-2 w-2 ${online ? "rounded-full bg-[#4ade80]" : "rotate-45 bg-[#fbbf24]"}`} />
              {online ? t("common.online") : t("common.offline")}
              {pending ? <span className="text-white/70">· {tn("app.pendingCount", pending)}</span> : null}
            </span>
          )}
          {busy && <span className="text-white/70" role="status">{t("common.working")}</span>}
          <span className="hidden border border-[#fbbf24]/70 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold uppercase tracking-wide text-[#fcd34d] md:inline" title={t("common.simulationTitle")}>
            {t("common.simulation")}
          </span>
          <AccountBadge />
          <LanguageSelect />
        </div>
      </div>
    </header>
  );
}
