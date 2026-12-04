import { describe, expect, it } from "vite-plus/test";
import { DEFAULT_OLLAMA_ENDPOINT } from "../lib/ai/ollama";
import { restoreSettings, useAiSettingsStore } from "./ai-settings-store";

describe("restoreSettings", () => {
  it("保存されていた接続先とモデルを、検証してから取り込む", () => {
    expect(restoreSettings({ endpoint: "http://127.0.0.1:8080/", model: "qwen2.5:3b" })).toEqual({
      endpoint: "http://127.0.0.1:8080",
      model: "qwen2.5:3b",
    });
  });

  it("localhost 以外に書き換えられた接続先は、既定に戻す", () => {
    expect(restoreSettings({ endpoint: "https://example.com", model: "x" })).toEqual({
      endpoint: DEFAULT_OLLAMA_ENDPOINT,
      model: "x",
    });
  });

  it.each([null, "text", 1, { endpoint: 1, model: 2 }, { model: "" }])(
    "形の崩れた値（%j）は、既定の設定にする",
    (saved) => {
      expect(restoreSettings(saved)).toEqual({ endpoint: DEFAULT_OLLAMA_ENDPOINT, model: null });
    },
  );
});

describe("useAiSettingsStore", () => {
  it("ブラウザに保存できない環境でも、設定を変えられる", () => {
    // テストの実行環境（Node）には localStorage が無い
    const { setEndpoint, setModel } = useAiSettingsStore.getState();
    setEndpoint("http://localhost:12345");
    setModel("gemma3:1b");
    expect(useAiSettingsStore.getState()).toMatchObject({
      endpoint: "http://localhost:12345",
      model: "gemma3:1b",
    });
  });
});
