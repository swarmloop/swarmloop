import { withCommand } from '../../environment/checks/check-failures';
import { rebaseResolution } from '../../agent-result/definitions/implementation/rebase-resolution';
import { resultPromptFor } from '../../agent-result/result-prompt';
import { markedTail } from '../../core/output/run-logs';
import {
  hostConflictPrompt,
  implementAsk,
  implementFollowUp,
  implementImproveFollowUp,
  OWN_CONFLICT_LEAD,
  ownConflictPrompt,
  rebaseConflictPrompt,
} from './implement.prompts';

const notesOf = (tail: string) => `## checks\nrepo: required check failed (exit 1):\n${withCommand('npm test', tail)}`;

describe('the failed-check return prompt', () => {
  const lines = ['$ npm test', ...Array.from({ length: 498 }, (_, i) => `out ${i}`), 'exit 1'];
  const today = lines.slice(-80).join('\n').slice(-6000);
  const marked = markedTail(lines, 500, 80, 6000, '/srv/data/run-logs/r1/implement-a-command-0-log.txt');
  const mark = '… 420 earlier lines not shown; the whole output: /work/logs/implement-a-command-0-log.txt\n';

  it('equals today’s prompt plus the mark line after the command line', () => {
    const before = implementImproveFollowUp(notesOf(today), null);
    const after = implementImproveFollowUp(notesOf(marked), null);
    const at = before.indexOf('$ npm test\n') + '$ npm test\n'.length;
    expect(after).toBe(`${before.slice(0, at)}${mark}${before.slice(at)}`);
    expect(after.length).toBe(before.length + mark.length);
  });
});

describe('the prompt for the conflict of the parent’s own edits', () => {
  const prompt = ownConflictPrompt({
    repo: 'demo',
    files: ['src/shared.ts'],
    conflict: 'the worktree is at aaa111, origin/feature/x is at bbb222',
    requirements: 'Ship the field.',
    handoff: null,
  });

  it('names the files and both heads and asks to keep both sides', () => {
    expect(prompt.startsWith(`${OWN_CONFLICT_LEAD} demo`)).toBe(true);
    expect(prompt).toContain('- src/shared.ts');
    expect(prompt).toContain('aaa111');
    expect(prompt).toContain('bbb222');
    expect(prompt).toContain("keep both the parent's own edits and the merged tasks' changes");
    expect(prompt).not.toContain('The commit being replayed is');
  });
});

describe('the prompt for a rebase conflict', () => {
  it('tells the agent to take the base version of a lockfile and run the package manager again', () => {
    const prompt = rebaseConflictPrompt({
      repo: 'demo',
      files: ['package-lock.json'],
      requirements: 'r',
      base: 'abc',
      commit: 'def',
    });
    expect(prompt).toContain(
      "A conflict in a lockfile or another file the package manager writes is not merged by hand: keep the new base's version of it, then run the package manager again for this branch's changes to its manifest.",
    );
    expect(prompt).toContain('Do not run git.');
  });
});

describe('the planner’s answer in a conflict prompt', () => {
  const answer = {
    key: 'answer-1',
    role: 'planner',
    kind: 'answer',
    from: 'implement',
    text: 'Keep the base version of src/shared.ts.',
    at: '2026-01-01T00:00:00.000Z',
    state: 'pending',
  } as const;
  const rebase = { repo: 'demo', files: ['src/shared.ts'], requirements: 'r', base: 'abc', commit: 'def' };
  const own = { repo: 'demo', files: ['src/shared.ts'], conflict: 'c', requirements: 'r', handoff: null };

  it('is carried as the answer section by the rebase prompt and by the own-edits prompt', () => {
    for (const prompt of [rebaseConflictPrompt({ ...rebase, answer }), ownConflictPrompt({ ...own, answer })]) {
      expect(prompt).toContain('Answer from the planner:');
      expect(prompt).toContain(answer.text);
    }
  });

  it('leaves both prompts as they were without an answer', () => {
    for (const prompt of [rebaseConflictPrompt(rebase), ownConflictPrompt(own)]) {
      expect(prompt).not.toContain('Answer from the planner');
    }
  });
});

describe('the prompt for a conflict only the code host reports', () => {
  const input = {
    repos: ['api', 'web'],
    conflict: 'GitHub reports merge conflicts with the base branch',
    requirements: 'Ship the field.',
    base: 'api@aaa111, web@bbb222',
  };

  it('names the repositories, the host’s text and the base tips, and ends with the result prompt', () => {
    const prompt = hostConflictPrompt(input);
    expect(prompt).toContain('api, web');
    expect(prompt).toContain(input.conflict);
    expect(prompt).toContain('api@aaa111, web@bbb222');
    expect(prompt).toContain('Do not run git.');
    expect(prompt.endsWith(resultPromptFor(rebaseResolution, null))).toBe(true);
    expect(prompt).not.toContain('Answer from the planner');
  });

  it('carries the planner’s answer before the result prompt', () => {
    const answer = {
      key: 'answer-1',
      role: 'planner',
      kind: 'answer',
      from: 'implement',
      text: 'Keep the base version.',
      at: '2026-01-01T00:00:00.000Z',
      state: 'pending',
    } as const;
    expect(hostConflictPrompt({ ...input, answer })).toContain('Keep the base version.');
  });
});

describe('the render lines of the implement prompt', () => {
  const offer = {
    tree: '/tree',
    environment: { source: '.swarmloop.json', cache: [], checks: [] },
    pages: ['overview', 'backlog'],
    references: ['/work/brief/images/plan/1/reference-overview-20x10.png'],
    looks: [],
  };

  it('name the pages and the reference images for a plan that touches a screen', () => {
    const prompt = implementFollowUp('- a - files: src/a.ts', null, [], null, false, offer);
    expect(prompt).toContain('overview, backlog');
    expect(prompt).toContain('- /work/brief/images/plan/1/reference-overview-20x10.png');
    expect(prompt).toContain('`render`');
  });

  it('name the approved picture and its screenshot of each size and scheme of a page judged by look, and ask to correct every visible difference', () => {
    const picture = '/work/brief/attachments/overview.png';
    const shot = '/work/brief/images/checks/2/overview-1440x900-light.png';
    const looks = [
      {
        page: 'overview',
        pictures: [picture],
        renders: [{ width: 1440, height: 900, scheme: 'light' as const, path: picture, screenshot: shot }],
      },
    ];
    const prompt = implementFollowUp('- a - files: src/a.ts', null, [], null, false, { ...offer, looks });
    expect(prompt).toContain(`- overview, 1440x900, light: approved picture ${picture}; screenshot ${shot}`);
    expect(prompt).toContain('correct every visible difference');
    expect(prompt).not.toContain('mockup render');
  });

  it('name a state picture with its state, and a missing screenshot as missing', () => {
    const picture = '/work/brief/attachments/overview-menu.png';
    const looks = [
      {
        page: 'overview',
        pictures: [picture],
        renders: [
          { width: 1440, height: 900, scheme: 'light' as const, state: 'menu', path: picture, screenshot: null },
        ],
      },
    ];
    const prompt = implementFollowUp('- a - files: src/a.ts', null, [], null, false, { ...offer, looks });
    expect(prompt).toContain(
      `- overview, menu, 1440x900, light: approved picture ${picture}; screenshot no screenshot in the latest checks round`,
    );
  });

  it('add no look line when no page is judged by look, so the prompt is today’s', () => {
    const prompt = implementFollowUp('- a', null, [], null, false, offer);
    expect(prompt).not.toContain('approved picture');
    expect(prompt).not.toContain('mockup render');
  });

  it('are absent without an offer, so the prompt is today’s', () => {
    expect(implementAsk(null, false).lines).toEqual([]);
    expect(implementFollowUp('- a', null, [], null)).not.toContain('`render`');
  });
});
