import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RepositoryChip } from './repository-chip';

const reading = vi.hoisted(() => ({
  state: 'pending',
  read: null as null | (() => Promise<unknown>),
}));

vi.mock('../../../lib/endpoints/backlog-endpoints', () => ({
  getRepositoryMain: () => reading.read?.() ?? Promise.resolve({ state: reading.state, url: null }),
}));

describe('RepositoryChip', () => {
  afterEach(() => {
    reading.read = null;
  });

  it('sets the repository name in the mono font', () => {
    reading.read = () => new Promise(() => undefined);
    render(<RepositoryChip repository="api" />);

    const chip = screen.getByText('api').closest('.MuiChip-root');
    expect(chip && getComputedStyle(chip).fontFamily).toBe('var(--font-mono)');
  });

  it('shows only the name while the read is pending', () => {
    reading.read = () => new Promise(() => undefined);
    const { container } = render(<RepositoryChip repository="api" />);

    expect(screen.getByText('api')).toBeTruthy();
    expect(container.querySelector('[data-testid="HelpOutlineIcon"]')).toBeNull();
    expect(container.querySelector('svg')).toBeNull();
  });

  it('shows only the name after the read fails', async () => {
    const failed = vi.fn(() => Promise.reject(new Error('down')));
    reading.read = failed;
    const { container } = render(<RepositoryChip repository="api" />);

    await waitFor(() => expect(failed).toHaveBeenCalled());
    await Promise.resolve();
    expect(screen.getByText('api')).toBeTruthy();
    expect(container.querySelector('[data-testid="HelpOutlineIcon"]')).toBeNull();
    expect(container.querySelector('svg')).toBeNull();
  });

  it('says no CI for a main with none', async () => {
    reading.state = 'none';
    render(<RepositoryChip repository="api" />);

    await screen.findByLabelText('api: no CI');
    expect(screen.getByText('api · no CI')).toBeTruthy();
    reading.state = 'pending';
  });

  it('says read only in the label and the aria-label, before no CI', async () => {
    reading.state = 'none';
    render(<RepositoryChip repository="api" readOnly />);

    await screen.findByLabelText('api: no CI, read only');
    expect(screen.getByText('api · read only · no CI')).toBeTruthy();
    reading.state = 'pending';
  });

  it('says read only with the name while the main state is unknown', () => {
    reading.read = () => new Promise(() => undefined);
    render(<RepositoryChip repository="api" readOnly />);

    expect(screen.getByLabelText('api, read only')).toBeTruthy();
    expect(screen.getByText('api · read only')).toBeTruthy();
  });

  it('leaves a written repository without the words', async () => {
    reading.state = 'green';
    render(<RepositoryChip repository="api" readOnly={false} />);

    await screen.findByLabelText('api: main is green');
    expect(screen.getByText('api')).toBeTruthy();
    reading.state = 'pending';
  });

  it.each([
    ['green', 'main is green'],
    ['red', 'main is red'],
    ['none', 'no CI'],
  ])('draws a dot for a %s main with its words', async (state, said) => {
    reading.state = state;
    const { container } = render(<RepositoryChip repository="api" />);

    await screen.findByLabelText(`api: ${said}`);
    expect(container.querySelector('[data-testid="main-dot"]')).not.toBeNull();
    reading.state = 'pending';
  });

  it('shows the pulsing dot while main is running', async () => {
    const { container } = render(<RepositoryChip repository="api" />);

    await screen.findByLabelText('api: main is running');
    expect(container.querySelector('svg circle')).not.toBeNull();
    expect(container.querySelector('[data-testid="AutorenewIcon"]')).toBeNull();
  });
});
