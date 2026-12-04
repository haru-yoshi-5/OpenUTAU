import { describe, expect, it } from "vite-plus/test";
import type { NoteEdit } from "../../lib/ustx/edits";
import type { Note } from "../../lib/ustx/load";
import { vibratoSchema } from "../../lib/ustx/types";
import { describeNoteChange, vibratoLengthText } from "./note-change";

const original: Note = {
  index: 0,
  position: 0,
  duration: 480,
  tone: 60,
  lyric: "ら",
  tuning: 0,
  pitch: {
    snap_first: true,
    data: [
      { x: -25, y: 0, shape: "io" },
      { x: 25, y: 0, shape: "io" },
    ],
  },
  vibrato: vibratoSchema.parse({}),
};

/** 差分を当てたノート（applyEditsToProject と同じく、差分の項目だけを差し替える） */
const applied = (edit: NoteEdit): Note => ({ ...original, ...edit });

describe("describeNoteChange", () => {
  it("ピッチ点を足すと、ピッチを編集した項目に挙げ、点の数の前後を返す", () => {
    const edit: NoteEdit = {
      pitch: { ...original.pitch, data: [...original.pitch.data, { x: 60, y: -10, shape: "io" }] },
    };
    expect(describeNoteChange(original, applied(edit), edit)).toEqual({
      items: ["ピッチ"],
      pitchCount: { before: 2, after: 3 },
      vibratoLength: null,
    });
  });

  it("点の数を変えずに動かしただけなら、項目には挙げるが数の前後は返さない", () => {
    const edit: NoteEdit = {
      pitch: { ...original.pitch, data: original.pitch.data.map((p) => ({ ...p, y: p.y + 10 })) },
    };
    expect(describeNoteChange(original, applied(edit), edit)).toMatchObject({
      items: ["ピッチ"],
      pitchCount: null,
    });
  });

  it("ビブラートの長さを変えると、長さの前後を返す", () => {
    const edit: NoteEdit = { vibrato: { ...original.vibrato, length: 60 } };
    expect(describeNoteChange(original, applied(edit), edit)).toEqual({
      items: ["ビブラート"],
      pitchCount: null,
      vibratoLength: { before: 0, after: 60 },
    });
  });

  it("ビブラートの深さだけを変えたなら、項目には挙げるが長さの前後は返さない", () => {
    const edit: NoteEdit = { vibrato: { ...original.vibrato, depth: 40 } };
    expect(describeNoteChange(original, applied(edit), edit)).toMatchObject({
      items: ["ビブラート"],
      vibratoLength: null,
    });
  });

  it("ピッチとビブラートの両方を編集すると、両方を挙げる", () => {
    const edit: NoteEdit = {
      pitch: { ...original.pitch, data: [], snap_first: false },
      vibrato: { ...original.vibrato, length: 75 },
    };
    expect(describeNoteChange(original, applied(edit), edit)).toEqual({
      items: ["ピッチ", "ビブラート"],
      pitchCount: { before: 2, after: 0 },
      vibratoLength: { before: 0, after: 75 },
    });
  });
});

describe("vibratoLengthText", () => {
  it("0 は「なし」、それ以外は % を付ける", () => {
    expect(vibratoLengthText(0)).toBe("なし");
    expect(vibratoLengthText(60)).toBe("60%");
  });
});
