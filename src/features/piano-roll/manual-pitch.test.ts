import { describe, expect, it } from "vite-plus/test";
import { TimeAxis } from "../../lib/ustx/time-axis";
import { appendedPointTime, clampPointTime, pointTime } from "./manual-pitch";

describe("手動ピッチ点の座標", () => {
  const axis = new TimeAxis([
    { position: 0, bpm: 120 },
    { position: 480, bpm: 60 },
  ]);
  it("負の位置とテンポ変更をまたぐ位置をノート先頭からのミリ秒に変換する", () => {
    expect(pointTime(axis, 0, 480, 240)).toBe(-250);
    expect(pointTime(axis, 0, 240, 720)).toBe(750);
    expect(pointTime(axis, 240, 0, 480)).toBe(750);
  });
  it("前後の点を追い越さず、端の点は外側へ移動できる", () => {
    const points = [-50, 0, 100].map((x) => ({ x, y: 0, shape: "io" as const }));
    expect(clampPointTime(points, 1, -100)).toBe(-50);
    expect(clampPointTime(points, 1, 200)).toBe(100);
    expect(clampPointTime(points, 0, -200)).toBe(-200);
  });
  it("追加する点は、最後の点とノートの終わりの中間に置く", () => {
    const at = (...xs: number[]) => xs.map((x) => ({ x, y: 0, shape: "io" as const }));
    expect(appendedPointTime(at(-25, 25), 525)).toBe(275);
    // 点が無ければノートの先頭
    expect(appendedPointTime([], 500)).toBe(0);
    // 最後の点がノートの終わり以降なら、100 ms 後ろ
    expect(appendedPointTime(at(0, 600), 500)).toBe(700);
    // 丸めると最後の点に重なる時は、丸めずに中間に置く
    expect(appendedPointTime(at(37.3), 38)).toBe(38);
    expect(appendedPointTime(at(37.3), 37.6)).toBeCloseTo(37.45);
  });
});
