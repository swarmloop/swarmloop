import { character, textPosition } from '../database/sql-dialect';

/** How much of a prompt is read for the name and the title: both use only its first lines. */
const PROMPT_PREFIX = 4096;

/**
 * The prompt a name and a title need: its first 4096 characters when the first line that has text besides markdown
 * marks ends inside them (a newline follows the first character that is no mark), else the whole text.
 */
export const PROMPT_FOR_TITLE = `CASE WHEN ${textPosition(`ltrim(substr(run.prompt, 1, ${PROMPT_PREFIX}), :marks)`, character(10))} > 0
  THEN substr(run.prompt, 1, ${PROMPT_PREFIX}) ELSE run.prompt END`;

/**
 * The characters `hasTitleText` takes for markdown marks and blanks: a line made only of them has no text a title can
 * be taken from. SQL strips them from the left of a prompt, so the prompt that stats read is cut where `hasTitleText`
 * would find the first title line.
 */
export const TITLE_MARK_CHARACTERS =
  '#>*`-_' +
  // Every character that a regular expression's `\s` matches.
  ' \t\n\v\f\r' +
  '\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';
