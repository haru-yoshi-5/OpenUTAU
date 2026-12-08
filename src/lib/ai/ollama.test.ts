import { describe, expect, it, vi } from "vite-plus/test";
import type { NoteFeatures } from "./note-features";
import {
  checkConnection,
  DEFAULT_OLLAMA_ENDPOINT,
  parseEndpoint,
  requestSuggestion,
} from "./ollama";
import { buildChatRequest } from "./prompt";

describe("parseEndpoint", () => {
  it.each([
    ["http://localhost:11434", "http://localhost:11434"],
    ["  http://localhost:11434/  ", "http://localhost:11434"],
    ["http://127.0.0.1:8080", "http://127.0.0.1:8080"],
    ["http://[::1]:11434", "http://[::1]:11434"],
    ["HTTP://LOCALHOST:11434", "http://localhost:11434"],
  ])("localhost の %s を受け付け、%s にそろえる", (input, endpoint) => {
    expect(parseEndpoint(input)).toEqual({ ok: true, endpoint });
  });

  it.each([
    ["", "接続先を入力"],
    ["localhost:11434", "http:// か https://"],
    ["ollama", "URL の形式"],
    ["ftp://localhost:11434", "http:// か https://"],
    ["http://192.168.0.10:11434", "localhost・127.0.0.1・[::1]"],
    ["http://example.com", "localhost・127.0.0.1・[::1]"],
    // localhost に見せかけた別のホスト
    ["http://localhost.example.com:11434", "localhost・127.0.0.1・[::1]"],
    ["http://localhost@example.com", "localhost・127.0.0.1・[::1]"],
    ["http://user:pass@localhost:11434", "ユーザー名やパスワード"],
    ["http://localhost:11434/api", "パスやクエリ"],
    ["http://localhost:11434/?a=1", "パスやクエリ"],
  ])("%s は理由を添えて拒否する", (input, reason) => {
    expect(parseEndpoint(input)).toEqual({ ok: false, reason: expect.stringContaining(reason) });
  });
});

/** fetch の偽物。呼ばれた URL と mode を記録する */
function fakeFetch(handler: (url: string, init: RequestInit) => Promise<Response>) {
  return vi.fn<typeof fetch>((input, init = {}) => handler(urlOf(input), init));
}

const urlOf = (input: RequestInfo | URL) =>
  input instanceof Request ? input.url : input.toString();

const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

/** signal が止まるまで待ち、止まったら fetch と同じく例外を投げる */
const hang = (init: RequestInit) =>
  new Promise<Response>((_, reject) => {
    // 本物の fetch と同じく、止まった signal を渡されたらすぐに失敗する
    if (init.signal?.aborted) reject(new DOMException("aborted", "AbortError"));
    init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  });

const ENDPOINT = DEFAULT_OLLAMA_ENDPOINT;

describe("checkConnection", () => {
  it("/api/tags の一覧を、名前順のモデルにして返す", async () => {
    const fetch = fakeFetch(() =>
      json({
        models: [
          { name: "qwen2.5:3b", size: 1_929_912_432, details: { parameter_size: "3.1B" } },
          { name: "gemma3:1b", size: 815_319_791 },
        ],
      }),
    );
    expect(await checkConnection(ENDPOINT, { fetch })).toEqual({
      status: "connected",
      models: [
        { name: "gemma3:1b", size: 815_319_791, parameterSize: undefined },
        { name: "qwen2.5:3b", size: 1_929_912_432, parameterSize: "3.1B" },
      ],
      remoteModels: [],
    });
    expect(fetch).toHaveBeenCalledWith(`${ENDPOINT}/api/tags`, expect.anything());
  });

  it("名前の無い項目だけを除き、ほかのモデルは返す", async () => {
    const fetch = fakeFetch(() =>
      json({ models: [{ name: "" }, { size: 1 }, "x", { name: "llama3.2:3b" }] }),
    );
    const result = await checkConnection(ENDPOINT, { fetch });
    expect(result).toEqual({
      status: "connected",
      models: [{ name: "llama3.2:3b", size: undefined, parameterSize: undefined }],
      remoteModels: [],
    });
  });

  it("大きさなどの補助の情報が崩れていても、その情報だけを捨ててモデルは返す", async () => {
    const fetch = fakeFetch(() =>
      json({
        models: [
          { name: "a:1b", size: "big", details: { parameter_size: 3 } },
          { name: "b:1b", size: -1, details: "x" },
        ],
      }),
    );
    expect(await checkConnection(ENDPOINT, { fetch })).toEqual({
      status: "connected",
      models: [
        { name: "a:1b", size: undefined, parameterSize: undefined },
        { name: "b:1b", size: undefined, parameterSize: undefined },
      ],
      remoteModels: [],
    });
  });

  it("モデルが 1 つも入っていなくても、つながったことは返す", async () => {
    const fetch = fakeFetch(() => json({ models: [] }));
    expect(await checkConnection(ENDPOINT, { fetch })).toEqual({
      status: "connected",
      models: [],
      remoteModels: [],
    });
  });

  it("クラウドで動くモデルは、手元のモデルと分けて返す", async () => {
    const fetch = fakeFetch(() =>
      json({
        models: [
          { name: "qwen2.5:3b" },
          { name: "x:1b", remote_host: "https://ollama.com:443", remote_model: "x" },
          // remote_host・remote_model のどちらか一方だけでも、形が想定と違ってもクラウドとみなす
          { name: "y:1b", remote_model: "y" },
          { name: "z:1b", remote_host: { url: "https://example.com" } },
          // 項目が付いていなくても、名前が cloud で終わればクラウドとみなす
          { name: "gpt-oss:120b-cloud" },
          { name: "kimi:Cloud" },
          // 名前の途中に cloud を含むだけなら手元のモデル
          { name: "cloudy:1b", remote_host: "" },
        ],
      }),
    );
    const result = await checkConnection(ENDPOINT, { fetch });
    expect(result).toMatchObject({
      status: "connected",
      models: [{ name: "cloudy:1b" }, { name: "qwen2.5:3b" }],
      remoteModels: ["gpt-oss:120b-cloud", "kimi:Cloud", "x:1b", "y:1b", "z:1b"],
    });
  });

  it("fetch も no-cors での送り直しも失敗したら、つながらないとみなす", async () => {
    const fetch = fakeFetch(() => Promise.reject(new TypeError("Failed to fetch")));
    expect(await checkConnection(ENDPOINT, { fetch })).toEqual({ status: "unreachable" });
    expect(fetch).toHaveBeenLastCalledWith(
      `${ENDPOINT}/`,
      expect.objectContaining({ mode: "no-cors" }),
    );
  });

  it("CORS で読めないが no-cors では届くなら、接続元が許可されていないとみなす", async () => {
    const fetch = fakeFetch((_, init) =>
      init.mode === "no-cors"
        ? Promise.resolve(new Response(null, { status: 200 }))
        : Promise.reject(new TypeError("Failed to fetch")),
    );
    expect(await checkConnection(ENDPOINT, { fetch })).toEqual({ status: "forbidden" });
  });

  it("403 が読めた場合も、接続元が許可されていないとみなす", async () => {
    const fetch = fakeFetch(() => json({}, 403));
    expect(await checkConnection(ENDPOINT, { fetch })).toEqual({ status: "forbidden" });
  });

  it("ほかの HTTP エラーは、状態コードを添えて返す", async () => {
    const fetch = fakeFetch(() => json({}, 500));
    expect(await checkConnection(ENDPOINT, { fetch })).toEqual({
      status: "http-error",
      httpStatus: 500,
    });
  });

  it.each([
    ["JSON でない", () => Promise.resolve(new Response("<html></html>"))],
    ["models が無い", () => json({ version: "0.6.0" })],
  ])("応答が Ollama の形式でない（%s）なら、そう返す", async (_, handler) => {
    const fetch = fakeFetch(handler);
    expect(await checkConnection(ENDPOINT, { fetch })).toEqual({ status: "invalid-response" });
  });

  it("決まった時間内に応答が無ければ、時間切れとして止める", async () => {
    const fetch = fakeFetch((_, init) => hang(init));
    expect(await checkConnection(ENDPOINT, { fetch, timeoutMs: 10 })).toEqual({
      status: "timeout",
    });
    // 時間切れのあとに no-cors で送り直さない
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("応答の本文を読んでいる途中でも、時間切れで止める", async () => {
    const fetch = fakeFetch((_, init) =>
      Promise.resolve({ ok: true, status: 200, json: () => hang(init) } as unknown as Response),
    );
    expect(await checkConnection(ENDPOINT, { fetch, timeoutMs: 10 })).toEqual({
      status: "timeout",
    });
  });

  it("no-cors で送り直している最中に中断されたら、中断として返す", async () => {
    const controller = new AbortController();
    const fetch = fakeFetch((_, init) => {
      if (init.mode !== "no-cors") return Promise.reject(new TypeError("Failed to fetch"));
      controller.abort();
      return hang(init);
    });
    expect(
      await checkConnection(ENDPOINT, { fetch, signal: controller.signal, timeoutMs: 1000 }),
    ).toEqual({ status: "aborted" });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("呼び出し元が中断したら、時間切れとは区別して返す", async () => {
    const controller = new AbortController();
    const fetch = fakeFetch((_, init) => {
      controller.abort();
      return hang(init);
    });
    expect(
      await checkConnection(ENDPOINT, { fetch, signal: controller.signal, timeoutMs: 1000 }),
    ).toEqual({ status: "aborted" });
  });

  it("始める前に中断されていれば、待たずに中断として返す", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetch = fakeFetch((_, init) => hang(init));
    expect(await checkConnection(ENDPOINT, { fetch, signal: controller.signal })).toEqual({
      status: "aborted",
    });
  });
});

const FEATURES: NoteFeatures = {
  summary: {
    noteCount: 1,
    bpm: { min: 120, max: 120 },
    durationMs: { min: 1000, median: 1000, max: 1000 },
    toneRange: { low: "C4", high: "C4" },
    longNoteCount: 1,
    phraseEndCount: 1,
  },
  notes: [
    { lyric: "あ", tone: "C4", durationMs: 1000, fromPrev: null, toNext: null, phrase: "single" },
  ],
};
const MODEL = "qwen2.5:3b";
const ANSWER = { presetId: "natural", strength: 70, reason: "長い音が 1 つだけのため。" };

/** /api/tags と /api/chat に答える fetch の偽物。chat には /api/chat への応答を渡す */
function ollamaFetch(
  chat: (init: RequestInit) => Promise<Response> = () =>
    json({ message: { role: "assistant", content: JSON.stringify(ANSWER) } }),
  tags: unknown = { models: [{ name: MODEL }] },
) {
  return fakeFetch((url, init) => (url.endsWith("/api/tags") ? json(tags) : chat(init)));
}

const chatCalls = (fetch: ReturnType<typeof fakeFetch>) =>
  fetch.mock.calls.filter(([input]) => urlOf(input).endsWith("/api/chat"));

describe("requestSuggestion", () => {
  it("一覧取得のリダイレクトを拒否し、到達確認も提案の送信も行わない", async () => {
    const fetch = fakeFetch(() => Promise.reject(new TypeError("Failed to fetch")));
    expect(await requestSuggestion(ENDPOINT, MODEL, FEATURES, { fetch })).toEqual({
      status: "unreachable",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(
      `${ENDPOINT}/api/tags`,
      expect.objectContaining({ redirect: "error" }),
    );
  });

  it("モデルを確かめてから /api/chat に送り、答えを提案として返す", async () => {
    const fetch = ollamaFetch();
    expect(await requestSuggestion(ENDPOINT, MODEL, FEATURES, { fetch })).toEqual({
      status: "suggested",
      suggestion: { presetId: "natural", strength: 70, reason: "長い音が 1 つだけのため。" },
    });
    expect(fetch.mock.calls.map(([input]) => urlOf(input))).toEqual([
      `${ENDPOINT}/api/tags`,
      `${ENDPOINT}/api/chat`,
    ]);
  });

  it("本文は組み立てたリクエストそのもので、リダイレクトを拒み、Content-Type を付けない", async () => {
    const fetch = ollamaFetch();
    await requestSuggestion(ENDPOINT, MODEL, FEATURES, { fetch });
    const [, init] = chatCalls(fetch)[0];
    expect(init).toMatchObject({ method: "POST", redirect: "error", cache: "no-store" });
    expect(init?.headers).toBeUndefined();
    expect(typeof init?.body).toBe("string");
    expect(JSON.parse(init?.body as string)).toEqual(buildChatRequest(MODEL, FEATURES));
  });

  it("接続先は末尾のスラッシュなどを除いた形にそろえて送る", async () => {
    const fetch = ollamaFetch();
    await requestSuggestion("http://127.0.0.1:11434/", MODEL, FEATURES, { fetch });
    expect(chatCalls(fetch)[0][0]).toBe("http://127.0.0.1:11434/api/chat");
  });

  it.each(["http://example.com:11434", "http://192.168.0.10:11434", "http://localhost:11434/api"])(
    "localhost でない・形の違う接続先（%s）には、何も送らない",
    async (endpoint) => {
      const fetch = ollamaFetch();
      expect(await requestSuggestion(endpoint, MODEL, FEATURES, { fetch })).toEqual({
        status: "invalid-endpoint",
      });
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it("クラウドで動くモデルには、歌詞などを送らない", async () => {
    const fetch = ollamaFetch(undefined, {
      models: [{ name: MODEL }, { name: "gpt-oss:120b-cloud", remote_host: "https://ollama.com" }],
    });
    expect(await requestSuggestion(ENDPOINT, "gpt-oss:120b-cloud", FEATURES, { fetch })).toEqual({
      status: "cloud-model",
    });
    expect(chatCalls(fetch)).toEqual([]);
  });

  it("Ollama に入っていないモデルには送らない", async () => {
    const fetch = ollamaFetch();
    expect(await requestSuggestion(ENDPOINT, "gemma3:1b", FEATURES, { fetch })).toEqual({
      status: "model-not-found",
    });
    expect(chatCalls(fetch)).toEqual([]);
  });

  it("モデルの一覧を取れなければ、その理由を返して送らない", async () => {
    const fetch = fakeFetch(() => json({}, 403));
    expect(await requestSuggestion(ENDPOINT, MODEL, FEATURES, { fetch })).toEqual({
      status: "forbidden",
    });
    expect(chatCalls(fetch)).toEqual([]);
  });

  it.each([
    [404, { status: "model-not-found" }],
    [403, { status: "forbidden" }],
    [500, { status: "http-error", httpStatus: 500 }],
  ])("/api/chat が %d を返したら、それに応じて返す", async (status, expected) => {
    const fetch = ollamaFetch(() => json({ error: "x" }, status));
    expect(await requestSuggestion(ENDPOINT, MODEL, FEATURES, { fetch })).toEqual(expected);
  });

  it("/api/chat に送れなければ（リダイレクトの拒否を含む）、つながらないとみなす", async () => {
    const fetch = ollamaFetch(() => Promise.reject(new TypeError("Failed to fetch")));
    expect(await requestSuggestion(ENDPOINT, MODEL, FEATURES, { fetch })).toEqual({
      status: "unreachable",
    });
  });

  it.each([
    ["JSON でない", () => Promise.resolve(new Response("<html></html>"))],
    ["message が無い", () => json({ done: true })],
    ["content が文字列でない", () => json({ message: { content: { presetId: "natural" } } })],
  ])("/api/chat の応答が Ollama の形式でない（%s）なら、そう返す", async (_, chat) => {
    const fetch = ollamaFetch(chat);
    expect(await requestSuggestion(ENDPOINT, MODEL, FEATURES, { fetch })).toEqual({
      status: "invalid-response",
    });
  });

  it.each([
    ["壊れた JSON", "{", "invalid-json"],
    ["形が違う", "[]", "invalid-shape"],
    ["無いプリセット", JSON.stringify({ ...ANSWER, presetId: "angry" }), "unknown-preset"],
    ["強さ 0", JSON.stringify({ ...ANSWER, strength: 0 }), "zero-strength"],
  ])("答えを受け付けなければ（%s）、その理由を返す", async (_, content, error) => {
    const fetch = ollamaFetch(() => json({ message: { content } }));
    expect(await requestSuggestion(ENDPOINT, MODEL, FEATURES, { fetch })).toEqual({
      status: "invalid-answer",
      error,
    });
  });

  it("決まった時間内に答えが無ければ、時間切れとして止める", async () => {
    const fetch = ollamaFetch((init) => hang(init));
    expect(await requestSuggestion(ENDPOINT, MODEL, FEATURES, { fetch, timeoutMs: 20 })).toEqual({
      status: "timeout",
    });
  });

  it("答えの本文を読んでいる途中でも、時間切れで止める", async () => {
    const fetch = ollamaFetch((init) =>
      Promise.resolve({ ok: true, status: 200, json: () => hang(init) } as unknown as Response),
    );
    expect(await requestSuggestion(ENDPOINT, MODEL, FEATURES, { fetch, timeoutMs: 20 })).toEqual({
      status: "timeout",
    });
  });

  it("待つ時間は、モデルの一覧の取得も含めた全体に掛かる", async () => {
    const fetch = fakeFetch((_, init) => hang(init));
    expect(await requestSuggestion(ENDPOINT, MODEL, FEATURES, { fetch, timeoutMs: 20 })).toEqual({
      status: "timeout",
    });
    expect(chatCalls(fetch)).toEqual([]);
  });

  it("呼び出し元が中断したら、時間切れとは区別して返す", async () => {
    const controller = new AbortController();
    const fetch = ollamaFetch((init) => {
      controller.abort();
      return hang(init);
    });
    expect(
      await requestSuggestion(ENDPOINT, MODEL, FEATURES, { fetch, signal: controller.signal }),
    ).toEqual({ status: "aborted" });
  });

  it("モデルの一覧を取っている最中に中断されたら、送らずに中断として返す", async () => {
    const controller = new AbortController();
    const fetch = fakeFetch((_, init) => {
      controller.abort();
      return hang(init);
    });
    expect(
      await requestSuggestion(ENDPOINT, MODEL, FEATURES, { fetch, signal: controller.signal }),
    ).toEqual({ status: "aborted" });
    expect(chatCalls(fetch)).toEqual([]);
  });
});
