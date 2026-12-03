import { useMemo, useState } from "react";
import { toneName } from "../../lib/music";
import type { NoteEdit } from "../../lib/ustx/edits";
import type { Note, VoicePart } from "../../lib/ustx/load";
import { selectedNotesIn, useSelectionStore } from "../../stores/selection-store";
import { type BeforeAfter, describeNoteChange, vibratoLengthText } from "./note-change";

interface NoteTableProps {
  /** 編集差分を当てたパート */
  part: VoicePart;
  /** 読み込み時のパート（編集前の値を示すため） */
  originalPart: VoicePart;
  /** 編集差分のあるノート（Note.index → 差分） */
  editedNotes: ReadonlyMap<number, NoteEdit>;
  onToggleVibrato: (note: Note, enabled: boolean) => void;
}

/** 編集前 → 編集後。読み上げでは矢印ではなく言葉で伝える */
function BeforeAfterText({ value, format }: { value: BeforeAfter; format: (v: number) => string }) {
  return (
    <>
      <span aria-hidden="true">
        <span className="text-muted-foreground">{format(value.before)}</span> →{" "}
        {format(value.after)}
      </span>
      <span className="sr-only">
        編集前 {format(value.before)}、編集後 {format(value.after)}
      </span>
    </>
  );
}

/**
 * ピアノロールと同じ内容を表で示す（スクリーンリーダー・数値確認用）。
 * ノートの選択はピアノロールと連動し、ここからもキーボードで選べる。ビブラートのオン・オフも切り替えられる。
 */
export function NoteTable({ part, originalPart, editedNotes, onToggleVibrato }: NoteTableProps) {
  // 数万ノートのパートでも切り替えが重くならないよう、開いているときだけ行を描画する
  const [open, setOpen] = useState(false);
  const selected = useSelectionStore((s) => selectedNotesIn(s, part.index));
  const originalNotes = useMemo(
    () => new Map(originalPart.notes.map((n) => [n.index, n])),
    [originalPart],
  );

  return (
    <details className="rounded-lg border" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer px-3 py-2 text-sm font-medium">
        ノート一覧（{part.notes.length} 件
        {selected.size > 0 && (
          <span className="text-muted-foreground">、選択 {selected.size} 件</span>
        )}
        ）
      </summary>
      {open && (
        <div className="max-h-80 overflow-auto border-t">
          <table className="w-full text-sm">
            <caption className="sr-only">パート「{part.name}」のノート一覧</caption>
            <thead className="sticky top-0 bg-card text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-1.5 text-left font-medium">
                  選択
                </th>
                <th scope="col" className="px-3 py-1.5 text-left font-medium">
                  #
                </th>
                <th scope="col" className="px-3 py-1.5 text-left font-medium">
                  歌詞
                </th>
                <th scope="col" className="px-3 py-1.5 text-left font-medium">
                  音高
                </th>
                <th scope="col" className="px-3 py-1.5 text-right font-medium">
                  位置（tick）
                </th>
                <th scope="col" className="px-3 py-1.5 text-right font-medium">
                  長さ（tick）
                </th>
                <th scope="col" className="px-3 py-1.5 text-right font-medium">
                  ピッチ点
                </th>
                <th scope="col" className="px-3 py-1.5 text-left font-medium">
                  ビブラート
                </th>
                <th scope="col" className="px-3 py-1.5 text-left font-medium">
                  状態
                </th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {part.notes.map((note, i) => {
                const edit = editedNotes.get(note.index);
                const original = originalNotes.get(note.index);
                const change = edit && original ? describeNoteChange(original, note, edit) : null;
                const isSelected = selected.has(note.index);
                const vibratoOn = note.vibrato.length > 0;
                const label = `${i + 1} 番目のノート「${note.lyric}」`;
                return (
                  <tr
                    key={note.index}
                    className={`border-t ${isSelected ? "bg-warning/15" : change ? "bg-primary/5" : ""}`}
                  >
                    <td className="px-3 py-1">
                      <input
                        type="checkbox"
                        className="size-4"
                        checked={isSelected}
                        onChange={() =>
                          useSelectionStore.getState().select(part.index, [note.index], "toggle")
                        }
                        aria-label={`${label}を選択`}
                      />
                    </td>
                    <td className="px-3 py-1 text-muted-foreground">{i + 1}</td>
                    <td className="px-3 py-1">{note.lyric}</td>
                    <td className="px-3 py-1">{toneName(note.tone)}</td>
                    <td className="px-3 py-1 text-right">{note.position}</td>
                    <td className="px-3 py-1 text-right">{note.duration}</td>
                    <td className="px-3 py-1 text-right whitespace-nowrap">
                      {change?.pitchCount ? (
                        <BeforeAfterText value={change.pitchCount} format={String} />
                      ) : (
                        note.pitch.data.length
                      )}
                    </td>
                    <td className="px-3 py-1">
                      <label className="flex cursor-pointer items-center gap-1.5">
                        <input
                          type="checkbox"
                          className="size-4"
                          checked={vibratoOn}
                          onChange={(e) => onToggleVibrato(note, e.target.checked)}
                          aria-label={`${label}のビブラート`}
                        />
                        <span className="whitespace-nowrap">
                          {change?.vibratoLength ? (
                            <BeforeAfterText
                              value={change.vibratoLength}
                              format={vibratoLengthText}
                            />
                          ) : (
                            vibratoLengthText(note.vibrato.length)
                          )}
                        </span>
                      </label>
                    </td>
                    <td className="px-3 py-1 text-xs">
                      {change ? (
                        <span className="font-medium whitespace-nowrap text-primary">
                          編集済み（{change.items.join("・")}）
                        </span>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </details>
  );
}
