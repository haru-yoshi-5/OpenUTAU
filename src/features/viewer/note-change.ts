import type { NoteEdit } from "../../lib/ustx/edits";
import type { Note } from "../../lib/ustx/load";

/** 編集前後の値の組 */
export interface BeforeAfter {
  before: number;
  after: number;
}

/** ノート一覧で示す、1 つのノートの編集内容 */
export interface NoteChange {
  /** 編集した項目（表示順） */
  items: ("ピッチ" | "ビブラート")[];
  /** ピッチ点の数。数が変わったときだけ（同じ数のまま動かしただけなら null） */
  pitchCount: BeforeAfter | null;
  /** ビブラートの長さ（%）。長さが変わったときだけ（深さ・周期だけを変えたなら null） */
  vibratoLength: BeforeAfter | null;
}

/**
 * 読み込み時のノートと、編集を当てたノートを比べて、変わった内容をまとめる。
 * edit は元データと同じ項目を除いた差分（edit-store が pruneEdit で外している）。
 */
export function describeNoteChange(original: Note, current: Note, edit: NoteEdit): NoteChange {
  const items: NoteChange["items"] = [];
  if (edit.pitch) items.push("ピッチ");
  if (edit.vibrato) items.push("ビブラート");

  const pitchBefore = original.pitch.data.length;
  const pitchAfter = current.pitch.data.length;
  const vibratoBefore = original.vibrato.length;
  const vibratoAfter = current.vibrato.length;
  return {
    items,
    pitchCount:
      edit.pitch && pitchBefore !== pitchAfter ? { before: pitchBefore, after: pitchAfter } : null,
    vibratoLength:
      edit.vibrato && vibratoBefore !== vibratoAfter
        ? { before: vibratoBefore, after: vibratoAfter }
        : null,
  };
}

/** ビブラートの長さの表示（0 は「なし」） */
export const vibratoLengthText = (length: number) => (length > 0 ? `${length}%` : "なし");
