import { describe, expect, it } from "vite-plus/test";
import type { Note, VoicePart } from "./load";
import {
  effectivePitchPoints,
  evaluateVibrato,
  interpolateShape,
  PITCH_INTERVAL,
  renderPartPitch,
  sampleCurve,
} from "./pitch";
import { TimeAxis } from "./time-axis";
import { vibratoSchema } from "./types";

/** ノートがある前提でピッチを計算する（null なら失敗させる） */
function render(p: VoicePart, axis: TimeAxis) {
  const curve = renderPartPitch(p, axis);
  if (!curve) throw new Error("ピッチカーブが生成されませんでした");
  return curve;
}

const noVibrato = vibratoSchema.parse({});

function note(position: number, duration: number, tone: number, extra: Partial<Note> = {}): Note {
  return {
    index: 0,
    position,
    duration,
    tone,
    lyric: "a",
    tuning: 0,
    pitch: { data: [], snap_first: true },
    vibrato: noVibrato,
    ...extra,
  };
}

function part(notes: Note[], extra: Partial<VoicePart> = {}): VoicePart {
  return {
    index: 0,
    name: "p",
    trackNo: 0,
    position: 0,
    duration: 1920,
    notes,
    curves: [],
    ...extra,
  };
}

const sampleAt = (curve: NonNullable<ReturnType<typeof renderPartPitch>>, tick: number) =>
  curve.cents[(tick - curve.startTick) / PITCH_INTERVAL];

describe("TimeAxis", () => {
  it("120BPM では 1 tick = 60000/(120*480) ms", () => {
    const axis = new TimeAxis([{ position: 0, bpm: 120 }]);
    expect(axis.tickToMs(480)).toBeCloseTo(500);
    expect(axis.msToTick(500)).toBeCloseTo(480);
  });

  it("テンポ変更をまたいで変換できる", () => {
    const axis = new TimeAxis([
      { position: 0, bpm: 120 },
      { position: 1920, bpm: 60 },
    ]);
    expect(axis.tickToMs(1920)).toBeCloseTo(2000);
    expect(axis.tickToMs(2400)).toBeCloseTo(3000);
    expect(axis.msToTick(3000)).toBeCloseTo(2400);
  });
});

describe("補間・ビブラート・カーブ", () => {
  it("各形状の中点", () => {
    expect(interpolateShape(0, 10, 0, 100, 5, "io")).toBeCloseTo(50);
    expect(interpolateShape(0, 10, 0, 100, 5, "l")).toBeCloseTo(50);
    expect(interpolateShape(0, 10, 0, 100, 5, "i")).toBeCloseTo(100 * (1 - Math.cos(Math.PI / 4)));
    expect(interpolateShape(0, 10, 0, 100, 5, "o")).toBeCloseTo(100 * Math.sin(Math.PI / 4));
    expect(interpolateShape(3, 3, 0, 100, 3, "io")).toBe(100);
  });

  it("ビブラートは開始前 0、フェードイン後は深さどおりに振れる", () => {
    const v = {
      ...noVibrato,
      length: 50,
      depth: 40,
      in: 0,
      out: 0,
      period: 100,
    };
    expect(evaluateVibrato(v, 0.25, 0.1)).toBe(0);
    expect(evaluateVibrato(v, 0.525, 0.1)).toBeCloseTo(40);
  });

  it("カーブは線形補間し、範囲外は 0", () => {
    const c = { abbr: "pitd", xs: [0, 10], ys: [0, 100] };
    expect(sampleCurve(c, 5)).toBe(50);
    expect(sampleCurve(c, 10)).toBe(100);
    expect(sampleCurve(c, 20)).toBe(0);
  });

  it("snap_first は隣接する直前ノートとの音高差に置き換わる", () => {
    const prev = note(0, 480, 60);
    const cur = note(480, 480, 62, {
      pitch: { data: [{ x: -25, y: 5, shape: "io" }], snap_first: true },
    });
    expect(effectivePitchPoints(cur, prev)[0].y).toBe(-20);
    const apart = note(600, 480, 62, cur);
    expect(effectivePitchPoints({ ...apart, position: 600 }, prev)[0].y).toBe(0);
  });
});

describe("renderPartPitch", () => {
  const axis = new TimeAxis([{ position: 0, bpm: 120 }]);

  it("ピッチ点の無いノートは音高そのまま", () => {
    const c = render(part([note(0, 480, 60)]), axis);
    expect(sampleAt(c, 240)).toBe(6000);
  });

  it("隣接ノート間をピッチ点で滑らかに遷移する", () => {
    const pts = {
      data: [
        { x: -25, y: 0, shape: "io" as const },
        { x: 25, y: 0, shape: "io" as const },
      ],
      snap_first: true,
    };
    const c = render(
      part([note(0, 480, 60, { pitch: pts }), note(480, 480, 62, { pitch: pts })]),
      axis,
    );
    // 境界（25ms = 24tick 手前〜後）の中央で中間の音高になる
    expect(sampleAt(c, 480)).toBeCloseTo(6100, 0);
    expect(sampleAt(c, 400)).toBe(6000);
    expect(sampleAt(c, 600)).toBe(6200);
  });

  it("休符区間は NaN（表示しない）", () => {
    const c = render(part([note(0, 240, 60), note(960, 240, 64)]), axis);
    expect(Number.isNaN(sampleAt(c, 600))).toBe(true);
    expect(sampleAt(c, 1000)).toBe(6400);
  });

  it("PITD を加算する", () => {
    const c = render(
      part([note(0, 480, 60)], {
        curves: [{ abbr: "pitd", xs: [0, 480], ys: [50, 50] }],
      }),
      axis,
    );
    expect(sampleAt(c, 240)).toBe(6050);
  });

  it("ビブラートを反映する", () => {
    const v = {
      ...noVibrato,
      length: 100,
      depth: 50,
      in: 0,
      out: 0,
      period: 100,
    };
    const c = render(part([note(0, 960, 60, { vibrato: v })]), axis);
    const values = Array.from(c.cents).filter((x) => !Number.isNaN(x));
    expect(Math.max(...values)).toBeGreaterThan(6045);
    expect(Math.min(...values)).toBeLessThan(5955);
  });

  it("先頭ノートの点が時間順でなくても、最も早い点から計算を始める", () => {
    const pitch = (data: { x: number; y: number }[]) => ({
      data: data.map((p) => ({ ...p, shape: "io" as const })),
      snap_first: false,
    });
    const at = (data: { x: number; y: number }[]) =>
      render(part([note(960, 480, 60, { pitch: pitch(data) })], { position: 4800 }), axis);
    const sorted = at([
      { x: -1000, y: 0 },
      { x: 0, y: 0 },
    ]);
    const unsorted = at([
      { x: 0, y: 0 },
      { x: -1000, y: 0 },
    ]);
    expect(unsorted.startTick).toBe(sorted.startTick);
    expect(unsorted.startTick).toBeLessThanOrEqual(0);
  });

  it("最後のノートの終わりより後ろの点は、どれほど遠くても計算範囲を広げない", () => {
    const pitch = {
      data: [
        { x: 0, y: 0, shape: "io" as const },
        { x: 1e10, y: 20, shape: "io" as const },
      ],
      snap_first: false,
    };
    const c = render(part([note(0, 480, 60, { pitch })]), axis);
    expect(c.startTick + (c.cents.length - 1) * PITCH_INTERVAL).toBe(480);
  });

  it("後のノートの点が先頭ノートより前にあっても、その区間に先頭ノートのずれを重ねない", () => {
    const pitch = (data: { x: number; y: number }[]) => ({
      data: data.map((p) => ({ ...p, shape: "io" as const })),
      snap_first: false,
    });
    // 先頭ノート A（先頭点のずれ y）と、点を A より 2000 ms 前へ動かした B
    const at = (y: number) =>
      render(
        part(
          [
            note(0, 480, 60, {
              pitch: pitch([
                { x: 0, y },
                { x: 500, y },
              ]),
            }),
            note(480, 480, 62, {
              pitch: pitch([
                { x: -2000, y: 0 },
                { x: 0, y: 0 },
              ]),
            }),
          ],
          { position: 4800 },
        ),
        axis,
      );
    // A より十分前（B の点の区間）では、A の先頭点のずれに左右されない
    expect(sampleAt(at(20), -1000)).toBe(sampleAt(at(0), -1000));
    // A の手前（LEADING_TICKS 以内）には、これまでどおり A の先頭点のずれが伸びる
    expect(sampleAt(at(20), -60)).toBeGreaterThan(sampleAt(at(0), -60));
  });

  it("後のノートの点が先頭ノートより前にあっても、その点から計算を始める", () => {
    const far = {
      data: [{ x: -2000, y: 0, shape: "io" as const }],
      snap_first: false,
    };
    const c = render(
      part([note(1920, 480, 60), note(2400, 480, 62, { pitch: far })], { position: 9600 }),
      axis,
    );
    // 2 つ目のノート（2400 tick）から 2000 ms（1920 tick）前 = 480 tick の点も計算範囲に入る
    expect(c.startTick).toBeLessThanOrEqual(480);
  });

  it("ノートが無ければ null", () => {
    expect(renderPartPitch(part([]), axis)).toBeNull();
  });
});
