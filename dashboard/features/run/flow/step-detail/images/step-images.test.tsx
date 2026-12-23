import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { RunFilesView } from '@contract/documents/run-files';
import { runFilesView, runImage } from '../../../../../test/fixtures/fixtures';
import { StepImages } from './step-images';

function shown(step: string, files: RunFilesView = runFilesView()) {
  return render(<StepImages files={files} step={step} />);
}

describe('StepImages', () => {
  it('shows the checks screenshots grouped by round, each in words', () => {
    shown('checks');

    const round2 = screen.getByRole('heading', { name: 'Screenshots, round 2' }).parentElement as HTMLElement;
    expect(within(round2).getByRole('button', { name: 'Home, 1440 by 900, light' })).toBeInTheDocument();
    expect(within(round2).getByRole('button', { name: 'Home, 390 by 844, light' })).toBeInTheDocument();
    const round1 = screen.getByRole('heading', { name: 'Screenshots, round 1' }).parentElement as HTMLElement;
    expect(within(round1).getAllByRole('button')).toHaveLength(1);
    expect(screen.queryByText(/mockup/i)).not.toBeInTheDocument();
  });

  it('names the scheme of each picture, so the two pictures of one size can be told apart', () => {
    shown('checks', {
      ...runFilesView(),
      images: [runImage({ scheme: 'light' }), runImage({ scheme: 'dark' })],
    });

    const round1 = screen.getByRole('heading', { name: 'Screenshots, round 1' }).parentElement as HTMLElement;
    expect(within(round1).getByRole('button', { name: 'Home, 1440 by 900, light' })).toBeInTheDocument();
    expect(within(round1).getByRole('button', { name: 'Home, 1440 by 900, dark' })).toBeInTheDocument();
  });

  it('shows the plan its mockups and the implement step its own screenshots', () => {
    const plan = shown('plan');
    expect(screen.getByRole('heading', { name: 'Mockups drawn, round 1' })).toBeInTheDocument();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    plan.unmount();

    shown('implement');
    expect(screen.getByRole('heading', { name: 'Screenshots, round 1' })).toBeInTheDocument();
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  it('shows the plan its drawings under their own words', () => {
    shown('plan', {
      ...runFilesView(),
      images: [runImage({ step: 'plan', round: '1', kind: 'drawing', screen: 'home' })],
    });

    expect(screen.getByRole('heading', { name: 'Pictures drawn, round 1' })).toBeInTheDocument();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Home, 1440 by 900, light' })).toBeInTheDocument();
  });

  it('shows the first step the reference images and the files that are only downloads', () => {
    shown('research');

    expect(screen.getByRole('heading', { name: 'Reference images' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'sketch.png' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /800 by 600/ })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'brief.pdf' })).toHaveAttribute(
      'href',
      '/swarmloop-api/files/run-1/attachments/brief.pdf',
    );
    expect(screen.queryByRole('link', { name: 'sketch.png' })).not.toBeInTheDocument();
  });

  it('shows nothing for a step with no files', () => {
    const { container } = shown('code review');

    expect(container).toBeEmptyDOMElement();
  });
});
