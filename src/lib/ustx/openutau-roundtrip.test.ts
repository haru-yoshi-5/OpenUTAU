import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { exportEdited, noteKey, type NoteEdit } from "./edits";
import { loadUstx } from "./load";

/*
 * OpenUtau との往復検証（Phase 3-2）。
 * OpenUtau 本体で保存した USTX（__fixtures__/README.md に由来を記録）を読み込み、
 * KOEBIT で書き出した結果が OpenUtau の出力と食い違わないことを確かめる。
 * 書き出したファイルを OpenUtau で開けることの確認は、__fixtures__/README.md の手順で手作業で行う。
 */

const FIXTURE = "openutau-demo.ustx";
const bytes = new Uint8Array(readFileSync(join(import.meta.dirname, "__fixtures__", FIXTURE)));
const dec = (b: Uint8Array) => new TextDecoder().decode(b);
const load = () => loadUstx(FIXTURE, bytes);
const BOM = [0xef, 0xbb, 0xbf];
/** CR を伴わない LF（CRLF で書かれたファイルには現れない） */
const BARE_LF = /[^\r]\n/;

/** ピッチ点を持つ最初のノート（編集の対象にする） */
function targetNote() {
  const { project } = load();
  for (const part of project.voiceParts) {
    const note = part.notes.find((n) => n.pitch.data.length > 0);
    if (note) return { partIndex: part.index, note };
  }
  throw new Error("ピッチ点を持つノートがありません");
}

describe("OpenUtau で保存した USTX の往復", () => {
  it("テスト用データは OpenUtau が書いたまま（BOM 付き・CRLF）になっている", () => {
    // git の改行コードの変換などで書き換わると、OpenUtau の出力を確かめたことにならない
    expect(Array.from(bytes.subarray(0, 3))).toEqual(BOM);
    expect(dec(bytes)).toContain("\r\n");
    expect(dec(bytes)).not.toMatch(BARE_LF);
  });

  it("読み込み時の検証（再シリアライズして元と一致するか）を通る", () => {
    const loaded = load();
    expect(loaded.exportable).toBe(true);
    expect(loaded.warnings).toEqual([]);
  });

  it("無編集で書き出すと、元とバイト単位で一致する", () => {
    expect(exportEdited(load(), new Map())).toEqual(bytes);
  });

  it("ピッチ点とビブラートを編集すると、そのノートの該当行だけが変わる", () => {
    const { partIndex, note } = targetNote();
    const vibratoLength = note.vibrato.length === 60 ? 30 : 60;
    const edit: NoteEdit = {
      pitch: { ...note.pitch, data: note.pitch.data.map((p) => ({ ...p, y: p.y + 10 })) },
      // 元の値と同じだと行が変わらないため、必ず元と違う長さにする
      vibrato: { ...note.vibrato, length: vibratoLength },
    };
    const out = exportEdited(load(), new Map([[noteKey(partIndex, note.index), edit]]));

    // 編集した値が、読み込み直しても反映されている
    const reloaded = loadUstx(FIXTURE, out);
    const edited = reloaded.project.voiceParts[partIndex].notes[note.index];
    expect(edited.pitch.data.map((p) => p.y)).toEqual(note.pitch.data.map((p) => p.y + 10));
    expect(edited.vibrato.length).toBe(vibratoLength);

    // テキストとしても、変わったのはピッチ点の行とビブラートの行だけ（OpenUtau の書式を崩さない）
    const before = dec(bytes).split("\r\n");
    const after = dec(out).split("\r\n");
    expect(after.length).toBe(before.length);
    const changed = after.filter((line, i) => line !== before[i]);
    expect(changed).toHaveLength(note.pitch.data.length + 1);
    for (const line of changed) {
      expect(line).toMatch(/^\s+(- \{x: .*shape: \w+\}|vibrato: \{.*\})$/);
    }
    // BOM と改行コードも元のまま
    expect(Array.from(out.subarray(0, 3))).toEqual(BOM);
    expect(dec(out)).not.toMatch(BARE_LF);
  });
});
