import { readResult } from '../read-result';
import { requiredByOf } from '../required-by';
import { describeResult, resultPrompt } from '../result-prompt';
import { block } from '../result.spec-helpers';
import { backlogTurn } from './backlog-turn';

const TASK_CHANGE = [
  'title',
  'description',
  'repositories',
  'covers',
  'depends',
  'files',
  'proof',
  'attachments',
  'milestone',
  'position',
];

/** What each action needs and may also give, in the order the prompt lists them. */
const ACTIONS: Record<string, { needs: string[]; takes: string[] }> = {
  proposeMilestone: { needs: ['title', 'goal'], takes: ['reason'] },
  acceptMilestone: { needs: ['milestone'], takes: ['reason'] },
  deleteMilestone: { needs: ['milestone'], takes: ['reason'] },
  addRequirements: { needs: ['milestone', 'texts'], takes: ['reason'] },
  recordDecision: { needs: ['text'], takes: ['personMessage', 'milestone', 'replaces', 'reason'] },
  endDecision: { needs: ['decision', 'reason'], takes: ['andOlder'] },
  addTasks: { needs: ['tasks'], takes: ['reason'] },
  changeTask: { needs: ['task', 'revision'], takes: [...TASK_CHANGE, 'reason'] },
  deleteTask: { needs: ['task', 'revision'], takes: ['reason'] },
  skipBacklogTask: { needs: ['task'], takes: ['reason'] },
  addItem: { needs: ['id', 'title', 'description'], takes: ['reason'] },
  moveItem: { needs: ['task', 'milestone'], takes: ['reason'] },
  dropItem: { needs: ['task'], takes: ['reason'] },
  pause: { needs: [], takes: ['reason'] },
  unpause: { needs: [], takes: ['reason'] },
  setRepositoryAccess: { needs: ['repository', 'readOnly'], takes: ['reason'] },
  closeRequirement: { needs: ['id', 'evidence'], takes: ['reason'] },
  answerRun: { needs: ['run', 'answers', 'source'], takes: ['personMessage', 'reason'] },
  passQuestion: { needs: ['run', 'reason'], takes: ['question'] },
  planChat: { needs: ['run', 'message'], takes: ['reason'] },
  resume: { needs: ['run'], takes: ['reason'] },
  replay: { needs: ['run', 'step', 'instruction'], takes: ['reason'] },
  rebase: { needs: ['run'], takes: ['reason'] },
  skipTask: { needs: ['run', 'task'], takes: ['reason'] },
  stop: { needs: ['run'], takes: ['reason'] },
  offerRun: { needs: [], takes: ['milestone', 'task', 'reason'] },
};

const errorsOf = (value: unknown): string[] => {
  const read = readResult(backlogTurn, block(value));
  return read.ok ? [] : read.errors;
};

describe('backlog turn result', () => {
  it('reads a message with actions of every kind', () => {
    const read = readResult(
      backlogTurn,
      block({
        say: 'Here is the plan. Run it?',
        actions: [
          { action: 'proposeMilestone', title: 'T', goal: 'G' },
          { action: 'addRequirements', milestone: 1, texts: ['it works'] },
          { action: 'addTasks', tasks: [{ id: 'a', title: 'A', description: 'D', covers: ['M1.R1'] }], reason: 'x' },
          { action: 'changeTask', task: 'a', revision: 0, description: 'new' },
          { action: 'closeRequirement', id: 'M1.R1', evidence: 'merged' },
          { action: 'answerRun', run: 'r', answers: [{ body: 'yes' }], source: 'planner' },
          { action: 'answerRun', run: 'r', answers: [{ body: 'yes' }], source: 'person', personMessage: 3 },
          { action: 'planChat', run: 'r', message: 'm' },
          { action: 'passQuestion', run: 'r', question: 'q', reason: 'Only you can choose.' },
          { action: 'resume', run: 'r' },
          { action: 'replay', run: 'r', step: 'implement', instruction: 'Fix it.' },
          { action: 'rebase', run: 'r' },
          { action: 'skipTask', run: 'r', task: 't' },
          { action: 'stop', run: 'r' },
          { action: 'pause' },
        ],
      }),
    );
    expect(read.ok).toBe(true);
  });

  it('needs and takes the fields it did before, for every action', () => {
    const item = describeResult(backlogTurn).keys?.actions?.items?.[0];
    const table = item && requiredByOf(item);
    expect(table?.needs).toEqual(Object.fromEntries(Object.entries(ACTIONS).map(([name, a]) => [name, a.needs])));
    expect(table?.takes).toEqual(Object.fromEntries(Object.entries(ACTIONS).map(([name, a]) => [name, a.takes])));
    expect(Object.keys(table?.needs ?? {})).toEqual(Object.keys(ACTIONS));
  });

  it('refuses a string where a task field is a list, and an added task without its title or brief', () => {
    const task = { id: 'a', title: 'A', description: 'D' };
    expect(errorsOf({ say: '', actions: [{ action: 'addTasks', tasks: [{ ...task, proof: '' }] }] })).toEqual([
      expect.stringContaining('actions.0.tasks.0.proof'),
    ]);
    for (const missing of ['title', 'description']) {
      const { [missing]: _left, ...rest } = task as Record<string, string>;
      expect(errorsOf({ say: '', actions: [{ action: 'addTasks', tasks: [rest] }] })).toEqual([
        expect.stringContaining(`actions.0.tasks.0.${missing}`),
      ]);
    }
  });

  it('reads an empty goal and an empty list entry as the shared schemas do, and prints their types as before', () => {
    expect(
      errorsOf({
        say: '',
        actions: [
          { action: 'proposeMilestone', title: 'T', goal: '' },
          { action: 'changeTask', task: 'a', revision: 0, files: [''] },
        ],
      }),
    ).toEqual([]);
    expect(errorsOf({ say: '', actions: [{ action: 'changeTask', task: 'a', revision: 0, proof: '' }] })).toEqual([
      expect.stringContaining('actions.0.proof'),
    ]);
    const text = resultPrompt(backlogTurn);
    expect(text).toContain('- actions[].goal (string, optional): proposeMilestone: the goal of the milestone');
    const lists: Record<string, string> = {
      repositories: 'The repositories of the backlog the task changes',
      covers: 'The requirements the task covers, like M1.R2',
      depends: 'The tasks or requirements it waits for;',
      files:
        'The files it changes; with several repositories, start each file with its repository: <repository>/README.md',
      proof: "The tests or checks that prove it, each one something the task's own run can check",
      attachments:
        'The ids of the files that go on the task, as the chat message or the task shows them; an id may also be a picture of a run,',
    };
    for (const [key, words] of Object.entries(lists)) {
      expect(text).toContain(`- actions[].${key} (array of string, optional): ${words}`);
      expect(text).toContain(`- actions[].tasks[].${key} (array of string, optional): ${words}`);
    }
  });

  it('refuses an addTasks with no task, as its schema does', () => {
    expect(errorsOf({ say: '', actions: [{ action: 'addTasks', tasks: [] }] })).toEqual([
      expect.stringContaining('actions.0.tasks'),
    ]);
  });

  it('reads a task change and a task delete that name a revision, and refuses a revision that is no count', () => {
    expect(
      errorsOf({
        say: '',
        actions: [
          { action: 'changeTask', task: 'a', revision: 2, title: 'T' },
          { action: 'deleteTask', task: 'a', revision: 2 },
        ],
      }),
    ).toEqual([]);
    for (const revision of ['two', -1, 1.5]) {
      expect(errorsOf({ say: '', actions: [{ action: 'changeTask', task: 'a', revision }] })).toEqual([
        expect.stringContaining('actions.0.revision'),
      ]);
    }
  });

  it('reads a task change with a position, and refuses a position that is no place', () => {
    expect(errorsOf({ say: '', actions: [{ action: 'changeTask', task: 'a', revision: 0, position: 0 }] })).toEqual([]);
    for (const position of [-1, 1.5, 'top']) {
      expect(errorsOf({ say: '', actions: [{ action: 'changeTask', task: 'a', revision: 0, position }] })).toEqual([
        expect.stringContaining('actions.0.position'),
      ]);
    }
  });

  it('lists the position among the fields a task change may give', () => {
    expect(resultPrompt(backlogTurn)).toContain(
      '- actions[].position (number, optional): changeTask: the 0-based place',
    );
  });

  it('names the revision a task change or a task delete lacks', () => {
    expect(errorsOf({ say: '', actions: [{ action: 'changeTask', task: 'a', title: 'T' }] })).toEqual([
      'actions.0: changeTask needs revision',
    ]);
    expect(errorsOf({ say: '', actions: [{ action: 'deleteTask', task: 'a' }] })).toEqual([
      'actions.0: deleteTask needs revision',
    ]);
  });

  it('reads the attachments of an added task and of a task change as a list of ids, and refuses anything else', () => {
    const ids = ['a'.repeat(32)];
    expect(
      errorsOf({
        say: '',
        actions: [
          { action: 'addTasks', tasks: [{ id: 'a', title: 'A', description: 'D', attachments: ids }] },
          { action: 'changeTask', task: 'a', revision: 0, attachments: ids },
        ],
      }),
    ).toEqual([]);
    expect(
      errorsOf({
        say: '',
        actions: [
          { action: 'addTasks', tasks: [{ id: 'a', title: 'A', description: 'D', attachments: 'mockup.png' }] },
          { action: 'changeTask', task: 'a', revision: 0, attachments: [3] },
        ],
      }),
    ).toEqual([
      expect.stringContaining('actions.0.tasks.0.attachments'),
      expect.stringContaining('actions.1.attachments'),
    ]);
  });

  it('reads an empty message and no actions', () => {
    expect(readResult(backlogTurn, block({ say: '' }))).toEqual({ ok: true, value: { say: '', actions: [] } });
  });

  it('refuses the actions of the owner alone and an unknown action', () => {
    for (const name of ['runMilestone', 'runBacklog', 'runTask', 'addRepository', 'mergeTask', 'nothing']) {
      expect(errorsOf({ say: '', actions: [{ action: name }] })).toEqual([expect.stringContaining('actions.0.action')]);
    }
  });

  it('names the field an action lacks', () => {
    expect(errorsOf({ say: '', actions: [{ action: 'closeRequirement', id: 'M1.R1' }] })).toEqual([
      'actions.0: closeRequirement needs evidence',
    ]);
  });

  it('refuses an answerRun that names no source or a source that is neither the planner nor the person', () => {
    expect(errorsOf({ say: '', actions: [{ action: 'answerRun', run: 'r', answers: [{ body: 'yes' }] }] })).toEqual([
      'actions.0: answerRun needs source',
    ]);
    expect(
      errorsOf({
        say: '',
        actions: [{ action: 'answerRun', run: 'r', answers: [{ body: 'yes' }], source: 'nobody' }],
      }),
    ).toEqual([expect.stringContaining('actions.0.source')]);
  });

  it('refuses a replay without an instruction and reads a rebase of a run', () => {
    expect(errorsOf({ say: '', actions: [{ action: 'replay', run: 'r', step: 'implement' }] })).toEqual([
      'actions.0: replay needs instruction',
    ]);
    expect(errorsOf({ say: '', actions: [{ action: 'rebase', run: 'r' }] })).toEqual([]);
  });

  it('refuses a pass-on with no reason and reads one that names no question', () => {
    expect(errorsOf({ say: '', actions: [{ action: 'passQuestion', run: 'r' }] })).toEqual([
      'actions.0: passQuestion needs reason',
    ]);
    expect(errorsOf({ say: '', actions: [{ action: 'passQuestion', run: 'r', reason: 'Yours.' }] })).toEqual([]);
  });

  it('reads an offer to run a milestone and one to run a task, and refuses an unknown field of it', () => {
    expect(errorsOf({ say: '', actions: [{ action: 'offerRun', milestone: 1, reason: 'Ready.' }] })).toEqual([]);
    expect(errorsOf({ say: '', actions: [{ action: 'offerRun', task: 'add-login' }] })).toEqual([]);
    expect(errorsOf({ say: '', actions: [{ action: 'offerRun', milestone: 1, nothing: 'r' }] })).toEqual([
      expect.stringContaining('nothing'),
    ]);
  });

  it('deleteMilestone needs milestone', () => {
    expect(errorsOf({ say: '', actions: [{ action: 'deleteMilestone' }] })).toEqual([
      'actions.0: deleteMilestone needs milestone',
    ]);
    expect(errorsOf({ say: '', actions: [{ action: 'deleteMilestone', milestone: 2 }] })).toEqual([]);
  });

  it('refuses a milestone that is not a whole number from 1, and none where the action needs one', () => {
    const accept = (extra: object) => errorsOf({ say: '', actions: [{ action: 'acceptMilestone', ...extra }] });
    for (const milestone of [0, 1.5, null, undefined]) {
      expect(accept({ milestone })).toEqual([expect.stringContaining('milestone')]);
    }
    expect(accept({})).toEqual([expect.stringContaining('milestone')]);
    expect(accept({ milestone: 1 })).toEqual([]);
  });

  it('needs a say that is text, or none', () => {
    expect(readResult(backlogTurn, block({ actions: [] }))).toEqual({ ok: true, value: { say: '', actions: [] } });
    expect(errorsOf({ say: 3, actions: [] })).toEqual([expect.stringContaining('say')]);
  });

  it('tells the agent that say is plain words', () => {
    expect(resultPrompt(backlogTurn)).toContain('- say (string, optional): A message for the person in plain words');
  });
});
