import {
  type Document,
  type DocumentOptions,
  isAlias,
  isMap,
  isPair,
  isScalar,
  isSeq,
  type ParseOptions,
  parseAllDocuments,
  type SchemaOptions,
} from "yaml";
import type { z } from "zod";
import { UstxError } from "./errors";
import { isOutSetLast, normalizeVibrato } from "./normalize";
import {
  type Curve,
  projectSchema,
  type RawNote,
  type RawProject,
  type Tempo,
  type TimeSignature,
} from "./types";
import {
  compareVersion,
  LATEST_SUPPORTED,
  parseVersion,
  TEMPO_MAP_SINCE,
  type UstxVersion,
} from "./version";

export const LIMITS = {
  /**
   * 一般的な USTX は数 MB 以内（OpenUtau の書き方で 1 ノート約 370 バイト、5MB で約 1.4 万ノート）。
   * 実測（#42）では、読み込み中の最大メモリが 5.7MB で約 1.2GB、12MB で約 2.7GB、16.6MB で約 3.4GB だった。
   * メモリの少ない PC でもタブが落ちないよう、最大メモリが約 1GB に収まる 5MB を上限にする
   */
  maxFileBytes: 5 * 1024 * 1024,
  /**
   * 解析の前に数える区切りの文字（数え方は countSeparators）の数の上限。
   * YAML の値を増やすにはどれかが必要なため、値の数のおおよその上限になる。
   * 件数の上限は解析のあとに確かめるため、`[0,0,0,…]` のように詰めて書くと、5MB 未満でも
   * 値が約 240 万個になり、解析中の最大メモリが約 3.3GB に達した（#42）。
   * 実測では区切り 100 万で最大メモリが約 1.5GB、70 万で約 1.1GB だった。
   * OpenUtau の書き方でいちばん詰まる行（ピッチ点 `- {x: -25, y: 0, shape: io}` で区切り 1 つあたり約 8.5 バイト、
   * カーブの値 `- 0` で約 8 バイト）だけで 5MB を埋めても約 65 万なので、
   * OpenUtau が保存しうるファイルを止めない 70 万とする
   * （1 ノートにピッチ点 20 個の 4.57MB のファイルで 50.5 万）
   */
  maxSeparators: 700_000,
  maxVoiceParts: 1000,
  maxNotes: 100_000,
  maxCurvePoints: 2_000_000,
  maxTempos: 10_000,
  /**
   * 位置・長さとして扱う tick の絶対値の上限（4/4 拍子で約 2,000 小節、120 BPM で約 69 分）。
   * ピッチ計算や小節線の計算は曲の長さに比例して配列を確保するため、極端な値でブラウザが止まるのを防ぐ
   */
  maxTick: 4_000_000,
  /**
   * 拍子の分子・分母の上限。小節線の計算は「1 小節の長さ」で刻むため、
   * 分母が極端に大きい（1 小節がほぼ 0 tick）・分子が極端に大きいとループが終わらなくなる
   */
  maxBeatPerBar: 64,
  maxBeatUnit: 64,
} as const;

/**
 * 安全な YAML 読み込み設定。
 * - core スキーマのみ（独自型・任意コード実行に繋がるタグは解決しない）
 * - マージキー（<<）無効、キー重複はエラー
 * OpenUtau はエイリアスもタグも出力しないため、それらを含む文書は別途拒否する。
 */
export const YAML_OPTIONS: ParseOptions & DocumentOptions & SchemaOptions = {
  schema: "core",
  merge: false,
  uniqueKeys: true,
  strict: true,
  prettyErrors: true,
};

const ALLOWED_TAGS = new Set(
  ["str", "int", "float", "bool", "null", "map", "seq"].map((t) => `tag:yaml.org,2002:${t}`),
);

export interface Note extends RawNote {
  /** YAML 上の notes 配列内の位置（編集時に元文書の該当ノードを特定するため） */
  index: number;
}

export interface VoicePart {
  index: number;
  name: string;
  trackNo: number;
  /** プロジェクト先頭からの tick */
  position: number;
  duration: number;
  /** position 昇順 */
  notes: Note[];
  curves: Curve[];
}

export interface Track {
  name: string;
  color: string;
  singer: string | null;
  mute: boolean;
}

export interface Project {
  name: string;
  comment: string;
  version: UstxVersion;
  key: number;
  tempos: Tempo[];
  timeSignatures: TimeSignature[];
  tracks: Track[];
  voiceParts: VoicePart[];
  wavePartCount: number;
  noteCount: number;
}

export interface LoadedUstx {
  fileName: string;
  /** 読み込んだバイト列そのもの（無変更書き出しはこれを返す） */
  original: Uint8Array;
  hasBom: boolean;
  eol: "\n" | "\r\n";
  /** 書き出し用に保持する元の YAML 文書（未対応フィールドも含む） */
  doc: Document.Parsed;
  project: Project;
  warnings: string[];
  /** false の場合、書き出しを停止する理由が warnings に含まれる */
  exportable: boolean;
}

export function validateFileMeta(fileName: string, size: number): void {
  if (!/\.ustx$/i.test(fileName)) {
    throw new UstxError("invalid-extension", "拡張子が .ustx のファイルを選択してください。");
  }
  if (size === 0) {
    throw new UstxError("empty-file", "ファイルが空です。");
  }
  if (size > LIMITS.maxFileBytes) {
    throw new UstxError(
      "file-too-large",
      `ファイルサイズが上限（${LIMITS.maxFileBytes / 1024 / 1024}MB）を超えています。`,
    );
  }
}

export function decodeUtf8(bytes: Uint8Array): {
  text: string;
  hasBom: boolean;
} {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new UstxError(
      "invalid-encoding",
      "文字コードを UTF-8 として読み取れませんでした。OpenUtau で保存した USTX を選択してください。",
    );
  }
  const hasBom = text.charCodeAt(0) === 0xfeff;
  return { text: hasBom ? text.slice(1) : text, hasBom };
}

export function loadUstx(fileName: string, bytes: Uint8Array): LoadedUstx {
  validateFileMeta(fileName, bytes.byteLength);
  const { text, hasBom } = decodeUtf8(bytes);
  assertSeparatorCount(text);
  const doc = parseSafeDocument(text);
  const warnings: string[] = [];
  let exportable = true;

  const root = doc.contents;
  if (!isMap(root) || !root.has("ustx_version")) {
    throw new UstxError(
      "not-ustx",
      "USTX ファイルではないようです（ustx_version が見つかりません）。",
    );
  }
  const version = readVersion(doc, text);
  if (compareVersion(version, LATEST_SUPPORTED) > 0) {
    warnings.push(
      `この USTX（v${version.raw}）は対応確認済みの形式（v${LATEST_SUPPORTED.raw}）より新しいため、表示のみ可能です。書き出しは停止しています。`,
    );
    exportable = false;
  }

  const js = doc.toJS({ maxAliasCount: 0 });
  const parsed = projectSchema.safeParse(js);
  if (!parsed.success) {
    throw new UstxError(
      "invalid-structure",
      "USTX の構造が想定と異なるため読み込めませんでした。",
      formatZodIssue(parsed.error),
    );
  }
  const project = buildProject(parsed.data, version, warnings, js as RawJs);

  return {
    fileName,
    original: bytes,
    hasBom,
    eol: text.includes("\r\n") ? "\r\n" : "\n",
    doc,
    project,
    warnings,
    exportable,
  };
}

const code = (c: string) => c.charCodeAt(0);
const ALWAYS = new Set("\n,[{".split("").map(code));
const INDICATORS = new Set("-?".split("").map(code));
const SPACE = code(" ");
const TAB = code("\t");
const isBlank = (c: number) => c === SPACE || c === TAB;

/**
 * 区切りの文字を数える。改行・`,`・`[`・`{` は常に数える。
 * `-`・`?` は、`- - 0` や `-  -  0` のように、同じ行で空白（空白・タブ、いくつでも）を挟んで
 * 別の `-`・`?` の後に続くときだけ数える
 * （行頭の 1 つ目は改行で数えているため。`- -100` のような負の数も数えない）
 */
export function countSeparators(text: string, stopAfter = Infinity): number {
  let count = 0;
  for (let i = 0; i < text.length && count <= stopAfter; i++) {
    const c = text.charCodeAt(i);
    if (ALWAYS.has(c)) {
      count++;
      continue;
    }
    if (!INDICATORS.has(c) || (i + 1 < text.length && text.charCodeAt(i + 1) > SPACE)) continue;
    // 直前の空白の並びを読み飛ばす。並びは重ならないため、全体でも文字数に比例する手間で済む
    let j = i - 1;
    while (j >= 0 && isBlank(text.charCodeAt(j))) j--;
    if (j < i - 1 && j >= 0 && INDICATORS.has(text.charCodeAt(j))) count++;
  }
  return count;
}

/**
 * 区切りの文字の数が上限を超えていれば、解析する前に拒否する。
 * 解析は値の数に比例してメモリを使うため、件数の確認（解析後）より前に止める
 */
export function assertSeparatorCount(text: string): void {
  if (countSeparators(text, LIMITS.maxSeparators) > LIMITS.maxSeparators) {
    throw new UstxError(
      "too-many-items",
      "ファイルの中の値の数が多すぎるため読み込めませんでした。",
      `区切りの文字が ${LIMITS.maxSeparators.toLocaleString("ja-JP")} 個を超えています。`,
    );
  }
}

/** YAML を解析し、USTX として不正・危険な構造を拒否する */
export function parseSafeDocument(text: string): Document.Parsed {
  const docs = parseAllDocuments(text, YAML_OPTIONS);
  if (!Array.isArray(docs) || docs.length === 0) {
    throw new UstxError("empty-file", "ファイルに有効なデータがありません。");
  }
  if (docs.length > 1) {
    throw new UstxError(
      "multiple-documents",
      "複数の YAML 文書を含むファイルには対応していません。",
    );
  }
  const doc = docs[0];
  if (doc.errors.length > 0) {
    throw new UstxError(
      "yaml-syntax",
      "YAML の構文エラーにより読み込めませんでした。",
      doc.errors[0].message,
    );
  }
  assertSafeAst(doc.contents);
  return doc;
}

/**
 * AST 全体を走査し、エイリアス・アンカー・許可されていないタグを拒否する。
 * yaml の汎用 visit より高速に動き、明示的なスタックで深いネストでも溢れないようにする
 */
function assertSafeAst(root: unknown): void {
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || typeof node !== "object") continue;
    if (isAlias(node)) {
      throw new UstxError(
        "forbidden-alias",
        "アンカー・エイリアスを含む YAML には対応していません（OpenUtau は出力しない形式です）。",
      );
    }
    if (isScalar(node)) {
      if (node.anchor) {
        throw new UstxError(
          "forbidden-alias",
          "アンカー・エイリアスを含む YAML には対応していません（OpenUtau は出力しない形式です）。",
        );
      }
      if (node.tag && !ALLOWED_TAGS.has(node.tag)) {
        throw new UstxError(
          "forbidden-tag",
          "許可されていない YAML タグが含まれています。",
          node.tag,
        );
      }
      continue;
    }
    if (isMap(node)) {
      if (node.anchor) {
        throw new UstxError(
          "forbidden-alias",
          "アンカー・エイリアスを含む YAML には対応していません（OpenUtau は出力しない形式です）。",
        );
      }
      if (node.tag && !ALLOWED_TAGS.has(node.tag)) {
        throw new UstxError(
          "forbidden-tag",
          "許可されていない YAML タグが含まれています。",
          node.tag,
        );
      }
      for (const pair of node.items) {
        if (isPair(pair)) {
          stack.push(pair.key, pair.value);
        }
      }
      continue;
    }
    if (isSeq(node)) {
      if (node.anchor) {
        throw new UstxError(
          "forbidden-alias",
          "アンカー・エイリアスを含む YAML には対応していません（OpenUtau は出力しない形式です）。",
        );
      }
      if (node.tag && !ALLOWED_TAGS.has(node.tag)) {
        throw new UstxError(
          "forbidden-tag",
          "許可されていない YAML タグが含まれています。",
          node.tag,
        );
      }
      for (const item of node.items) stack.push(item);
    }
  }
}

export function readVersion(doc: Document.Parsed, text: string): UstxVersion {
  const node = doc.get("ustx_version", true);
  // 0.10 は数値として読むと 0.1 になってしまうため、原文の表記を使う
  const raw =
    isScalar(node) && node.range ? text.slice(node.range[0], node.range[1]) : String(node);
  const version = parseVersion(raw);
  if (!version) {
    throw new UstxError("unsupported-version", "ustx_version の値を解釈できませんでした。", raw);
  }
  return version;
}

/** スキーマを通す前の生データ。Zod はキーの順序を保たないため、ビブラートのキー順はこちらから読む */
type RawJs = { voice_parts?: { notes?: { vibrato?: unknown }[] }[] };

function buildProject(
  raw: RawProject,
  version: UstxVersion,
  warnings: string[],
  js: RawJs,
): Project {
  if (raw.voice_parts.length > LIMITS.maxVoiceParts) {
    throw new UstxError("too-many-items", "パート数が上限を超えています。");
  }
  const noteCount = raw.voice_parts.reduce((sum, p) => sum + p.notes.length, 0);
  if (noteCount > LIMITS.maxNotes) {
    throw new UstxError("too-many-items", "ノート数が上限を超えています。");
  }
  const curvePoints = raw.voice_parts.reduce(
    (sum, p) => sum + p.curves.reduce((s, c) => s + c.xs.length, 0),
    0,
  );
  if (curvePoints > LIMITS.maxCurvePoints) {
    throw new UstxError("too-many-items", "カーブのデータ量が上限を超えています。");
  }

  assertTicksInRange(raw);

  const legacy = compareVersion(version, TEMPO_MAP_SINCE) < 0;
  if (legacy) {
    warnings.push(
      `古い形式（v${version.raw}）の USTX です。テンポ・拍子はプロジェクト全体の値で表示しています。OpenUtau で開いて保存し直すと最新形式になります。`,
    );
  }
  const tempos =
    !legacy && raw.tempos && raw.tempos.length > 0 ? raw.tempos : [{ position: 0, bpm: raw.bpm }];
  if (tempos.length > LIMITS.maxTempos) {
    throw new UstxError("too-many-items", "テンポ変更の数が上限を超えています。");
  }
  const timeSignatures =
    !legacy && raw.time_signatures && raw.time_signatures.length > 0
      ? raw.time_signatures
      : [
          {
            bar_position: 0,
            beat_per_bar: raw.beat_per_bar,
            beat_unit: raw.beat_unit,
          },
        ];
  assertTimeSignaturesInRange(timeSignatures);

  const voiceParts: VoicePart[] = raw.voice_parts.map((part, partIndex) => {
    const curves = part.curves.filter((curve) => {
      if (curve.xs.length === curve.ys.length) return true;
      warnings.push(
        `パート「${part.name}」のカーブ「${curve.abbr}」は点の数が不一致のため表示から除外しました（データは保持されます）。`,
      );
      return false;
    });
    return {
      index: partIndex,
      name: part.name,
      trackNo: part.track_no,
      position: part.position,
      duration: part.duration,
      notes: part.notes
        .map((note, index) => ({
          ...note,
          duration: Math.max(10, note.duration),
          // OpenUtau は読み込み時にビブラートの値を丸める（in と out は YAML のキー順で優先度が決まる）。
          // 表示と編集の基準を OpenUtau の解釈にそろえる
          vibrato: normalizeVibrato(
            note.vibrato,
            isOutSetLast(js.voice_parts?.[partIndex]?.notes?.[index]?.vibrato),
            "load",
          ),
          index,
        }))
        .sort((a, b) => a.position - b.position || a.index - b.index),
      curves,
    };
  });

  return {
    name: raw.name,
    comment: raw.comment ?? "",
    version,
    key: raw.key,
    tempos: [...tempos].sort((a, b) => a.position - b.position),
    timeSignatures: [...timeSignatures].sort((a, b) => a.bar_position - b.bar_position),
    tracks: raw.tracks.map((t) => ({
      name: t.track_name,
      color: t.track_color,
      singer: t.singer ?? null,
      mute: t.mute,
    })),
    voiceParts,
    wavePartCount: raw.wave_parts.length,
    noteCount,
  };
}

/** パート・ノート・テンポの位置（プロジェクト先頭からの絶対 tick）が上限内かを確認する */
function assertTicksInRange(raw: RawProject): void {
  const inRange = (tick: number) => Math.abs(tick) <= LIMITS.maxTick;
  const fail = (detail: string) => {
    throw new UstxError(
      "out-of-range",
      "ノートやパートの位置・長さが、対応している範囲（約 2,000 小節）を超えています。",
      detail,
    );
  };
  for (const part of raw.voice_parts) {
    if (!inRange(part.position) || !inRange(part.position + part.duration)) {
      fail(`パート「${part.name}」`);
    }
    for (const note of part.notes) {
      const start = part.position + note.position;
      if (!inRange(start) || !inRange(start + note.duration)) {
        fail(`パート「${part.name}」の ${note.position} tick のノート`);
      }
    }
  }
  for (const tempo of raw.tempos ?? []) {
    if (!inRange(tempo.position)) fail(`${tempo.position} tick のテンポ`);
  }
}

/** 拍子（旧形式ではプロジェクト全体の拍子）が上限内かを確認する */
function assertTimeSignaturesInRange(timeSignatures: readonly TimeSignature[]): void {
  for (const sig of timeSignatures) {
    if (sig.beat_per_bar > LIMITS.maxBeatPerBar || sig.beat_unit > LIMITS.maxBeatUnit) {
      throw new UstxError(
        "out-of-range",
        `拍子の値が、対応している範囲（分子・分母とも ${LIMITS.maxBeatPerBar} まで）を超えています。`,
        // bar_position は 0 始まり。画面の小節番号（1 始まり）に合わせる
        `${sig.bar_position + 1} 小節目の拍子 ${sig.beat_per_bar}/${sig.beat_unit}`,
      );
    }
  }
}

function formatZodIssue(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return "";
  const path = issue.path
    .map((p, i) => (typeof p === "number" ? `[${p}]` : i === 0 ? String(p) : `.${String(p)}`))
    .join("");
  return `${path || "(root)"}: ${issue.message}`;
}
