import { afterEach, expect, it, vi } from "vitest";
import { connectSpotify, importTopTracks, refreshSpotify, SPOTIFY_TRIAL_ERROR } from "../src/shared/spotify";
import { getBuiltInSpotifyClientId, resolveSpotifyClientId } from "../src/shared/spotify-config";
import { readLocal, defaultSettings } from "../src/shared/storage";

const dummyClient = "0123456789abcdef0123456789abcdef";
const dummyCustomClient = "fedcba9876543210fedcba9876543210";
const dummyAuth = { accessToken: "dummy-access", refreshToken: "dummy-refresh", expiresAt: 123 };

afterEach(() => vi.unstubAllGlobals());

function oauth(error?: string) {
  const redirectUri = "https://dummy-extension.example.test/spotify";
  const launchWebAuthFlow = vi.fn(async ({ url }: { url: string }) => {
    const state = new URL(url).searchParams.get("state")!;
    const query = new URLSearchParams({ state, ...(error ? { error: "access_denied", error_description: error } : { code: "dummy-code" }) });
    return `${redirectUri}?${query}`;
  });
  vi.stubGlobal("chrome", { identity: { getRedirectURL: () => redirectUri, launchWebAuthFlow } });
  return launchWebAuthFlow;
}

it("resolves the custom override before the built-in client and supports unconfigured builds", () => {
  vi.stubGlobal("__SPOTIFY_CLIENT_ID__", "");
  expect(getBuiltInSpotifyClientId()).toBe("");
  expect(resolveSpotifyClientId("")).toBe("");
  vi.stubGlobal("__SPOTIFY_CLIENT_ID__", dummyClient);
  expect(resolveSpotifyClientId(" ")).toBe(dummyClient);
  expect(resolveSpotifyClientId(` ${dummyCustomClient} `)).toBe(dummyCustomClient);
});

it("retains legacy auth only for its saved custom app and discards changed built-in bindings", async () => {
  let stored: Record<string, unknown> = { settings: { ...defaultSettings, spotifyClientId: dummyCustomClient }, spotifyAuth: dummyAuth };
  vi.stubGlobal("__SPOTIFY_CLIENT_ID__", dummyClient);
  vi.stubGlobal("chrome", { storage: { local: { get: async () => stored } } });
  expect((await readLocal()).spotifyAuth).toEqual({ ...dummyAuth, clientId: dummyCustomClient });
  stored = { settings: defaultSettings, spotifyAuth: { ...dummyAuth, clientId: dummyCustomClient } };
  expect((await readLocal()).spotifyAuth).toBeUndefined();
  stored = { settings: defaultSettings, spotifyAuth: dummyAuth };
  expect((await readLocal()).spotifyAuth).toBeUndefined();
  stored = { settings: defaultSettings, spotifyAuth: { ...dummyAuth, clientId: dummyClient } };
  expect((await readLocal()).spotifyAuth?.clientId).toBe(dummyClient);
});

it("keeps PKCE and its existing scope while storing the login client and optional name", async () => {
  const launch = oauth();
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ access_token: "dummy-access", refresh_token: "dummy-refresh", expires_in: 3600 }))
    .mockResolvedValueOnce(Response.json({ display_name: "Dummy Listener" }));
  vi.stubGlobal("fetch", request);
  expect(await connectSpotify(dummyClient)).toMatchObject({ ...dummyAuth, clientId: dummyClient, displayName: "Dummy Listener", expiresAt: expect.any(Number) });
  const url = new URL(launch.mock.calls[0][0].url);
  expect(url.searchParams.get("scope")).toBe("user-top-read");
  expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  const body = request.mock.calls[0][1]?.body as URLSearchParams;
  expect(body.get("client_id")).toBe(dummyClient);
  expect(body.get("code_verifier")).toBeTruthy();
});

it("recognizes explicit unregistered callback errors while keeping cancelled consent generic", async () => {
  oauth("The user is not registered for this application");
  await expect(connectSpotify(dummyClient)).rejects.toThrow(SPOTIFY_TRIAL_ERROR);
  oauth("The user denied access");
  await expect(connectSpotify(dummyClient)).rejects.toThrow("Spotify への接続が承認されませんでした。");
});

it("recognizes registration failures after OAuth when Spotify rejects API access", async () => {
  oauth();
  vi.stubGlobal("fetch", vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ access_token: "dummy-access", refresh_token: "dummy-refresh", expires_in: 3600 }))
    .mockResolvedValueOnce(Response.json({ error: { message: "The user is not registered for this application" } }, { status: 403 })));
  await expect(connectSpotify(dummyClient)).rejects.toThrow(SPOTIFY_TRIAL_ERROR);
});

it("checks the scoped endpoint if profile access is forbidden and tolerates absent profile names", async () => {
  oauth();
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ access_token: "dummy-access", refresh_token: "dummy-refresh", expires_in: 3600 }))
    .mockResolvedValueOnce(Response.json({ error: { message: "Insufficient client scope" } }, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ items: [] }));
  vi.stubGlobal("fetch", request);
  expect((await connectSpotify(dummyClient)).displayName).toBeUndefined();
  expect(request.mock.calls[2][0]).toBe("https://api.spotify.com/v1/me/top/tracks?limit=1");
});

it("keeps generic forbidden errors and identifies registration errors during import and refresh", async () => {
  vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValueOnce(new Response("Forbidden", { status: 403 })));
  await expect(importTopTracks("dummy-access")).rejects.toThrow("Spotify から情報を取得できませんでした（403）。");
  vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockImplementation(async () => new Response("Check settings, the user may not be registered.", { status: 403 })));
  await expect(importTopTracks("dummy-access")).rejects.toThrow(SPOTIFY_TRIAL_ERROR);
  await expect(refreshSpotify(dummyClient, "dummy-refresh")).rejects.toThrow(SPOTIFY_TRIAL_ERROR);
});
