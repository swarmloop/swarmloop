// Audits every tracked package-lock.json with `npm audit` and fails on a high or critical advisory with a fix available.
// A source that does not answer is a failure, never a pass.
// Usage: node scripts/dependency-audit.mjs
import { spawnSync } from 'node:child_process';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const serious = new Set(['high', 'critical']);

function listLockfiles() {
  const out = spawnSync('git', ['ls-files', '--', ':(glob)**/package-lock.json'], { encoding: 'utf8' });
  if (out.status !== 0) throw new Error(`git ls-files failed: ${out.stderr}`);
  return out.stdout.split('\n').filter(Boolean);
}

function runAudit(dir) {
  const out = spawnSync('npm', ['audit', '--json', '--package-lock-only'], { cwd: dir, encoding: 'utf8' });
  return { status: out.status, stdout: out.stdout ?? '', stderr: out.stderr ?? '' };
}

function parseReport(stdout) {
  try {
    return JSON.parse(stdout);
  } catch {
    return undefined;
  }
}

// The reason the source did not answer, or undefined when the report is usable.
function unanswered({ status }, report) {
  if (report === undefined) return `output is not JSON (exit ${status})`;
  if (report.error) return report.error.summary ?? report.error.code ?? 'npm returned an error';
  if (typeof report.vulnerabilities !== 'object' || report.vulnerabilities === null)
    return 'report has no vulnerabilities list';
  return undefined;
}

function advisories(via) {
  const named = via.filter((item) => typeof item === 'object').map((item) => item.title ?? item.url);
  return named.length > 0 ? named.join('; ') : via.join('; ');
}

function failuresOf(dir, report) {
  return Object.entries(report.vulnerabilities)
    .filter(([, v]) => serious.has(v.severity) && v.fixAvailable)
    .map(([name, v]) => `${dir}: ${name} is ${v.severity}: ${advisories(v.via ?? [])}`);
}

function auditOne(dir, run) {
  const result = run(dir);
  const report = parseReport(result.stdout);
  const reason = unanswered(result, report);
  if (reason) return [`${dir}: could not look at the advisory source: ${reason}`];
  return failuresOf(dir, report);
}

export function auditLockfiles({ list, run }) {
  const lines = [];
  let failed = false;
  for (const lockfile of list()) {
    const dir = dirname(lockfile);
    const failures = auditOne(dir, run);
    if (failures.length > 0) failed = true;
    lines.push(...(failures.length > 0 ? failures : [`${dir}: no high or critical advisory with a fix available`]));
  }
  return { exitCode: failed ? 1 : 0, lines };
}

function main() {
  const { exitCode, lines } = auditLockfiles({ list: listLockfiles, run: runAudit });
  console.log(lines.join('\n'));
  return exitCode;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main();
