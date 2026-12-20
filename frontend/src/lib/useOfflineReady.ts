import { useEffect, useState } from "react";

/**
 * Whether this device can open SnowCare with no signal.
 * - "unsupported": no service worker (development build, private mode, old browser). The page works
 *   while it stays open, but would not reopen offline.
 * - "preparing": the files needed offline are still downloading.
 * - "development": the development server, which registers no service worker; nothing is shown.
 * - "ready": the page reopens with no signal. `map` says whether the map library is stored too
 *   (the field page works without it; the road list does not need it).
 * The service worker reports its caches by message (see pwa/sw.js); nothing here guesses.
 */
export type OfflineReadiness = { state: "unsupported" | "preparing" | "ready" | "development"; map: boolean };

type SwStatus = { type: "snowcare-offline"; core: boolean; rest: boolean };

export function useOfflineReady(online: boolean): OfflineReadiness {
  const supported = typeof navigator !== "undefined" && "serviceWorker" in navigator && import.meta.env.PROD;
  const [status, setStatus] = useState<OfflineReadiness>({
    state: !import.meta.env.PROD ? "development" : supported ? "preparing" : "unsupported",
    map: false,
  });

  useEffect(() => {
    if (!supported) return;
    const sw = navigator.serviceWorker;
    const onMessage = (e: MessageEvent) => {
      const d = e.data as SwStatus | undefined;
      if (d?.type !== "snowcare-offline") return;
      setStatus({ state: d.core ? "ready" : "preparing", map: d.rest });
    };
    sw.addEventListener("message", onMessage);
    const ask = () => sw.controller?.postMessage("snowcare-offline?");
    ask();
    sw.addEventListener("controllerchange", ask);
    void sw.ready.then(ask);
    return () => {
      sw.removeEventListener("message", onMessage);
      sw.removeEventListener("controllerchange", ask);
    };
  }, [supported]);

  // Signal came back: ask again, which also restarts an interrupted background download.
  useEffect(() => {
    if (supported && online) navigator.serviceWorker.controller?.postMessage("snowcare-offline?");
  }, [supported, online]);

  return status;
}
