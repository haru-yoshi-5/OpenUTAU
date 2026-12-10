import { describe, expect, it } from "vite-plus/test";
import { PRESET_IDS, REASON_MAX_CHARS } from "./prompt";
import { normalizeReason, parseSuggestion, validateSuggestion } from "./suggestion";

const answer = (fields: Record<string, unknown> = {}) => ({
  presetId: "wistful",
  strength: 70,
  reason: "長い音が多く、フレーズの終わりがはっきりしているため。",
  ...fields,
});

/** 受け付けたときの提案（受け付けなければ undefined） */
const suggestionOf = (value: unknown) => {
  const result = validateSuggestion(value);
  return result.ok ? result.suggestion : undefined;
};
const errorOf = (value: unknown) => {
  const result = validateSuggestion(value);
  return result.ok ? undefined : result.error;
};

describe("parseSuggestion", () => {
  it("形どおりの答えを受け付ける", () => {
    expect(parseSuggestion(JSON.stringify(answer()))).toEqual({
      ok: true,
      suggestion: {
        presetId: "wistful",
        strength: 70,
        reason: "長い音が多く、フレーズの終わりがはっきりしているため。",
      },
    });
  });

  it("前後に空白や改行があっても JSON として読む", () => {
    expect(parseSuggestion(`\n  ${JSON.stringify(answer())}\n`).ok).toBe(true);
  });

  it.each(["", "{", "presetId: natural", '{"presetId": "natural",}', "```json\n{}\n```"])(
    "壊れた JSON（%j）は受け付けない",
    (content) => {
      expect(parseSuggestion(content)).toEqual({ ok: false, error: "invalid-json" });
    },
  );

  it("選べるすべてのプリセットを受け付ける", () => {
    for (const presetId of PRESET_IDS) {
      expect(suggestionOf(answer({ presetId }))?.presetId).toBe(presetId);
    }
  });
});

describe("validateSuggestion：形", () => {
  it.each([
    ["配列", [answer()]],
    ["文字列", "natural"],
    ["数", 70],
    ["null", null],
  ])("オブジェクトでない答え（%s）は受け付けない", (_, value) => {
    expect(errorOf(value)).toBe("invalid-shape");
  });

  it("presetId・strength が無ければ受け付けない", () => {
    const { presetId: _p, ...noPreset } = answer();
    const { strength: _s, ...noStrength } = answer();
    expect(errorOf(noPreset)).toBe("invalid-shape");
    expect(errorOf(noStrength)).toBe("invalid-shape");
  });

  it("型が違う項目があれば受け付けない", () => {
    expect(errorOf(answer({ presetId: 1 }))).toBe("invalid-shape");
    expect(errorOf(answer({ strength: true }))).toBe("invalid-shape");
    expect(errorOf(answer({ strength: null }))).toBe("invalid-shape");
    expect(errorOf(answer({ reason: 1 }))).toBe("invalid-shape");
  });

  it("余計な項目は捨てる", () => {
    const suggestion = suggestionOf(answer({ extra: "x", presetIds: ["strong"] }));
    expect(Object.keys(suggestion ?? {}).sort()).toEqual(["presetId", "reason", "strength"]);
  });
});

describe("validateSuggestion：プリセット", () => {
  it.each(["angry", "Natural", " natural", "自然", ""])(
    "選べるプリセットに無い id（%j）は受け付けない",
    (presetId) => {
      expect(errorOf(answer({ presetId }))).toBe("unknown-preset");
    },
  );

  it("Object の組み込みのプロパティ名は、プリセットとして受け付けない", () => {
    expect(errorOf(answer({ presetId: "toString" }))).toBe("unknown-preset");
    expect(errorOf(answer({ presetId: "constructor" }))).toBe("unknown-preset");
  });
});

describe("validateSuggestion：強さ", () => {
  it.each([
    [70, 70],
    [70.4, 70],
    [70.5, 71],
    [100, 100],
    [150, 100],
    [1e300, 100],
    [0.5, 1],
    [1, 1],
  ])("%s は %s にする（整数に丸め、100 までに収める）", (strength, expected) => {
    expect(suggestionOf(answer({ strength }))?.strength).toBe(expected);
  });

  it.each([0, 0.4, -5, -0])("強さ %s は、提案できなかったとみなす", (strength) => {
    expect(errorOf(answer({ strength }))).toBe("zero-strength");
  });

  it("数字の文字列も受け付ける", () => {
    expect(suggestionOf(answer({ strength: "70" }))?.strength).toBe(70);
    expect(suggestionOf(answer({ strength: " 80.6 " }))?.strength).toBe(81);
  });

  it.each(["abc", "", "70%", "1e3", "0x10", "Infinity"])(
    "数字でない文字列（%j）は受け付けない",
    (strength) => {
      expect(errorOf(answer({ strength }))).toBe("invalid-shape");
    },
  );

  it("JSON で表せない大きさ（Infinity になる）は受け付けない", () => {
    expect(parseSuggestion('{"presetId":"natural","strength":1e400}')).toEqual({
      ok: false,
      error: "invalid-shape",
    });
  });
});

describe("validateSuggestion：理由", () => {
  it("理由が無い・空白だけなら、理由なしの提案として受け付ける", () => {
    const { reason: _, ...noReason } = answer();
    expect(suggestionOf(noReason)?.reason).toBeNull();
    expect(suggestionOf(answer({ reason: "" }))?.reason).toBeNull();
    // 形の指定では必須の文字列だが、null が返っても提案全体は捨てない
    expect(suggestionOf(answer({ reason: null }))?.reason).toBeNull();
    expect(suggestionOf(answer({ reason: " \n\t " }))?.reason).toBeNull();
  });

  it("英語の理由もそのまま受け付ける", () => {
    expect(suggestionOf(answer({ reason: "Long notes." }))?.reason).toBe("Long notes.");
  });
});

describe("normalizeReason", () => {
  it("改行・タブ・制御文字を空白 1 つにまとめ、前後の空白を除く", () => {
    expect(normalizeReason("  長い音が\n\n多い\tため\u0000。 ")).toBe("長い音が 多い ため 。");
  });

  it(`${REASON_MAX_CHARS} 文字までなら、そのまま返す`, () => {
    const text = "あ".repeat(REASON_MAX_CHARS);
    expect(normalizeReason(text)).toBe(text);
  });

  it("長すぎるとき、前半より後ろに「。」があれば、そこまでにする", () => {
    const first = `${"あ".repeat(40)}。`;
    expect(normalizeReason(`${first}${"い".repeat(40)}。`)).toBe(first);
  });

  it("長すぎるとき、「。」が無い・前の方にしか無ければ、切って「…」を付ける", () => {
    const expected = `${"あ".repeat(REASON_MAX_CHARS - 1)}…`;
    expect(normalizeReason("あ".repeat(REASON_MAX_CHARS + 20))).toBe(expected);
    const early = `短い。${"あ".repeat(REASON_MAX_CHARS + 20)}`;
    expect(Array.from(normalizeReason(early) ?? "")).toHaveLength(REASON_MAX_CHARS);
    expect(normalizeReason(early)?.endsWith("…")).toBe(true);
  });

  it("絵文字などを途中で切らない", () => {
    const result = normalizeReason("🎵".repeat(REASON_MAX_CHARS + 5));
    expect(result).toBe(`${"🎵".repeat(REASON_MAX_CHARS - 1)}…`);
  });
});
