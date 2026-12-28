import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { NEEDS_ANSWERS, REASON } from '@contract/reasons/reason-words';
import { flowView } from '../../../../test/fixtures/fixtures';
import { WaitCard } from './wait-card';

const waiting = (code: string, on: 'person' | 'planner' | 'outside', sentence: string) =>
  flowView({ state: 'waiting', stateReason: { code, message: sentence, on }, sentence });

describe('WaitCard', () => {
  it('says a wait on a person needs them', () => {
    render(<WaitCard flow={waiting(NEEDS_ANSWERS, 'person', 'Answer the open questions.')} />);

    expect(screen.getByText('Waits for your answer')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Answer in Planner →' })).toBeInTheDocument();
    expect(screen.getByText('needs you')).toBeInTheDocument();
    expect(screen.getByText('Answer the open questions.')).toBeInTheDocument();
  });

  it('says a wait on a planner goes on by itself', () => {
    render(<WaitCard flow={waiting('ASKS_PLANNER', 'planner', 'Waiting for its planner.')} />);

    expect(screen.getByText('Waits for its planner')).toBeInTheDocument();
    expect(screen.getByText('goes on by itself')).toBeInTheDocument();
  });

  it('titles a passed-on run with the reason the planner gave', () => {
    render(<WaitCard flow={waiting(REASON.passedOn, 'person', 'The planner passed this run on to you.')} />);

    expect(screen.getByText('Passed on to you')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Answer in Planner →' })).not.toBeInTheDocument();
  });

  it.each([
    ['RUNTIME_LIMIT', 'Waits for its agent'],
    ['DOCKER_UNAVAILABLE', 'Waits for Docker'],
    ['HOST_UNAVAILABLE', 'Waits for the code host'],
  ])('titles %s by what it waits for, and says it is tried again by itself', (code, title) => {
    render(<WaitCard flow={waiting(code, 'outside', 'It waits.')} />);

    expect(screen.getByText(title)).toBeInTheDocument();
    expect(screen.getByText('tried again by itself')).toBeInTheDocument();
  });

  it('shows the sentence of a working run whose command waits for its running step', () => {
    const sentence = 'Replay waits for the running implement step to end.';
    render(
      <WaitCard
        flow={flowView({ state: 'working', stateReason: { code: REASON.leaving, message: sentence }, sentence })}
      />,
    );

    expect(screen.getByText('goes on by itself')).toBeInTheDocument();
    expect(screen.getByText(sentence)).toBeInTheDocument();
  });

  it('draws nothing for a run that works', () => {
    const { container } = render(<WaitCard flow={flowView()} />);

    expect(container).toBeEmptyDOMElement();
  });
});
