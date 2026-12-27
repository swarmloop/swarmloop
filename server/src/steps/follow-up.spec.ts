import { implementImproveFollowUp, implementFollowUp } from './implement/implement.prompts';
import { REPORT_CONTINUE, reviewContinue, reviewResume } from './code-review/code-review.prompts';
import { withAddedRepos } from './follow-up';
import { planImproveFor } from '../agent-result/definitions/plan/improve';
import { resultPromptFor } from '../agent-result/result-prompt';
import { planImproveFollowUp } from './plan-improve/plan-improve.prompts';
import { planFollowUp } from './plan/plan.prompts';
import { skillInstructions, skillSection } from './shared/prompts/skill-prompt';
import { sharedSkillText } from './shared/prompts/shared-skill-text';

/** The skill as the agent gets it, its shared files in place. */
const skillText = (name: string): string => skillInstructions(name);

/** The task scope and the linked-ticket rule, which every skill that reads the requirements holds once. */
const TASK_SCOPE = sharedSkillText('plan/task-scope.md').trim();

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
    for (const pair of STEP_PAIRS.filter((item) => item.name.startsWith('plan'))) {
      expect(pair.skill).toContain(CODE_STANDARD);
      expect(pair.followUp).not.toContain(CODE_STANDARD);
    }
    const implement = STEP_PAIRS.find((item) => item.name === 'implement');
    expect(implement?.skill).toContain(CODE_STANDARD);
    expect(implement?.followUp).not.toContain(CODE_STANDARD);
    const review = STEP_PAIRS.find((item) => item.name === 'implement-improve');
    const gapStart =
      'Check the change for logical and technical gaps and fix only those. Start from the files this change touched. Open another file only to follow a call from the change or a test the return names. Do not sweep the tree with grep. When there is no gap and no command came back red, leave the files. ';
    const gapEnd = 'Do not widen the change. Do not implement a linked ticket.';
    const service = 'Do not start a service, a database, or the application.';
    const git = 'Do not run `git commit`, `git push`, or `git add -A`. Do not create a branch.';
    for (const pair of STEP_PAIRS.filter((item) => item.name.startsWith('implement'))) {
      expect(pair.skill.split(service)).toHaveLength(2);
      expect(pair.skill).toContain(git);
    }
    // The skill holds these rules once; the follow-up asks and holds none of them.
    expect(review?.skill).toContain(gapStart + gapEnd);
    expect(review?.skill).not.toContain(['A pipeline return changes the code', 'or the failed test.'].join(' '));
    expect(review?.skill).toContain('A pipeline return is a test that failed on this commit.');
    expect(review?.skill).toContain(TASK_SCOPE);
    // The pass rules a resumed implement chat does not hold come from the skill's own section; the rest stays in the skill.
    expect(review?.followUp).toContain(skillSection('implement-improve', 'The improve pass'));
    expect(skillSection('implement-improve', 'The improve pass')).toContain(gapStart + gapEnd);
    for (const rule of [TASK_SCOPE, service, git]) {
      expect(review?.followUp).not.toContain(rule);
    }
  });

  it('carries the one task scope in the skills, and in no follow-up', () => {
    for (const pair of STEP_PAIRS) {
      expect(pair.skill).toContain(TASK_SCOPE);
      expect(pair.followUp).not.toContain(TASK_SCOPE);
    }
    for (const followUp of [planFollowUp('', ''), planImproveFollowUp('')]) {
      expect(followUp).not.toContain('Linked tickets are context.');
    }
    for (const name of ['research', 'plan', 'plan-improve', 'implement', 'code-review/requirements']) {
      expect(skillText(name)).toContain(TASK_SCOPE);
    }
    expect(skillText('plan-improve')).toContain('Check that the checklist covers every behavior the task requires');
    // The follow-up asks only; its removed sentences are built from parts so the structure check does not read them here.
    expect(planImproveFollowUp('')).not.toContain(['Check the checklist in this message', 'for correctness'].join(' '));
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
      expect(pair.followUp).not.toContain('belongs only to another ticket');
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
    expect(implementFollowUp('plan:\n- add the field\n', null, [], null)).not.toContain(sentence);
    expect(implementImproveFollowUp(null, null)).not.toContain(sentence);
  });
});

const REVIEWERS = ['requirements', 'code', 'behavior'];
const REVIEW_SCAFFOLD = [
  'Read only that path.',
  'The Diff section names the complete diff.',
  'Do not infer the change from file modification times.',
  'Do not edit files. Do not run git.',
];

describe('the environment rules of the implement skills', () => {
  it('holds the planning and review restrictions that the environment note once carried', () => {
    for (const name of ['implement', 'implement-improve']) {
      const text = skillInstructions(name);
      expect(text).toContain(
        'Planning and read-only review restrictions apply only to the planning and review stages.',
      );
      expect(text).toContain('Preserve explicit restrictions from the original task and later user instructions.');
    }
  });
});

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
  const sections = (skill: string, ...headings: string[]): string[] =>
    headings.map((heading) => skillSection(skill, heading));

  it('tells implement to fix the named behavior and the next reviewer not to copy another angle', () => {
    const review = implementFollowUp(
      'plan:\n- delete the run\n',
      '## quality\n- stop returns before writers finish\n',
      [],
      null,
    );
    expect(review).toContain('- stop returns before writers finish');
    for (const section of sections('implement', 'A code review return')) {
      expect(review).toContain(section);
    }
    expect(review).not.toContain(skillSection('implement', 'A pipeline return'));
    const pipelineNotes = '## pipeline\nresult: fail\njob: test\n';
    const pipeline = implementFollowUp('plan:\n- delete the run\n', pipelineNotes, [], null);
    for (const section of sections('implement', 'A failed check or job', 'A pipeline return')) {
      expect(pipeline).toContain(section);
    }
    expect(pipeline).not.toContain(skillSection('implement', 'A code review return'));
    expect(implementFollowUp('plan:\n- delete the run\n', null, [], null)).not.toContain('Fix what it names');
    for (const section of sections('implement-improve', 'A pipeline return', 'A code review return')) {
      expect(section).not.toBe('');
    }
    expect(implementImproveFollowUp('## quality\n- one finding\n', null)).toContain(
      skillSection('implement-improve', 'A code review return'),
    );
    for (const name of REVIEWERS) {
      const later = skillSection(`code-review/${name}`, 'Later round');
      for (const sentence of [
        'Judge only this angle.',
        'Do not return a finding that undoes what the last return says must stay.',
        'Do not return a finding that brings back what the failing pipeline log shows as the cause.',
      ]) {
        expect(later).toContain(sentence);
      }
      for (const own of ['This review has', 'Fill `requirements`', 'Give a `summary` list']) {
        expect(later).not.toContain(own);
      }
      const review = reviewResume(
        name,
        '- waited for the writers\n- stop no longer returns early',
        '- left that wait in place',
        '- remove the catch-up',
        'What holds:\n- the prefix stays\n',
      );
      expect(review).toContain(`This chat is only the ${name} angle`);
      expect(review).toContain('waited for the writers');
      expect(review).toContain('left that wait in place');
      expect(review).toContain(later);
      expect(review).toContain('\nPlan:\n- remove the catch-up');
      expect(review).toContain('the prefix stays');
      expect(review).not.toContain(['A behavior it removes is not', 'a missing requirement'].join(' '));
      expect(review).not.toContain(['is required and is', 'never returned'].join(' '));
      expect(review).not.toContain('Do not run git');
    }
    expect(reviewResume('code', '', '')).toContain('- nothing recorded');
    expect(reviewResume('code', '', '', undefined, null, null, undefined, ['parser.test.ts'])).toContain(
      '\nFiles outside the plan:\nparser.test.ts',
    );
    expect(reviewResume('code', '', '')).not.toContain('Files outside the plan');
    const decided = [
      { heading: 'Findings the planner ruled out', body: '- requirements, 2026-01-01: It does not hold.' },
    ];
    expect(reviewResume('code', '', '', undefined, null, null, undefined, [], decided)).toContain(
      '\nFindings the planner ruled out:\n- requirements, 2026-01-01: It does not hold.',
    );
    expect(reviewResume('code', '', '')).not.toContain('Findings the planner ruled out');
    expect(reviewContinue('code', undefined, decided)).toContain(
      '\nFindings the planner ruled out:\n- requirements, 2026-01-01: It does not hold.',
    );
    expect(reviewContinue('code')).not.toContain('Findings the planner ruled out');
    expect(reviewContinue('code')).toContain('You were interrupted before the decision');
    expect(reviewContinue('code')).toContain('Do not start over');
    expect(reviewContinue('code')).not.toContain('Do not run git');
    expect(REPORT_CONTINUE).toContain('Do not start over');
    expect(REPORT_CONTINUE).not.toContain('Do not end with a decision line');
  });
});
