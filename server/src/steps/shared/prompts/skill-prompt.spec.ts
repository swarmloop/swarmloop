import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { checksStillRed, implementFollowUp, implementImproveFollowUp } from '../../implement/implement.prompts';
import { BACKLOG_ACTIONS_MARK, backlogActionsText } from './backlog-actions-text';
import { NEAR_TESTS_MARK, NEAR_TESTS_RULE } from '../git-work/near-tests-rule';
import { PLANNER_CORE_MARK, plannerCore, plannerCoreSection } from '../planning/planner-core';
import { SwarmloopError } from '../../../core/errors/swarmloop-error';
import { READING_WITH_A_READER_MARK, readingWithAReader } from '../requirement-reads/reader-asking';
import { SHARED_SKILL_MARK, sharedSkillText } from './shared-skill-text';
import {
  agentLanguageRule,
  readerPrompt,
  skillInstructions,
  skillMessage,
  skillSection,
  skillText,
  workingDirectoryBlock,
} from './skill-prompt';

const skill = (name: string): string =>
  readFileSync(join(__dirname, '../../../../../skills', name, 'SKILL.md'), 'utf8');

/** The skill as an agent reads it: its shared files in place, every section kept. */
const shown = (name: string): string => skillText(skill(name), true);

describe('impact skill rules', () => {
  it('research holds the impact section, the question form and the naming rule', () => {
    const text = skill('research');
    expect(text).toContain('`impact` has one entry per capability');
    expect(text).toContain('This change makes <capability> <unreachable|go away|change>. Is that intended?');
    expect(text).toContain('`Removes` or `Behavior change` section');
    expect(text).toContain('answered `yes`');
    expect(text).toContain('removed (named)');
    expect(text).toContain('Dead code that nothing relies on');
    expect(text).not.toContain('summary:\n- why');
  });

  it('research lists what relies on a changed behavior, default or signature, tests included, and no caller the change leaves working', () => {
    const text = skill('research');
    expect(text).toContain('tests included');
    expect(text).toContain('A caller the change leaves working is not listed');
  });

  it('plan and plan-improve say a changed impact entry has its file in an item, once each', () => {
    const sentence = 'The file of each `changed` entry is in the `files` of an item, or of a task in a split.';
    for (const name of ['plan', 'plan-improve']) {
      expect(skillInstructions(name).split(sentence)).toHaveLength(2);
    }
  });

  it('plan skills hold the keep: item format and the stop-with-question rule', () => {
    const keep = 'keep: <capability> - files: <paths> - proof: <test>';
    expect(skill('plan')).toContain(keep);
    expect(skill('plan')).toContain('Stop and send `questions` in place of the plan');
    expect(skill('plan-improve')).toContain(keep);
    expect(skill('plan-improve')).toContain('unnamed removal: <capability>');
    expect(skill('plan')).toContain('`files:` (the paths it changes) and `proof:`');
  });

  it('plan skills say files lists every changed file and a task changing a listed file depends on it', () => {
    for (const name of ['plan', 'plan-improve']) {
      const text = skill(name);
      expect(text).toContain(
        '`files` lists every file the task will change, including its tests and the shared test helpers and fixtures they need',
      );
      expect(text).toContain('a task that changes a file another task lists depends on that task');
    }
  });

  it('requirements holds the removal rule and the dead-code exception, and not the old sentence', () => {
    const text = skill('code-review/requirements');
    expect(text).toContain('A behavior the diff removes or makes unreachable is a return unless the task names it');
    expect(text).toContain('The approved checklist alone does not authorize a removal.');
    expect(text).toContain('Dead code that nothing relies on');
    expect(text).not.toContain('A behavior that checklist removes is not a missing requirement');
    expect(text).toContain('One return names every id that is not met, not only the first');
    expect(text).toContain('decision: return');
  });

  it('behavior holds the reachability rule, the named-capability exception and the return lines', () => {
    const text = shown('code-review/behavior');
    expect(text).toContain('Read the Impact section');
    expect(text).toContain('still reachable with the data the system writes now');
    expect(text).toContain('always true or always false counts as removal');
    expect(text).toContain('Name the capability in the return.');
    expect(text).toContain('named in `Removes` or `Behavior change`');
    expect(text).toContain('name one broken behavior');
    expect(text).toContain(
      'the check and the write are one atomic step (a conditional update, a transaction, a lock or a unique key). A read, then a check, then a separate write of the whole record is a return.',
    );
    expect(text).toContain(
      'built from the state the system keeps and sends, never only from a one-time event. A dialog, a result or a notice that only an event opens is a return when that state can be read again.',
    );
    expect(text).toContain('decision: return');
  });
});

describe('review against the input', () => {
  const reviewers = ['code-review', 'code-review/requirements', 'code-review/code', 'code-review/behavior'];
  const authority =
    "the input says what must be true, the plan says how, implement's account says why it was done this way";
  const loosened =
    'loosens or removes an assertion, skips or deletes a test, or widens a tolerance. That is a return unless';

  it('requirements lists the input, checks each item and returns every unmet one at once', () => {
    const text = shown('code-review/requirements');
    expect(text).toContain('Check each requirement by its id against the diff: the list, not the plan');
    expect(text).toContain('`status` (`met`, `partial` or `missing`)');
    expect(text).toContain('One return names every id that is not met, not only the first');
    expect(text).toContain('`coverage gap:`');
    expect(text).toContain("check each plan item's `proof:` against the diff");
    expect(text).toContain('Do not ask for a new subsystem the input does not ask for.');
    expect(text).toContain('Do not return that behavior again');
    expect(text.indexOf('Check each requirement by its id')).toBeLessThan(text.indexOf("plan item's `proof:`"));
  });

  it.each(reviewers)('%s holds the authority line and never passes on the plan alone', (name) => {
    const text = shown(name);
    expect(text).toContain(authority);
    expect(text).toContain('"The plan said to stop" and "the plan asks nothing more" are never a reason');
    expect(text).not.toContain('already what the approved plan asks');
  });

  it.each(reviewers.filter((name) => name !== 'code-review'))('%s never passes on "nothing changed" alone', (name) => {
    expect(shown(name)).toContain('is never the reason on its own');
  });

  it.each(['code-review/requirements', 'code-review/behavior'])(
    '%s returns a loosened assertion in a CI fix',
    (name) => {
      const text = shown(name);
      expect(text).toContain(loosened);
      expect(text).toContain(
        "implement's account says why the old assertion was wrong and what the new one still proves",
      );
      expect(text).toContain('Do not take it on trust.');
    },
  );

  it('the report skill asks for the line first, then Done, Worth a look, the notes and the risk', () => {
    const text = skill('code-review/report');
    const order = ['### The line', '### Done', '### Worth a look', '### Notes', '### Risk'].map((title) =>
      text.indexOf(title),
    );
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order[0]).toBeGreaterThan(-1);
  });
});

describe('plan-improve and implement answer to the input', () => {
  it('plan-improve checks the coverage of the input before anything else', () => {
    const text = skill('plan-improve');
    expect(text).toContain('Before anything else, check the `Requirements list` in the prompt against the input');
    expect(text).toContain('`added: <item> - <why>`');
    expect(text.indexOf('Before anything else')).toBeLessThan(text.indexOf('The plan is already in the prompt'));
  });

  it.each(['implement', 'implement-improve'])('%s ends the account with a not built line', (name) => {
    const text = shown(name);
    expect(text).toContain('`not built: <item> - <why>`');
    expect(text).toContain('`not built: nothing`');
    expect(text).toContain('Stopping part way without that line is never allowed.');
  });

  it.each(['plan', 'implement'])('%s holds the limit rule', (name) => {
    const text = shown(name);
    expect(text).toContain('A limit never decides which requirement goes.');
    expect(text).toContain('do not cut another rule or requirement to make room');
    expect(text).toContain('a question to whoever started the run, before implement');
    expect(text).toContain('restructuring is the normal answer');
  });

  it('implement changes an assertion only where the task changes that behavior, and says why', () => {
    expect(shown('implement')).toContain('an assertion changes only where the task changes that behavior on purpose');
    expect(shown('implement')).toContain(
      'When an assertion changes, `summary` says why the old assertion was wrong and what the new one still proves.',
    );
  });

  it.each(['implement', 'implement-improve'])(
    '%s fixes a red test in the code unless the task changes that behavior',
    (name) => {
      const text = shown(name);
      expect(text).toContain(
        'Existing tests keep their names, and an assertion changes only where the task changes that behavior on purpose',
      );
      expect(text).toContain('any other red test is fixed in the code');
      expect(text).not.toContain('Change the code or that test');
      expect(text).not.toContain(['A pipeline return changes the code', 'or the failed test'].join(' '));
    },
  );
});

describe('split skill text', () => {
  it.each(['plan', 'plan-improve'])('no split text when the run may not split (%s)', (name) => {
    const plain = skillInstructions(name);
    expect(plain).not.toContain('## Split');
    expect(plain).not.toContain('tasks:');
    expect(skillInstructions(name, { split: true })).toContain('## Split');
    expect(plain).toBe(skillInstructions(name, { split: false }));
  });
});

describe('sizing the work for the named agents', () => {
  const sized = 'Size the work so those agents do it well in one pass';
  const own = 'does not split, whatever the subtask agents are';
  const neverMerged = 'is never merged with feature work';
  const prompts = (name: string) => [skillInstructions(name), skillInstructions(name, { split: true })];

  it.each(['plan', 'plan-improve'])(
    '%s sizes the work for the agents of its Agents section, with and without split',
    (name) => {
      for (const text of prompts(name)) {
        expect(text).toContain('`Agents` section');
        expect(text).toContain('less per');
        expect(text).toContain('more for a stronger one');
        expect(text).not.toContain('normal run');
      }
      expect(skillInstructions('plan')).toContain(sized);
    },
  );

  it.each(['plan', 'plan-improve'])('%s keeps a run whose own agents can do the whole change whole', (name) => {
    const [plain, split] = prompts(name);
    expect(split).toContain(own);
    expect(split).toContain('implement and review agents');
    expect(plain).not.toContain(own);
  });

  it.each(['plan', 'plan-improve'])('%s keeps the first task of shared changes apart from feature work', (name) => {
    expect(skillInstructions(name, { split: true })).toContain(neverMerged);
  });

  it('plan sizes the parts of a split for the subtask agents', () => {
    expect(skillInstructions('plan', { split: true })).toContain(
      'size each task so the subtask agents do it well in one pass',
    );
  });
});

describe('the split keep: section', () => {
  it.each(['plan', 'plan-improve'])('%s says keep entries, tasks that change the tree and new proofs', (name) => {
    const text = skillInstructions(name, { split: true });
    expect(text).toContain('`keep` entry');
    expect(text).toMatch(/tasks are only work that changes the tree/i);
    expect(text).toContain('`new <test>`');
  });
});

describe('implement skill rules', () => {
  const rules = [
    NEAR_TESTS_RULE,
    "Change files with the runtime's own edit and write tools, and read them with its read tool.",
    'Use the shell to run commands, not to rewrite files.',
    'Rerun each failed command in the sandbox after the change, and end only when it passes.',
    '`summary` says which command still fails and why.',
  ];

  it.each([
    ['implement skill', skillInstructions('implement')],
    ['implement-improve skill', skillInstructions('implement-improve')],
  ])('%s holds the near-tests, edit-tool and rerun rules', (_name, text) => {
    for (const rule of rules) {
      expect(text).toContain(rule);
    }
  });

  it.each(['implement', 'implement-improve'])('%s skill holds the structure and quick-check rules', (name) => {
    const text = shown(name);
    expect(text).toContain('A new responsibility goes in its own file, named for it.');
    expect(text).toContain('is split by responsibility, never squeezed');
    expect(text).toContain('search the tree for one that does the same and use it');
    expect(text).not.toContain('run every check of `.swarmloop.json`');
    expect(skill(name)).not.toContain('Run only the spec files of the files you changed');
  });

  it('says in the near-tests rule what to run, how to read it and what to leave to the checks step', () => {
    for (const clause of [
      'never a whole folder or the whole suite',
      'Write the output of a test run to a file under /tmp, outside the working directory',
      'Run a test again only after an edit, or after it was red',
      'a general line in a brief that asks for tests, builds or linters',
      'which you run once',
      'A type check is allowed while you edit, to find what a change broke; do not run it as a last check before the hand-over',
      'Give a long command its time, up to 10 minutes, and wait for it in the foreground',
      'never wait for a command with a loop of sleep or pgrep',
    ]) {
      expect(NEAR_TESTS_RULE).toContain(clause);
    }
  });

  it('puts the near-tests rule once in the first turn and in each follow-up', () => {
    for (const text of [skillInstructions('implement'), skillInstructions('implement-improve')]) {
      expect(text.split(NEAR_TESTS_RULE)).toHaveLength(2);
    }
    for (const text of [
      implementFollowUp('- item', '## checks\nFAIL npm test', [], null),
      implementImproveFollowUp(null, null),
    ]) {
      expect(text).not.toContain(NEAR_TESTS_RULE);
    }
  });

  it('has no prompt or skill that says to run every check of the project', () => {
    const skillsDir = join(__dirname, '../../../../../skills');
    const files = (readdirSync(skillsDir, { recursive: true }) as string[]).filter((f) => f.endsWith('SKILL.md'));
    const texts = [
      ...files.map((file) => readFileSync(join(skillsDir, file), 'utf8')),
      skillInstructions('implement'),
      skillInstructions('implement-improve'),
      implementFollowUp('- item', '## checks\nFAIL npm test', [], null),
      implementImproveFollowUp(null, null),
      checksStillRed([{ repo: 'api', command: 'npm test', tail: 'FAIL' }], null),
    ];
    expect(files.length).toBeGreaterThan(5);
    for (const text of texts) {
      expect(text).not.toContain('run every check of `.swarmloop.json`');
    }
  });

  it('returns the code review on a function made more complex than its limit', () => {
    const text = skill('code-review/code');
    expect(text).toContain('A function this change makes more complex than 20');
    expect(text).toContain(
      "a function listed in the project's complexity baseline that the change makes more complex than its listed number",
    );
    expect(text).toContain('the fix is a split by responsibility');
  });

  it('implement moves out the part of a listed function it touches first', () => {
    const text = skill('implement');
    expect(text).toContain(
      "add to a function listed in the project's complexity baseline, it first moves out the part it touches",
    );
    expect(text).toContain('It never adds an entry to the list');
  });

  it("the code skill's security section follows every outside value to its use", () => {
    const text = skill('code-review/code');
    const phrases = [
      'HTTP path, query, body, headers and cookies',
      'uploaded files and their names',
      'CLI arguments',
      'webhook payloads',
      'values from a code host',
      "an agent's output",
      'env read at request time',
      'a file path (resolved, then required to stay inside its root)',
      'a process argument (an argument array with no shell, never a shell string)',
      'a URL the server fetches (an allowed host)',
      'HTML or markdown shown to a person (escaped)',
      'a raw SQL string or a regular expression built from it',
      'an object key (no `__proto__`, `constructor`)',
      'a redirect target',
      'a log line (no secret)',
      'is checked to be a string, because a query or body field may be an array',
      'against the rules `closed-by-default` and `access-matrix` of /work/brief/skills/plan/architecture-standard.md',
      'a finding of one of them in the diff is critical, not hypothetical',
      'lists every outside value and where it goes',
    ];
    for (const phrase of phrases) expect(text).toContain(phrase);
  });

  it('returns the code review on squeezed code and on duplicated logic', () => {
    const text = skill('code-review/code');
    expect(text).toContain('code was squeezed to pass a rule');
    expect(text).toContain('new logic duplicates existing code');
  });

  it('keeps implement-improve from ending on a red command', () => {
    expect(skill('implement-improve')).toContain('When there is no gap and no command came back red, leave the files.');
  });

  it.each(['research', 'plan', 'plan-improve', 'implement', 'implement-improve', 'requirements', 'jira'])(
    '%s names no runtime tool',
    (name) => {
      expect(skill(name)).not.toMatch(/\b(Glob|Grep)\b/);
    },
  );
});

describe('skillText', () => {
  const raw = ['common', '[plan tool] with', '[no plan tool] without', 'end'].join('\n');

  it('keeps the lines of the runtime with a plan tool', () => {
    expect(skillText(raw, true)).toBe(['common', 'with', 'end'].join('\n'));
  });

  it('keeps the lines of the runtime without one', () => {
    expect(skillText(raw, false)).toBe(['common', 'without', 'end'].join('\n'));
  });

  it('swaps the near-tests mark for the rule', () => {
    expect(skillText(['a', NEAR_TESTS_MARK, 'b'].join('\n'), true)).toBe(['a', NEAR_TESTS_RULE, 'b'].join('\n'));
  });

  it('swaps the planner core mark for the core text', () => {
    expect(skillText(['a', PLANNER_CORE_MARK, 'b'].join('\n'), true)).toBe(['a', plannerCore(), 'b'].join('\n'));
  });

  it('swaps a planner core section mark for that section of the core', () => {
    const heading = "A repository's environment";
    expect(skillText(['a', `[planner core: ${heading}]`, 'b'].join('\n'), true)).toBe(
      ['a', plannerCoreSection(heading), 'b'].join('\n'),
    );
    expect(plannerCoreSection(heading)).not.toMatch(/^## /m);
    expect(plannerCoreSection(heading)).not.toContain('Decide what you hold');
    expect(() => plannerCoreSection('No such heading')).toThrow('No such heading');
  });

  it('swaps the backlog actions mark for the action list', () => {
    expect(skillText(['a', BACKLOG_ACTIONS_MARK, 'b'].join('\n'), true)).toBe(
      ['a', backlogActionsText(), 'b'].join('\n'),
    );
  });

  it('swaps the reading-with-a-reader mark for the asking text', () => {
    expect(skillText(['a', READING_WITH_A_READER_MARK, 'b'].join('\n'), true)).toBe(
      ['a', readingWithAReader(), 'b'].join('\n'),
    );
  });

  it('reads a part of the core by its heading through skillSection', () => {
    const part = skillSection('plan', 'Pass up what you do not hold');
    expect(part).not.toBe('');
    expect(plannerCore()).toContain(part);
  });

  it('gives the core to a reader of the backlog skill and to no reader of the implement skill', () => {
    expect(skillInstructions('backlog-plan')).toContain(plannerCore());
    expect(skillInstructions('implement')).not.toContain(plannerCore());
  });

  it('leaves the quote check out of the core, which the asking text of the reader carries', () => {
    expect(plannerCore()).not.toContain('A fact checked by its quote');
    expect(readingWithAReader()).toContain('by its quote');
  });

  it.each([
    'research',
    'plan',
    'plan-improve',
    'backlog-plan',
    'implement',
    'implement-improve',
    'code-review/requirements',
    'code-review/code',
    'code-review/behavior',
    'code-review/report',
  ])('gives the %s skill the asking text by its mark, once and never as a copy', (name) => {
    const text = skill(name);
    expect(text.split('\n').filter((line) => line === READING_WITH_A_READER_MARK)).toHaveLength(1);
    for (const line of readingWithAReader()
      .split('\n')
      .filter((line) => line.length > 20)) {
      expect(text).not.toContain(line);
    }
    const prompt = skillInstructions(name, { split: true });
    expect(prompt.split(readingWithAReader())).toHaveLength(2);
    const reads =
      'The reader is for searching and reading around the change; the diff, the lines under review and the lines being edited you read yourself.';
    const own = /^(implement|implement-improve|code-review\/)/.test(name);
    expect(text.includes('[shared: reader/own-reads.md]')).toBe(own);
    expect(text).not.toContain(reads);
    expect(prompt.includes(reads)).toBe(own);
  });

  it('leaves the asking text out of the plan section for a person', () => {
    expect(skillSection('plan', 'Answer a person')).not.toContain(readingWithAReader());
    expect(skillSection('plan', 'Answer a person')).not.toBe('');
  });

  it('leaves a text without markers as it is', () => {
    expect(skillText('a\n\nb\n', false)).toBe('a\n\nb\n');
  });
});

describe('shared skill files', () => {
  it('swaps a shared mark for the text of that file, which resolves its own marks', () => {
    expect(skillText(['a', '[shared: reader/own-reads.md]', 'b'].join('\n'), true)).toBe(
      ['a', sharedSkillText('reader/own-reads.md'), 'b'].join('\n'),
    );
    expect(skillText('[shared: implement/hand-over.md]', true)).toContain(
      sharedSkillText('implement/failed-job-scope.md'),
    );
    expect(skillText('[shared: implement/hand-over.md]', true)).not.toContain(SHARED_SKILL_MARK);
  });

  it('throws as a missing skill does when the file is missing', () => {
    expect(() => skillText('[shared: plan/no-such-file.md]', true)).toThrow(SwarmloopError);
    expect(() => skillText('[shared: plan/no-such-file.md]', true)).toThrow('plan/no-such-file.md');
  });

  it('finds a section that lives inside a shared file through skillSection', () => {
    expect(skill('code-review/code')).not.toMatch(/^## The decision$/m);
    expect(skillSection('code-review/code', 'The decision')).toContain('Give a `summary` list and the decision.');
    expect(skillSection('code-review/behavior', 'The decision')).toContain(
      'On `decision: return`, name one broken behavior in this diff.',
    );
  });

  it.each(['implement', 'implement-improve'])(
    'puts the failed-job rule once in the %s skill, with no mark left',
    (name) => {
      const text = skillInstructions(name);
      expect(text.split(sharedSkillText('implement/failed-job-scope.md'))).toHaveLength(2);
      expect(text).not.toMatch(/^\[shared: /m);
    },
  );

  it.each(['code-review/behavior', 'code-review/requirements'])(
    'shares the failed-job rule of implement with %s',
    (name) => {
      expect(shown(name)).toContain(sharedSkillText('implement/failed-job-scope.md'));
    },
  );

  it.each(['code-review/requirements', 'code-review/code', 'code-review/behavior'])(
    'tells %s what the Files outside the plan section lists',
    (name) => {
      expect(skillInstructions(name)).toContain(
        "The Files outside the plan section lists the files the change touches outside the task's own files.",
      );
    },
  );

  it.each([
    ['plan/agents-section.md', ['plan', 'plan-improve']],
    ['plan/impact-section.md', ['plan', 'plan-improve']],
    ['plan/file-size.md', ['plan', 'plan-improve']],
    ['plan/plan-only.md', ['plan', 'plan-improve']],
    ['plan/split-section.md', ['plan', 'plan-improve']],
    ['plan/no-split.md', ['plan', 'plan-improve']],
    ['plan/limits.md', ['plan', 'implement']],
    ['plan/code-quality.md', ['plan', 'plan-improve', 'implement']],
    ['plan/read-scope.md', ['plan', 'research']],
    ['plan/sibling-wait.md', ['plan', 'research']],
    ['implement/hand-over.md', ['implement', 'implement-improve']],
    ['code-review/review-core.md', ['code-review/requirements', 'code-review/code', 'code-review/behavior']],
    ['code-review/decision.md', ['code-review/code', 'code-review/behavior']],
  ])('gives each skill the text of %s once and keeps no copy of it in a skill file', (path, names) => {
    const shared = sharedSkillText(path);
    for (const name of names) {
      expect(skill(name)).toContain(`\n[shared: ${path}]\n`);
      expect(skill(name)).not.toContain(shared);
      expect(skillInstructions(name, { split: true }).split(skillText(shared, true))).toHaveLength(2);
    }
  });

  it.each(['research', 'plan', 'plan-improve', 'implement', 'implement-improve', 'code-review/requirements'])(
    'gives the %s skill the task scope and the linked context once',
    (name) => {
      expect(skillInstructions(name).split(sharedSkillText('plan/task-scope.md').trim())).toHaveLength(2);
      expect(
        skillInstructions(name).split(
          'What the result of the task depends on is part of the task, wherever in the code it lies.',
        ),
      ).toHaveLength(2);
    },
  );
});

describe('the plan skills', () => {
  it.each(['plan', 'plan-improve'])('the %s prompt is the same for every runtime and names no answer label', (name) => {
    const prompt = skillInstructions(name, { split: true });
    expect(skillInstructions(name, { split: true, planTool: false })).toBe(prompt);
    expect(prompt).not.toMatch(/\[(no )?plan tool\]/);
    expect(prompt).not.toMatch(/^(plan|summary|tasks|contract|keep|questions):$/m);
  });
});

describe('project rules in the skill instructions', () => {
  const rules = [{ heading: 'Project rules (api)', body: 'Keep it small.\n' }];

  it('is byte-identical without rules', () => {
    expect(skillInstructions('plan', { rules: [] })).toBe(skillInstructions('plan'));
  });

  it('puts each section after the skill text, and holds no requirements', () => {
    const text = skillInstructions('plan', { rules });
    expect(text.indexOf('Project rules (api):')).toBeGreaterThan(text.indexOf('# '));
    expect(text.endsWith('\n\nProject rules (api):\nKeep it small.')).toBe(true);
    expect(text).not.toContain('Requirements:');
  });
});

describe('skillMessage', () => {
  const mounts = [{ hostPath: '/nonexistent', containerPath: '/work/api' }];
  const sections = [{ heading: 'Plan', body: 'one\n' }];

  it('holds the working directory, the requirements and the sections, and no skill text and no rule', () => {
    const message = skillMessage('plan', '{"prompt":"Update the field"}', ['api'], sections, mounts);
    expect(message).toContain('The only working directory is /work/api (api).');
    expect(message).not.toContain('Do not run tests');
    expect(message).toContain('Requirements:');
    expect(message.endsWith('\n\nPlan:\none')).toBe(true);
    expect(message).not.toContain(skillInstructions('plan').split('\n')[0]);
  });

  it('lists the worktrees when it has no mounts', () => {
    expect(skillMessage('plan', '{}', ['api'])).toContain('Worktrees:\n- api');
  });
});

describe('workingDirectoryBlock', () => {
  it('says a scratch copy is read only, on its own line and on no other', () => {
    const block = workingDirectoryBlock(
      ['api', 'web'],
      [
        { hostPath: '/nonexistent', containerPath: '/work/api', scratch: true },
        { hostPath: '/nonexistent', containerPath: '/work/web' },
      ],
    );
    const sentence = 'It is read only: a throwaway copy where nothing is committed.';
    const [api, web] = block.split('\n').filter((line) => line.startsWith('- '));
    expect(api).toContain(sentence);
    expect(web).not.toContain(sentence);
  });
});

describe('agentLanguageRule', () => {
  const ENGLISH = 'Write in English, even when the request is in another language.';

  it('is only its first sentence for English and for no language', () => {
    expect(agentLanguageRule()).toBe(ENGLISH);
    expect(agentLanguageRule('en')).toBe(ENGLISH);
  });

  it('names the language and keeps the repository and the change in English for another one', () => {
    expect(agentLanguageRule('uk')).toBe(
      'Write in Ukrainian, even when the request is in another language. ' +
        "Code, comments, documentation and every other file in a repository, commit messages, and the `change` of a result are in English, unless the project's own rules name another language.",
    );
    expect(agentLanguageRule('zh')).toContain('Write in Chinese (Simplified),');
  });

  it('is English for a code outside the list', () => {
    expect(agentLanguageRule('xx')).toBe(ENGLISH);
  });
});

describe('fix-the-cause sentence', () => {
  it.each(['implement', 'implement-improve', 'code-review/code', 'code-review/behavior'])(
    '%s names the special case keyed on what the failure showed',
    (name) => {
      expect(shown(name)).toContain('keyed on the specific name, message text, id or value seen in the failure');
    },
  );

  it.each(['code-review/code', 'code-review/behavior'])(
    "%s reads implement's cause against the failure and the diff",
    (name) => {
      expect(skill(name)).toContain("Read implement's `cause:` against the failure and the diff");
    },
  );
});

describe('needs: a task that needs a sibling waits for it', () => {
  it('has the plan skill name needs: and never ask for a stop-and-report item', () => {
    const plan = skill('plan');

    expect(plan).toContain('sends `needs`');
    expect(plan).toContain('A checklist never has an item like "stop and report if X is missing"');
    expect(plan).not.toMatch(/^- .*stop and report/im);
  });

  it('plan says when and how to send needs', () => {
    expect(skill('plan')).toContain('sends `needs`, one entry per sibling task id with what it needs from that task');
  });

  it('implement says when to send needs, and leaves the format to the result schema', () => {
    expect(skill('implement')).toContain('fill `needs` with one entry per sibling task');
    expect(skill('implement')).not.toContain('`- <id>: <what it needs from that task>`');
  });

  it('research says when to send needs, and leaves the format to the result schema', () => {
    const text = skill('research');
    expect(text).toContain('Then send `needs` and nothing else');
    expect(text).not.toContain('`- <id>: <what it needs from that task>`');
  });

  it('limits a fix that makes a job pass to the files of the task and leaves a red job of a sibling alone', () => {
    const text = shown('implement');

    expect(text).toContain("required only within the task's own files and the files of a sibling merged into its epic");
    expect(text).toContain("outside them it is a return unless a planner's answer allowed it");
    expect(text).toContain('named as the cause in `cause` and left alone');
  });

  it.each(['code-review/requirements', 'code-review/behavior'])(
    '%s returns a change to the file of another task with no dependency path',
    (name) => {
      expect(skill(name)).toMatch(/a change to a file .* another task lists/);
    },
  );
});

describe('the project base pointer', () => {
  const base = '/work/brief/skills/implement/project-base.md';

  const basePoints = ['400 counted lines', 'at most 12'];

  it.each(['implement', 'code-review/requirements'])(
    '%s names the project base file and holds none of its list',
    (name) => {
      const text = skill(name);
      expect(text).toContain(base);
      for (const point of basePoints) {
        expect(text).not.toContain(point);
      }
    },
  );

  it('the planner core names the project base file and holds none of its list', () => {
    expect(plannerCore()).toContain(base);
    for (const point of basePoints) {
      expect(plannerCore()).not.toContain(point);
    }
  });

  it('the project base takes its environment from the task before it and does not restate that task', () => {
    const text = readFileSync(join(__dirname, '../../../../../skills/implement/project-base.md'), 'utf8');
    expect(text).toContain('comes from the task before it');
    expect(text).toContain('customizations.swarmloop.checks');
    expect(text).toContain("A repository's environment");
    expect(text).not.toContain('and no checks yet');
  });

  it('the project base splits a heavy suite into areas, adds screens and lets CI run more than the checks', () => {
    const text = readFileSync(join(__dirname, '../../../../../skills/implement/project-base.md'), 'utf8');
    expect(text).toContain('split into areas by folders');
    expect(text).toContain('a change to a shared part runs every area');
    expect(text).toContain('"paths": ["<suite>/<area>/"');
    expect(text).toContain('1440x900');
    expect(text).toContain('390x844');
    expect(text).toContain('"browser": true');
    expect(text).toContain('may run more');
    expect(text).not.toContain('runs exactly the commands of the checks');
  });

  it('requirements reads every base point against the diff and returns missing points by name', () => {
    const text = skill('code-review/requirements');
    expect(text).toContain(`For a base task, read ${base}`);
    expect(text).toContain('check every point against the diff');
    expect(text).toContain('naming each missing point in a return');
  });

  it('plan names the project base file for a run that does not split', () => {
    expect(skillInstructions('plan')).toContain(base);
  });
});

describe('the reader', () => {
  const named = /claude|codex|cursor|sonnet|opus|haiku|gpt/i;
  const tools = /\b(Task|Agent|Grep|Glob|Bash|Explore)\b/;

  it('is told to quote, read whole blocks, search and count lists, say not found, mark inferences and not advise', () => {
    const prompt = readerPrompt();
    expect(prompt).toContain('Answer only what was asked');
    expect(prompt).toContain('quote the exact line');
    expect(prompt).toContain('Read the whole function or block before you say what it does');
    expect(prompt).toContain('Quote its guards and its branches instead of summing them up');
    expect(prompt).toContain('search the whole tree. Give the search you used and the count');
    expect(prompt).toContain('never cut the list silently');
    expect(prompt).toContain('`not found` with the search that found nothing');
    expect(prompt).toContain('as an inference');
    expect(prompt).toContain('contradicts');
    expect(prompt).toContain('Give no advice, no plan and no opinion');
    expect(prompt).toContain('You never change a file');
    expect(prompt).toContain('In a planner turn git is unavailable');
    expect(prompt).toContain("A task's proof must be something its own run can check");
  });

  it('names no runtime, model or tool', () => {
    expect(readerPrompt()).not.toMatch(named);
    expect(readerPrompt()).not.toMatch(tools);
    expect(readingWithAReader()).not.toMatch(named);
    expect(readingWithAReader()).not.toMatch(tools);
  });

  it('is asked narrowly, with the agent reading itself only to settle a doubt', () => {
    const asking = readingWithAReader();
    expect(asking).toContain('Ask narrow questions that name the files, the symbols and what you need');
    expect(asking).toContain('Ask everything that is independent in one call');
    expect(asking).toContain('ask for the full list with the search that made it');
    expect(asking).toContain('ask again more narrowly. Never fill the gap yourself');
    expect(asking).toContain('with one search for the quoted line, and never by rereading the file');
    expect(asking).toContain(
      "Hand the reading to the reader. Read yourself only to settle a doubt: a quote is missing, vague or marked as an inference, two facts disagree, or a decision rests on the fact and the reader's second, narrower answer did not settle it. Then read only the lines that settle it, the quoted range and the function around it, never a file or a search sweep the reader could do.",
    );
    expect(asking).toContain('The decisions, the actions and the result block are yours');
  });
});
