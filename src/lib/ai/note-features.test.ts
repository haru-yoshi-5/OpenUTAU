import { describe, expect, it } from "vite-plus/test";
import type { Note } from "../ustx/load";
import { RESOLUTION, TimeAxis } from "../ustx/time-axis";
import { noteSchema } from "../ustx/types";
import {
  extractNoteFeatures,
  LONG_NOTE_MS,
  MAX_DETAILED_NOTES,
  MAX_LYRIC_CHARS,
} from "./note-features";

/** 120 BPM なら 1 拍（RESOLUTION tick）が 500ms */
const axis120 = new TimeAxis([{ position: 0, bpm: 120 }]);

const makeNote = (
  index: number,
  position: number,
  duration: number,
  tone: number,
  lyric = "a",
): Note => ({ ...noteSchema.parse({ position, duration, tone, lyric }), index });

/**
 * C4 → E4 → D4 と隙間なく続き、休符をはさんで G4 が 1 つ。
 * index 0〜2 が 1 つのフレーズ、index 3 は単独のフレーズ
 */
const phrase: Note[] = [
  makeNote(0, 0, RESOLUTION, 60, "さ"),
  makeNote(1, RESOLUTION, RESOLUTION, 64, "く"),
  makeNote(2, RESOLUTION * 2, RESOLUTION, 62, "ら"),
  makeNote(3, RESOLUTION * 4, RESOLUTION * 2, 67, "あ"),
];

const extract = (
  notes: readonly Note[],
  targets: Iterable<number>,
  timeAxis = axis120,
  partPosition = 0,
) => extractNoteFeatures({ notes, targets: new Set(targets), partPosition, timeAxis });

describe("extractNoteFeatures", () => {
  it("ノートごとに、歌詞・音名・長さ・前後との音程差・フレーズ内の位置をまとめる", () => {
    expect(extract(phrase, [0, 1, 2, 3])?.notes).toEqual([
      { lyric: "さ", tone: "C4", durationMs: 500, fromPrev: null, toNext: 4, phrase: "start" },
      { lyric: "く", tone: "E4", durationMs: 500, fromPrev: 4, toNext: -2, phrase: "middle" },
      { lyric: "ら", tone: "D4", durationMs: 500, fromPrev: -2, toNext: null, phrase: "end" },
      { lyric: "あ", tone: "G4", durationMs: 1000, fromPrev: null, toNext: null, phrase: "single" },
    ]);
  });

  it("前後の音は、選んでいないノートも含めたパートの並びで見る", () => {
    expect(extract(phrase, [1])?.notes).toEqual([
      { lyric: "く", tone: "E4", durationMs: 500, fromPrev: 4, toNext: -2, phrase: "middle" },
    ]);
  });

  it("選んだ順ではなく、パートの中の並び順にする", () => {
    const features = extract(phrase, [3, 0]);
    expect(features?.notes.map((n) => n.lyric)).toEqual(["さ", "あ"]);
  });

  it("前のノートと重なる・離れているときは、つながっていないとみなす", () => {
    const notes = [
      makeNote(0, 0, RESOLUTION * 2, 60),
      // 前のノートと重なる
      makeNote(1, RESOLUTION, RESOLUTION, 62),
      // 前のノートの終わりとちょうど接する
      makeNote(2, RESOLUTION * 2, RESOLUTION, 64),
    ];
    const features = extract(notes, [0, 1, 2])?.notes;
    expect(features?.map((n) => [n.fromPrev, n.toNext, n.phrase])).toEqual([
      // 次のノートが終わりより前に始まる（重なる）ので、フレーズの終わりではないがつながってもいない
      [null, null, "start"],
      [null, 2, "start"],
      [2, null, "end"],
    ]);
    // 重なっている前のノートを選んでいなくても、同じ判定になる
    const alone = extract(notes, [1])?.notes[0];
    expect([alone?.fromPrev, alone?.toNext, alone?.phrase]).toEqual([null, 2, "start"]);
  });

  it("長さはテンポとパートの位置に合わせて ms にする", () => {
    // 4 拍目からテンポが 60 BPM（1 拍 1000ms）になる
    const axis = new TimeAxis([
      { position: 0, bpm: 120 },
      { position: RESOLUTION * 4, bpm: 60 },
    ]);
    const notes = [makeNote(0, 0, RESOLUTION, 60)];
    expect(extract(notes, [0], axis, 0)?.notes[0].durationMs).toBe(500);
    // パートが 4 拍目から始まれば、同じノートでも 60 BPM の区間に入る
    const shifted = extract(notes, [0], axis, RESOLUTION * 4);
    expect(shifted?.notes[0].durationMs).toBe(1000);
    expect(shifted?.summary.bpm).toEqual({ min: 60, max: 60 });
    // テンポの変わり目をまたぐノートは、前後の区間の長さを足す（3 拍目から 2 拍：500 + 1000ms）
    const across = extract([makeNote(0, RESOLUTION * 3, RESOLUTION * 2, 60)], [0], axis);
    expect(across?.notes[0].durationMs).toBe(1500);
  });

  it("テンポは、選んだノートの頭でのテンポの範囲にする", () => {
    const axis = new TimeAxis([
      { position: 0, bpm: 120 },
      { position: RESOLUTION * 4, bpm: 90 },
      { position: RESOLUTION * 8, bpm: 150 },
    ]);
    const notes = [0, 4, 8].map((beat, i) => makeNote(i, RESOLUTION * beat, RESOLUTION, 60));
    expect(extract(notes, [0, 1, 2], axis)?.summary.bpm).toEqual({ min: 90, max: 150 });
    // 選んでいないノートの位置のテンポは含めない
    expect(extract(notes, [0, 1], axis)?.summary.bpm).toEqual({ min: 90, max: 120 });
  });

  it("長さは整数に、テンポは小数第 1 位に丸める", () => {
    const axis = new TimeAxis([{ position: 0, bpm: 133.333 }]);
    const features = extract([makeNote(0, 0, 100, 60)], [0], axis);
    // 100 tick = 100 × 60000 / (133.333 × 480) ≒ 93.75ms
    expect(features?.notes[0].durationMs).toBe(94);
    expect(features?.summary.bpm).toEqual({ min: 133.3, max: 133.3 });
  });

  it(`歌詞は ${MAX_LYRIC_CHARS} 文字までにし、絵文字などを途中で切らない`, () => {
    const lyric = "🎵".repeat(MAX_LYRIC_CHARS + 2);
    const features = extract([makeNote(0, 0, RESOLUTION, 60, lyric)], [0]);
    expect(features?.notes[0].lyric).toBe("🎵".repeat(MAX_LYRIC_CHARS));
  });

  it("要約に、ノート数・長さの範囲・音域・長い音とフレーズの終わりの数をまとめる", () => {
    expect(extract(phrase, [0, 1, 2, 3])?.summary).toEqual({
      noteCount: 4,
      bpm: { min: 120, max: 120 },
      durationMs: { min: 500, median: 500, max: 1000 },
      toneRange: { low: "C4", high: "G4" },
      longNoteCount: 1,
      phraseEndCount: 2,
    });
  });

  it("長さの中央値は、偶数個なら中央の 2 つの平均を整数に丸める", () => {
    const notes = [100, 200, 300, 701].map((ticks, i) => makeNote(i, i * 1000, ticks, 60));
    // 各ノートの長さは整数に丸めてある（200 tick → 208ms、300 tick → 313ms）。平均 260.5 → 261
    expect(extract(notes, [0, 1, 2, 3])?.summary.durationMs.median).toBe(261);
  });

  it(`${LONG_NOTE_MS}ms ちょうどのノートは長い音に数える`, () => {
    const ticks = (LONG_NOTE_MS / 500) * RESOLUTION;
    const features = extract([makeNote(0, 0, ticks, 60)], [0]);
    expect(features?.summary.longNoteCount).toBe(1);
  });

  it("長い音は丸める前の長さで数える（丸めると境界に届く長さは数えない）", () => {
    // 624 tick を 120.07 BPM で ≒ 649.6ms。表示は 650ms に丸めるが、長い音には数えない
    const axis = new TimeAxis([{ position: 0, bpm: 120.07 }]);
    const features = extract([makeNote(0, 0, 624, 60)], [0], axis);
    expect(features?.notes[0].durationMs).toBe(LONG_NOTE_MS);
    expect(features?.summary.longNoteCount).toBe(0);
  });

  it(`詳しく渡すのは先頭 ${MAX_DETAILED_NOTES} ノートまでで、要約は選んだノート全体から作る`, () => {
    const count = MAX_DETAILED_NOTES + 8;
    // 最後のノートだけ長く高い（要約にだけ表れる）
    const notes = Array.from({ length: count }, (_, i) =>
      i === count - 1
        ? makeNote(i, i * RESOLUTION, RESOLUTION * 4, 72, String(i))
        : makeNote(i, i * RESOLUTION, RESOLUTION, 60, String(i)),
    );
    const features = extract(
      notes,
      notes.map((n) => n.index),
    );
    expect(features?.notes).toHaveLength(MAX_DETAILED_NOTES);
    expect(features?.notes.at(-1)?.lyric).toBe(String(MAX_DETAILED_NOTES - 1));
    expect(features?.summary).toMatchObject({
      noteCount: count,
      durationMs: { max: 2000 },
      toneRange: { high: "C5" },
      longNoteCount: 1,
      phraseEndCount: 1,
    });
  });

  it("ちょうど上限の数なら、すべて詳しく渡す", () => {
    const notes = Array.from({ length: MAX_DETAILED_NOTES }, (_, i) =>
      makeNote(i, i * RESOLUTION, RESOLUTION, 60),
    );
    const features = extract(
      notes,
      notes.map((n) => n.index),
    );
    expect(features?.notes).toHaveLength(MAX_DETAILED_NOTES);
  });

  it("選んだノートが無い（パートに無い index だけ）なら null", () => {
    expect(extract(phrase, [])).toBeNull();
    expect(extract(phrase, [99])).toBeNull();
  });

  it("同じ入力からは同じ結果になる", () => {
    expect(extract(phrase, [2, 0, 1])).toEqual(extract(phrase, [0, 1, 2]));
  });
});
