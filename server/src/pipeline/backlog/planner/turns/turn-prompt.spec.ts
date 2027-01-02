import { existsSync, mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import type { BacklogEventKind } from '../../../../contract/backlog/backlog';
import type { PlanResult } from '../../../../agent-result/definitions/plan/plan';
import { AppConfig, type SwarmloopEnv } from '../../../../config/env/env';
import type { StoredAgents } from '../../../../contract/api';
import { briefFolderPath } from '../../../../core/files/brief-folders';
import { ARTIFACTS } from '../../../../steps/contract/artifacts';
import { attachmentsDir, root } from '../../../../history/files/run-paths';
import { sessionHome } from '../../../../history/accounts/session-group';
import { agentStateDir } from '../../../../sandbox/launch/launch';
import { plannerChatKey } from '../chat-key';
import { repositoryVisit } from '../../../../history/repository.spec-helpers';
import { VisitRepository } from '../../../../history/visits/visit.repository';
import { storeRun } from '../../../../testing/store-run.spec-helpers';
import { skillInstructions } from '../../../../steps/shared/prompts/skill-prompt';
import { BacklogTurnPrompt } from './turn-prompt';
import { plannerFacts } from '../planner-facts.spec-helpers';
import { BacklogTurnState, type RepositoryState } from './turn-state';

type Harness = Awaited<ReturnType<typeof plannerFacts>>;

const REPOS: RepositoryState[] = [{ name: 'web', address: null, commit: 'abc123' }];

async function withPrompt(
  body: (h: Harness, prompt: BacklogTurnPrompt) => Promise<void>,
  settings: Partial<SwarmloopEnv> = {},
): Promise<void> {
  const h = await plannerFacts();
  try {
    const state = new BacklogTurnState(
      h.backlogs,
      h.chat,
      h.runs,
      h.documents,
      h.eventFacts(),
      h.runReasons(),
      h.config,
    );
    await body(h, new BacklogTurnPrompt(state, new AppConfig({ ...h.config.env, ...settings })));
  } finally {
    await h.close();
  }
}

const AGENTS: StoredAgents = {
  main: {
    plan: [{ runtime: 'cursor', model: 'main-plan' }],
    implement: [{ runtime: 'cursor', model: 'main-build' }],
    review: [{ runtime: 'cursor', model: 'main-review' }],
  },
  subtask: {
    plan: [{ runtime: 'cursor', model: 'part-plan' }],
    implement: [{ runtime: 'cursor', model: 'part-build' }],
    review: [{ runtime: 'cursor', model: 'part-review' }],
  },
};
const MAIN_LINE =
  'The agents that plan, build and review this work: plan cursor main-plan, implement cursor main-build, review cursor main-review.';
const PART_LINE =
  'If the work splits, the agents that plan, build and review each part: plan cursor part-plan, implement cursor part-build, review cursor part-review.';

const mounts = [{ hostPath: '/tmp/turn/web', containerPath: '/work/web', readonly: true }];

/** The stored plan result of a run that names these approved looks. */
function planWith(approvedLooks: NonNullable<PlanResult['approvedLooks']>): string {
  return ARTIFACTS.planResult.format({
    summary: [],
    plan: ['Do it'],
    questions: [],
    contract: [],
    tasks: [],
    keep: [],
    approvedLooks,
  });
}

/** Holds the named files in one run's attachments folder, where the approved looks of the run resolve. */
function holdFiles(h: Harness, key: string, names: string[]): void {
  mkdirSync(attachmentsDir(h.config, key), { recursive: true });
  for (const name of names) writeFileSync(join(attachmentsDir(h.config, key), name), 'png');
}

describe('BacklogTurnPrompt', () => {
  it('keeps the backlog skill in the instructions of every launch, and out of the fresh brief', () =>
    withPrompt(async (h, prompt) => {
      await h.addBacklog();

      const built = await prompt.build('alpha', 't1', mounts, REPOS, null);

      expect(built.instructionsFor('claude')).toBe(skillInstructions('backlog-plan'));
      expect(built.fresh).toContain('Plan the backlog alpha');
      expect(built.fresh).not.toContain(skillInstructions('backlog-plan').split('\n')[0]);
    }));

  it('carries the last 20 messages and no older chat, and says how many are left out and where the whole is', () =>
    withPrompt(async (h, prompt) => {
      const id = await h.addBacklog();
      for (let number = 1; number <= 25; number += 1) await h.addMessage(id, `chat line ${number}x`);

      const text = (await prompt.build('alpha', 't1', mounts, REPOS, null)).fresh;

      expect(text).toContain('chat line 6x');
      expect(text).toContain('chat line 25x');
      expect(text).not.toContain('chat line 5x');
      expect(text).toContain(
        '5 older messages are left out. The latest messages of the chat, and how many are older, are at GET /backlogs/alpha/messages.',
      );
    }));

  it('shows the number the next milestone takes, after the highest one there is', () =>
    withPrompt(async (h, prompt) => {
      const id = await h.addBacklog();
      await h.backlogs.saveMilestone({
        backlogId: id,
        number: 3,
        title: 'Third',
        goal: 'g',
        status: 'queued',
        createdAt: h.clock.iso(),
      });

      const text = (await prompt.build('alpha', 't1', mounts, REPOS, null)).fresh;

      expect(text).toContain('Next milestone number');
      expect(text).toContain('M4');
    }));

  it('gives a resumed turn the next milestone number too, also after a milestone was added and deleted', () =>
    withPrompt(async (h, prompt) => {
      const id = await h.addBacklog();
      const first = await prompt.build('alpha', 't1', mounts, REPOS, null);
      await h.chat.saveTurn({
        backlogId: id,
        turnKey: 't1',
        status: 'done',
        reason: '',
        nextTryAt: null,
        createdAt: h.clock.iso(),
        seenState: first.seen,
      });
      await h.backlogs.saveMilestone({
        backlogId: id,
        number: await h.backlogs.claimMilestoneNumber(id),
        title: 'Gone',
        goal: 'g',
        status: 'queued',
        createdAt: h.clock.iso(),
      });
      const [gone] = await h.backlogs.milestones(id);
      await h.backlogs.deleteMilestone(gone.id as number);

      const resumed = (await prompt.build('alpha', 't2', mounts, REPOS, null)).prompt;

      expect(resumed).toContain('What changed since your last turn');
      expect(resumed).toContain('Next milestone number:\nM2');
    }));

  it('shows an answer given on the run page at the next build, from the run state and not from a chat', () =>
    withPrompt(async (h, prompt) => {
      const id = await h.addBacklog();
      const active = (
        await h.backlogs.saveMilestone({
          backlogId: id,
          number: 1,
          title: 'First',
          goal: 'ship it',
          status: 'active',
          createdAt: h.clock.iso(),
        })
      ).id as number;
      await h.addTask(id, 'a', { milestoneId: active, runKey: 'a-1' });
      await h.addRun('a-1', {
        subtasks: JSON.stringify([
          { id: 's1', title: 'part one', description: '', depends: [], files: ['x.ts'], proof: '' },
        ]),
      });
      await h.chats.appendEntry('a-1', {
        key: 'k',
        role: 'person',
        text: 'secret run chat text',
        at: h.clock.iso(),
        state: 'taken',
      });

      const before = (await prompt.build('alpha', 't1', mounts, REPOS, null)).fresh;
      await h.addEvent(id, 'e1', 'run-needs-person', { slug: 'a', runKey: 'a-1' });
      await h.chat.takeInto(id, 't2');
      await h.documents.putDocument((await h.runs.findRun('a-1'))!, 'questions', 'Which library?');
      const after = (await prompt.build('alpha', 't2', mounts, REPOS, null)).fresh;

      expect(before).toContain('- a [');
      expect(before).toContain('run a-1');
      expect(before).toContain('subtask s1 [waiting]: part one; depends: none; files: x.ts');
      expect(before).not.toContain('secret run chat text');
      expect(after).toContain('run needs person');
      expect(after).toContain('question: Which library?');
      expect(after).not.toContain('secret run chat text');
    }));

  it('shows a task that has not started with its brief, and the mounted repositories', () =>
    withPrompt(async (h, prompt) => {
      const id = await h.addBacklog();
      await h.addTask(id, 'idea', { description: 'Gives a thing.\n\nRules\n- none' });

      const text = (await prompt.build('alpha', 't1', mounts, REPOS, null)).fresh;

      expect(text).toContain('Backlog items:\n- idea [waiting] revision 0: idea');
      expect(text).toContain('brief: 28 characters in /work/brief/tasks/idea.md');
      expect(text).not.toContain('Gives a thing.');
      expect(text).toContain('/work/web');
    }));

  it('names the files of a task and of a person’s message by id, and says nothing of files when there are none', () =>
    withPrompt(async (h, prompt) => {
      const id = await h.addBacklog();
      const mockup = { id: 'a'.repeat(32), name: 'mockup.png', size: 3 };
      await h.addTask(id, 'idea', { attachments: [mockup] });
      await h.addTask(id, 'plain');
      await h.chat.addPersonMessage(id, 'see the file', 'message:files', [mockup]);
      await h.chat.takeInto(id, 't1');

      const text = (await prompt.build('alpha', 't1', mounts, REPOS, null)).fresh;

      expect(text).toContain(`    attachments: ${mockup.id} mockup.png`);
      expect(text.split('\n').filter((line) => line.startsWith('    attachments:'))).toHaveLength(1);
      expect(text).toContain(`: see the file [files sent: ${mockup.id} mockup.png]`);
    }));

  it('names the drawn pictures its run’s plan approved, a settled task too, and gives no line to a run with none', () =>
    withPrompt(async (h, prompt) => {
      const id = await h.addBacklog();
      const folder = briefFolderPath('attachments');
      const looks: NonNullable<PlanResult['approvedLooks']> = [
        { page: 'home', picture: `${folder}/drawn-home-390x844-light.png`, scheme: 'light', width: 390, height: 844 },
        {
          page: 'cart',
          state: 'empty',
          picture: `${folder}/drawn-cart-390x844-dark.png`,
          scheme: 'dark',
          width: 390,
          height: 844,
        },
        { page: 'home', picture: `${folder}/mock.png`, scheme: 'light' },
      ];
      await h.addRun('home-1', { [ARTIFACTS.planResult.kind]: planWith(looks) });
      holdFiles(h, 'home-1', ['drawn-home-390x844-light.png', 'drawn-cart-390x844-dark.png', 'mock.png']);
      await h.addRun('done-1', { [ARTIFACTS.planResult.kind]: planWith(looks.slice(0, 1)) });
      holdFiles(h, 'done-1', ['drawn-home-390x844-light.png']);
      await h.addRun('plain-1');
      await h.addTask(id, 'home', { runKey: 'home-1' });
      await h.addTask(id, 'done', { runKey: 'done-1', status: 'merged' });
      await h.addTask(id, 'plain', { runKey: 'plain-1' });

      const text = (await prompt.build('alpha', 't1', mounts, REPOS, null)).fresh;

      expect(text).toContain(
        '    pictures: home-1:drawn-home-390x844-light.png (home, light), home-1:drawn-cart-390x844-dark.png (cart, empty, dark)',
      );
      expect(text).not.toContain('home-1:mock.png');
      expect(text).toContain(
        '- done [merged] revision 0 run done-1: done\n    pictures: done-1:drawn-home-390x844-light.png (home, light)',
      );
      expect(text).toContain('- plain [running] revision 0 run plain-1: plain\n    repositories:');
    }));

  it('writes a merged and a skipped task as one line and keeps every line of the others', () =>
    withPrompt(async (h, prompt) => {
      const id = await h.addBacklog();
      const lines = { files: ['done.ts'], covers: ['R1'] };
      await h.addTask(id, 'done', { ...lines, status: 'merged', runKey: 'done-1' });
      await h.addTask(id, 'dropped', { ...lines, status: 'skipped' });
      await h.addTask(id, 'later', { files: ['later.ts'], description: 'Later brief.' });

      const text = (await prompt.build('alpha', 't1', mounts, REPOS, null)).fresh;

      expect(text).toContain(
        '- done [merged] revision 0 run done-1: done\n- dropped [skipped] revision 0: dropped\n- later [waiting] revision 0: later',
      );
      expect(text).not.toContain('files: done.ts');
      expect(text).toContain('files: later.ts');
      expect(text).toContain('brief: 12 characters in /work/brief/tasks/later.md');
    }));

  it('lists the pictures a run drew and got approved in its task line, with a state and without, and no line for a person’s picture', () =>
    withPrompt(async (h, prompt) => {
      const id = await h.addBacklog();
      await h.addTask(id, 'design', { runKey: 'design-1' });
      await h.addTask(id, 'plain', { runKey: 'plain-1' });
      await h.addRun('design-1', {
        [ARTIFACTS.planResult.kind]: planWith([
          {
            page: 'home',
            picture: '/work/brief/attachments/drawn-home-20x10-light.png',
            scheme: 'light',
            width: 20,
            height: 10,
          },
          {
            page: 'settings',
            state: 'menu',
            picture: '/work/brief/attachments/drawn-settings--menu-20x10-dark.png',
            scheme: 'dark',
            width: 20,
            height: 10,
          },
          { page: 'about', picture: '/work/brief/attachments/own.png', scheme: 'light' },
        ]),
      });
      holdFiles(h, 'design-1', ['drawn-home-20x10-light.png', 'drawn-settings--menu-20x10-dark.png', 'own.png']);
      await h.addRun('plain-1', {
        [ARTIFACTS.planResult.kind]: planWith([
          { page: 'home', picture: '/work/brief/attachments/own.png', scheme: 'light' },
        ]),
      });
      holdFiles(h, 'plain-1', ['own.png']);

      const text = (await prompt.build('alpha', 't1', mounts, REPOS, null)).fresh;

      expect(text).toContain(
        '    pictures: design-1:drawn-home-20x10-light.png (home, light), design-1:drawn-settings--menu-20x10-dark.png (settings, menu, dark)',
      );
      expect(text.split('\n').filter((line) => line.startsWith('    pictures:'))).toHaveLength(1);
    }));

  it('shows the pictures line of a settled task right after its head line', () =>
    withPrompt(async (h, prompt) => {
      const id = await h.addBacklog();
      await h.addTask(id, 'done', { status: 'merged', runKey: 'done-1' });
      await h.addRun('done-1', {
        [ARTIFACTS.planResult.kind]: planWith([
          {
            page: 'home',
            picture: '/work/brief/attachments/drawn-home-20x10-light.png',
            scheme: 'light',
            width: 20,
            height: 10,
          },
        ]),
      });
      holdFiles(h, 'done-1', ['drawn-home-20x10-light.png']);

      const text = (await prompt.build('alpha', 't1', mounts, REPOS, null)).fresh;

      expect(text).toContain(
        '- done [merged] revision 0 run done-1: done\n    pictures: done-1:drawn-home-20x10-light.png (home, light)',
      );
    }));

  it('shows the reason of a failed run in the brief, and in the changes of a chat that saw the task before it failed', () =>
    withPrompt(async (h, prompt) => {
      const id = await h.addBacklog();
      await h.addTask(id, 'a', { runKey: 'a-1' });
      await h.addRun('a-1');
      const first = await prompt.build('alpha', 't1', mounts, REPOS, null);
      await h.chat.saveTurn({
        backlogId: id,
        turnKey: 't1',
        status: 'done',
        reason: '',
        nextTryAt: null,
        createdAt: h.clock.iso(),
        seenState: first.seen,
      });
      await h.endRun('a-1', 'failed', 'pipeline', 'the code host refuses to read pipelines (HTTP 403)');
      const reason = '    reason: pipeline step: the code host refuses to read pipelines (HTTP 403)';

      const { prompt: changes, fresh } = await prompt.build('alpha', 't2', mounts, REPOS, null);

      expect(first.fresh).not.toContain('    reason: ');
      expect(fresh).toContain('- a [blocked] revision 0 run a-1: a');
      expect(fresh).toContain(reason);
      expect(changes).toContain('Changed tasks and milestones:\n- a [blocked]');
      expect(changes).toContain(reason);
    }));

  it('shows each repository with its address, or no address, and its main commit', () =>
    withPrompt(async (h, prompt) => {
      await h.addBacklog();
      const repositories: RepositoryState[] = [
        { name: 'api', address: null, commit: 'def456' },
        { name: 'web', address: 'https://host.example/web.git', commit: 'abc123' },
      ];

      const { fresh } = await prompt.build('alpha', 't1', mounts, repositories, null);

      expect(fresh).toContain(
        'repositories:\n- api: no address, main def456\n- web: https://host.example/web.git, main abc123',
      );
    }));

  it('shows the backlog lines again in a resumed turn only when a repository commit moved', () =>
    withPrompt(async (h, prompt) => {
      const id = await h.addBacklog();
      const at = (commit: string): RepositoryState[] => [{ name: 'web', address: null, commit }];
      const first = await prompt.build('alpha', 't1', mounts, at('abc123'), null);
      await h.chat.saveTurn({
        backlogId: id,
        turnKey: 't1',
        status: 'done',
        reason: '',
        nextTryAt: null,
        createdAt: h.clock.iso(),
        seenState: first.seen,
      });

      const same = await prompt.build('alpha', 't2', mounts, at('abc123'), null);
      const moved = await prompt.build('alpha', 't2', mounts, at('def456'), null);

      expect(same.prompt).not.toContain('main abc123');
      expect(moved.prompt).toContain('- web: no address, main def456');
    }));

  it('writes the follow-up of a turn with a message as the brief writes it', () =>
    withPrompt(async (h, prompt) => {
      const id = await h.addBacklog();
      await h.addMessage(id, 'plan search');
      await h.chat.takeInto(id, 't1');
      const brief = (await prompt.build('alpha', 't1', mounts, REPOS, null)).fresh;
      await h.addMessage(id, 'and also filters');
      const added = await h.chat.takeInto(id, 't1');

      const text = await prompt.followUp('alpha', 't1', { messages: [added.messages[1]], events: [] });

      const line = `#${added.messages[1].id} person (${added.messages[1].createdAt}): and also filters`;
      expect(text).toContain('Give your whole answer again, with its result block, taking them in.');
      expect(text).toContain(line);
      expect(text).not.toContain('plan search');
      expect(brief).toContain(`#${added.messages[0].id} person (${added.messages[0].createdAt}): plan search`);
      expect(text.split('\n').filter((item) => item.startsWith('#'))).toEqual([line]);
    }));

  it('gives an event that comes mid-turn the facts and whole-text file it has in a brief', () =>
    withPrompt(async (h, prompt) => {
      const id = await h.addBacklog();
      await h.addRun('run-1');
      const run = (await h.runs.findRun('run-1')) as NonNullable<Awaited<ReturnType<typeof h.runs.findRun>>>;
      run.currentStep = 'implement';
      await storeRun(h.runs, run);
      const long = Array.from({ length: 100 }, (_, index) => `line ${index + 1}`).join('\n');
      await h.app.get(VisitRepository).finishVisit(run, {
        ...repositoryVisit(),
        step: 'implement',
        document: { kind: 'error', fileName: 'error.md', body: long },
      });
      await h.addEvent(id, 'e1', 'run-needs-person', { runKey: 'run-1', state: 'failed', reason: '' });
      const added = await h.chat.takeInto(id, 't1');

      const followUp = await prompt.followUp('alpha', 't1', added);
      const brief = (await prompt.build('alpha', 't1', mounts, REPOS, null)).fresh;

      const note = /\d+ earlier lines are left out; the whole text is in \/work\/brief\/attachments\/run-1-\w+\.txt\./;
      expect(followUp).toContain('- run needs person at ');
      expect(followUp).toContain('line 100');
      expect(followUp).toMatch(note);
      expect(brief).toMatch(note);
      expect(followUp.match(note)?.[0]).toBe(brief.match(note)?.[0]);
      expect(existsSync(join(attachmentsDir(h.config, 't1'), 'run-1-error.txt'))).toBe(true);
    }));

  it('writes an event of a kind no code names, as one stored before an upgrade, and the turn goes on', () =>
    withPrompt(async (h, prompt) => {
      const id = await h.addBacklog();
      await h.addEvent(id, 'old-1', 'requirement-ready' as BacklogEventKind, { ref: 'M1.R1', milestone: '1' });
      const added = await h.chat.takeInto(id, 't1');

      const followUp = await prompt.followUp('alpha', 't1', added);
      const brief = (await prompt.build('alpha', 't1', mounts, REPOS, null)).fresh;

      expect(followUp).toContain('- requirement ready at ');
      expect(followUp).toContain('ref: M1.R1');
      expect(brief).toContain('Events of this turn');
    }));

  it('shows every decision that holds with its id, who said it and until when, and names the old lines still open', () =>
    withPrompt(async (h, prompt) => {
      const id = await h.addBacklog();
      const ids: number[] = [];
      for (let number = 1; number <= 60; number += 1) {
        const line = await h.backlogs.addDecision({
          backlogId: id,
          text: `decided ${number}x`,
          who: 'owner',
          createdAt: h.clock.iso(),
          saidBy: number % 2 === 0 ? 'person' : 'planner',
          milestone: number === 60 ? 2 : null,
        });
        ids.push(line.id as number);
      }
      const old = await h.backlogs.addDecision({
        backlogId: id,
        text: 'old rule',
        who: 'owner',
        createdAt: h.clock.iso(),
        saidBy: null,
      });
      const oldLine = `1 old decision lines are still open; the newest is #${old.id}. All of them are in /work/brief/old-decisions.md.`;

      const { fresh } = await prompt.build('alpha', 't1', mounts, REPOS, null);

      expect(fresh.split('\n').filter((line) => /^- #\d+, said by /.test(line))).toHaveLength(60);
      expect(fresh).toContain(`- #${ids[0]}, said by the planner, until replaced: decided 1x`);
      expect(fresh).toContain(`- #${ids[1]}, said by owner, until replaced: decided 2x`);
      expect(fresh).toContain(`- #${ids[59]}, said by owner, until M2 is accepted: decided 60x`);
      expect(fresh).toContain(oldLine);
      expect(fresh).not.toContain('old rule');

      await h.chat.takeInto(id, 't1');
      const first = await prompt.build('alpha', 't1', mounts, REPOS, null);
      await h.chat.saveTurn({
        backlogId: id,
        turnKey: 't1',
        status: 'done',
        reason: '',
        nextTryAt: null,
        createdAt: h.clock.iso(),
        seenState: first.seen,
      });
      const added = await h.backlogs.addDecision({
        backlogId: id,
        text: 'one more',
        who: 'owner',
        createdAt: h.clock.iso(),
        saidBy: 'person',
      });
      await h.chat.takeInto(id, 't2');

      const { prompt: resumed } = await prompt.build('alpha', 't2', mounts, REPOS, null);

      expect(resumed).toContain(`- #${added.id}, said by owner, until replaced: one more`);
      expect(resumed).toContain(oldLine);
    }));

  it('gives a resumed turn the decisions that ended since it saw them with their reasons, and names the old lines', () =>
    withPrompt(async (h, prompt) => {
      const id = await h.addBacklog();
      const line = await h.backlogs.addDecision({
        backlogId: id,
        text: 'use sqlite',
        who: 'owner',
        createdAt: h.clock.iso(),
        saidBy: 'person',
      });
      const old = await h.backlogs.addDecision({
        backlogId: id,
        text: 'old rule',
        who: 'owner',
        createdAt: h.clock.iso(),
        saidBy: null,
      });
      await h.chat.takeInto(id, 't1');
      const first = await prompt.build('alpha', 't1', mounts, REPOS, null);
      await h.chat.saveTurn({
        backlogId: id,
        turnKey: 't1',
        status: 'done',
        reason: '',
        nextTryAt: null,
        createdAt: h.clock.iso(),
        seenState: first.seen,
      });
      await h.backlogs.endDecisions(id, { ids: [line.id as number] }, 'replaced by use postgres', h.clock.iso());
      await h.chat.takeInto(id, 't2');

      const { prompt: text } = await prompt.build('alpha', 't2', mounts, REPOS, null);

      expect(text).toContain(`Ended decisions:\n- #${line.id}: replaced by use postgres`);
      expect(text).toContain(`1 old decision lines are still open; the newest is #${old.id}.`);
      expect(text).not.toContain('use sqlite');
    }));

  it('gives a chat that saw the state only what changed, and the messages and events of the turn', () =>
    withPrompt(async (h, prompt) => {
      const id = await h.addBacklog();
      await h.addTask(id, 'keep', { description: 'Keep brief.' });
      await h.addTask(id, 'edit', { description: 'Edit brief.' });
      await h.addTask(id, 'drop', { description: 'Drop brief.' });
      await h.backlogs.addDecision({
        backlogId: id,
        text: 'old decision',
        who: 'owner',
        createdAt: h.clock.iso(),
        saidBy: 'person',
      });
      await h.addMessage(id, 'earlier talk');
      await h.chat.takeInto(id, 't1');
      const first = await prompt.build('alpha', 't1', mounts, REPOS, null);
      await h.chat.saveTurn({
        backlogId: id,
        turnKey: 't1',
        status: 'done',
        reason: '',
        nextTryAt: null,
        createdAt: h.clock.iso(),
        seenState: first.seen,
      });
      const tasks = await h.backlogs.tasks(id);
      await h.backlogs.saveTask({ ...tasks.find((task) => task.slug === 'edit')!, description: 'Edited by a person.' });
      await h.backlogs.saveTask({ ...tasks.find((task) => task.slug === 'keep')!, note: 'waits for main' });
      await h.backlogs.deleteTask(tasks.find((task) => task.slug === 'drop')!.id as number);
      const added = await h.backlogs.addDecision({
        backlogId: id,
        text: 'new decision',
        who: 'owner',
        createdAt: h.clock.iso(),
        saidBy: 'person',
      });
      await h.addMessage(id, 'a short yes');
      await h.chat.takeInto(id, 't2');

      const { prompt: text, fresh } = await prompt.build('alpha', 't2', mounts, REPOS, null);

      expect(
        text.startsWith(
          'Plan the backlog alpha: answer the messages and the events of this turn. What changed since your last turn:',
        ),
      ).toBe(true);
      expect(text).toContain('Changed tasks and milestones:\n- keep [');
      expect(text).toContain('- edit [waiting] revision 0: edit');
      expect(text).toContain('waits: waits for main');
      expect(text).toContain('no longer in the backlog: task:drop');
      expect(text).toContain('its brief changed: /work/brief/tasks/edit.md');
      expect(text).toContain(`- #${added.id}, said by owner, until replaced: new decision`);
      expect(text).not.toContain('old decision');
      expect(text).toContain('a short yes');
      expect(text).not.toContain('earlier talk');
      expect(text).not.toContain('Backlog items');
      expect(fresh).toContain('Backlog items');
    }));

  it('gives prompt equal to fresh with no seen state or an unreadable one', () =>
    withPrompt(async (h, prompt) => {
      const id = await h.addBacklog();
      const none = await prompt.build('alpha', 't1', mounts, REPOS, null);
      await h.chat.saveTurn({
        backlogId: id,
        turnKey: 't1',
        status: 'done',
        reason: '',
        nextTryAt: null,
        createdAt: h.clock.iso(),
        seenState: '{not json',
      });
      const unreadable = await prompt.build('alpha', 't2', mounts, REPOS, null);

      expect(none.prompt).toBe(none.fresh);
      expect(unreadable.prompt).toBe(unreadable.fresh);
    }));

  it('writes no brief file: a turn leaves the chat files as the writes of tasks and decisions made them', () =>
    withPrompt(async (h, prompt) => {
      const id = await h.addBacklog();
      await h.addTask(id, 'idea', { description: 'Gives a thing.' });

      await prompt.build('alpha', 't1', mounts, REPOS, null);

      const dir = join(agentStateDir(root(h.config), plannerChatKey(id), sessionHome('backlog-plan')), 'briefs');
      expect(existsSync(dir)).toBe(false);
    }));

  it('names the stored main-tier and subtask-tier agents of the tasks, in a fresh brief and in the changes of a chat', () =>
    withPrompt(
      async (h, prompt) => {
        const id = await h.addBacklog();
        const first = await prompt.build('alpha', 't1', mounts, REPOS, AGENTS);
        await h.chat.saveTurn({
          backlogId: id,
          turnKey: 't1',
          status: 'done',
          reason: '',
          nextTryAt: null,
          createdAt: h.clock.iso(),
          seenState: first.seen,
        });
        const next = await prompt.build('alpha', 't2', mounts, REPOS, AGENTS);

        expect(first.fresh).toContain(`\nAgents:\n${MAIN_LINE}\n${PART_LINE}`);
        expect(next.prompt).not.toBe(next.fresh);
        expect(next.prompt).toContain(`\nAgents:\n${MAIN_LINE}\n${PART_LINE}`);
      },
      { SPLIT: 'auto' },
    ));

  it('names only the main tier when tasks do not split', () =>
    withPrompt(
      async (h, prompt) => {
        await h.addBacklog();
        const { fresh } = await prompt.build('alpha', 't1', mounts, REPOS, AGENTS);

        expect(fresh).toContain(`\nAgents:\n${MAIN_LINE}`);
        expect(fresh).not.toContain('part-plan');
      },
      { SPLIT: 'off' },
    ));
});
