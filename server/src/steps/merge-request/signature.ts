/**
 * A line that Claude Code adds to a description: `Generated with [Claude Code](<url>)` or `Generated with Claude Code`,
 * with or without the robot sign in front. The line break that ends it goes with it; at the end of the text, the one
 * before it.
 */
const SIGNATURE_LINE = /^[ \t]*(?:\u{1F916}[ \t]*)?Generated with (?:\[Claude Code\]\([^)\s]*\)|Claude Code)[ \t\r]*$/u;

/** The text without the signature lines, every other line as it is. It does not trim; the caller does. */
export function withoutSignature(text: string): string {
  return text
    .split('\n')
    .filter((line) => !SIGNATURE_LINE.test(line))
    .join('\n');
}
