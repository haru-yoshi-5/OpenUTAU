import { type Document, isMap, isSeq, type YAMLMap, YAMLSeq } from "yaml";
import { isDeepStrictEqual } from "./deep-equal";
import { assertExportable, assertRoundTrip, exportUnchanged, serializeDocument } from "./export";
import type { LoadedUstx, Note, Project } from "./load";
import { invalidEdit, normalizePitch, normalizeVibrato } from "./normalize";
import type { RawNote, Vibrato } from "./types";

/**
 * ノートへの編集差分。元の YAML 文書は書き換えず、書き出すときに複製した文書へ当てる。
 * Phase 2 で編集するのはピッチ点とビブラートだけ（位置・音高・歌詞は扱わない）。
 */
export interface NoteEdit {
  pitch?: RawNote["pitch"];
  vibrato?: Vibrato;
}

/** ノートを特定するキー。voice_parts と notes の、YAML 上の添字の組 */
export type NoteKey = `${number}:${number}`;

export type EditMap = ReadonlyMap<NoteKey, NoteEdit>;

export const noteKey = (partIndex: number, noteIndex: number): NoteKey =>
  `${partIndex}:${noteIndex}`;

export function parseNoteKey(key: NoteKey): { partIndex: number; noteIndex: number } {
  const [partIndex, noteIndex] = key.split(":").map(Number);
  return { partIndex, noteIndex };
}

export { DEFAULT_VIBRATO_LENGTH, normalizePitch, normalizeVibrato } from "./normalize";

export function normalizeEdit(edit: NoteEdit): NoteEdit {
  return {
    ...(edit.pitch && { pitch: normalizePitch(edit.pitch) }),
    ...(edit.vibrato && { vibrato: normalizeVibrato(edit.vibrato) }),
  };
}

/**
 * ピッチ点が元データと同じかを比べる。点の並び順も比べる。
 * OpenUtau は保存された順序のまま補間し、先頭の点を前のノートに接続するため、
 * 並べ替えただけでも曲線が変わる（差分として書き出す必要がある）
 */
function samePitch(a: RawNote["pitch"], original: RawNote["pitch"]): boolean {
  return isDeepStrictEqual(comparablePitch(a), comparablePitch(original)) === null;
}

/**
 * 比べる項目（x・y・shape と snap_first）だけを写す。-0 は 0 と同じ値とみなす（normalizePitch と同じ）。
 * 自動接続中（snap_first）は、保存順の先頭の点の高さが前のノートとの音高差に置き換わり、保存した y は
 * 曲線に影響しないため比べない（自動接続を外して付け直しただけの編集を、差分にしないため）
 */
const comparablePitch = (pitch: RawNote["pitch"]): RawNote["pitch"] => ({
  data: pitch.data.map(({ x, y, shape }, i) => ({
    x: x + 0,
    y: pitch.snap_first && i === 0 ? 0 : y + 0,
    shape,
  })),
  snap_first: pitch.snap_first,
});

/**
 * 差分を正規化し、元データと同じ値の項目を外す。何も残らなければ undefined（＝元データのまま）を返す。
 * 元データのビブラートは読み込み時に OpenUtau と同じ解釈へそろえてあるので、そのまま比べられる。
 */
export function pruneEdit(
  original: Pick<RawNote, "pitch" | "vibrato">,
  edit: NoteEdit,
): NoteEdit | undefined {
  // 元データとまったく同じ（並び順も同じ）ピッチは、正規化で並べ替える前に外す。
  // 時間順に並んでいないノートで、何も変えていないのに並べ替えた曲線が差分にならないようにする
  const next = normalizeEdit(
    edit.pitch && samePitch(edit.pitch, original.pitch) ? { vibrato: edit.vibrato } : edit,
  );
  if (next.pitch && samePitch(next.pitch, original.pitch)) delete next.pitch;
  if (next.vibrato && isDeepStrictEqual(next.vibrato, original.vibrato) === null) {
    delete next.vibrato;
  }
  return next.pitch || next.vibrato ? next : undefined;
}

/**
 * 表示用のプロジェクトに差分を当てる。
 * 変更の無いパート・ノートは同じオブジェクトを返し、メモ化を効かせる。
 */
export function applyEditsToProject(project: Project, edits: EditMap): Project {
  if (edits.size === 0) return project;
  let changed = false;
  const voiceParts = project.voiceParts.map((part) => {
    let partChanged = false;
    const notes = part.notes.map((note): Note => {
      const edit = edits.get(noteKey(part.index, note.index));
      if (!edit) return note;
      partChanged = true;
      return {
        ...note,
        ...(edit.pitch && { pitch: edit.pitch }),
        ...(edit.vibrato && { vibrato: edit.vibrato }),
      };
    });
    if (!partChanged) return part;
    changed = true;
    return { ...part, notes };
  });
  return changed ? { ...project, voiceParts } : project;
}

interface PatchedNote {
  seq: YAMLSeq;
  index: number;
  original: YAMLMap;
  patched: YAMLMap;
}

/** 1 つのノートの複製に差分を当てる。OpenUtau と同じく、ピッチ点とビブラートはフロー形式で書く */
function patchNoteMap(doc: Document, original: YAMLMap, edit: NoteEdit): YAMLMap {
  // YAMLMap.clone() の型定義は親クラスの Collection だが、実体は YAMLMap
  const note = original.clone() as YAMLMap;
  if (edit.pitch) {
    // シーケンス自体はブロック形式、各点は「{x: -25, y: 0, shape: io}」のフロー形式にする
    const data = new YAMLSeq();
    data.items = edit.pitch.data.map((point) => doc.createNode(point, { flow: true }));
    const pitchNode = note.get("pitch", true);
    if (isMap(pitchNode)) {
      pitchNode.set("data", data);
      pitchNode.set("snap_first", edit.pitch.snap_first);
    } else {
      note.set("pitch", doc.createNode({ data, snap_first: edit.pitch.snap_first }));
    }
  }
  if (edit.vibrato) {
    const vibratoNode = note.get("vibrato", true);
    if (isMap(vibratoNode)) {
      // 既存のノードの値だけを差し替え、キーの順序と書式（フロー形式）を保つ
      for (const [name, value] of Object.entries(edit.vibrato)) vibratoNode.set(name, value);
    } else {
      note.set("vibrato", doc.createNode(edit.vibrato, { flow: true }));
    }
  }
  return note;
}

/**
 * 編集対象のノートだけを複製して差し替える準備をする。
 * 文書全体（doc.clone）を複製すると大規模 USTX で数秒・数百 MB 消費するため、
 * 変更のあるノートだけを複製し、シリアライズ後に元のノードへ戻す。
 */
function preparePatchedNotes(doc: Document, edits: EditMap): PatchedNote[] {
  const patches: PatchedNote[] = [];
  for (const [key, edit] of edits) {
    const { partIndex, noteIndex } = parseNoteKey(key);
    const notesSeq = doc.getIn(["voice_parts", partIndex, "notes"], true);
    const noteNode = isSeq(notesSeq) ? notesSeq.items[noteIndex] : undefined;
    if (!isSeq(notesSeq) || !isMap(noteNode)) {
      invalidEdit("編集対象のノートが見つかりません。", key);
    }
    patches.push({
      seq: notesSeq,
      index: noteIndex,
      original: noteNode,
      patched: patchNoteMap(doc, noteNode, edit),
    });
  }
  return patches;
}

/** 編集対象のノートだけを一時的に差し替えて処理を実行し、完了後（例外時も含む）に必ず元へ戻す */
function withPatchedNotes<T>(patches: readonly PatchedNote[], fn: () => T): T {
  for (const p of patches) p.seq.items[p.index] = p.patched;
  try {
    return fn();
  } finally {
    for (const p of patches) p.seq.items[p.index] = p.original;
  }
}

/**
 * 再読み込み後に一致すべきデータ（元データに差分を当てたもの）を作る。
 * data は doc.toJS() が返した新しいオブジェクトを想定し、大規模 USTX でのメモリ浪費を避けるため
 * structuredClone は行わずに該当ノートだけを差し替える。
 */
function applyEditsToData(data: unknown, edits: EditMap): unknown {
  const root = data as {
    voice_parts: { notes: Record<string, unknown>[] }[];
  };
  for (const [key, edit] of edits) {
    const { partIndex, noteIndex } = parseNoteKey(key);
    const note = root.voice_parts[partIndex].notes[noteIndex];
    if (edit.pitch) {
      const pitch = (note.pitch ?? {}) as Record<string, unknown>;
      note.pitch = { ...pitch, data: edit.pitch.data, snap_first: edit.pitch.snap_first };
    }
    if (edit.vibrato) {
      note.vibrato = { ...(note.vibrato as Record<string, unknown>), ...edit.vibrato };
    }
  }
  return root;
}

/** 元ファイルを上書きしないよう、編集版には接尾辞を付ける（例：song.ustx → song_edited.ustx） */
export function editedFileName(fileName: string): string {
  const base = fileName.replace(/\.ustx$/i, "");
  return `${base}_edited.ustx`;
}

/**
 * 差分を当てた USTX を書き出す。差分が無ければ読み込んだバイト列をそのまま返す。
 * 書き出し結果は読み込み直して検証し、期待どおりでなければ出力を止める。
 */
export function exportEdited(loaded: LoadedUstx, edits: EditMap): Uint8Array {
  if (edits.size === 0) return exportUnchanged(loaded);
  assertExportable(loaded);
  const normalized = new Map([...edits].map(([key, edit]) => [key, normalizeEdit(edit)]));
  const patches = preparePatchedNotes(loaded.doc, normalized);
  const bytes = withPatchedNotes(patches, () => serializeDocument(loaded));
  const expected = applyEditsToData(loaded.doc.toJS({ maxAliasCount: 0 }), normalized);
  assertRoundTrip({ data: expected, versionRaw: loaded.project.version.raw }, bytes);
  return bytes;
}

/**
 * 変更の一覧を差分に重ねた新しい Map を返す（元の Map は変えない）。
 * side の値が undefined の変更は、そのノートの差分を消して元データに戻す
 */
export function withChanges<S extends "before" | "after">(
  edits: EditMap,
  changes: readonly ({ key: NoteKey } & { [K in S]?: NoteEdit })[],
  side: S,
): EditMap {
  const next = new Map(edits);
  for (const change of changes) {
    const value = change[side];
    if (value) next.set(change.key, value);
    else next.delete(change.key);
  }
  return next;
}
