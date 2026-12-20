import "@fontsource-variable/archivo/standard.css"; // wght + wdth axes (Latin)
import "@fontsource-variable/noto-sans-devanagari/wght.css"; // Hindi
import "@fontsource-variable/jetbrains-mono/wght.css"; // IDs and codes
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { I18nProvider } from "./i18n";
import "./index.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <I18nProvider>
      <App />
    </I18nProvider>
  </StrictMode>,
);

// Offline support: the service worker caches the app shell and bundled scenario after the
// first successful visit. It is registered only in production builds.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch((e) => console.warn("service worker registration failed", e));
  });
}
