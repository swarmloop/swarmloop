import type { ConnectionCard, SignInView } from '@contract/people/connections';
import type { FlowView, HistoryView, RunSummary, StepView } from '@contract/api';
import { actionsFor } from '@contract/commands/run-actions';
import type { RunFilesView, RunImageView } from '@contract/documents/run-files';
import type { RunState } from '@contract/states/run-state';
import type { RawLogEvent, RawLogPage } from '@contract/readable-log/raw-page';
import { visitKey } from '@contract/steps/visit-key';

export { statsView } from './stats-fixtures';

import { stepEvent } from './step-events';

const at = '2026-01-01T00:00:00.000Z';

/** The record of a run whose work is done and whose merge requests wait: it waits on its merge. */
export const READY_TO_MERGE = {
  code: 'READY_TO_MERGE',
  message: 'Ready to merge',
  on: 'merge' as const,
};

export function runSummary(): RunSummary {
  return {
    key: 'run-1',
    name: 'Run one',
    title: 'Run one',
    status: 'running',
    currentStep: 'implement',
    createdAt: at,
    updatedAt: at,
    stepStartedAt: null,
    durationMs: 0,
    usd: 0,
    state: 'working',
    stateReason: null,
    outcome: null,
  };
}

/** The state the server derives for a status. A waiting run with open items waits for a person. */
function stateOf(status: string): RunState {
  if (status === 'running') return 'working';
  if (status === 'failed') return 'failed';
  if (status === 'stopped') return 'stopped';
  if (status === 'done') return 'waiting';
  return 'waiting';
}

export function flowView(overrides: Partial<FlowView> = {}): FlowView {
  const state = overrides.state ?? stateOf(overrides.status ?? 'running');
  const stateReason =
    overrides.stateReason ?? (overrides.status === 'done' && state === 'waiting' ? READY_TO_MERGE : null);
  return {
    key: 'run-1',
    name: 'Run one',
    title: 'Run one',
    mergeRequests: [],
    delivery: [],
    status: 'running',
    currentStep: 'implement',
    updatedAt: at,
    stepStartedAt: null,
    resume: 'running',
    state,
    stateReason,
    outcome: null,
    actions: actionsFor(state, stateReason?.code, { outcome: overrides.outcome }),
    revision: 0,
    dependsOn: [],
    neededBy: [],
    brief: { text: '', planned: false, instructions: [], task: null, plannerChange: null },
    sentence: 'Run one is running.',
    metrics: {
      status: 'running',
      durationMs: 0,
      closedStarts: [],
      tokens: 0,
      usd: 0,
      attemptsReview: 0,
      attemptsPipeline: 0,
      attemptsChecks: 0,
      cpuPeak: 0,
      memPeak: 0,
    },
    phases: [
      { phase: 'implementation', steps: [{ name: 'implement', status: 'running', current: true, attempts: 0 }] },
    ],
    returns: [],
    items: [],
    paths: [],
    reason: null,
    launches: [],
    projects: [],
    workspace: null,
    files: { images: [], attachments: [], checkFiles: [] },
    ...overrides,
  };
}

export function visitView(overrides: Partial<StepView['visits'][number]> = {}): StepView['visits'][number] {
  return {
    id: 1,
    attempt: 1,
    status: 'done',
    model: 'claude-opus',
    mode: 'agent',
    durationMs: 1000,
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
    documents: [],
    exchanges: [],
    samples: [],
    ...overrides,
    key: overrides.key ?? visitKey(overrides.id ?? 1),
  };
}

export function stepView(overrides: Partial<StepView> = {}): StepView {
  return {
    step: 'implement',
    visits: [visitView()],
    checks: [],
    descriptor: { name: 'implement', kind: 'agent' },
    eventsCursor: 0,
    filesRemoved: false,
    ...overrides,
  };
}

export function runImage(overrides: Partial<RunImageView> = {}): RunImageView {
  const screen = overrides.screen ?? 'home';
  const width = overrides.width ?? 1440;
  const height = overrides.height ?? 900;
  const step = overrides.step ?? 'checks';
  const round = overrides.round ?? '1';
  const scheme = overrides.scheme ?? 'light';
  return {
    step,
    round,
    kind: 'screenshot',
    screen,
    width,
    height,
    scheme,
    path: `/files/run-1/images/${step}/${round}/${screen}-${width}x${height}-${scheme}.png`,
    ...overrides,
  };
}

/** The files of a run: a picture sent with the task, a mockup of the plan and the screenshots of two rounds, a PDF and a file without a path. */
export function runFilesView(overrides: Partial<RunFilesView> = {}): RunFilesView {
  return {
    images: [
      runImage({
        step: 'start',
        round: '0',
        kind: 'reference',
        screen: 'sketch.png',
        width: 800,
        height: 600,
        path: '/files/run-1/attachments/sketch.png',
      }),
      runImage({ step: 'plan', round: '1', kind: 'mockup', screen: 'home' }),
      runImage({ step: 'implement', round: '1' }),
      runImage({ step: 'checks', round: '1' }),
      runImage({ step: 'checks', round: '2' }),
      runImage({ step: 'checks', round: '2', screen: 'home', width: 390, height: 844 }),
    ],
    attachments: [
      { id: 'sketch.png', name: 'sketch.png', size: 10, path: '/files/run-1/attachments/sketch.png' },
      { id: 'brief.pdf', name: 'brief.pdf', size: 10, path: '/files/run-1/attachments/brief.pdf' },
    ],
    checkFiles: [],
    ...overrides,
  };
}

export function historyView(overrides: Partial<HistoryView> = {}): HistoryView {
  return {
    launches: [],
    documents: [],
    files: [],
    exchanges: [],
    loops: [],
    calls: [],
    samples: [],
    stats: [],
    filesRemoved: false,
    ...overrides,
  };
}

export function connectionCard(overrides: Partial<ConnectionCard> = {}): ConnectionCard {
  return {
    id: 'claude',
    logo: 'claude',
    label: 'Claude',
    purpose: 'Runs coding agents',
    status: 'not-connected',
    account: null,
    last4: null,
    reason: null,
    serverDefault: false,
    flows: [
      { kind: 'cli-code', label: 'Sign in with Claude', fields: [], helpUrl: null },
      {
        kind: 'secret',
        label: 'Paste an API key',
        fields: [{ name: 'apiKey', label: 'API key', secret: true }],
        helpUrl: null,
      },
    ],
    ...overrides,
  };
}

export function signInView(overrides: Partial<SignInView> = {}): SignInView {
  return { id: 'session-1', state: 'waiting', link: null, code: null, message: null, ...overrides };
}

/** An agent message event, as a transcript page holds it. */
export function transcriptMessage(seq: number, text: string): RawLogEvent {
  return {
    event: stepEvent(seq, { kind: 'agent.message', text, chars: text.length }),
    output: null,
  };
}

/** A transcript page: its events oldest first, and the seq to read before when earlier events exist. */
export function transcriptPage(events: RawLogEvent[], before: number | null = null): RawLogPage {
  return { events, before };
}
