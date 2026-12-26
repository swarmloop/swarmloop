import type { AgentRunResult } from '../../../agent/run/runner';
import type { OpenedStep } from '../../step-run';
import { WorkPeaks } from '../../../history/visits/work-peaks';
import { modelVisit } from './model-visit';

describe('modelVisit', () => {
  it('keeps the samples of the step next to the ones of its agent, with their sources', () => {
    const setup = { sampledAt: 't1', cpuPercent: 1, rssBytes: 10, source: 'setup' };
    const agent = { sampledAt: 't2', cpuPercent: 2, rssBytes: 20, source: 'agent' };
    const visit = modelVisit({
      opened: { run: { stepStartedAt: null }, startedAt: '2026-01-01T00:00:00.000Z' } as unknown as OpenedStep,
      now: 0,
      step: 'implement',
      mode: 'agent',
      runtime: 'codex',
      model: 'm',
      agent: { samples: [agent], calls: 1 } as unknown as AgentRunResult,
      samples: [setup],
      status: 'done',
      exitCode: 0,
    });
    expect(visit.samples).toEqual([setup, agent]);
  });

  describe('the peak of its agent', () => {
    const visit = (agent: AgentRunResult | null, samples = []): ReturnType<typeof modelVisit> =>
      modelVisit({
        opened: {
          run: { stepStartedAt: null, projects: 'billing-api' },
          startedAt: '2026-01-01T00:00:00.000Z',
        } as unknown as OpenedStep,
        now: 0,
        step: 'implement',
        mode: 'agent',
        runtime: 'codex',
        model: 'm',
        agent,
        samples,
        status: 'done',
        exitCode: 0,
      });

    it('becomes one peak under the agent key, without the samples of other work', () => {
      const setup = { sampledAt: 't0', cpuPercent: 90, rssBytes: 900, source: 'setup' };
      const first = { sampledAt: 't1', cpuPercent: 10, rssBytes: 100, source: 'agent' };
      const second = { sampledAt: 't2', cpuPercent: 30, rssBytes: 300, source: 'agent' };
      const agent = { samples: [first, second], calls: 1 } as unknown as AgentRunResult;
      expect(visit(agent, [setup] as never).workPeaks).toEqual([
        { key: { repository: 'billing-api', kind: 'agent', name: 'implement' }, memPeak: 300, cpuAvg: 20 },
      ]);
    });

    it('joins the peaks of the setups and services the step noted, each under its own key', () => {
      const peaks = new WorkPeaks();
      const setupKey = { repository: 'billing-api', kind: 'setup', name: 'setup' } as const;
      const serviceKey = { repository: 'billing-api', kind: 'service', name: 'db' } as const;
      peaks.note(setupKey, { sampledAt: 't0', cpuPercent: 80, rssBytes: 900, source: 'setup' });
      peaks.note(serviceKey, { sampledAt: 't1', cpuPercent: 20, rssBytes: 400, source: 'service' });
      const agent = {
        samples: [{ sampledAt: 't2', cpuPercent: 10, rssBytes: 100, source: 'agent' }],
        calls: 1,
      } as unknown as AgentRunResult;
      const opened = {
        run: { stepStartedAt: null, projects: 'billing-api' },
        startedAt: '2026-01-01T00:00:00.000Z',
      } as unknown as OpenedStep;
      const drafted = modelVisit({
        opened,
        now: 0,
        step: 'implement',
        mode: 'agent',
        runtime: 'codex',
        model: 'm',
        agent,
        peaks,
        status: 'done',
        exitCode: 0,
      });
      expect(drafted.workPeaks).toEqual([
        { key: setupKey, memPeak: 900, cpuAvg: 80 },
        { key: serviceKey, memPeak: 400, cpuAvg: 20 },
        { key: { repository: 'billing-api', kind: 'agent', name: 'implement' }, memPeak: 100, cpuAvg: 10 },
      ]);
    });

    it('is left out for a visit with no agent or no agent sample', () => {
      expect(visit(null).workPeaks).toBeUndefined();
      expect(visit({ samples: [], calls: 1 } as unknown as AgentRunResult).workPeaks).toBeUndefined();
    });
  });

  describe('the shell edits of its agent', () => {
    const visit = (agent: AgentRunResult | null): number | undefined =>
      modelVisit({
        opened: { run: { stepStartedAt: null }, startedAt: '2026-01-01T00:00:00.000Z' } as unknown as OpenedStep,
        now: 0,
        step: 'implement',
        mode: 'agent',
        runtime: 'claude',
        model: 'm',
        agent,
        status: 'done',
        exitCode: 0,
      }).shellEdits;

    it('takes the count the agent carries', () => {
      expect(visit({ shellEdits: 3, samples: [], calls: 1 } as unknown as AgentRunResult)).toBe(3);
    });

    it('counts none for an agent without a count or without an agent', () => {
      expect(visit({ samples: [], calls: 1 } as unknown as AgentRunResult)).toBe(0);
      expect(visit(null)).toBe(0);
    });
  });
});
