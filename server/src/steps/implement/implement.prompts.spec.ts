import { withCommand } from '../../environment/checks/check-failures';
import { rebaseResolution } from '../../agent-result/definitions/implementation/rebase-resolution';
import { resultPromptFor } from '../../agent-result/result-prompt';
import { markedTail } from '../../core/output/run-logs';
import { NEAR_TESTS_RULE } from '../shared/git-work/near-tests-rule';
import { sharedSkillText } from '../shared/prompts/shared-skill-text';
import { skillSection } from '../shared/prompts/skill-prompt';
import {
  checksStillRed,
  hostConflictPrompt,
  implementAsk,
  implementFollowUp,
  implementImproveAsk,
  implementImproveFollowUp,
  OWN_CONFLICT_LEAD,
  ownConflictPrompt,
  planAmendment,
  rebaseConflictPrompt,
  resultTextFor,
} from './implement.prompts';
import type { PlanRevision } from '../../contract/backlog/plan-chat';
import type { StepAnswer } from '../../history/backlog/plan-chat.store';
import { answerSection } from './asking/question';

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

describe('the conflict prompts, whose agents get no skill', () => {
  it('bring in the rule of an agent image and the rules of a conflict agent from their shared skill files', () => {
    const rule = sharedSkillText('implement/agent-image.md').trim();
    const conflictRules = sharedSkillText('implement/conflict-agents.md').trim();
    const input = { repo: 'demo', files: ['a'], requirements: 'r', base: 'abc', commit: 'def' };
    const prompts = [
      rebaseConflictPrompt(input),
      ownConflictPrompt({ ...input, conflict: 'c', handoff: null }),
      hostConflictPrompt({ repos: ['api'], conflict: 'c', requirements: 'r', base: 'b' }),
    ];
    for (const prompt of prompts) {
      expect(prompt).toContain(rule);
      expect(prompt).toContain(conflictRules);
      expect(prompt).toContain('Do not run git. Do not push. Do not create a branch.');
      expect(prompt).toContain('Do not start a service, a database, or the application.');
      expect(prompt).toContain('do not run tests on this machine');
    }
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
    for (const prompt of [
      rebaseConflictPrompt({ ...rebase, answers: [answer] }),
      ownConflictPrompt({ ...own, answers: [answer] }),
    ]) {
      expect(prompt).toContain('Answer from the planner:');
      expect(prompt).toContain(answer.text);
    }
  });

  it('leaves both prompts as they were without an answer', () => {
    for (const prompt of [rebaseConflictPrompt(rebase), ownConflictPrompt(own)]) {
      expect(prompt).not.toContain('Answer from the planner');
    }
  });

  it('gives an answer given before the last plan revision no line that the plan holds', () => {
    const stale = { ...answer, beforeRevision: true } as StepAnswer;
    expect(rebaseConflictPrompt({ ...rebase, answers: [stale] })).toContain(answer.text);
    expect(rebaseConflictPrompt({ ...rebase, answers: [stale] })).not.toContain('the plan holds');
    expect(ownConflictPrompt({ ...own, answers: [stale] })).not.toContain('the plan holds');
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
    expect(hostConflictPrompt({ ...input, answers: [answer] })).toContain('Keep the base version.');
  });
});

describe('the render lines of the implement prompt', () => {
  const offer = {
    tree: '/tree',
    environment: { source: '.swarmloop.json', cache: [], checks: [] },
    pages: ['overview', 'backlog'],
    names: ['overview', 'backlog'],
    looks: [],
    named: [],
  };

  it('name the pages for a plan that touches a screen', () => {
    const prompt = implementFollowUp('- a - files: src/a.ts', null, [], null, false, offer);
    expect(prompt).toContain('overview, backlog');
    expect(prompt).toContain('`render`');
  });

  it('name the approved picture and its screenshot of each size and scheme of a page judged by look, and point to the Screens section', () => {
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
    expect(prompt).toContain('as the Screens section of your skill says');
    expect(prompt).not.toContain('correct every visible difference');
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
      `- overview, menu, 1440x900, light: approved picture ${picture}; no screenshot in the latest checks round`,
    );
  });

  it('add no look line when no page is judged by look, so the prompt is today’s', () => {
    const prompt = implementFollowUp('- a', null, [], null, false, offer);
    expect(prompt).not.toContain('approved picture');
  });

  it('are absent without an offer, so the prompt is today’s', () => {
    expect(implementAsk(null, false).lines).toEqual([]);
    expect(implementFollowUp('- a', null, [], null)).not.toContain('`render`');
  });
});

describe('the situation sections of the implement skills', () => {
  const headings = ['A failed check or job', 'A pipeline return', 'A code review return'];

  it.each(headings)('%s is one section, the same in both skills, with no other rule of the skill', (heading) => {
    const section = skillSection('implement', heading);
    expect(section).not.toBe('');
    expect(skillSection('implement-improve', heading)).toBe(section);
    expect(section).not.toContain('`implementation` says what');
    expect(section).not.toContain('Reading with a reader');
  });
});

describe('the follow-ups of implement and implement-improve', () => {
  const plan = '- add the field';
  const pipeline = '## pipeline\nresult: fail\njob: test\n';
  const checks = notesOf('FAIL npm test');
  const review = '## code\n- the parser drops the field\n';
  const failedCheck = skillSection('implement', 'A failed check or job');
  const pipelineReturn = skillSection('implement', 'A pipeline return');
  const reviewReturn = skillSection('implement', 'A code review return');
  const banned = [NEAR_TESTS_RULE, 'Change files with the runtime', 'Change the code or that test'];

  const both = (notes: string | null): [string, string][] => [
    ['implement', implementFollowUp(plan, notes, [], null)],
    ['implement-improve', implementImproveFollowUp(notes, null)],
  ];

  it.each([
    ['a pipeline return', pipeline, [failedCheck, pipelineReturn], [reviewReturn]],
    ['a checks return', checks, [failedCheck], [pipelineReturn, reviewReturn]],
    ['a code review return', review, [reviewReturn], [failedCheck, pipelineReturn]],
    ['no return', null, [], [failedCheck, pipelineReturn, reviewReturn]],
  ])('after %s hold the return and its sections from the skill', (_name, notes, held, absent) => {
    for (const [, text] of both(notes)) {
      if (notes) expect(text).toContain(notes.trim());
      for (const section of held) expect(text).toContain(section);
      for (const section of absent) expect(text).not.toContain(section);
      for (const rule of banned) expect(text).not.toContain(rule);
    }
  });

  it('hold the plan, the data and the result text, and ask nothing else of a skill rule', () => {
    const data = [{ heading: 'Context', body: 'the field is optional' }];
    const text = implementFollowUp(plan, review, data, null);
    expect(text).toContain(`Plan:\n${plan}`);
    expect(text).toContain('Context:\nthe field is optional');
    expect(text).toContain(resultTextFor(implementAsk(review), null));
    expect(text).toContain('For each finding of this code review you do not fix, add an entry to `rejected`.');
    expect(text).not.toContain('A finding you fix gets no entry');
    const improve = implementImproveFollowUp(review, null);
    expect(improve).toContain(`Why this returned:\n${review.trim()}`);
    expect(improve).toContain(resultTextFor(implementImproveAsk(review), null));
  });

  it('hold the improve pass rules of the skill in an implement-improve follow-up only', () => {
    const rules = skillSection('implement-improve', 'The improve pass');
    expect(rules).toContain('fix only those');
    expect(rules).toContain('leave it empty');
    expect(rules).not.toContain('Reading with a reader');
    for (const notes of [null, review, pipeline, checks]) {
      expect(implementImproveFollowUp(notes, null)).toContain(rules);
      expect(implementFollowUp(plan, notes, [], null)).not.toContain(rules);
    }
  });

  it('tell a failed server check from a return only by the data line before it', () => {
    expect(implementImproveFollowUp(checks, null)).toContain(
      `The server check below failed on your files.\n${checks.trim()}`,
    );
    expect(implementImproveFollowUp(review, null)).not.toContain('The server check below failed');
  });

  it('still red: hold the red tails and the failed-check section', () => {
    const text = checksStillRed([{ repo: 'api', command: 'npm test', tail: 'FAIL one\n' }], null);
    expect(text).toContain('api: npm test\nFAIL one');
    expect(text).toContain(failedCheck);
    expect(text).not.toContain('Fix the cause, run each failed command again');
  });
});

describe('the planner answer in the follow-up of a resumed chat', () => {
  const plan = '- add the field';
  const review = '## code\n- the parser drops the field\n';
  const answer = { text: 'Cursor, as in the brief.' } as StepAnswer;
  const stale = { text: 'Keep the page number.', beforeRevision: true } as StepAnswer;
  const planHolds = 'This answer was given before the plan was last revised. Where the two differ, the plan holds.';
  it('holds the checklist, the answer with the line that the plan holds, the decide line and the result text last', () => {
    const text = implementFollowUp(plan, null, [answerSection([stale])], null);
    expect(text).toContain(`Plan:\n${plan}`);
    expect(text).toContain(`Answer from the planner:\nKeep the page number.\n\n${planHolds}`);
    expect(text).toContain('Decide any further open choice yourself');
    expect(text.endsWith(resultTextFor(implementAsk(null), null))).toBe(true);
  });

  it('gives the improve pass the return notes, the plan and the answer, in that order, with no double blank line', () => {
    const text = implementImproveFollowUp(review, null, false, [
      { heading: 'Plan', body: plan },
      answerSection([answer]),
    ]);
    expect(text.indexOf(review.trim())).toBeLessThan(text.indexOf(`Plan:\n${plan}`));
    expect(text.indexOf(`Plan:\n${plan}`)).toBeLessThan(text.indexOf('Answer from the planner:'));
    expect(text).toContain('Answer from the planner:\nCursor, as in the brief.');
    expect(text).not.toContain('\n\n\n');
    expect(text.endsWith(resultTextFor(implementImproveAsk(review), null))).toBe(true);
  });
});

describe('the plan amendment of an implement pass', () => {
  const revision = (over: Partial<PlanRevision>): PlanRevision => ({
    version: 2,
    reason: 'a message',
    summary: '',
    added: [],
    changed: [],
    dropped: [],
    at: '2026-01-01T00:00:00.000Z',
    ...over,
  });

  it('gives no section for a revision that only changes the checked pages', () => {
    expect(
      planAmendment([revision({ pages: [{ page: 'billing', action: 'add', reason: 'the brief asks' }] })]),
    ).toEqual([]);
  });

  it('lists only the added and changed items beside a page-only revision', () => {
    const sections = planAmendment([
      revision({ added: ['new item'], pages: [{ page: 'billing', action: 'add', reason: 'r' }] }),
      revision({
        version: 3,
        changed: ['old item, changed'],
        pages: [{ page: 'about', action: 'remove', reason: 'r' }],
      }),
    ]);

    expect(sections).toHaveLength(1);
    expect(sections[0].body).toContain('- new item');
    expect(sections[0].body).toContain('- old item, changed');
    expect(sections[0].body).not.toContain('billing');
    expect(sections[0].body).not.toContain('about');
  });
});
