import { create } from "zustand";
import { checkConnection, type ConnectionResult, type RequestOptions } from "../lib/ai/ollama";
import { useAiSettingsStore } from "./ai-settings-store";

/** 画面に示す接続の状態（中断は利用者に示さないため含めない） */
export type ConnectionState =
  /** まだ確かめていない。AI の機能を使うまで通信しない */
  | { kind: "idle" }
  | { kind: "checking"; endpoint: string }
  | {
      kind: "done";
      endpoint: string;
      result: Exclude<ConnectionResult, { status: "aborted" }>;
    };

interface AiConnectionState {
  state: ConnectionState;
  /**
   * 接続を確かめる。確かめ直したときは前の確認を中断する。
   * options は テストで fetch を差し替えるためのもの（中断はストアが受け持つ）
   */
  check: (endpoint: string, options?: Omit<RequestOptions, "signal">) => Promise<void>;
  /** 確認をやめ、まだ確かめていない状態に戻す（接続先を書き換えたとき、前の接続先の結果を残さない） */
  reset: () => void;
}

/** 進行中の確認。画面に出さないのでストアの状態には入れない */
let current: AbortController | null = null;

/**
 * Ollama への接続の状態。接続の設定と、提案を頼むボタンの両方から読めるよう共有する。
 * 確かめた結果はその場限りのものなので、ブラウザには保存しない（開き直すと未確認に戻る）
 */
export const useAiConnectionStore = create<AiConnectionState>()((set) => ({
  state: { kind: "idle" },
  check: async (endpoint, options = {}) => {
    current?.abort();
    const controller = new AbortController();
    current = controller;
    set({ state: { kind: "checking", endpoint } });

    const result = await checkConnection(endpoint, { ...options, signal: controller.signal });
    // 中断した（確かめ直した・やめた）なら、古い結果で上書きしない
    if (result.status === "aborted" || current !== controller) return;
    current = null;

    if (result.status === "connected") {
      // 選んでいたモデルが無くなっていれば（未選択を含む）、一覧の先頭を選ぶ。
      // 一覧が空（モデルを入れ直している途中など）なら、選んでいたモデルは消さずに残す
      const { model, setModel } = useAiSettingsStore.getState();
      const first = result.models[0];
      if (first && !result.models.some((m) => m.name === model)) setModel(first.name);
    }
    set({ state: { kind: "done", endpoint, result } });
  },
  reset: () => {
    current?.abort();
    current = null;
    set({ state: { kind: "idle" } });
  },
}));
