import { expect, type Page, type Route, test } from "@playwright/test";

/*
 * AI に提案してもらう（Phase 4-3）を、実際のブラウザで確かめる。
 * Ollama への通信はすべて page.route で差し替え、手元で動いている Ollama には触れない。
 */

const ORIGIN = "http://localhost:5173";
const MODEL = "qwen2.5:3b";
const TAGS = {
  models: [{ name: MODEL, size: 1_929_912_432, details: { parameter_size: "3.1B" } }],
};
const ANSWER = {
  presetId: "overshoot",
  strength: 73,
  reason: "音の出だしを少し越えて、明るい印象にします。",
};

/** ページの外（別のポート）への要求なので、読めるように CORS の許可を付けて返す */
const fulfillJson = (route: Route, body: unknown, status = 200) =>
  route.fulfill({
    status,
    contentType: "application/json",
    headers: { "Access-Control-Allow-Origin": ORIGIN },
    body: JSON.stringify(body),
  });

const chatBody = (answer: unknown) => ({
  message: {
    role: "assistant",
    content: typeof answer === "string" ? answer : JSON.stringify(answer),
  },
});

/**
 * 偽の Ollama。/api/tags には一覧を返し、/api/chat は chat で応答を決める。
 * 届いた要求（メソッドと URL）を数える
 */
async function mockOllama(page: Page, chat: (route: Route) => Promise<void> | void) {
  const requests: string[] = [];
  await page.route(/^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):(?!5173)\d+\//, (route) => {
    const req = route.request();
    requests.push(`${req.method()} ${new URL(req.url()).pathname}`);
    return req.url().endsWith("/api/tags") ? fulfillJson(route, TAGS) : chat(route);
  });
  return requests;
}

async function openSample(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "デモ用サンプルを開く" }).click();
  await expect(page.getByRole("heading", { name: "KOEBIT デモ" })).toBeVisible();
}

const panel = (page: Page) => page.getByRole("region", { name: "調声プリセット" });
const askButton = (page: Page) => panel(page).getByRole("button", { name: "AI に提案してもらう" });
const cancelButton = (page: Page) => panel(page).getByRole("button", { name: "中断" });
const strength = (page: Page) => panel(page).getByRole("slider", { name: "強さ" });
const undoButton = (page: Page) => page.getByRole("button", { name: "元に戻す", exact: true });
const editStatus = (page: Page) => page.getByText(/^(編集はありません|\d+ 個のノートを編集中)$/);

async function selectAll(page: Page) {
  await page.getByRole("application").focus();
  await page.keyboard.press("Control+a");
}

async function connect(page: Page) {
  await page.getByRole("button", { name: "接続を確認" }).click();
  await expect(page.getByText("Ollama につながりました")).toBeVisible();
}

/** サンプルを開き、すべてのノートを選んで Ollama につなぐ */
async function ready(page: Page) {
  await openSample(page);
  await selectAll(page);
  await connect(page);
  await expect(askButton(page)).toBeEnabled();
}

test("ノートを選んでいない・接続を確かめていないときは押せず、理由を示す（通信もしない）", async ({
  page,
}) => {
  const requests = await mockOllama(page, (route) => fulfillJson(route, chatBody(ANSWER)));
  await openSample(page);
  await expect(askButton(page)).toBeDisabled();
  await expect(askButton(page)).toHaveAccessibleDescription(/ノートを選ぶと/);

  await selectAll(page);
  await expect(askButton(page)).toBeDisabled();
  await expect(askButton(page)).toHaveAccessibleDescription(/接続を確かめると/);
  expect(requests).toEqual([]);

  await connect(page);
  await expect(askButton(page)).toBeEnabled();
  expect(requests).toEqual(["GET /api/tags"]);
});

test("提案を受けると候補を表示し、採用すると AI の提案として Undo に残り、1 回で戻る", async ({
  page,
}) => {
  let chatRequest: Record<string, unknown> | null = null;
  let contentType: string | undefined;
  const requests = await mockOllama(page, (route) => {
    chatRequest = route.request().postDataJSON() as Record<string, unknown>;
    contentType = route.request().headers()["content-type"];
    return fulfillJson(route, chatBody(ANSWER));
  });
  await ready(page);
  await askButton(page).click();

  // 強さ（73）はスライダーの刻みに丸めて反映する
  await expect(panel(page)).toContainText("AI の提案：「オーバーシュート」（強さ 75%）");
  await expect(panel(page)).toContainText(`理由：${ANSWER.reason}`);
  await expect(panel(page).getByRole("radio", { name: "オーバーシュート" })).toBeChecked();
  await expect(strength(page)).toHaveValue("75");
  await expect(panel(page)).toContainText("候補：12 個のノートが変わります");

  // 送ったのは選んだモデルと、選んだノートの特徴（単純なリクエストなので Content-Type は JSON にしない）
  expect(requests).toEqual(["GET /api/tags", "GET /api/tags", "POST /api/chat"]);
  expect(chatRequest).toMatchObject({ model: MODEL, stream: false });
  expect(contentType ?? "").not.toContain("application/json");

  await panel(page).getByRole("button", { name: "採用" }).click();
  await expect(editStatus(page)).toHaveText("12 個のノートを編集中");
  await expect(undoButton(page)).toHaveAttribute(
    "title",
    /AI の提案「オーバーシュート」（強さ 75%）/,
  );
  // 採用したら、提案の表示は消える
  await expect(panel(page)).not.toContainText("AI の提案：");

  await undoButton(page).click();
  await expect(editStatus(page)).toHaveText("編集はありません");
});

test("手で設定を変えてから採用すると、AI の提案としては扱わない", async ({ page }) => {
  await mockOllama(page, (route) => fulfillJson(route, chatBody(ANSWER)));
  await ready(page);
  await askButton(page).click();
  await expect(panel(page)).toContainText("AI の提案：");

  await strength(page).focus();
  await page.keyboard.press("ArrowLeft");
  await expect(strength(page)).toHaveValue("70");
  await expect(panel(page)).toContainText(
    "AI の提案（「オーバーシュート」（強さ 75%））から、設定を変えています",
  );
  await expect(panel(page)).not.toContainText("理由：");

  await panel(page).getByRole("button", { name: "採用" }).click();
  await expect(undoButton(page)).toHaveAttribute(
    "title",
    /プリセット「オーバーシュート」（強さ 70%）/,
  );
});

test.describe("うまくいかないときは理由を示し、設定も候補も変えない", () => {
  const cases: [string, (route: Route) => Promise<void>, RegExp][] = [
    [
      "Ollama が止まった",
      (route) => route.abort("connectionrefused"),
      /Ollama につながりませんでした/,
    ],
    [
      "接続元を許可していない",
      (route) => route.fulfill({ status: 403, contentType: "text/plain", body: "Forbidden" }),
      /このページからの接続を許可していません/,
    ],
    [
      "答えが JSON ではない",
      (route) => fulfillJson(route, chatBody("オーバーシュートがおすすめです")),
      /AI の答えを読み取れませんでした/,
    ],
    [
      "答えのプリセットが無い",
      (route) => fulfillJson(route, chatBody({ presetId: "unknown", strength: 50 })),
      /AI の答えを読み取れませんでした/,
    ],
    [
      "応答が Ollama の形ではない",
      (route) => fulfillJson(route, { unexpected: true }),
      /想定外の応答/,
    ],
  ];
  for (const [name, chat, message] of cases) {
    test(name, async ({ page }) => {
      await mockOllama(page, chat);
      await ready(page);
      await askButton(page).click();
      // 「調声プリセット」（h3）の中の表示なので、見出しはその 1 つ下にする
      await expect(panel(page).getByRole("heading", { name: message, level: 4 })).toBeVisible();
      await expect(panel(page).getByRole("radio", { name: "自然" })).toBeChecked();
      await expect(strength(page)).toHaveValue("70");
      await expect(panel(page).getByRole("button", { name: "候補を表示" })).toBeVisible();
    });
  }

  test("選ぶノートを変えたら、前の選択への失敗の表示を消す", async ({ page }) => {
    await mockOllama(page, (route) => route.abort("connectionrefused"));
    await ready(page);
    await askButton(page).click();
    const heading = panel(page).getByRole("heading", { name: /Ollama につながりませんでした/ });
    await expect(heading).toBeVisible();
    await page.getByRole("application").focus();
    await page.keyboard.press("Escape");
    await expect(heading).toBeHidden();
  });
});

test("AI が「当てはまるものが無い」と答えたら、エラーではなく提案が無いことを示す", async ({
  page,
}) => {
  await mockOllama(page, (route) =>
    fulfillJson(route, chatBody({ presetId: "natural", strength: 0 })),
  );
  await ready(page);
  await askButton(page).click();
  await expect(panel(page)).toContainText("AI からの提案はありませんでした");
  await expect(panel(page).getByRole("button", { name: "候補を表示" })).toBeVisible();
});

test("待っている間に中断すると、あとで答えが届いても反映しない", async ({ page }) => {
  let pending: Route | null = null;
  await mockOllama(page, (route) => {
    pending = route;
  });
  await ready(page);
  await askButton(page).click();
  await expect(panel(page)).toContainText(`${MODEL} に提案を頼んでいます`);

  await cancelButton(page).click();
  await expect(cancelButton(page)).toBeHidden();
  await expect(panel(page)).not.toContainText("提案を頼んでいます");
  // 中断のボタンが消えても、フォーカスは提案のボタンに戻る
  await expect(askButton(page)).toBeFocused();

  // ブラウザは要求をやめているため、遅れて返しても届かない
  await expect.poll(() => pending !== null).toBe(true);
  await fulfillJson(pending!, chatBody(ANSWER)).catch(() => {});
  await expect(panel(page).getByRole("radio", { name: "自然" })).toBeChecked();
  await expect(panel(page)).not.toContainText("AI の提案");
});

test("待っている間に選ぶノートを変えたら、依頼をやめる", async ({ page }) => {
  await mockOllama(page, () => {
    // 答えない
  });
  await ready(page);
  await askButton(page).click();
  await expect(cancelButton(page)).toBeVisible();
  await page.getByRole("application").focus();
  await page.keyboard.press("Escape");
  await expect(cancelButton(page)).toBeHidden();
  await expect(panel(page)).not.toContainText("提案を頼んでいます");
});

test("キーボードだけで頼め、結果はライブリージョンで伝え、フォーカスはボタンに残る", async ({
  page,
}) => {
  await mockOllama(page, (route) => fulfillJson(route, chatBody(ANSWER)));
  await ready(page);
  await askButton(page).focus();
  await page.keyboard.press("Enter");
  const live = panel(page).locator('[aria-live="polite"][aria-atomic="true"]');
  await expect(live).toContainText("AI の提案：「オーバーシュート」（強さ 75%）");
  await expect(askButton(page)).toBeFocused();
});

test("幅 375px でも、横にはみ出さない", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await mockOllama(page, (route) => fulfillJson(route, chatBody(ANSWER)));
  await ready(page);
  await askButton(page).click();
  await expect(panel(page)).toContainText("AI の提案：");
  const box = await panel(page).boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(375);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});
