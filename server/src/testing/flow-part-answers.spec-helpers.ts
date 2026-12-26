import 'reflect-metadata';
import { PlanChatService } from '../api/backlogs/plan-chat.service';
import { RunAnswersService } from '../api/run-commands/run-answers.service';
import { RunQueriesService } from '../api/run-queries/run-queries.service';
import { writeRunState } from '../history/run-state';
import { PlannerRunPort } from '../pipeline/backlog/planner/run-port';
import { ARTIFACTS } from '../steps/contract/artifacts';
import { askedQuestion } from '../steps/implement/split/questions';
import { renderMergeRequest } from '../steps/merge-request/record';
import { renderQuestions } from '../steps/research/record';
import type { epicMainKit } from './flow-epic-main.spec-helpers';
import { KEY } from './flow-epic-main.spec-helpers';
import type { createFlowHarness } from './flow-harness';
import { storeRun } from './store-run.spec-helpers';

type Flow = Awaited<ReturnType<typeof createFlowHarness>>;
type Kit = ReturnType<typeof epicMainKit>;

const AT = '2026-01-01T00:00:00.000Z';
export const ASKED = 'Which type are the ids?';
export const ANSWER = 'Ids are numbers.';

/** The three doors an answer comes in by: the answers API, a person's message to the epic, and the planner's answerRun. */
export const DOORS = ['the answers API', "a person's message", "the planner's answerRun"] as const;
export type Door = (typeof DOORS)[number];

/** Part `id` asks the person: the epic holds its question with its parts, and the part waits for its epic's planner. */
export async function partAsks(kit: Kit, id: string): Promise<string> {
  const asked = askedQuestion(id, ASKED, AT);
  const epic = (await kit.runs().findRun(KEY))!;
  await kit.documents().putDocument(epic, ARTIFACTS.subtaskQuestions.kind, renderQuestions([asked.question]));
  await kit.documents().putDocument(epic, ARTIFACTS.questionParts.kind, ARTIFACTS.questionParts.format([asked]));
  const part = (await kit.runs().findRun(kit.childKey(id)))!;
  await kit.documents().putDocument(part, 'questions', renderQuestions([ASKED]));
  writeRunState(part, {
    status: 'waiting',
    currentStep: 'research',
    facts: { asksPlanner: true, epicPlanner: true },
  });
  await storeRun(kit.runs(), part);
  return asked.question;
}

/** The epic has gone through its own checks and its code review works. */
export async function epicInReview(flow: Flow, kit: Kit): Promise<void> {
  await flow.app.pipeline.step('checks', KEY);
  const epic = (await kit.runs().findRun(KEY))!;
  writeRunState(epic, { status: 'running', currentStep: 'code-review' });
  await storeRun(kit.runs(), epic);
}

/** Gives the answer to the epic's open question once, through `door`. */
export async function answerBy(flow: Flow, door: Door, line: string): Promise<void> {
  const body = { answers: [{ kind: 'question' as const, id: line, body: ANSWER }] };
  if (door === 'the answers API') {
    await flow.app.app.get(RunAnswersService).answers(KEY, body, 'person');
  } else if (door === "a person's message") {
    await flow.app.app.get(PlanChatService).send(KEY, ANSWER, 'ann');
  } else {
    await flow.app.app
      .get(PlannerRunPort)
      .send({ type: 'answer', run: KEY, answers: body.answers, source: 'planner' }, 'ann', 'answer-1');
  }
  await flow.app.settled();
}

/** The questions of the epic's page that nobody has answered yet. */
export async function unanswered(flow: Flow): Promise<string[]> {
  const { items } = await flow.app.app.get(RunQueriesService).flow(KEY);
  return items.filter((item) => item.kind === 'question' && item.answer.trim() === '').map((item) => item.id);
}

/** Part `green` is done and waits to merge; part `ready` has not started: the epic's pass merges the one and starts the other. */
export async function readyParts(kit: Kit, green: string, ready: string): Promise<void> {
  const done = (await kit.runs().findRun(kit.childKey(green)))!;
  const record = {
    project: 'demo',
    iid: 1,
    url: 'https://code.example/demo/1',
    draft: false,
    summary: 'adds the id type',
  };
  await kit.documents().putDocument(done, 'merge_request', renderMergeRequest([record]));
  writeRunState(done, { status: 'done', currentStep: 'done' });
  await storeRun(kit.runs(), done);
  const fresh = (await kit.runs().findRun(kit.childKey(ready)))!;
  writeRunState(fresh, { status: 'waiting', currentStep: 'requirements' });
  await storeRun(kit.runs(), fresh);
}
