import { useEffect } from "react";
import { useAiConnectionStore } from "../../stores/ai-connection-store";

export type { ConnectionState } from "../../stores/ai-connection-store";

/**
 * Ollama への接続を、利用者が求めたときだけ確かめる。
 * 状態はストアで共有し、接続の設定の画面を離れたときは、確認をやめて未確認に戻す。
 */
export function useOllamaConnection() {
  const state = useAiConnectionStore((s) => s.state);
  const { check, reset } = useAiConnectionStore.getState();

  useEffect(() => () => useAiConnectionStore.getState().reset(), []);

  return { state, check, reset };
}
