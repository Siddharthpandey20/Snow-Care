import { Component, lazy, Suspense, useMemo, useState, type ComponentProps, type ReactNode } from "react";
import type MapViewType from "./MapView";
import { useI18n } from "../i18n";

// The map library is the largest download in the app (about 800 KB before compression). It is loaded
// only when a map is shown, so the field page opens fast on a slow connection and the map can be
// missing (not yet downloaded, no signal) without taking the rest of the page down with it.
// A rejected lazy import stays rejected, so a retry builds a new one.
const load = () => lazy(() => import("./MapView"));

type Props = ComponentProps<typeof MapViewType>;

class Boundary extends Component<{ fallback: () => ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback() : this.props.children;
  }
}

function Unavailable({ retry, compact }: { retry: () => void; compact?: boolean }) {
  const { t } = useI18n();
  return (
    <div role="status" data-testid="map-unavailable" className="flex h-full w-full flex-col items-start justify-center gap-2 bg-surface p-4 text-sm">
      <b className="text-ink">{t("map.unavailable")}</b>
      <span className="text-muted">{compact ? t("map.unavailableField") : t("map.unavailableConsole")}</span>
      <button className="btn btn-secondary btn-sm" onClick={retry}>{t("common.retry")}</button>
    </div>
  );
}

function Loading() {
  const { t } = useI18n();
  return <div role="status" className="flex h-full w-full items-center justify-center text-sm text-muted">{t("map.loading")}</div>;
}

const OFF_KEY = "snowcare.mapOff";

/** The operator's choice if made on this device; otherwise off when the browser asks to save data. */
export function mapOffInitially(): boolean {
  try {
    const v = localStorage.getItem(OFF_KEY);
    if (v === "1") return true;
    if (v === "0") return false;
  } catch { /* storage unavailable */ }
  const c = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  return !!c?.saveData;
}

function remember(off: boolean) {
  try {
    localStorage.setItem(OFF_KEY, off ? "1" : "0");
  } catch { /* storage unavailable */ }
}

/** Console only: the map switched off to save data. Everything else on the console works without it. */
function MapOff({ onLoad, saveData }: { onLoad: () => void; saveData: boolean }) {
  const { t } = useI18n();
  return (
    <div role="status" data-testid="map-off" className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 border-y border-line bg-subtle px-4 py-2 text-[13px]">
      <b className="text-ink">{t("map.off")}</b>
      <button className="btn btn-secondary btn-sm" onClick={onLoad} data-testid="map-load">{t("map.load")}</button>
      <span className="basis-full text-xs text-muted">{saveData ? `${t("map.offSaveData")} ` : ""}{t("map.offHelp")}</span>
    </div>
  );
}

/** Console: whether the map is switched off, remembered on the device. */
export function useMapOff(): { off: boolean; saveData: boolean; setOff: (off: boolean) => void } {
  const [off, set] = useState(mapOffInitially);
  const [saveData] = useState(() => off && (() => { try { return localStorage.getItem(OFF_KEY) === null; } catch { return false; } })());
  return { off, saveData, setOff: (v: boolean) => { remember(v); set(v); } };
}

export default function MapSlot({ mapOff, ...props }: Props & { mapOff?: ReturnType<typeof useMapOff> }) {
  const { t } = useI18n();
  const [attempt, setAttempt] = useState(0);
  const MapView = useMemo(load, [attempt]);
  // The phone's field page hides its map until asked, so only the console has a data-saving switch.
  if (mapOff?.off) return <MapOff saveData={mapOff.saveData} onLoad={() => mapOff.setOff(false)} />;
  return (
    <div className="relative h-full w-full">
      <Boundary key={attempt} fallback={() => <Unavailable retry={() => setAttempt((a) => a + 1)} compact={props.compact} />}>
        <Suspense fallback={<Loading />}>
          <MapView {...props} />
        </Suspense>
      </Boundary>
      {mapOff && (
        <button onClick={() => mapOff.setOff(true)} data-testid="map-turn-off"
          className="absolute right-2 top-10 z-[5] rounded-[2px] border border-line bg-white/95 px-2 py-1 text-[11.5px] text-ink hover:bg-subtle">
          {t("map.turnOff")}
        </button>
      )}
    </div>
  );
}
