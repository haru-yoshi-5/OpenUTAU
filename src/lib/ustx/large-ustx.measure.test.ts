/**
 * 大きな USTX の読み込み・往復検証・書き出し・ピッチ計算の時間とメモリを測る（#42）。
 * 重いため普段の `npm test` では動かさず、`npm run measure` のときだけ動かす。
 * 実際に使う人と同じく、各処理を 1 回だけ（繰り返さずに）測る。
 */
import { afterAll, describe, expect, it } from "vite-plus/test";
import { parseAllDocuments } from "yaml";
import { exportEdited, noteKey } from "./edits";
import { UstxError } from "./errors";
import { serializeVerified } from "./export";
import { decodeUtf8, LIMITS, loadUstx, parseSafeDocument, YAML_OPTIONS } from "./load";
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
    name: "5 万ノート（10 パート・20MB 近く）",
    options: { parts: Array.from({ length: 10 }, () => ({ notes: 5_000 })) },
  },
  {
    name: "1 パートに 2 万ノート（16 分音符）",
    options: { parts: [{ notes: 20_000, spacing: 120 }] },
  },
  {
    name: "PITD カーブ 48 万点（5 千ノート）",
    options: { parts: [{ notes: 5_000, curvePoints: 480_000 }] },
    breakdown: true,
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

/** ノート数の上限を 1 つ超えるファイル。拒否されるまでの時間を測る（name はテストの名前と同じにする） */
const OVER_LIMIT: Case = {
  name: "最小形式 10 万 1 ノート（上限超え）",
  options: { parts: [{ notes: LIMITS.maxNotes + 1, spacing: 30 }], style: "minimal" },
};

interface Row {
  name: string;
  notes: number;
  mb: number;
  loadMs?: number;
  roundTripMs?: number;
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
const gc = () => (globalThis as { gc?: () => void }).gc?.();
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
  const row: Row = { name: c.name, notes, mb: round(bytes.byteLength / MB, 2), peakRssMb: 0 };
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

      const [roundTripMs] = timed(() => serializeVerified(loaded));
      row.roundTripMs = roundTripMs;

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

  it("最小形式 10 万 1 ノート（上限超え）", () => {
    const { bytes, row } = prepare(OVER_LIMIT);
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
  }, 600_000);

  afterAll(() => {
    const cell = (v: number | undefined) => (v === undefined ? "-" : String(v));
    const table = [
      "| ケース | ノート | サイズ(MB) | 読み込み(ms) | 往復検証(ms) | 編集ありの書き出し(ms) | ピッチ計算(ms) | 保持メモリ(MB) | 最大メモリ(MB) | 備考 |",
      "|---|--:|--:|--:|--:|--:|--:|--:|--:|---|",
      ...rows
        .map((r) =>
          [
            r.name,
            r.notes.toLocaleString("ja-JP"),
            r.mb,
            cell(r.loadMs),
            cell(r.roundTripMs),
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
