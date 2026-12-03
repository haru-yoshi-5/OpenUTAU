import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";

/*
 * 読み込み時のピッチカーブを重ねて比べる表示（Phase 3）を、実際のブラウザで確かめる。
 * 比較の表示は見た目だけを変え、編集・履歴・書き出しには影響しないこと。
 */

async function openSample(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "デモ用サンプルを開く" }).click();
  await expect(page.getByRole("heading", { name: "KOEBIT デモ" })).toBeVisible();
}

const compare = (page: Page) => page.getByRole("checkbox", { name: "読み込み時のカーブを重ねる" });
const showPitch = (page: Page) => page.getByRole("checkbox", { name: "ピッチカーブを表示" });
const legend = (page: Page) => page.getByText("読み込み時", { exact: true });
const notEditedHint = (page: Page) => page.getByText(/まだ編集していないため/);
const editStatus = (page: Page) => page.getByText(/個のノートを編集中|編集はありません/);
const presetPanel = (page: Page) => page.getByRole("region", { name: "調声プリセット" });

async function adoptPreset(page: Page) {
  await page.getByRole("application").focus();
  await page.keyboard.press("Control+a");
  await presetPanel(page).getByRole("radio", { name: "切なく" }).check();
  await presetPanel(page).getByRole("button", { name: "候補を表示" }).click();
  await presetPanel(page).getByRole("button", { name: "採用" }).click();
  await expect(editStatus(page)).toHaveText("12 個のノートを編集中");
}

test("初期状態はオフ。オンにすると凡例を出し、未編集なら線が重なることを伝える", async ({
  page,
}) => {
  await openSample(page);
  await expect(compare(page)).not.toBeChecked();
  await expect(legend(page)).toBeHidden();

  await compare(page).check();
  await expect(legend(page)).toBeVisible();
  await expect(notEditedHint(page)).toBeVisible();
  await expect(compare(page)).toHaveAccessibleDescription(/まだ編集していないため/);
});

test("「ピッチカーブを表示」をオフにすると、比較も隠して操作できなくする", async ({ page }) => {
  await openSample(page);
  await compare(page).check();
  await showPitch(page).uncheck();
  await expect(compare(page)).toBeDisabled();
  await expect(legend(page)).toBeHidden();
  await expect(compare(page)).toHaveAccessibleDescription(
    "比べるには「ピッチカーブを表示」をオンにしてください。",
  );

  // オンに戻すと、比較の設定も元どおりに表示する
  await showPitch(page).check();
  await expect(compare(page)).toBeEnabled();
  await expect(compare(page)).toBeChecked();
  await expect(legend(page)).toBeVisible();
});

test("編集・Undo・Redo に合わせて案内が変わり、比較の切り替えは編集も書き出しも変えない", async ({
  page,
}) => {
  await openSample(page);
  await compare(page).check();
  await adoptPreset(page);
  await expect(notEditedHint(page)).toBeHidden();
  await expect(legend(page)).toBeVisible();

  await page.keyboard.press("Control+z");
  await expect(editStatus(page)).toHaveText("編集はありません");
  await expect(notEditedHint(page)).toBeVisible();
  await page.keyboard.press("Control+y");
  await expect(editStatus(page)).toHaveText("12 個のノートを編集中");
  await expect(notEditedHint(page)).toBeHidden();

  // 比較をオン・オフしても、編集と履歴は変わらない
  const undo = page.getByRole("button", { name: "元に戻す", exact: true });
  const undoTitle = await undo.getAttribute("title");
  expect(undoTitle).toMatch(/プリセット「切なく」/);
  await compare(page).uncheck();
  await compare(page).check();
  await expect(editStatus(page)).toHaveText("12 個のノートを編集中");
  await expect(undo).toHaveAttribute("title", undoTitle!);

  // 比較の表示中でも、書き出しは比較していないときと同じになる
  const exportOnce = async () => {
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "編集を反映して書き出す" }).click();
    return readFile(await (await download).path(), "utf8");
  };
  const withCompare = await exportOnce();
  await compare(page).uncheck();
  const withoutCompare = await exportOnce();
  expect(withCompare).toBe(withoutCompare);
});
