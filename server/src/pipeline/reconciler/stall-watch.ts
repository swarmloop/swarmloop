import { Injectable } from '@nestjs/common';
import { Clock } from '../../core/clock';
import type { StateReason } from '../../contract/states/run-state';
import { CommandRepository } from '../../history/commands/command.repository';
import type { RunEntity } from '../../history/entities';
import { EventRepository } from '../../history/documents/event.repository';
import { STALL_COUNTER } from '../../history/visits/loop-detail';
import { RunRepository } from '../../history/runs/run.repository';
import { writeRunState } from '../../history/run-state';
import { VisitRepository } from '../../history/visits/visit.repository';
import { ContainerGate } from '../../sandbox/containers/container-gate';
import { stallDecision, type StallDecision } from './stall-decision';

type Try = Extract<StallDecision, { kind: 'try' }>;

/** Finds the runs that stopped moving with no reason, and writes what became of them. It sends no command itself. */
@Injectable()
export class StallWatch {
  constructor(
    private readonly runs: RunRepository,
    private readonly visits: VisitRepository,
    private readonly commands: CommandRepository,
    private readonly events: EventRepository,
    private readonly gate: ContainerGate,
    private readonly clock: Clock,
  ) {}

  /** The runs to act on now. Nothing while the server is paused, so a rebuild never cuts a run just resumed. */
  async decisions(claimed: (key: string) => boolean): Promise<{ run: RunEntity; decision: StallDecision }[]> {
    if (this.gate.paused()) return [];
    const listed = (await this.runs.listRuns({ state: 'waiting' })).filter(
      (run) => run.stateReason === null && !claimed(run.key),
    );
    const commands = await this.commands.listForRuns(listed.map((run) => run.id));
    const idle = listed.filter(
      (run) => !(commands.get(run.id) ?? []).some((command) => ['accepted', 'executing'].includes(command.state)),
    );
    const visits = await this.visits.statsOfRuns(idle.map((run) => run.id));
    const due: { run: RunEntity; decision: StallDecision }[] = [];
    for (const run of idle) {
      const decision = stallDecision({
        now: this.clock.now(),
        key: run.key,
        currentStep: run.currentStep,
        visits: visits.get(run.id) ?? [],
        commands: commands.get(run.id) ?? [],
      });
      if (decision) due.push({ run, decision });
    }
    return due;
  }

  /** The run goes to its owner with `reason`, unless it moved since it was read. */
  async askPerson(seen: RunEntity, reason: StateReason): Promise<void> {
    const run = await this.runs.findRun(seen.key);
    if (run?.state !== 'waiting' || run.stateReason !== null) return;
    if ((await this.commands.pending(run.id)).length > 0) return;
    await this.runs.change(seen.key, (row) => {
      if (row.state !== 'waiting' || row.stateReason !== null) return;
      writeRunState(row, { status: 'waiting', ownerPid: null, reason, at: this.clock.iso() });
    });
  }

  /** One line in the run's events for the try the server just sent. */
  noteTry(run: RunEntity, decision: Try): Promise<void> {
    return this.events.recordLoop(run, STALL_COUNTER, decision.tryNumber, decision.line);
  }
}
