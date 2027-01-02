import type { RunCheckFileView, RunReportView } from '@contract/documents/run-files';
import { archiveRoute, REPORT_POLICY } from '@contract/documents/run-files';

/** The check of the working run that kept a report: its third command, in its fourth checks attempt. */
const AT = { attempt: 4, repo: 'swarmloop', index: 2 };
const COMMAND = 'npm run test:browser';

/** The test names and results of the report, the way a project's own test report lists them. */
const ROWS: [string, string, string][] = [
  ['passed', 'run page › shows the flow board by phase', '4.1 s'],
  ['passed', 'run page › opens a check’s report in its frame', '3.2 s'],
  ['passed', 'backlogs › links the newest report of a closing task', '2.7 s'],
  ['passed', 'overview › draws the milestone ring', '1.9 s'],
  ['passed', 'runs › groups the table by the day each ended', '2.2 s'],
  ['passed', 'settings › saves an agent’s model', '1.4 s'],
  ['skipped', 'run states › waits for a person on a usage limit', '0 s'],
  ['passed', 'run states › shows a returned run', '2.0 s'],
  ['passed', 'backlogs › drags a task to change the order', '3.6 s'],
  ['skipped', 'settings › connects a code host', '0 s'],
];

/**
 * What the report's script tries: the dashboard's API, an address outside, the page around it. It writes what each gave into
 * the page, so a test can read it. A frame sandboxed to an origin of its own is refused all three.
 */
const PROBE = `
const result = { api: '', out: '', parent: '' };
const tries = [
  fetch('/swarmloop-api/overview').then(() => { result.api = 'got data'; }, () => { result.api = 'blocked'; }),
  fetch('https://example.test/ping', { mode: 'no-cors' }).then(() => { result.out = 'reached'; }, () => { result.out = 'blocked'; }),
];
try { void window.parent.document.title; result.parent = 'reached'; } catch { result.parent = 'blocked'; }
Promise.all(tries).then(() => {
  document.getElementById('probe').textContent = JSON.stringify(result);
  document.documentElement.dataset.probed = 'yes';
});
// And, when a test presses the hidden button, its own frame sent to an address out, which the dashboard's frame policy refuses.
document.getElementById('leave').addEventListener('click', () => { location.href = 'https://example.test/leave'; });`;

/** The report's own page: its own look and print style, a picture of its own folder, and the script that probes the frame. */
function reportHtml(): string {
  const rows = ROWS.map(
    ([result, name, time]) =>
      `<tr><td class="${result}">${result}</td><td>${name}</td><td class="time">${time}</td></tr>`,
  ).join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Test report</title>
<style>
body { margin: 0; padding: 24px; font: 13px/1.4 "Helvetica Neue", Arial, sans-serif; color: #1c1c1c; background: #faf8f4; }
header { display: flex; justify-content: space-between; align-items: baseline; padding-bottom: 12px; border-bottom: 1px solid #e0ddd6; }
h1 { margin: 0; font-size: 17px; }
.meta { color: #6b6b6b; font-size: 12px; }
.pills { display: flex; flex-wrap: wrap; gap: 8px; margin: 14px 0; }
.pill { padding: 3px 10px; border-radius: 12px; background: #e8eaee; }
.pill.ok { background: #d9f2e0; color: #176b34; }
.pill.bad { background: #fde4e4; color: #a12a2a; }
table { width: 100%; border-collapse: collapse; }
td { padding: 9px 6px; border-bottom: 1px solid #e0ddd6; }
td.passed { color: #176b34; width: 80px; }
td.skipped { color: #6b6b6b; width: 80px; }
td.time { text-align: right; color: #6b6b6b; width: 60px; }
@media (max-width: 480px) {
  body { padding: 16px; font-size: 12.5px; }
  td { padding: 7px 4px; }
  td.passed, td.skipped { width: 56px; }
  td.time { width: 44px; }
}
@media print {
  body { background: #fff; padding: 0; }
  .pill { border: 1px solid #999; background: none; color: #000; }
  tr { break-inside: avoid; }
}
</style>
</head>
<body>
<header><h1>Test report</h1><span class="meta">dashboard · 24 Dec 2026, 09:41</span></header>
<div class="pills"><span class="pill ok">46 passed</span><span class="pill">2 skipped</span><span class="pill bad">0 failed</span><span class="pill">4 min 12 s</span></div>
<table>
${rows}
</table>
<img id="own-picture" src="own.png" width="1" height="1" alt="" style="opacity: 0; position: absolute">
<pre id="probe" hidden></pre>
<button id="leave" hidden>Leave</button>
<script>${PROBE}</script>
</body>
</html>
`;
}

/** The report's data file, one of the files its folder holds. */
const REPORT_DATA = { passed: 46, skipped: 2, failed: 0, seconds: 252 };

/** The files the check's folder holds: two screenshots, the page, its data and eight files of results. */
const NAMES: [RunCheckFileView['kind'], string][] = [
  ['image', 'looks/run/working-1440x900-light.png'],
  ['image', 'looks/run/working-390x844-light.png'],
  ['page', 'index.html'],
  ['data', 'data.json'],
  ...Array.from({ length: 8 }, (_, shard): [RunCheckFileView['kind'], string] => [
    'data',
    `results/shard-${shard + 1}.json`,
  ]),
];

const folderOf = (key: string): string => `/files/${key}/images/check-files/${AT.attempt}/${AT.repo}/${AT.index}`;

/** The kept files of the working run's report check, with the routes that serve them. */
export function reportFiles(key: string): RunCheckFileView[] {
  return NAMES.map(([kind, name]) => ({ ...AT, command: COMMAND, kind, name, path: `${folderOf(key)}/${name}` }));
}

/** The run of the board's newest merged task: the milestone card links its report. */
export const REPORT_RUN_KEY = 'run-f140';

/** The report the working run kept. */
export function reportView(key: string): RunReportView {
  return { ...AT, command: COMMAND, path: `${folderOf(key)}/index.html`, archive: archiveRoute(key, AT) };
}

interface ReportAnswer {
  status: number;
  body: unknown;
  headers: Record<string, string>;
}

/** An empty zip: the end record alone. */
const EMPTY_ZIP = Buffer.concat([Buffer.from([0x50, 0x4b, 0x05, 0x06]), Buffer.alloc(18)]);

/** The answer for a file of the report's folder, carrying the policy the server puts on every file; undefined for any other path. */
export function reportAnswer(key: string, pathname: string, picture: Buffer): ReportAnswer | undefined {
  const prefix = `${folderOf(key)}/`;
  if (pathname === archiveRoute(key, AT)) {
    return {
      status: 200,
      body: EMPTY_ZIP,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${key}-check-2-files.zip"`,
      },
    };
  }
  if (!pathname.startsWith(prefix)) return undefined;
  const policy = { 'Content-Security-Policy': REPORT_POLICY };
  switch (pathname.slice(prefix.length)) {
    case 'index.html':
      return { status: 200, body: reportHtml(), headers: { ...policy, 'Content-Type': 'text/html; charset=utf-8' } };
    case 'data.json':
      return {
        status: 200,
        body: JSON.stringify(REPORT_DATA),
        headers: { ...policy, 'Content-Type': 'application/json' },
      };
    case 'own.png':
      return { status: 200, body: picture, headers: policy };
    default:
      return undefined;
  }
}
