/** The line that marked the start of each launch in a step's output file, which older outputs still hold. */
const LAUNCH_MARKER = 'process started';

/** The text without any marker line (the marker and its line break). */
export function withoutLaunchMarkers(text: string): string {
  return text.split(`${LAUNCH_MARKER}\n`).join('');
}
