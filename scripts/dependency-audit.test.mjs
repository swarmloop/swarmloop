import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auditLockfiles } from './dependency-audit.mjs';

const answer = (report, status = 0) => ({ status, stdout: JSON.stringify(report) });
const audit = (runs) =>
  auditLockfiles({ list: () => Object.keys(runs).map((dir) => `${dir}/package-lock.json`), run: (dir) => runs[dir] });
const vuln = (severity, fixAvailable, title = 'Prototype pollution') => ({
  vulnerabilities: { lodash: { severity, fixAvailable, via: [{ title, url: 'https://example.test/advisory' }] } },
});

test('a source that does not answer fails with the reason', () => {
  const cases = [
    answer({ error: { code: 'ENOTFOUND', summary: 'registry unreachable' } }, 1),
    { status: 1, stdout: 'npm ERR! network' },
    { status: 0, stdout: '' },
  ];
  for (const result of cases) {
    const { exitCode, lines } = audit({ a: result });
    assert.equal(exitCode, 1);
    assert.match(lines[0], /^a: could not look at the advisory source: .+/);
  }
  assert.match(audit({ a: cases[0] }).lines[0], /registry unreachable/);
});

test('a high or critical advisory with a fix fails and names package, severity and advisory', () => {
  for (const severity of ['high', 'critical']) {
    const { exitCode, lines } = audit({ a: answer(vuln(severity, { name: 'lodash', version: '4.17.21' }), 1) });
    assert.equal(exitCode, 1);
    assert.match(lines[0], new RegExp(`lodash is ${severity}: Prototype pollution`));
  }
});

test('a clean report passes', () => {
  const { exitCode } = audit({ a: answer({ vulnerabilities: {} }) });
  assert.equal(exitCode, 0);
});

test('a moderate advisory, or one with no fix, passes', () => {
  assert.equal(audit({ a: answer(vuln('moderate', true), 1) }).exitCode, 0);
  assert.equal(audit({ a: answer(vuln('high', false), 1) }).exitCode, 0);
});

test('one failing lockfile fails the run and only it is listed as failing', () => {
  const { exitCode, lines } = audit({ a: answer({ vulnerabilities: {} }), b: answer(vuln('high', true), 1) });
  assert.equal(exitCode, 1);
  assert.equal(lines.filter((line) => line.includes('lodash')).length, 1);
  assert.match(lines.join('\n'), /b: lodash/);
});
