import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PHASES } from '@contract/steps/steps';
import { StepBar } from './step-bar';

const WORDS = ['plan', 'implement', 'checks', 'three reviews', 'merge'];

describe('StepBar', () => {
  it('says the five stages in order', () => {
    render(<StepBar phase="planning" />);
    const words = screen.getAllByText(/^(plan|implement|checks|three reviews|merge)$/).map((node) => node.textContent);
    expect(words).toEqual(WORDS);
  });

  it.each(PHASES.map((phase, index) => [phase, WORDS[index]] as const))(
    'marks %s as the current stage',
    (phase, word) => {
      render(<StepBar phase={phase} />);
      const current = screen
        .getAllByText(/^(plan|implement|checks|three reviews|merge)$/)
        .filter((node) => node.dataset.current === 'true');
      expect(current.map((node) => node.textContent)).toEqual([word]);
    },
  );

  it('draws what it is given at the end of the words, after a dot', () => {
    render(<StepBar phase="implementation">sent back 7 times</StepBar>);
    expect(screen.getAllByText('·')).toHaveLength(PHASES.length);
    expect(screen.getByText('sent back 7 times')).toBeInTheDocument();
  });

  it('draws no dot after the words without children', () => {
    render(<StepBar phase="implementation" />);
    expect(screen.getAllByText('·')).toHaveLength(PHASES.length - 1);
  });
});
