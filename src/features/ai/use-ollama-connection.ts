import { useCallback, useEffect, useRef, useState } from "react";
import { checkConnection, type ConnectionResult } from "../../lib/ai/ollama";
import { useAiSettingsStore } from "../../stores/ai-settings-store";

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

/**
 * Ollama への接続を、利用者が求めたときだけ確かめる。
 * 確かめ直したときは前の確認を、画面を離れたときは進行中の確認を中断する。
 */
export function useOllamaConnection() {
  const [state, setState] = useState<ConnectionState>({ kind: "idle" });
  const current = useRef<AbortController | null>(null);

  useEffect(() => () => current.current?.abort(), []);

  const check = useCallback(async (endpoint: string) => {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    setState({ kind: "checking", endpoint });

    const result = await checkConnection(endpoint, { signal: controller.signal });
    // 中断した（確かめ直した・画面を離れた）なら、古い結果で上書きしない
    if (result.status === "aborted" || current.current !== controller) return;
    current.current = null;

    if (result.status === "connected") {
      // 選んでいたモデルが無くなっていれば（未選択を含む）、一覧の先頭を選ぶ。
      // 一覧が空（モデルを入れ直している途中など）なら、選んでいたモデルは消さずに残す
      const { model, setModel } = useAiSettingsStore.getState();
      const first = result.models[0];
      if (first && !result.models.some((m) => m.name === model)) setModel(first.name);
    }
    setState({ kind: "done", endpoint, result });
  }, []);

  /** 確認をやめ、まだ確かめていない状態に戻す（接続先を書き換えたとき、前の接続先の結果を残さない） */
  const reset = useCallback(() => {
    current.current?.abort();
    current.current = null;
    setState({ kind: "idle" });
  }, []);

  return { state, check, reset };
}
