import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getRunFiles } from '../../../../../lib/endpoints/endpoints';
import { runFilesView, runImage } from '../../../../../test/fixtures/fixtures';
import { StepImages } from './step-images';

vi.mock('../../../../../lib/endpoints/endpoints', () => ({ getRunFiles: vi.fn() }));

beforeEach(() => {
  vi.mocked(getRunFiles).mockReset();
  vi.mocked(getRunFiles).mockResolvedValue(runFilesView());
});

function shown(step: string) {
  return render(<StepImages runKey="run-1" step={step} revision="r1" />);
}

describe('StepImages', () => {
  it('shows the checks screenshots grouped by round, each in words', async () => {
    shown('checks');

    const round2 = (await screen.findByRole('heading', { name: 'Screenshots, round 2' })).parentElement as HTMLElement;
    expect(within(round2).getByRole('button', { name: 'Home, 1440 by 900, light' })).toBeInTheDocument();
    expect(within(round2).getByRole('button', { name: 'Home, 390 by 844, light' })).toBeInTheDocument();
    const round1 = screen.getByRole('heading', { name: 'Screenshots, round 1' }).parentElement as HTMLElement;
    expect(within(round1).getAllByRole('button')).toHaveLength(1);
    expect(screen.queryByText(/mockup/i)).not.toBeInTheDocument();
    expect(getRunFiles).toHaveBeenCalledWith('run-1');
  });

  it('names the scheme of each picture, so the two pictures of one size can be told apart', async () => {
    vi.mocked(getRunFiles).mockResolvedValue({
      ...runFilesView(),
      images: [runImage({ scheme: 'light' }), runImage({ scheme: 'dark' })],
    });
    shown('checks');

    const round1 = (await screen.findByRole('heading', { name: 'Screenshots, round 1' })).parentElement as HTMLElement;
    expect(within(round1).getByRole('button', { name: 'Home, 1440 by 900, light' })).toBeInTheDocument();
    expect(within(round1).getByRole('button', { name: 'Home, 1440 by 900, dark' })).toBeInTheDocument();
  });

  it('shows the plan its mockups and the implement step its own screenshots', async () => {
    const plan = shown('plan');
    expect(await screen.findByRole('heading', { name: 'Mockups drawn, round 1' })).toBeInTheDocument();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    plan.unmount();

    shown('implement');
    expect(await screen.findByRole('heading', { name: 'Screenshots, round 1' })).toBeInTheDocument();
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  it('shows the first step the reference images and the files that are only downloads', async () => {
    shown('research');

    expect(await screen.findByRole('heading', { name: 'Reference images' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'sketch.png' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /800 by 600/ })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'brief.pdf' })).toHaveAttribute(
      'href',
      '/swarmloop-api/files/run-1/attachments/brief.pdf',
    );
    expect(screen.queryByRole('link', { name: 'sketch.png' })).not.toBeInTheDocument();
  });

  it('shows nothing for a step with no files', async () => {
    const { container } = shown('code review');

    await vi.waitFor(() => expect(getRunFiles).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('shows nothing when the files cannot be read', async () => {
    vi.mocked(getRunFiles).mockRejectedValue(new Error('down'));
    const { container } = shown('checks');

    await vi.waitFor(() => expect(getRunFiles).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});
