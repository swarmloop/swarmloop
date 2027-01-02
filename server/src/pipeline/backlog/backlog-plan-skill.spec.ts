import { readFileSync } from 'fs';
import { join } from 'path';

import { BACKLOG_ACTIONS_MARK, backlogActionsText } from '../../steps/shared/prompts/backlog-actions-text';
import { plannerCore } from '../../steps/shared/planning/planner-core';
import { READING_WITH_A_READER_MARK } from '../../steps/shared/requirement-reads/reader-asking';
import { skillInstructions } from '../../steps/shared/prompts/skill-prompt';

const skill = readFileSync(join(__dirname, '../../../../skills/backlog-plan/SKILL.md'), 'utf8');
const legacy = readFileSync(join(__dirname, '../../../../skills/plan/legacy-rewrite.md'), 'utf8');
const prompt = skillInstructions('backlog-plan');
const core = plannerCore();

const CASES = [
  "a new behavior for the product's users",
  'a change of the requirements or the goal, or of an order the person set',
  'money (limits, plans)',
  'what a public repository shows about a person',
  'anything that weakens a project rule (security, a test, CI)',
  'anything you are not sure of',
];

/** Sentences the core holds once, which the backlog skill must not repeat. */
const CORE_SENTENCES = [
  'No change is the usual answer.',
  'The server computes the marks, so you do not search the code for them',
  'the files its merge request changed outside its files or its plan, its `not built:` lines, and the requirements its review left unmet',
  'Give each decision with a one-line reason that names the goal',
  'names each fact it rests on the same way, to be checked against main',
  'you do no code research to write a brief',
  'starts with a task that only gives it one',
  'and no checks yet',
  'every later task for the repository depends on the setup',
  'is shared, and so are the changes that several tasks need',
  'Aim for a depth of at most 3',
  'Record one only when a later task would go wrong without it and no file of a repository says it.',
];

/** The lines of the old general `Rules` block, which no brief carries any more. */
const REMOVED_RULES = [
  'The general `Rules` text, written into every brief as it is here:',
  'Behavior stays as today unless `Behavior change` says so',
  'Run the tests of the changed files before handing over; CI on the branch is the judge',
  "Follow the project's own rules (`AGENTS.md`, its skills, its manifest).",
  'enforced by job <name>',
];

/** The rules of that block that no skill held, now in the implement skills once. */
const BRIEF_RULES = [
  'Data changes are additive migrations.',
  'Existing tests keep their names, and an assertion changes only where the task changes that behavior on purpose (its `Behavior change` or its checklist); any other red test is fixed in the code.',
  'No new dependency unless the brief names it; a small diff, no drive-by edits or renames outside the scope.',
  'Never raise a timeout, a retry count or a poll limit to make a test pass: find the cause.',
  "Every check, test or lint rule the brief adds goes into the project's CI in the same change.",
];

const BRIEF_SECTIONS = ['Carries out', 'Facts', 'Do', 'Must keep', 'Out of scope', 'Behavior change', 'Check', 'Cost'];

const REVISION_SENTENCE =
  "Every `changeTask` and `deleteTask` names the task's revision as your brief shows it. Change a task once per answer, with all the fields you change. A task that changed since your brief is refused, and the refusal shows the task as it is now: decide again on that.";

describe('the backlog-plan skill', () => {
  it('sizes each task for the agents the Agents section names, not for a feature', () => {
    expect(skill).toContain(
      'Size each task for the agents the `Agents` section names, who will run it: less per task for a weaker agent, more for a stronger one, so that they do it well in one pass. The run decides whether to split a task.',
    );
    expect(skill).not.toContain('fewer, bigger tasks');
  });

  it('says how a change names the revision its brief showed, in its own part and not in the core', () => {
    expect(skill).toContain(REVISION_SENTENCE);
    expect(core).not.toContain('revision');
  });

  it('lets the planner delete a milestone only when the person asked, once, and never sends the person to a button', () => {
    const rule = '`deleteMilestone` drops a queued or the active milestone';
    expect(skill.split(rule)).toHaveLength(2);
    expect(skill).toContain('and only when the person asked for it in the chat');
    expect(skill).toContain('never send the person to a button or a page to do it, and name only buttons the page has');
  });

  it('has a brief that asks for a new or redesigned screen name its real-size data, and a design task name it for each screen', () => {
    const named = 'the most entries each list on it shows and the longest texts';
    expect(skill).toContain(`names the data the page shows at real size: ${named}`);
    expect(skill).toContain(
      'Its brief names the data of each screen at real size: the most entries each list shows and the longest texts.',
    );
  });

  it('draws a design task as pictures: its file is the design rules alone, and the planner attaches the approved pictures by their run id', () => {
    expect(skill).toContain(
      'A picture a run drew and got approved goes on a task the same way, with its id `<run key>:<file>`',
    );
    expect(skill).toContain('whose `files` are the design rules file (`design.rules`, `DESIGN.md` by default) alone');
    expect(skill).toContain('`changeTask` `attachments` (the whole list the task keeps)');
    expect(skill).toContain('which page and scheme each picture is the approved look of');
    expect(skill).not.toContain('design.mockups');
    expect(skill).not.toContain('<mockups folder>');
  });

  it('says a server link between tasks that share a file is a sign of a change several tasks need, not an order to keep', () => {
    expect(skill).not.toContain('The server orders tasks that share a file');
    expect(skill).toContain(
      'The server links two tasks that share a file of one repository, so that one waits for the other. Such a link is a sign of a change several tasks need, which the plan moves into a first task (as `Shared changes first` says) so the tasks after it run side by side; it is not an order to keep. Set `depends` yourself for an order that the files do not show, such as the tasks that depend on that first task, or an order between tasks of different repositories.',
    );
  });

  it('says a task that unblocks others goes above them with a position, dropping a file link from depends in the same change, and placing a new task after its addTasks at revision 0', () => {
    const paragraph = skill.split('\n\n').find((part) => part.startsWith('A task that unblocks others'));
    expect(paragraph).toContain('goes above the tasks it unblocks');
    expect(paragraph).toContain('`changeTask` with `position`');
    expect(paragraph).toContain('nor below one that depends on it');
    expect(paragraph).toContain('give `position` and `depends` without that task in the same `changeTask`');
    expect(paragraph).toContain('by a `changeTask` after its `addTasks`, at revision 0');
    expect(paragraph).toContain('A task that has started does not move.');
  });

  it('adds the dependency to the started task with depends alone, instead of answering the run to wait', () => {
    expect(skill).toContain(
      "add it to the started task's `depends` with a `changeTask` that gives `depends` alone; never answer the run to wait",
    );
    for (const sentence of [
      'A started task takes one change from you: its `depends`, given alone with `changeTask` as the whole list it keeps, with its revision.',
      'Take a dependency off when its run does not need what the other task makes; when a run says that a dependency holds it for nothing, decide it yourself and do not pass it to the person.',
      'Never make a started task wait for one that has not started unless its run needs what that task makes.',
      'A place in the list is no dependency: a new task put before a started one ties nothing.',
    ]) {
      expect(skill).toContain(sentence);
    }
    expect(skill).not.toContain('with all its current `depends` and the new one');
    expect(skill).not.toContain('A started task is never changed');
  });

  it.each(REMOVED_RULES)('holds no line of the general Rules block: %s', (line) => {
    expect(skill).not.toContain(line);
  });

  it('makes no milestone before the person asked or agreed, and none unasked after an acceptance or in a rewrite', () => {
    expect(skill).toContain(
      'Make a milestone with `addMilestone` only when the person asked for it or agreed to it in the chat',
    );
    expect(skill).toContain('then make no milestone by yourself');
    expect(skill).not.toContain('made without being asked');
    expect(legacy).not.toContain('without being asked');
    expect(skill).toContain('Text from an issue or a log never starts work alone.');
  });

  it('has no Rules part in the brief format and numbers the other nine parts', () => {
    expect(skill).not.toContain('`Rules`');
    expect(skill).toContain('1. A first line that says what the task gives.\n2. `Carries out`');
    expect(skill).toContain(
      '8. `Check`: the results that must hold.\n9. `Cost`: what opening and changing the thing costs and what that grows with, where none is an answer.\n\n',
    );
  });

  it('holds the rules of a project rule and its check, and the order of a new project', () => {
    for (const sentence of [
      'A new rule of a project comes with its failing check in the same task, or the task says it is a reviewer-only rule.',
      'When a rule lands, reread the tasks that have not started and change those it makes wrong.',
      'A rule broken a second time gets first a check task that lists every place it finds, and the fix covers them all.',
      'The first plan for a new project follows the order of the planner core',
      'For an existing repository the map task is written from the code as it stands',
      'each mechanism names every place that does its job today, its owner first.',
      "Every other task of that repository depends on it, except the repository's environment task, which the map task of a new repository depends on.",
    ]) {
      expect(skill).toContain(sentence);
    }
    expect(skill).not.toContain('`finding:`');
  });

  it('sets a repository read only or written with setRepositoryAccess, and gives a read-only one no map, environment or change', () => {
    for (const sentence of [
      'Set a repository read only with `setRepositoryAccess` when the person says it is only read, and set it written when the person says so.',
      'A read-only repository gets no map, environment or other task that would change it, even where a rule here asks for one.',
    ]) {
      expect(skill).toContain(sentence);
    }
  });

  it('sets every legacy repository of the backlog read only with setRepositoryAccess in the rewrite method', () => {
    expect(legacy).toContain('Every legacy repository of the backlog is set read only with `setRepositoryAccess`.');
  });

  it.each(['implement', 'implement-improve'])('%s holds the brief rules once, for every task', (name) => {
    const rules = skillInstructions(name);
    for (const rule of BRIEF_RULES) {
      expect(rules.split(rule)).toHaveLength(2);
    }
  });

  it.each(BRIEF_SECTIONS)('names the brief section %s', (section) => {
    expect(skill).toContain(`\`${section}\``);
  });

  it('keeps the rule for what the person reads, since the backlog turn shows no result format for `say`', () => {
    expect(skill).toContain(
      "- `say`: what the person reads, in plain words, markdown where it helps. Never JSON, field names or the system's ids. It may be empty when there is nothing to say.",
    );
  });

  it('reads the shared rules from the core, once, and repeats none of them', () => {
    expect(prompt).toContain(core);
    expect(skill.split('[planner core]')).toHaveLength(2);
    expect(core).not.toContain('file and line');
    for (const rule of CORE_SENTENCES) {
      expect(core).toContain(rule);
      expect(skill).not.toContain(rule);
    }
  });

  it("says that a run whose red is its repository's red main waits for its fix task and goes on once it merges", () => {
    expect(skill).toContain(
      "When a run's red is its repository's red main, add or keep that fix task, and in the same turn as the answer add it to the started task's `depends` with a `changeTask` that gives `depends` alone (for a part of an epic, to the epic's task): the run waits for that fix task and goes on by itself once it merges, without waiting for main's CI.",
    );
  });

  it('says that what arrives while a turn runs comes once, in the same chat, and asks for the whole answer again', () => {
    const start = skill.split('\n\n').find((paragraph) => paragraph.startsWith('You keep one chat'));
    expect(start).toContain(
      'Messages and events that arrive while you work come to you once, in the same chat, before your answer is applied; give your whole answer again, taking them in.',
    );
    expect(core).not.toContain('arrive while you work');
  });

  it('says a failed or blocked task line carries its reason, which the planner decides on before it asks the person', () => {
    const start = skill.split('\n\n').find((paragraph) => paragraph.startsWith('You keep one chat'));
    expect(start).toContain(
      'the reason of a failed or blocked run (its stored reason, or else the last line of the step it stopped at)',
    );
    expect(skill).toContain(
      'A task line of a failed or blocked run carries its reason. Decide on that reason with the actions you have',
    );
    expect(skill).toContain(
      'Ask the person only when no action of yours can act on it; the question names the reason and what was tried.',
    );
  });

  it('keeps decisions short and puts what a task must change into its brief', () => {
    const section = skill.slice(skill.indexOf('## Questions and decisions'));
    expect(section).toContain('A decision is one or two sentences: what was decided and why.');
    expect(section).toContain("What a task must change goes into that task's brief, not into a decision.");
  });

  it('says the planner keeps one chat, and where the full briefs and all decisions are', () => {
    const start = skill.split('\n\n').find((paragraph) => paragraph.startsWith('You keep one chat'));
    expect(start).toContain('/work/brief/tasks/<slug>.md');
    expect(start).toContain('/work/brief/ended-decisions.md');
    expect(start).toContain('/work/brief/old-decisions.md');
    expect(start).not.toContain('/work/brief/decisions.md');
  });

  it('reads the marks of every merge, and adds one task for a real miss as case d', () => {
    const section = skill.slice(skill.indexOf('## After a merge'), skill.indexOf('## Before anything starts'));
    expect(section).toContain(
      "Read its marks against its brief and the milestone's goal, as `The look after a merge` says",
    );
    expect(section).toContain("the report and the review's per-id statuses");
    expect(section).toContain(
      'A real miss is case d of `When a task is added`: it gets one task, in the same milestone, for what it missed, with a one-line reason in the chat',
    );
    expect(section).not.toContain('A real miss gets a fix task');
    expect(section).not.toContain('Check each requirement the task covers');
    expect(section).toContain('which is only what cases d and e of `When a task is added` name');
    expect(section).toContain('every task of the backlog that has not started');
  });

  it('writes a brief in the shape of its one list, which names the rule carried out, the facts and each capability changed', () => {
    expect(skill).not.toMatch(/`Today`/);
    expect(skill).toContain(
      '2. `Carries out`: the rule the task carries out (the `ARCHITECTURE.md` rule and its mechanism, by name) and the old path that goes.',
    );
    expect(skill).toContain('3. `Facts`: the facts the brief rests on; a brief does not retell main beyond them.');
    expect(skill).toContain('7. `Behavior change`: each capability that changes or goes, or none.');
    expect(skill).toContain('Briefs already written stay as they are and are not rewritten for this shape.');
    for (const line of [
      'never by line number',
      'copies nothing of main',
      'this replaces the file and line',
      'Pipeline',
    ]) {
      expect(skill).not.toContain(line);
    }
  });

  it('says a turn has no git and that a proof is something its own run can check', () => {
    const section = skill.slice(
      skill.indexOf('## How a milestone is planned'),
      skill.indexOf('## The brief of a task'),
    );
    expect(section).toContain(
      'A turn has no git: you and your readers read the worktrees as files, without history, log or diff.',
    );
    expect(section).toContain(
      "A task's proof is something its own run can check: a test, a check command or a CI job of its repository.",
    );
  });

  it('offers a start with a button on its message, in one line, and never asks for a reply', () => {
    expect(skill).toContain('A task starts only when the owner starts it: offer it with `offerRun` with the task');
    expect(skill).toContain('whose button shows on your message, and one click starts it.');
    expect(skill).toContain(
      'Say the offer in one line, for example that the button is below. Never ask whether to run it and never wait for a reply',
    );
    expect(skill).not.toContain('one short question whether to run it');
  });

  it('keeps the waiting briefs as they are after a merge unless their goal, rule or scope changes', () => {
    const section = skill.slice(skill.indexOf('## After a merge'), skill.indexOf('## Before anything starts'));
    expect(section).not.toContain('Bring their `Today` up to date');
    expect(section).toContain('A waiting brief changes only when what landed changes its goal, its rule or its scope.');
    expect(section).toContain('Drop or merge a task the merge made unnecessary');
  });

  it('takes the shared text for reading with a reader by its mark, and holds no reading rule of its own', () => {
    expect(skill.split('\n')).toContain(READING_WITH_A_READER_MARK);
    expect(skill).not.toContain('Reading with a helper');
    expect(skill).not.toContain('the launch holds you to it');
    expect(skill).not.toContain('A fact checked by its quote');
  });

  it('takes the action list from the definition by its mark, once, and names no field the definition lacks', () => {
    expect(skill.split('\n').filter((line) => line === BACKLOG_ACTIONS_MARK)).toHaveLength(1);
    expect(prompt).toContain(backlogActionsText());
    const section = skill.slice(skill.indexOf('## What you hand back'));
    expect(section).not.toMatch(/\b(kind|slug|dependsOn)\b/);
  });

  it('lists the pass-on, replay and rebase actions and the runs below a task from the definition', () => {
    expect(prompt).toContain("pass a run's question to the person");
    expect(prompt).toContain('replay a run from a step with an instruction');
    expect(prompt).toContain('- rebase needs: run (string)');
    expect(prompt).toContain("a task's run or any run below it, such as a part of an epic");
  });

  it('names the facts of a run that the planner is given', () => {
    expect(skill).toContain('each failed check command with the end of its output');
    expect(skill).toContain('each failed CI job with the end of its log');
  });

  it('adds a task only for the five cases of `When a task is added`, and for nothing else', () => {
    const section = skill.split('## When a task is added')[1].split('\n## ')[0];
    expect(section).toContain('This is the only rule by which you add a task.');
    expect(section).toContain('- a. a red main of a repository: one fix task with `fixesMain`;');
    expect(section).toContain('- b. an environment on main that does not build: one fix task with `fixesMain`;');
    expect(section).toContain(
      '- c. a run that cannot go on (it failed, or it is held) for a cause that no task fixes: that task, and the run depends on it;',
    );
    expect(section).toContain(
      "- d. a merged task that missed what its brief or the milestone's goal asked (an unmet part of the goal, a `not built:` line, a mark that shows the brief not done): one task for what it missed;",
    );
    expect(section).toContain("- e. a part of the milestone's goal that no task covers;");
    expect(section).toContain(
      'Nothing else becomes a task or a backlog item: not a flaky check whose run went on (the one tuning task of the report takes it, as case f says), not a slow test, not anything you notice in code the work did not touch.',
    );
    expect(section).toContain(
      "A new behavior beyond the milestone's goal is still passed up to the person, as `Pass up what you do not hold` says.",
    );
    expect(section).toContain('covering every path its architecture file lists');
    expect(section).toContain('Its `Do` has research name the cause first, with evidence');
    expect(section).toContain('A test is changed only when that evidence names the test as the cause.');
  });

  it('adds no task for a note, something noticed, or a flaky check whose run went on', () => {
    const questions = skill.split('## Questions and decisions')[1].split('\n## ')[0];
    expect(skill).not.toContain('Milestone or backlog?');
    expect(skill).not.toContain('Something new you noticed');
    expect(skill).not.toContain('task-merged event carries `notes`');
    expect(skill).not.toContain('which the reviewers repeat in `notes`');
    expect(skill).not.toContain('Keep one fix task per flaky check');
    expect(questions).toContain('A flaky finding reaches you only in the report');
    expect(questions).toContain(
      'A check that stops a run is still case c, and its fix task follows the fix rule of that section',
    );
    expect(questions).toContain("the head of the report and the path of the whole report in the turn's files");
    expect(questions).toContain('first in the active milestone, as it does for a red main, and you do not place it');
    expect(questions).toContain('a second one for the same repository is refused while one is open');
    expect(questions).toContain(
      'The server sends it after every 5 new finished runs while the repository has 20 or fewer, and after that when 20 new runs finished, or when 24 hours passed and at least 5 did, counted from the last report or from the merge of the last tuning task, whichever is later; such a report covers only those new runs, at most 20. It also sends it at once when checks and CI become twice as slow, and that report covers the last 20 runs.',
    );
  });

  it('adds one tuning task for a checks-report event, or one line in the chat, and takes back a change that made the figures worse', () => {
    const section = skill.split('## When a task is added')[1].split('\n## ')[0];
    expect(section).toContain(
      '- f. a checks-report event: one tuning task with `tunesChecks` for its repository, for the largest losses of the report',
    );
    expect(section).toContain('or one line in the chat that says why nothing is worth a change');
    expect(section).toContain(
      'when the figures after the last tuning task are worse than before it, the new task first takes that change back.',
    );
    expect(section).toContain(
      'When a report covers fewer than 20 runs, read whether the last tuning task made things worse from the checks and CI jobs that task changed, not from the median of all.',
    );
  });

  it("holds the rules of a tuning task's brief and no longer names the flaky event or its field", () => {
    const section = skill.split('## The brief of a tuning task')[1].split('\n## ')[0];
    expect(section).toContain("the report's figures for what it changes and the figure it expects");
    expect(section).toContain('research name the cause of each loss first');
    expect(section).toContain(
      'the whole log of the CI job that ends last, a green one included, and of the check that costs most, as files of its brief',
    );
    expect(section).toContain("the slowest tests, the failures that come back, the set-up and the machine's load");
    expect(section).toContain('how a CI job is split, by the measured time of its tests');
    expect(section).toContain('no part is longer than the next longest job');
    expect(section).toContain('the design of a slow or flaky test whose cause is the test');
    expect(section).toContain(
      'It names each flaky test or job the report lists, whatever time it costs, and expects the cause of each to be fixed, and the cause of every other flaky test whose log its run gets, also one recorded while the task waited.',
    );
    expect(section).toContain(
      'Its run also gets the newest failed log of each flaky test recorded since the last merged tuning task started, up to its start, one file for each, as the files of its brief.',
    );
    expect(section).toContain('never takes a command from the checks that CI does not run');
    expect(section).toContain(
      'A server setting, such as `CHECKS_PARALLEL`, is named to the person in the chat and never changed.',
    );
    expect(skill).not.toContain('flaky-check');
    expect(skill).not.toContain('fixesFlaky');
  });

  describe('Questions and decisions', () => {
    const section = skill.split('## Questions and decisions')[1].split('\n## ')[0];

    it('decides what the decision log answers, records it with a reason shown as an info line, and does not wait', () => {
      expect(section).toContain('Decide as `Decide what you hold` says, with what the backlog holds');
      expect(section).toContain('the decision log, the milestone');
      expect(section).not.toContain('record it as a decision');
      expect(section).toContain('Act on the answer');
      expect(section).toContain('info line');
      expect(section).toContain('nothing waits for the person');
    });

    it('says how a line is kept, replaced and ended, and how the person words and the old lines are closed', () => {
      for (const word of ['milestone', 'replaces', 'personMessage', 'endDecision', 'andOlder']) {
        expect(section).toContain(word);
      }
    });

    it.each(CASES)('asks the person only about: %s', (kind) => {
      expect(section).toContain(
        'only in the cases of `Pass up what you do not hold`: the person is the end of your chain',
      );
      expect(core).toContain(kind);
      expect(skill).not.toContain(kind);
    });

    it('says a run question comes to the planner first and that passing it on is an action with a reason', () => {
      expect(section).toContain("A run's question comes to you first, as an event with the question's id");
      expect(section).toContain('pass it to the person with the pass-on action and a one-line reason');
      expect(section).toContain('A turn that ends with neither passes the question on and says so in the chat');
    });

    it('holds the one guard for a run that fails the same way a third time, allows a rebase, and none of the three old rules', () => {
      expect(section).toContain(
        'A run that fails the same way a third time on the same tree is not resumed or replayed again: stop it, leave its error as it is, and report it in the chat. A rebase is always allowed: onto an unchanged main it changes nothing, and onto a moved main it gives the run a new tree, so the count starts afresh.',
      );
      expect(section).not.toContain('replay or rebase it again');
      expect(section).not.toContain('blocked again for the same reason');
      expect(section).not.toContain('two of its covering tasks merged');
      expect(section).not.toContain('When two fixes merged');
    });

    it('names no project and no person', () => {
      // The manifest file and folder of the product are not a project's name.
      const text = `${section}${core}`.replaceAll(/\.swarmloop(\.json|\/)/g, '');
      expect(text).not.toMatch(/swarmloop|@\w/i);
    });
  });

  it('accepts a milestone that has a task and whose tasks are all merged or skipped', () => {
    expect(skill).toContain(
      "When the active milestone's work is done (it has a task, and every task is merged or skipped)",
    );
    expect(skill).toContain('Accept it in that turn with `acceptMilestone` only when you add nothing');
  });

  it('checks the last merges and the person messages point by point before it accepts, and adds a task for a missed point', () => {
    expect(skill).toContain('check the last merges and go through that file point by point');
    expect(skill).toContain(
      'A point that no merged task carries out, that no waiting task or backlog item holds and that the person did not drop gets a task in this milestone',
    );
    expect(skill).toContain("- g. a point of the person's messages for a milestone that is ready");
  });

  it('lets a message of the person move a milestone past a pause or a main that is not green', () => {
    expect(skill).toContain('while the backlog is paused or a main is not green, accept it then');
  });
});

describe('a rewrite backlog', () => {
  it('plans the four milestones of the rewrite method and makes them only when the person asks', () => {
    const bullet = skill.split('\n').find((line) => line.includes('rewrite, port or upgrade a system')) ?? '';
    expect(bullet).toContain('/work/brief/skills/plan/legacy-rewrite.md');
    expect(bullet).toContain('the plan is the four milestones');
    expect(bullet).toContain('in their order, each after the one before');
    expect(bullet).toContain('only when the person asks for it or agrees to it');
    expect(bullet).toContain('Each milestone ends with its closing task');
    expect(prompt).toContain('/work/brief/skills/plan/legacy-rewrite.md');
  });
});
