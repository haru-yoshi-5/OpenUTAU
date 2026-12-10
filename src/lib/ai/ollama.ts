import { z } from "zod";
import type { NoteFeatures } from "./note-features";
import { buildChatRequest } from "./prompt";
import { parseSuggestion, type Suggestion, type SuggestionError } from "./suggestion";

/*
 * 手元の PC で動く Ollama（ローカル AI）との通信（Phase 4-1）。
 * サーバーを介さず、ブラウザから直接つなぐ。USTX の中身を PC の外に出さないため、接続先は localhost に限る。
 * 画面の状態とは切り離し、fetch を差し替えてテストできるようにしている。
 */

/** Ollama の既定の接続先 */
export const DEFAULT_OLLAMA_ENDPOINT = "http://localhost:11434";

/** 応答を待つ時間の既定値（ms）。手元の通信なので、これを超えるなら動いていないとみなす */
export const DEFAULT_TIMEOUT_MS = 5000;

/**
 * 提案を待つ時間の既定値（ms）。モデルの読み込み（初回は数秒〜十数秒）と生成を含むため、接続確認より長く取る
 * （qwen2.5:3b では、読み込みを含めて約 10 秒、読み込み済みなら 3〜5 秒だった）
 */
export const DEFAULT_SUGGESTION_TIMEOUT_MS = 60_000;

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
      reason: "接続先は localhost・127.0.0.1・[::1] のいずれかにしてください。",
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
  | {
      status: "connected";
      /** 手元で動くモデル（名前順） */
      models: OllamaModel[];
      /** クラウドで動くモデルの名前。歌詞などを PC の外に送ることになるため、選べるモデルから外す */
      remoteModels: string[];
    }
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
  /** クラウドで動くモデルにだけ付く（Ollama の ListModelResponse。中身の形は問わない） */
  remote_host: z.unknown().optional(),
  remote_model: z.unknown().optional(),
});

/**
 * クラウドで動くモデルか。Ollama は、クラウドのモデルにだけ remote_host・remote_model を付ける。
 * 付け方が変わっても外へ送らないよう、名前が cloud で終わるもの（例：gpt-oss:120b-cloud）もクラウドとみなす
 */
const isRemoteModel = (model: z.infer<typeof modelSchema>) =>
  Boolean(model.remote_host) || Boolean(model.remote_model) || /[:-]cloud$/i.test(model.name);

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
    stopped: (): { status: "timeout" } | { status: "aborted" } | null =>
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
  options: RequestOptions = {},
): Promise<ConnectionResult> {
  return fetchModelList(endpoint, options, "connection-check");
}

async function fetchModelList(
  endpoint: string,
  { fetch: doFetch = globalThis.fetch, signal, timeoutMs = DEFAULT_TIMEOUT_MS }: RequestOptions,
  purpose: "connection-check" | "suggestion",
): Promise<ConnectionResult> {
  const guard = withTimeout(signal, timeoutMs);
  try {
    let res: Response;
    try {
      res = await doFetch(`${endpoint}/api/tags`, {
        signal: guard.signal,
        cache: "no-store",
        redirect: "error",
      });
    } catch {
      const stopped = guard.stopped();
      if (stopped) return stopped;
      if (purpose === "suggestion") return { status: "unreachable" };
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
    return { status: "connected", ...toModels(tags.data.models) };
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

/** モデルの一覧を、手元で動くものとクラウドで動くものに分ける（どちらも名前順） */
function toModels(items: unknown[]): { models: OllamaModel[]; remoteModels: string[] } {
  const models: OllamaModel[] = [];
  const remoteModels: string[] = [];
  for (const item of items) {
    const parsed = modelSchema.safeParse(item);
    if (!parsed.success) continue;
    const { name, size, details } = parsed.data;
    if (isRemoteModel(parsed.data)) remoteModels.push(name);
    else models.push({ name, size, parameterSize: details?.parameter_size });
  }
  return {
    models: models.toSorted((a, b) => a.name.localeCompare(b.name)),
    remoteModels: remoteModels.toSorted((a, b) => a.localeCompare(b)),
  };
}

/** 提案を頼んだ結果 */
export type SuggestionRequestResult =
  | { status: "suggested"; suggestion: Suggestion }
  /** 接続先が localhost でないなど（送らずに止めた） */
  | { status: "invalid-endpoint" }
  /** 選んだモデルが Ollama に入っていない */
  | { status: "model-not-found" }
  /** 選んだモデルがクラウドで動く（歌詞などを PC の外に送ることになるため、送らずに止めた） */
  | { status: "cloud-model" }
  /** AI の答えを受け付けなかった */
  | { status: "invalid-answer"; error: SuggestionError }
  | Exclude<ConnectionResult, { status: "connected" }>;

/** /api/chat の応答のうち、答えの本文だけを取り出す */
const chatResponseSchema = z.object({ message: z.object({ content: z.string() }) });

/**
 * 選んだノートの特徴から、プリセットと強さの提案を Ollama に頼む（POST /api/chat）。
 * USTX の中身を PC の外に出さないよう、送る前に次を確かめ、当てはまれば送らずに止める。
 * - 接続先が localhost であること（parseEndpoint で検証し直す）
 * - 選んだモデルが手元で動くこと（/api/tags を取り直し、クラウドのモデルや無いモデルなら止める）
 * ほかの場所へのリダイレクトは受け付けない。待つ時間（timeoutMs）は、モデルの一覧の取得も含めた全体に掛かる。
 * 例外は投げず、結果として返す。
 */
export async function requestSuggestion(
  endpoint: string,
  model: string,
  features: NoteFeatures,
  {
    fetch: doFetch = globalThis.fetch,
    signal,
    timeoutMs = DEFAULT_SUGGESTION_TIMEOUT_MS,
  }: RequestOptions = {},
): Promise<SuggestionRequestResult> {
  const parsed = parseEndpoint(endpoint);
  if (!parsed.ok) return { status: "invalid-endpoint" };
  const origin = parsed.endpoint;

  const guard = withTimeout(signal, timeoutMs);
  try {
    const connection = await fetchModelList(
      origin,
      {
        fetch: doFetch,
        signal: guard.signal,
        timeoutMs: Math.min(DEFAULT_TIMEOUT_MS, timeoutMs),
      },
      "suggestion",
    );
    if (connection.status !== "connected") {
      // 全体の待ち時間の前に一覧の取得だけが時間切れになったのは、Ollama が応答していないとき。
      // モデルの読み込み待ちではないので、「時間切れ」ではなく「つながらない」として起動を確かめてもらう
      if (connection.status === "timeout") return guard.stopped() ?? { status: "unreachable" };
      return guard.stopped() ?? connection;
    }
    if (connection.remoteModels.includes(model)) return { status: "cloud-model" };
    if (!connection.models.some((m) => m.name === model)) return { status: "model-not-found" };

    let res: Response;
    try {
      // Content-Type を付けない（text/plain の単純なリクエストにして、CORS の事前確認を省く。
      // Ollama は本文を JSON として読む）
      res = await doFetch(`${origin}/api/chat`, {
        method: "POST",
        body: JSON.stringify(buildChatRequest(model, features)),
        signal: guard.signal,
        cache: "no-store",
        redirect: "error",
      });
    } catch {
      return guard.stopped() ?? { status: "unreachable" };
    }
    if (!res.ok) {
      if (res.status === 404) return { status: "model-not-found" };
      if (res.status === 403) return { status: "forbidden" };
      return { status: "http-error", httpStatus: res.status };
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      return guard.stopped() ?? { status: "invalid-response" };
    }
    const chat = chatResponseSchema.safeParse(body);
    if (!chat.success) return { status: "invalid-response" };
    const answer = parseSuggestion(chat.data.message.content);
    return answer.ok
      ? { status: "suggested", suggestion: answer.suggestion }
      : { status: "invalid-answer", error: answer.error };
  } finally {
    guard.dispose();
  }
}
