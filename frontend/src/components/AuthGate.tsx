import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useI18n } from "../i18n";
import type { Key } from "../i18n/messages";
import { currentLink, linkFromLocation } from "../lib/fieldLink";
import { authConfig, loadTokens, rolesOf, setAuthConfig, setNewPassword, signIn, signOut, type AuthConfig } from "../lib/auth";
import { Logo } from "./TopBar";

const BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? "";
const CONFIG_KEY = "snowcare.authConfig";

export type AuthState = { mode: "none" } | { mode: "cognito"; username: string; roles: string[] };
const Ctx = createContext<AuthState>({ mode: "none" });
export const useAuth = () => useContext(Ctx);

/** Field mode opened from a field link: the link's key, checked by the API, takes the place of sign-in. */
function fieldLinkPage(): boolean {
  return /^#\/?field/.test(location.hash) && (linkFromLocation(location) !== null || currentLink() !== null);
}

function current(): AuthState {
  const c = authConfig();
  const t = loadTokens();
  return c.mode === "cognito" && t ? { mode: "cognito", username: t.username, roles: rolesOf(t.access) } : { mode: "none" };
}

/**
 * Asks the API whether this deployment requires sign-in. In the public demo (mode "none") it renders the app
 * unchanged. Offline, it falls back to the last mode this device saw so the offline copy stays usable.
 */
export default function AuthGate({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [state, setState] = useState<AuthState>({ mode: "none" });
  const [needsSignIn, setNeedsSignIn] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const apply = (c: AuthConfig) => {
      setAuthConfig(c);
      setState(current());
      setNeedsSignIn(c.mode === "cognito" && !loadTokens() && !fieldLinkPage());
      setReady(true);
    };
    fetch(`${BASE}/health`)
      .then((r) => r.json() as Promise<{ auth?: AuthConfig }>)
      .then((h) => {
        if (cancelled) return;
        const c: AuthConfig = h.auth?.mode === "cognito" && h.auth.region && h.auth.client_id ? h.auth : { mode: "none" };
        try { localStorage.setItem(CONFIG_KEY, JSON.stringify(c)); } catch { /* storage full or blocked */ }
        apply(c);
      })
      .catch(() => {
        if (cancelled) return;
        let c: AuthConfig = { mode: "none" };
        try { c = (JSON.parse(localStorage.getItem(CONFIG_KEY) ?? "null") as AuthConfig | null) ?? c; } catch { /* ignore */ }
        setAuthConfig(c);
        setState(current());
        setNeedsSignIn(false); // offline: show the saved copy; requests will fail as offline, not as signed out
        setReady(true);
      });
    const onAuth = () => {
      setState(current());
      setNeedsSignIn(authConfig().mode === "cognito" && !loadTokens() && !fieldLinkPage());
    };
    window.addEventListener("snowcare:auth", onAuth);
    return () => {
      cancelled = true;
      window.removeEventListener("snowcare:auth", onAuth);
    };
  }, []);

  if (!ready) return <Loading />;
  if (needsSignIn) return <SignIn />;
  return <Ctx.Provider value={state}>{children}</Ctx.Provider>;
}

function Loading() {
  const { t } = useI18n();
  return <div className="flex min-h-screen items-center justify-center text-muted" role="status">{t("common.loading")}</div>;
}

function SignIn() {
  const { t } = useI18n();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [challenge, setChallenge] = useState<string | null>(null);
  const [error, setError] = useState<Key | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const r = challenge ? await setNewPassword(username.trim(), password, challenge) : await signIn(username.trim(), password);
    setBusy(false);
    if (r.ok) return;
    setPassword("");
    if ("challenge" in r) setChallenge(r.session);
    else setError(r.error as Key);
  }

  return (
    <main id="main" tabIndex={-1} className="flex min-h-screen items-start justify-center bg-canvas px-4 py-16">
      <form onSubmit={submit} className="w-full max-w-sm border border-ink bg-surface p-6" aria-labelledby="signin-title">
        <div className="mb-6 bg-navy px-3 py-2"><Logo onDark /></div>
        <h1 id="signin-title" className="display text-2xl">{challenge ? t("auth.newPasswordTitle") : t("auth.title")}</h1>
        <p className="mt-2 text-sm text-muted">{challenge ? t("auth.newPasswordLead") : t("auth.lead")}</p>
        <label className="mt-5 block">
          <span className="field-label">{t("auth.username")}</span>
          <input className="field mt-1 w-full" autoComplete="username" required value={username} readOnly={!!challenge}
            onChange={(e) => setUsername(e.target.value)} />
        </label>
        <label className="mt-3 block">
          <span className="field-label">{challenge ? t("auth.newPassword") : t("auth.password")}</span>
          <input className="field mt-1 w-full" type="password" required minLength={challenge ? 12 : undefined}
            autoComplete={challenge ? "new-password" : "current-password"} value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {error && <p role="alert" className="note note-critical mt-4">{t(error)}</p>}
        <button type="submit" className="btn btn-dark mt-5 w-full" disabled={busy}>
          {busy ? t("auth.signingIn") : challenge ? t("auth.savePassword") : t("auth.signIn")}
        </button>
        <p className="mt-4 text-xs text-muted">{t("auth.note")}</p>
      </form>
    </main>
  );
}

/** Signed-in user, role and sign-out, for the top bar. Renders nothing in the public demo. */
export function AccountBadge() {
  const { t } = useI18n();
  const a = useAuth();
  if (a.mode !== "cognito") return null;
  const role = a.roles.includes("operator") ? "operator" : a.roles.includes("field") ? "field" : "none";
  return (
    <span className="flex items-center gap-2" data-testid="account">
      <span className="hidden sm:inline" title={t("auth.signedInAs", { user: a.username })}>
        {a.username} · <span className={role === "none" ? "text-[#fcd34d]" : "text-white/70"}>{t(`auth.role.${role}` as Key)}</span>
      </span>
      <button type="button" className="btn btn-sm btn-on-dark" onClick={() => void signOut()}>{t("auth.signOut")}</button>
    </span>
  );
}
