/**
 * 大きめの USTX と件数の上限の回帰テスト（#42）。
 * 普段の `npm test` を重くしないよう、中規模のデータと、軽く作れる上限だけを確かめる。
 * 上限ちょうどの 10 万ノートなど重いケースは、計測スクリプト（`npm run measure`）で確かめる。
 */
import { describe, expect, it } from "vite-plus/test";
import { exportEdited, noteKey } from "./edits";
import { UstxError } from "./errors";
import { assertSeparatorCount, countSeparators, LIMITS, loadUstx } from "./load";
import { renderPartPitch } from "./pitch";
import { generateUstx, type GenerateOptions } from "./testing/generate";
import { TimeAxis } from "./time-axis";

const load = (options: GenerateOptions) =>
  loadUstx("large.ustx", new TextEncoder().encode(generateUstx(options)));

/** fn が投げた例外を返す（投げなかった場合は undefined） */
function catchError(fn: () => unknown): unknown {
  try {
    fn();
  } catch (e) {
    return e;
  }
  return undefined;
}

describe("中規模の USTX（400 ノート・2 パート・カーブとテンポ付き）", () => {
  const loaded = load({
    parts: [{ notes: 200, curvePoints: 1_000 }, { notes: 200 }],
    tempos: 20,
  });

  it("件数を正しく読み取れる", () => {
    const { project } = loaded;
    expect(project.noteCount).toBe(400);
    expect(project.voiceParts.map((p) => p.notes.length)).toEqual([200, 200]);
    expect(project.voiceParts[0].curves[0].xs).toHaveLength(1_000);
    expect(project.tempos).toHaveLength(20);
    expect(loaded.exportable).toBe(true);
  });

  it("編集版を書き出して読み込み直すと、編集したノートだけが変わっている", () => {
    const target = loaded.project.voiceParts[1].notes[123];
    const vibrato = { ...target.vibrato, length: 30 };
    const bytes = exportEdited(loaded, new Map([[noteKey(1, target.index), { vibrato }]]));

    const reloaded = loadUstx("large.ustx", bytes);
    const expected = structuredClone(loaded.project);
    expected.voiceParts[1].notes[123].vibrato = vibrato;
    expect(reloaded.project).toEqual(expected);
  });

  it("ピッチを計算できる", () => {
    const part = loaded.project.voiceParts[0];
    expect(renderPartPitch(part, new TimeAxis(loaded.project.tempos))).not.toBeNull();
  });
});

describe("件数の上限", () => {
  const emptyParts = (count: number) => Array.from({ length: count }, () => ({ notes: 0 }));

  it("パートは上限ちょうどなら読み込める", () => {
    expect(load({ parts: emptyParts(LIMITS.maxVoiceParts) }).project.voiceParts).toHaveLength(
      LIMITS.maxVoiceParts,
    );
  });

  it("パートが上限を 1 つ超えると拒否する", () => {
    const error = catchError(() => load({ parts: emptyParts(LIMITS.maxVoiceParts + 1) }));
    expect(error).toBeInstanceOf(UstxError);
    expect((error as UstxError).code).toBe("too-many-items");
  });

  it("テンポは上限ちょうどなら読み込める", () => {
    expect(load({ parts: [{ notes: 1 }], tempos: LIMITS.maxTempos }).project.tempos).toHaveLength(
      LIMITS.maxTempos,
    );
  });

  it("区切りの文字は上限ちょうどなら通し、1 つ超えると拒否する", () => {
    expect(() => assertSeparatorCount(",".repeat(LIMITS.maxSeparators))).not.toThrow();
    const error = catchError(() => assertSeparatorCount(",".repeat(LIMITS.maxSeparators + 1)));
    expect(error).toBeInstanceOf(UstxError);
    expect((error as UstxError).code).toBe("too-many-items");
  });

  it("改行・,・[・{ は常に数え、- と ? は同じ行で続くときだけ数える", () => {
    expect(countSeparators("\n,[{")).toBe(4);
    // 行頭の 1 つ目の「- 」は改行で数えている。負の数の「-」は数えない
    expect(countSeparators("    - 5\n    - -100")).toBe(1);
    // 同じ行で続く 2 つ目以降は、入れ子の値になるので数える
    expect(countSeparators("- - - 0")).toBe(2);
    expect(countSeparators("? ? a")).toBe(1);
    // 間の空白がいくつでも、タブでも数える（すり抜けを防ぐ）
    expect(countSeparators("-  -    - 0")).toBe(2);
    expect(countSeparators("-\t- 0")).toBe(1);
    // 行末の「-」は次の行の値を持つだけなので、改行で数えた分のほかには数えない
    expect(countSeparators("-\n- 0")).toBe(1);
  });

  it("値を詰めて書いたファイルは、5MB 未満でも解析する前に拒否する", () => {
    const options: GenerateOptions = {
      parts: [{ notes: 1, curvePoints: 1_200_000, curveFormat: "dense" }],
    };
    const bytes = new TextEncoder().encode(generateUstx(options));
    expect(bytes.byteLength).toBeLessThan(LIMITS.maxFileBytes);
    const error = catchError(() => loadUstx("dense.ustx", bytes));
    expect(error).toBeInstanceOf(UstxError);
    expect((error as UstxError).code).toBe("too-many-items");
  });

  it("テンポが上限を 1 つ超えると拒否する", () => {
    const error = catchError(() => load({ parts: [{ notes: 1 }], tempos: LIMITS.maxTempos + 1 }));
    expect(error).toBeInstanceOf(UstxError);
    expect((error as UstxError).code).toBe("too-many-items");
  });
});
