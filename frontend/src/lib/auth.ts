/**
 * Optional sign-in against an Amazon Cognito user pool (only when the API reports auth mode "cognito").
 *
 * The browser talks to Cognito's public InitiateAuth / RespondToAuthChallenge / RevokeToken operations with a
 * public app client (no secret). The access token is sent to the SnowCare API as a bearer token; API Gateway's JWT
 * authorizer verifies it and the API enforces the role from the verified claims. Nothing here is trusted by
 * the server: decoding the token below is only for showing the user who they are signed in as.
 *
 * Tokens are kept in sessionStorage (cleared when the tab closes), never in localStorage.
 */

export type AuthConfig = { mode: "none" } | { mode: "cognito"; region: string; client_id: string };
export type Tokens = { access: string; refresh?: string; expiresAt: number; username: string };
export type SignInResult = { ok: true } | { ok: false; challenge: "NEW_PASSWORD_REQUIRED"; session: string } | { ok: false; error: string };

const KEY = "snowcare.auth";
const REFRESH_MARGIN_MS = 2 * 60_000;
let config: AuthConfig = { mode: "none" };
let refreshing: Promise<string | null> | null = null;

export function setAuthConfig(c: AuthConfig) {
  config = c;
}
export function authConfig(): AuthConfig {
  return config;
}

export function loadTokens(): Tokens | null {
  try {
    const t = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as Tokens | null;
    return t && typeof t.access === "string" ? t : null;
  } catch {
    return null;
  }
}
function saveTokens(t: Tokens | null) {
  if (t) sessionStorage.setItem(KEY, JSON.stringify(t));
  else sessionStorage.removeItem(KEY);
  window.dispatchEvent(new Event("snowcare:auth"));
}

/** Payload of a JWT, for display only (the signature is checked by API Gateway, not here). */
export function decodeClaims(token: string): Record<string, unknown> {
  try {
    const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const json = decodeURIComponent(
      atob(part + "===".slice((part.length + 3) % 4)).split("").map((c) => `%${c.charCodeAt(0).toString(16).padStart(2, "0")}`).join(""),
    );
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export function rolesOf(token: string): string[] {
  const g = decodeClaims(token)["cognito:groups"];
  return Array.isArray(g) ? g.filter((x): x is string => x === "operator" || x === "field") : [];
}

async function cognito(target: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (config.mode !== "cognito") throw new Error("sign-in is not configured");
  const resp = await fetch(`https://cognito-idp.${config.region}.amazonaws.com/`, {
    method: "POST",
    headers: { "content-type": "application/x-amz-json-1.1", "x-amz-target": `AWSCognitoIdentityProviderService.${target}` },
    body: JSON.stringify(body),
  });
  const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  if (!resp.ok) {
    const type = String(data.__type ?? "").split("#").pop() || `HTTP ${resp.status}`;
    throw new CognitoError(type, String(data.message ?? type));
  }
  return data;
}

export class CognitoError extends Error {
  constructor(public type: string, message: string) {
    super(message);
  }
}

function fromResult(r: Record<string, unknown>, username: string, keepRefresh?: string): Tokens {
  const a = r.AuthenticationResult as { AccessToken: string; RefreshToken?: string; ExpiresIn: number };
  return { access: a.AccessToken, refresh: a.RefreshToken ?? keepRefresh, expiresAt: Date.now() + a.ExpiresIn * 1000, username };
}

function friendly(e: unknown): string {
  if (e instanceof CognitoError) {
    if (e.type === "NotAuthorizedException" || e.type === "UserNotFoundException") return "auth.wrong";
    if (e.type === "InvalidPasswordException") return "auth.weakPassword";
    if (e.type === "PasswordResetRequiredException") return "auth.resetRequired";
    if (e.type === "TooManyRequestsException" || e.type === "LimitExceededException") return "auth.tooMany";
  }
  return "auth.unreachable";
}

export async function signIn(username: string, password: string): Promise<SignInResult> {
  if (config.mode !== "cognito") return { ok: false, error: "auth.unreachable" };
  try {
    const r = await cognito("InitiateAuth", {
      AuthFlow: "USER_PASSWORD_AUTH", ClientId: config.client_id, AuthParameters: { USERNAME: username, PASSWORD: password },
    });
    if (r.ChallengeName === "NEW_PASSWORD_REQUIRED") return { ok: false, challenge: "NEW_PASSWORD_REQUIRED", session: String(r.Session) };
    if (!r.AuthenticationResult) return { ok: false, error: "auth.unsupported" };
    saveTokens(fromResult(r, username));
    return { ok: true };
  } catch (e) {
    return { ok: false, error: friendly(e) };
  }
}

/** First sign-in of an administrator-created account: Cognito requires a new password. */
export async function setNewPassword(username: string, newPassword: string, session: string): Promise<SignInResult> {
  if (config.mode !== "cognito") return { ok: false, error: "auth.unreachable" };
  try {
    const r = await cognito("RespondToAuthChallenge", {
      ChallengeName: "NEW_PASSWORD_REQUIRED", ClientId: config.client_id, Session: session,
      ChallengeResponses: { USERNAME: username, NEW_PASSWORD: newPassword },
    });
    if (!r.AuthenticationResult) return { ok: false, error: "auth.unsupported" };
    saveTokens(fromResult(r, username));
    return { ok: true };
  } catch (e) {
    return { ok: false, error: friendly(e) };
  }
}

/** A current access token, refreshed shortly before it expires; null when signed out or the refresh failed. */
export async function accessToken(): Promise<string | null> {
  if (config.mode !== "cognito") return null;
  const t = loadTokens();
  if (!t) return null;
  if (t.expiresAt - Date.now() > REFRESH_MARGIN_MS) return t.access;
  if (!t.refresh) {
    saveTokens(null);
    return null;
  }
  refreshing ??= (async () => {
    try {
      const r = await cognito("InitiateAuth", {
        AuthFlow: "REFRESH_TOKEN_AUTH", ClientId: (config as { client_id: string }).client_id, AuthParameters: { REFRESH_TOKEN: t.refresh },
      });
      const next = fromResult(r, t.username, t.refresh);
      saveTokens(next);
      return next.access;
    } catch (e) {
      // Offline: keep the tokens and let the request fail as offline; otherwise the session has ended.
      if (e instanceof CognitoError) saveTokens(null);
      return null;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

export async function signOut() {
  const t = loadTokens();
  saveTokens(null);
  if (t?.refresh && config.mode === "cognito") {
    await cognito("RevokeToken", { ClientId: config.client_id, Token: t.refresh }).catch(() => undefined);
  }
}

/** Called by the API client when the server says the caller is not signed in. */
export function signedOutByServer() {
  if (loadTokens()) saveTokens(null);
  else window.dispatchEvent(new Event("snowcare:auth"));
}
