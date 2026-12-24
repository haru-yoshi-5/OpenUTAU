import { Download, Info, Loader2, ShieldAlert } from "lucide-react";
import { useState } from "react";
import { Button } from "../../components/ui/button";
import { downloadBytes } from "../../lib/download";
import { type EditMap, editedFileName } from "../../lib/ustx/edits";
import { exportUnchanged } from "../../lib/ustx/export";
import type { LoadedUstx } from "../../lib/ustx/load";
import { useEditStore } from "../../stores/edit-store";
import { downloadEdited, exportErrorMessage } from "./export-actions";

interface ExportPanelProps {
  loaded: LoadedUstx;
}

export function ExportPanel({ loaded }: ExportPanelProps) {
  const edits = useEditStore((s) => s.edits);
  // エラーは、そのとき書き出そうとした編集の状態と組で持つ。編集や Undo で状態が変わったら表示しない
  const [failure, setFailure] = useState<{ message: string; edits: EditMap } | null>(null);
  const error = failure?.edits === edits ? failure.message : null;
  const hasEdits = edits.size > 0;
  const [busy, setBusy] = useState(false);

  const download = (mode: "edited" | "original") => {
    if (busy) return;
    setFailure(null);
    setBusy(true);
    // 書き出しは同期的で、大きなファイルでは数秒かかる。先に「書き出しています…」を描いてから始める
    requestAnimationFrame(() =>
      setTimeout(() => {
        try {
          if (mode === "edited") downloadEdited(loaded, edits);
          else downloadBytes(exportUnchanged(loaded), loaded.fileName);
        } catch (e) {
          setFailure({ message: exportErrorMessage(e), edits });
        } finally {
          setBusy(false);
        }
      }, 0),
    );
  };
  const icon = busy ? <Loader2 aria-hidden className="animate-spin" /> : <Download aria-hidden />;

  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <p className="flex items-start gap-2 text-sm">
        {loaded.exportable ? (
          <>
            {/* まだ検証していないため、合格を表す緑のチェックではなく案内のアイコンにする */}
            <Info aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <span>
              互換性チェック：編集版の書き出し時に、元データと一致するかを検証します（未対応フィールドも保持）。
            </span>
          </>
        ) : (
          <>
            <ShieldAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
            <span>互換性チェック：この形式は書き出し対象外です。</span>
          </>
        )}
      </p>
      <div className="flex flex-col items-start gap-1 sm:items-end">
        <div className="flex flex-wrap gap-2 sm:justify-end">
          {hasEdits && (
            <Button onClick={() => download("edited")} disabled={!loaded.exportable || busy}>
              {icon}
              編集を反映して書き出す
            </Button>
          )}
          <Button
            variant="outline"
            onClick={() => download("original")}
            disabled={!loaded.exportable || busy}
          >
            {icon}
            {hasEdits ? "元のまま書き出す" : "USTX を書き出す（無変更）"}
          </Button>
        </div>
        {busy && <output className="text-xs text-muted-foreground">書き出しています…</output>}
        {hasEdits && (
          <p className="text-xs text-muted-foreground">
            編集版は「{editedFileName(loaded.fileName)}」として保存します。
          </p>
        )}
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
