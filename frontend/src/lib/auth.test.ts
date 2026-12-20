import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** A JWT-shaped string with the given payload (unsigned: the browser never verifies tokens, API Gateway does). */
const jwt = (payload: object) => `h.${btoa(JSON.stringify(payload)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_")}.s`;
const ACCESS = jwt({ username: "crew-7", "cognito:groups": ["field", "admin"], token_use: "access" });

function memoryStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
}

type Call = { url: string; target: string | null; body: Record<string, unknown>; auth: string | null };
let calls: Call[] = [];
let replies: Array<[number, unknown]> = [];

beforeEach(() => {
  calls = [];
  replies = [];
  vi.stubGlobal("sessionStorage", memoryStorage());
  vi.stubGlobal("window", { dispatchEvent: () => true });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const h = (init.headers ?? {}) as Record<string, string>;
    calls.push({ url, target: h["x-amz-target"] ?? null, body: init.body ? JSON.parse(String(init.body)) : {}, auth: h.authorization ?? null });
    const [status, body] = replies.shift() ?? [200, {}];
    return new Response(JSON.stringify(body), { status });
  });
  vi.resetModules();
});
afterEach(() => vi.unstubAllGlobals());

async function load() {
  const auth = await import("./auth");
  auth.setAuthConfig({ mode: "cognito", region: "ap-south-1", client_id: "client123" });
  return auth;
}

describe("optional Cognito sign-in", () => {
  it("does nothing and sends no token when sign-in is not configured", async () => {
    const auth = await import("./auth");
    expect(await auth.accessToken()).toBeNull();
    const { api } = await import("./api");
    replies.push([200, { scenarios: [] }]);
    await api.scenarios();
    expect(calls[0].auth).toBeNull();
  });

  it("signs in with the public client and sends the access token to the API", async () => {
    const auth = await load();
    replies.push([200, { AuthenticationResult: { AccessToken: ACCESS, RefreshToken: "r1", ExpiresIn: 3600 } }]);
    expect(await auth.signIn("crew-7", "correct horse battery")).toEqual({ ok: true });
    expect(calls[0].url).toBe("https://cognito-idp.ap-south-1.amazonaws.com/");
    expect(calls[0].target).toBe("AWSCognitoIdentityProviderService.InitiateAuth");
    expect(calls[0].body).toMatchObject({ AuthFlow: "USER_PASSWORD_AUTH", ClientId: "client123" });
    expect(auth.rolesOf(ACCESS)).toEqual(["field"]); // unknown groups are not shown as roles
    const { api } = await import("./api");
    replies.push([200, { scenarios: [] }]);
    await api.scenarios();
    expect(calls[1].auth).toBe(`Bearer ${ACCESS}`);
  });

  it("handles the first-sign-in new-password challenge", async () => {
    const auth = await load();
    replies.push([200, { ChallengeName: "NEW_PASSWORD_REQUIRED", Session: "sess-1" }]);
    expect(await auth.signIn("op-1", "Temp-password-1")).toEqual({ ok: false, challenge: "NEW_PASSWORD_REQUIRED", session: "sess-1" });
    replies.push([200, { AuthenticationResult: { AccessToken: ACCESS, RefreshToken: "r1", ExpiresIn: 3600 } }]);
    expect(await auth.setNewPassword("op-1", "A-much-longer-password-9", "sess-1")).toEqual({ ok: true });
    expect(calls[1].body).toMatchObject({ ChallengeName: "NEW_PASSWORD_REQUIRED", Session: "sess-1",
      ChallengeResponses: { USERNAME: "op-1", NEW_PASSWORD: "A-much-longer-password-9" } });
  });

  it("reports a wrong password without saying whether the user exists", async () => {
    const auth = await load();
    replies.push([400, { __type: "NotAuthorizedException", message: "Incorrect username or password." }]);
    expect(await auth.signIn("nobody", "x")).toEqual({ ok: false, error: "auth.wrong" });
    expect(auth.loadTokens()).toBeNull();
  });

  it("refreshes an access token shortly before it expires and signs out when the refresh is refused", async () => {
    const auth = await load();
    replies.push([200, { AuthenticationResult: { AccessToken: "old", RefreshToken: "r1", ExpiresIn: 60 } }]);
    await auth.signIn("op-1", "pw");
    replies.push([200, { AuthenticationResult: { AccessToken: "new", ExpiresIn: 3600 } }]);
    expect(await auth.accessToken()).toBe("new");
    expect(calls[1].body).toMatchObject({ AuthFlow: "REFRESH_TOKEN_AUTH", AuthParameters: { REFRESH_TOKEN: "r1" } });
    expect(auth.loadTokens()?.refresh).toBe("r1");

    sessionStorage.setItem("snowcare.auth", JSON.stringify({ access: "x", refresh: "r1", expiresAt: Date.now(), username: "op-1" }));
    replies.push([400, { __type: "NotAuthorizedException", message: "Refresh Token has been revoked" }]);
    expect(await auth.accessToken()).toBeNull();
    expect(auth.loadTokens()).toBeNull();
  });

  it("drops the tokens when the API answers 401", async () => {
    const auth = await load();
    replies.push([200, { AuthenticationResult: { AccessToken: ACCESS, RefreshToken: "r1", ExpiresIn: 3600 } }]);
    await auth.signIn("crew-7", "pw");
    const { api, ApiError } = await import("./api");
    replies.push([401, { error: { code: "auth_required", message: "Sign in to use SnowCare." } }]);
    await expect(api.scenarios()).rejects.toBeInstanceOf(ApiError);
    expect(auth.loadTokens()).toBeNull();
  });
});
