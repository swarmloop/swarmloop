import { act, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import MenuList from '@mui/material/MenuList';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FlowView } from '@contract/api';
import { useRobotStrip } from '../../../../lib/appearance/robot-strip';
import { flowView } from '../../../../test/fixtures/fixtures';
import { AccountRobot } from '../../../shell';
import { HIBERNATING, SISYPHUSING } from './lines';
import { RobotStrip, StripView } from './index';

const css = (): string => [...document.querySelectorAll('style')].map((node) => node.textContent ?? '').join('\n');

const returning: FlowView = flowView({
  state: 'working',
  stateReason: null,
  currentStep: 'implement',
  phases: [{ phase: 'implementation', steps: [{ name: 'implement', status: 'running', current: true, attempts: 2 }] }],
  returns: [{ counter: 'review', count: 1, from: 'code-review', to: 'implement', at: '2026-01-01T10:00:00.000Z' }],
});

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  const { result } = renderHook(() => useRobotStrip());
  act(() => result.current[1](true));
  window.localStorage.clear();
});

describe('StripView', () => {
  it('draws the word, the line and the joke of the step it is given', () => {
    render(<StripView step={SISYPHUSING} />);

    const strip = screen.getByTestId('robot-strip');
    expect(strip).toHaveTextContent('Sisyphusing…');
    expect(strip).toHaveTextContent('Almost merged. Then somebody found one more thing.');
    expect(strip).toHaveTextContent('motivation: rolling back');
  });

  it('is hidden from a screen reader, with no link, button or focusable element', () => {
    render(<StripView step={HIBERNATING} />);

    const strip = screen.getByTestId('robot-strip');
    expect(strip).toHaveAttribute('aria-hidden', 'true');
    expect(strip.querySelector('svg')).toHaveAttribute('focusable', 'false');
    expect(strip.querySelectorAll('a, button, input, [tabindex], [href]')).toHaveLength(0);
  });

  it('stops its movement under reduced motion, and its movement has the keyframes of the drawing', () => {
    render(<StripView step={SISYPHUSING} />);

    expect(css()).toMatch(/prefers-reduced-motion: reduce\)\s*\{[^}]*animation:\s*none/);
    expect(css()).toContain('@keyframes hill');
  });

  it('stacks the scene above the lines by the card width, a container query, not by the window width', () => {
    render(<StripView step={SISYPHUSING} />);

    expect(css()).toMatch(/@container \(max-width:\s*640px\)/);
  });
});

describe('RobotStrip', () => {
  it('is removed when the choice is turned off and comes back when it is turned on', () => {
    const choice = renderHook(() => useRobotStrip());
    render(<RobotStrip flow={returning} />);
    expect(screen.getByTestId('robot-strip')).toHaveTextContent('Sisyphusing…');

    act(() => choice.result.current[1](false));
    expect(screen.queryByTestId('robot-strip')).toBeNull();

    act(() => choice.result.current[1](true));
    expect(screen.getByTestId('robot-strip')).toBeInTheDocument();
  });

  it('draws nothing, not even an empty room, for a run that shows no strip', () => {
    const { container } = render(<RobotStrip flow={flowView({ state: 'failed', stateReason: null })} />);

    expect(container).toBeEmptyDOMElement();
  });

  it('the Robot row of the account menu turns the strip off and on, clicked from the menu', async () => {
    const user = userEvent.setup({ delay: null });
    render(
      <>
        <MenuList>
          <AccountRobot />
        </MenuList>
        <RobotStrip flow={returning} />
      </>,
    );
    expect(screen.getByTestId('robot-strip')).toBeInTheDocument();

    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Robot' }));
    expect(screen.queryByTestId('robot-strip')).toBeNull();

    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Robot' }));
    expect(screen.getByTestId('robot-strip')).toBeInTheDocument();
  });
});
