import { Minus, Plus } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useLayoutEffect, useMemo, useRef } from "react";
import { Group, Layer, Line, Rect, Stage, Text } from "react-konva";
import { useShallow } from "zustand/react/shallow";
import { Button } from "../../components/ui/button";
import { isBlackKey, toneName } from "../../lib/music";
import type { Bar } from "../../lib/ustx/bars";
import type { VoicePart } from "../../lib/ustx/load";
import type { PitchCurve } from "../../lib/ustx/pitch";
import type { Tempo } from "../../lib/ustx/types";
import { selectedNotesIn, useSelectionStore } from "../../stores/selection-store";
import { useViewStore, wheelZoomFactor, ZOOM } from "../../stores/view-store";
import {
  type Camera,
  contentBoundsOf,
  drawingOrigin,
  focusYOf,
  gridLines,
  KEY_WIDTH,
  pitchPolylines,
  ROW_HEIGHT,
  RULER_HEIGHT,
  tickToX,
  toneToY,
  visibleNotes,
  visibleToneRange,
} from "./geometry";
import { useRollTheme } from "./theme";
import { useRollGestures } from "./use-roll-gestures";
import { useManualPitch } from "./use-manual-pitch";

const FONT = 'system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Noto Sans JP", sans-serif';
const NO_EDITS: ReadonlyMap<number, unknown> = new Map();
/** 編集済みの目印（ノートの右上の三角形）の一辺の最大 px */
const EDITED_MARK_SIZE = 9;
/** ホイールの deltaMode が行単位のときの 1 行あたりの px */
const LINE_PX = 16;

interface PianoRollProps {
  part: VoicePart;
  /** プロジェクト全体の小節（絶対 tick） */
  bars: readonly Bar[];
  tempos: readonly Tempo[];
  pitch: PitchCurve | null;
  /**
   * プリセットの候補。ranges（パート先頭からの tick）の区間だけ、ピッチカーブを今のカーブに
   * 点線で重ねる（無ければ null）
   */
  candidate?: { pitch: PitchCurve; ranges: readonly { from: number; to: number }[] } | null;
  /** 読み込み時のピッチカーブ。比較を表示している間だけ渡す（無ければ null） */
  originalPitch?: PitchCurve | null;
  /**
   * 編集差分のあるノート（Note.index をキーにした Map）。右上に目印を付ける。
   * 1 つも無いときは、比較しても線が重なるだけであることを伝える
   */
  editedNotes?: ReadonlyMap<number, unknown>;
  /**
   * これが変わったときだけ、表示位置を先頭に戻す（パートの切り替え・ファイルの読み込み）。
   * 編集で part や pitch が変わっても、表示位置は保つ
   */
  resetKey: unknown;
}

export function PianoRoll({
  part,
  bars,
  tempos,
  pitch,
  candidate = null,
  originalPitch = null,
  editedNotes = NO_EDITS,
  resetKey,
}: PianoRollProps) {
  const containerRef = useRef<HTMLElement>(null);
  const helpId = useId();
  const originalHintId = useId();
  const theme = useRollTheme();
  const { pxPerTick, scrollTick, scrollY, showPitch, showOriginalPitch, viewport } = useViewStore(
    useShallow((s) => ({
      pxPerTick: s.pxPerTick,
      scrollTick: s.scrollTick,
      scrollY: s.scrollY,
      showPitch: s.showPitch,
      showOriginalPitch: s.showOriginalPitch,
      viewport: s.viewport,
    })),
  );
  const {
    setViewport,
    resetContent,
    setContent,
    zoomBy,
    scrollBy,
    setShowPitch,
    setShowOriginalPitch,
  } = useViewStore.getState();

  // 描画領域の大きさを、コンテナの大きさに追従させる
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const apply = (width: number, height: number) =>
      setViewport({
        width: Math.max(0, Math.floor(width) - KEY_WIDTH),
        height: Math.max(0, Math.floor(height) - RULER_HEIGHT),
      });
    apply(el.clientWidth, el.clientHeight);
    const observer = new ResizeObserver(([entry]) => {
      apply(entry.contentRect.width, entry.contentRect.height);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [setViewport]);

  // パートを切り替えたら先頭へ戻り、ノートが集まる音域を縦方向の中央に置く。
  // 編集のたびに戻らないよう、resetKey が変わったときだけ実行する
  const resetKeyRef = useRef<unknown>(undefined);
  useLayoutEffect(() => {
    const bounds = contentBoundsOf(part, pitch);
    if (resetKeyRef.current !== resetKey) {
      resetKeyRef.current = resetKey;
      resetContent(bounds, focusYOf(part.notes));
    } else {
      // 編集でピッチの助走などが変わったときは、表示位置を保ったまま範囲だけを更新する
      setContent(bounds);
    }
  }, [part, pitch, resetKey, resetContent, setContent]);

  // ホイール：スクロール。Ctrl / ⌘ を押しながらで拡大・縮小（ページのスクロールを止めるため passive: false）
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      // 行単位・ページ単位の deltaY を px に換算する（ページ単位は描画領域 1 画面分）
      const unit =
        e.deltaMode === WheelEvent.DOM_DELTA_LINE
          ? LINE_PX
          : e.deltaMode === WheelEvent.DOM_DELTA_PAGE
            ? el.clientHeight
            : 1;
      if (e.ctrlKey || e.metaKey) {
        const anchorX = e.clientX - drawingOrigin(el).left - KEY_WIDTH;
        zoomBy(wheelZoomFactor(e.deltaY * unit), Math.max(0, anchorX));
      } else if (e.shiftKey) {
        scrollBy((e.deltaY || e.deltaX) * unit, 0);
      } else {
        scrollBy(e.deltaX * unit, e.deltaY * unit);
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomBy, scrollBy]);

  const onKeyDown = (e: KeyboardEvent) => {
    // 全選択（Ctrl / ⌘ + A）と選択の解除（Esc）
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
      e.preventDefault();
      useSelectionStore.getState().select(
        part.index,
        part.notes.map((n) => n.index),
        "replace",
      );
      return;
    }
    if (e.key === "Escape") {
      useSelectionStore.getState().clear();
      return;
    }
    // Space は表示の移動に使うため、ページのスクロールを止める
    if (e.key === " ") {
      e.preventDefault();
      return;
    }
    const actions: Record<string, () => void> = {
      ArrowLeft: () => scrollBy(-80, 0),
      ArrowRight: () => scrollBy(80, 0),
      ArrowUp: () => scrollBy(0, -ROW_HEIGHT * 3),
      ArrowDown: () => scrollBy(0, ROW_HEIGHT * 3),
      "+": () => zoomBy(ZOOM.step),
      "=": () => zoomBy(ZOOM.step),
      "-": () => zoomBy(1 / ZOOM.step),
      Home: () => scrollBy(-Number.MAX_SAFE_INTEGER, 0),
      End: () => scrollBy(Number.MAX_SAFE_INTEGER, 0),
    };
    const action = actions[e.key];
    if (!action) return;
    e.preventDefault();
    action();
  };

  const cam: Camera = { pxPerTick, scrollTick, scrollY };
  const { width, height } = viewport;
  const fromTick = scrollTick;
  const toTick = scrollTick + width / pxPerTick;

  const maxDuration = useMemo(
    () => part.notes.reduce((max, n) => Math.max(max, n.duration), 0),
    [part.notes],
  );
  const selected = useSelectionStore((s) => selectedNotesIn(s, part.index));
  const barRange = useSelectionStore((s) => (s.partIndex === part.index ? s.barRange : null));
  const { marquee, panMode, handlers } = useRollGestures({
    containerRef,
    part,
    bars,
    maxDuration,
    cam,
    scrollBy,
  });
  const manual = useManualPitch(part, tempos, cam, selected, panMode, showPitch, viewport);
  const toneRange = visibleToneRange(cam, height);
  const tones = Array.from(
    { length: Math.max(0, toneRange.high - toneRange.low + 1) },
    (_, i) => toneRange.high - i,
  );
  const lines = gridLines(bars, part.position, fromTick, toTick);
  const notes = visibleNotes(part.notes, maxDuration, fromTick, toTick);
  const shownPitch = manual.previewPitch ?? pitch;
  const pitchLines =
    showPitch && shownPitch ? pitchPolylines(shownPitch, cam, fromTick, toTick) : [];
  // 読み込み時のカーブは今のカーブの下に太めに敷く。編集していない区間は今のカーブの縁取りとして
  // 重なり、変わった区間だけが外にはみ出して見える（ポルタメントなどはノートの外にも及ぶため、区間で絞らない）
  const originalLines =
    showPitch && originalPitch ? pitchPolylines(originalPitch, cam, fromTick, toTick) : [];
  // 候補は見比べるためのものなので、「ピッチカーブを表示」がオフでも描く
  const candidateLines = candidate
    ? candidate.ranges
        .filter((r) => r.to > fromTick && r.from < toTick)
        .flatMap((r) =>
          pitchPolylines(candidate.pitch, cam, Math.max(r.from, fromTick), Math.min(r.to, toTick)),
        )
    : [];
  const tempoMarks = tempos
    .map((t) => ({ ...t, rel: t.position - part.position }))
    .filter((t) => t.rel >= fromTick - 2000 && t.rel <= toTick);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <fieldset className="flex items-center gap-1">
          <legend className="sr-only">横方向の拡大・縮小</legend>
          <Button
            variant="outline"
            size="icon"
            onClick={() => zoomBy(1 / ZOOM.step)}
            disabled={pxPerTick <= ZOOM.min}
            aria-label="縮小"
          >
            <Minus aria-hidden />
          </Button>
          <output className="w-14 text-center text-xs text-muted-foreground tabular-nums">
            {Math.round((pxPerTick / ZOOM.default) * 100)}%
          </output>
          <Button
            variant="outline"
            size="icon"
            onClick={() => zoomBy(ZOOM.step)}
            disabled={pxPerTick >= ZOOM.max}
            aria-label="拡大"
          >
            <Plus aria-hidden />
          </Button>
        </fieldset>
        <label className="flex cursor-pointer items-center gap-1.5 text-sm">
          <input
            type="checkbox"
            className="size-4"
            style={{ accentColor: theme.pitchLine }}
            checked={showPitch}
            onChange={(e) => setShowPitch(e.target.checked)}
          />
          ピッチカーブを表示
        </label>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <label
            className={`flex items-center gap-1.5 text-sm ${
              showPitch ? "cursor-pointer" : "cursor-not-allowed text-muted-foreground"
            }`}
          >
            <input
              type="checkbox"
              className="size-4"
              checked={showOriginalPitch}
              disabled={!showPitch}
              aria-describedby={originalHintId}
              onChange={(e) => setShowOriginalPitch(e.target.checked)}
            />
            読み込み時のカーブを重ねる
          </label>
          <p id={originalHintId} className="text-xs text-muted-foreground">
            {!showPitch
              ? "比べるには「ピッチカーブを表示」をオンにしてください。"
              : showOriginalPitch && editedNotes.size === 0
                ? "このパートはまだ編集していないため、2 本のカーブは重なっています。"
                : ""}
          </p>
        </div>
        <ul className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground sm:ml-auto">
          <li className="flex items-center gap-1">
            <span
              aria-hidden="true"
              className="inline-block h-2.5 w-4 rounded-sm border"
              style={{ background: theme.note, borderColor: theme.noteBorder }}
            />
            ノート
          </li>
          <li className="flex items-center gap-1">
            <span
              aria-hidden="true"
              className="inline-block h-0.5 w-4"
              style={{ background: theme.pitchLine }}
            />
            ピッチ（OpenUtau の計算を近似）
          </li>
          {editedNotes.size > 0 && (
            <li className="flex items-center gap-1">
              <span
                aria-hidden="true"
                className="inline-block size-2.5"
                style={{
                  background: theme.editedMark,
                  clipPath: "polygon(0 0, 100% 0, 100% 100%)",
                }}
              />
              編集済み
            </li>
          )}
          {showPitch && originalPitch && (
            <li className="flex items-center gap-1">
              <span
                aria-hidden="true"
                className="inline-block h-1 w-4 rounded-full"
                style={{ background: theme.originalLine }}
              />
              読み込み時
            </li>
          )}
          {candidate && (
            <li className="flex items-center gap-1">
              <span
                aria-hidden="true"
                className="inline-block h-0 w-4 border-t-2 border-dashed"
                style={{ borderColor: theme.candidateLine }}
              />
              プリセットの候補
            </li>
          )}
        </ul>
      </div>

      {/* キーボードとポインタで操作する独自のウィジェットのため application ロールを使う */}
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- 矢印キー・ドラッグでの移動に必要 */}
      <section
        ref={containerRef}
        role="application"
        aria-roledescription="ピアノロール"
        aria-label={`パート「${part.name}」、ノート ${part.notes.length} 個、選択 ${selected.size} 個${
          editedNotes.size > 0 ? `、編集済み ${editedNotes.size} 個` : ""
        }`}
        aria-describedby={helpId}
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- キーボードで操作できるようフォーカスを受け取る
        tabIndex={0}
        onKeyDown={onKeyDown}
        {...handlers}
        // 中ボタンのドラッグで表示を移動するとき、ブラウザの自動スクロールを出さない
        onAuxClick={(e) => e.preventDefault()}
        className={`relative h-[60vh] min-h-72 touch-none overflow-hidden rounded-lg border select-none ${
          panMode ? "cursor-grab active:cursor-grabbing" : "cursor-default"
        }`}
        style={{ background: theme.background }}
      >
        <div aria-hidden="true">
          <Stage width={width + KEY_WIDTH} height={height + RULER_HEIGHT} listening={false}>
            <Layer listening={false}>
              {/* ノート・グリッド・ピッチ */}
              <Group
                x={KEY_WIDTH}
                y={RULER_HEIGHT}
                clipX={0}
                clipY={0}
                clipWidth={width}
                clipHeight={height}
              >
                {tones.map((tone) => {
                  const y = toneToY(tone, cam);
                  return (
                    <Group key={tone}>
                      {isBlackKey(tone) && (
                        <Rect
                          x={0}
                          y={y}
                          width={width}
                          height={ROW_HEIGHT}
                          fill={theme.blackKeyRow}
                          perfectDrawEnabled={false}
                        />
                      )}
                      <Line
                        points={[0, y + ROW_HEIGHT, width, y + ROW_HEIGHT]}
                        stroke={tone % 12 === 0 ? theme.octaveLine : theme.grid}
                        strokeWidth={tone % 12 === 0 ? 1 : 0.5}
                        perfectDrawEnabled={false}
                      />
                    </Group>
                  );
                })}
                {lines.map((line) => {
                  const x = Math.round(tickToX(line.tick, cam)) + 0.5;
                  return (
                    <Line
                      key={line.key}
                      points={[x, 0, x, height]}
                      stroke={line.kind === "bar" ? theme.barLine : theme.grid}
                      strokeWidth={line.kind === "bar" ? 1 : 0.75}
                      perfectDrawEnabled={false}
                    />
                  );
                })}
                {barRange && (
                  <Rect
                    x={tickToX(barRange.fromTick, cam)}
                    y={0}
                    width={(barRange.toTick - barRange.fromTick) * pxPerTick}
                    height={height}
                    fill={theme.selectionBand}
                    perfectDrawEnabled={false}
                  />
                )}
                {notes.map((note) => {
                  const isSelected = selected.has(note.index);
                  const x = tickToX(note.position, cam);
                  const w = Math.max(2, note.duration * pxPerTick - 1);
                  const y = toneToY(note.tone, cam);
                  // 短いノートでも歌詞や枠を隠しすぎないよう、幅の半分までに収める。
                  // 幅 6px 未満（最小倍率では 8 分音符以下）のノートには描かない（ノート一覧では確認できる）
                  const mark = editedNotes.has(note.index) ? Math.min(EDITED_MARK_SIZE, w / 2) : 0;
                  return (
                    <Group key={note.index}>
                      <Rect
                        x={x}
                        y={y + 1}
                        width={w}
                        height={ROW_HEIGHT - 2}
                        cornerRadius={2}
                        fill={isSelected ? theme.noteSelected : theme.note}
                        stroke={isSelected ? theme.noteSelectedBorder : theme.noteBorder}
                        strokeWidth={isSelected ? 2 : 1}
                        perfectDrawEnabled={false}
                      />
                      {w > 14 && (
                        <Text
                          x={x + 3}
                          y={y + 2}
                          width={w - 5}
                          height={ROW_HEIGHT - 3}
                          text={note.lyric}
                          fontSize={10}
                          fontFamily={FONT}
                          fill={isSelected ? theme.noteSelectedText : theme.noteText}
                          verticalAlign="middle"
                          wrap="none"
                          ellipsis
                          perfectDrawEnabled={false}
                        />
                      )}
                      {mark >= 3 && (
                        <Line
                          points={[x + w - mark, y + 1, x + w, y + 1, x + w, y + 1 + mark]}
                          closed
                          fill={theme.editedMark}
                          // 選択中のノート（塗りつぶし）の上でも見分けられるよう、背景色で縁取る
                          stroke={theme.background}
                          strokeWidth={1}
                          perfectDrawEnabled={false}
                        />
                      )}
                    </Group>
                  );
                })}
                {originalLines.map((points, i) => (
                  <Line
                    // oxlint-disable-next-line react/no-array-index-key -- 区間は描画ごとに作り直すため順序で識別する
                    key={`o${i}`}
                    points={points}
                    stroke={theme.originalLine}
                    strokeWidth={4}
                    lineJoin="round"
                    lineCap="round"
                    perfectDrawEnabled={false}
                  />
                ))}
                {pitchLines.map((points, i) => (
                  <Line
                    // oxlint-disable-next-line react/no-array-index-key -- 区間は描画ごとに作り直すため順序で識別する
                    key={i}
                    points={points}
                    stroke={theme.pitchLine}
                    strokeWidth={1.5}
                    lineJoin="round"
                    lineCap="round"
                    perfectDrawEnabled={false}
                  />
                ))}
                {candidateLines.map((points, i) => (
                  <Line
                    // oxlint-disable-next-line react/no-array-index-key -- 区間は描画ごとに作り直すため順序で識別する
                    key={`c${i}`}
                    points={points}
                    stroke={theme.candidateLine}
                    strokeWidth={2.5}
                    dash={[6, 4]}
                    // 選択中のノート（塗りつぶし）の上でも見分けられるよう、背景色で縁取る
                    shadowColor={theme.background}
                    shadowBlur={3}
                    shadowOpacity={1}
                    lineJoin="round"
                    lineCap="round"
                    perfectDrawEnabled={false}
                  />
                ))}
                {marquee && (
                  <Rect
                    x={Math.min(marquee.x0, marquee.x1)}
                    y={Math.min(marquee.y0, marquee.y1)}
                    width={Math.abs(marquee.x1 - marquee.x0)}
                    height={Math.abs(marquee.y1 - marquee.y0)}
                    fill={theme.selectionBand}
                    stroke={theme.selectionStroke}
                    strokeWidth={1}
                    dash={[4, 3]}
                  />
                )}
              </Group>

              {/* 小節ルーラー */}
              <Group
                x={KEY_WIDTH}
                y={0}
                clipX={0}
                clipY={0}
                clipWidth={width}
                clipHeight={RULER_HEIGHT}
              >
                <Rect width={width} height={RULER_HEIGHT} fill={theme.rulerBackground} />
                {barRange && (
                  <Rect
                    x={tickToX(barRange.fromTick, cam)}
                    y={0}
                    width={(barRange.toTick - barRange.fromTick) * pxPerTick}
                    height={RULER_HEIGHT}
                    fill={theme.selectionRuler}
                  />
                )}
                {lines
                  .filter((line) => line.kind === "bar")
                  .map((line) => {
                    const x = Math.round(tickToX(line.tick, cam)) + 0.5;
                    return (
                      <Group key={line.key}>
                        <Line
                          points={[x, RULER_HEIGHT - 9, x, RULER_HEIGHT]}
                          stroke={theme.barLine}
                          strokeWidth={1}
                        />
                        <Text
                          x={x + 3}
                          y={3}
                          text={String(line.barNumber)}
                          fontSize={10}
                          fontFamily={FONT}
                          fill={theme.rulerText}
                        />
                      </Group>
                    );
                  })}
                {tempoMarks.map((t) => (
                  <Text
                    key={t.position}
                    x={tickToX(t.rel, cam) + 3}
                    y={15}
                    text={`♩=${Number(t.bpm.toFixed(2))}`}
                    fontSize={10}
                    fontStyle="bold"
                    fontFamily={FONT}
                    fill={theme.tempoText}
                  />
                ))}
                <Line
                  points={[0, RULER_HEIGHT - 0.5, width, RULER_HEIGHT - 0.5]}
                  stroke={theme.keyBorder}
                  strokeWidth={1}
                />
              </Group>

              {/* 鍵盤 */}
              <Group
                x={0}
                y={RULER_HEIGHT}
                clipX={0}
                clipY={0}
                clipWidth={KEY_WIDTH}
                clipHeight={height}
              >
                <Rect width={KEY_WIDTH} height={height} fill={theme.whiteKey} />
                {tones.map((tone) => {
                  const y = toneToY(tone, cam);
                  const black = isBlackKey(tone);
                  return (
                    <Group key={tone}>
                      <Rect
                        x={0}
                        y={y}
                        width={black ? KEY_WIDTH * 0.62 : KEY_WIDTH}
                        height={ROW_HEIGHT}
                        fill={black ? theme.blackKey : theme.whiteKey}
                        stroke={black ? undefined : theme.keyBorder}
                        strokeWidth={0.5}
                        perfectDrawEnabled={false}
                      />
                      {tone % 12 === 0 && (
                        <Text
                          x={0}
                          y={y + 2}
                          width={KEY_WIDTH - 4}
                          text={toneName(tone)}
                          align="right"
                          fontSize={9}
                          fontFamily={FONT}
                          fill={theme.keyText}
                        />
                      )}
                    </Group>
                  );
                })}
                <Line
                  points={[KEY_WIDTH - 0.5, 0, KEY_WIDTH - 0.5, height]}
                  stroke={theme.keyBorder}
                  strokeWidth={1}
                />
              </Group>

              {/* 左上の角 */}
              <Rect width={KEY_WIDTH} height={RULER_HEIGHT} fill={theme.rulerBackground} />
            </Layer>
          </Stage>
        </div>
        {manual.overlay}
      </section>
      {manual.controls}
      <div id={helpId} className="space-y-0.5 text-xs text-muted-foreground">
        <p>
          選択：ノートをクリック（Shift／Ctrl（⌘）で追加・解除）、何もない所をドラッグで囲む、小節ルーラーをドラッグで小節単位。Ctrl（⌘）＋A
          ですべて選択、Esc で解除します。
        </p>
        <p>
          移動：ホイール、中ボタンか Space ＋ドラッグ、タッチでは 1
          本指のドラッグ（タップでノートを選択）。Ctrl（⌘）＋ホイールで拡大・縮小、フォーカス中は矢印キーで移動、＋／－キーで拡大・縮小、Home／End
          キーで先頭・末尾へ移動します。
        </p>
      </div>
    </div>
  );
}
