import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sendPlanChat } from '../../../lib/endpoints/endpoints';
import { flowView } from '../../../test/fixtures/fixtures';
import { MessageBox } from './message-box';

vi.mock('../../../lib/endpoints/endpoints', () => ({ sendPlanChat: vi.fn(), uploadFile: vi.fn() }));

beforeEach(() => {
  vi.resetAllMocks();
});

describe('MessageBox focus', () => {
  it('takes no focus when it opens and none after a send puts a new box in its place', async () => {
    const user = userEvent.setup({ delay: null });
    const flow = flowView();
    const onChange = vi.fn();
    vi.mocked(sendPlanChat).mockResolvedValue(flow);
    render(<MessageBox flow={flow} mode="plan" onChange={onChange} />);
    const box = screen.getByRole('textbox', { name: 'Message to the planner' });
    expect(box).not.toHaveFocus();

    await user.click(box);
    await user.paste('split it');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(onChange).toHaveBeenCalledWith(flow));
    const next = screen.getByRole('textbox', { name: 'Message to the planner' });
    expect(next).toHaveValue('');
    expect(next).not.toHaveFocus();
  });
});
