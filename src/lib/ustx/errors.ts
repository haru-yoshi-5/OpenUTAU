export type UstxErrorCode =
  | "invalid-extension"
  | "file-too-large"
  | "empty-file"
  | "invalid-encoding"
  | "yaml-syntax"
  | "multiple-documents"
  | "forbidden-alias"
  | "forbidden-tag"
  | "not-ustx"
  | "invalid-structure"
  | "too-many-items"
  | "out-of-range"
  | "unsupported-version"
  | "export-blocked"
  | "invalid-edit";

/**
 * 画面に出すエラー文言。UstxError ならそのメッセージを、想定外の例外なら fallback を返す
 * （想定外の例外の中身は、利用者に見せても意味が分からないため出さない）
 */
export function userMessage(e: unknown, fallback: string): string {
  return e instanceof UstxError ? e.message : fallback;
}

/** 画面にそのまま表示できる日本語メッセージを持つ USTX 処理エラー */
export class UstxError extends Error {
  readonly code: UstxErrorCode;
  readonly detail?: string;

  constructor(code: UstxErrorCode, message: string, detail?: string) {
    super(message);
    this.name = "UstxError";
    this.code = code;
    this.detail = detail;
  }
}
