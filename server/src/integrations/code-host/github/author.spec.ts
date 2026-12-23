import { HostUnavailable } from '../../../core/errors/swarmloop-error';
import { githubAuthor } from './author';

const ROOT = 'https://api.github.example';

/** A read that answers by url and keeps every url it was asked for. */
function reader(answer: (url: string) => unknown): { read: (url: string) => Promise<unknown>; urls: string[] } {
  const urls: string[] = [];
  const read = async (url: string): Promise<unknown> => {
    urls.push(url);
    return answer(url);
  };
  return { read, urls };
}

describe('githubAuthor', () => {
  it('gives the no-reply address and the name of an account with an id', async () => {
    const { read, urls } = reader(() => ({ id: 7, login: 'Robin', name: ' Robin Hood ' }));
    expect(await githubAuthor(read, ROOT, 'robin', 'github.example')).toEqual({
      name: 'Robin Hood',
      email: '7+Robin@users.noreply.github.example',
    });
    expect(urls).toEqual([`${ROOT}/users/robin`]);
  });

  it('gives no address for an account with no id, and never asks for the email of the connection', async () => {
    const { read, urls } = reader(() => ({ login: 'robin', name: 'Robin Hood' }));
    expect(await githubAuthor(read, ROOT, 'robin', 'github.example')).toEqual({ name: 'Robin Hood', email: null });
    expect(urls.some((url) => url.includes('/user/') || url.endsWith('/user'))).toBe(false);
  });

  it('gives no name and no address for an account the host does not show', async () => {
    const { read, urls } = reader(() => null);
    expect(await githubAuthor(read, ROOT, 'robin', 'github.example')).toEqual({ name: null, email: null });
    expect(urls).toEqual([`${ROOT}/users/robin`]);
  });

  it('lets an outage of the host through, so the run waits', async () => {
    const outage = new HostUnavailable('github.example', 'HTTP 503', '2026-12-23T16:00:00.000Z');
    const { read } = reader(() => {
      throw outage;
    });
    await expect(githubAuthor(read, ROOT, 'robin', 'github.example')).rejects.toBe(outage);
  });
});
