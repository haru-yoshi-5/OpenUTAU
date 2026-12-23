/**
 * 計測・テスト用に、大きな USTX の文字列を作る。
 * 「openutau」は OpenUtau が保存するのと同じ書き方（1 ノート約 370 バイト）、
 * 「minimal」は 1 ノートを 1 行で書き、歌詞も省く最小の形（1 ノート約 47 バイト）。
 * ファイルサイズの上限より先にノート数の上限に届くかを確かめるため、両方を用意する。
 */

export interface GeneratedPart {
  /** ノートの数 */
  notes: number;
  /** ノートの開始位置の間隔（tick）。既定は 4 分音符（480） */
  spacing?: number;
  /** 1 ノートあたりのピッチ点の数（openutau 形式のみ。既定は 2） */
  pitchPoints?: number;
  /** PITD カーブの点の数（0 ならカーブを持たない） */
  curvePoints?: number;
  /**
   * カーブの書き方。「block」は OpenUtau と同じく 1 点 1 行（1 点約 24 バイト）。
   * 「dense」は `[0,0,…]` と詰めて書く（1 点 4 バイト）。同じサイズで YAML の値が最も多くなる、メモリの最悪ケース用
   */
  curveFormat?: "block" | "dense";
}

export interface GenerateOptions {
  parts: readonly GeneratedPart[];
  style?: "openutau" | "minimal";
  /** テンポの数（2 つ目からは 8 分音符ごとに置く。上限の 1 万個でも位置の上限に収まる間隔） */
  tempos?: number;
}

const LYRICS = ["あ", "い", "う", "え", "お", "か", "き", "く", "け", "こ"];
/** ノートの音高を、C4〜B4 の範囲で順に変える */
const toneAt = (i: number) => 60 + ((i * 5) % 12);
/** PITD カーブの点の間隔（tick）。OpenUtau は 5 tick ごとに点を置く */
const CURVE_STEP = 5;

export function generateUstx({ parts, style = "openutau", tempos = 1 }: GenerateOptions): string {
  const lines: string[] = [
    "name: 計測用",
    "comment: ''",
    "output_dir: Vocal",
    "cache_dir: UCache",
    "ustx_version: 0.10",
    "bpm: 120",
    "beat_per_bar: 4",
    "beat_unit: 4",
    "key: 0",
    "time_signatures:",
    "- bar_position: 0",
    "  beat_per_bar: 4",
    "  beat_unit: 4",
    "tempos:",
  ];
  for (let i = 0; i < tempos; i++) {
    lines.push(`- position: ${i * 240}`, `  bpm: ${i % 2 === 0 ? 120 : 100}`);
  }
  lines.push("tracks:");
  for (let t = 0; t < parts.length; t++) {
    lines.push(
      "- track_name: Vocal",
      "  track_color: Blue",
      "  mute: false",
      "  solo: false",
      "  volume: 0",
      "  pan: 0",
    );
  }
  lines.push("voice_parts:");
  parts.forEach((part, partIndex) => {
    const spacing = part.spacing ?? 480;
    // ピッチ点は -25 tick から 50 tick 間隔で置く（既定の 2 点なら -25 と 25）
    const pitchLines = Array.from(
      { length: part.pitchPoints ?? 2 },
      (_, k) => `      - {x: ${k * 50 - 25}, y: 0, shape: io}`,
    );
    lines.push(
      `- duration: ${part.notes * spacing}`,
      `  name: パート${partIndex + 1}`,
      "  comment: ''",
      `  track_no: ${partIndex}`,
      "  position: 0",
      part.notes === 0 ? "  notes: []" : "  notes:",
    );
    for (let i = 0; i < part.notes; i++) {
      const position = i * spacing;
      const lyric = LYRICS[i % LYRICS.length];
      if (style === "minimal") {
        // 歌詞も省く（読み込み時に既定の「a」になる）。10 万 1 ノートでもファイルサイズの上限に収めるため
        lines.push(`  - {position: ${position}, duration: ${spacing}, tone: ${toneAt(i)}}`);
        continue;
      }
      lines.push(
        `  - position: ${position}`,
        `    duration: ${spacing}`,
        `    tone: ${toneAt(i)}`,
        `    lyric: ${lyric}`,
        "    pitch:",
        "      data:",
        ...pitchLines,
        "      snap_first: true",
        // 一部のノートにだけビブラートを付け、ピッチ計算でビブラートの分も通るようにする
        `    vibrato: {length: ${i % 4 === 0 ? 50 : 0}, period: 175, depth: 25, in: 10, out: 10, shift: 0, drift: 0, vol_link: 0}`,
        "    tuning: 0",
        "    phoneme_expressions: []",
        "    phoneme_overrides: []",
      );
    }
    const curvePoints = part.curvePoints ?? 0;
    if (curvePoints === 0) {
      lines.push("  curves: []");
      return;
    }
    if (part.curveFormat === "dense") {
      const zeros = `[${Array(curvePoints).fill("0").join(",")}]`;
      lines.push("  curves:", `  - xs: ${zeros}`, `    ys: ${zeros}`, "    abbr: pitd");
      return;
    }
    lines.push("  curves:", "  - xs:");
    for (let i = 0; i < curvePoints; i++) lines.push(`    - ${i * CURVE_STEP}`);
    lines.push("    ys:");
    // -100〜100 cent の範囲でゆるやかに揺らす
    for (let i = 0; i < curvePoints; i++) lines.push(`    - ${Math.round(Math.sin(i / 20) * 100)}`);
    lines.push("    abbr: pitd");
  });
  lines.push("wave_parts: []", "");
  return lines.join("\n");
}
