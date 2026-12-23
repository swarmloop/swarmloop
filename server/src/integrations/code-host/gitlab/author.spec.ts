import { HostUnavailable } from '../../../core/errors/swarmloop-error';
import { gitlabAuthor } from './author';

const ROOT = 'https://gitlab.example';

/** A read that answers by url and keeps every url it was asked for. */
function reader(answer: (url: string) => unknown): { read: (url: string) => Promise<unknown>; urls: string[] } {
  const urls: string[] = [];
  const read = async (url: string): Promise<unknown> => {
    urls.push(url);
    return answer(url);
  };
  return { read, urls };
}

describe('gitlabAuthor', () => {
  it('gives the no-reply address and the name of the account with that username', async () => {
    const { read, urls } = reader(() => [
      { id: 3, username: 'robin2', name: 'Other' },
      { id: 7, username: 'robin', name: ' Robin Hood ' },
    ]);
    expect(await gitlabAuthor(read, ROOT, 'robin', 'gitlab.example')).toEqual({
      name: 'Robin Hood',
      email: '7-robin@users.noreply.gitlab.example',
    });
    expect(urls).toEqual([`${ROOT}/api/v4/users?username=robin`]);
  });

  it('gives no address for an account with no id, and never asks for the email of the connection', async () => {
    const { read, urls } = reader(() => [{ username: 'robin', name: 'Robin Hood' }]);
    expect(await gitlabAuthor(read, ROOT, 'robin', 'gitlab.example')).toEqual({ name: 'Robin Hood', email: null });
    expect(urls.some((url) => url.includes('/user?') || url.includes('/user/'))).toBe(false);
  });

  it('gives no name and no address for an account the host does not show', async () => {
    const { read, urls } = reader(() => null);
    expect(await gitlabAuthor(read, ROOT, 'robin', 'gitlab.example')).toEqual({ name: null, email: null });
    expect(urls).toEqual([`${ROOT}/api/v4/users?username=robin`]);
  });

  it('lets an outage of the host through, so the run waits', async () => {
    const outage = new HostUnavailable('gitlab.example', 'HTTP 503', '2026-12-23T16:00:00.000Z');
    const { read } = reader(() => {
      throw outage;
    });
    await expect(gitlabAuthor(read, ROOT, 'robin', 'gitlab.example')).rejects.toBe(outage);
  });
});
