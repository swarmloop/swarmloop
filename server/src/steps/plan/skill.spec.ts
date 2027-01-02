import { readFileSync } from 'fs';
import { join } from 'path';
import { plannerCore, plannerCoreSection } from '../shared/planning/planner-core';
import { skillInstructions, skillSection } from '../shared/prompts/skill-prompt';
import { ONE_PATH_LINES } from '../shared/prompts/one-path.spec-helpers';
import type { Subtask } from '../../contract/steps/subtask';
import {
  planAnswersStep,
  planChatAmends,
  planChatFollowUp,
  planChatTakes,
  planFollowUp,
  planReadsAnswer,
  subtaskAsks,
} from './plan.prompts';

const raw = readFileSync(join(__dirname, '../../../../skills/plan/SKILL.md'), 'utf8');
const core = plannerCore();
const answer = skillSection('plan', 'Answer a person');
const section = skillSection('plan', 'Decide what you hold');
const passUp = skillSection('plan', 'Pass up what you do not hold');
const escalation = skillSection('plan', 'Escalate what you do not hold');
const sections = {
  subtask: skillSection('plan', 'Plan one task of an epic'),
  noStepRuns: skillSection('plan', 'No step runs'),
  amend: skillSection('plan', 'Amend an implemented plan'),
  subtaskAnswer: skillSection('plan', 'Answer a subtask'),
  actions: skillSection('plan', 'Act on the task list'),
  step: skillSection('plan', 'Answer a step'),
  decided: skillSection('plan', 'Give a decided answer'),
};

const CASES = [
  "a new behavior for the product's users",
  'a change of the requirements or the goal, or of an order the person set',
  'money (limits, plans)',
  'what a public repository shows about a person',
  'anything that weakens a project rule (security, a test, CI)',
  'anything you are not sure of',
];

describe('the plan skill, Answer a person', () => {
  it('points to the rule of the decisions the run holds and never invents a product decision', () => {
    expect(answer).toContain('Decide as `Decide what you hold` says');
    expect(answer).toContain('escalate as `Escalate what you do not hold` says');
    expect(answer).not.toContain('never invent a product decision');
    expect(plannerCoreSection('Decide what you hold')).toContain('Never invent a product decision.');
  });

  it('points to the field of the result format for the form of the reply and holds no copy of it', () => {
    expect(answer).toContain(
      'Write `reply` as its field in the result format says (a list stays a list, code stays code), with no ids.',
    );
    expect(answer).not.toContain('No JSON, no field names');
  });

  it('names only what its actions do and asks up the chain for the rest', () => {
    const sentence =
      'Your reply names only what your actions do. What you have no action for, such as bringing main into a tree or acting on a run that is not your own, you ask up the chain, and you never write it as done.';
    expect(answer).toContain(sentence);
    expect(planChatFollowUp([{ text: 'hi' }], 'RESULT')).toContain(sentence);
  });
});

describe('the plan skill, events and the cost of a change', () => {
  const sentences = [
    'Work follows an event: a value is worked out and stored only when something happened, and a write repeats nothing already stored.',
    'A change reads and writes only what it touches: its cost follows what changed, not how much is stored.',
  ];

  it('says that work follows an event and that a change touches only what changed', () => {
    for (const sentence of sentences) expect(raw).toContain(sentence);
  });

  it('puts both lines into a first plan prompt, whole or split', () => {
    for (const split of [false, true]) {
      const prompt = skillInstructions('plan', { split });
      for (const sentence of sentences) expect(prompt).toContain(sentence);
    }
  });
});

describe('the plan skill and the planner core', () => {
  it('includes the core once, after Answer a person, and repeats none of its rules', () => {
    expect(raw.split('[planner core]')).toHaveLength(2);
    expect(raw.indexOf('[planner core]')).toBeGreaterThan(raw.indexOf('## Answer a person'));
    expect(raw).not.toContain('Give each decision with a one-line reason');
    for (const kind of CASES) expect(raw).not.toContain(kind);
  });

  it('keeps the core out of a first plan prompt', () => {
    for (const split of [false, true]) {
      const prompt = skillInstructions('plan', { split });
      expect(prompt).not.toContain('Pass up what you do not hold');
      expect(prompt).not.toContain('Give each decision with a one-line reason');
    }
  });

  it('states when a decision is recorded once, in its own section that the merge look names', () => {
    const decision = plannerCoreSection('What a decision is');
    expect(core.split('## What a decision is')).toHaveLength(2);
    expect(decision).toContain('would go wrong without it');
    expect(decision).toContain('still given in full');
    expect(plannerCoreSection('The look after a merge')).toContain('`What a decision is`');
    expect(plannerCoreSection('The look after a merge')).toContain('No change is the usual answer');
    expect(raw).not.toContain('would go wrong without it');
  });

  it("takes the core's environment section into a first prompt, above Split, and repeats none of it", () => {
    const mark = "[planner core: A repository's environment]";
    expect(raw.split(mark)).toHaveLength(2);
    expect(raw.indexOf(mark)).toBeLessThan(raw.indexOf('## Split'));
    for (const sentence of ['starts with a task that only gives it one', 'and no checks yet']) {
      expect(raw).not.toContain(sentence);
    }
    const question =
      'a task that is more than giving it one sends `questions` in place of the plan, saying that the environment task has to merge first';
    for (const split of [false, true]) {
      const prompt = skillInstructions('plan', { split });
      expect(prompt).toContain(plannerCoreSection("A repository's environment"));
      expect(prompt).toContain(question);
    }
  });
});

describe('the shared changes rule', () => {
  const mark = '[planner core: Shared changes first]';
  const shared = plannerCoreSection('Shared changes first');

  it('states the rule once in the core, for the epic and the milestone planner', () => {
    expect(shared).toContain('one first task that holds only those shared changes');
    expect(shared).toContain('Aim for a depth of at most 3');
    expect(shared).toContain('in its `summary`');
    expect(shared).toContain('the backlog planner in its message');
    expect(raw).not.toContain('Aim for a depth of at most 3');
    expect(raw).not.toContain('is shared, and so are the changes that several tasks need');
  });

  it('is taken into the Split section by its mark, and into the split prompt only', () => {
    expect(raw.split(mark)).toHaveLength(2);
    expect(raw.indexOf(mark)).toBeGreaterThan(raw.indexOf('## Split'));
    expect(raw.indexOf(mark)).toBeLessThan(raw.indexOf('## Answer a person'));
    expect(skillInstructions('plan', { split: true })).toContain(shared);
    expect(skillInstructions('plan', { split: false })).not.toContain(shared);
  });

  it('reaches the backlog planner in its whole core, the same copy', () => {
    expect(skillInstructions('backlog-plan')).toContain(shared);
  });
});

describe('the brief comparison rule', () => {
  const mark = '[planner core: A new task or a plan change]';
  const brief = plannerCoreSection('A new task or a plan change');

  it('is taken into the Split section by its mark, and into the split and backlog prompts once', () => {
    expect(raw.split(mark)).toHaveLength(2);
    expect(raw.indexOf(mark)).toBeGreaterThan(raw.indexOf('## Split'));
    expect(raw.indexOf(mark)).toBeLessThan(raw.indexOf('## Answer a person'));
    for (const prompt of [skillInstructions('plan', { split: true }), skillInstructions('backlog-plan')]) {
      expect(prompt.split(brief)).toHaveLength(2);
      expect(prompt).toContain('compare the brief with them');
    }
    expect(skillInstructions('plan', { split: false })).not.toContain(brief);
  });

  it('says a step of a run that is not a subtask gets the file of a test its change broke, with no task, and a subtask escalates it', () => {
    expect(skillSection('plan', 'Answer a step')).toContain(
      'A step of a run that is not a subtask that asks for the file of a test its change broke gets it: name the file in your decision, which gives it to the run, and add no task for it.',
    );
    expect(skillSection('plan', 'Answer a step')).toContain(
      "A subtask's planner escalates that question, and the epic's planner gives the file with `changeTask` `files`",
    );
    expect(skillSection('plan', 'Act on the task list')).toContain(
      'is in a file that an unfinished sibling lists too, give the part that file the same way',
    );
    expect(skillSection('plan', 'Act on the task list')).toContain(
      'a sibling that has not started takes a `changeTask` `depends` with its whole list and the part added',
    );
    expect(skillSection('plan', 'Act on the task list')).toContain(
      'a sibling that has started makes the part wait for it with `waitFor`, since the chain adds no edge between two started tasks',
    );
  });
});

describe('the proving rule', () => {
  const mark = '[planner core: Proving the work]';
  const proving = plannerCoreSection('Proving the work');

  it('states the proving rule once in the core', () => {
    for (const phrase of [
      'Besides the narrowest test of each item, the work has scenario tests',
      'the task that joins the others, or to the last task',
      'follows the rewrite method',
      'Its recorded tests pass unchanged on the new code, and a difference is a bug or one the requirements name',
      '`ARCHITECTURE.md`, written from the requirements: its parts, the one path data takes through them and which part owns which state',
      'The requirements reviewer returns work whose combinable features have no scenario test',
      'The map task of a new project gives it an `ARCHITECTURE.md`',
      'a result that must hold, not a kind of test',
      'a flow has one whole-flow test, and its variants are proven at a cheaper level',
      'never a proof for its level, unless the brief names the kind of test and says why',
    ]) {
      expect(proving).toContain(phrase);
    }
    expect(core.replace(proving, '')).not.toContain('scenario tests');
  });

  it('is taken into a first plan prompt by its mark, above Split, and not into a prompt with the whole core', () => {
    expect(raw.split(mark)).toHaveLength(2);
    expect(raw.indexOf(mark)).toBeLessThan(raw.indexOf('## Split'));
    expect(raw.indexOf(mark)).toBeLessThan(raw.indexOf('## Answer a person'));
    for (const split of [false, true]) {
      const prompt = skillInstructions('plan', { split });
      expect(prompt).toContain(proving);
      expect(prompt).not.toContain('Pass up what you do not hold');
    }
  });

  it.each(['implement', 'implement-improve', 'code-review/requirements'])('is taken into the %s prompt', (name) => {
    const text = readFileSync(join(__dirname, `../../../../skills/${name}/SKILL.md`), 'utf8');
    expect(text.split(mark)).toHaveLength(2);
    expect(skillInstructions(name)).toContain(proving);
  });
});

describe('the plan skill, Decide what you hold', () => {
  it('decides from the decisions the run holds, with a one-line reason, and escalates only what none of them settles', () => {
    expect(section).toContain('the decisions you already hold');
    expect(section).toContain('a one-line reason');
    expect(section).not.toContain('escalate');
  });

  it('holds how the steps of a run work, and answers a question a step mode settles without passing it up', () => {
    for (const text of [section, core]) {
      expect(text).toContain('how the steps of a run work');
      expect(text).toContain('never passed up');
    }
  });

  it.each(CASES)('escalates only in the case: %s', (kind) => {
    expect(passUp).not.toBe('');
    expect(passUp).toContain(kind);
    expect(core.split(kind)).toHaveLength(2);
  });

  it('names no project and no person', () => {
    // The manifest file and folder of the product are not a project's name.
    const text = `${core}${section}${passUp}${escalation}`.replaceAll(/\.swarmloop(\.json|\/)/g, '');
    expect(text).not.toMatch(/swarmloop|@\w/i);
  });
});

describe('the plan skill and the architecture files', () => {
  it('lists a mechanism file only for an item that changes a rule or a design, and names no Today line', () => {
    expect(raw).toContain("lists that mechanism's architecture file in its files");
    expect(raw).toContain('touches no architecture file');
    expect(raw).not.toMatch(/`Today`/);
  });

  it('holds no fix-only coverage sentence and keeps the epic-part rule', () => {
    expect(raw).not.toContain('A fix covers every path of its mechanism');
    expect(skillInstructions('plan')).not.toContain('A fix covers every path of its mechanism');
    expect(raw).toContain('You plan one task of an epic. Change only what this task owns.');
  });
});

describe('the planner prompts that carry the rule', () => {
  const task = { id: 'a', title: 'A', description: 'Do a', status: 'waiting', depends: [] } as unknown as Subtask;
  const notCarried = ['The look after a merge', 'A fact checked by its quote'];

  function carriesRule(prompt: string): void {
    expect(prompt).toContain(passUp);
    expect(prompt).toContain(escalation);
    for (const heading of notCarried) expect(prompt).not.toContain(heading);
  }

  it('gives the answer step of a question the rule of a step and the decisions it holds', () => {
    const prompt = planAnswersStep('research', 'Which one?', 'RESULT');
    expect(prompt).toContain(sections.step);
    expect(prompt).toContain(section);
    carriesRule(prompt);
  });

  it('gives the decided answer its own section, without the rule that escalates', () => {
    const prompt = planReadsAnswer('research', 'Which one?', 'escalated', 'ANSWER', 'RESULT');
    expect(prompt).toContain(sections.decided);
    expect(prompt).not.toContain(sections.step);
    expect(prompt).not.toContain('escalate it');
  });

  it('gives the message of a person both sections', () => {
    const prompt = planChatFollowUp([{ text: 'hi' }], 'RESULT');
    expect(prompt).toContain(answer);
    expect(prompt).toContain(section);
    carriesRule(prompt);
  });

  it('holds nothing but the answers and the result text in the plain follow-up', () => {
    expect(planFollowUp('', 'R')).toBe('R');
    expect(planFollowUp(' A ', 'R', 'Head:')).toBe('Head:\nA\n\nR');
  });

  it("tells the planner of a run no step drives what it may do, with the person's words", () => {
    const prompt = planChatTakes([{ text: ' first ' }, { text: 'second' }], 'RESULT');
    for (const part of [answer, section, sections.noStepRuns, "The person's words:\nfirst\n\nsecond", 'RESULT'])
      expect(prompt).toContain(part);
    carriesRule(prompt);
    expect(prompt).toContain(
      'You may also answer; or resume, and the run goes on; or replay from a step with an instruction',
    );
    expect(prompt).not.toContain(sections.subtask);
    expect(planChatTakes([{ text: 'hi' }], 'RESULT', true)).toContain(sections.subtask);
  });

  it('gives the subtask section only to the planner of a subtask', () => {
    expect(planChatFollowUp([{ text: 'hi' }], 'RESULT')).not.toContain(sections.subtask);
    expect(planChatFollowUp([{ text: 'hi' }], 'RESULT', true)).toContain(sections.subtask);
    expect(planChatAmends([{ text: 'hi' }], 'RESULT', true)).toContain(sections.subtask);
  });

  it('gives the amendment its section', () => {
    expect(planChatAmends([{ text: 'hi' }], 'RESULT')).toContain(sections.amend);
  });

  it('gives a subtask question the decide rule and the escalate section, with and without the task list', () => {
    const without = subtaskAsks(task, 'Which?', '- c', null);
    const withTasks = subtaskAsks(task, 'Which?', '- c', null, [task]);
    for (const prompt of [without, withTasks]) {
      expect(prompt).toContain(sections.subtaskAnswer);
      expect(prompt).toContain(section);
      carriesRule(prompt);
    }
    expect(without).not.toContain(sections.actions);
    expect(withTasks).toContain(sections.actions);
    expect(withTasks).toContain('- a (waiting): A; depends: none');
  });

  it('holds each new section in the skill and out of the first prompt', () => {
    const first = skillInstructions('plan', { split: true });
    for (const text of Object.values(sections)) {
      expect(text).not.toBe('');
      expect(first).not.toContain(text);
    }
    expect(raw.indexOf('## Answer a subtask')).toBeGreaterThan(raw.indexOf('## Answer a person'));
    expect(raw.indexOf('## Give a decided answer')).toBeLessThan(raw.indexOf('[planner core]\n\n## Escalate'));
  });

  it('keeps no rule line of its own in the follow-ups of a person', () => {
    const prompt = planChatFollowUp([{ text: 'hi' }], 'RESULT');
    expect(prompt).not.toContain('DRY, KISS, SOLID');
    expect(prompt).not.toContain('The requirements in this message are the whole task');
  });
});

describe('the plan skill, Screens', () => {
  const design = readFileSync(join(__dirname, '../../../../skills/plan/design.md'), 'utf8');

  it('keeps the Screens section for a project with screens only', () => {
    expect(raw.indexOf('## Screens')).toBeLessThan(raw.indexOf('## Split'));
    const without = skillInstructions('plan', { split: true });
    expect(without).not.toContain('## Screens');
    expect(without).toContain('## Split');
    for (const split of [false, true]) {
      const prompt = skillInstructions('plan', { split, screens: true });
      expect(prompt).toContain('## Screens');
      expect(prompt).toContain('an entry of `drawings` in your result');
      expect(prompt).toContain('/work/brief/skills/plan/design.md');
    }
  });

  describe('the pictures of the pages to draw', () => {
    const screens = raw.split(/^## Screens$/m)[1]?.split(/^## Split$/m)[0] ?? '';

    it('draws only the listed pages with no approved picture, and nothing for a person picture', () => {
      expect(screens).toContain('the checked pages with no approved picture');
      expect(screens).toContain(
        "A picture the person attached to the task, its epic or its backlog task is a page's approved look: nothing is drawn for that page",
      );
    });

    it('names every approved picture of a page in approvedLooks, one entry each', () => {
      expect(screens).toContain('gets one entry in `approvedLooks` for each');
    });

    it('gives each drawing as page, state and html, never as a file of the repository', () => {
      expect(screens).toContain('`html` is one HTML file that draws it');
      expect(screens).toContain('never a file of the repository');
    });

    it('starts from the page as it is now and draws the data at real size', () => {
      expect(screens).toContain('starts from the page as it is now');
      expect(screens).toContain('the most entries each list on the page shows and the longest texts');
      expect(screens).toContain('ask your planner through `questions` (a part: `question`) before you draw');
    });

    it('lists the fixture files of the page in the items that build it', () => {
      expect(screens).toContain("List the page's fixture files in the `files` of the plan items that build the page");
    });

    it('sees its renders, redraws them, and sends the final result without drawings when they follow the brief', () => {
      expect(screens).toContain('Your renders come back to you in your next message');
      expect(screens).toContain('send the final result without `drawings` when all of them follow them');
    });

    it('asks for the pictures again in askPictures and keeps questions free of pictures', () => {
      expect(screens).toContain('send `askPictures` with a short explanation for the person');
      expect(screens).toContain("never in `questions` or a part's `question`");
      expect(screens).toContain('`questions` is for everything else and carries no pictures');
    });

    it('sends no change, judges no small change and removes no picture', () => {
      expect(screens).toContain(
        'Do not send `change` for a drawing, do not judge whether a change is small, and do not remove a picture.',
      );
      expect(screens).not.toContain('change: removed');
    });

    it('asks the OK as the picture question, and redraws an answer with changes', () => {
      expect(screens).toContain('`Do you approve the picture of <page>[, <state>]? Answer OK, or say what to change.`');
      expect(screens).toContain('`Do you approve these pictures?` with a line `- <page>[, <state>]` for each');
      expect(screens).toContain('An OK approves them all');
      expect(screens).toContain(
        'draw only those again with the changes and send them in `drawings`; only they are asked again',
      );
    });

    it('points to the method file of drawing', () => {
      expect(screens).toContain('/work/brief/skills/plan/design.md');
    });

    it('has no mockup wording', () => {
      expect(screens).not.toMatch(/mockup/i);
    });
  });

  it('gives the method of a page, its states and a scene marked busy until its first frame', () => {
    expect(design).toContain('# Drawing a page');
    for (const state of ['open tab', 'list', 'menu', 'dialog', 'drawer', 'hover']) {
      expect(design).toContain(state);
    }
    expect(design).toContain('## Start from the page as it is now');
    expect(design).toContain('aria-busy="true"');
    expect(design).toContain('composition, camera and materials');
  });

  it('has no small change decided against a mockup in the planner core', () => {
    expect(core).not.toContain('mockup');
    expect(core).not.toContain('small change');
  });
});

describe('the checks, screens and rewrite rules of the planner core', () => {
  const proving = plannerCoreSection('Proving the work');

  it('closes each milestone with a task that runs each heavy suite whole', () => {
    expect(proving).toContain('Each milestone ends with a closing task that runs each heavy suite whole');
    expect(proving).toContain("its files include the suite's list of areas");
    expect(proving).toContain('CI runs every command of the checks and may run more');
  });

  it('names the rewrite method by file and keeps the reviewer return word for word', () => {
    expect(proving).toContain('`legacy-rewrite.md` of the plan skill');
    expect(proving).not.toContain('/work/brief/skills');
    expect(proving).toContain(
      'Review. The requirements reviewer returns work whose combinable features have no scenario test that combines them, and an upgrade whose recorded tests do not pass unchanged on the new code.',
    );
  });

  it('gives a repository whose app has pages and no screens a task of its own', () => {
    const environment = plannerCoreSection("A repository's environment");
    expect(environment).toContain(
      'gets them in a task of its own, first for that repository after its environment and setup tasks',
    );
    expect(environment).toContain('A task that adds a page adds it to `screens`');
    expect(environment).toContain('1440x900 and 390x844');
  });
});

describe('the rewrite method', () => {
  const method = readFileSync(join(__dirname, '../../../../skills/plan/legacy-rewrite.md'), 'utf8');
  const path = '/work/brief/skills/plan/legacy-rewrite.md';

  it('names the four milestones in order', () => {
    const names = ['The legacy runs', 'Record what the legacy system does', 'The rewrite', 'Improvements'];
    const at = names.map((name) => method.indexOf(`**${name}.**`));
    expect(at.every((index) => index >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it('records eleven groups against the coverage list with seven row statuses and three kinds of break', () => {
    const groups = [
      'API',
      'Pages and screens',
      'Access and security',
      'Commands',
      'Background work and events',
      'Data',
      'Files and documents',
      'Outbound',
      'Scenarios, rules and time',
      'Settings and compatibility',
      'Speed',
    ];
    for (const group of groups) expect(method).toContain(`- **${group}**`);
    expect(method).toContain('docs/PARITY.md');
    for (const status of ['holds', 'differs', 'named difference', 'unsteady', 'absent', 'not provable', 'pending']) {
      expect(method).toContain(status);
    }
    for (const kind of ['a condition or a validation rule', 'a computed value people rely on', 'an effect']) {
      expect(method).toContain(kind);
    }
  });

  it('holds the Go clock overlay and the static parity report', () => {
    expect(method).toContain('go build -overlay');
    expect(method).toContain('index.html');
  });

  it('writes a golden only by the record mode on the legacy target, never by hand or to make the new code pass', () => {
    expect(method).toContain(
      'A golden is written only by its record mode on the legacy target, never by hand and never to make the new code pass.',
    );
  });

  it('is read by the run planner, by its path', () => {
    expect(skillInstructions('plan')).toContain(path);
  });

  it('has the closing task of milestones 3 and 4 list what was recorded, what holds and each named difference in its account', () => {
    expect(method).toContain(
      "The closing task of milestones 3 and 4 lists in its account, for its merge request, the behaviors recorded, those that hold and each named difference, with the numbers of the parity report's verdict.",
    );
  });

  it('keeps the paths of an old API that other systems call, and reaches each target through its own base address', () => {
    expect(method).toContain(
      'The paths of an old API that other systems call stay as they are, unless the requirements name another address.',
    );
    expect(method).toContain(
      "For paths that stay, this takes the place of the project base's `/api`, and the entry service sends them to the API.",
    );
    expect(method).toContain(
      'When the requirements name another address, the harness reaches each target through its own base address, so the new prefix is not a difference of any row.',
    );
  });
});

describe('the architecture standard in the plan', () => {
  const standard = '/work/brief/skills/plan/architecture-standard.md';

  it('has the core give the order of a new project, the small project and whose words win', () => {
    for (const phrase of [
      standard,
      'Then the map task, with its own review, before any product code',
      'Then one whole sample module, with rights, a list, a writing form and a background effect where the project has them',
      'each gap its review names has become a check',
      'its access test and its growth test by hand',
      'A small project (one module, a library, a command line tool) does the map, the base and the sample in one task.',
      'With only "build it" or "rewrite it" said, all of it applies and nobody is asked.',
      'No step waits for a person because of this.',
      "A single rule changes when the person says so or when the project's own `AGENTS.md` says so, as the standard's `Whose words win` section describes;",
      'a rule the person took out has the entry `changed` in the `architecture` section,',
      'a rule changed in part keeps its check and its proof for the rest, and `AGENTS.md` says the part and whose words changed it.',
      'taking a check out or adding an exception to one is such a weakening',
    ]) {
      expect(core).toContain(phrase);
    }
  });

  it('has an item that adds a route, a table, a job or a page name its rules and their test data', () => {
    expect(raw).toContain(
      `An item that adds a route, a table, a job or a page names the rules of ${standard} it meets and the data it gives their tests.`,
    );
    expect(raw).toContain('When two rules pull apart, the plan names the case and the rule that won.');
  });
});

describe('the plan skill, one rule for every turn of an epic whose parts have started', () => {
  const task = { id: 'a', title: 'A', description: 'Do a', status: 'waiting', depends: [] } as unknown as Subtask;
  const rule = [
    'Decide it, and change the parts it touches in the same answer with `addTask`, `changeTask`, `dropTask` and `decision`.',
    'Never tell the person that this form cannot change a part.',
  ];

  it('says the rule once, in Act on the task list, for each of the five turns', () => {
    for (const line of rule) expect(sections.actions).toContain(line);
    expect(sections.actions).toContain(
      "a part's question, the look after a merge, a message while a step drives the run, a message while none does, and a held stop",
    );
    expect(sections.actions).toContain('- `waitFor`, only when a part asks:');
    for (const line of rule) expect(raw.split(line)).toHaveLength(2);
  });

  it('tells the planner of a run no step drives to change the parts in the same answer, with no resume of its own', () => {
    expect(sections.noStepRuns).toContain(
      'you act on the task list as `Act on the task list` says, in the same answer',
    );
    expect(sections.noStepRuns).toContain('a change needs no resume of its own');
    expect(sections.noStepRuns).toContain('Give resume or replay only when the message asks for work, never both.');
  });

  it('answers a subtask by deciding and changing the parts it touches in the same answer', () => {
    expect(sections.subtaskAnswer).toContain(
      'decide it and change the parts it touches in the same answer, as `Act on the task list` says',
    );
  });

  it('skips a held part to replace it, adds its replacement and points the waiting parts at it in one answer', () => {
    expect(sections.actions).toContain(
      'When a held part is to be replaced, skip it, add its replacement and point the waiting parts at it with `changeTask` `depends`, all in one answer.',
    );
  });

  it('gives the holder of a stop the part actions beside resume, replay, skip and pass on', () => {
    const hold = plannerCoreSection('Hold a stop');
    for (const line of [
      '- resume, for a cause that passed or was fixed;',
      '- skip, for a part that is not needed;',
      '- pass on, with your line, as said below;',
      '- the part actions `addTask`, `changeTask`, `dropTask` and `decision`',
    ])
      expect(hold).toContain(line);
    expect(hold).not.toContain('add a task, for work that is missing');
  });

  it('says in no section that a message may only add tasks or that a change needs the planner own resume', () => {
    for (const text of [...Object.values(sections), plannerCoreSection('Hold a stop')]) {
      expect(text).not.toMatch(/may only add tasks|only add tasks|only answer; or resume/);
    }
    expect(raw).not.toContain('Add tasks to a started split');
  });

  it('quotes the rule in the prompts of the turns that carry the task list', () => {
    expect(subtaskAsks(task, 'Which?', '- c', null, [task])).toContain(rule[0]);
    expect(planChatTakes([{ text: 'hi' }], 'RESULT')).toContain(sections.noStepRuns);
  });
});

describe('the one-path rule in the planning skills', () => {
  const prompts = {
    research: skillInstructions('research', { screens: true }),
    plan: skillInstructions('plan', { split: true }),
    'plan-improve': skillInstructions('plan-improve', { split: true }),
  };

  it('holds the shared one-path text once in research, plan and plan-improve', () => {
    for (const prompt of Object.values(prompts)) {
      for (const line of ONE_PATH_LINES) expect(prompt.split(line)).toHaveLength(2);
    }
  });

  it('drops the old second-path wording from every planning prompt', () => {
    for (const prompt of Object.values(prompts)) {
      expect(prompt).not.toContain('never builds a second path to what the owner does');
      expect(prompt).not.toContain('builds no second path to what the owner does');
      expect(prompt).not.toContain('rewrite it onto the existing path');
    }
  });

  it('holds each limit of the join: only the places edited anyway, no caller moved, one job, apart when behavior would change', () => {
    const text = ONE_PATH_LINES.join('\n');
    expect(text).toContain('The join touches only the places the task has to edit anyway');
    expect(text).toContain('No caller is moved for it, and nothing else is tidied.');
    expect(text).toContain('Only that job is joined');
    expect(text).toContain('When the join would change what a person or another part gets from one of the places');
    expect(text).toContain('the places stay apart: the task edits both, and the plan says why.');
  });

  it('gives plan and plan-improve the join-or-apart check and the server refusal, and research the also field', () => {
    expect(prompts.plan).toContain(
      'listed in `apart` with why, including when research was wrong and the two are not one job; the server refuses a plan that does neither.',
    );
    expect(prompts['plan-improve']).toContain(
      'Add the join or the `apart` entry that is missing, because the server refuses an answer that does neither.',
    );
    expect(prompts['plan-improve']).toContain('cut it down to what the work needs.');
    expect(prompts.research).toContain('`also`: as the result format defines it');
    expect(prompts.research).toContain('and sends no `also`.');
  });
});
