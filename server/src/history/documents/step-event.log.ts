import { Injectable, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { AppConfig } from '../../config/env/env';
import type { StepEvent, StepEventDraft } from '../../contract/steps/step-events';
import { Clock } from '../../core/clock';
import { KeyedQueue } from '../../core/runtime/concurrency/keyed-queue';
import { redact } from '../../config/env/redact';
import { LiveHub } from '../../live/live.hub';
import { RunEntity, StepEventEntity } from '../entities';
import { postgresText } from '../database/postgres-text';
import { rows, write } from '../database/raw-query';
import { transaction } from '../database/transaction';
import { StepEventOutputEntity } from './step-event-output.entity';
import { StepEventReads, toEvent } from './step-event-reads';

/** The output of the tool call that is the event at `index` of a batch. */
interface StepEventOutput {
  index: number;
  text: string;
}

/** Every string of a value, masked. The JSON is not masked as text: a pattern that runs to the end of a line would cut its quotes. */
function redactStrings(value: unknown): unknown {
  if (typeof value === 'string') {
    return redact(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactStrings(item));
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactStrings(item)]));
  }
  return value;
}

/** The durable events of the steps of a run. */
@Injectable()
export class StepEventLog extends StepEventReads {
  /** The writes of one run's events go one after another, so two of them never read the same highest `seq`. */
  private readonly writes = new KeyedQueue<number>({ owner: 'StepEventLog' });
  /** The key of each run this log has told of, by run id, until the run is removed. */
  private readonly keys = new Map<number, string>();
  /** How many runs were removed so far: a key read that a removal overtook is not held. */
  private removals = 0;
  private readonly stopLive: (() => void) | undefined;

  constructor(
    private readonly clock: Clock,
    private readonly config: AppConfig,
    @InjectRepository(StepEventEntity) events: Repository<StepEventEntity>,
    @InjectRepository(RunEntity) private readonly runs: Repository<RunEntity>,
    @Optional() private readonly live?: LiveHub,
  ) {
    super(events);
    this.stopLive = this.live?.onChanged((change) => {
      if (change.kind === 'removed') {
        this.forget(change.key);
      }
    });
  }

  /** The hub's listener stops, the queued writes end before the database closes, and a later write is refused. */
  async onModuleDestroy(): Promise<void> {
    this.stopLive?.();
    await this.writes.close();
  }

  /**
   * Stores events, and the output of the tool calls among them. The log gives each event its `seq` in the
   * statement that inserts it: the run's highest `seq` plus the event's place in the batch. The writes of one run go
   * one after another, in call order, so `seq` follows the order of recording and two statements never take the same
   * `seq`. The events are one atomic statement, and the outputs one insert keyed by the ids that statement returns. A
   * batch holds the events of one run.
   * An output names its event by its position in `events`; it is kept in its own table, never in the payload.
   * The stored events go out through the live hub after the write, with their `seq`.
   */
  async append(events: StepEventDraft[], outputs: StepEventOutput[] = []): Promise<void> {
    if (events.length === 0) {
      return;
    }
    const outputOf = new Map(outputs.map(({ index, text }) => [index, text]));
    const stored = await this.writes.run(events[0].runId, () => this.store(this.events.manager, events, outputOf));
    await this.notify(events[0].runId, stored);
  }

  /**
   * Replaces the agent messages, tool calls and blocks an attempt has with `events` and their outputs, in one
   * transaction: the old events and their outputs go, the new ones come, or nothing changes. For the upgrade, which
   * runs before any other writer; the events of other kinds and of other attempts stay. Nothing is pushed.
   */
  async replaceAgentEvents(
    runId: number,
    step: string,
    attemptId: string,
    events: StepEventDraft[],
    outputs: StepEventOutput[] = [],
  ): Promise<void> {
    const outputOf = new Map(outputs.map(({ index, text }) => [index, text]));
    await this.writes.run(runId, () =>
      transaction(this.events.manager.connection, async (manager) => {
        const old = `SELECT id FROM step_events WHERE run_id = :runId AND step = :step AND attempt_id = :attemptId AND kind IN ('agent.message', 'agent.tool', 'agent.block')`;
        const params = { runId, step, attemptId };
        await write(manager, `DELETE FROM step_event_outputs WHERE event_id IN (${old})`, params);
        await write(manager, `DELETE FROM step_events WHERE id IN (${old})`, params);
        await this.store(manager, events, outputOf);
      }),
    );
  }

  /**
   * Inserts the events of one run with one statement, and their outputs with one more; gives the events as stored, each
   * with its `seq`: the run's highest `seq` plus the event's place in the batch. A payload's text is cleaned of NUL on
   * its own: it is JSON inside the JSON parameter, where its escape of NUL is no longer one.
   */
  private async store(
    manager: EntityManager,
    events: StepEventDraft[],
    outputOf: Map<number, string>,
  ): Promise<StepEvent[]> {
    if (events.length === 0) {
      return [];
    }
    const drafts = events.map(({ runId, attemptId, step, kind, occurredAt, ...rest }) => ({
      runId,
      attemptId,
      step,
      kind,
      occurredAt,
      payload: postgresText(JSON.stringify(redactStrings(rest))),
    }));
    const inserted = await rows<{ id: number; seq: number }>(
      manager,
      `INSERT INTO step_events (run_id, attempt_id, step, seq, kind, payload, occurred_at, recorded_at)
       SELECT CAST(:runId AS bigint), e.item ->> 'attemptId', e.item ->> 'step', highest.seq + e.place,
              e.item ->> 'kind', e.item ->> 'payload', e.item ->> 'occurredAt', CAST(:recordedAt AS varchar)
       FROM jsonb_array_elements(CAST(:events AS jsonb)) WITH ORDINALITY AS e(item, place)
       CROSS JOIN (SELECT COALESCE(MAX(seq), 0) AS seq FROM step_events WHERE run_id = :runId) AS highest
       RETURNING id, seq`,
      { runId: events[0].runId, recordedAt: this.clock.iso(), events: JSON.stringify(drafts) },
    );
    const placed = [...inserted].sort((left, right) => left.seq - right.seq);
    const withOutput = [...outputOf].map(([index, text]) => ({ eventId: placed[index].id, text: redact(text) }));
    if (withOutput.length > 0) {
      await manager.insert(StepEventOutputEntity, withOutput);
    }
    return drafts.map((draft, index) => toEvent({ ...draft, seq: placed[index].seq }));
  }

  /** Tells the live hub which events were stored, with the `seq` each was stored under. The run key is found from the run id; a run without a row is not announced. */
  private async notify(runId: number, events: StepEvent[]): Promise<void> {
    if (!this.live) {
      return;
    }
    try {
      const key = await this.keyOf(runId);
      if (key !== undefined) {
        this.live.appended({ key, events });
      }
    } catch {
      // The events are stored; a failed lookup only skips the push.
    }
  }

  /** The key of a run: the one held, else the one read from the row's key column and held. A run without a row has none and is not held. */
  private async keyOf(runId: number): Promise<string | undefined> {
    const held = this.keys.get(runId);
    if (held !== undefined) {
      return held;
    }
    const removals = this.removals;
    const run = await this.runs.findOne({ select: { id: true, key: true }, where: { id: runId } });
    if (run && removals === this.removals) {
      this.keys.set(runId, run.key);
    }
    return run?.key;
  }

  /** Drops the held id of a removed run. */
  private forget(key: string): void {
    this.removals += 1;
    for (const [runId, held] of this.keys) {
      if (held === key) {
        this.keys.delete(runId);
      }
    }
  }
}
