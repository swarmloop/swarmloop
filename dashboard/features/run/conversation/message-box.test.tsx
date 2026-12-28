import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sendPlanChat } from '../../../lib/endpoints/endpoints';
import { receive, resetFakeSocket } from '../../../test/environment/fake-socket';
import { flowView } from '../../../test/fixtures/fixtures';
import { LiveBridgeProvider } from '../../shell';
import { MessageBox } from './message-box';

vi.mock('../../../lib/endpoints/endpoints', () => ({ sendPlanChat: vi.fn(), uploadFile: vi.fn() }));
vi.mock('../../../lib/live', async () => (await import('../../../test/environment/fake-socket')).fakeLive());

const TAKEN = { taken: true as const, key: 'run-1', commandId: 'c-1', revision: 1, state: 'working' as const };

beforeEach(() => {
  vi.resetAllMocks();
  resetFakeSocket();
});

describe('MessageBox focus', () => {
  it('takes no focus when it opens and none after a send puts a new box in its place', async () => {
    const user = userEvent.setup({ delay: null });
    const flow = flowView();
    const onChange = vi.fn();
    const answer = { ...flow, commandId: 'c-0', revision: 1, state: 'working' } as const;
    vi.mocked(sendPlanChat).mockResolvedValue(answer);
    render(<MessageBox flow={flow} mode="plan" onChange={onChange} />, { wrapper: LiveBridgeProvider });
    const box = screen.getByRole('textbox', { name: 'Message to the planner' });
    expect(box).not.toHaveFocus();

    await user.click(box);
    await user.paste('split it');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(onChange).toHaveBeenCalledWith(answer));
    const next = screen.getByRole('textbox', { name: 'Message to the planner' });
    expect(next).toHaveValue('');
    expect(next).not.toHaveFocus();
  });
});

describe('MessageBox with a message the server took', () => {
  async function sendTaken(text: string) {
    const user = userEvent.setup({ delay: null });
    const flow = flowView();
    vi.mocked(sendPlanChat).mockResolvedValue(TAKEN);
    render(<MessageBox flow={flow} mode="plan" onChange={vi.fn()} />, { wrapper: LiveBridgeProvider });
    await user.click(screen.getByRole('textbox', { name: 'Message to the planner' }));
    await user.paste(text);
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText(/The message was taken and is still at work/)).toBeInTheDocument();
  }

  const box = () => screen.getByRole('textbox', { name: 'Message to the planner' });

  it('shows the notice, keeps the text, and clears the text when the message ends well', async () => {
    await sendTaken('split it');
    expect(box()).toHaveValue('split it');

    act(() =>
      receive('command', {
        commandId: 'c-1',
        part: { view: { commandId: 'c-1', type: 'plan-chat', state: 'succeeded', value: null, error: null } },
      }),
    );

    await waitFor(() => expect(box()).toHaveValue(''));
    expect(screen.queryByText(/still at work/)).not.toBeInTheDocument();
  });

  it('shows the error and keeps the text when the message fails', async () => {
    await sendTaken('split it');

    act(() =>
      receive('command', {
        commandId: 'c-1',
        part: {
          view: {
            commandId: 'c-1',
            type: 'plan-chat',
            state: 'failed',
            value: null,
            error: { message: 'the planner is gone' },
          },
        },
      }),
    );

    expect(await screen.findByRole('alert')).toHaveTextContent('the planner is gone');
    expect(box()).toHaveValue('split it');
  });
});
