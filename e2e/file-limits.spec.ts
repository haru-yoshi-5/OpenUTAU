import { expect, test } from "@playwright/test";

/*
 * ファイルサイズの上限（5MB）を、実際のブラウザで確かめる（#42）。
 * 上限を超えるファイルは、解析する前に理由を示して止める。
 */

const MB = 1024 * 1024;

test("ファイルの選択画面に、サイズの上限を示す", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("（.ustx・5MB まで）")).toBeVisible();
});

test("上限を超えるファイルを選ぶと、理由を示して読み込まない", async ({ page }) => {
  await page.goto("/");
  await page.locator('input[type="file"]').setInputFiles({
    name: "large.ustx",
    mimeType: "application/octet-stream",
    buffer: Buffer.alloc(5 * MB + 1, " "),
  });
  await expect(page.getByText("ファイルサイズが上限（5MB）を超えています。")).toBeVisible();
  await expect(page.getByRole("heading", { name: "USTX ファイルを読み込む" })).toBeVisible();
});
