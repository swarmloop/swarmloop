import { isLaunchMarker, withLaunchMarker, withoutLaunchMarkers } from './launch-marker';

describe('launch marker', () => {
  it('writes the marker on a line of its own after the prior output', () => {
    expect(withLaunchMarker('')).toBe('process started\n');
    expect(withLaunchMarker('a\n')).toBe('a\nprocess started\n');
    expect(withLaunchMarker('a')).toBe('a\nprocess started\n');
  });

  it('recognises the marker line, ignoring the space around it', () => {
    expect(isLaunchMarker('  process started  ')).toBe(true);
    expect(isLaunchMarker('process exited 0')).toBe(false);
  });

  it('removes every marker with its line break', () => {
    expect(withoutLaunchMarkers('process started\nx\nprocess started\ny')).toBe('x\ny');
  });
});
