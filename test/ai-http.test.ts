import { describe, expect, it, vi } from "vitest";
import { listAiModels, requestAiHttp } from "../src/shared/ai-http";
import { AI_RESPONSE_LIMIT } from "../src/shared/ai-tagging";

const config = { baseUrl: "https://api.example.invalid/v1/", model: "dummy-model" };
const messages = [{ role: "user" as const, content: "Dummy metadata" }];
const responseFetch = (data: unknown): typeof fetch => vi.fn(async () => new Response(JSON.stringify(data)));

describe("OpenAI-compatible HTTP", () => {
  it("lists validated, unique model names", async () => {
    const fetchImpl = responseFetch({ data: [{ id: "dummy-model" }, { id: "dummy-model" }, { id: 3 }, null, { id: "x".repeat(201) }] });
    expect(await listAiModels(config, fetchImpl)).toEqual(["dummy-model"]);
    expect(vi.mocked(fetchImpl).mock.calls[0][0]).toBe("https://api.example.invalid/v1/models");
  });
  it("sends the chosen model and none reasoning effort with a sixty second signal", async () => {
    const fetchImpl = responseFetch({ choices: [{ message: { content: '{"tracks":[]}' } }] });
    expect(await requestAiHttp(config, messages, fetchImpl)).toBe('{"tracks":[]}');
    const [url, init] = vi.mocked(fetchImpl).mock.calls[0];
    expect(url).toBe("https://api.example.invalid/v1/chat/completions");
    expect(JSON.parse(init!.body as string)).toEqual({ model: "dummy-model", messages, stream: false, reasoning_effort: "none" });
    expect(init).toMatchObject({ method: "POST", redirect: "error", credentials: "omit" });
    expect(init!.signal).toBeInstanceOf(AbortSignal);
    expect(init!.headers).not.toHaveProperty("Authorization");
  });
  it("sends an optional key only in the authorization header", async () => {
    const fetchImpl = responseFetch({ choices: [{ message: { content: "dummy" } }] });
    await requestAiHttp({ ...config, apiKey: "dummy-key" }, messages, fetchImpl);
    expect(vi.mocked(fetchImpl).mock.calls[0][1]!.headers).toHaveProperty("Authorization", "Bearer dummy-key");
    expect(vi.mocked(fetchImpl).mock.calls[0][1]!.body).not.toContain("dummy-key");
  });
  it("forwards the resolved task reasoning effort", async () => {
    const fetchImpl = responseFetch({ choices: [{ message: { content: "dummy" } }] });
    await requestAiHttp({ ...config, reasoningEffort: "high" }, messages, fetchImpl);
    expect(JSON.parse(vi.mocked(fetchImpl).mock.calls[0][1]!.body as string).reasoning_effort).toBe("high");
  });
  it("requires a model before making a request", async () => {
    const fetchImpl = responseFetch({});
    await expect(requestAiHttp({ ...config, model: "" }, messages, fetchImpl)).rejects.toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it("combines caller cancellation with the HTTP deadline", async () => {
    const controller = new AbortController();
    const fetchImpl: typeof fetch = vi.fn(async (_url, init) => {
      const signal = init!.signal!;
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
      });
    });
    const request = requestAiHttp(config, messages, fetchImpl, controller.signal);
    controller.abort();
    await expect(request).rejects.toThrow("AI API に接続できませんでした。");
    expect(vi.mocked(fetchImpl).mock.calls[0][1]!.signal!.aborted).toBe(true);
  });
  it("redacts upstream failures and rejects malformed or excessive content", async () => {
    await expect(requestAiHttp(config, messages, vi.fn(async () => { throw new Error("private upstream detail"); })))
      .rejects.toThrow("AI API に接続できませんでした。");
    await expect(requestAiHttp(config, messages, vi.fn(async () => new Response("private upstream detail", { status: 401 }))))
      .rejects.not.toThrow("private upstream detail");
    await expect(requestAiHttp(config, messages, responseFetch({ choices: [{ message: { content: "x".repeat(AI_RESPONSE_LIMIT + 1) } }] }))).rejects.toThrow();
    await expect(requestAiHttp(config, messages, responseFetch({ choices: [] }))).rejects.toThrow();
    await expect(listAiModels(config, responseFetch({ data: {} }))).rejects.toThrow();
  });
  it("rejects excessive HTTP bodies even without a content-length", async () => {
    const fetchImpl = vi.fn(async () => new Response("x".repeat(AI_RESPONSE_LIMIT * 4 + 1)));
    await expect(requestAiHttp(config, messages, fetchImpl)).rejects.toThrow();
  });
});
