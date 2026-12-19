import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { stateWord, type StateWord } from '@contract/states/state-words';
import { RunStateIcon } from './state-icon';

const working: StateWord = { word: 'Working', tone: 'working', icon: 'working', tip: '' };
const person: StateWord = { word: 'Waiting for you', tone: 'person', icon: 'person', tip: 'Answer the questions' };

const pending: StateWord = { word: 'Waiting to start', tone: 'working', icon: 'pending', tip: '' };

describe('RunStateIcon', () => {
  it('renders the pending icon labelled with its word', () => {
    render(<RunStateIcon view={pending} />);

    expect(screen.getByRole('img', { name: 'Waiting to start' })).toBeInTheDocument();
  });

  it('carries the word in the label and the tooltip', async () => {
    render(<RunStateIcon view={working} />);

    const icon = screen.getByRole('img', { name: 'Working' });
    await userEvent.setup({ delay: null }).hover(icon);

    expect(await screen.findByRole('tooltip')).toHaveTextContent('Working');
  });

  it('adds the tip to the word', () => {
    render(<RunStateIcon view={person} />);

    expect(screen.getByRole('img', { name: 'Waiting for you: Answer the questions' })).toBeInTheDocument();
  });

  it('shows the word of a run waiting on a person that a git rule of the repository stopped', () => {
    const reason = { code: 'GIT_RULES', message: 'title must start with a ticket refuses feat: add x' };
    render(<RunStateIcon view={stateWord('waiting', reason, {}, (iso) => iso)} />);

    expect(
      screen.getByRole('img', {
        name: 'Waits for you: a git rule of the repository: title must start with a ticket refuses feat: add x',
      }),
    ).toBeInTheDocument();
  });

  it('colors the icon by the tone', () => {
    render(
      <>
        <RunStateIcon view={working} />
        <RunStateIcon view={person} />
      </>,
    );

    const [first, second] = screen.getAllByRole('img');
    expect(getComputedStyle(first).color).not.toBe('');
    expect(getComputedStyle(first).color).not.toBe(getComputedStyle(second).color);
  });
});

describe('RunStateIcon working, retrying and not started', () => {
  it('renders the pulsing dot for a working run, not Autorenew', () => {
    render(<RunStateIcon view={working} />);

    const icon = screen.getByRole('img', { name: 'Working' });
    expect(icon.querySelector('circle')?.getAttribute('fill')).toBe('currentColor');
    expect(icon.getAttribute('data-testid')).not.toBe('AutorenewIcon');
    expect(icon.querySelector('circle')?.getAttribute('r')).toBe('8');
  });

  it('draws running work in the active blue and the other tones in their own colour', () => {
    render(
      <>
        <RunStateIcon view={working} />
        <RunStateIcon view={person} />
      </>,
    );

    expect(getComputedStyle(screen.getByRole('img', { name: 'Working' })).color).toBe('var(--chart-active)');
    expect(getComputedStyle(screen.getByRole('img', { name: /Waiting for you/ })).color).not.toBe(
      'var(--chart-active)',
    );
  });

  it('keeps its own icon for a retrying run', () => {
    render(<RunStateIcon view={{ word: 'Retrying', tone: 'working', icon: 'retrying', tip: '' }} />);

    expect(screen.getByRole('img', { name: 'Retrying' }).getAttribute('data-testid')).toBe('ReplayIcon');
  });

  it('draws the hollow circle for a not started state', () => {
    render(<RunStateIcon view={{ word: 'Not started', tone: 'neutral', icon: 'not-started', tip: '' }} />);

    expect(screen.getByRole('img', { name: 'Not started' }).querySelector('circle')).toHaveAttribute('fill', 'none');
  });
});
