import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { flowView } from '../../../test/fixtures/fixtures';
import { RunHeader } from './run-screen/header/run-header';
import { ConversationFeed } from '../conversation/feed';
import { SidePanelProvider } from '../../shell';

vi.mock('../../../lib/endpoints/endpoints', () => ({ getStepEvents: vi.fn(), resumeRun: vi.fn() }));

/** The conversation of a run, with the handler Resume calls. */
const conversation = (flow: ReturnType<typeof flowView>) => (
  <ConversationFeed
    flow={flow}
    view={{ composer: 'plan', replying: false, entries: [], revisions: [], questions: [] }}
    entries={[]}
    onResume={vi.fn()}
  />
);

function header(flow: ReturnType<typeof flowView>) {
  render(
    <SidePanelProvider>
      <RunHeader
        flow={flow}
        openMs={0}
        now={0}
        onRebase={vi.fn().mockResolvedValue(undefined)}
        onStop={vi.fn()}
        onOpenRequirements={vi.fn()}
      />
    </SidePanelProvider>,
  );
}

describe('buttons follow the actions of the server', () => {
  it('shows Rebase and Stop from actions, not from the status', () => {
    header(flowView({ status: 'running', actions: ['rebase', 'stop'] }));

    expect(screen.getByRole('button', { name: 'Rebase' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
  });

  it('hides Rebase and Stop when actions leave them out', () => {
    header(flowView({ status: 'failed', actions: ['replay'] }));

    expect(screen.queryByRole('button', { name: 'Rebase' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument();
  });

  it('offers Resume on a wait on a person whose reason allows it', () => {
    const flow = flowView({
      status: 'waiting',
      resume: 'ready',
      state: 'waiting',
      stateReason: { code: 'SPEND_LIMIT', message: 'the run spent MAX_RUN_USD', on: 'person' },
    });
    render(conversation(flow));

    expect(flow.actions).toEqual(['resume', 'replay', 'rebase']);
    expect(screen.getByRole('button', { name: 'Resume' })).toBeEnabled();
  });

  it('offers no Resume on a wait on a person whose reason does not allow it', () => {
    const flow = flowView({
      status: 'waiting',
      resume: 'blocked',
      state: 'waiting',
      stateReason: { code: 'REBASE_CONFLICT', message: 'conflict', on: 'person' },
    });
    render(conversation(flow));

    expect(flow.actions).toEqual(['replay', 'rebase']);
    expect(screen.queryByRole('button', { name: 'Resume' })).not.toBeInTheDocument();
  });
});
