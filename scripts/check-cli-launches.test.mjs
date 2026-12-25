import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launchFailure, unknownArgument } from './check-cli-launches.mjs';

const IMAGE = 'local/swarmloop-agent-cursor:ci';

test('reads the wording of Claude Code and Cursor', () => {
  assert.equal(unknownArgument("error: unknown option '--trust'"), "error: unknown option '--trust'");
});

test('reads the wording of Codex', () => {
  assert.equal(unknownArgument("error: unexpected argument '--foo' found"), "error: unexpected argument '--foo' found");
});

test('takes the line from among other output', () => {
  const output = [
    'Usage: agent [options]',
    "  error: unknown option '--list-models'  ",
    '(Did you mean --model?)',
  ].join('\n');
  assert.equal(unknownArgument(output), "error: unknown option '--list-models'");
});

test('reads a sign-in error as an argument the CLI knew', () => {
  assert.equal(unknownArgument('Authentication required'), null);
  assert.equal(unknownArgument('Error: not logged in'), null);
});

test('passes a launch that timed out', () => {
  assert.equal(launchFailure('claude', 'print', { image: IMAGE, status: null, error: { code: 'ETIMEDOUT' } }), null);
});

test('passes a launch that stopped at its sign-in error', () => {
  const result = { image: IMAGE, status: 1, stdout: '', stderr: 'Authentication required' };
  assert.equal(launchFailure('cursor', 'print', result), null);
});

test('fails when docker could not run the image, naming it', () => {
  const result = { image: IMAGE, status: 125, stdout: '', stderr: 'Unable to find image\n' };
  assert.equal(
    launchFailure('cursor', 'print', result),
    `cursor print: docker could not run ${IMAGE}: Unable to find image`,
  );
});

test('fails on an unknown argument, naming the runtime, the launch and the line', () => {
  const result = { image: IMAGE, status: 1, stdout: '', stderr: "error: unknown option '--trust'\n" };
  assert.equal(launchFailure('cursor', 'plan', result), "cursor plan: error: unknown option '--trust'");
});
