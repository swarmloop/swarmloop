import { ERROR_CODES } from '../../../contract/reasons/error-codes';
import { REASON } from '../../../contract/states/run-state';
import type { StartBy } from '../../../core/errors/pipeline-result';
import { SwarmloopError } from '../../../core/errors/swarmloop-error';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunEntity } from '../../../history/entities';
import type { VisitStartEntity } from '../../../history/visits/visit-start.entity';
import type { Route } from '../../contract/step-contract';
import { ARTIFACTS } from '../../contract/artifacts';
import type { ChainQuestion } from '../subtasks/subtask-ops';
import { answerErrorsOf } from '../questions/stored-answer-errors';
import { answeredQuestions, OPEN_ITEM_KINDS } from '../questions/open-items';
import type { StartInputParts } from '../visits/visit-input';

/** The words a person reads when write tools are asked for outside a step's visit. */
export const WRITE_REFUSAL = "Code is written only in a step: write to the run's planner.";

/** What a refused start puts up the planners' chain, and the line the run page shows meanwhile. */
export interface ChainRefusal {
  message: string;
  /** The refusal line and the step's last words whole. */
  question: ChainQuestion;
  /** The level of the planner the question starts at: 0 for the machine, one above the planner that asked. */
  startLevel: number;
}

/** What the driver records of a start that was admitted. */
export interface AdmittedStart {
  /** The step runs an agent: its start is recorded and compared with the visits before it. */
  agent: boolean;
  /** The digest of the input the start runs on; null when the step is no agent or the input cannot be read. */
  digest: string | null;
  /** The start runs again a visit of the step that did not finish. */
  rerunUnfinished: boolean;
  /** The code of the run's stored reason when the start was made. */
  reason: string | null;
}

/** What the door says of a hop's start: it may go on, a limit or a stop holds it back, or the step already had this input. */
export type Admission =
  | { kind: 'admitted'; start: AdmittedStart }
  | { kind: 'blocked'; message: string }
  | ({ kind: 'refused' } & ChainRefusal);

/** A start that is not a step's visit: a planner turn, a reviewer, a chat. */
export interface OutsideStart {
  /** The name the start is recorded and compared under. */
  step: string;
  by: StartBy;
  /** The level of the planner that asks. Set only with `by: 'planner'`. */
  level?: number | null;
  /** The level of the planner this start runs, when it starts a planner: a refusal is never asked of it again. */
  plannerLevel?: number;
  input: StartInputParts;
  /** Called with the start's id before the launch, so a caller that stores the visit can link it with `linkVisit`. */
  admitted?: (startId: string) => void | Promise<void>;
  /** The round this start belongs to was admitted whole by `admitRound`: the spend limit is not asked again. */
  round?: boolean;
}

/** What the door says when it does not start an agent: write tools outside a step, a limit, or the same input again. */
export class StartRefused extends SwarmloopError {
  /** The code the run waits or is blocked with: a limit's error code, or the same-input reason. Null for write tools. */
  readonly reasonCode: typeof ERROR_CODES.SPEND_LIMIT | typeof REASON.sameInput | null;
  readonly question?: ChainQuestion;
  readonly startLevel?: number;

  private constructor(
    readonly kind: 'write' | 'limit' | 'same-input',
    message: string,
    reasonCode: StartRefused['reasonCode'],
    again?: ChainRefusal,
  ) {
    super(message, {
      code: reasonCode === ERROR_CODES.SPEND_LIMIT ? ERROR_CODES.SPEND_LIMIT : undefined,
      category: 'user',
    });
    this.name = 'StartRefused';
    this.reasonCode = reasonCode;
    this.question = again?.question;
    this.startLevel = again?.startLevel;
  }

  static write(): StartRefused {
    return new StartRefused('write', WRITE_REFUSAL, null);
  }

  static limit(message: string): StartRefused {
    return new StartRefused('limit', message, ERROR_CODES.SPEND_LIMIT);
  }

  static sameInput(refusal: ChainRefusal): StartRefused {
    return new StartRefused('same-input', refusal.message, REASON.sameInput, refusal);
  }
}

/** The route a step takes when the door refused its start. Write tools are no step's route: the caller's code is wrong. */
export function refusedRoute(error: StartRefused): Route {
  if (error.kind === 'limit') return { to: 'wait', code: ERROR_CODES.SPEND_LIMIT, reason: error.message };
  if (error.kind === 'same-input') return { to: 'wait', code: REASON.sameInput, reason: error.message };
  throw error;
}

/**
 * True when the person answered every open question of the run after the step's last start: those answers are input
 * the step has not read, so a machine's start on the same input goes on. A start with no new answer is refused. The
 * documents are read only for a start the check would refuse; the starts are the ones the door already read.
 */
export async function answeredSinceStart(
  documents: DocumentRepository,
  run: RunEntity,
  step: string,
  starts: VisitStartEntity[],
): Promise<boolean> {
  const open = await documents.latestDocuments([run.id], OPEN_ITEM_KINDS);
  if (answeredQuestions(run, open) === null) return false;
  const last = starts.filter((start) => start.step === step).at(-1);
  const answers = open.find((document) => document.kind === ARTIFACTS.answers.kind);
  return (answers?.createdAt ?? '') > (last?.createdAt ?? '');
}

/**
 * The visits, the last visit of the step with the errors its answer was refused for: the one visit the same-input
 * check and its refusal read the errors of, so no other visit's document is read.
 */
export async function statsWithErrors<Stat extends { id: number; step: string }>(
  documents: DocumentRepository,
  runId: number,
  step: string,
  stats: Stat[],
): Promise<(Stat & { answerErrors?: string[] })[]> {
  const last = stats.filter((stat) => stat.step === step).at(-1);
  if (!last) return stats;
  const errors = await answerErrorsOf({ documents }, runId, [last.id]);
  return stats.map((stat) => (stat.id === last.id ? { ...stat, answerErrors: errors.get(last.id) } : stat));
}
