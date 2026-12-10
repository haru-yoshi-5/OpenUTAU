import { toneName } from "../music";
import type { PresetInput } from "../tuning/presets";

/*
 * AI に渡す「選んだノートの特徴」。USTX の中身をそのまま渡さず、プリセットを選ぶのに要る
 * 項目だけに絞る。同じ入力からは同じ結果になる（プロンプトを毎回同じにするため）。
 */

/** 詳しく渡すノートの上限。これを超える分は要約（summary）にだけ含める */
export const MAX_DETAILED_NOTES = 32;
/** 1 ノートの歌詞として渡す文字数の上限 */
export const MAX_LYRIC_CHARS = 8;
/** 要約で「長い音」と数える長さ（ms）。プリセットがビブラートを付け始める長さに近い値 */
export const LONG_NOTE_MS = 650;

/**
 * フレーズの中の位置。前のノートの終わりがちょうど頭なら「前とつながっている」、
 * 次のノートとの間に隙間がある（または最後のノート）なら「フレーズの終わり」とみなす
 * （プリセットの判定と同じ）。single は前ともつながらず、すぐ後がフレーズの終わりのもの
 */
export type PhrasePosition = "start" | "middle" | "end" | "single";

export interface NoteFeature {
  /** 歌詞（MAX_LYRIC_CHARS 文字まで） */
  lyric: string;
  /** 音名（C4 = MIDI 60） */
  tone: string;
  /** 長さ（ms、整数に丸める） */
  durationMs: number;
  /** 前のノートからの音程差（半音、上がれば正）。前とつながっていなければ null */
  fromPrev: number | null;
  /** 次のノートへの音程差（半音、上がれば正）。次とつながっていなければ null */
  toNext: number | null;
  phrase: PhrasePosition;
}

export interface SelectionSummary {
  /** 選んだノートの数（notes に入りきらない分も含む） */
  noteCount: number;
  /** 選んだノートの頭でのテンポ（BPM、小数第 1 位まで）の範囲。途中でテンポが変わらなければ同じ値 */
  bpm: { min: number; max: number };
  /** 長さ（ms）の最小・中央値・最大 */
  durationMs: { min: number; median: number; max: number };
  /** 音域（音名） */
  toneRange: { low: string; high: string };
  /** LONG_NOTE_MS 以上のノートの数（丸める前の長さで数える） */
  longNoteCount: number;
  /** フレーズの終わり（end・single）のノートの数 */
  phraseEndCount: number;
}

export interface NoteFeatures {
  summary: SelectionSummary;
  /** 選んだノートの特徴（パートの中の並び順、先頭から MAX_DETAILED_NOTES 個まで） */
  notes: NoteFeature[];
}

/** 文字列を、サロゲートペアを壊さずに max 文字までにする */
function truncateChars(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length > max ? chars.slice(0, max).join("") : text;
}

const round1 = (v: number) => Math.round(v * 10) / 10;

function median(sorted: readonly number[]): number {
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

const phrasePosition = (connectedToPrev: boolean, isPhraseEnd: boolean): PhrasePosition =>
  connectedToPrev ? (isPhraseEnd ? "end" : "middle") : isPhraseEnd ? "single" : "start";

/**
 * 選んだノートの特徴をまとめる。前後の音は、選んでいないノートも含めたパートの並びで見る。
 * 選んだノートが 1 つも無ければ null
 */
export function extractNoteFeatures(input: PresetInput): NoteFeatures | null {
  const { notes, targets, partPosition, timeAxis } = input;
  const features: NoteFeature[] = [];
  const durations: number[] = [];
  // 選ぶノートが多くても引数の上限に当たらないよう、最小・最大は走査しながら求める
  let lowTone = Infinity;
  let highTone = -Infinity;
  let minBpm = Infinity;
  let maxBpm = -Infinity;
  let longNoteCount = 0;
  let phraseEndCount = 0;

  notes.forEach((note, i) => {
    if (!targets.has(note.index)) return;
    const start = partPosition + note.position;
    const durationMs = timeAxis.tickToMs(start + note.duration) - timeAxis.tickToMs(start);
    const bpm = timeAxis.bpmAt(start);
    const end = note.position + note.duration;
    const next = notes[i + 1];
    const isPhraseEnd = !next || next.position > end;
    const roundedDuration = Math.round(durationMs);
    durations.push(roundedDuration);
    if (isPhraseEnd) phraseEndCount++;
    if (features.length < MAX_DETAILED_NOTES) {
      const prev = notes[i - 1];
      const connectedToPrev = prev !== undefined && prev.position + prev.duration === note.position;
      const connectedToNext = next !== undefined && next.position === end;
      features.push({
        lyric: truncateChars(note.lyric, MAX_LYRIC_CHARS),
        tone: toneName(note.tone),
        durationMs: roundedDuration,
        fromPrev: connectedToPrev ? note.tone - prev.tone : null,
        toNext: connectedToNext ? next.tone - note.tone : null,
        phrase: phrasePosition(connectedToPrev, isPhraseEnd),
      });
    }
    lowTone = Math.min(lowTone, note.tone);
    highTone = Math.max(highTone, note.tone);
    minBpm = Math.min(minBpm, bpm);
    maxBpm = Math.max(maxBpm, bpm);
    if (durationMs >= LONG_NOTE_MS) longNoteCount++;
  });
  if (durations.length === 0) return null;

  durations.sort((a, b) => a - b);
  return {
    summary: {
      noteCount: durations.length,
      bpm: { min: round1(minBpm), max: round1(maxBpm) },
      durationMs: { min: durations[0], median: median(durations), max: durations.at(-1) ?? 0 },
      toneRange: { low: toneName(lowTone), high: toneName(highTone) },
      longNoteCount,
      phraseEndCount,
    },
    notes: features,
  };
}
