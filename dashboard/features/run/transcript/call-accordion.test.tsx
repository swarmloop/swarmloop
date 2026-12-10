import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getCallTexts } from '../../../lib/endpoints/endpoints';
import { duration } from '../../../lib/format/format';
import { CallAccordion } from './call-accordion';

vi.mock('../../../lib/endpoints/endpoints', () => ({ getCallTexts: vi.fn() }));

const call = { id: 7, model: 'claude-opus', durationMs: 2500 };

function summary() {
  return screen.getByRole('button', { name: `claude-opus · ${duration(2500)}` });
}

describe('CallAccordion', () => {
  beforeEach(() => {
    vi.mocked(getCallTexts).mockReset();
  });

  it('reads nothing until the person opens it, then reads the texts of its call once and shows both', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(getCallTexts).mockResolvedValue({ request: 'list files', response: 'three files' });
    render(<CallAccordion runKey="run-1" call={call} textSize={12} />);

    expect(getCallTexts).not.toHaveBeenCalled();
    await user.click(summary());

    expect(await screen.findByText('list files')).toBeInTheDocument();
    expect(screen.getByText('three files')).toBeInTheDocument();
    expect(getCallTexts).toHaveBeenCalledWith('run-1', 7);

    await user.click(summary());
    await user.click(summary());
    expect(getCallTexts).toHaveBeenCalledTimes(1);
  });

  it('reads the texts again when the launch takes longer than it did when they were read, and only while open', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(getCallTexts)
      .mockResolvedValueOnce({ request: 'list files', response: '' })
      .mockResolvedValue({ request: 'list files', response: 'three files' });
    const view = render(<CallAccordion runKey="run-1" call={call} textSize={12} />);
    await user.click(summary());
    expect(await screen.findByText('list files')).toBeInTheDocument();

    view.rerender(<CallAccordion runKey="run-1" call={{ ...call, durationMs: 4000 }} textSize={12} />);

    expect(await screen.findByText('three files')).toBeInTheDocument();
    expect(getCallTexts).toHaveBeenCalledTimes(2);
  });

  it('says that it is loading while the texts come', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(getCallTexts).mockReturnValue(new Promise(() => undefined));
    render(<CallAccordion runKey="run-1" call={call} textSize={12} />);

    await user.click(summary());

    expect(screen.getByText('Loading the prompt and answer…')).toBeInTheDocument();
  });

  it('shows a failed load in words and loads again the next time it opens', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(getCallTexts)
      .mockRejectedValueOnce(new Error('server unavailable'))
      .mockResolvedValue({ request: 'list files', response: 'three files' });
    render(<CallAccordion runKey="run-1" call={call} textSize={12} />);

    await user.click(summary());
    expect(
      await screen.findByText('The prompt and answer could not be loaded: server unavailable'),
    ).toBeInTheDocument();

    await user.click(summary());
    await user.click(summary());
    expect(await screen.findByText('three files')).toBeInTheDocument();
    expect(getCallTexts).toHaveBeenCalledTimes(2);
  });
});
