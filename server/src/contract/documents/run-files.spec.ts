import { fileRoute } from './run-files';

describe('fileRoute', () => {
  it('builds the route of a plain file', () => {
    expect(fileRoute('run-1', 'attachments', 'a.png')).toBe('/files/run-1/attachments/a.png');
  });

  it('encodes spaces, unicode and a reserved character of a name', () => {
    expect(fileRoute('run-1', 'images', 'my shot é#1.png')).toBe('/files/run-1/images/my%20shot%20%C3%A9%231.png');
  });

  it('keeps the folders of a name as separate encoded segments, so it cannot escape', () => {
    expect(fileRoute('run-1', 'images', 'plan/1/home 1x2.png')).toBe('/files/run-1/images/plan/1/home%201x2.png');
  });
});
