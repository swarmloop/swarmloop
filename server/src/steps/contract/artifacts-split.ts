import { CONTRACT_KIND, SUBTASKS_KIND, type Subtask } from '../../contract/steps/subtask';
import { subtaskAnswer, type SubtaskAnswerResult } from '../../agent-result/definitions/starter/subtask-answer';
import {
  starterAnswer,
  type PlannerChange,
  type StarterAnswerResult,
} from '../../agent-result/definitions/starter/answer';
import { resultArtifactCodec } from '../../agent-result/result-codec';
import { artifact, firstLine, jsonArrayCodec, listSummary, type Artifact } from './artifact';

/** The start of a part that was refused as already running; `key` names the event it is for. */
export interface PartStart {
  type: 'start' | 'resume' | 'answer';
  key: string;
  by: 'machine' | 'planner' | 'person';
  level: number | null;
  answers?: { kind: string; id: string; body: string }[];
}

/** An empty body is no start. */
const partStartCodec = {
  parse: (body: string): PartStart | null => (body.trim() === '' ? null : (JSON.parse(body) as PartStart)),
  format: (start: PartStart | null): string => (start ? `${JSON.stringify(start)}\n` : ''),
};

/** The kinds of a split run and its subtasks; `ARTIFACTS` spreads them. */
export const SPLIT_ARTIFACTS = {
  subtaskQuestions: artifact('subtask_questions', {
    writers: ['implement'],
    readers: ['implement'],
    summarize: firstLine,
  }),
  // The parent planner's answer to a subtask, written by the pipeline and not by a step.
  subtaskAnswerResult: artifact(subtaskAnswer.kind, {
    writers: [],
    readers: [],
    external: true,
    codec: resultArtifactCodec<SubtaskAnswerResult>(subtaskAnswer),
    summarize: (result) => firstLine(result.answer),
  }),
  // What a run's planner answers to a run it started: a decision and the actions that follow, written by the pipeline.
  starterAnswerResult: artifact(starterAnswer.kind, {
    writers: [],
    readers: [],
    external: true,
    codec: resultArtifactCodec<StarterAnswerResult>(starterAnswer),
    summarize: (result) => firstLine(result.decision),
  }),
  /** What a subtask handed to its starter: a question, decisions, parts left out. Written by the pipeline. */
  starterReport: artifact('starter_report', { writers: [], readers: [], external: true, summarize: firstLine }),
  /** What a subtask was last told by its starter, per chat, so a continued chat gets only what changed. */
  starterBriefing: artifact('starter_briefing', { writers: [], readers: [], external: true, summarize: firstLine }),
  /** What a subtask's chats already took from its starter. */
  starterTaken: artifact('starter_taken', {
    writers: ['implement'],
    readers: [],
    external: true,
    summarize: firstLine,
  }),
  /**
   * The changes a turn of the epic's planner made outside the pass, each `{ key, at, source, answer }`, kept until the
   * pass takes them. Written inside the planner's turn: by the plan step for a person's message, and through
   * `documents.putDocument` by the own and held turns, outside any step. The implement pass takes them and rereads it, as it does `starterTaken`.
   */
  plannerChanges: artifact('planner_changes', {
    writers: ['plan', 'implement'],
    readers: [],
    external: true,
    codec: jsonArrayCodec<PlannerChange>(),
    summarize: (changes) => listSummary(changes.length, 'planner changes', changes[0]?.source),
  }),
  /** The starter's look at a merged task. */
  mergeLook: artifact('merge_look', {
    writers: ['implement'],
    readers: [],
    external: true,
    summarize: firstLine,
  }),
  /**
   * `open` while a split run's resolution of its own rebase conflict is checked and reviewed; empty once that round
   * ended.
   */
  epicRound: artifact('epic_round', {
    writers: ['implement', 'code-review'],
    readers: ['implement', 'code-review'],
    summarize: firstLine,
  }),
  subtasks: artifact(SUBTASKS_KIND, {
    writers: ['plan', 'plan-improve', 'implement'],
    readers: ['plan-improve', 'branch', 'implement', 'implement-improve'],
    codec: jsonArrayCodec<Subtask>(),
    summarize: (tasks) => listSummary(tasks.length, 'tasks', tasks[0]?.title),
  }),
  contract: artifact(CONTRACT_KIND, {
    writers: ['plan', 'plan-improve', 'implement'],
    readers: ['plan-improve', 'implement', 'implement-improve'],
    summarize: firstLine,
  }),
  /** The start of a part the door refused because the part was held; empty when none waits. Written by the server. */
  partStart: artifact('part_start', {
    writers: [],
    readers: [],
    external: true,
    codec: partStartCodec,
    summarize: (start) => firstLine(partStartCodec.format(start)),
  }),
  /** The files a merged task changed, one path per line, read from the merge of the task into its target branch (the feature branch or main), written by every merge. */
  mergedFiles: artifact('merged_files', { writers: [], readers: [], external: true, summarize: firstLine }),
} as const satisfies Record<string, Artifact<unknown>>;
