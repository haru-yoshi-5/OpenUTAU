import { vi } from "vite-plus/test";

/*
 * テスト専用：Ollama との通信を差し替える fetch の偽物と、その部品。
 * アプリからは import しない（ビルドには含まれない）。
 */

export const urlOf = (input: RequestInfo | URL) =>
  input instanceof Request ? input.url : input.toString();

/** fetch の偽物。呼ばれた URL と init を記録する */
export function fakeFetch(handler: (url: string, init: RequestInit) => Promise<Response>) {
  return vi.fn<typeof fetch>((input, init = {}) => handler(urlOf(input), init));
}

export const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

/** signal が止まるまで待ち、止まったら fetch と同じく例外を投げる */
export const hang = (init: RequestInit) =>
  new Promise<Response>((_, reject) => {
    // 本物の fetch と同じく、止まった signal を渡されたらすぐに失敗する
    if (init.signal?.aborted) reject(new DOMException("aborted", "AbortError"));
    init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  });

/** /api/tags が返すモデルの一覧 */
export const tags = (...names: string[]) => ({ models: names.map((name) => ({ name })) });

/** /api/chat が返す答え（答えの本文は JSON の文字列にする） */
export const chatAnswer = (answer: unknown) => ({
  message: { role: "assistant", content: JSON.stringify(answer) },
});
