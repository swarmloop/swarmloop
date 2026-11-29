/** The line that marks the start of each launch in a step's output file. */
const LAUNCH_MARKER = 'process started';

/** The output so far followed by the marker line of a new launch, on a line of its own. */
export function withLaunchMarker(prior: string): string {
  const separator = prior.length === 0 || prior.endsWith('\n') ? '' : '\n';
  return `${prior}${separator}${LAUNCH_MARKER}\n`;
}

/** Whether a line of the output file is the marker of a launch. */
export function isLaunchMarker(line: string): boolean {
  return line.trim() === LAUNCH_MARKER;
}

/** The text without any marker line (the marker and its line break). */
export function withoutLaunchMarkers(text: string): string {
  return text.split(`${LAUNCH_MARKER}\n`).join('');
}
