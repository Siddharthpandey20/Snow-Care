import { go, type Route } from "../App";
import { LanguageSelect, useI18n } from "../i18n";

export function Logo({ className = "h-7 w-7" }: { className?: string }) {
  return <img src="/favicon.svg" alt="" className={className} />;
}

/** The navy product bar shared by the landing page, console and field mode. */
export default function TopBar({ route, online, busy, pending }: { route: Route; online?: boolean; busy?: boolean; pending?: number }) {
  const { t, tn } = useI18n();
  const nav: [Route, string][] = [["landing", t("nav.overview")], ["console", t("nav.console")], ["field", t("nav.field")]];
  return (
    <header className="bg-navy text-white">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 px-3 py-2 sm:px-4">
        <a href="#/" onClick={(e) => { e.preventDefault(); go("landing"); }} className="flex items-center gap-2.5">
          <Logo />
          <span className="leading-tight">
            <span className="block text-[15px] font-semibold tracking-tight">SnowCare</span>
            <span className="block text-[11px] text-white/70">{t("nav.tagline")}</span>
          </span>
        </a>
        <nav aria-label={t("nav.label")} className="order-3 flex w-full gap-1 overflow-x-auto sm:order-none sm:w-auto">
          {nav.map(([r, label]) => (
            <a key={r} href={r === "landing" ? "#/" : `#/${r}`} aria-current={route === r ? "page" : undefined}
              className={`whitespace-nowrap rounded-[4px] px-2.5 py-1.5 text-sm ${route === r ? "bg-white/12 font-medium text-white" : "text-white/75 hover:bg-white/8 hover:text-white"}`}>
              {label}
            </a>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-3 text-xs">
          {online !== undefined && (
            <span data-testid="net-status" className="flex items-center gap-1.5">
              <span aria-hidden className={`inline-block h-2 w-2 rounded-full ${online ? "bg-[#5ccf9a]" : "bg-[#f2b84b]"}`} />
              {online ? t("common.online") : t("common.offline")}
              {pending ? <span className="text-white/70">· {tn("app.pendingCount", pending)}</span> : null}
            </span>
          )}
          {busy && <span className="text-white/70" role="status">{t("common.working")}</span>}
          <span className="hidden rounded-[3px] border border-[#f2b84b]/60 px-1.5 py-0.5 font-medium text-[#f7cf80] md:inline" title={t("common.simulationTitle")}>
            {t("common.simulation")}
          </span>
          <LanguageSelect />
        </div>
      </div>
    </header>
  );
}
