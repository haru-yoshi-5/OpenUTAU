import { create } from "zustand";
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware";
import { DEFAULT_OLLAMA_ENDPOINT, parseEndpoint } from "../lib/ai/ollama";

/** ローカル AI（Ollama）の設定。ファイルとは関係なく、次に開いたときも使えるようブラウザに保存する */
interface AiSettingsState {
  /** 接続先（parseEndpoint で検証済みの origin） */
  endpoint: string;
  /** 使うモデルの名前。まだ選んでいなければ null */
  model: string | null;
  /** 検証済みの接続先を設定する */
  setEndpoint: (endpoint: string) => void;
  setModel: (model: string | null) => void;
}

export const AI_SETTINGS_STORAGE_KEY = "koebit:ai-settings";

/**
 * localStorage を、使えない環境（プライベートブラウズ、保存の無効化、容量超過）でも例外を出さずに包む。
 * 保存できなくても、開いている間は設定が効く
 */
const safeLocalStorage: StateStorage = {
  getItem: (name) => {
    try {
      return localStorage.getItem(name);
    } catch {
      return null;
    }
  },
  setItem: (name, value) => {
    try {
      localStorage.setItem(name, value);
    } catch {
      // 保存できなくても動作は続ける
    }
  },
  removeItem: (name) => {
    try {
      localStorage.removeItem(name);
    } catch {
      // 同上
    }
  },
};

/**
 * 保存されていた値を検証して取り込む。書き換えられた値で localhost 以外へつながないよう、
 * 接続先は parseEndpoint を通らなければ既定値に戻す
 */
export function restoreSettings(saved: unknown): Pick<AiSettingsState, "endpoint" | "model"> {
  const s = typeof saved === "object" && saved !== null ? (saved as Record<string, unknown>) : {};
  const parsed = typeof s.endpoint === "string" ? parseEndpoint(s.endpoint) : null;
  return {
    endpoint: parsed?.ok ? parsed.endpoint : DEFAULT_OLLAMA_ENDPOINT,
    model: typeof s.model === "string" && s.model.length > 0 ? s.model : null,
  };
}

export const useAiSettingsStore = create<AiSettingsState>()(
  persist(
    (set) => ({
      endpoint: DEFAULT_OLLAMA_ENDPOINT,
      model: null,
      setEndpoint: (endpoint) => set({ endpoint }),
      setModel: (model) => set({ model }),
    }),
    {
      name: AI_SETTINGS_STORAGE_KEY,
      version: 1,
      storage: createJSONStorage(() => safeLocalStorage),
      partialize: ({ endpoint, model }) => ({ endpoint, model }),
      merge: (saved, current) => ({ ...current, ...restoreSettings(saved) }),
    },
  ),
);
