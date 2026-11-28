import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadCredentials, runCws } from "../scripts/cws.mjs";

let root;
const credentials = {
  CWS_CLIENT_ID: "dummy-client-id", CWS_CLIENT_SECRET: "dummy-client-secret",
  CWS_REFRESH_TOKEN: "dummy-refresh-token", CWS_PUBLISHER_ID: "dummy-publisher-id",
  CWS_EXTENSION_ID: "dummy-extension-id",
};
const tokenResponse = { access_token: "dummy-access-token", scope: "https://www.googleapis.com/auth/chromewebstore" };
const json = (value, status = 200) => new Response(JSON.stringify(value), { status });
function harness(env = credentials) {
  const output = [];
  const fetchImpl = vi.fn();
  return { output, fetchImpl, options: { root, env, fetchImpl, log: (line) => output.push(line), error: (line) => output.push(line) } };
}
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "tc-cws-"));
  await writeFile(join(root, "package.json"), JSON.stringify({ version: "1.2.3" }));
  await writeFile(join(root, "package-lock.json"), JSON.stringify({ version: "1.2.3", packages: { "": { version: "1.2.3" } } }));
  await mkdir(join(root, "public"));
  await writeFile(join(root, "public/manifest.json"), JSON.stringify({ version: "1.2.3" }));
  await mkdir(join(root, "release"));
  await writeFile(join(root, "release/tc-jukebox-1.2.3.zip"), "dummy-zip-bytes");
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

test.each(["upload", "publish"])("%s defaults to dry-run without credentials or network", async (action) => {
  const h = harness({});
  expect(await runCws([action], h.options)).toBe(0);
  expect(h.fetchImpl).not.toHaveBeenCalled();
  expect(h.output.join("\n")).toContain("dry-run");
  expect(h.output.join("\n")).toContain(action === "upload" ? "tc-jukebox-1.2.3.zip" : "{}");
});

test("status reports only names of missing credentials and makes no request", async () => {
  const h = harness({ CWS_CLIENT_ID: credentials.CWS_CLIENT_ID });
  expect(await runCws(["status"], h.options)).toBe(1);
  expect(h.fetchImpl).not.toHaveBeenCalled();
  expect(h.output.join()).toContain("CWS_CLIENT_SECRET");
  expect(h.output.join()).not.toContain("dummy-client-id");
});

test(".env.cws supports quoted values and environment takes precedence", async () => {
  await writeFile(join(root, ".env.cws"), '# local credentials\nCWS_CLIENT_ID="dummy-file-client"\nCWS_CLIENT_SECRET=\'dummy-file-secret\'\nCWS_REFRESH_TOKEN=dummy-file-refresh\n');
  const values = await loadCredentials(root, { CWS_CLIENT_ID: "dummy-env-client" });
  expect(values.CWS_CLIENT_ID).toBe("dummy-env-client");
  expect(values.CWS_CLIENT_SECRET).toBe("dummy-file-secret");
  expect(values.CWS_REFRESH_TOKEN).toBe("dummy-file-refresh");
});

test("confirmed upload refreshes OAuth then sends the raw ZIP to V2 media URI", async () => {
  const h = harness();
  h.fetchImpl.mockResolvedValueOnce(json(tokenResponse)).mockResolvedValueOnce(json({ uploadState: "UPLOAD_IN_PROGRESS", crxVersion: "1.2.3" }));
  expect(await runCws(["upload", "--confirm"], h.options)).toBe(0);
  const [tokenUrl, tokenInit] = h.fetchImpl.mock.calls[0];
  expect(tokenUrl).toBe("https://oauth2.googleapis.com/token");
  expect(Object.fromEntries(tokenInit.body)).toEqual({ client_id: credentials.CWS_CLIENT_ID, client_secret: credentials.CWS_CLIENT_SECRET, refresh_token: credentials.CWS_REFRESH_TOKEN, grant_type: "refresh_token" });
  const [url, init] = h.fetchImpl.mock.calls[1];
  expect(url).toBe("https://chromewebstore.googleapis.com/upload/v2/publishers/dummy-publisher-id/items/dummy-extension-id:upload");
  expect(init.method).toBe("POST");
  expect(init.headers).toEqual({ Authorization: "Bearer dummy-access-token", "Content-Type": "application/zip" });
  expect(init.body.toString()).toBe("dummy-zip-bytes");
  expect(init.redirect).toBe("error");
  expect(h.output.join()).toContain("status");
  for (const secret of [...Object.values(credentials), tokenResponse.access_token]) expect(h.output.join()).not.toContain(secret);
});

test.each([
  [[], {}],
  [["--publish-type", "STAGED_PUBLISH", "--deploy-percentage", "25", "--block-on-warnings"], { publishType: "STAGED_PUBLISH", deployInfos: [{ deployPercentage: 25 }], blockOnWarnings: true }],
])("confirmed publish sends expected JSON options %j", async (args, body) => {
  const h = harness();
  h.fetchImpl.mockResolvedValueOnce(json(tokenResponse)).mockResolvedValueOnce(json({ state: "PENDING_REVIEW" }));
  expect(await runCws(["publish", "--confirm", ...args], h.options)).toBe(0);
  const [url, init] = h.fetchImpl.mock.calls[1];
  expect(url).toBe("https://chromewebstore.googleapis.com/v2/publishers/dummy-publisher-id/items/dummy-extension-id:publish");
  expect(JSON.parse(init.body)).toEqual(body);
});

test("status reads published versions, review state and async upload state", async () => {
  const h = harness();
  h.fetchImpl.mockResolvedValueOnce(json(tokenResponse)).mockResolvedValueOnce(json({
    publishedItemRevisionStatus: { state: "PUBLISHED", distributionChannels: [{ crxVersion: "1.2.2" }] },
    submittedItemRevisionStatus: { state: "PENDING_REVIEW", distributionChannels: [{ crxVersion: "1.2.3" }] },
    lastAsyncUploadState: "SUCCEEDED",
  }));
  expect(await runCws(["status"], h.options)).toBe(0);
  expect(h.fetchImpl.mock.calls[1][0]).toContain(":fetchStatus");
  expect(h.fetchImpl.mock.calls[1][1].method).toBe("GET");
  expect(h.fetchImpl.mock.calls[1][1].body).toBeUndefined();
  expect(h.output.join()).toContain("1.2.2");
  expect(h.output.join()).toContain("PENDING_REVIEW");
});

test("HTTP failures hide response bodies and credential values", async () => {
  const h = harness();
  h.fetchImpl.mockResolvedValueOnce(json(tokenResponse)).mockResolvedValueOnce(json({ error: `dummy-client-secret dummy-access-token` }, 403));
  expect(await runCws(["publish", "--confirm"], h.options)).toBe(1);
  expect(h.output.join()).toContain("HTTP 403");
  expect(h.output.join()).not.toContain("dummy-");
});

test("transport failures hide exception details", async () => {
  const h = harness();
  h.fetchImpl.mockRejectedValue(new Error(Object.values(credentials).join(" ")));
  expect(await runCws(["status"], h.options)).toBe(1);
  expect(h.output.join()).toContain("通信に失敗");
  expect(h.output.join()).not.toContain("dummy-");
});

test("transport exceptions cannot impersonate controlled HTTP errors", async () => {
  const h = harness();
  h.fetchImpl.mockRejectedValue(new Error("OAuth トークン更新 HTTP 400 dummy-client-secret"));
  expect(await runCws(["status"], h.options)).toBe(1);
  expect(h.output.join()).toContain("通信に失敗");
  expect(h.output.join()).not.toContain("HTTP 400");
});

test("OAuth errors hide returned token details", async () => {
  const h = harness();
  h.fetchImpl.mockResolvedValueOnce(json({ error: "dummy-refresh-token" }, 400));
  expect(await runCws(["status"], h.options)).toBe(1);
  expect(h.fetchImpl).toHaveBeenCalledTimes(1);
  expect(h.output.join()).toContain("HTTP 400");
  expect(h.output.join()).not.toContain("dummy-");
});

test("OAuth scope mismatch fails before calling the store", async () => {
  const h = harness();
  h.fetchImpl.mockResolvedValueOnce(json({ ...tokenResponse, scope: "dummy-other-scope" }));
  expect(await runCws(["status"], h.options)).toBe(1);
  expect(h.fetchImpl).toHaveBeenCalledTimes(1);
  expect(h.output.join()).toContain("スコープ");
});

test("complete environment credentials do not need .env.cws", async () => {
  await writeFile(join(root, ".env.cws"), "dummy-invalid-line");
  await expect(loadCredentials(root, credentials)).resolves.toEqual(credentials);
});

test("malformed .env.cws hides the offending line", async () => {
  await writeFile(join(root, ".env.cws"), "dummy-client-secret invalid line");
  const h = harness({});
  expect(await runCws(["status"], h.options)).toBe(1);
  expect(h.fetchImpl).not.toHaveBeenCalled();
  expect(h.output.join()).toContain("KEY=VALUE");
  expect(h.output.join()).not.toContain("dummy-");
});

test("timeout aborts the request and prints a controlled message", async () => {
  const h = harness();
  h.fetchImpl.mockImplementation((_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener("abort", () => reject(new DOMException("dummy-client-secret", "AbortError")));
  }));
  expect(await runCws(["status"], { ...h.options, timeoutMs: 5 })).toBe(1);
  expect(h.output.join()).toContain("タイムアウト");
  expect(h.output.join()).not.toContain("dummy-");
});

test("missing ZIP fails before OAuth", async () => {
  await rm(join(root, "release/tc-jukebox-1.2.3.zip"));
  const h = harness();
  expect(await runCws(["upload", "--confirm"], h.options)).toBe(1);
  expect(h.fetchImpl).not.toHaveBeenCalled();
});

test("HTTP 200 with a failed upload still fails the command", async () => {
  const h = harness();
  h.fetchImpl.mockResolvedValueOnce(json(tokenResponse)).mockResolvedValueOnce(json({ uploadState: "FAILED" }));
  expect(await runCws(["upload", "--confirm"], h.options)).toBe(1);
  expect(h.output.join()).toContain("アップロードが成功しませんでした");
});

test("staged publish dry-run explains that approval leaves the release staged", async () => {
  const h = harness({});
  expect(await runCws(["publish", "--publish-type", "STAGED_PUBLISH"], h.options)).toBe(0);
  expect(h.fetchImpl).not.toHaveBeenCalled();
  expect(h.output.join()).toContain("承認後は公開待機");
});

test.each([["publish", "--deploy-percentage", "101"], ["publish", "--publish-type", "dummy-invalid"], ["upload", "--block-on-warnings"], ["publish", "--confirm=dummy-client-secret"]])("invalid arguments never make requests or echo values %j", async (args) => {
  const h = harness();
  expect(await runCws(args, h.options)).toBe(1);
  expect(h.fetchImpl).not.toHaveBeenCalled();
  expect(h.output.join()).not.toContain("dummy-");
});
