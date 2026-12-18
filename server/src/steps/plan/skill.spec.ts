import { readFileSync } from 'fs';
import { join } from 'path';
import { plannerCore, plannerCoreSection } from '../shared/planning/planner-core';
import { skillPrompt, skillSection } from '../shared/prompts/skill-prompt';
import type { Subtask } from '../../contract/steps/subtask';
import { planAnswersStep, planChatFollowUp, planChatTakes, subtaskAsks } from './plan.prompts';

const raw = readFileSync(join(__dirname, '../../../../skills/plan/SKILL.md'), 'utf8');
const core = plannerCore();
const answer = skillSection('plan', 'Answer a person');
const section = skillSection('plan', 'Decide what you hold');
const passUp = skillSection('plan', 'Pass up what you do not hold');
const escalation = skillSection('plan', 'Escalate what you do not hold');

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
    expect(answer).toContain('never invent a product decision');
  });

  it('names only what its actions do and asks up the chain for the rest', () => {
    const sentence =
      'Your reply names only what your actions do. What you have no action for, such as bringing main into a tree or acting on a run that is not your own, you ask up the chain, and you never write it as done.';
    expect(answer).toContain(sentence);
    expect(planChatFollowUp([{ text: 'hi' }], 'RESULT')).toContain(sentence);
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
      const prompt = skillPrompt('plan', '{}', ['api'], [], [], { split });
      expect(prompt).not.toContain('Pass up what you do not hold');
      expect(prompt).not.toContain('Give each decision with a one-line reason');
    }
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
      const prompt = skillPrompt('plan', '{}', ['api'], [], [], { split });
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
    expect(skillPrompt('plan', '{}', ['api'], [], [], { split: true })).toContain(shared);
    expect(skillPrompt('plan', '{}', ['api'], [], [], { split: false })).not.toContain(shared);
  });

  it('reaches the backlog planner in its whole core, the same copy', () => {
    expect(skillPrompt('backlog-plan', '{}', ['api'])).toContain(shared);
  });
});

describe('the proving rule', () => {
  const mark = '[planner core: Proving the work]';
  const proving = plannerCoreSection('Proving the work');

  it('states the proving rule once in the core', () => {
    for (const phrase of [
      'Besides the narrowest test of each item, the work has scenario tests',
      'the task that joins the others, or to the last task',
      'records what the old system does, as tests that run and pass on the old code',
      'A golden file is written by running the old code, never by hand',
      'Every later task depends on that task',
      'never edited to match the new code unless the requirements name that change',
      'the behaviors recorded, those that hold and each named difference',
      '`ARCHITECTURE.md`, written from the requirements: its parts, the one path data takes through them and which part owns which state',
      'The requirements reviewer returns work whose combinable features have no scenario test',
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
      const prompt = skillPrompt('plan', '{}', ['api'], [], [], { split });
      expect(prompt).toContain(proving);
      expect(prompt).not.toContain('Pass up what you do not hold');
    }
  });

  it.each(['implement', 'implement-improve', 'code-review/requirements'])('is taken into the %s prompt', (name) => {
    const text = readFileSync(join(__dirname, `../../../../skills/${name}/SKILL.md`), 'utf8');
    expect(text.split(mark)).toHaveLength(2);
    expect(skillPrompt(name, 'x', ['repo'])).toContain(proving);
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
});

describe('the planner prompts that carry the rule', () => {
  const task = { id: 'a', title: 'A', description: 'Do a', status: 'waiting', depends: [] } as unknown as Subtask;
  const notCarried = ['The look after a merge', 'A fact checked by its quote'];

  function carriesRule(prompt: string): void {
    expect(prompt).toContain(passUp);
    expect(prompt).toContain(escalation);
    for (const heading of notCarried) expect(prompt).not.toContain(heading);
  }

  it('keeps the answer step of a question on the decisions it already holds, and adds the rule', () => {
    const prompt = planAnswersStep('research', 'Which one?', 'RESULT');
    expect(prompt).toContain('the decisions you already hold');
    expect(prompt).toContain('When it is a product decision you cannot settle from them');
    expect(prompt).toContain(section);
    carriesRule(prompt);
  });

  it('gives the message of a person both sections', () => {
    const prompt = planChatFollowUp([{ text: 'hi' }], 'RESULT');
    expect(prompt).toContain(answer);
    expect(prompt).toContain(section);
    carriesRule(prompt);
  });

  it("tells the planner of a run no step drives what it may do, with the person's words", () => {
    const prompt = planChatTakes([{ text: ' first ' }, { text: 'second' }], 'RESULT');
    for (const part of [answer, section, "The person's words:\nfirst\n\nsecond", 'RESULT'])
      expect(prompt).toContain(part);
    carriesRule(prompt);
    expect(prompt).toContain('No step runs now. You may only answer; or resume,');
    expect(prompt).toContain('replay from a step with an instruction, which is the replay prompt');
    expect(prompt).not.toContain('You plan one task of an epic');
    expect(planChatTakes([{ text: 'hi' }], 'RESULT', true)).toContain('You plan one task of an epic');
  });

  it('gives a subtask question the decide rule and the escalate section, with and without the task list', () => {
    for (const prompt of [subtaskAsks(task, 'Which?', '- c', null), subtaskAsks(task, 'Which?', '- c', null, [task])]) {
      expect(prompt).toContain(section);
      carriesRule(prompt);
    }
  });
});

describe('the plan skill, Screens', () => {
  it('draws a mockup only for a project with screens', () => {
    expect(raw.indexOf('## Screens')).toBeLessThan(raw.indexOf('## Split'));
    const without = skillPrompt('plan', '{}', ['api'], [], [], { split: true });
    expect(without).not.toContain('## Screens');
    expect(without).toContain('## Split');
    for (const split of [false, true]) {
      const prompt = skillPrompt('plan', '{}', ['api'], [], [], { split, screens: true });
      expect(prompt).toContain('draw one: a single HTML file that follows the project');
      expect(prompt).toContain('List the mockup file in the `files` of the plan items');
    }
  });

  describe('one approved mockup per page', () => {
    const screens = raw.split(/^## Screens$/m)[1]?.split(/^## Split$/m)[0] ?? '';

    it('draws the mockup of a page from the approved picture of a brief, whatever reference images there are', () => {
      expect(screens).toContain("draw that page's mockup from the picture");
      expect(screens).toContain(
        '`new` when the page has no committed mockup, `redesign` when the committed mockup differs',
      );
      expect(screens).not.toContain("among the run's reference images");
    });

    it('takes an attached picture as the mockup of its page, named in approvedLooks, with nothing drawn or asked', () => {
      expect(screens).toContain(
        "A picture the person attached to the task or its epic as a page's approved look is that page's mockup.",
      );
      expect(screens).toContain('Name it with its page in `approvedLooks`, by its path in the Attachments section.');
      expect(screens).toContain('Draw no mockup for that page and ask no one to approve it.');
      expect(screens).not.toContain('it is approved as any drawn mockup is');
    });

    it('removes a committed mockup by naming it with change removed and no html', () => {
      expect(screens).toContain("with the screen's name, `change: removed` and no `html`");
    });

    it('draws a mockup with its data at real size, and asks the planner when the brief names none', () => {
      expect(screens).toContain('the most entries each list on it shows and the longest texts');
      expect(screens).toContain('ask your planner through `questions` (a part: `question`) before you draw');
    });

    it('shows the same thing with the same data in every mockup of one plan', () => {
      expect(screens).toContain('The mockups you draw in one plan show the same thing with the same data');
    });

    it('lists the fixture files of the page with the mockup file in the items that build the screen', () => {
      expect(screens).toContain("list the page's fixture files there too");
    });

    it('says only a plan writes the mockups folder', () => {
      expect(screens).toContain('only a plan writes the mockups folder');
    });
  });
});
