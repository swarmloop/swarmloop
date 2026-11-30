import { lstat, readFile } from 'fs/promises';
import type { ScreensConfig } from '../image/manifest-types';
import type { SignInForm, StorageState } from '../../sandbox/render/sign-in-form';

/** The result of a command run in the serve container. `tail` marks what it leaves out. */
export interface ExecResult {
  exitCode: number;
  tail: string;
}

export type ServeExec = (command: string, env: Record<string, string>) => Promise<ExecResult>;

/** What the renderer is given to sign in: a form to submit, a saved session, or nothing when the app starts signed in. */
type SignInResult = { ok: true; form?: SignInForm; session?: StorageState; log: string } | { ok: false; log: string };

interface SignInDeps {
  /** The app's address as the renderer reaches it. */
  base: string;
  exec: ServeExec;
  /** The file a sign-in command writes the browser's storage state to. */
  session: { containerPath: string; hostPath: string };
}

async function runCommand(command: string, deps: SignInDeps): Promise<SignInResult> {
  const done = await deps.exec(command, { SWARMLOOP_SESSION_FILE: deps.session.containerPath });
  if (done.exitCode !== 0) {
    return { ok: false, log: `sign-in command failed (exit ${done.exitCode}):\n${done.tail}` };
  }
  let text: string;
  try {
    if ((await lstat(deps.session.hostPath)).isSymbolicLink()) {
      return {
        ok: false,
        log: `sign-in command wrote a session file that is a symlink, refused:\n${done.tail}`,
      };
    }
    text = await readFile(deps.session.hostPath, 'utf8');
  } catch {
    return { ok: false, log: `sign-in command wrote no session file (${deps.session.containerPath}):\n${done.tail}` };
  }
  try {
    const state: unknown = JSON.parse(text);
    if (typeof state !== 'object' || state === null || Array.isArray(state)) {
      throw new Error('not an object');
    }
    return { ok: true, session: state as StorageState, log: 'signed in with the session the sign-in command wrote' };
  } catch {
    return {
      ok: false,
      log: `sign-in command wrote a session file that is not a browser storage state:\n${done.tail}`,
    };
  }
}

/**
 * How the renderer signs in, from the project's own config only: nothing, the form with the fields it names, or the
 * session its command writes inside the serve container.
 */
export async function signInOf(screens: ScreensConfig, deps: SignInDeps): Promise<SignInResult> {
  const signIn = screens.signIn;
  if (!signIn) {
    return { ok: true, log: 'sign-in: none, the app starts signed in' };
  }
  if ('command' in signIn) {
    return runCommand(signIn.command, deps);
  }
  const form = { url: new URL(signIn.page, deps.base).toString(), fields: signIn.fields, submit: signIn.submit };
  return { ok: true, form, log: `sign-in: the form at ${signIn.page}` };
}
