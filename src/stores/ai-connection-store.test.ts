import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { useAiConnectionStore } from "./ai-connection-store";
import { useAiSettingsStore } from "./ai-settings-store";

const ENDPOINT = "http://localhost:11434";

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

const tags = (...names: string[]) => ({ models: names.map((name) => ({ name })) });

/** 中断されるまで答えない fetch */
const hangingFetch: typeof fetch = (_input, init) =>
  new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () =>
      reject(new DOMException("aborted", "AbortError")),
    );
  });

beforeEach(() => {
  useAiConnectionStore.getState().reset();
  useAiSettingsStore.getState().setModel(null);
});

afterEach(() => {
  useAiConnectionStore.getState().reset();
});

describe("useAiConnectionStore", () => {
  it("はじめは、まだ確かめていない", () => {
    expect(useAiConnectionStore.getState().state).toEqual({ kind: "idle" });
  });

  it("確かめている途中を示し、つながればモデルの一覧を持つ", async () => {
    const pending = useAiConnectionStore
      .getState()
      .check(ENDPOINT, { fetch: async () => json(tags("qwen2.5:3b")) });
    expect(useAiConnectionStore.getState().state).toEqual({ kind: "checking", endpoint: ENDPOINT });
    await pending;
    expect(useAiConnectionStore.getState().state).toMatchObject({
      kind: "done",
      endpoint: ENDPOINT,
      result: { status: "connected", models: [{ name: "qwen2.5:3b" }], remoteModels: [] },
    });
  });

  it("選んでいたモデルが無ければ先頭を選び、あればそのままにする", async () => {
    const fetch = async () => json(tags("qwen2.5:3b", "gemma3:1b"));
    await useAiConnectionStore.getState().check(ENDPOINT, { fetch });
    expect(useAiSettingsStore.getState().model).toBe("gemma3:1b");

    useAiSettingsStore.getState().setModel("qwen2.5:3b");
    await useAiConnectionStore.getState().check(ENDPOINT, { fetch });
    expect(useAiSettingsStore.getState().model).toBe("qwen2.5:3b");
  });

  it("モデルが 0 個でも、選んでいたモデルは消さない", async () => {
    useAiSettingsStore.getState().setModel("qwen2.5:3b");
    await useAiConnectionStore.getState().check(ENDPOINT, { fetch: async () => json(tags()) });
    expect(useAiSettingsStore.getState().model).toBe("qwen2.5:3b");
  });

  it("確かめ直すと前の確認を中断し、古い結果で上書きしない", async () => {
    const first = useAiConnectionStore.getState().check(ENDPOINT, { fetch: hangingFetch });
    await useAiConnectionStore
      .getState()
      .check("http://127.0.0.1:11500", { fetch: async () => json(tags("gemma3:1b")) });
    await first;
    expect(useAiConnectionStore.getState().state).toMatchObject({
      kind: "done",
      endpoint: "http://127.0.0.1:11500",
    });
  });

  it("やめると中断して、まだ確かめていない状態に戻る", async () => {
    const pending = useAiConnectionStore.getState().check(ENDPOINT, { fetch: hangingFetch });
    useAiConnectionStore.getState().reset();
    await pending;
    expect(useAiConnectionStore.getState().state).toEqual({ kind: "idle" });
  });
});
