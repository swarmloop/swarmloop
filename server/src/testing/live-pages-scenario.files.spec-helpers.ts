import type { Socket } from 'socket.io-client';
import type { FlowView, StepView } from '../contract/api';
import type { BacklogFiguresView } from '../contract/backlog/figures';
import type { CommandView } from '../contract/commands/command';
import type { RawLogEvent, RawLogPage } from '../contract/readable-log/raw-page';
import type { StepEvent, StepEventPage } from '../contract/steps/step-events';
import type { ListPart, ViewPart } from '../contract/views/live';
import { applyListPart, applyViewPart } from '../contract/views/live-parts';
import type { ReadinessItem, ReadinessPart, ReadinessView } from '../contract/views/readiness';
import type { RunsQuery } from '../contract/views/run-list';
import { HeldList, HeldRunPage, pass, watch, type RunsEntry } from './live-clients.spec-helpers';
import { RouteReads } from './route-reads.spec-helpers';
import { TZ } from './shown-views.spec-helpers';
import type { TestApp } from './test-app';

/** Everything the client holds of its pages, of the shape each route answers. */
export interface HeldViews {
  flow: FlowView | null;
  step: StepView | null;
  events: StepEvent[] | null;
  transcript: RawLogEvent[] | null;
  filtered: string[];
  left: string[];
  figures: BacklogFiguresView | null;
  readiness: ReadinessView | null;
  commands: Record<string, CommandView>;
}

/**
 * One dashboard with a run page open, its open step with the transcript of an attempt, a filtered Runs page, the left
 * list, the backlogs' figures, the readiness line and a command. Each view is read once as a page reads it on opening;
 * then every part the server sends is applied with the functions of live-parts.ts.
 */
export class WatchedPages {
  private readonly run: HeldRunPage;
  private readonly routes: RouteReads;
  private readonly filtered: HeldList;
  private readonly left: HeldList;
  private step: StepView | null = null;
  private events: StepEvent[] | null = null;
  private transcript: RawLogEvent[] | null = null;
  private figures: BacklogFiguresView | null = null;
  private readiness: ReadinessView | null = null;
  private readonly commands: Record<string, CommandView> = {};
  private socket!: Socket;

  constructor(
    private readonly app: TestApp,
    private readonly key: string,
    private readonly stepName: string,
    private readonly attempt: string,
    filter: { part: RunsQuery['part']; q: string },
  ) {
    this.run = new HeldRunPage(app, key);
    this.routes = new RouteReads(app);
    this.filtered = new HeldList(app, filter.part, filter.q);
    this.left = new HeldList(app, 'active', '');
  }

  /** Reads each route once and watches the run, its step, its transcript, both run lists, the figures and the readiness. */
  async open(sockets: Socket[]): Promise<void> {
    this.socket = await this.run.open(sockets);
    this.run.flow = await this.run.read();
    this.listen(this.socket);
    await Promise.all([this.filtered.reload(), this.left.reload()]);
    this.events = (await this.routes.json<StepEventPage>(this.eventsPath())).events;
    this.socket.emit('runs', [...this.filtered.views(), ...this.left.views()]);
    const step = (await watch(this.socket, 'step', [{ key: this.key, step: this.stepName }])) as {
      part: ViewPart<StepView>;
    };
    this.step = applyViewPart(null, step.part);
    const transcript = (await watch(this.socket, 'transcript', this.transcriptQuery())) as {
      part: ListPart<RawLogEvent>;
    };
    this.transcript = applyListPart(null, transcript.part, (item) => String(item.event.seq));
    const figures = (await watch(this.socket, 'figures', { tz: TZ })) as { part: ViewPart<BacklogFiguresView> };
    this.figures = applyViewPart(null, figures.part);
    const readiness = (await watch(this.socket, 'readiness', {})) as { part: ReadinessPart };
    this.readiness = this.readinessAfter(null, readiness.part);
    await pass();
  }

  /** The socket of the dashboard. */
  get connection(): Socket {
    return this.socket;
  }

  /** What the dashboard holds now. */
  held(): HeldViews {
    return {
      flow: this.run.flow,
      step: this.step,
      events: this.events,
      transcript: this.transcript,
      filtered: this.filtered.keys(),
      left: this.left.keys(),
      figures: this.figures,
      readiness: this.readiness,
      commands: { ...this.commands },
    };
  }

  /** What a reload of each route shows. */
  async shown(): Promise<HeldViews> {
    const fresh = {
      filtered: new HeldList(this.app, this.filtered.part, this.filtered.q),
      left: new HeldList(this.app, 'active', ''),
    };
    await Promise.all([fresh.filtered.reload(), fresh.left.reload()]);
    const commands: Record<string, CommandView> = {};
    for (const id of Object.keys(this.commands)) commands[id] = await this.routes.json<CommandView>(`/commands/${id}`);
    return {
      flow: await this.run.read(),
      step: await this.run.readStep<StepView>(this.stepName),
      events: (await this.routes.json<StepEventPage>(this.eventsPath())).events,
      transcript: (await this.routes.json<RawLogPage>(this.transcriptPath())).events,
      filtered: fresh.filtered.keys(),
      left: fresh.left.keys(),
      figures: await this.routes.json<BacklogFiguresView>(`/backlog-figures?tz=${TZ}`),
      readiness: await this.routes.json<ReadinessView>('/readiness'),
      commands,
    };
  }

  private eventsPath(): string {
    return `/runs/${this.key}/events?step=${this.stepName}`;
  }

  private transcriptQuery() {
    return { key: this.key, step: this.stepName, attempt: this.attempt };
  }

  private transcriptPath(): string {
    return `/runs/${this.key}/steps/${this.stepName}/transcript?attempt=${this.attempt}`;
  }

  private listen(socket: Socket): void {
    socket.on('runs', (entry: RunsEntry) => {
      this.filtered.onRuns(entry);
      this.left.onRuns(entry);
    });
    socket.on('step', (entry: { key: string; step: string; part: ViewPart<StepView> }) => {
      if (entry.key === this.key && entry.step === this.stepName) {
        this.step = applyViewPart(this.step, entry.part) ?? this.step;
      }
    });
    socket.on('events', (entry: { key: string; step: string; part: ListPart<StepEvent> }) => {
      if (entry.key === this.key && entry.step === this.stepName) {
        this.events = applyListPart(this.events, entry.part, (event) => String(event.seq)) ?? this.events;
      }
    });
    socket.on('transcript', (entry: { key: string; step: string; attempt: string; part: ListPart<RawLogEvent> }) => {
      if (entry.key === this.key && entry.step === this.stepName && entry.attempt === this.attempt) {
        this.transcript =
          applyListPart(this.transcript, entry.part, (item) => String(item.event.seq)) ?? this.transcript;
      }
    });
    socket.on('figures', (entry: { tz: number; part: ViewPart<BacklogFiguresView> }) => {
      if (entry.tz === TZ && this.figures) this.figures = applyViewPart(this.figures, entry.part) ?? this.figures;
    });
    socket.on('readiness', (entry: { part: ReadinessPart }) => {
      if (this.readiness) this.readiness = this.readinessAfter(this.readiness, entry.part);
    });
    socket.on('command', (entry: { commandId: string; part: ViewPart<CommandView> }) => {
      const held = this.commands[entry.commandId] ?? null;
      this.commands[entry.commandId] = applyViewPart(held, entry.part) ?? held;
    });
  }

  /** The readiness report after a part: the items it names laid over the held ones, and its time. */
  private readinessAfter(held: ReadinessView | null, part: ReadinessPart): ReadinessView | null {
    const items = part.items
      ? applyListPart<ReadinessItem>(held?.items ?? null, part.items, (item) => item.id)
      : (held?.items ?? null);
    return items && { items, checkedAt: part.checkedAt };
  }
}
