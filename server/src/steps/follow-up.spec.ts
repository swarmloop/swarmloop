import { implementImproveFollowUp, implementFollowUp } from './implement/implement.prompts';
import { REPORT_CONTINUE, reviewContinue, reviewResume } from './code-review/code-review.prompts';
import { withAddedRepos } from './follow-up';
import { planImproveFor } from '../agent-result/definitions/plan/improve';
import { resultPromptFor } from '../agent-result/result-prompt';
import { planImproveFollowUp } from './plan-improve/plan-improve.prompts';
import { planFollowUp } from './plan/plan.prompts';
import { skillInstructions } from './shared/prompts/skill-prompt';
import { LINKED_CONTEXT, TASK_SCOPE } from './shared/requirement-reads/requirements-brief';

/** The skill as the agent gets it, its shared files in place. */
const skillText = (name: string): string => skillInstructions(name);

// Plan, plan-improve, and implement carry this code-quality standard, word for word,
// so the first turn (SKILL.md) and the resume (implement.prompts.ts, plan/plan.prompts.ts, plan-improve/plan-improve.prompts.ts) can never drift apart.
const CODE_STANDARD =
  'Keep to the structure and patterns already in the tree, and keep it clean, simple, and straightforward: DRY, KISS, SOLID. ' +
  'Favor clear, well-factored code over clever or cramped code: each function, module, and layer has one clear responsibility. ' +
  'Reach for an abstraction when it makes the code clearer and matches how the tree is already organized; do not add a file, helper, or layer that does not earn its place or that the task does not need. ' +
  'When a change leaves a component, file, export, import, comment, or commented-out code with no remaining use, remove that leftover in the same change. ' +
  'Keep the behavior complete and reliable: the cases the requirement names work, and errors are handled the way the tree already handles them. ' +
  'Cover the change with tests in the style the tree already uses.';

const STEP_PAIRS = [
  { name: 'plan', skill: skillText('plan'), followUp: planFollowUp('', '') },
  { name: 'plan-improve', skill: skillText('plan-improve'), followUp: planImproveFollowUp('') },
  {
    name: 'implement',
    skill: skillText('implement'),
    followUp: implementFollowUp('plan:\n- add the field\n', null, [], null),
  },
  { name: 'implement-improve', skill: skillText('implement-improve'), followUp: implementImproveFollowUp(null, null) },
];

describe('step prompt invariants', () => {
  it('carries the one code-quality standard, word for word, on the first turn and the resume', () => {
    for (const pair of STEP_PAIRS.filter((item) => item.name !== 'implement-improve')) {
      expect(pair.skill).toContain(CODE_STANDARD);
      expect(pair.followUp).toContain(CODE_STANDARD);
    }
    const review = STEP_PAIRS.find((item) => item.name === 'implement-improve');
    const gapStart =
      'Check the change for logical and technical gaps and fix only those. Start from the files this change touched. Open another file only to follow a call from the change or a test the return names. Do not sweep the tree with grep. When there is no gap and no command came back red, leave the files. ';
    const gapEnd = 'Do not widen the change. Do not implement a linked ticket.';
    const limits =
      'Do not start a service, a database, or the application. Do not run `git commit`, `git push`, or `git add -A`. Do not create a branch.';
    // The skill words a pipeline return once, in its shared hand-over; the follow-up still says it in its own words.
    expect(review?.skill).toContain(gapStart + gapEnd);
    expect(review?.skill).not.toContain('A pipeline return changes the code or the failed test.');
    expect(review?.skill).toContain('A pipeline return is a test that failed on this commit.');
    expect(review?.followUp).toContain(
      `${gapStart}A pipeline return changes the code or the failed test. Do not leave them. ${gapEnd}`,
    );
    expect(review?.skill).toContain(TASK_SCOPE);
    expect(review?.followUp).toContain(TASK_SCOPE);
    expect(review?.skill).toContain(limits);
    expect(review?.followUp).toContain(limits);
  });

  it('carries the one task scope, word for word, wherever the requirements are read', () => {
    for (const pair of STEP_PAIRS) {
      expect(pair.skill).toContain(TASK_SCOPE);
    }
    for (const followUp of [planFollowUp('', ''), planImproveFollowUp(''), implementImproveFollowUp(null, null)]) {
      expect(followUp).toContain(TASK_SCOPE);
    }
    for (const name of ['research', 'plan', 'plan-improve', 'implement', 'code-review/requirements']) {
      expect(skillText(name)).toContain(LINKED_CONTEXT);
    }
    expect(skillText('code-review/requirements')).toContain(TASK_SCOPE);
    expect(skillText('research')).toContain(TASK_SCOPE);
    for (const text of [skillText('plan-improve'), planImproveFollowUp('')]) {
      expect(text).toContain('Check that the checklist covers every behavior the task requires');
    }
    for (const name of [
      'research',
      'plan',
      'plan-improve',
      'implement',
      'implement-improve',
      'code-review/requirements',
    ]) {
      expect(skillText(name)).not.toContain('already owns');
      expect(skillText(name)).not.toContain('Only the Work section');
    }
  });

  it('keeps one vocabulary for an out-of-scope item across the plan turns', () => {
    for (const pair of STEP_PAIRS.filter((item) => item.name.startsWith('plan'))) {
      expect(pair.skill).toContain('belongs only to another ticket');
      expect(pair.followUp).toContain('belongs only to another ticket');
    }
    expect(skillText('plan')).not.toContain('belongs only to Context');
  });

  it('asks plan-improve for the same result on the first turn and the resume, from the schema and not the skill', () => {
    expect(skillText('plan-improve')).not.toContain('summary:');
    expect(planImproveFollowUp(resultPromptFor(planImproveFor(false), null))).toContain(
      '- summary (array of string, required)',
    );
  });

  it('tells implement to send a corrected checklist in the plan field', () => {
    const sentence =
      'When an item changes, send the full corrected checklist in `plan`. Without a contradiction, leave `plan` out.';
    expect(skillText('implement')).toContain(sentence);
    expect(skillText('implement-improve')).toContain(sentence);
    expect(implementFollowUp('plan:\n- add the field\n', null, [], null)).toContain(sentence);
    expect(implementImproveFollowUp(null, null)).toContain(sentence);
  });
});

const REVIEWERS = ['requirements', 'code', 'behavior'];
const REVIEW_SCAFFOLD = [
  'Read only that path.',
  'The Diff section names the complete diff.',
  'Do not infer the change from file modification times.',
  'Do not edit files. Do not run git.',
];

describe('code review reviewers', () => {
  it('gives every reviewer the same procedure and output contract', () => {
    for (const name of REVIEWERS) {
      const body = skillText(`code-review/${name}`);
      for (const line of REVIEW_SCAFFOLD) {
        expect(body).toContain(line);
      }
      // The requirements reviewer returns every unmet id; the others name one broken behavior.
      expect(body).toContain(
        name === 'requirements'
          ? 'One return names every id that is not met'
          : 'On `decision: return`, name one broken behavior in this diff.',
      );
    }
  });
});

describe('withAddedRepos', () => {
  it('appends the note when a repository was added', () => {
    const prompt = withAddedRepos(
      'Do the checklist.',
      'Added repositories:\n- handbook is mounted at /work/handbook.\n',
    );
    expect(prompt).toContain('Do the checklist.');
    expect(prompt).toContain('/work/handbook');
  });

  it('leaves the prompt unchanged when there is no note', () => {
    expect(withAddedRepos('Do the checklist.', null)).toBe('Do the checklist.');
  });
});

describe('return follow-ups', () => {
  it('tells implement to fix the named behavior and the next reviewer not to copy another angle', () => {
    const implement = implementFollowUp(
      'plan:\n- delete the run\n',
      '## quality\n- stop returns before writers finish\n',
      [],
      null,
    );
    expect(implement).toContain('The return is one list. Fix what it names, and do not undo what it says holds.');
    expect(implement).toContain('Do not add a mechanism it did not name');
    expect(implement).not.toContain('A pipeline return is a test that failed on this commit');
    const pipeline = implementFollowUp('plan:\n- delete the run\n', '## pipeline\nresult: fail\njob: test\n', [], null);
    expect(pipeline).toContain('A pipeline return is a test that failed on this commit');
    expect(pipeline).toContain('Do not leave the files as they are');
    expect(pipeline).not.toContain('say that behavior now holds');
    expect(implementFollowUp('plan:\n- delete the run\n', null, [], null)).not.toContain('Fix the broken behavior');
    expect(implementImproveFollowUp(null, null)).toContain('leave `implementation` empty');
    const review = reviewResume(
      'quality',
      '- waited for the writers\n- stop no longer returns early',
      '- left that wait in place',
    );
    expect(review).toContain('This chat is only the quality angle');
    expect(review).toContain('waited for the writers');
    expect(review).toContain('left that wait in place');
    expect(review).toContain(
      'When your last return is already fixed, or it is already what the plan asks, decision: ok',
    );
    expect(review).toContain('A behavior it removes is not a missing requirement');
    expect(review).toContain('A change that makes a failed pipeline job on this branch pass is not extra');
    expect(reviewResume('quality', '- done', '- checked', '- remove the catch-up')).toContain('remove the catch-up');
    expect(reviewResume('quality', '- done', '- checked', '', 'What holds:\n- the prefix stays\n')).toContain(
      'the prefix stays',
    );
    expect(reviewResume('quality', '', '')).toContain('- nothing recorded');
    expect(reviewContinue('security')).toContain('You were interrupted before the decision');
    expect(reviewContinue('security')).toContain('Do not start over');
    expect(REPORT_CONTINUE).toContain('Do not start over');
    expect(REPORT_CONTINUE).toContain('Do not end with a decision line');
  });
});
