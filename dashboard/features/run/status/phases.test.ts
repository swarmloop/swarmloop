import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import {
  expandReviewPhases,
  keepOpenReviews,
  latestPhaseLabels,
  liveLogStep,
  markReviewFinished,
  markReviewLive,
  phaseOf,
  replaySelection,
  reviewChipName,
  stepLabel,
  visitMarkOf,
  withReport,
} from './phases.ts';
import { PHASES, pipelineStepOf } from '@contract/steps/steps';
import type { FlowView } from '@contract/api';

void describe('liveLogStep', () => {
  void it('keeps a per-repo implement log on implement, not implement-improve', () => {
    assert.equal(liveLogStep('implement-swarmloop', 'implement'), true);
    assert.equal(liveLogStep('implement-improve-swarmloop', 'implement'), false);
    assert.equal(liveLogStep('implement-improve-swarmloop', 'implement-improve'), true);
    assert.equal(liveLogStep('code-review-quality', 'code-review'), false);
    assert.equal(liveLogStep('code-review-quality', 'code-review-quality'), true);
    assert.equal(liveLogStep('code-review', 'code-review-quality'), false);
  });

  void it('puts both implementation steps and every reviewer in their phase', () => {
    assert.equal(phaseOf('implement-swarmloop'), 'implementation');
    assert.equal(phaseOf('implement-improve'), 'implementation');
    assert.equal(phaseOf('implement-improve-swarmloop'), 'implementation');
    assert.equal(phaseOf('code-review-security'), 'code-review');
  });

  void it('maps a reviewer chip back to code-review and expands the board', () => {
    assert.equal(pipelineStepOf('code-review-quality'), 'code-review');
    assert.equal(pipelineStepOf('implement'), 'implement');
    const expanded = expandReviewPhases([
      { phase: 'code review', steps: [{ name: 'code-review', status: 'running', current: false }] },
    ]);
    assert.deepEqual(
      expanded[0]?.steps.map((step) => step.name),
      ['code-review-requirements', 'code-review-code', 'code-review-behavior'],
    );
    const locked = replaySelection([...PHASES], [...PHASES], 'code-review-code');
    assert.equal(locked.locked.includes('code-review'), true);
    const marked = markReviewFinished(expanded, 'code-review-code', 'waiting');
    assert.equal(marked[0]?.steps.find((step) => step.name === 'code-review-code')?.status, 'waiting');
    const passed = markReviewFinished(marked, 'code-review-code', 'done');
    assert.equal(passed[0]?.steps.find((step) => step.name === 'code-review-code')?.status, 'done');
    assert.equal(marked[0]?.steps.find((step) => step.name === 'code-review-behavior')?.status, 'running');
    const live = markReviewLive(marked, 'code-review-code');
    assert.equal(live[0]?.steps.find((step) => step.name === 'code-review-code')?.status, 'running');
    assert.equal(live[0]?.steps.find((step) => step.name === 'code-review-behavior')?.status, 'running');
    const retired = keepOpenReviews(
      [{ phase: 'code review', steps: [{ name: 'code-review-security', status: 'idle', current: false }] }],
      new Set(['code-review-security']),
    );
    assert.equal(retired[0]?.steps[0]?.status, 'running', 'a retired reviewer of an old run is still a reviewer chip');
    const failed = markReviewFinished(
      [{ phase: 'code review', steps: [{ name: 'code-review-security', status: 'failed', current: false }] }],
      'code-review-security',
      'done',
    );
    assert.equal(failed[0]?.steps[0]?.status, 'done');
    const kept = markReviewFinished(failed, 'code-review-security', 'failed');
    assert.equal(kept[0]?.steps[0]?.status, 'done');
  });

  void it('treats an open reviewer that will run again like an idle one', () => {
    const snapshot = [
      {
        phase: 'code review',
        steps: [
          { name: 'code-review-quality', status: 'again', current: false, attempts: 2 },
          { name: 'code-review-security', status: 'again', current: false, attempts: 1 },
        ],
      },
    ];
    const steps = keepOpenReviews(snapshot, new Set(['code-review-quality']))[0]?.steps ?? [];
    assert.equal(steps[0]?.status, 'running');
    assert.equal(steps[1]?.status, 'again');
  });

  void it('keeps open review chips running when a snapshot says idle or failed', () => {
    assert.equal(reviewChipName('code-review-report'), 'code-review');
    assert.equal(reviewChipName('code-review-quality'), 'code-review-quality');
    const snapshot = [
      {
        phase: 'code review',
        steps: [
          { name: 'code-review-quality', status: 'idle', current: false, attempts: 2 },
          { name: 'code-review-security', status: 'failed', current: false, attempts: 1 },
          { name: 'code-review-requirements', status: 'done', current: false, attempts: 1 },
          { name: 'code-review-regressions', status: 'waiting', current: false, attempts: 1 },
          { name: 'code-review-performance', status: 'idle', current: false, attempts: 0 },
          { name: 'code-review', status: 'failed', current: false, attempts: 3 },
          { name: 'implement', status: 'idle', current: false, attempts: 4 },
        ],
      },
    ];
    const open = new Set(['code-review-quality', 'code-review-security', 'code-review', 'implement']);
    const steps = keepOpenReviews(snapshot, open)[0]?.steps ?? [];
    assert.deepEqual(
      steps.find((step) => step.name === 'code-review-quality'),
      {
        name: 'code-review-quality',
        status: 'running',
        current: true,
        attempts: 2,
      },
    );
    assert.deepEqual(
      steps.find((step) => step.name === 'code-review-security'),
      {
        name: 'code-review-security',
        status: 'running',
        current: true,
        attempts: 1,
      },
    );
    assert.equal(steps.find((step) => step.name === 'code-review-requirements')?.status, 'done');
    assert.equal(steps.find((step) => step.name === 'code-review-regressions')?.status, 'waiting');
    assert.equal(steps.find((step) => step.name === 'code-review-performance')?.status, 'idle');
    assert.equal(steps.find((step) => step.name === 'code-review')?.status, 'running');
    assert.equal(steps.find((step) => step.name === 'code-review')?.current, true);
    assert.equal(steps.find((step) => step.name === 'code-review')?.attempts, 3);
    assert.equal(steps.find((step) => step.name === 'implement')?.status, 'idle');
  });
});

void describe('latestPhaseLabels', () => {
  void it('uses the last launch in phase order and keeps unknown ids after the five', () => {
    assert.deepEqual(
      latestPhaseLabels([
        { phases: ['planning', 'code-review'] },
        { phases: ['ci', 'merge-request', 'planning', 'custom', 'implementation', 'custom'] },
      ]),
      ['planning', 'implementation', 'ci', 'custom'],
    );
  });
});

void describe('replaySelection', () => {
  void it('locks the clicked phase and earlier phases the original flow included', () => {
    const choice = replaySelection([...PHASES], [...PHASES], 'code-review');
    assert.deepEqual(choice.locked, ['planning', 'implementation', 'checks', 'code-review']);
    assert.deepEqual(choice.selected, [...PHASES]);
  });

  void it('leaves later phases editable and does not insert phases the original skipped', () => {
    const original = ['planning', 'code-review'];
    const choice = replaySelection(original, original, 'code-review');
    assert.deepEqual(choice.locked, ['planning', 'implementation', 'checks', 'code-review']);
    assert.deepEqual(choice.selected, ['planning', 'code-review']);
  });

  void it('keeps phases after the click changeable', () => {
    const choice = replaySelection([...PHASES], ['planning', 'implementation', 'checks', 'code-review'], 'code-review');
    assert.deepEqual(choice.selected, ['planning', 'implementation', 'checks', 'code-review']);
    assert.equal(choice.locked.includes('ci'), false);
  });
});

void describe('stepLabel', () => {
  void it('names the report chip and strips the reviewer prefix', () => {
    assert.equal(stepLabel('code-review'), 'report');
    assert.equal(stepLabel('code-review-quality'), 'quality');
    assert.equal(stepLabel('implement'), 'implement');
  });
});

void describe('withReport', () => {
  void it('appends an idle report chip only when reviewers are present and the report is not', () => {
    const plain = [{ name: 'implement', status: 'done', current: false, attempts: 1 }];
    assert.equal(withReport(plain), plain);
    const reviewers = [{ name: 'code-review-quality', status: 'running', current: true, attempts: 2 }];
    assert.deepEqual(withReport(reviewers), [
      ...reviewers,
      { name: 'code-review', status: 'idle', current: false, attempts: 0 },
    ]);
    const both = [...reviewers, { name: 'code-review', status: 'idle', current: false, attempts: 3 }];
    assert.equal(withReport(both), both);
  });
});

void describe('the phase names', () => {
  void it('are exactly planning, implementation, checks, code-review and ci, each with a label and its steps', () => {
    assert.deepEqual([...PHASES], ['planning', 'implementation', 'checks', 'code-review', 'ci']);
    assert.deepEqual(latestPhaseLabels([{ phases: [...PHASES] }]), [
      'planning',
      'implementation',
      'checks',
      'code review',
      'ci',
    ]);
    assert.equal(phaseOf('checks'), 'checks');
    assert.equal(phaseOf('requirements'), 'planning');
    assert.equal(phaseOf('plan-improve'), 'planning');
    assert.equal(phaseOf('implement-improve'), 'implementation');
  });
});

void describe('visitMarkOf', () => {
  const flow = (steps: Array<{ name: string; status: string; attempts: number }>, extra: Partial<FlowView> = {}) =>
    ({
      updatedAt: 't1',
      phases: [{ phase: 'implementation', steps: steps.map((step) => ({ ...step, current: false })) }],
      ...extra,
    }) as unknown as FlowView;

  void it('moves on the attempts and the status of the step chip only', () => {
    const running = visitMarkOf(flow([{ name: 'implement', status: 'running', attempts: 1 }]), 'implement');
    const later = flow([{ name: 'implement', status: 'running', attempts: 1 }], { updatedAt: 't2' });
    assert.equal(visitMarkOf(later, 'implement'), running);
    assert.notEqual(visitMarkOf(flow([{ name: 'implement', status: 'done', attempts: 1 }]), 'implement'), running);
    assert.notEqual(visitMarkOf(flow([{ name: 'implement', status: 'running', attempts: 2 }]), 'implement'), running);
  });

  void it('reads the chip of the owner for a step that has none, and nothing for a step off the board', () => {
    const board = flow([{ name: 'code-review', status: 'running', attempts: 3 }]);
    assert.equal(visitMarkOf(board, 'code-review-quality'), visitMarkOf(board, 'code-review'));
    assert.equal(visitMarkOf(board, 'chat'), '');
  });
});
