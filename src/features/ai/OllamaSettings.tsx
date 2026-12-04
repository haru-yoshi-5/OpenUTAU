import { CheckCircle2, Loader2, PlugZap } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Alert } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { DEFAULT_OLLAMA_ENDPOINT, type OllamaModel, parseEndpoint } from "../../lib/ai/ollama";
import { useAiSettingsStore } from "../../stores/ai-settings-store";
import { type ConnectionState, useOllamaConnection } from "./use-ollama-connection";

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
  const { state, check, reset } = useOllamaConnection();

  /** 接続先を書き換えたら、前の接続先での結果は消す（新しい入力への答えに見えないように） */
  const changeDraft = (value: string) => {
    setDraft(value);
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
            <Button type="submit" variant="outline" disabled={state.kind === "checking"}>
              {state.kind === "checking" ? (
                <Loader2 aria-hidden className="animate-spin" />
              ) : (
                <PlugZap aria-hidden />
              )}
              接続を確認
            </Button>
            {draft !== DEFAULT_OLLAMA_ENDPOINT && (
              <Button
                variant="ghost"
                onClick={() => {
                  changeDraft(DEFAULT_OLLAMA_ENDPOINT);
                  setInputError(null);
                }}
              >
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

      <ConnectionStatus state={state} />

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

/** 接続の状態と、うまくいかないときに何をすればよいか */
function ConnectionStatus({ state }: { state: ConnectionState }) {
  if (state.kind === "idle") {
    return (
      <Alert tone="info" title="まだ接続を確かめていません">
        <p>
          使うには、
          <a
            href="https://ollama.com/download"
            target="_blank"
            rel="noopener noreferrer"
            className="underline underline-offset-2"
          >
            Ollama
          </a>
          をインストールして起動し、モデルを 1 つ以上入れてから（例：
          <code className="font-mono">{PULL_EXAMPLE}</code>
          ）、「接続を確認」を押してください。押すまで通信はしません。
        </p>
      </Alert>
    );
  }
  if (state.kind === "checking") {
    return (
      <output className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 aria-hidden className="size-4 animate-spin" />
        {state.endpoint} に接続しています…
      </output>
    );
  }

  const { result, endpoint } = state;
  switch (result.status) {
    case "connected":
      return result.models.length > 0 ? (
        <output className="flex items-center gap-2 text-sm">
          <CheckCircle2 aria-hidden className="size-4 text-success" />
          Ollama につながりました（モデル {result.models.length} 個）。
        </output>
      ) : (
        <Alert tone="warning" title="モデルが入っていません">
          <p>
            Ollama にはつながりました。ターミナルで{" "}
            <code className="font-mono">{PULL_EXAMPLE}</code>{" "}
            などを実行してモデルを入れてから、もう一度「接続を確認」を押してください。
          </p>
        </Alert>
      );
    case "unreachable":
      return (
        <Alert tone="error" title="Ollama につながりませんでした">
          <p>
            Ollama が起動しているか、接続先（{endpoint}
            ）のポート番号が合っているかを確かめてください。
          </p>
        </Alert>
      );
    case "forbidden":
      return (
        <Alert tone="error" title="Ollama がこのページからの接続を許可していません">
          <p>
            Ollama 側で、このページ（{window.location.origin}
            ）からの接続を許可する設定（環境変数 OLLAMA_ORIGINS）をしてから、Ollama
            を起動し直してください。
          </p>
        </Alert>
      );
    case "timeout":
      return (
        <Alert tone="error" title="Ollama から応答がありませんでした">
          <p>
            Ollama
            が起動しているかを確かめてください。起動した直後は応答が遅れることがあるため、少し待ってからもう一度お試しください。
          </p>
        </Alert>
      );
    case "http-error":
      return (
        <Alert tone="error" title={`Ollama がエラーを返しました（HTTP ${result.httpStatus}）`}>
          <p>接続先が Ollama かを確かめ、Ollama を起動し直してからもう一度お試しください。</p>
        </Alert>
      );
    case "invalid-response":
      return (
        <Alert tone="error" title="接続先が Ollama ではないようです">
          <p>
            接続先（{endpoint}）のポート番号が、Ollama のもの（既定は 11434）かを確かめてください。
          </p>
        </Alert>
      );
  }
}
