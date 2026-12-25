import { archiveRoute, fileRoute, REPORT_POLICY, REPORT_SANDBOX } from './run-files';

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

describe('archiveRoute', () => {
  it('builds the archive route of a check folder with each part encoded', () => {
    expect(archiveRoute('run 1', { attempt: 2, repo: 'org/web', index: 3 })).toBe(
      '/runs/run%201/check-files/2/org%2Fweb/3/archive',
    );
  });
});

describe('REPORT_POLICY', () => {
  const directives = new Map(REPORT_POLICY.split('; ').map((part) => [part.split(' ')[0], part.split(' ').slice(1)]));

  it('sandboxes a report with REPORT_SANDBOX and allows no other address', () => {
    expect(directives.get('sandbox')).toEqual(REPORT_SANDBOX.split(' '));
    expect(REPORT_SANDBOX.split(' ')).not.toContain('allow-same-origin');
    const sources = [...directives.entries()].filter(([name]) => name.endsWith('-src')).flatMap(([, list]) => list);
    expect(sources.filter((source) => !["'self'", "'unsafe-inline'", 'data:', 'blob:'].includes(source))).toEqual([]);
    expect(directives.get('form-action')).toEqual(["'none'"]);
    expect(directives.get('base-uri')).toEqual(["'none'"]);
  });
});
