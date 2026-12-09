import { create } from "zustand";
import { extractNoteFeatures } from "../lib/ai/note-features";
import {
  type RequestOptions,
  requestSuggestion,
  type SuggestionRequestResult,
} from "../lib/ai/ollama";
import type { Suggestion } from "../lib/ai/suggestion";
import { clamp } from "../lib/math";
import type { PresetInput } from "../lib/tuning/presets";
import { STRENGTH_STEP, usePresetStore } from "./preset-store";
import { useProjectStore } from "./project-store";
import { useSelectionStore } from "./selection-store";

/** 提案を頼んだときの対象（どのパートの、どのノートか） */
export interface SuggestionTarget {
  partIndex: number;
  notes: ReadonlySet<number>;
}

/** 提案を受け付けられなかったとき（中断は利用者に示さないため含めない） */
export type SuggestionFailure = Exclude<
  SuggestionRequestResult,
  { status: "suggested" } | { status: "aborted" }
>;

export type SuggestionState =
  | { kind: "idle" }
  | { kind: "requesting"; model: string; target: SuggestionTarget }
  /** 提案を受け、プリセットのパネルに反映した（強さは STRENGTH_STEP の倍数に丸めたもの） */
  | { kind: "suggested"; model: string; target: SuggestionTarget; suggestion: Suggestion }
  /** AI が「当てはまるプリセットが無い」（強さ 0）と答えた。壊れた答えとは分けて案内する */
  | { kind: "no-suggestion"; model: string }
  | { kind: "failed"; model: string; failure: SuggestionFailure };

export interface SuggestionRequest {
  endpoint: string;
  model: string;
  partIndex: number;
  /** 選んだノート（targets）を含む、表示中のパートの入力 */
  input: PresetInput;
  /** テストで fetch や時間切れを差し替える（中断はストアが受け持つ） */
  options?: Omit<RequestOptions, "signal">;
}

interface AiSuggestionState {
  state: SuggestionState;
  /** 提案を頼む。頼み直したときは前の依頼を中断する。選んだノートが無ければ何もしない */
  request: (req: SuggestionRequest) => Promise<void>;
  /** 利用者が中断した。待っていた提案を捨て、何もしていない状態に戻す */
  cancel: () => void;
  /** 結果の表示を消す（ファイルを読み込み直したとき・閉じたとき・パートを切り替えたとき） */
  reset: () => void;
}

/** 進行中の依頼。画面に出さないのでストアの状態には入れない */
let current: AbortController | null = null;

const abortCurrent = () => {
  current?.abort();
  current = null;
};

/** AI の強さを、スライダーの刻み（STRENGTH_STEP）の倍数に丸める（0 にはしない） */
export const roundStrength = (strength: number): number =>
  clamp(Math.round(strength / STRENGTH_STEP) * STRENGTH_STEP, STRENGTH_STEP, 100);

export const sameNotes = (a: ReadonlySet<number>, b: ReadonlySet<number>): boolean =>
  a === b || (a.size === b.size && [...a].every((n) => b.has(n)));

/**
 * 今の設定が、AI の提案のままかどうか。プリセット・強さ・選んだノートのどれかを手で変えたら、
 * もう AI の提案ではない（Undo の名前や理由の表示を、AI の提案としては扱わない）
 */
export function activeSuggestion(
  state: SuggestionState,
  preset: { presetId: string; strength: number },
  selection: SuggestionTarget,
): Suggestion | null {
  if (state.kind !== "suggested") return null;
  const { suggestion, target } = state;
  return suggestion.presetId === preset.presetId &&
    suggestion.strength === preset.strength &&
    target.partIndex === selection.partIndex &&
    sameNotes(target.notes, selection.notes)
    ? suggestion
    : null;
}

/**
 * ローカル AI（Ollama）への提案の依頼。受けた提案はプリセットのパネルに反映し、候補を表示する
 * （採用・却下は、プリセットの候補と同じ流れで行う）
 */
export const useAiSuggestionStore = create<AiSuggestionState>()((set) => ({
  state: { kind: "idle" },

  request: async ({ endpoint, model, partIndex, input, options = {} }) => {
    const features = extractNoteFeatures(input);
    if (!features) return;
    abortCurrent();
    const controller = new AbortController();
    current = controller;
    const target: SuggestionTarget = { partIndex, notes: input.targets };
    set({ state: { kind: "requesting", model, target } });

    const result = await requestSuggestion(endpoint, model, features, {
      ...options,
      signal: controller.signal,
    });
    // 中断した（頼み直した・前提が変わった）なら、古い答えを反映しない
    if (result.status === "aborted" || current !== controller) return;
    current = null;

    if (result.status === "suggested") {
      const suggestion = {
        ...result.suggestion,
        strength: roundStrength(result.suggestion.strength),
      };
      // 先に状態を変えてから反映する（反映による設定の変更を、利用者の操作と取り違えないように）
      set({ state: { kind: "suggested", model, target, suggestion } });
      const preset = usePresetStore.getState();
      preset.setPreset(suggestion.presetId);
      preset.setStrength(suggestion.strength);
      preset.startPreview();
    } else if (result.status === "invalid-answer" && result.error === "zero-strength") {
      set({ state: { kind: "no-suggestion", model } });
    } else {
      set({ state: { kind: "failed", model, failure: result } });
    }
  },

  cancel: () => {
    abortCurrent();
    set({ state: { kind: "idle" } });
  },

  reset: () => {
    abortCurrent();
    set({ state: { kind: "idle" } });
  },
}));

/** 待っている間に前提（選んだノート・プリセット・強さ）が変わったら、依頼を中断する */
const cancelIfRequesting = () => {
  const { state, cancel } = useAiSuggestionStore.getState();
  if (state.kind === "requesting") cancel();
};

useSelectionStore.subscribe((next, prev) => {
  if (next.partIndex === prev.partIndex && sameNotes(next.notes, prev.notes)) return;
  const { state, reset } = useAiSuggestionStore.getState();
  // 待っている依頼は中断する。前に選んでいたノートへの「失敗」「提案が無い」も、新しい選択への
  // 答えに見えないよう消す（受けた提案は残し、「設定を変えています」と示す）
  if (state.kind === "requesting" || state.kind === "failed" || state.kind === "no-suggestion") {
    reset();
  }
});

usePresetStore.subscribe((next, prev) => {
  if (next.presetId !== prev.presetId || next.strength !== prev.strength) cancelIfRequesting();
  // 候補を採用・却下したら、提案の役目は終わり（理由の表示を残さない。採用した名前は Undo の履歴に残る）
  if (prev.previewing && !next.previewing) {
    const { state, reset } = useAiSuggestionStore.getState();
    if (state.kind === "suggested") reset();
  }
});

// ファイルを読み込み直した・閉じた・パートを切り替えたら、依頼も結果の表示も持ち越さない
useProjectStore.subscribe((next, prev) => {
  if (next.load !== prev.load || next.partIndex !== prev.partIndex) {
    useAiSuggestionStore.getState().reset();
  }
});
