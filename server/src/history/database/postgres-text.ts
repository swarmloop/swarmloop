/** A JSON escape of U+0000 (`\u0000`) that no backslash escapes; `$1` is the even run of backslashes before it. */
const ESCAPED_NUL = /(?<!\\)((?:\\\\)*)\\u0000/g;

/**
 * PostgreSQL text cannot hold U+0000, so each one becomes U+FFFD, the replacement character. A text of JSON holds it
 * as the six characters `\u0000`, which PostgreSQL's jsonb refuses; that escape is replaced too. An escaped backslash
 * followed by `u0000` is not a NUL and stays.
 */
export function postgresText(value: string): string {
  return value.replaceAll('\u0000', '�').replace(ESCAPED_NUL, '$1�');
}
