import type { Route } from "@playwright/test";

/*
 * E2E で Ollama への通信を差し替えるための共通部品。
 * 手元で動いている Ollama には触れず、page.route で応答を作る。
 */

/** 開発サーバー（このページ）の origin */
export const ORIGIN = "http://localhost:5173";

/** localhost の Ollama らしい通信（開発サーバーのポートは除く） */
export const OLLAMA_URL = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):(?!5173)\d+\//;

/** ページの外（別のポート）への要求なので、読めるように CORS の許可を付けて返す */
export const fulfillJson = (route: Route, body: unknown, status = 200) =>
  route.fulfill({
    status,
    contentType: "application/json",
    headers: { "Access-Control-Allow-Origin": ORIGIN },
    body: JSON.stringify(body),
  });
