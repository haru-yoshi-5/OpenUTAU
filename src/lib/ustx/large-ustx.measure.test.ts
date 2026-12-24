/**
 * 大きな USTX の読み込み・書き出し・ピッチ計算の時間とメモリを測る（#42）。
 * 元データとの一致の検証は、アプリと同じく編集ありの書き出し（exportEdited）の中で行う。
 * 重いため普段の `npm test` では動かさず、`npm run measure` のときだけ動かす。
 * 実際に使う人と同じく、各処理を 1 回だけ（繰り返さずに）測る。
 */
import { afterAll, describe, expect, it } from "vite-plus/test";
import { parseAllDocuments } from "yaml";
import { exportEdited, noteKey } from "./edits";
import { UstxError } from "./errors";
import {
  countSeparators,
  decodeUtf8,
  LIMITS,
  loadUstx,
  parseSafeDocument,
  YAML_OPTIONS,
} from "./load";
import { renderPartPitch } from "./pitch";
import { generateUstx, type GenerateOptions } from "./testing/generate";
import { TimeAxis } from "./time-axis";
import { projectSchema } from "./types";

interface Case {
  name: string;
  options: GenerateOptions;
  /** 読み込みの内訳（YAML の解析・JS への変換・構造の検証）も測る */
  breakdown?: boolean;
}

const CASES: Case[] = [
  { name: "1 千ノート（1 パート）", options: { parts: [{ notes: 1_000 }] } },
  {
    name: "1 万ノート（2 パート）",
    options: { parts: [{ notes: 5_000 }, { notes: 5_000 }] },
    breakdown: true,
  },
  {
    name: "1.4 万ノート（7 パート・上限の 5MB 近く）",
    options: { parts: Array.from({ length: 7 }, () => ({ notes: 2_000 })) },
  },
  {
    name: "1 パートに 1.4 万ノート（16 分音符）",
    options: { parts: [{ notes: 14_000, spacing: 120 }] },
  },
  {
    name: "PITD カーブ 16 万点（2 千ノート）",
    options: { parts: [{ notes: 2_000, curvePoints: 160_000 }] },
    breakdown: true,
  },
  {
    // OpenUtau の書き方でいちばん区切りが詰まるのはピッチ点の行。区切りの上限で止めないことを確かめる
    name: "ピッチ点の多いファイル（1 ノート 20 点・5 千ノート）",
    options: { parts: [{ notes: 5_000, pitchPoints: 20 }] },
  },
  {
    // `[0,0,…]` と詰めて書くと、同じサイズで YAML の値が最も多くなる。
    // 区切りの文字の上限のすぐ下で、読み込めるファイルのメモリの最悪ケースを確かめる（1 点で区切り 2 つ）
    name: "詰めた書き方のカーブ（区切りの上限近く）",
    options: {
      parts: [{ notes: 10, curvePoints: LIMITS.maxSeparators / 2 - 5_000, curveFormat: "dense" }],
    },
  },
  {
    // 4 分音符で 8 千ノートなら 384 万 tick で、位置の上限（400 万 tick）に収まる
    name: "テンポ 1 万個（8 千ノート）",
    options: { parts: [{ notes: 8_000 }], tempos: LIMITS.maxTempos },
  },
  {
    name: "最小形式 10 万ノート（上限ちょうど）",
    options: { parts: [{ notes: LIMITS.maxNotes, spacing: 30 }], style: "minimal" },
  },
];

/** 上限を超えるファイル。拒否されるまでの時間を測る */
const OVER_LIMITS: Case[] = [
  {
    name: "最小形式 10 万 1 ノート（ノート数の上限超え）",
    options: { parts: [{ notes: LIMITS.maxNotes + 1, spacing: 30 }], style: "minimal" },
  },
  {
    // 上限が無ければ、5MB 未満でも解析中の最大メモリが約 3.3GB に達したケース
    name: "詰めた書き方のカーブ 120 万点（区切りの上限超え）",
    options: { parts: [{ notes: 100, curvePoints: 1_200_000, curveFormat: "dense" }] },
  },
];

interface Row {
  name: string;
  notes: number;
  mb: number;
  /** 区切りの文字の数（千） */
  separatorsK: number;
  loadMs?: number;
  exportMs?: number;
  pitchMs?: number;
  /** 読み込んだ結果を持っている間のヒープの増加（MB） */
  retainedMb?: number;
  /** ここまでのプロセス全体の最大メモリ（MB） */
  peakRssMb: number;
  note?: string;
}

const rows: Row[] = [];

interface Breakdown {
  name: string;
  /** YAML の解析（parseAllDocuments） */
  yamlMs: number;
  /** エイリアス・タグの確認（parseSafeDocument のうち解析を除いた分） */
  visitMs: number;
  /** YAML 文書から JS のデータへの変換 */
  toJsMs: number;
  /** 構造の検証（zod） */
  schemaMs: number;
}
const breakdowns: Breakdown[] = [];
const MB = 1024 * 1024;
const round = (n: number, digits = 1) => Math.round(n * 10 ** digits) / 10 ** digits;
/** gc が使えないと保持メモリの値が狂うため、黙って進めずに失敗させる（--expose-gc が必要） */
const gc = () => {
  const fn = (globalThis as { gc?: () => void }).gc;
  if (typeof fn !== "function") {
    throw new Error("gc が使えません。npm run measure（--expose-gc 付き）で実行してください。");
  }
  fn();
};
const heapUsed = () => {
  gc();
  return process.memoryUsage().heapUsed;
};
/** 処理を 1 回動かし、かかった時間（ミリ秒）と結果を返す */
function timed<T>(fn: () => T): [number, T] {
  const start = performance.now();
  const result = fn();
  return [round(performance.now() - start), result];
}
const peakRssMb = () => round(process.resourceUsage().maxRSS / 1024);

/** ケースの USTX を作り、結果の行を用意する。どのケースもファイルサイズの上限に収まるように作る */
function prepare(c: Case): { bytes: Uint8Array; row: Row } {
  const bytes = new TextEncoder().encode(generateUstx(c.options));
  expect(bytes.byteLength).toBeLessThanOrEqual(LIMITS.maxFileBytes);
  const notes = c.options.parts.reduce((sum, p) => sum + p.notes, 0);
  const row: Row = {
    name: c.name,
    notes,
    mb: round(bytes.byteLength / MB, 2),
    separatorsK: round(countSeparators(decodeUtf8(bytes).text) / 1000, 0),
    peakRssMb: 0,
  };
  rows.push(row);
  return { bytes, row };
}

describe.runIf(import.meta.env.MODE === "measure")("大きな USTX の計測", () => {
  it.each(CASES)(
    "$name",
    (c) => {
      const { bytes, row } = prepare(c);
      const base = heapUsed();
      const [loadMs, loaded] = timed(() => loadUstx("large.ustx", bytes));
      row.loadMs = loadMs;
      row.retainedMb = round((heapUsed() - base) / MB);

      // 先頭のノートのビブラートだけを変えて書き出す（書き出しの手間は文書全体に比例する）
      const first = loaded.project.voiceParts[0].notes[0];
      const edits = new Map([
        [noteKey(0, first.index), { vibrato: { ...first.vibrato, length: 30 } }],
      ]);
      const [exportMs, exported] = timed(() => exportEdited(loaded, edits));
      row.exportMs = exportMs;
      expect(exported.byteLength).toBeGreaterThan(0);

      // 画面で開くのと同じく、ノートが最も多いパートのピッチを計算する
      const part = loaded.project.voiceParts.reduce((a, b) =>
        b.notes.length > a.notes.length ? b : a,
      );
      const [pitchMs, pitch] = timed(() =>
        renderPartPitch(part, new TimeAxis(loaded.project.tempos)),
      );
      row.pitchMs = pitchMs;
      expect(pitch).not.toBeNull();

      row.peakRssMb = peakRssMb();

      if (c.breakdown) {
        // 読み込み（loadUstx）の中身を順に分けて測る。上の計測のあとに行い、上の数字には影響させない
        const { text } = decodeUtf8(bytes);
        const [yamlMs] = timed(() => parseAllDocuments(text, YAML_OPTIONS));
        const [safeMs, doc] = timed(() => parseSafeDocument(text));
        const [toJsMs, js] = timed(() => doc.toJS({ maxAliasCount: 0 }));
        const [schemaMs] = timed(() => projectSchema.safeParse(js));
        breakdowns.push({
          name: c.name,
          yamlMs,
          visitMs: round(safeMs - yamlMs),
          toJsMs,
          schemaMs,
        });
      }
    },
    600_000,
  );

  it.each(OVER_LIMITS)(
    "$name",
    (c) => {
      const { bytes, row } = prepare(c);
      let error: unknown;
      const [loadMs] = timed(() => {
        try {
          loadUstx("large.ustx", bytes);
        } catch (e) {
          error = e;
        }
      });
      expect(error).toBeInstanceOf(UstxError);
      row.loadMs = loadMs;
      row.note = `拒否：${(error as UstxError).code}`;
      row.peakRssMb = peakRssMb();
    },
    600_000,
  );

  afterAll(() => {
    const cell = (v: number | undefined) => (v === undefined ? "-" : String(v));
    const table = [
      "| ケース | ノート | サイズ(MB) | 区切り(千) | 読み込み(ms) | 編集ありの書き出し(ms) | ピッチ計算(ms) | 保持メモリ(MB) | 最大メモリ(MB) | 備考 |",
      "|---|--:|--:|--:|--:|--:|--:|--:|--:|---|",
      ...rows
        .map((r) =>
          [
            r.name,
            r.notes.toLocaleString("ja-JP"),
            r.mb,
            r.separatorsK,
            cell(r.loadMs),
            cell(r.exportMs),
            cell(r.pitchMs),
            cell(r.retainedMb),
            r.peakRssMb,
            r.note ?? "",
          ].join(" | "),
        )
        .map((line) => `| ${line} |`),
    ].join("\n");
    const detail = [
      "| ケース | YAML の解析(ms) | エイリアス・タグの確認(ms) | JS への変換(ms) | 構造の検証(ms) |",
      "|---|--:|--:|--:|--:|",
      ...breakdowns.map(
        (b) => `| ${b.name} | ${b.yamlMs} | ${b.visitMs} | ${b.toJsMs} | ${b.schemaMs} |`,
      ),
    ].join("\n");
    console.log(
      `\n${table}\n\n読み込みの内訳\n\n${detail}\n\nNode ${process.version}・各処理 1 回ずつ（繰り返しなし）`,
    );
  });
});
