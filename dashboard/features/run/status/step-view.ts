import { usageFromLog } from '@contract/readable-log/readable-log';
import { reviewChipStatus } from '@contract/readable-log/review';
import type { LiveUsage } from '@contract/views/live';
import { mergeSamples } from '@contract/views/live-parts';
import type { StepView } from '@contract/api';
import { eventMessages } from '@contract/readable-log/event-messages';
import type { StepEvent } from '@contract/steps/step-events';
import { stepState } from '@contract/states/step-state';
import { liveVisitKey } from '@contract/steps/visit-key';

/** The view of a step that has no stored visit yet: its log text, running until `ended` or until the log says it is done. */
export function fileView(step: string, body: string, ended = false): StepView {
  const done = reviewChipStatus(body) ?? (ended ? 'done' : null);
  return {
    step,
    checks: [],
    descriptor: { name: step, kind: 'agent' },
    eventsCursor: 0,
    filesRemoved: false,
    visits: [
      {
        id: -1,
        key: liveVisitKey(step, 1),
        attempt: 1,
        status: done ?? 'running',
        model: null,
        mode: 'agent',
        durationMs: 0,
        tokensIn: 0,
        tokensOut: 0,
        usd: 0,
        cpuAvg: 0,
        cpuPeak: 0,
        memAvg: 0,
        memPeak: 0,
        killReason: null,
        decision: null,
        attemptId: null,
        logBytes: 0,
        documents: [
          { kind: 'log', attempt: 1, body: body || 'waiting for output\n', createdAt: new Date().toISOString() },
        ],
        exchanges: [],
        samples: [],
      },
    ],
  };
}

export function withFileUsage(view: StepView): StepView {
  const visit = view.visits.at(-1);
  const log = visit?.documents.find((item) => item.kind === 'log')?.body;
  if (!visit || !log) {
    return view;
  }
  const reported =
    visit.tokensIn > 0 || visit.tokensOut > 0 || visit.usd > 0
      ? { tokensIn: visit.tokensIn, tokensOut: visit.tokensOut, usd: visit.usd }
      : undefined;
  if (visit.status === 'running') {
    return withLog(view, log, visit.samples, reported);
  }
  const parsed = tokenUsage(log, reported);
  if (Object.keys(parsed).length === 0) {
    return view;
  }
  const visits = view.visits.slice();
  visits[visits.length - 1] = { ...visit, ...parsed };
  return { ...view, visits };
}

/** Adds the samples of the containers the running visit has started to those it holds: one per time and source. */
export function withSamples(view: StepView, samples: StepView['visits'][number]['samples']): StepView {
  const visit = view.visits.at(-1);
  if (!visit || visit.status !== 'running') {
    return view;
  }
  const visits = view.visits.slice();
  const merged = mergeSamples(visit.samples, samples);
  visits[visits.length - 1] = { ...visit, samples: merged, ...usage(merged) };
  return { ...view, visits };
}

export function withLog(
  view: StepView,
  body: string,
  samples: StepView['visits'][number]['samples'],
  reported?: LiveUsage,
): StepView {
  const index = view.visits.length - 1;
  const visit = view.visits[index];
  if (!visit) {
    return view;
  }
  if (visit.status !== 'running') {
    // A live log only updates the visit the server named as running. It never opens a visit.
    if (!reviewChipStatus(body) || samples.length === 0 || visit.samples.length > 0) {
      return view;
    }
    const visits = view.visits.slice();
    visits[index] = { ...visit, samples, ...usage(samples), ...tokenUsage(body, reported) };
    return { ...view, visits };
  }
  const documents = visit.documents.some((item) => item.kind === 'log')
    ? visit.documents.map((item) => (item.kind === 'log' ? { ...item, body } : item))
    : [...visit.documents, { kind: 'log', attempt: visit.attempt, body, createdAt: new Date().toISOString() }];
  const merged = mergeSamples(visit.samples, samples);
  const visits = view.visits.slice();
  visits[index] = {
    ...visit,
    documents,
    samples: merged,
    status:
      visit.decision === 'decision: ok' && reviewChipStatus(body) === 'returned'
        ? 'done'
        : (reviewChipStatus(body) ?? visit.status),
    ...usage(merged),
    ...tokenUsage(body, reported),
  };
  return { ...view, visits };
}

export function visitChecks(visit: StepView['visits'][number] | undefined): StepView['checks'] {
  if (!visit) {
    return [];
  }
  return visit.documents
    .filter(
      (item) => item.kind.startsWith('review_') && item.kind !== 'review_report' && item.kind !== 'review_residual',
    )
    .map((item) => ({ name: item.kind.slice('review_'.length), decision: decisionLine(item.body), body: item.body }));
}

export function reportAgrees(body: string | undefined, decision: string | null | undefined): boolean {
  if (!body) {
    return false;
  }
  const line = decisionLine(body);
  if (!line || !decision) {
    return true;
  }
  return line === decision;
}

export function decisionLine(body: string): string | null {
  return (
    body
      .split('\n')
      .map((item) => item.trim())
      .filter((item) => item.startsWith('decision:'))
      .pop() ?? null
  );
}

/** The steps whose visit ends as `waiting` when it sent work back to implement. */
const SENDS_WORK_BACK = ['checks', 'code-review', 'pipeline'];

export function shownStatus(
  status: string,
  latest: boolean,
  runStatus?: string,
  step?: string,
  decision?: string | null,
  killReason?: string | null,
): string {
  if (killReason === 'process died') {
    return 'interrupted';
  }
  if (step?.startsWith('code-review') && status !== 'running') {
    if (decision === 'decision: ok') {
      return 'done';
    }
    if (decision === 'decision: return') {
      return 'returned';
    }
  }
  if (step?.startsWith('code-review-') && (status === 'waiting' || status === 'failed')) {
    return status;
  }
  // `runStatus` is set only while the step is the run's current step: a latest visit there is a wait, not a return.
  if (
    status === 'waiting' &&
    step !== undefined &&
    SENDS_WORK_BACK.includes(step) &&
    !(latest && runStatus === 'waiting')
  ) {
    return 'returned';
  }
  if (status === 'waiting' && !(latest && runStatus === 'waiting')) {
    return 'done';
  }
  return status;
}

/** The status word of a step's window: a restart wait, a relaunched step that has not run again yet (not started, or will run again), else the shown status of its visit. */
export function windowLabel(
  restartWait: boolean,
  boardStatus: string | undefined,
  visit: StepView['visits'][number] | undefined,
  latest: boolean,
  runStatus: string | undefined,
  step: string,
): string {
  if (restartWait) {
    return 'waiting';
  }
  if (!visit) {
    return '';
  }
  return boardStatus === 'idle' || boardStatus === 'again'
    ? stepState(boardStatus, null).word
    : shownStatus(visit.status, latest, runStatus, step, visit.decision, visit.killReason);
}

export function tokenUsage(
  body: string,
  reported?: LiveUsage,
): { tokensIn: number; tokensOut: number; usd: number } | Record<string, never> {
  const parsed = usageFromLog(body);
  const tokensIn = reported && reported.tokensIn > 0 ? reported.tokensIn : (parsed?.tokensIn ?? reported?.tokensIn);
  const tokensOut =
    reported && reported.tokensOut > 0 ? reported.tokensOut : (parsed?.tokensOut ?? reported?.tokensOut);
  if (tokensIn === undefined || tokensOut === undefined) {
    return {};
  }
  const usd = reported?.usd ?? 0;
  return { tokensIn, tokensOut, usd };
}

export function usage(samples: { cpu: number; memory: number }[]): {
  cpuAvg: number;
  cpuPeak: number;
  memAvg: number;
  memPeak: number;
} {
  if (samples.length === 0) {
    return { cpuAvg: 0, cpuPeak: 0, memAvg: 0, memPeak: 0 };
  }
  const cpu = samples.map((sample) => sample.cpu);
  const memoryBytes = samples.map((sample) => sample.memory);
  const avg = (values: number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;
  return {
    cpuAvg: avg(cpu),
    cpuPeak: Math.max(...cpu),
    memAvg: Math.round(avg(memoryBytes)),
    memPeak: Math.max(...memoryBytes),
  };
}

export function stepText(
  step: string,
  visit: StepView['visits'][number] | undefined,
  selected: { body: string } | undefined,
  checks: { body: string }[],
  liveReport?: string,
): { logs: string; document: string } {
  const logs = selected
    ? ''
    : (visit?.documents
        .filter((item) => item.kind === 'log')
        .map((item) => item.body)
        .join('\n') ?? '');
  const storedReport =
    step === 'code-review' ? visit?.documents.find((item) => item.kind === 'review_report')?.body : undefined;
  const stored = reportAgrees(storedReport, visit?.decision) ? storedReport : undefined;
  const report = (step === 'code-review' ? liveReport : undefined) || stored;
  const angleNotes = checks.map((item) => item.body).filter(Boolean);
  const document = selected?.body ?? (report || (angleNotes.length > 0 ? angleNotes.join('\n\n') : '') || '');
  return { logs, document };
}

/** The view of a step from its stored events: what its agent said, running until its process end is stored. */
export function eventsView(step: string, events: StepEvent[]): StepView {
  const body = eventMessages(events.map((event) => ({ event, output: null })))
    .map((message) => message.text)
    .join('\n');
  const ended = events.some((event) => event.kind === 'agent.block' && event.block === 'status');
  return fileView(step, body, ended);
}
