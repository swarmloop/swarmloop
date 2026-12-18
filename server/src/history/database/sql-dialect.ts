/** The SQL that differs between engines, in its PostgreSQL form. Every fragment is text to place in a statement. */

/** The key path of a dotted path such as 'a.b', as a PostgreSQL text array literal. */
function keyPath(path: string): string {
  return `'{${path.split('.').join(',')}}'`;
}

/** The text at a dotted key path of a JSON text, such as 'a.b'. */
export function jsonText(expr: string, path: string): string {
  return `((${expr})::jsonb #>> ${keyPath(path)})`;
}

/** The number at a dotted key path of a JSON text. */
export function jsonNumber(expr: string, path: string): string {
  return `(${jsonText(expr, path)})::double precision`;
}

/** True when the text is valid JSON. */
export function isJson(expr: string): string {
  return `((${expr}) IS JSON)`;
}

/** The elements of a JSON list as rows of a table named `alias`, with the column `value`. */
export function jsonArrayElements(expr: string, alias: string): string {
  return `jsonb_array_elements((${expr})::jsonb) AS ${alias}(value)`;
}

/** A JSON object text built from [key, expression] pairs. */
export function jsonObject(pairs: ReadonlyArray<readonly [string, string]>): string {
  return `jsonb_build_object(${pairs.map(([key, value]) => `'${key}', ${value}`).join(', ')})::text`;
}

/** The 1-based position of `needle` in `haystack`, 0 when absent. */
export function textPosition(haystack: string, needle: string): string {
  return `strpos(${haystack}, ${needle})`;
}

/** The character with a code point. */
export function character(code: number): string {
  return `chr(${code})`;
}

/** The values of a group joined by the character with `separatorCode`. */
export function joinedText(expr: string, separatorCode: number): string {
  return `string_agg(${expr}, ${character(separatorCode)})`;
}

/** The minutes from `earlier` to `later`, two ISO times. */
export function minutesBetween(later: string, earlier: string): string {
  return `EXTRACT(EPOCH FROM (${later}::timestamptz - ${earlier}::timestamptz)) / 60`;
}

/** A case-insensitive pattern match. */
export function likeAnyCase(expr: string, pattern: string): string {
  return `${expr} ILIKE ${pattern}`;
}
