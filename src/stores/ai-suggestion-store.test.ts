import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import type { Note } from "../lib/ustx/load";
import { RESOLUTION, TimeAxis } from "../lib/ustx/time-axis";
import { noteSchema } from "../lib/ustx/types";
import {
  activeSuggestion,
  roundStrength,
  type SuggestionRequest,
  useAiSuggestionStore,
} from "./ai-suggestion-store";
import { DEFAULT_STRENGTH, usePresetStore } from "./preset-store";
import { useProjectStore } from "./project-store";
import { useSelectionStore } from "./selection-store";

const ENDPOINT = "http://localhost:11434";
const MODEL = "qwen2.5:3b";

const makeNote = (index: number, position: number, tone: number): Note => ({
  ...noteSchema.parse({ position, duration: RESOLUTION, tone, lyric: "ら" }),
  index,
});
const NOTES = [makeNote(0, 0, 60), makeNote(1, RESOLUTION, 64), makeNote(2, RESOLUTION * 2, 62)];
const timeAxis = new TimeAxis([{ position: 0, bpm: 120 }]);

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

const TAGS = { models: [{ name: MODEL }] };
const chat = (answer: unknown) => ({ message: { content: JSON.stringify(answer) } });

const isTags = (input: string | URL | Request) =>
  (input instanceof Request ? input.url : input.toString()).endsWith("/api/tags");

/** /api/tags には一覧を返し、/api/chat には answer を返す偽の Ollama */
const ollama =
  (answer: unknown): typeof fetch =>
  async (input) =>
    isTags(input) ? json(TAGS) : json(chat(answer));

/** /api/chat に届いたら、中断されるまで答えない偽の Ollama。届いたことを知らせる */
function hangingOllama() {
  let arrived!: () => void;
  const chatArrived = new Promise<void>((resolve) => (arrived = resolve));
  const fetch: typeof globalThis.fetch = (input, init) => {
    if (isTags(input)) return Promise.resolve(json(TAGS));
    arrived();
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () =>
        reject(new DOMException("aborted", "AbortError")),
      );
    });
  };
  return { fetch, chatArrived };
}

const request = (
  fetch: typeof globalThis.fetch,
  targets: Iterable<number> = [0, 1],
  partIndex = 0,
): SuggestionRequest => ({
  endpoint: ENDPOINT,
  model: MODEL,
  partIndex,
  input: { notes: NOTES, targets: new Set(targets), partPosition: 0, timeAxis },
  options: { fetch, timeoutMs: 1000 },
});

const store = useAiSuggestionStore;

beforeEach(() => {
  store.getState().reset();
  useSelectionStore.getState().clear();
  usePresetStore.setState({ presetId: "natural", strength: DEFAULT_STRENGTH, previewing: false });
});

afterEach(() => store.getState().reset());

describe("roundStrength", () => {
  it.each([
    [73, 75],
    [72, 70],
    [100, 100],
    [1, 5],
    [2, 5],
  ])("%s をスライダーの刻みに丸めて %s にする（0 にはしない）", (input, expected) => {
    expect(roundStrength(input)).toBe(expected);
  });
});

describe("useAiSuggestionStore", () => {
  it("提案を受けると、プリセットと強さ（丸めたもの）を反映して候補を表示する", async () => {
    const pending = store
      .getState()
      .request(request(ollama({ presetId: "overshoot", strength: 73, reason: "明るく" })));
    expect(store.getState().state).toMatchObject({ kind: "requesting", model: MODEL });
    await pending;

    expect(store.getState().state).toMatchObject({
      kind: "suggested",
      model: MODEL,
      target: { partIndex: 0, notes: new Set([0, 1]) },
      suggestion: { presetId: "overshoot", strength: 75, reason: "明るく" },
    });
    expect(usePresetStore.getState()).toMatchObject({
      presetId: "overshoot",
      strength: 75,
      previewing: true,
    });
  });

  it("選んだノートが無ければ、頼まない", async () => {
    let called = false;
    await store.getState().request(
      request(async () => {
        called = true;
        return json(TAGS);
      }, []),
    );
    expect(called).toBe(false);
    expect(store.getState().state).toEqual({ kind: "idle" });
  });

  it("強さ 0 の答えは、壊れた答えではなく「提案が無い」として扱う", async () => {
    await store.getState().request(request(ollama({ presetId: "natural", strength: 0 })));
    expect(store.getState().state).toEqual({ kind: "no-suggestion", model: MODEL });
    expect(usePresetStore.getState().previewing).toBe(false);
  });

  it("受け付けられない答えや接続の失敗は、理由を持って failed になり、設定は変えない", async () => {
    await store.getState().request(request(ollama({ presetId: "unknown", strength: 50 })));
    expect(store.getState().state).toEqual({
      kind: "failed",
      model: MODEL,
      failure: { status: "invalid-answer", error: "unknown-preset" },
    });

    await store.getState().request(
      request(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    expect(store.getState().state).toMatchObject({
      kind: "failed",
      failure: { status: "unreachable" },
    });
    expect(usePresetStore.getState()).toMatchObject({ presetId: "natural", previewing: false });
  });

  it("中断すると、届いた答えを反映せずに何もしていない状態に戻る", async () => {
    const { fetch, chatArrived } = hangingOllama();
    const pending = store.getState().request(request(fetch));
    await chatArrived;
    store.getState().cancel();
    await pending;
    expect(store.getState().state).toEqual({ kind: "idle" });
    expect(usePresetStore.getState().previewing).toBe(false);
  });

  it("頼み直すと前の依頼を中断し、新しい答えだけを反映する", async () => {
    const { fetch, chatArrived } = hangingOllama();
    const first = store.getState().request(request(fetch));
    await chatArrived;
    await store.getState().request(request(ollama({ presetId: "scoop", strength: 50 }), [2]));
    await first;
    expect(store.getState().state).toMatchObject({
      kind: "suggested",
      target: { notes: new Set([2]) },
      suggestion: { presetId: "scoop" },
    });
  });

  describe("待っている間に前提が変わったら、中断する", () => {
    const changes: [string, () => void][] = [
      ["選んだノートを変えた", () => useSelectionStore.getState().select(0, [2], "replace")],
      ["プリセットを手で変えた", () => usePresetStore.getState().setPreset("scoop")],
      ["強さを手で変えた", () => usePresetStore.getState().setStrength(40)],
      ["ファイルを閉じた", () => useProjectStore.getState().close()],
    ];
    it.each(changes)("%s", async (_name, change) => {
      useSelectionStore.getState().select(0, [0, 1], "replace");
      const { fetch, chatArrived } = hangingOllama();
      const pending = store.getState().request(request(fetch));
      await chatArrived;
      change();
      await pending;
      expect(store.getState().state).toEqual({ kind: "idle" });
    });

    it("同じノートを選び直しただけなら、中断しない", async () => {
      useSelectionStore.getState().select(0, [0, 1], "replace");
      const { fetch, chatArrived } = hangingOllama();
      void store.getState().request(request(fetch));
      await chatArrived;
      useSelectionStore.getState().select(0, [1, 0], "replace");
      expect(store.getState().state.kind).toBe("requesting");
    });
  });

  it("選ぶノートを変えたら、前の選択への「失敗」「提案が無い」の表示を消す", async () => {
    useSelectionStore.getState().select(0, [0, 1], "replace");
    await store.getState().request(request(ollama({ presetId: "unknown", strength: 50 })));
    expect(store.getState().state.kind).toBe("failed");
    useSelectionStore.getState().select(0, [2], "replace");
    expect(store.getState().state).toEqual({ kind: "idle" });

    await store.getState().request(request(ollama({ presetId: "natural", strength: 0 }), [2]));
    expect(store.getState().state.kind).toBe("no-suggestion");
    useSelectionStore.getState().select(0, [0], "replace");
    expect(store.getState().state).toEqual({ kind: "idle" });
  });

  it("選ぶノートを変えても、受けた提案は残す（もう AI の提案のままではないと示すため）", async () => {
    useSelectionStore.getState().select(0, [0, 1], "replace");
    await store.getState().request(request(ollama({ presetId: "natural", strength: 70 })));
    useSelectionStore.getState().select(0, [2], "replace");
    expect(store.getState().state.kind).toBe("suggested");
  });

  it("候補を採用・却下したら（候補の表示が終わったら）、受けた提案の表示を消す", async () => {
    await store.getState().request(request(ollama({ presetId: "natural", strength: 70 })));
    expect(store.getState().state.kind).toBe("suggested");
    usePresetStore.getState().stopPreview();
    expect(store.getState().state).toEqual({ kind: "idle" });
  });

  it("候補を表示している間に届いた提案は、そのまま残す", async () => {
    usePresetStore.getState().startPreview();
    await store.getState().request(request(ollama({ presetId: "scoop", strength: 40 })));
    expect(store.getState().state.kind).toBe("suggested");
    expect(usePresetStore.getState()).toMatchObject({ presetId: "scoop", previewing: true });
  });

  it("パートを切り替えたら、受けた提案の表示を消す", async () => {
    const demo = new Uint8Array(readFileSync(join(process.cwd(), "public/samples/demo.ustx")));
    await useProjectStore.getState().loadBytes("demo.ustx", async () => demo);
    await store.getState().request(request(ollama({ presetId: "natural", strength: 70 })));
    expect(store.getState().state.kind).toBe("suggested");
    useProjectStore.getState().selectPart(1);
    expect(store.getState().state).toEqual({ kind: "idle" });
    useProjectStore.getState().close();
  });
});

describe("activeSuggestion", () => {
  const suggestion = { presetId: "overshoot" as const, strength: 75, reason: "明るく" };
  const state = {
    kind: "suggested" as const,
    model: MODEL,
    target: { partIndex: 0, notes: new Set([0, 1]) },
    suggestion,
  };
  const selection = { partIndex: 0, notes: new Set([1, 0]) };

  it("プリセット・強さ・選んだノートが提案のままなら、その提案を返す", () => {
    expect(activeSuggestion(state, { presetId: "overshoot", strength: 75 }, selection)).toBe(
      suggestion,
    );
  });

  it.each([
    ["プリセット", { presetId: "natural", strength: 75 }, selection],
    ["強さ", { presetId: "overshoot", strength: 80 }, selection],
    [
      "選んだノート",
      { presetId: "overshoot", strength: 75 },
      { partIndex: 0, notes: new Set([0]) },
    ],
    ["パート", { presetId: "overshoot", strength: 75 }, { partIndex: 1, notes: new Set([0, 1]) }],
  ])("%s を手で変えたら、もう AI の提案としては扱わない", (_name, preset, sel) => {
    expect(activeSuggestion(state, preset, sel)).toBeNull();
  });

  it("提案を受けていなければ null", () => {
    expect(
      activeSuggestion({ kind: "idle" }, { presetId: "natural", strength: 70 }, selection),
    ).toBe(null);
  });
});
