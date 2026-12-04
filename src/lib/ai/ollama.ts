import { z } from "zod";

/*
 * 手元の PC で動く Ollama（ローカル AI）との通信（Phase 4-1）。
 * サーバーを介さず、ブラウザから直接つなぐ。USTX の中身を PC の外に出さないため、接続先は localhost に限る。
 * 画面の状態とは切り離し、fetch を差し替えてテストできるようにしている。
 */

/** Ollama の既定の接続先 */
export const DEFAULT_OLLAMA_ENDPOINT = "http://localhost:11434";

/** 応答を待つ時間の既定値（ms）。手元の通信なので、これを超えるなら動いていないとみなす */
export const DEFAULT_TIMEOUT_MS = 5000;

/** 接続を許す host（URL の hostname の表記。IPv6 は角かっこ付きになる） */
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export type EndpointResult = { ok: true; endpoint: string } | { ok: false; reason: string };

/**
 * 入力された接続先を検証し、末尾のスラッシュなどを除いた形（origin）にそろえる。
 * localhost 以外は、入力の誤りでも USTX の中身を外へ送ることになりうるため、理由を添えて拒否する。
 */
export function parseEndpoint(input: string): EndpointResult {
  const text = input.trim();
  if (!text) return { ok: false, reason: "接続先を入力してください。" };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, reason: `URL の形式になっていません（例：${DEFAULT_OLLAMA_ENDPOINT}）。` };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, reason: "http:// か https:// で始まる URL を入力してください。" };
  }
  if (!LOCAL_HOSTS.has(url.hostname)) {
    return {
      ok: false,
      reason:
        "この PC の中で動く Ollama にだけつなげます。接続先は localhost・127.0.0.1・[::1] のいずれかにしてください。",
    };
  }
  if (url.username || url.password) {
    return { ok: false, reason: "ユーザー名やパスワードを含む URL は使えません。" };
  }
  if (url.pathname !== "/" || url.search || url.hash) {
    return {
      ok: false,
      reason: `パスやクエリを付けず、${DEFAULT_OLLAMA_ENDPOINT} のように入力してください。`,
    };
  }
  return { ok: true, endpoint: url.origin };
}

/** Ollama に入っているモデル */
export interface OllamaModel {
  /** モデル名（例：qwen2.5:3b）。生成を頼むときにこの名前で指定する */
  name: string;
  /** ファイルの大きさ（バイト） */
  size?: number;
  /** パラメータ数の表記（例：3.1B） */
  parameterSize?: string;
}

/** 接続を確かめた結果 */
export type ConnectionResult =
  | { status: "connected"; models: OllamaModel[] }
  /** Ollama が動いていない、または接続先が違う */
  | { status: "unreachable" }
  /** Ollama は動いているが、このページからの接続を許可していない（OLLAMA_ORIGINS） */
  | { status: "forbidden" }
  | { status: "timeout" }
  | { status: "http-error"; httpStatus: number }
  /** 応答は返ったが、Ollama の形式ではない（別のソフトが同じポートを使っているなど） */
  | { status: "invalid-response" }
  /** 呼び出し元が中断した（画面を離れた、確認し直したなど）。利用者には何も示さない */
  | { status: "aborted" };

export interface RequestOptions {
  /** テストで差し替える */
  fetch?: typeof fetch;
  /** 呼び出し元からの中断 */
  signal?: AbortSignal;
  timeoutMs?: number;
}

/**
 * /api/tags の応答。1 件の形が崩れていても一覧全体は捨てず、名前の無い件だけを除く。
 * 大きさなどの補助の情報が崩れているだけなら、その情報を捨ててモデルは選べるようにする
 */
const tagsSchema = z.object({ models: z.array(z.unknown()) });
const modelSchema = z.object({
  name: z.string().min(1),
  size: z.number().nonnegative().optional().catch(undefined),
  details: z
    .object({ parameter_size: z.string().optional().catch(undefined) })
    .optional()
    .catch(undefined),
});

/** 呼び出し元の中断と時間切れの、どちらでも止まる signal を作る */
function withTimeout(outer: AbortSignal | undefined, timeoutMs: number) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onAbort = () => controller.abort();
  if (outer?.aborted) controller.abort();
  else outer?.addEventListener("abort", onAbort, { once: true });
  return {
    signal: controller.signal,
    /** 止まった理由に応じた結果。止まっていなければ null */
    stopped: (): ConnectionResult | null =>
      controller.signal.aborted ? { status: timedOut ? "timeout" : "aborted" } : null,
    dispose: () => {
      clearTimeout(timer);
      outer?.removeEventListener("abort", onAbort);
    },
  };
}

/**
 * Ollama につながるかを確かめ、入っているモデルの一覧を返す（GET /api/tags）。
 * 例外は投げず、何をすればよいかを画面で示せるよう、失敗の理由を結果として返す。
 */
export async function checkConnection(
  endpoint: string,
  {
    fetch: doFetch = globalThis.fetch,
    signal,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  }: RequestOptions = {},
): Promise<ConnectionResult> {
  const guard = withTimeout(signal, timeoutMs);
  try {
    let res: Response;
    try {
      res = await doFetch(`${endpoint}/api/tags`, { signal: guard.signal, cache: "no-store" });
    } catch {
      const stopped = guard.stopped();
      if (stopped) return stopped;
      // ブラウザは「つながらない」と「接続元が許可されていない（CORS）」を、どちらも同じ TypeError にする。
      // 応答の中身を読まない no-cors で送り直し、届くなら、Ollama は動いているが接続元を拒んでいると分かる。
      // 送り直しは最初の要求と同じ待ち時間の中で行うため、失敗までに時間がかかると「時間切れ」になる
      // （接続を拒まれたときはすぐ失敗するのでまれ。時間切れの案内でも Ollama の起動を確かめてもらう）
      const reachable = await isReachable(endpoint, doFetch, guard.signal);
      return guard.stopped() ?? { status: reachable ? "forbidden" : "unreachable" };
    }
    if (!res.ok) {
      return res.status === 403
        ? { status: "forbidden" }
        : { status: "http-error", httpStatus: res.status };
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      return guard.stopped() ?? { status: "invalid-response" };
    }
    const tags = tagsSchema.safeParse(body);
    if (!tags.success) return { status: "invalid-response" };
    return { status: "connected", models: toModels(tags.data.models) };
  } finally {
    guard.dispose();
  }
}

async function isReachable(endpoint: string, doFetch: typeof fetch, signal: AbortSignal) {
  try {
    await doFetch(`${endpoint}/`, { mode: "no-cors", signal, cache: "no-store" });
    return true;
  } catch {
    return false;
  }
}

function toModels(items: unknown[]): OllamaModel[] {
  const models: OllamaModel[] = [];
  for (const item of items) {
    const parsed = modelSchema.safeParse(item);
    if (!parsed.success) continue;
    const { name, size, details } = parsed.data;
    models.push({ name, size, parameterSize: details?.parameter_size });
  }
  return models.toSorted((a, b) => a.name.localeCompare(b.name));
}
