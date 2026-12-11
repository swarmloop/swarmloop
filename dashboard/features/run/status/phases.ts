import type { FlowView } from '@contract/api';
import {
  isReviewStep,
  PHASE_STEPS,
  PHASES,
  pipelineStepOf,
  REVIEW_STEPS,
  STEPS,
  STORED_REVIEW_STEPS,
} from '@contract/steps/steps';
import type { PhaseName } from '@contract/steps/steps';
import { phaseLabel } from '../../../lib/format/phase-label';

export function expandReviewPhases<T extends { steps: { name: string }[] }>(phases: T[]): T[] {
  return phases.map((phase) => {
    if (phase.steps.some((step) => REVIEW_STEPS.includes(step.name))) {
      return phase;
    }
    const parent = phase.steps.find((step) => step.name === 'code-review');
    if (!parent) {
      return phase;
    }
    return { ...phase, steps: REVIEW_STEPS.map((name) => ({ ...parent, name })) };
  });
}

export function markReviewFinished<T extends { steps: { name: string; status: string; current: boolean }[] }>(
  phases: T[],
  name: string,
  status: string,
): T[] {
  return phases.map((phase) => ({
    ...phase,
    steps: phase.steps.map((step) => {
      if (step.name !== name || step.status === 'done') {
        return step;
      }
      return { ...step, status, current: false };
    }),
  }));
}

export function markReviewLive<T extends { steps: { name: string; status: string; current: boolean }[] }>(
  phases: T[],
  name: string,
): T[] {
  return phases.map((phase) => ({
    ...phase,
    steps: phase.steps.map((step) => (step.name === name ? { ...step, status: 'running', current: true } : step)),
  }));
}

/** The report log is `code-review-report`; its chip is `code-review`. Angle logs keep their own chip names. */
export function reviewChipName(step: string): string {
  return step === 'code-review-report' ? 'code-review' : step;
}

/** A torn read can mark an open reviewer idle, will-run-again or failed. Done, returned and waiting are real finishes and stay. */
export function keepOpenReviews<T extends { steps: { name: string; status: string; current: boolean }[] }>(
  phases: T[],
  open: ReadonlySet<string>,
): T[] {
  return phases.map((phase) => ({
    ...phase,
    steps: phase.steps.map((step) => {
      if (
        !open.has(step.name) ||
        !reviewChip(step.name) ||
        (step.status !== 'idle' && step.status !== 'again' && step.status !== 'failed')
      ) {
        return step;
      }
      return { ...step, status: 'running', current: true };
    }),
  }));
}

function reviewChip(name: string): boolean {
  return name === 'code-review' || isReviewStep(name);
}

/** Live agent files are `implement-swarmloop`; the board watches `implement`. */
export function liveLogStep(entry: string, watched: string): boolean {
  const owner = [...STEPS, ...STORED_REVIEW_STEPS]
    .filter((name) => entry === name || entry.startsWith(`${name}-`))
    .sort((left, right) => right.length - left.length)[0];
  return owner === watched;
}

/**
 * What moves when a visit of the step starts or ends: the attempts and the status of its chip on the board. The step view
 * is read again when this changes, not on every revision of the run.
 */
export function visitMarkOf(flow: FlowView, step: string): string {
  const chips = flow.phases.flatMap((phase) => phase.steps);
  const chip = chips.find((item) => item.name === step) ?? chips.find((item) => item.name === pipelineStepOf(step));
  return chip ? `${chip.attempts}:${chip.status}` : '';
}

export function phaseOf(step: string): PhaseName {
  const name = pipelineStepOf(
    [...STEPS]
      .filter((candidate) => step === candidate || step.startsWith(`${candidate}-`))
      .sort((left, right) => right.length - left.length)[0] ?? step,
  );
  if (name === 'code-review') {
    return 'code-review';
  }
  for (const phase of PHASES) {
    if (PHASE_STEPS[phase].includes(name)) {
      return phase;
    }
  }
  return 'planning';
}

/** Labels for the last launch only, in PHASES order. `merge-request` is `ci`. */
export function latestPhaseLabels(launches: readonly { phases: readonly string[] }[]): string[] {
  const latest = launches.at(-1)?.phases ?? [];
  const names = new Set(latest.map((phase) => (phase === 'merge-request' ? 'ci' : phase)));
  const ordered = PHASES.filter((phase) => names.has(phase)).map((phase) => phaseLabel(phase));
  const extra: string[] = [];
  for (const phase of latest) {
    const name = phase === 'merge-request' ? 'ci' : phase;
    if ((PHASES as readonly string[]).includes(name) || extra.includes(name)) {
      continue;
    }
    extra.push(name);
  }
  return [...ordered, ...extra];
}

/**
 * Replay from `step`. The clicked phase is on and locked.
 * Earlier phases stay on and locked only when the original flow included them.
 * Later phases start from the latest selection and stay editable.
 */
export function replaySelection(
  original: readonly string[],
  latest: readonly string[],
  step: string,
): { selected: PhaseName[]; locked: PhaseName[] } {
  const known = (names: readonly string[]): PhaseName[] => PHASES.filter((phase) => names.includes(phase));
  const origin = new Set(known(original).length > 0 ? known(original) : PHASES);
  const current = new Set(known(latest).length > 0 ? known(latest) : origin);
  const clickedAt = PHASES.indexOf(phaseOf(step));
  const locked: PhaseName[] = [];
  const selected = new Set<PhaseName>();
  for (const phase of PHASES) {
    const index = PHASES.indexOf(phase);
    if (index <= clickedAt) {
      locked.push(phase);
      if (phase === 'planning' || index === clickedAt || origin.has(phase)) {
        selected.add(phase);
      }
    } else if (current.has(phase)) {
      selected.add(phase);
    }
  }
  return { selected: PHASES.filter((phase) => selected.has(phase)), locked };
}

export function stepLabel(name: string): string {
  if (name === 'code-review') {
    return 'report';
  }
  return name.startsWith('code-review-') ? name.slice('code-review-'.length) : name;
}

export function withReport(steps: FlowView['phases'][number]['steps']): FlowView['phases'][number]['steps'] {
  const reviewers = steps.filter((step) => step.name.startsWith('code-review-'));
  if (reviewers.length === 0 || steps.some((step) => step.name === 'code-review')) {
    return steps;
  }
  return [...steps, { name: 'code-review', status: 'idle', current: false, attempts: 0 }];
}
