import { z } from "zod";
import { clamp } from "../math";
import type { PresetId } from "../tuning/presets";
import { PRESET_IDS, REASON_MAX_CHARS } from "./prompt";

/*
 * AI（Ollama）の答えの検証。形の指定（format）どおりに返る保証は無いため、答えは信用せずに確かめる。
 * - 壊れた JSON・必須の項目（presetId・strength）が無い・型が違うものは受け付けない
 * - 存在しないプリセットは受け付けない
 * - 強さは整数に丸めて 0〜100 に収める。0 になったら「提案できなかった」とみなす（採用しても何も変わらないため）
 * - 理由は空白を整えて長さを詰める。無い・空・null でも提案は受け付ける（提案の中心はプリセットと強さ）
 * - 余計な項目は捨てる
 */

export interface Suggestion {
  presetId: PresetId;
  /** 強さ（1〜100 の整数） */
  strength: number;
  /** 日本語の短い理由（REASON_MAX_CHARS 文字まで）。AI が書かなければ null */
  reason: string | null;
}

/**
 * 受け付けなかった理由。
 * - invalid-json：JSON として読めない
 * - invalid-shape：オブジェクトでない・必須の項目が無い・型が違う
 * - unknown-preset：選べるプリセットに無い id
 * - zero-strength：強さが 0（丸めたあとを含む）。AI が提案をあきらめたときに返しやすい
 */
export type SuggestionError = "invalid-json" | "invalid-shape" | "unknown-preset" | "zero-strength";

export type SuggestionResult =
  | { ok: true; suggestion: Suggestion }
  | { ok: false; error: SuggestionError };

/** 強さとして受け付ける値。数のほか、"70" のような数字の文字列も受け付ける */
const strengthInput = z
  .union([
    z.number(),
    z
      .string()
      .trim()
      .regex(/^-?\d+(\.\d+)?$/)
      .transform(Number),
  ])
  .pipe(z.number());

/** 受け取る答えの形（余計な項目は z.object が捨てる） */
const answerSchema = z.object({
  presetId: z.string(),
  strength: strengthInput,
  /** 形の指定に反して null が返っても、理由なしとして受け付ける */
  reason: z.string().nullish(),
});

const isPresetId = (id: string): id is PresetId => (PRESET_IDS as readonly string[]).includes(id);

/**
 * 理由を整える。改行・タブ・制御文字を空白 1 つにまとめて前後の空白を除き、空なら null。
 * REASON_MAX_CHARS 文字を超えたら、前半に「。」があればそこまでにし、無ければ切って「…」を付ける
 */
export function normalizeReason(raw: string): string | null {
  const text = raw.replace(/[\s\p{Cc}]+/gu, " ").trim();
  if (text === "") return null;
  const chars = Array.from(text);
  if (chars.length <= REASON_MAX_CHARS) return text;
  const head = chars.slice(0, REASON_MAX_CHARS).join("");
  const sentenceEnd = head.lastIndexOf("。");
  if (sentenceEnd >= 0 && Array.from(head.slice(0, sentenceEnd)).length >= REASON_MAX_CHARS / 2) {
    return head.slice(0, sentenceEnd + 1);
  }
  return `${chars.slice(0, REASON_MAX_CHARS - 1).join("")}…`;
}

/** JSON として読んだあとの答えを検証する */
export function validateSuggestion(value: unknown): SuggestionResult {
  const parsed = answerSchema.safeParse(value);
  if (!parsed.success) return { ok: false, error: "invalid-shape" };
  const { presetId, strength, reason } = parsed.data;
  if (!isPresetId(presetId)) return { ok: false, error: "unknown-preset" };
  const rounded = clamp(Math.round(strength), 0, 100);
  if (rounded === 0) return { ok: false, error: "zero-strength" };
  return {
    ok: true,
    suggestion: {
      presetId,
      strength: rounded,
      reason: reason ? normalizeReason(reason) : null,
    },
  };
}

/** AI の答え（message.content の文字列）を JSON として読み、検証する */
export function parseSuggestion(content: string): SuggestionResult {
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    return { ok: false, error: "invalid-json" };
  }
  return validateSuggestion(value);
}
