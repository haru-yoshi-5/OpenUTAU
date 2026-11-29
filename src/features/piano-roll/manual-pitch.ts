import type { TimeAxis } from "../../lib/ustx/time-axis";
import type { PitchPoint } from "../../lib/ustx/types";

/** パート内 tick を、ノート先頭からのミリ秒へ変換する。 */
export function pointTime(
  axis: TimeAxis,
  partPosition: number,
  notePosition: number,
  tick: number,
): number {
  return Math.round(
    axis.tickToMs(partPosition + tick) - axis.tickToMs(partPosition + notePosition),
  );
}

/**
 * 「ピッチ点を追加」で最後に足す点の時刻（ノート先頭からの ms）。ノートの外や表示範囲の外に出しにくいよう、
 * 最後の点とノートの終わりの中間に置く。最後の点がすでにノートの終わり以降にある時は 100 ms 後ろに置く。
 * 点が無ければノートの先頭に置く
 */
export function appendedPointTime(points: readonly PitchPoint[], noteEndMs: number): number {
  const last = points.at(-1);
  if (!last) return 0;
  if (last.x >= noteEndMs) return last.x + 100;
  // 整数に丸めると最後の点と同じ位置（重なって選べない）やノートの外になる時は、丸めずに中間に置く
  const middle = (last.x + noteEndMs) / 2;
  const rounded = Math.round(middle);
  return rounded > last.x && rounded <= noteEndMs ? rounded : middle;
}

/** 隣接点を追い越さないように位置を制限する。 */
export function clampPointTime(points: readonly PitchPoint[], index: number, x: number): number {
  return Math.max(points[index - 1]?.x ?? -Infinity, Math.min(points[index + 1]?.x ?? Infinity, x));
}
