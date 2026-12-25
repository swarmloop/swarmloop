import { Injectable, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, FindOptionsWhere, In, LessThan, MoreThan, Repository } from 'typeorm';
import { AppConfig } from '../../config/env/env';
import type { RawLogEvent, RawLogPage } from '../../contract/readable-log/raw-page';
import type { StepEvent, StepEventDraft, StepEventKind, StepEventPage } from '../../contract/steps/step-events';
import { Clock } from '../../core/clock';
import { KeyedQueue } from '../../core/runtime/keyed-queue';
import { redact } from '../../config/env/redact';
import { LiveHub } from '../../live/live.hub';
import { RunEntity, StepEventEntity } from '../entities';
import { rows, write } from '../database/raw-query';
import { jsonText } from '../database/sql-dialect';
import { transaction } from '../database/transaction';
import { openCommand, slowestCommand } from './command-spans';
import { StepEventOutputEntity } from './step-event-output.entity';

/** The output of the tool call that is the event at `index` of a batch. */
interface StepEventOutput {
  index: number;
  text: string;
}

/** Whether an attempt's agent has not launched, is running, or has ended. */
export type LaunchState = 'none' | 'launched' | 'ended';

const AGENT_KINDS = ['agent.message', 'agent.tool', 'agent.block', 'agent.relaunched'];
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;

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

function toEvent(
  row: Pick<StepEventEntity, 'payload' | 'runId' | 'attemptId' | 'step' | 'seq' | 'kind' | 'occurredAt'>,
): StepEvent {
  return {
    ...(JSON.parse(row.payload) as object),
    runId: row.runId,
    attemptId: row.attemptId,
    step: row.step,
    seq: row.seq,
    kind: row.kind,
    occurredAt: row.occurredAt,
  } as StepEvent;
}

/** An event of a command that ran in the wait before an attempt, with the wait it belongs to and when the attempt began. */
interface WaitedEventRow {
  idx: number | string;
  started_at: string;
  payload: string;
  run_id: number | string;
  attempt_id: string;
  step: string;
  seq: number | string;
  kind: string;
  occurred_at: string;
}

/** The durable events of the steps of a run. */
@Injectable()
export class StepEventLog {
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
    @InjectRepository(StepEventEntity) private readonly events: Repository<StepEventEntity>,
    @InjectRepository(RunEntity) private readonly runs: Repository<RunEntity>,
    @Optional() private readonly live?: LiveHub,
  ) {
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
   * statement that inserts it: the run's highest `seq` plus one. The writes of one run go one after another, in
   * call order, so `seq` follows the order of recording and two statements never take the same `seq`. Each event is
   * one atomic statement, and an output is one insert keyed by the id that statement returns. A batch holds the
   * events of one run.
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

  /** Inserts the events one after another with their outputs; gives the events as stored, each with its `seq`. */
  private async store(
    manager: EntityManager,
    events: StepEventDraft[],
    outputOf: Map<number, string>,
  ): Promise<StepEvent[]> {
    const recordedAt = this.clock.iso();
    const stored: StepEvent[] = [];
    for (const [index, { runId, attemptId, step, kind, occurredAt, ...rest }] of events.entries()) {
      const payload = JSON.stringify(redactStrings(rest));
      const [inserted] = await rows<{ id: number; seq: number }>(
        manager,
        `INSERT INTO step_events (run_id, attempt_id, step, seq, kind, payload, occurred_at, recorded_at)
         SELECT CAST(:runId AS bigint), CAST(:attemptId AS varchar), CAST(:step AS varchar), COALESCE(MAX(seq), 0) + 1,
                CAST(:kind AS varchar), CAST(:payload AS text), CAST(:occurredAt AS varchar), CAST(:recordedAt AS varchar)
         FROM step_events WHERE run_id = :runId RETURNING id, seq`,
        { runId, attemptId, step, kind, payload, occurredAt, recordedAt },
      );
      stored.push(toEvent({ runId, attemptId, step, seq: inserted.seq, kind, payload, occurredAt }));
      const output = outputOf.get(index);
      if (output !== undefined) {
        await manager.insert(StepEventOutputEntity, { eventId: inserted.id, text: redact(output) });
      }
    }
    return stored;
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

  /** The last `seq` of a run, or 0 when it has no events. */
  async lastSeq(runId: number): Promise<number> {
    const last = await this.events.findOne({ where: { runId }, order: { seq: 'DESC' } });
    return last?.seq ?? 0;
  }

  /** The last event an attempt recorded, or null when it recorded none. */
  async lastOfAttempt(runId: number, attemptId: string): Promise<StepEvent | null> {
    const last = await this.events.findOne({ where: { runId, attemptId }, order: { seq: 'DESC' } });
    return last ? toEvent(last) : null;
  }

  /** The newest end of an attempt of `step`, finished or interrupted, or null when none ended. */
  async lastEnd(
    runId: number,
    step: string,
  ): Promise<Extract<StepEvent, { kind: 'attempt.finished' | 'attempt.interrupted' }> | null> {
    const kind = In<StepEventKind>(['attempt.finished', 'attempt.interrupted']);
    const last = await this.events.findOne({ where: { runId, step, kind }, order: { seq: 'DESC' } });
    return last ? (toEvent(last) as Extract<StepEvent, { kind: 'attempt.finished' | 'attempt.interrupted' }>) : null;
  }

  /** Events after `after`, oldest first. `next` is set when the page is full. */
  async page(runId: number, query: { step?: string; after?: number; limit?: number }): Promise<StepEventPage> {
    const limit = Math.min(Math.max(query.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
    const where: FindOptionsWhere<StepEventEntity> = { runId, seq: MoreThan(query.after ?? 0) };
    if (query.step !== undefined) {
      where.step = query.step;
    }
    const rows = await this.events.find({ where, order: { seq: 'ASC' }, take: limit });
    const events = rows.map(toEvent);
    return { events, next: events.length === limit ? events[events.length - 1].seq : null };
  }

  private async ofKind<K extends StepEventKind>(runId: number, kind: K): Promise<Extract<StepEvent, { kind: K }>[]> {
    const rows = await this.events.find({ where: { runId, kind }, order: { seq: 'ASC' } });
    return rows.map(toEvent) as Extract<StepEvent, { kind: K }>[];
  }

  /** Whether `step` has already recorded that it took this handoff. */
  async hasReceived(runId: number, step: string, handoffId: number): Promise<boolean> {
    const received = await this.ofKind(runId, 'handoff.received');
    return received.some((event) => event.step === step && event.handoffId === handoffId);
  }

  /** The ids of the issues `step` opened that no `issue.resolved` has closed. */
  async openIssues(runId: number, step: string): Promise<string[]> {
    const resolved = new Set((await this.ofKind(runId, 'issue.resolved')).map((event) => event.issueId));
    const opened = (await this.ofKind(runId, 'issue.opened')).filter((event) => event.step === step);
    return [...new Set(opened.map((event) => event.issueId))].filter((id) => !resolved.has(id));
  }

  /** The agent events of an attempt with their outputs, as a query the caller bounds by `seq` and orders. */
  private rawQuery(runId: number, step: string, attemptId: string) {
    return this.events
      .createQueryBuilder('event')
      .leftJoinAndMapOne('event.out', StepEventOutputEntity, 'output', 'output.eventId = event.id')
      .where('event.runId = :runId AND event.step = :step AND event.attemptId = :attemptId', { runId, step, attemptId })
      .andWhere('event.kind IN (:...kinds)', { kinds: AGENT_KINDS });
  }

  private rawEvents(rows: Array<StepEventEntity & { out?: StepEventOutputEntity }>): RawLogEvent[] {
    return rows.map((row) => ({ event: toEvent(row), output: row.out ? redact(row.out.text) : null }));
  }

  /** The newest `limit` agent events of an attempt below `before`, oldest first, each with its output, redacted. */
  async rawPage(runId: number, step: string, attemptId: string, before?: number, limit?: number): Promise<RawLogPage> {
    const size = Math.min(Math.max(limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
    const query = this.rawQuery(runId, step, attemptId).orderBy('event.seq', 'DESC').take(size);
    if (before !== undefined) {
      query.andWhere('event.seq < :before', { before });
    }
    const events = this.rawEvents((await query.getMany()).reverse());
    const lowest = events.length > 0 ? events[0].event.seq : null;
    return {
      events,
      before: lowest !== null && (await this.hasAgentEventBelow(runId, step, attemptId, lowest)) ? lowest : null,
    };
  }

  /** The agent events of an attempt after `after`, oldest first, at most `limit`, each with its output, redacted: what a page that holds up to `after` reads next. */
  async rawAfter(
    runId: number,
    step: string,
    attemptId: string,
    after: number,
    limit?: number,
  ): Promise<RawLogEvent[]> {
    const size = Math.min(Math.max(limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
    const rows = await this.rawQuery(runId, step, attemptId)
      .andWhere('event.seq > :after', { after })
      .orderBy('event.seq', 'ASC')
      .take(size)
      .getMany();
    return this.rawEvents(rows);
  }

  private async hasAgentEventBelow(runId: number, step: string, attemptId: string, seq: number): Promise<boolean> {
    return this.events.exists({
      where: { runId, step, attemptId, kind: In(AGENT_KINDS as StepEventKind[]), seq: LessThan(seq) },
    });
  }

  /** The texts of the messages an attempt's agent said, in order, redacted. */
  async agentText(runId: number, step: string, attemptId: string): Promise<string[]> {
    const rows = await this.events.find({
      where: { runId, step, attemptId, kind: 'agent.message' },
      order: { seq: 'ASC' },
    });
    return rows.map((row) => redact((toEvent(row) as Extract<StepEvent, { kind: 'agent.message' }>).text));
  }

  /**
   * The texts of the messages the agent said in each of `attemptIds` of a step, in order, redacted, in one statement;
   * an attempt that said nothing is absent, and no ids read nothing.
   */
  async agentTextsOf(runId: number, step: string, attemptIds: readonly string[]): Promise<Map<string, string[]>> {
    const texts = new Map<string, string[]>();
    if (attemptIds.length === 0) {
      return texts;
    }
    const found = await this.events.find({
      where: { runId, step, attemptId: In([...attemptIds]), kind: 'agent.message' },
      order: { seq: 'ASC' },
    });
    for (const row of found) {
      const said = redact((toEvent(row) as Extract<StepEvent, { kind: 'agent.message' }>).text);
      texts.set(row.attemptId, [...(texts.get(row.attemptId) ?? []), said]);
    }
    return texts;
  }

  /** Whether an attempt stored a final result block. */
  async hasResult(runId: number, step: string, attemptId: string): Promise<boolean> {
    const found = await rows(
      this.events.manager,
      `SELECT 1 FROM step_events WHERE run_id = :runId AND step = :step AND attempt_id = :attemptId AND kind = 'agent.block'
       AND ${jsonText('payload', 'block')} = 'result' LIMIT 1`,
      { runId, step, attemptId },
    );
    return found.length > 0;
  }

  /**
   * Where an attempt's agent launch stands: 'none' before any `agent.launched` event, 'launched' while the last launch
   * or relaunch has no status block after it, and 'ended' once its process end line is stored. One query.
   */
  async launchState(runId: number, step: string, attemptId: string): Promise<LaunchState> {
    const [row] = await rows<{ launched: number | null; ended: number | null }>(
      this.events.manager,
      `SELECT MAX(CASE WHEN kind IN ('agent.launched', 'agent.relaunched') THEN seq END) AS launched,
              MAX(CASE WHEN kind = 'agent.block' AND ${jsonText('payload', 'block')} = 'status' THEN seq END) AS ended
       FROM step_events WHERE run_id = :runId AND step = :step AND attempt_id = :attemptId`,
      { runId, step, attemptId },
    );
    if (row.launched === null) {
      return 'none';
    }
    return row.ended !== null && row.ended > row.launched ? 'ended' : 'launched';
  }

  /** Which of `steps` have an `agent.launched` or `agent.relaunched` event in one of `attemptIds`. One query; an empty list reads nothing. */
  async launchedSteps(runId: number, steps: readonly string[], attemptIds: readonly string[]): Promise<Set<string>> {
    if (steps.length === 0 || attemptIds.length === 0) {
      return new Set();
    }
    const found = await rows<{ step: string }>(
      this.events.manager,
      `SELECT DISTINCT step FROM step_events WHERE run_id = :runId AND step IN (:...steps)
       AND attempt_id IN (:...attemptIds) AND kind IN ('agent.launched', 'agent.relaunched')`,
      { runId, steps, attemptIds },
    );
    return new Set(found.map((row) => row.step));
  }

  /** The command an attempt runs now: its latest `command.started` with no `command.finished`, and when it started. */
  async openCommand(
    runId: number,
    step: string,
    attemptId: string,
  ): Promise<{ command: string; since: string } | null> {
    const [open] = await rows<Pick<StepEventEntity, 'payload' | 'occurredAt'> & { occurred_at: string }>(
      this.events.manager,
      `SELECT s.payload AS payload, s.occurred_at AS occurred_at FROM step_events s
       WHERE s.run_id = :runId AND s.step = :step AND s.attempt_id = :attemptId AND s.kind = 'command.started'
       AND NOT EXISTS (
         SELECT 1 FROM step_events f WHERE f.run_id = s.run_id AND f.attempt_id = s.attempt_id AND f.kind = 'command.finished'
         AND ${jsonText('f.payload', 'spanId')} = ${jsonText('s.payload', 'spanId')})
       ORDER BY s.seq DESC LIMIT 1`,
      { runId, step, attemptId },
    );
    return open ? openCommand({ payload: open.payload, occurredAt: open.occurred_at }) : null;
  }

  /** When an attempt's first event, `attempt.started`, was stored; null before it. */
  async startedAt(runId: number, attemptId: string): Promise<string | null> {
    const first = await this.events.findOne({
      where: { runId, attemptId, kind: 'attempt.started' },
      order: { seq: 'ASC' },
    });
    return first?.occurredAt ?? null;
  }

  /**
   * For each wait, the server command that took longest in the `waitedMs` before the attempt's first event: what the run
   * waited for between two steps. The answers come in the order of the waits, from one statement over the run's
   * commands; null when the attempt has no first event or no command ended in that window. No waits read nothing.
   */
  async slowestBefore(
    runId: number,
    waits: readonly { attemptId: string; waitedMs: number }[],
  ): Promise<({ command: string; ms: number } | null)[]> {
    if (waits.length === 0) {
      return [];
    }
    const found = await rows<WaitedEventRow>(
      this.events.manager,
      `SELECT w.idx AS idx, s.occurred_at AS started_at, e.payload AS payload, e.run_id AS run_id, e.attempt_id AS attempt_id,
              e.step AS step, e.seq AS seq, e.kind AS kind, e.occurred_at AS occurred_at
       FROM jsonb_to_recordset(CAST(:waits AS jsonb)) AS w(idx integer, attempt_id text, waited_ms double precision)
       CROSS JOIN LATERAL (
         SELECT a.occurred_at FROM step_events a
         WHERE a.run_id = :runId AND a.attempt_id = w.attempt_id AND a.kind = 'attempt.started'
         ORDER BY a.seq LIMIT 1) AS s
       JOIN step_events e ON e.run_id = :runId AND e.kind IN ('command.started', 'command.finished')
         AND CAST(e.occurred_at AS timestamptz) BETWEEN CAST(s.occurred_at AS timestamptz) - w.waited_ms * interval '1 millisecond'
           AND CAST(s.occurred_at AS timestamptz)
       ORDER BY w.idx, e.seq`,
      {
        runId,
        waits: JSON.stringify(
          waits.map(({ attemptId, waitedMs }, idx) => ({ idx, attempt_id: attemptId, waited_ms: waitedMs })),
        ),
      },
    );
    return waits.map(({ waitedMs }, idx) => {
      const own = found.filter((row) => Number(row.idx) === idx);
      if (own.length === 0) {
        return null;
      }
      const to = Date.parse(own[0].started_at);
      const events = own.map((row) =>
        toEvent({
          payload: row.payload,
          runId: Number(row.run_id),
          attemptId: row.attempt_id,
          step: row.step,
          seq: Number(row.seq),
          kind: row.kind,
          occurredAt: row.occurred_at,
        }),
      );
      return slowestCommand(events, to - waitedMs, to);
    });
  }
}
