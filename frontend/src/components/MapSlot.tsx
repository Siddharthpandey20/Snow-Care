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

export default function MapSlot(props: Props) {
  const [attempt, setAttempt] = useState(0);
  const MapView = useMemo(load, [attempt]);
  return (
    <Boundary key={attempt} fallback={() => <Unavailable retry={() => setAttempt((a) => a + 1)} compact={props.compact} />}>
      <Suspense fallback={<Loading />}>
        <MapView {...props} />
      </Suspense>
    </Boundary>
  );
}
