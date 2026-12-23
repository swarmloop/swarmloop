import { gitDetail } from '../../git/git';
import { authorRefusalOfAnyHost, codeHostLabel, pushRejectionOfAnyHost } from './rules';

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

  describe('author refusal', () => {
    const privacy = '! [remote rejected] HEAD -> feature/x (push declined due to email privacy restrictions)';
    const repositoryRule = '! [remote rejected] HEAD -> feature/x (push declined due to repository rule violations)';

    it('reads GitHub email privacy as an author refusal with no address, and still as the push rejection line', () => {
      expect(pushRejectionOfAnyHost(['fatal: could not push', privacy])).toBe(privacy);
      expect(authorRefusalOfAnyHost(privacy)).toEqual({ address: null });
    });

    it('reads a refused name as no author refusal', () => {
      expect(authorRefusalOfAnyHost(repositoryRule)).toBeUndefined();
    });

    it("reads the address that GitLab's committer refusal quotes", () => {
      const line =
        "remote: GitLab: You cannot push commits for 'dev@example.com'. You can only push commits if the committer email is one of your own verified emails.";
      expect(authorRefusalOfAnyHost(line)).toEqual({ address: 'dev@example.com' });
    });

    it("reads the address that GitLab's author push rules quote", () => {
      expect(authorRefusalOfAnyHost("remote: GitLab: Author 'dev@example.com' is not a member of team")).toEqual({
        address: 'dev@example.com',
      });
      expect(authorRefusalOfAnyHost("remote: GitLab: Commit author's email 'dev@example.com' does not follow")).toEqual(
        {
          address: 'dev@example.com',
        },
      );
    });

    it('reads a GitLab line that is not about an address as no author refusal', () => {
      expect(
        authorRefusalOfAnyHost('remote: GitLab: You are not allowed to push code to protected branches'),
      ).toBeUndefined();
    });
  });

  it('gives the label of a host by name and nothing for an unknown name', () => {
    expect(codeHostLabel('github')).toBe('GitHub');
    expect(codeHostLabel('gitlab')).toBe('GitLab');
    expect(codeHostLabel('other')).toBeNull();
  });
});
