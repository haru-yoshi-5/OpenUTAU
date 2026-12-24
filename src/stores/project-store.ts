import { create } from "zustand";
import { UstxError } from "../lib/ustx/errors";
import { LIMITS, type LoadedUstx, loadUstx, validateFileMeta } from "../lib/ustx/load";
import { useAiSuggestionStore } from "./ai-suggestion-store";
import { useEditStore } from "./edit-store";
import { usePresetStore } from "./preset-store";
import { useSelectionStore } from "./selection-store";

export type LoadState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "error"; message: string; detail?: string }
  | { status: "loaded"; loaded: LoadedUstx };

interface ProjectState {
  load: LoadState;
  /** 表示中の歌声パート（voiceParts の添字） */
  partIndex: number;
  loadBytes: (fileName: string, getBytes: () => Promise<Uint8Array>) => Promise<void>;
  loadFile: (file: File) => Promise<void>;
  loadSample: () => Promise<void>;
  selectPart: (index: number) => void;
  /** 読み込んだデータを破棄して初期状態に戻す */
  close: () => void;
}

export const SAMPLE_FILE_NAME = "demo.ustx";
const sampleUrl = () => `${import.meta.env?.BASE_URL ?? "/"}samples/${SAMPLE_FILE_NAME}`;

function toErrorState(e: unknown): LoadState {
  if (e instanceof UstxError) return { status: "error", message: e.message, detail: e.detail };
  return { status: "error", message: "ファイルの読み込み中に予期しないエラーが発生しました。" };
}

/** 新しい読み込みが始まったら、それより前の読み込み結果は捨てる */
let latestRequest = 0;

export const useProjectStore = create<ProjectState>()((set, get) => ({
  load: { status: "idle" },
  partIndex: 0,

  loadBytes: async (fileName, getBytes) => {
    const request = ++latestRequest;
    // AI への依頼は今のファイルのノートについてのものなので、読み込みを始めたら持ち越さない
    useAiSuggestionStore.getState().reset();
    set({ load: { status: "loading" } });
    try {
      const bytes = await getBytes();
      // 「解析しています」の表示を先に描画させてから、重い解析を行う
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (request !== latestRequest) return;
      const loaded = loadUstx(fileName, bytes);
      if (request !== latestRequest) return;
      // 往復検証（再シリアライズ＋再解析）は大きいファイルで読み込みを 2 倍以上重くするため、
      // 無変更書き出しでは不要なここではなく、編集版を書き出すとき（exportEdited）に行う。
      // 差分は読み込んだファイルのノート番号に結び付くため、別のファイルに持ち越さない
      useEditStore.getState().reset(loaded.project);
      useSelectionStore.getState().clear();
      usePresetStore.getState().reset();
      set({ load: { status: "loaded", loaded }, partIndex: 0 });
    } catch (e) {
      if (request !== latestRequest) return;
      set({ load: toErrorState(e) });
    }
  },

  loadFile: (file) =>
    get().loadBytes(file.name, async () => {
      // 中身を読む前に、拡張子とサイズを確認する
      validateFileMeta(file.name, file.size);
      return new Uint8Array(await file.arrayBuffer());
    }),

  loadSample: () =>
    get().loadBytes(SAMPLE_FILE_NAME, async () => {
      const res = await fetch(sampleUrl());
      if (!res.ok) {
        throw new UstxError("empty-file", "サンプルファイルを取得できませんでした。");
      }
      const buf = await res.arrayBuffer();
      if (buf.byteLength > LIMITS.maxFileBytes) {
        throw new UstxError("file-too-large", "サンプルが大きすぎます。");
      }
      return new Uint8Array(buf);
    }),

  selectPart: (index) => {
    const { load } = get();
    if (load.status !== "loaded") return;
    const count = load.loaded.project.voiceParts.length;
    if (!Number.isInteger(index) || index < 0 || index >= count) return;
    // 候補は表示していたパートの選択から作るため、別のパートへは持ち越さない
    if (index !== get().partIndex) {
      usePresetStore.getState().stopPreview();
      useAiSuggestionStore.getState().reset();
    }
    set({ partIndex: index });
  },

  close: () => {
    latestRequest++;
    useEditStore.getState().reset(null);
    useSelectionStore.getState().clear();
    usePresetStore.getState().reset();
    useAiSuggestionStore.getState().reset();
    set({ load: { status: "idle" }, partIndex: 0 });
  },
}));
