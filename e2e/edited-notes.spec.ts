import { expect, type Page, test } from "@playwright/test";

/*
 * 編集したノートの目印と、ノート一覧での編集前後の比較（Phase 3-3）を、実際のブラウザで確かめる。
 * デモ用サンプルの 12 ノートに「切なく」を採用すると、各ノートのピッチ点が 2 個から 3 個になる。
 */

async function openSample(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "デモ用サンプルを開く" }).click();
  await expect(page.getByRole("heading", { name: "KOEBIT デモ" })).toBeVisible();
}

const roll = (page: Page) => page.getByRole("application");
const legend = (page: Page) => page.getByText("編集済み", { exact: true });
const editStatus = (page: Page) => page.getByText(/個のノートを編集中|編集はありません/);
const row = (page: Page, n: number) => page.locator("details tbody tr").nth(n - 1);

async function adoptWistful(page: Page) {
  await roll(page).focus();
  await page.keyboard.press("Control+a");
  const panel = page.getByRole("region", { name: "調声プリセット" });
  await panel.getByRole("radio", { name: "切なく" }).check();
  await panel.getByRole("button", { name: "候補を表示" }).click();
  await panel.getByRole("button", { name: "採用" }).click();
  await expect(editStatus(page)).toHaveText("12 個のノートを編集中");
}

test("編集する前は、目印の凡例を出さず、ノート一覧にも編集の表示が無い", async ({ page }) => {
  await openSample(page);
  await expect(legend(page)).toBeHidden();
  await expect(roll(page)).not.toHaveAccessibleName(/編集済み/);
  await page.getByText(/^ノート一覧/).click();
  await expect(row(page, 2)).toContainText("—");
  await expect(row(page, 2)).not.toContainText("編集済み");
});

test("プリセットを採用すると、目印と編集前後の値を示し、Undo / Redo に追従する", async ({
  page,
}) => {
  await openSample(page);
  await adoptWistful(page);
  await expect(legend(page)).toBeVisible();
  await expect(roll(page)).toHaveAccessibleName(/、編集済み 12 個$/);

  await page.getByText(/^ノート一覧/).click();
  await expect(row(page, 2)).toContainText("編集済み（ピッチ）");
  // 編集前 → 編集後は、読み上げでは言葉で伝える
  await expect(row(page, 2)).toContainText("編集前 2、編集後 3");

  await page.keyboard.press("Control+z");
  await expect(editStatus(page)).toHaveText("編集はありません");
  await expect(legend(page)).toBeHidden();
  await expect(row(page, 2)).not.toContainText("編集済み");

  await page.keyboard.press("Control+y");
  await expect(legend(page)).toBeVisible();
  await expect(row(page, 2)).toContainText("編集済み（ピッチ）");
});

test("ビブラートを付けると、長さの編集前後と、編集した項目を示す", async ({ page }) => {
  await openSample(page);
  await page.getByText(/^ノート一覧/).click();
  await row(page, 2)
    .getByRole("checkbox", { name: /のビブラート$/ })
    .check();
  await expect(row(page, 2)).toContainText("編集済み（ビブラート）");
  await expect(row(page, 2)).toContainText(/編集前 なし、編集後 \d+%/);
  await expect(roll(page)).toHaveAccessibleName(/、編集済み 1 個$/);
});
