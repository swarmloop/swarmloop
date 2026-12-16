/** The SQL that differs between engines, in its SQLite form. Every fragment is text to place in a statement. */

/** The text at a dotted key path of a JSON text, such as 'a.b'. */
export function jsonText(expr: string, path: string): string {
  return `json_extract(${expr}, '$.${path}')`;
}

/** The number at a dotted key path of a JSON text. */
export function jsonNumber(expr: string, path: string): string {
  return `json_extract(${expr}, '$.${path}')`;
}

/** True when the text is valid JSON. */
export function isJson(expr: string): string {
  return `json_valid(${expr})`;
}

/** The elements of a JSON list as rows of a table named `alias`, with the column `value`. */
export function jsonArrayElements(expr: string, alias: string): string {
  return `json_each(${expr}) AS ${alias}`;
}

/** A JSON object text built from [key, expression] pairs. */
export function jsonObject(pairs: ReadonlyArray<readonly [string, string]>): string {
  return `json_object(${pairs.map(([key, value]) => `'${key}', ${value}`).join(', ')})`;
}

/** The 1-based position of `needle` in `haystack`, 0 when absent. */
export function textPosition(haystack: string, needle: string): string {
  return `instr(${haystack}, ${needle})`;
}

/** The character with a code point. */
export function character(code: number): string {
  return `char(${code})`;
}

/** The values of a group joined by the character with `separatorCode`. */
export function joinedText(expr: string, separatorCode: number): string {
  return `group_concat(${expr}, ${character(separatorCode)})`;
}

/** The minutes from `earlier` to `later`, two ISO times. */
export function minutesBetween(later: string, earlier: string): string {
  return `(julianday(${later}) - julianday(${earlier})) * 1440`;
}

/** A case-insensitive pattern match. */
export function likeAnyCase(expr: string, pattern: string): string {
  return `${expr} LIKE ${pattern}`;
}
