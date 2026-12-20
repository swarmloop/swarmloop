import { gitDetail } from '../../git/git';
import { codeHostLabel, pushRejectionOfAnyHost } from './rules';

describe('code host rules', () => {
  describe('push rejection', () => {
    const github = '! [remote rejected] main -> main (hook declined)';
    const gitlab = 'remote: GitLab: You are not allowed to push';
    const lines = (...rows: string[]): string => rows.join('\n');

    it('picks a GitHub rejection line', () => {
      expect(gitDetail(new Error(lines('fatal: could not push', github)))).toBe(github);
    });

    it('picks a GitLab line ahead of a fatal line', () => {
      expect(gitDetail(new Error(lines(gitlab, 'fatal: the remote end hung up')))).toBe(gitlab);
    });

    it('picks the earlier line when both hosts have one', () => {
      expect(pushRejectionOfAnyHost([gitlab, github])).toBe(gitlab);
      expect(pushRejectionOfAnyHost([github, gitlab])).toBe(github);
    });

    it('falls back to the fatal line when no host explains the push', () => {
      expect(gitDetail(new Error(lines('hint: try again', 'fatal: unable to access')))).toBe('fatal: unable to access');
      expect(pushRejectionOfAnyHost(['fatal: unable to access'])).toBeUndefined();
    });
  });

  it('gives the label of a host by name and nothing for an unknown name', () => {
    expect(codeHostLabel('github')).toBe('GitHub');
    expect(codeHostLabel('gitlab')).toBe('GitLab');
    expect(codeHostLabel('other')).toBeNull();
  });
});
