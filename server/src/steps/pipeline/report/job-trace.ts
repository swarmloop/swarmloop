import { markedTail } from '../../../core/output/run-logs';

const READABLE_LINES = 200;
const READABLE_CHARS = 20000;

/**
 * The cleaned lines of a job trace up to the end of the step that failed.
 * A log with section markers ends where its script section ends; a log with step groups ends at the last error line of the step that reported the first error, before the next step's group line.
 * A log with neither marker is kept whole.
 */
export function wholeJobTrace(raw: string): string[] {
  const rawLines = raw.split(/\r?\n/);
  const section = rawLines.findIndex((line) => line.includes('section_end:') && line.includes('step_script'));
  const end = section >= 0 ? section + 1 : failedStepEnd(rawLines);
  return cleanTrace(rawLines.slice(0, end).join('\n'));
}

/** The line count of a log with step groups up to the last error line of the first failed step; the whole log when it has no error line. */
function failedStepEnd(lines: string[]): number {
  const first = lines.findIndex((line) => line.includes('##[error]'));
  if (first < 0) return lines.length;
  const next = lines.findIndex((line, index) => index > first && line.includes('##[group]'));
  const stop = next < 0 ? lines.length : next;
  for (let index = stop - 1; index >= first; index -= 1) {
    if (lines[index].includes('##[error]')) return index + 1;
  }
  return lines.length;
}

/** The end of a job trace; with `log` (where the whole trace is saved) a cut end starts with a mark. */
export function readableJobTrace(raw: string, log?: string): string {
  const lines = wholeJobTrace(raw);
  if (log === undefined) {
    return lines.slice(-READABLE_LINES).join('\n').slice(-READABLE_CHARS);
  }
  return markedTail(lines, lines.length, READABLE_LINES, READABLE_CHARS, log);
}

function cleanTrace(raw: string): string[] {
  return (
    raw
      // eslint-disable-next-line no-control-regex -- strips terminal escape sequences that the job log carries
      .replace(/\u001b(?:\[[0-9;?]*[A-Za-z]|\][^\u0007]*(?:\u0007|\u001b\\))/g, '')
      .split(/\r?\n/)
      .map((line) => line.replace(/\r$/, '').replace(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z /, ''))
      .filter((line) => {
        const trimmed = line.trim();
        if (!trimmed || trimmed === 'trace truncated') {
          return false;
        }
        if (trimmed.includes('section_start:') || trimmed.includes('section_end:')) {
          return false;
        }
        if (/^[.*]+$/.test(trimmed) || /^\* test /.test(trimmed)) {
          return false;
        }
        if (/^Compiling \d+ files/.test(trimmed) || /^Generated /.test(trimmed)) {
          return false;
        }
        return true;
      })
  );
}
