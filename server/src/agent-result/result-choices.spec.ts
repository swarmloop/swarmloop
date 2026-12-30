import { backlogTurn } from './definitions/backlog-turn';
import { choiceList } from './result-choices';
import { describeResult } from './result-prompt';
import type { Described } from './result-prompt';

const lines = choiceList(backlogTurn, 'actions');
const choiceLines = lines.filter((line) => / needs: /.test(line));

/** The action list the planner prompt got before the fields were derived from the shared schemas. */
const RECORDED = [
  '- proposeMilestone needs: title (string), goal (string); may also give: reason (string)',
  '- acceptMilestone needs: milestone (number); may also give: reason (string)',
  '- deleteMilestone needs: milestone (number); may also give: reason (string)',
  '- addRequirements needs: milestone (number), texts (array of string); may also give: reason (string)',
  '- recordDecision needs: text (string); may also give: personMessage (number), milestone (number), replaces (array of number), reason (string)',
  '- endDecision needs: decision (number), reason (string); may also give: andOlder (boolean)',
  '- addTasks needs: tasks (array of object); may also give: reason (string)',
  '- changeTask needs: task (string), revision (number); may also give: title (string), description (string), repositories (array of string), covers (array of string), depends (array of string), files (array of string), proof (array of string), attachments (array of string), milestone (number), position (number), reason (string)',
  '- deleteTask needs: task (string), revision (number); may also give: reason (string)',
  '- skipBacklogTask needs: task (string); may also give: reason (string)',
  '- addItem needs: id (string), title (string), description (string); may also give: reason (string)',
  '- moveItem needs: task (string), milestone (number); may also give: reason (string)',
  '- dropItem needs: task (string); may also give: reason (string)',
  '- pause needs: nothing; may also give: reason (string)',
  '- unpause needs: nothing; may also give: reason (string)',
  '- setRepositoryAccess needs: repository (string), readOnly (boolean); may also give: reason (string)',
  '- closeRequirement needs: id (string), evidence (string); may also give: reason (string)',
  '- answerRun needs: run (string), answers (array of object), source (one of "planner", "person"); may also give: personMessage (number), reason (string)',
  '- passQuestion needs: run (string), reason (string); may also give: question (string)',
  '- planChat needs: run (string), message (string); may also give: reason (string)',
  '- resume needs: run (string); may also give: reason (string)',
  '- replay needs: run (string), step (string), instruction (string); may also give: reason (string)',
  '- rebase needs: run (string); may also give: reason (string)',
  '- skipTask needs: run (string), task (string); may also give: reason (string)',
  '- stop needs: run (string); may also give: reason (string)',
  '- offerRun needs: nothing; may also give: milestone (number), task (string), reason (string)',
  '- actions[].action (one of "proposeMilestone", "acceptMilestone", "deleteMilestone", "addRequirements", "recordDecision", "endDecision", "addTasks", "changeTask", "deleteTask", "skipBacklogTask", "addItem", "moveItem", "dropItem", "pause", "unpause", "setRepositoryAccess", "closeRequirement", "answerRun", "passQuestion", "planChat", "resume", "replay", "rebase", "skipTask", "stop", "offerRun", required): The action to take; the fields it needs are listed under it',
  '- actions[].reason (string, optional): One line that says why. For answerRun, passQuestion, recordDecision and endDecision it is shown to the person as an info line. passQuestion and endDecision need it',
  '- actions[].title (string, optional): The title',
  '- actions[].description (string, optional): The brief of the task',
  '- actions[].repositories (array of string, optional): The repositories of the backlog the task changes',
  '- actions[].covers (array of string, optional): The requirements the task covers, like M1.R2',
  '- actions[].depends (array of string, optional): The tasks or requirements it waits for; a task that has started takes a changeTask that gives depends alone, as the whole list it keeps, and its run waits for each task of it that is not settled',
  '- actions[].files (array of string, optional): The files it changes; with several repositories, start each file with its repository: <repository>/README.md',
  "- actions[].proof (array of string, optional): The tests or checks that prove it, each one something the task's own run can check (a test, a check command or a CI job of its repository); never git, which a planner turn does not have",
  '- actions[].attachments (array of string, optional): The ids of the files that go on the task, as the chat message or the task shows them; an id may also be a picture of a run, `<run key>:<file>`, as the `pictures:` line of a task shows it; a change gives the whole list the task keeps',
  '- actions[].milestone (number, optional): The number of the milestone; acceptMilestone, deleteMilestone: the milestone to accept, or to delete with its requirements and its tasks. recordDecision: the milestone whose acceptance ends the decision, when it holds only until then. offerRun: the proposed milestone, or the task, whose start button the owner gets on your message; one of the two',
  '- actions[].goal (string, optional): proposeMilestone: the goal of the milestone',
  '- actions[].texts (array of string, optional): addRequirements: one requirement per entry',
  '- actions[].tasks (array of object, optional): addTasks: the tasks to add',
  "- actions[].tasks[].id (string, required): The task's slug: lowercase letters, digits and dashes",
  '- actions[].tasks[].fixesMain (string, optional): The repository whose red main the task fixes',
  '- actions[].tasks[].tunesChecks (string, optional): The repository whose checks and CI the task tunes, as its checks-report event names it',
  '- actions[].tasks[].manual (boolean, optional): The task merges only on the owner OK',
  '- actions[].tasks[].title (string, required): The title; the server refuses a new task without it',
  '- actions[].tasks[].description (string, required): The brief of the task; the server refuses a new task without it',
  '- actions[].tasks[].repositories (array of string, optional): The repositories of the backlog the task changes',
  '- actions[].tasks[].covers (array of string, optional): The requirements the task covers, like M1.R2',
  '- actions[].tasks[].depends (array of string, optional): The tasks or requirements it waits for; a task that has started takes a changeTask that gives depends alone, as the whole list it keeps, and its run waits for each task of it that is not settled',
  '- actions[].tasks[].files (array of string, optional): The files it changes; with several repositories, start each file with its repository: <repository>/README.md',
  "- actions[].tasks[].proof (array of string, optional): The tests or checks that prove it, each one something the task's own run can check (a test, a check command or a CI job of its repository); never git, which a planner turn does not have",
  '- actions[].tasks[].attachments (array of string, optional): The ids of the files that go on the task, as the chat message or the task shows them; an id may also be a picture of a run, `<run key>:<file>`, as the `pictures:` line of a task shows it; a change gives the whole list the task keeps',
  '- actions[].tasks[].milestone (number, optional): The number of the milestone',
  '- actions[].task (string, optional): changeTask, deleteTask, skipBacklogTask, moveItem, dropItem: the task id; skipTask: the id of the run task; offerRun: the task, or the proposed milestone, whose start button the owner gets on your message; one of the two',
  '- actions[].revision (number, optional): changeTask, deleteTask: the revision of the task as your brief shows it; a task that changed since is refused with the task as it is now. A task added earlier in the same answer is at revision 0',
  '- actions[].position (number, optional): changeTask: the 0-based place the task takes among the tasks of its group (its milestone, or the items with none) as your brief lists them; a task never goes above a task it depends on, nor below one that depends on it',
  '- actions[].id (string, optional): addItem: the item id; closeRequirement: the requirement, like M1.R2',
  '- actions[].text (string, optional): recordDecision: one rule of at most 400 characters; two rules are two decisions',
  '- actions[].replaces (array of number, optional): recordDecision: the ids (#n) of the decisions this one takes the place of; they end at once',
  '- actions[].decision (number, optional): endDecision: the id (#n) of the decision to end',
  '- actions[].andOlder (boolean, optional): endDecision: true ends the open old lines up to this decision, and works on an old line only',
  '- actions[].evidence (string, optional): closeRequirement: what shows the requirement is met',
  "- actions[].run (string, optional): answerRun, passQuestion, planChat, resume, replay, rebase, skipTask, stop: the run by its key; a task's run or any run below it, such as a part of an epic",
  "- actions[].question (string, optional): passQuestion: pass a run's question to the person; the id of the question, or leave it out to pass every question of the run you hold",
  '- actions[].answers (array of object, optional): answerRun: one answer per open question with its kind and id, or one answer with only a body, which answers every open question of the run',
  '- actions[].answers[].kind (string, optional)',
  '- actions[].answers[].id (string, optional)',
  '- actions[].answers[].body (string, required)',
  "- actions[].source (one of \"planner\", \"person\", optional): answerRun: who decided the answer: 'planner' for your own decision, 'person' for the person's words relayed as they wrote them",
  "- actions[].personMessage (number, optional): answerRun or recordDecision, only when the words are the person's: the id (#n) of the person's message of this turn that holds them; the server refuses one that names none. Leave it out for your own words",
  '- actions[].message (string, optional): planChat: the message for the planner of the run',
  '- actions[].step (string, optional): replay: replay a run from a step with an instruction; the step to start from',
  '- actions[].instruction (string, optional): replay: what the step starts with, as a person writes it in Replay',
  '- actions[].repository (string, optional): setRepositoryAccess: the repository of the backlog whose access it sets',
  '- actions[].readOnly (boolean, optional): setRepositoryAccess: true marks the repository read only, false marks it written',
];

const actionNames = (): string[] => {
  const items = describeResult(backlogTurn).keys?.actions?.items?.[0] as Described;
  return (items.keys?.action.allow ?? []).map(String);
};

describe('choiceList for the backlog turn', () => {
  it('has one line for each of the actions the definition allows, in order', () => {
    expect(actionNames()).toHaveLength(26);
    expect(choiceLines.map((line) => line.split(' ')[1])).toEqual(actionNames());
  });

  it('writes the action list as before, with the title and brief of an added task required', () => {
    expect(lines).toEqual(RECORDED);
  });

  it('gives what an action needs and what it may also give, with types', () => {
    expect(lines).toContain(
      '- addItem needs: id (string), title (string), description (string); may also give: reason (string)',
    );
    expect(lines).toContain('- stop needs: run (string); may also give: reason (string)');
    expect(lines).toContain('- pause needs: nothing; may also give: reason (string)');
    expect(lines).toContain('- acceptMilestone needs: milestone (number); may also give: reason (string)');
  });

  it('gives an offer to run as a milestone or a task, none of them needed', () => {
    const line = lines.find((item) => item.startsWith('- offerRun needs:'));
    expect(line).toBe('- offerRun needs: nothing; may also give: milestone (number), task (string), reason (string)');
  });

  it('lists the optional fields of a task change', () => {
    const line = lines.find((item) =>
      item.startsWith('- changeTask needs: task (string), revision (number); may also give: title (string)'),
    );
    expect(line).toContain('proof (array of string)');
    expect(line).toContain('milestone (number)');
    expect(line).toContain('reason (string)');
  });

  it('gives the reason of a pass-on as a need, not as a may-give', () => {
    const line = lines.find((item) => item.startsWith('- passQuestion needs:'));
    expect(line).toBe('- passQuestion needs: run (string), reason (string); may also give: question (string)');
  });

  it('writes the field lines of the item and of its nested tasks, with their descriptions', () => {
    expect(lines).toContain(
      '- actions[].action (one of ' +
        actionNames()
          .map((name) => JSON.stringify(name))
          .join(', ') +
        ', required): The action to take; the fields it needs are listed under it',
    );
    expect(lines.find((line) => line.startsWith('- actions[].tasks[].id (string, required): '))).toContain(
      "The task's slug",
    );
    expect(lines.find((line) => line.startsWith('- actions[].tasks[].proof (array of string, optional): '))).toContain(
      "something the task's own run can check",
    );
  });

  it('tells that a new task needs its title and brief', () => {
    expect(lines.find((line) => line.startsWith('- actions[].tasks[].title '))).toContain(
      'refuses a new task without it',
    );
    expect(lines.find((line) => line.startsWith('- actions[].tasks[].description '))).toContain(
      'refuses a new task without it',
    );
  });

  it('names the fields as the definition does, with no kind, slug or dependsOn field', () => {
    const fieldNames = lines.flatMap((line) => line.match(/^- (actions\[\][\w.[\]]*) /)?.slice(1) ?? []);
    expect(fieldNames).toContain('actions[].depends');
    expect(fieldNames).not.toContain('actions[].kind');
    expect(fieldNames).not.toContain('actions[].tasks[].slug');
    expect(fieldNames).not.toContain('actions[].tasks[].dependsOn');
    expect(choiceLines.join('\n')).not.toMatch(/\b(kind|slug|dependsOn) \(/);
  });

  it('is empty for a path that is no array of choices', () => {
    expect(choiceList(backlogTurn, 'say')).toEqual([]);
    expect(choiceList(backlogTurn, 'missing')).toEqual([]);
  });
});
