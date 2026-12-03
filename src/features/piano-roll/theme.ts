import { useSyncExternalStore } from "react";

/** Canvas は CSS 変数を参照できないため、ピアノロールの配色はここで持つ */
export interface RollTheme {
  background: string;
  blackKeyRow: string;
  grid: string;
  octaveLine: string;
  barLine: string;
  rulerBackground: string;
  rulerText: string;
  tempoText: string;
  whiteKey: string;
  blackKey: string;
  keyText: string;
  keyBorder: string;
  note: string;
  noteBorder: string;
  noteText: string;
  pitchLine: string;
  /** 選択中のノート */
  noteSelected: string;
  noteSelectedBorder: string;
  noteSelectedText: string;
  /** 小節範囲・矩形選択の塗り */
  selectionBand: string;
  /** 矩形選択の枠 */
  selectionStroke: string;
  /** ルーラー上の小節範囲 */
  selectionRuler: string;
  /** プリセットの候補のピッチカーブ（点線） */
  candidateLine: string;
  /** 読み込み時のピッチカーブ（今のカーブの下に太めに敷く半透明の線。重なる区間では縁取りに見える） */
  originalLine: string;
  /** 編集したノートの右上の目印 */
  editedMark: string;
}

const light: RollTheme = {
  background: "#fcfcfd",
  blackKeyRow: "#f1f3f7",
  grid: "#e6e9ef",
  octaveLine: "#c4cad6",
  barLine: "#aeb6c4",
  rulerBackground: "#ffffff",
  rulerText: "#64748b",
  tempoText: "#0f172a",
  whiteKey: "#ffffff",
  blackKey: "#334155",
  keyText: "#64748b",
  keyBorder: "#e2e8f0",
  note: "#bcd4f6",
  noteBorder: "#3b6fc4",
  noteText: "#172554",
  pitchLine: "#e0453a",
  noteSelected: "#f59e0b",
  noteSelectedBorder: "#b45309",
  noteSelectedText: "#1c1917",
  selectionBand: "rgba(245, 158, 11, 0.12)",
  selectionStroke: "#b45309",
  selectionRuler: "rgba(245, 158, 11, 0.35)",
  candidateLine: "#7c3aed",
  originalLine: "rgba(71, 85, 105, 0.5)",
  editedMark: "#0d9488",
};

const dark: RollTheme = {
  background: "#111827",
  blackKeyRow: "#0d1320",
  grid: "#1f2a3c",
  octaveLine: "#334155",
  barLine: "#475569",
  rulerBackground: "#111827",
  rulerText: "#94a3b8",
  tempoText: "#e2e8f0",
  whiteKey: "#cbd5e1",
  blackKey: "#1e293b",
  keyText: "#475569",
  keyBorder: "#94a3b8",
  note: "#2f4f86",
  noteBorder: "#8db4f0",
  noteText: "#eef4ff",
  pitchLine: "#ff8a70",
  noteSelected: "#fbbf24",
  noteSelectedBorder: "#fde68a",
  noteSelectedText: "#1c1917",
  selectionBand: "rgba(251, 191, 36, 0.14)",
  selectionStroke: "#fde68a",
  selectionRuler: "rgba(251, 191, 36, 0.35)",
  candidateLine: "#c4b5fd",
  originalLine: "rgba(203, 213, 225, 0.55)",
  editedMark: "#2dd4bf",
};

const QUERY = "(prefers-color-scheme: dark)";

function subscribe(onChange: () => void) {
  const media = window.matchMedia(QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

const isDark = () => window.matchMedia(QUERY).matches;

/** OS のダークモード設定に合わせた配色を返し、設定の変更にも追従する */
export function useRollTheme(): RollTheme {
  return useSyncExternalStore(subscribe, isDark, () => false) ? dark : light;
}
