import { withoutLaunchMarkers } from './legacy-output-name';

describe('legacy output names', () => {
  it('drops the launch marker lines and keeps the rest', () => {
    expect(withoutLaunchMarkers('process started\nhello\nprocess started\nworld\n')).toBe('hello\nworld\n');
    expect(withoutLaunchMarkers('no marker here')).toBe('no marker here');
  });
});
