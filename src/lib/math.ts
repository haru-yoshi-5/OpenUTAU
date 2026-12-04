/** v を [lo, hi] の範囲に収める（v が NaN なら NaN のまま） */
export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
