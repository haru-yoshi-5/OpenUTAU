import { Loader2, Sparkles, X } from "lucide-react";
import { useEffect, useId, useRef } from "react";
import { useShallow } from "zustand/react/shallow";
import { Alert } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { PRESETS } from "../../lib/tuning/presets";
import type { VoicePart } from "../../lib/ustx/load";
import type { TimeAxis } from "../../lib/ustx/time-axis";
import { useAiConnectionStore } from "../../stores/ai-connection-store";
import { useAiSettingsStore } from "../../stores/ai-settings-store";
import {
  activeSuggestion,
  type SuggestionFailure,
  type SuggestionState,
  useAiSuggestionStore,
} from "../../stores/ai-suggestion-store";
import { usePresetStore } from "../../stores/preset-store";

interface AiSuggestionProps {
  /** 表示中のパート */
  part: VoicePart;
  partIndex: number;
  /** 表示中のパートで選んでいるノートの Note.index */
  selected: ReadonlySet<number>;
  timeAxis: TimeAxis;
  /** 候補で変わるノートの数（候補を表示していないときは 0） */
  changeCount: number;
}

/** 頼めるか。頼めなければ、その理由（ボタンの説明として出す） */
type Readiness =
  | { ready: true; endpoint: string; model: string }
  | { ready: false; reason: string };

const SETTINGS = "下の「ローカル AI（Ollama）」";

function useReadiness(hasSelection: boolean): Readiness {
  const connection = useAiConnectionStore((s) => s.state);
  const model = useAiSettingsStore((s) => s.model);
  if (!hasSelection) {
    return { ready: false, reason: "ノートを選ぶと、AI に提案してもらえます。" };
  }
  if (connection.kind === "checking") {
    return { ready: false, reason: "Ollama への接続を確かめています…" };
  }
  if (connection.kind !== "done" || connection.result.status !== "connected") {
    return { ready: false, reason: `${SETTINGS}で接続を確かめると、使えるようになります。` };
  }
  if (!model || !connection.result.models.some((m) => m.name === model)) {
    return { ready: false, reason: `${SETTINGS}で、使うモデルを選んでください。` };
  }
  return { ready: true, endpoint: connection.endpoint, model };
}

/**
 * 選んだノートに合うプリセットと強さを、ローカル AI（Ollama）に提案してもらう。
 * 受けた提案はプリセットのパネルに反映し、候補として表示する（採用・却下はパネルのボタンで行う）。
 * 接続を確かめるまでは押せない（使う前に勝手に通信しないため）
 */
export function AiSuggestion({
  part,
  partIndex,
  selected,
  timeAxis,
  changeCount,
}: AiSuggestionProps) {
  const reasonId = useId();
  const readiness = useReadiness(selected.size > 0);
  const state = useAiSuggestionStore((s) => s.state);
  const { request, cancel } = useAiSuggestionStore.getState();
  const preset = usePresetStore(
    useShallow((s) => ({ presetId: s.presetId, strength: s.strength })),
  );
  const active = activeSuggestion(state, preset, { partIndex, notes: selected });
  const requesting = state.kind === "requesting";

  // 「中断」は待っている間だけ出す。フォーカスがあるまま消えたら、提案のボタンへ戻す
  const requestRef = useRef<HTMLButtonElement>(null);
  const cancelFocused = useRef(false);
  useEffect(() => {
    if (requesting || !cancelFocused.current) return;
    cancelFocused.current = false;
    requestRef.current?.focus();
  }, [requesting]);

  const ask = () => {
    if (!readiness.ready) return;
    void request({
      endpoint: readiness.endpoint,
      model: readiness.model,
      partIndex,
      input: { notes: part.notes, targets: selected, partPosition: part.position, timeAxis },
    });
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {/* 待っている間も無効にしない（無効にするとフォーカスが外れる。押し直せば頼み直す） */}
        <Button
          ref={requestRef}
          size="sm"
          variant="outline"
          onClick={ask}
          disabled={!readiness.ready}
          aria-describedby={readiness.ready ? undefined : reasonId}
        >
          {requesting ? <Loader2 aria-hidden className="animate-spin" /> : <Sparkles aria-hidden />}
          AI に提案してもらう
        </Button>
        {requesting && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              cancel();
              requestRef.current?.focus();
            }}
            onFocus={() => (cancelFocused.current = true)}
            onBlur={() => (cancelFocused.current = false)}
          >
            <X aria-hidden />
            中断
          </Button>
        )}
      </div>
      {!readiness.ready && (
        <p id={reasonId} className="text-xs text-muted-foreground">
          {readiness.reason}
        </p>
      )}
      {/* 結果を読み上げるため、枠は常に置いて中身だけを入れ替える */}
      <div aria-live="polite" aria-atomic="true">
        <SuggestionStatus state={state} active={active !== null} changeCount={changeCount} />
      </div>
    </div>
  );
}

/** 待っている間・受けた提案・うまくいかなかったときの表示 */
function SuggestionStatus({
  state,
  active,
  changeCount,
}: {
  state: SuggestionState;
  active: boolean;
  changeCount: number;
}) {
  switch (state.kind) {
    case "idle":
      return null;
    case "requesting":
      return (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 aria-hidden className="size-4 shrink-0 animate-spin" />
          {state.model} に提案を頼んでいます…（モデルを読み込む初回は、時間がかかることがあります）
        </p>
      );
    case "suggested": {
      const { presetId, strength, reason } = state.suggestion;
      const name = `「${PRESETS[presetId].label}」（強さ ${strength}%）`;
      // 手で設定を変えたら、もう AI の提案ではないため理由は出さない
      return active ? (
        <div className="rounded-md border border-primary/40 bg-primary/5 px-3 py-2 text-sm">
          <p className="font-medium">AI の提案：{name}</p>
          {reason && <p className="text-muted-foreground">理由：{reason}</p>}
          {/* 変わるノートが無ければ採用できないため、見比べる案内は出さない（下の状態表示が理由を示す） */}
          {changeCount > 0 && (
            <p className="text-xs text-muted-foreground">
              下の候補を見比べて、採用か却下を選んでください。
            </p>
          )}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          AI の提案（{name}）から、設定を変えています。
        </p>
      );
    }
    case "no-suggestion":
      return (
        <Alert tone="info" title="AI からの提案はありませんでした" announce={false} level={4}>
          <p>
            選んだノートに合うプリセットを、AI
            が選べませんでした。選ぶノートを変えるか、プリセットを手で選んでください。
          </p>
        </Alert>
      );
    case "failed":
      return <FailureAlert failure={state.failure} model={state.model} />;
  }
}

function FailureAlert({ failure, model }: { failure: SuggestionFailure; model: string }) {
  const { title, body } = failureMessage(failure, model);
  return (
    <Alert tone="error" title={title} announce={false} level={4}>
      <p>{body}</p>
    </Alert>
  );
}

/** うまくいかなかった理由と、次に何をすればよいか */
export function failureMessage(
  failure: SuggestionFailure,
  model: string,
): { title: string; body: string } {
  switch (failure.status) {
    case "unreachable":
      return {
        title: "Ollama につながりませんでした",
        body: `Ollama が起動しているかを確かめ、${SETTINGS}で「接続を確認」を押し直してください。`,
      };
    case "forbidden":
      return {
        title: "Ollama がこのページからの接続を許可していません",
        body: `${SETTINGS}で「接続を確認」を押し、表示される案内に沿って設定してください。`,
      };
    case "timeout":
      return {
        title: "AI から時間内に答えがありませんでした",
        body: "モデルの読み込みに時間がかかることがあります。少し待ってから、もう一度お試しください。",
      };
    case "http-error":
      return {
        title: `Ollama がエラーを返しました（HTTP ${failure.httpStatus}）`,
        body: "Ollama を起動し直してから、もう一度お試しください。",
      };
    case "invalid-response":
      return {
        title: "Ollama から想定外の応答がありました",
        body: `${SETTINGS}で、接続先が Ollama かを確かめてください。`,
      };
    case "invalid-endpoint":
      return {
        title: "接続先が正しくありません",
        body: `${SETTINGS}で、接続先を確かめてください。`,
      };
    case "model-not-found":
      return {
        title: `モデル（${model}）が見つかりませんでした`,
        body: `${SETTINGS}で「接続を確認」を押し直し、使うモデルを選び直してください。`,
      };
    case "cloud-model":
      return {
        title: `クラウドで動くモデル（${model}）には送りません`,
        body: `歌詞などを PC の外に送ることになるためです。${SETTINGS}で、この PC で動くモデルを選んでください。`,
      };
    case "invalid-answer":
      return {
        title: "AI の答えを読み取れませんでした",
        body: "もう一度お試しください。続くときは、別のモデルを選ぶと答えられることがあります。",
      };
  }
}
