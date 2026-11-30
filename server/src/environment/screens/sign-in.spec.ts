import type { ScreensConfig } from '../image/manifest-types';
import { signInOf, type ExecResult } from './sign-in';

const pages = [{ name: 'home', path: '/', sizes: [{ width: 1440, height: 900 }], paths: ['src'] }];
const screens = (signIn?: ScreensConfig['signIn']): ScreensConfig => ({
  serve: 'npm run serve',
  url: 'http://localhost:3000',
  pages,
  ...(signIn ? { signIn } : {}),
});

function deps(exec: ExecResult = { exitCode: 0, tail: '' }, file: string | Error = '{"cookies":[],"origins":[]}') {
  const commands: { command: string; env: Record<string, string> }[] = [];
  return {
    commands,
    deps: {
      base: 'http://10.9.0.7:3000',
      exec: (command: string, env: Record<string, string>) => {
        commands.push({ command, env });
        return Promise.resolve(exec);
      },
      session: {
        containerPath: '/tmp/session.json',
        read: () => (file instanceof Error ? Promise.reject(file) : Promise.resolve(file)),
      },
    },
  };
}

describe('signInOf', () => {
  it('asks for nothing when the app starts signed in', async () => {
    const { deps: given, commands } = deps();
    const result = await signInOf(screens(), given);
    expect(result).toMatchObject({ ok: true });
    expect(result).not.toHaveProperty('form');
    expect(result).not.toHaveProperty('session');
    expect(commands).toEqual([]);
  });

  it('gives the form of the sign-in page with the fields and the button the config names', async () => {
    const { deps: given, commands } = deps();
    const result = await signInOf(
      screens({ page: '/login', fields: { '#user': 'test', '#pass': 'fixture' }, submit: '#go' }),
      given,
    );
    expect(result).toMatchObject({
      ok: true,
      form: { url: 'http://10.9.0.7:3000/login', fields: { '#user': 'test', '#pass': 'fixture' }, submit: '#go' },
    });
    expect(commands).toEqual([]);
  });

  it('runs the command in the serve container with the session file and loads the state it wrote', async () => {
    const { deps: given, commands } = deps();
    const result = await signInOf(screens({ command: 'node sign-in.mjs' }), given);
    expect(commands).toEqual([{ command: 'node sign-in.mjs', env: { SWARMLOOP_SESSION_FILE: '/tmp/session.json' } }]);
    expect(result).toMatchObject({ ok: true, session: { cookies: [], origins: [] } });
  });

  it('fails with the output of a command that exits non-zero', async () => {
    const { deps: given } = deps({ exitCode: 2, tail: 'no such user' });
    const result = await signInOf(screens({ command: 'node sign-in.mjs' }), given);
    expect(result.ok).toBe(false);
    expect(result.log).toContain('exit 2');
    expect(result.log).toContain('no such user');
  });

  it('fails with the output when the command wrote no session file', async () => {
    const { deps: given } = deps({ exitCode: 0, tail: 'done' }, new Error('ENOENT'));
    const result = await signInOf(screens({ command: 'node sign-in.mjs' }), given);
    expect(result.ok).toBe(false);
    expect(result.log).toContain('wrote no session file');
    expect(result.log).toContain('done');
  });

  it('fails when the session file is not a storage state', async () => {
    const { deps: given } = deps({ exitCode: 0, tail: '' }, 'not json');
    expect((await signInOf(screens({ command: 'x' }), given)).ok).toBe(false);
    const list = deps({ exitCode: 0, tail: '' }, '[]');
    expect((await signInOf(screens({ command: 'x' }), list.deps)).ok).toBe(false);
  });
});
