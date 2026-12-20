import { lazy, Suspense, useEffect, useState } from "react";
import { useI18n } from "./i18n";
import Landing from "./components/Landing";
import AuthGate from "./components/AuthGate";

const Operations = lazy(() => import("./Operations"));
const Report = lazy(() => import("./components/Report"));

export type Route = "landing" | "console" | "field" | "report";

/** "#/console" and "#/field" open the operations views; a ?scenario= or ?session= link (older links, tests) opens the console. */
export function routeFromLocation(loc: Pick<Location, "hash" | "search">): Route {
  const h = loc.hash.replace(/^#\/?/, "").split("?")[0];
  if (h === "console") return "console";
  if (h === "field") return "field";
  if (h === "report") return "report";
  if (h === "" && /[?&](scenario|session)=/.test(loc.search)) return "console";
  return "landing";
}

export function go(route: Route) {
  location.hash = route === "landing" ? "/" : `/${route}`;
}

export default function App() {
  const { t } = useI18n();
  const [route, setRoute] = useState<Route>(() => routeFromLocation(location));
  useEffect(() => {
    const on = () => {
      setRoute(routeFromLocation(location));
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  useEffect(() => {
    document.title = route === "landing" ? t("app.titleLanding") : route === "field" ? t("app.titleField") : route === "report" ? t("report.docTitle") : t("app.titleConsole");
  }, [route, t]);

  return (
    <>
      <a href="#main" onClick={(e) => { e.preventDefault(); document.getElementById("main")?.focus(); }}
        className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-[60] focus:rounded focus:bg-white focus:px-3 focus:py-2 focus:text-ink">
        {t("common.skipToContent")}
      </a>
      {route === "landing" ? (
        <Landing />
      ) : (
        <Suspense fallback={<div className="flex min-h-screen items-center justify-center text-muted" role="status">{t("common.loading")}</div>}>
          <AuthGate>{route === "report" ? <Report /> : <Operations mode={route} />}</AuthGate>
        </Suspense>
      )}
    </>
  );
}
