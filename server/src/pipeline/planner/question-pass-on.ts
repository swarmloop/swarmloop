import { ConflictException, Injectable } from '@nestjs/common';
import { heldByPlanner } from '../../contract/states/waits';
import { REASON } from '../../contract/reasons/reason-words';
import { Clock } from '../../core/clock';
import { DocumentRepository } from '../../history/documents/document.repository';
import { storedState, stateColumns } from '../../history/run-state';
import { RunRepository } from '../../history/runs/run.repository';
import { ARTIFACTS } from '../../steps/contract/artifacts';
import { markPassed } from '../../steps/shared/questions/epic-copies';
import { QuestionHolds, readPassedOn } from '../../steps/shared/questions/question-holds';
import { releaseAsked, releaseAsking } from './escalation';

/** Passes the questions of a backlog's run that its planner holds on to the person, each with the planner's line. */
@Injectable()
export class QuestionPassOn {
  constructor(
    private readonly documents: DocumentRepository,
    private readonly runs: RunRepository,
    private readonly holds: QuestionHolds,
    private readonly clock: Clock,
  ) {}

  /**
   * Passes the question named, or every question the planner holds on the run when none is named. A question already
   * passed on or answered is not held and is skipped, and so is a question the planner approves itself. The run then waits for the person. Returns the questions passed.
   */
  async pass(runKey: string, question: string | undefined, line: string): Promise<string[]> {
    const run = await this.runs.findRun(runKey);
    if (!run) return [];
    const held = (await this.holds.held(run)).filter(
      (item) => (question === undefined || item.id === question) && item.parts?.approval !== 'planner',
    );
    if (held.length === 0) return [];
    const passed = readPassedOn(await this.documents.latestBody(run.key, ARTIFACTS.passedOn.kind));
    const at = this.clock.iso();
    await this.documents.putDocument(
      run,
      ARTIFACTS.passedOn.kind,
      ARTIFACTS.passedOn.format([...passed, ...held.map((item) => ({ question: item.id, line, at }))]),
    );
    const parts = await this.runs.childRuns(run);
    // The parts whose copy was passed on record it and wait for the person now.
    await markPassed(
      this.documents,
      run,
      held.map((item) => item.id),
      parts,
    );
    await releaseAsked(this.runs, this.holds, run.key);
    await releaseAsking(this.runs, this.holds, run, parts);
    return held.map((item) => item.id);
  }

  /**
   * Passes a held stop on to the person: the run waits for the person with the planner's line as its reason, and the line
   * is recorded as passed on. The check that the run is still held by its planner and the write of its state are one
   * conditional write of the run, so a run that moved on since the planner read it is left alone. The stop is the run's
   * own, not a question, so no question matches the entry. Returns false when the run was left alone.
   */
  async passStop(runKey: string, line: string): Promise<boolean> {
    if (!(await this.runs.findRun(runKey))) return false;
    let held = false;
    const run = await this.runs.change(runKey, (row) => {
      const stored = storedState(row);
      held = heldByPlanner(stored.state, stored.reason);
      if (!held) return;
      const at = this.clock.iso();
      Object.assign(
        row,
        stateColumns(row, {
          status: 'waiting',
          reason: { code: REASON.passedOn, message: line },
          activeAttempt: null,
          at,
        }),
      );
    });
    if (!held) return false;
    const passed = readPassedOn(await this.documents.latestBody(run.key, ARTIFACTS.passedOn.kind));
    const entry = { question: `stop:${run.key}:${run.currentStep}`, line, at: this.clock.iso() };
    await this.documents.putDocument(run, ARTIFACTS.passedOn.kind, ARTIFACTS.passedOn.format([...passed, entry]));
    return true;
  }

  /**
   * The planner's action: passes the question named, or the run's held stop when no question is named, and refuses, as a
   * run command does, when neither is held.
   */
  async passOrRefuse(runKey: string, question: string | undefined, line: string): Promise<void> {
    if ((await this.pass(runKey, question, line)).length > 0) return;
    if (question === undefined && (await this.passStop(runKey, line))) return;
    throw new ConflictException(`${runKey} has no question that waits for the planner`);
  }
}
