import { usageFromLog } from '@contract/readable-log/readable-log';
import { reviewChipStatus } from '@contract/readable-log/review';
import type { LiveUsage } from '@contract/views/live';
import { mergeSamples } from '@contract/views/live-parts';
import type { StepView } from '@contract/api';
import { stepState } from '@contract/states/step-state';

/** Adds the samples of the containers the running visit has started to those it holds: one per time and source. */
export function withSamples(
  view: StepView,
  samples: StepView['visits'][number]['samples'],
  reported?: LiveUsage,
): StepView {
  const visit = view.visits.at(-1);
  if (!visit || visit.status !== 'running') {
    return view;
  }
  const visits = view.visits.slice();
  const merged = mergeSamples(visit.samples, samples);
  visits[visits.length - 1] = { ...visit, samples: merged, ...usage(merged), ...pushedUsage(reported) };
  return { ...view, visits };
}

/** An agent attempt's push: its samples and usage, and the wait or pause note a running visit showed until the agent started goes. */
export function withPush(
  view: StepView,
  samples: StepView['visits'][number]['samples'],
  reported?: LiveUsage,
): StepView {
  const pushed = withSamples(view, samples, reported);
  const visit = pushed.visits.at(-1);
  if (!visit || visit.status !== 'running' || !visit.documents.some((item) => item.kind === 'log')) {
    return pushed;
  }
  const visits = pushed.visits.slice();
  visits[visits.length - 1] = { ...visit, documents: visit.documents.filter((item) => item.kind !== 'log') };
  return { ...pushed, visits };
}

/** What an agent attempt's push says it used so far; the tokens and money stay as they are until it has used some. */
function pushedUsage(
  reported?: LiveUsage,
): Pick<StepView['visits'][number], 'tokensIn' | 'tokensOut' | 'usd'> | Record<string, never> {
  return reported && (reported.tokensIn > 0 || reported.tokensOut > 0 || reported.usd > 0)
    ? { tokensIn: reported.tokensIn, tokensOut: reported.tokensOut, usd: reported.usd }
    : {};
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
