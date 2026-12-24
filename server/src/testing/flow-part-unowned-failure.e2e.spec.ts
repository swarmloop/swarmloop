import 'reflect-metadata';
import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { RunQueriesService } from '../api/run-queries/run-queries.service';
import { ERROR_CODES } from '../contract/reasons/error-codes';
import { REASON } from '../contract/states/run-state';
import { needsPerson } from '../contract/states/state-words';
import { NEEDS_ANSWERS } from '../contract/reasons/reason-words';
import { readPlanChat } from '../contract/backlog/plan-chat';
import { parseSubtasks } from '../contract/steps/subtask';
import { agentFor } from '../config/agents/agents';
import { AppConfig } from '../config/env/env';
import { AgentStepRepository } from '../history/visits/agent-step.repository';
import { agentStateDir } from '../sandbox/launch/launch';
import { seedSession } from './memory-agent-steps';
import { PlannerTurns } from '../pipeline/planner/turns';
import { QuestionHolds } from '../steps/shared/questions/question-holds';
import { putStamped } from '../steps/shared/visits/gate.spec-helpers';
import { checkDocker } from './check-docker.spec-helpers';
import { bootEpicFlow, epicMainKit, KEY, MANIFEST, task } from './flow-epic-main.spec-helpers';
import { assertInvariants } from './flow-invariants';
import type { createFlowHarness } from './flow-harness';
import { BlockAgentRunner } from './result-answer';
import { git } from './runs.spec-helpers';

const OWN = ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.com'];
const FAILED_FILE = 'src/eta.spec.ts';
const DECISION = `${FAILED_FILE} is c2's: fix the cause there.`;
const LOG = `FAIL ${FAILED_FILE}\n  expected 400 to equal 401\n`;

describe('a part whose CI fails in a file no task lists is given the file by its planner', () => {
  let flow: Awaited<ReturnType<typeof createFlowHarness>>;
  let blocks: BlockAgentRunner;
  const docker = checkDocker(() => 0);

  const { runs, documents, childKey, treeOf, seedEpic, stateOf, handUpQuestion } = epicMainKit(() => flow);
  const part = () => childKey('c2');

  afterEach(async () => {
    jest.restoreAllMocks();
    if (!flow) return;
    await flow.app.settled();
    await assertInvariants(flow.app);
  });

  /** The part's run, parked at its pipeline on a commit whose CI fails in a file no task lists. */
  async function failAtPipeline(): Promise<string> {
    await seedEpic([{ ...task('c2'), status: 'running' }, task('p')]);
    const head = git(treeOf('c2'), ['rev-parse', 'HEAD']);
    await seedRef(head);
    await seedPlanChat();
    flow.host.ci.fail(head, LOG);
    return head;
  }

  /** The part planned before, so its planner has a chat to take the question in. */
  async function seedPlanChat(): Promise<void> {
    const root = flow.app.root;
    mkdirSync(agentStateDir(root, part(), 'plan'), { recursive: true });
    const { env } = flow.app.app.get(AppConfig);
    const runtime = agentFor(env, await runs().findRun(part()), 'plan').runtime;
    await seedSession(flow.app.app.get(AgentStepRepository), part(), 'plan', { chatId: 'chat-1', runtime });
  }

  async function seedRef(sha: string): Promise<void> {
    const run = (await runs().findRun(part()))!;
    const ref = `project: group/demo\nref: feature/${KEY}-c2\nsha: ${sha}\n`;
    await putStamped(flow.app.app, run, 'review_report', '- the field ships\n', ['demo']);
    await putStamped(flow.app.app, run, 'pipeline_ref', ref, ['demo']);
  }

  const visit = async (step: 'pipeline' | 'implement') => {
    await flow.app.pipeline.step(step, part());
    await flow.app.settled();
  };

  /** The pipeline fails, implement changes nothing twice, CI runs again on the same commit and fails again, implement changes nothing again. */
  async function failTwiceOnOneCommit(): Promise<void> {
    await visit('pipeline');
    await visit('implement');
    await visit('pipeline');
    await visit('implement');
  }

  /** The commit step's work: what the agent changed is committed, and the sha is the new head. */
  function commitAll(tree: string): string {
    git(tree, ['add', '-A']);
    git(tree, [...OWN, 'commit', '-m', `fix: ${FAILED_FILE}`]);
    return git(tree, ['rev-parse', 'HEAD']);
  }

  async function expectNoPersonWait(): Promise<void> {
    const { state, reason } = await stateOf(part());
    expect(needsPerson(state, reason)).toBe(false);
  }

  const chatOf = async () => readPlanChat(await documents().latestBody(part(), 'plan_chat')).entries;

  async function expectInPlannersWait(): Promise<void> {
    const { state, reason } = await stateOf(part());
    expect(reason?.code).toBe(REASON.asksPlanner);
    // The wait keeps the words the step wrote; the words "waiting for the epic's planner" come from this fact.
    const facts = await flow.app.app.get(QuestionHolds).facts((await runs().findRun(part()))!);
    expect(facts).toMatchObject({ needsAnswers: false, epicPlanner: true });
    expect(reason?.code).not.toBe(ERROR_CODES.PIPELINE_UNFIXED);
    expect(reason?.code).not.toBe(NEEDS_ANSWERS);
    expect(needsPerson(state, reason)).toBe(false);
  }

  it('asks its planner, not a person, and fixes the file its planner gives it', async () => {
    let fixing = false;
    blocks = new BlockAgentRunner({
      implement: [
        { block: { implementation: ['read the failed job'], summary: ['nothing to change'] } },
        { block: { implementation: ['read the failed job'], summary: [`${FAILED_FILE} fails and no task lists it`] } },
        { block: { implementation: ['read the failed job'], summary: ['nothing to change'] } },
        { block: { implementation: [`fixed the cause in ${FAILED_FILE}`], summary: ['fixed the cause'] } },
      ],
      plan: [
        { block: { reply: 'The epic decides.', escalate: `${FAILED_FILE} is no task's file` } },
        {
          block: {
            decision: DECISION,
            changeTask: [{ id: 'c2', reason: 'its failed job needs it', files: ['src/c2.ts', FAILED_FILE] }],
          },
        },
      ],
    });
    const answer = blocks.run.bind(blocks);
    blocks.run = (input) => {
      if (fixing && input.step === 'implement' && input.runKey === part()) {
        writeFileSync(join(treeOf('c2'), FAILED_FILE), 'expect(401).toBe(401);\n');
      }
      return answer(input);
    };
    flow = await bootEpicFlow([], docker, MANIFEST, blocks, true, ['pipeline']);
    flow.fastWaits();
    const head = await failAtPipeline();

    await failTwiceOnOneCommit();

    await expectInPlannersWait();
    expect(git(treeOf('c2'), ['rev-parse', 'HEAD'])).toBe(head);
    const [asked] = (await chatOf()).filter((entry) => entry.state === 'pending');
    expect(asked.kind).toBe('question');
    expect(asked.text).toContain('group/demo test (test) failed');
    expect(asked.text).toContain('failed twice on the same commit');
    expect(asked.text).toContain(FAILED_FILE);
    const items = (await flow.app.app.get(RunQueriesService).flow(part())).items;
    expect(items.map((item) => item.holder)).toEqual(items.map(() => 'planner'));

    // The part's own planner takes the question first and has no file to give: it hands the question up, and the epic's pass takes it to the epic's planner.
    await flow.app.app.get(PlannerTurns).answer(part(), new Set());
    await flow.app.settled();
    await handUpQuestion();

    const tasks = parseSubtasks(await documents().latestBody(KEY, 'subtasks'));
    expect(tasks.find((item) => item.id === 'c2')?.files).toEqual(['src/c2.ts', FAILED_FILE]);
    const revisions = readPlanChat(await documents().latestBody(part(), 'plan_chat')).revisions;
    expect(JSON.stringify(revisions)).toContain(FAILED_FILE);
    await expectNoPersonWait();

    fixing = true;
    await visit('implement');

    const prompt = blocks.prompts.filter((launch) => launch.step === 'implement').at(-1)?.prompt ?? '';
    expect(prompt).toContain(DECISION);
    expect(git(treeOf('c2'), ['status', '--porcelain'])).toContain(FAILED_FILE);
    const fixed = commitAll(treeOf('c2'));
    await seedRef(fixed);
    flow.host.ci.pass(fixed);
    await visit('pipeline');

    const { state, reason } = await stateOf(part());
    expect(reason?.code).toBe(REASON.readyToMerge);
    expect(needsPerson(state, reason)).toBe(false);
  });
});
