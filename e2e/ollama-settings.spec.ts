import { expect, type Page, type Route, test } from "@playwright/test";

/*
 * ローカル AI（Ollama）の接続設定（Phase 4-1）を、実際のブラウザで確かめる。
 * Ollama への通信はすべて page.route で差し替え、手元で動いている Ollama には触れない。
 */

const OLLAMA = "http://localhost:11434";
const ORIGIN = "http://localhost:5173";

const MODELS = {
  models: [
    { name: "qwen2.5:3b", size: 1_929_912_432, details: { parameter_size: "3.1B" } },
    { name: "gemma3:1b", size: 815_319_791, details: { parameter_size: "999.89M" } },
  ],
};

/** ページの外（別のポート）への要求なので、読めるように CORS の許可を付けて返す */
const fulfillJson = (route: Route, body: unknown) =>
  route.fulfill({
    status: 200,
    contentType: "application/json",
    headers: { "Access-Control-Allow-Origin": ORIGIN },
    body: JSON.stringify(body),
  });

/** localhost の Ollama らしい通信を数え、handler で応答を決める */
async function mockOllama(page: Page, handler: (route: Route) => Promise<void>) {
  const requests: string[] = [];
  await page.route(/^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):(?!5173)\d+\//, (route) => {
    requests.push(route.request().url());
    return handler(route);
  });
  return requests;
}

async function openSample(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "デモ用サンプルを開く" }).click();
  await expect(page.getByRole("heading", { name: "KOEBIT デモ" })).toBeVisible();
}

const card = (page: Page) =>
  page.locator("section", {
    has: page.getByRole("heading", { name: "ローカル AI（Ollama）" }),
  });
const endpointInput = (page: Page) => card(page).getByRole("textbox", { name: "接続先" });
const checkButton = (page: Page) => card(page).getByRole("button", { name: "接続を確認" });
const modelSelect = (page: Page) => card(page).getByRole("combobox", { name: "使うモデル" });
/** 接続の結果を読み上げる、常設のライブリージョン */
const liveStatus = (page: Page) => card(page).locator('[aria-live="polite"]');

test("「接続を確認」を押すまでは通信せず、使い方を案内する", async ({ page }) => {
  const requests = await mockOllama(page, (route) => fulfillJson(route, MODELS));
  await openSample(page);
  await expect(card(page)).toContainText("まだ接続を確かめていません");
  await expect(endpointInput(page)).toHaveValue(OLLAMA);
  expect(requests).toEqual([]);
});

test("つながると、モデルを選べ、選んだモデルと接続先は再読み込みしても残る", async ({ page }) => {
  const requests = await mockOllama(page, (route) => fulfillJson(route, MODELS));
  await openSample(page);
  await checkButton(page).click();
  await expect(card(page)).toContainText("Ollama につながりました（モデル 2 個）");
  expect(requests).toEqual([`${OLLAMA}/api/tags`]);

  // 名前順に並び、まだ選んでいなければ先頭を選ぶ
  await expect(modelSelect(page)).toHaveValue("gemma3:1b");
  await expect(modelSelect(page).locator("option")).toHaveText([
    "gemma3:1b（999.89M・0.8GB）",
    "qwen2.5:3b（3.1B・1.9GB）",
  ]);
  await modelSelect(page).selectOption("qwen2.5:3b");

  await openSample(page);
  await expect(endpointInput(page)).toHaveValue(OLLAMA);
  await checkButton(page).click();
  await expect(modelSelect(page)).toHaveValue("qwen2.5:3b");
});

test("localhost 以外の接続先は、通信せずに理由を示す", async ({ page }) => {
  const requests = await mockOllama(page, (route) => fulfillJson(route, MODELS));
  await openSample(page);
  await endpointInput(page).fill("http://192.168.0.10:11434");
  await checkButton(page).click();
  await expect(endpointInput(page)).toHaveAttribute("aria-invalid", "true");
  await expect(endpointInput(page)).toHaveAccessibleDescription(/localhost・127\.0\.0\.1・\[::1\]/);
  expect(requests).toEqual([]);

  // 直してから確かめると、末尾のスラッシュを除いた形にそろえてつなぐ
  await endpointInput(page).fill("http://127.0.0.1:11500/");
  await checkButton(page).click();
  await expect(endpointInput(page)).toHaveValue("http://127.0.0.1:11500");
  await expect(endpointInput(page)).not.toHaveAttribute("aria-invalid");
  await expect(card(page)).toContainText("Ollama につながりました");
  expect(requests).toEqual(["http://127.0.0.1:11500/api/tags"]);
});

test("接続先を書き換えると、前の接続先での結果を消す", async ({ page }) => {
  await mockOllama(page, (route) => fulfillJson(route, MODELS));
  await openSample(page);
  await checkButton(page).click();
  await expect(card(page)).toContainText("Ollama につながりました");

  await endpointInput(page).fill("http://example.com");
  await expect(card(page)).not.toContainText("Ollama につながりました");
  await expect(modelSelect(page)).toBeHidden();
  await expect(card(page)).toContainText("まだ接続を確かめていません");

  // 拒否されたときも、前の結果は出さない
  await checkButton(page).click();
  await expect(endpointInput(page)).toHaveAttribute("aria-invalid", "true");
  await expect(card(page)).not.toContainText("Ollama につながりました");

  // 書き換え始めると、入力の誤りの表示も消える（次に押したときに検証し直す）
  await endpointInput(page).fill("http://example.co");
  await expect(endpointInput(page)).not.toHaveAttribute("aria-invalid");
  await expect(card(page)).not.toContainText("いずれかにしてください");

  // 既定に戻すと、既定の接続先が入る
  await card(page).getByRole("button", { name: "既定に戻す" }).click();
  await expect(endpointInput(page)).toHaveValue(OLLAMA);
});

test("Ollama が動いていなければ、起動を確かめるよう案内する", async ({ page }) => {
  await mockOllama(page, (route) => route.abort("connectionrefused"));
  await openSample(page);
  await checkButton(page).click();
  await expect(liveStatus(page)).toContainText("Ollama につながりませんでした");
  await expect(card(page).getByRole("combobox")).toBeHidden();
});

test("Ollama が接続元を許可していなければ、OLLAMA_ORIGINS の設定を案内する", async ({ page }) => {
  // CORS の許可を付けずに返すと、ブラウザは中身を読ませない（no-cors の送り直しは届く）
  await mockOllama(page, (route) =>
    route.fulfill({ status: 403, contentType: "text/plain", body: "Forbidden" }),
  );
  await openSample(page);
  await checkButton(page).click();
  const alert = liveStatus(page);
  await expect(alert).toContainText("このページからの接続を許可していません");
  await expect(alert).toContainText(`このページ（${ORIGIN}）`);
  await expect(alert).toContainText("OLLAMA_ORIGINS");
});

test("モデルが入っていなければ、入れ方を案内する", async ({ page }) => {
  await mockOllama(page, (route) => fulfillJson(route, { models: [] }));
  await openSample(page);
  await checkButton(page).click();
  await expect(card(page)).toContainText("モデルが入っていません");
  await expect(card(page)).toContainText("ollama pull");
});

test("クラウドで動くモデルは選択肢に含めず、外したことを案内する", async ({ page }) => {
  await mockOllama(page, (route) =>
    fulfillJson(route, {
      models: [
        ...MODELS.models,
        { name: "gpt-oss:120b-cloud", remote_host: "https://ollama.com:443", remote_model: "x" },
      ],
    }),
  );
  await openSample(page);
  await checkButton(page).click();
  await expect(liveStatus(page)).toContainText("Ollama につながりました（モデル 2 個）");
  await expect(liveStatus(page)).toContainText("クラウドで動くモデル（1 個）");
  await expect(modelSelect(page).locator("option")).toHaveText([
    "gemma3:1b（999.89M・0.8GB）",
    "qwen2.5:3b（3.1B・1.9GB）",
  ]);
});

test("クラウドで動くモデルしか無ければ、この PC で動くモデルを入れるよう案内する", async ({
  page,
}) => {
  await mockOllama(page, (route) =>
    fulfillJson(route, { models: [{ name: "gpt-oss:120b-cloud", remote_host: "x" }] }),
  );
  await openSample(page);
  await checkButton(page).click();
  await expect(liveStatus(page)).toContainText("この PC で動くモデルが入っていません");
  await expect(liveStatus(page)).toContainText("クラウドで動くモデル（1 個）");
  await expect(modelSelect(page)).toBeHidden();
});

test("キーボードで確かめても、フォーカスはボタンに残り、結果はライブリージョンで伝える", async ({
  page,
}) => {
  await mockOllama(page, (route) => fulfillJson(route, MODELS));
  await openSample(page);
  // 未確認の案内は、読み上げの対象（ライブリージョン）に入れない
  await expect(liveStatus(page)).toBeEmpty();
  await checkButton(page).focus();
  await page.keyboard.press("Enter");
  await expect(liveStatus(page)).toContainText("Ollama につながりました（モデル 2 個）");
  await expect(checkButton(page)).toBeFocused();
});

test("モデルが一時的に 0 個でも、選んでいたモデルは消さない", async ({ page }) => {
  let body: unknown = MODELS;
  await mockOllama(page, (route) => fulfillJson(route, body));
  await openSample(page);
  await checkButton(page).click();
  await modelSelect(page).selectOption("qwen2.5:3b");

  body = { models: [] };
  await checkButton(page).click();
  await expect(card(page)).toContainText("モデルが入っていません");

  body = MODELS;
  await checkButton(page).click();
  await expect(modelSelect(page)).toHaveValue("qwen2.5:3b");
});
