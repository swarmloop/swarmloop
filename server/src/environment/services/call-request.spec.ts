import { parseExecRequest, parseRestartRequest } from './call-request';

const refusal = (result: ReturnType<typeof parseExecRequest>): string => (result.ok ? '' : result.error);

describe('parseExecRequest', () => {
  it('parses a full body with its values', () => {
    const body = {
      service: 'db',
      args: ['php', 'bin/console', 'cleanup'],
      input: '',
      env: { TZ: 'UTC', EMPTY: '' },
      timeoutMs: 5000,
    };
    expect(parseExecRequest(body)).toEqual({ ok: true, value: body });
  });

  it('gives a minimal body the default time limit of 60 s', () => {
    expect(parseExecRequest({ service: 'db', args: ['ls'] })).toEqual({
      ok: true,
      value: { service: 'db', args: ['ls'], timeoutMs: 60_000 },
    });
  });

  it('refuses a body that is not an object', () => {
    expect(parseExecRequest('ls').ok).toBe(false);
    expect(parseExecRequest(null).ok).toBe(false);
  });

  it.each([
    ['an empty list of arguments', { service: 'db', args: [] }, 'args'],
    ['an argument that is not a string', { service: 'db', args: ['ls', 1] }, 'args'],
    ['an environment name that is not a name', { service: 'db', args: ['ls'], env: { '1A': 'x' } }, '1A'],
    ['an environment value that is not a string', { service: 'db', args: ['ls'], env: { A: 1 } }, 'A'],
    ['a time limit over 600 s', { service: 'db', args: ['ls'], timeoutMs: 600_001 }, 'timeoutMs'],
    ['a time limit of 0', { service: 'db', args: ['ls'], timeoutMs: 0 }, 'timeoutMs'],
    ['an input that is not a string', { service: 'db', args: ['ls'], input: 3 }, 'input'],
    ['a missing service', { args: ['ls'] }, 'service'],
    ['an empty service', { service: '', args: ['ls'] }, 'service'],
    ['an unknown key', { service: 'db', args: ['ls'], shell: true }, 'shell'],
  ])('refuses %s and names the field', (_what, body, field) => {
    const result = parseExecRequest(body);
    expect(result.ok).toBe(false);
    expect(refusal(result)).toContain(field);
  });
});

describe('parseRestartRequest', () => {
  it('parses a body with a service', () => {
    expect(parseRestartRequest({ service: 'db' })).toEqual({ ok: true, value: { service: 'db' } });
  });

  it('refuses a body without a service and names it', () => {
    const result = parseRestartRequest({});
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.error).toContain('service');
  });

  it('refuses an unknown key', () => {
    expect(parseRestartRequest({ service: 'db', args: ['ls'] }).ok).toBe(false);
  });
});
