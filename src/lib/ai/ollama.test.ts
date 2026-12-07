import { describe, expect, it, vi } from "vite-plus/test";
import { checkConnection, DEFAULT_OLLAMA_ENDPOINT, parseEndpoint } from "./ollama";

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
  return vi.fn<typeof fetch>((input, init = {}) =>
    handler(input instanceof Request ? input.url : input.toString(), init),
  );
}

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
    });
  });

  it("モデルが 1 つも入っていなくても、つながったことは返す", async () => {
    const fetch = fakeFetch(() => json({ models: [] }));
    expect(await checkConnection(ENDPOINT, { fetch })).toEqual({ status: "connected", models: [] });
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
