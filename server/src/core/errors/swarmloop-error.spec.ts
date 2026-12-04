import { ERROR_CODES } from '../../contract/reasons/error-codes';
import {
  FetchFailed,
  GitCommandFailed,
  GitRulesError,
  HostUnavailable,
  RuntimeLimit,
  SwarmloopError,
  isHostOutage,
  isUsageLimit,
} from './swarmloop-error';

const host = new HostUnavailable('github.com', 'timeout', '2026-11-26T10:00:00.000Z');
const limit = new RuntimeLimit('limit', 'claude', '2026-11-26T11:00:00.000Z');

describe('GitRulesError', () => {
  it('names the host message and the refused name, and says where the rule goes', () => {
    const error = new GitRulesError('title must start with a ticket', 'feat: add x');
    expect(error.message).toBe('title must start with a ticket refuses feat: add x');
    expect(error.code).toBe(ERROR_CODES.GIT_RULES);
    expect(error.category).toBe('user');
    expect(error.hint).toBe('put the rule into .swarmloop.json');
  });
});

describe('GitCommandFailed', () => {
  it('is a SwarmloopError that keeps its message, exit code and time limit', () => {
    const error = new GitCommandFailed('repo push failed: fatal: x', 128, false);
    expect(error).toBeInstanceOf(SwarmloopError);
    expect(error.message).toBe('repo push failed: fatal: x');
    expect(error.exitCode).toBe(128);
    expect(error.timedOut).toBe(false);
  });
});

describe('isHostOutage', () => {
  it('is true for a HostUnavailable only', () => {
    expect(isHostOutage(host)).toBe(true);
    expect(isHostOutage(new FetchFailed('x'))).toBe(false);
    expect(isHostOutage(limit)).toBe(false);
    expect(isHostOutage({ code: 'HOST_UNAVAILABLE', message: 'x', retryAt: 't' })).toBe(false);
  });
});

describe('isUsageLimit', () => {
  it('is true for a RuntimeLimit only', () => {
    expect(isUsageLimit(limit)).toBe(true);
    expect(isUsageLimit(host)).toBe(false);
    expect(isUsageLimit({ code: 'RUNTIME_LIMIT', message: 'x', resumesAt: 't' })).toBe(false);
  });
});
