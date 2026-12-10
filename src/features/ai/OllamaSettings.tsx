import { CheckCircle2, Loader2, PlugZap } from "lucide-react";
import { type FormEvent, useEffect, useId, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Alert } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { DEFAULT_OLLAMA_ENDPOINT, type OllamaModel, parseEndpoint } from "../../lib/ai/ollama";
import { type ConnectionState, useAiConnectionStore } from "../../stores/ai-connection-store";
import { useAiSettingsStore } from "../../stores/ai-settings-store";

/** モデルを入れるコマンドの例（案内に使う） */
const PULL_EXAMPLE = "ollama pull qwen2.5:3b";

/** 選択肢に添える大きさ（例：3.1B・1.9GB） */
function modelDetail(model: OllamaModel): string {
  const parts = [
    model.parameterSize,
    model.size === undefined ? undefined : `${(model.size / 1e9).toFixed(1)}GB`,
  ].filter(Boolean);
  return parts.length > 0 ? `（${parts.join("・")}）` : "";
}

/**
 * ローカル AI（Ollama）の接続設定。接続先を決め、つながるかを確かめ、使うモデルを選ぶ。
 * 通信は「接続を確認」を押したときだけ行う。
 */
export function OllamaSettings() {
  const endpointId = useId();
  const endpointHelpId = useId();
  const endpointErrorId = useId();
  const modelId = useId();
  const { endpoint, model } = useAiSettingsStore(
    useShallow((s) => ({ endpoint: s.endpoint, model: s.model })),
  );
  const { setEndpoint, setModel } = useAiSettingsStore.getState();
  const [draft, setDraft] = useState(endpoint);
  const [inputError, setInputError] = useState<string | null>(null);
  // 接続の状態は、提案のボタンと共有するストアに置く。通信は「接続を確認」を押したときだけ
  const state = useAiConnectionStore((s) => s.state);
  const { check, reset } = useAiConnectionStore.getState();
  // 画面を離れたら、確認をやめて未確認に戻す
  useEffect(() => reset, [reset]);

  /**
   * 接続先を書き換えたら、前の接続先での結果と、入力の誤りの表示を消す
   * （新しい入力への答えに見えないように。誤りは次に「接続を確認」を押したときに検証し直す）
   */
  const changeDraft = (value: string) => {
    setDraft(value);
    setInputError(null);
    if (state.kind !== "idle") reset();
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = parseEndpoint(draft);
    if (!parsed.ok) {
      setInputError(parsed.reason);
      reset();
      return;
    }
    setInputError(null);
    setDraft(parsed.endpoint);
    setEndpoint(parsed.endpoint);
    void check(parsed.endpoint);
  };

  const models =
    state.kind === "done" && state.result.status === "connected" ? state.result.models : [];

  return (
    <div className="flex flex-col gap-4">
      <form onSubmit={submit} className="flex flex-col gap-1.5" noValidate>
        <label htmlFor={endpointId} className="text-sm font-medium">
          接続先
        </label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            id={endpointId}
            type="url"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            value={draft}
            onChange={(e) => changeDraft(e.target.value)}
            aria-invalid={inputError ? true : undefined}
            aria-describedby={inputError ? `${endpointErrorId} ${endpointHelpId}` : endpointHelpId}
            className="h-9 w-full min-w-0 rounded-md border bg-card px-2.5 font-mono text-sm aria-invalid:border-destructive sm:max-w-sm"
          />
          <div className="flex flex-wrap gap-2">
            {/* 確認中も無効にしない（無効にするとフォーカスが外れる。押し直せば前の確認を中断して確かめ直す） */}
            <Button type="submit" variant="outline">
              {state.kind === "checking" ? (
                <Loader2 aria-hidden className="animate-spin" />
              ) : (
                <PlugZap aria-hidden />
              )}
              接続を確認
            </Button>
            {draft !== DEFAULT_OLLAMA_ENDPOINT && (
              <Button variant="ghost" onClick={() => changeDraft(DEFAULT_OLLAMA_ENDPOINT)}>
                既定に戻す
              </Button>
            )}
          </div>
        </div>
        {inputError && (
          <p id={endpointErrorId} className="text-sm text-destructive">
            {inputError}
          </p>
        )}
        <p id={endpointHelpId} className="text-xs text-muted-foreground">
          この PC で動く Ollama（既定は {DEFAULT_OLLAMA_ENDPOINT}）にだけつなぎます。USTX の中身は
          PC の外に送りません。
        </p>
      </form>

      {state.kind === "idle" && <SetupGuide />}
      {/* 結果を読み上げるため、枠は常に置いて中身だけを入れ替える（未確認の案内は読み上げない） */}
      <div aria-live="polite" aria-atomic="true">
        {state.kind !== "idle" && <ConnectionStatus state={state} />}
      </div>

      {models.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={modelId} className="text-sm font-medium">
            使うモデル
          </label>
          <select
            id={modelId}
            value={model ?? ""}
            onChange={(e) => setModel(e.target.value)}
            className="h-9 w-full rounded-md border bg-card px-2 text-sm sm:max-w-sm"
          >
            {models.map((m) => (
              <option key={m.name} value={m.name}>
                {m.name}
                {modelDetail(m)}
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  );
}

/** まだ確かめていないときの、使い始めるまでの案内 */
function SetupGuide() {
  return (
    <Alert tone="info" title="まだ接続を確かめていません" announce={false}>
      <p>
        使うには、
        <a
          href="https://ollama.com/download"
          target="_blank"
          rel="noopener noreferrer"
          className="underline underline-offset-2"
        >
          Ollama
          <span className="sr-only">（新しいタブで開きます）</span>
        </a>
        をインストールして起動し、モデルを 1 つ以上入れてから（例：
        <code className="font-mono">{PULL_EXAMPLE}</code>
        ）、「接続を確認」を押してください。押すまで通信はしません。
      </p>
    </Alert>
  );
}

/** クラウドで動くモデルを選択肢から外したことの案内。無ければ何も出さない */
function RemoteModelsNote({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <p className="text-xs text-muted-foreground">
      クラウドで動くモデル（{count} 個）は、歌詞などを PC
      の外に送ることになるため、選択肢に含めていません。
    </p>
  );
}

/**
 * 確かめている途中・確かめた結果と、うまくいかないときに何をすればよいか。
 * 常設のライブリージョンの中に置くため、Alert 自身には読み上げの役割を付けない
 */
function ConnectionStatus({ state }: { state: Exclude<ConnectionState, { kind: "idle" }> }) {
  if (state.kind === "checking") {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 aria-hidden className="size-4 animate-spin" />
        {state.endpoint} に接続しています…
      </p>
    );
  }

  const { result, endpoint } = state;
  switch (result.status) {
    case "connected":
      return result.models.length > 0 ? (
        <div className="flex flex-col gap-1">
          <p className="flex items-center gap-2 text-sm">
            <CheckCircle2 aria-hidden className="size-4 shrink-0 text-success" />
            Ollama につながりました（モデル {result.models.length} 個）。
          </p>
          <RemoteModelsNote count={result.remoteModels.length} />
        </div>
      ) : (
        <Alert tone="warning" title="この PC で動くモデルが入っていません" announce={false}>
          <p>
            Ollama にはつながりました。ターミナルで{" "}
            <code className="font-mono">{PULL_EXAMPLE}</code>{" "}
            などを実行してモデルを入れてから、もう一度「接続を確認」を押してください。
          </p>
          <RemoteModelsNote count={result.remoteModels.length} />
        </Alert>
      );
    case "unreachable":
      return (
        <Alert tone="error" title="Ollama につながりませんでした" announce={false}>
          <p>
            Ollama が起動しているか、接続先（{endpoint}
            ）のポート番号が合っているかを確かめてください。
          </p>
        </Alert>
      );
    case "forbidden":
      return (
        <Alert
          tone="error"
          title="Ollama がこのページからの接続を許可していません"
          announce={false}
        >
          <p>
            Ollama 側で、このページ（{window.location.origin}
            ）からの接続を許可する設定（環境変数 OLLAMA_ORIGINS）をしてから、Ollama
            を起動し直してください。
          </p>
        </Alert>
      );
    case "timeout":
      return (
        <Alert tone="error" title="Ollama から応答がありませんでした" announce={false}>
          <p>
            Ollama
            が起動しているかを確かめてください。起動した直後は応答が遅れることがあるため、少し待ってからもう一度お試しください。
          </p>
        </Alert>
      );
    case "http-error":
      return (
        <Alert
          tone="error"
          title={`Ollama がエラーを返しました（HTTP ${result.httpStatus}）`}
          announce={false}
        >
          <p>接続先が Ollama かを確かめ、Ollama を起動し直してからもう一度お試しください。</p>
        </Alert>
      );
    case "invalid-response":
      return (
        <Alert tone="error" title="接続先が Ollama ではないようです" announce={false}>
          <p>
            接続先（{endpoint}）のポート番号が、Ollama のもの（既定は 11434）かを確かめてください。
          </p>
        </Alert>
      );
  }
}
