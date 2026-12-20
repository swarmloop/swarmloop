import { render, type RenderResult } from '@testing-library/react';
import { type ComponentProps, type ReactElement, type ReactNode, useEffect } from 'react';
import { vi } from 'vitest';
import type { CheckCommandView, FlowView } from '@contract/api';
import { pipelineStepOf } from '@contract/steps/steps';
import type { RunTab } from '../../lib/view-paths';
import { LiveBridgeProvider, useLiveActions } from '../../features/shell';
import { flowView } from '../fixtures/fixtures';
import { QueryWrapper } from './query-wrapper';
import { StepPanel } from '../../features/run/flow/run-screen/panel/step-panel';

function Watch(): null {
  const { watchRun } = useLiveActions();
  useEffect(() => watchRun('run-1'), [watchRun]);
  return null;
}

export function PanelWrapper({ children }: { children: ReactNode }): ReactElement {
  return (
    <QueryWrapper>
      <LiveBridgeProvider>
        <Watch />
        {children}
      </LiveBridgeProvider>
    </QueryWrapper>
  );
}

export interface PanelOptions {
  step?: string | null;
  /** The tab the URL names. */
  tab?: RunTab;
  /** The run's status; the step is the run's current one when it is given. */
  runStatus?: string;
  boardStatus?: string;
  attempts?: number;
  restartedAt?: string;
  returnWords?: string;
  onReplay?: () => void;
  onResume?: () => void;
  liveCommands?: CheckCommandView[];
  flow?: Partial<FlowView>;
  /** The body of the Brief & plan tab, which the page draws. */
  brief?: (flow: FlowView) => ReactNode;
}

/** The panel's props for a chosen step: the run it belongs to, with the board chip and the return the options name. */
export function panelProps(options: PanelOptions = {}): ComponentProps<typeof StepPanel> {
  const step = options.step === undefined ? 'implement' : options.step;
  const name = step ?? 'implement';
  const status = options.runStatus ?? 'done';
  const base = flowView({
    status,
    currentStep: options.runStatus || options.onResume ? name : 'done',
    actions: [...(options.onReplay ? ['replay'] : []), ...(options.onResume ? ['resume'] : [])],
    phases: [
      {
        phase: 'implementation',
        steps: [{ name, status: options.boardStatus ?? 'done', current: false, attempts: options.attempts ?? 0 }],
      },
    ],
    returns: options.returnWords
      ? [
          {
            counter: 'returns',
            from: pipelineStepOf(name),
            to: 'implement' as const,
            count: 1,
            words: options.returnWords,
          },
        ]
      : [],
    checkCommands: options.liveCommands,
    relaunches:
      options.boardStatus === 'idle'
        ? [{ at: '2026-01-01T00:00:00.000Z', reason: 'Rebased', phases: [], steps: [pipelineStepOf(name)], open: true }]
        : [],
    ...options.flow,
  } as Partial<FlowView>);
  const flow = options.returnWords && !options.boardStatus ? withReturned(base, name) : base;
  return {
    flow,
    selected: step,
    chip: { attempts: options.attempts ?? 0, restartedAt: options.restartedAt },
    now: 0,
    urlTab: options.tab ?? 'status',
    onTab: vi.fn(),
    onReplay: options.onReplay ?? vi.fn(),
    onResume: options.onResume ?? vi.fn(),
    onChange: vi.fn(),
    brief: options.brief,
  };
}

function withReturned(flow: FlowView, step: string): FlowView {
  return {
    ...flow,
    phases: flow.phases.map((phase) => ({
      ...phase,
      steps: phase.steps.map((item) => (item.name === step ? { ...item, status: 'returned' } : item)),
    })),
  };
}

/** Renders the panel the way the run page does. */
export function renderPanel(options: PanelOptions = {}): RenderResult & { props: ComponentProps<typeof StepPanel> } {
  const props = panelProps(options);
  const result = render(<StepPanel key={props.flow.key} {...props} />, { wrapper: PanelWrapper });
  return { ...result, props };
}
