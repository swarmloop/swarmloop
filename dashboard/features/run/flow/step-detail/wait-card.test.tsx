import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlanChatEntry } from '@contract/backlog/plan-chat';
import { NEEDS_ANSWERS, REASON } from '@contract/reasons/reason-words';
import { flowView } from '../../../../test/fixtures/fixtures';
import { useConversation } from '../../conversation/use-conversation';
import { WaitCard, WaitedCard } from './wait-card';

vi.mock('../../conversation/use-conversation', () => ({ useConversation: vi.fn() }));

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

const question = (key: string, text: string): PlanChatEntry => ({
  key,
  role: 'planner',
  from: 'implement',
  kind: 'question',
  text,
  at: '2026-01-01T10:00:00.000Z',
  state: 'taken',
});

function conversation(entries: PlanChatEntry[]): void {
  vi.mocked(useConversation).mockReturnValue({
    view: { composer: 'plan', replying: false, entries, revisions: [], questions: [] },
    error: null,
    loading: false,
    retry: vi.fn(),
  });
}

describe('WaitedCard', () => {
  beforeEach(() => vi.mocked(useConversation).mockReset());

  it('shows the questions an implement visit asked, a conflict ask included, and no other visit`s', () => {
    conversation([
      question('ask-implement-attempt-5', 'Which endpoint?'),
      question('ask-implement-conflict-attempt-5', 'Which side wins?'),
      question('ask-implement-attempt-4', 'An earlier visit asked this.'),
    ]);
    render(<WaitedCard runKey="run-1" step="implement" attemptId="attempt-5" />);

    expect(screen.getByText('Waited for the planner')).toBeInTheDocument();
    expect(screen.getByText('Which endpoint?')).toBeInTheDocument();
    expect(screen.getByText('Which side wins?')).toBeInTheDocument();
    expect(screen.queryByText('An earlier visit asked this.')).toBeNull();
    expect(screen.queryByText(/since/)).toBeNull();
    expect(screen.queryByText(/goes on by itself|needs you/)).toBeNull();
  });

  it('shows one question for each reviewer that asked on the code review visit', () => {
    conversation([
      question('ask-code-review-requirements-attempt-2', 'Is the field required?'),
      question('ask-code-review-code-attempt-2', 'Is the retry meant?'),
    ]);
    render(<WaitedCard runKey="run-1" step="code-review" attemptId="attempt-2" />);

    expect(screen.getByText('Is the field required?')).toBeInTheDocument();
    expect(screen.getByText('Is the retry meant?')).toBeInTheDocument();
  });

  it('shows a reviewer visit only its own question', () => {
    conversation([
      question('ask-code-review-requirements-attempt-2', 'Is the field required?'),
      question('ask-code-review-code-attempt-2', 'Is the retry meant?'),
    ]);
    render(<WaitedCard runKey="run-1" step="code-review-code" attemptId="attempt-2" />);

    expect(screen.getByText('Is the retry meant?')).toBeInTheDocument();
    expect(screen.queryByText('Is the field required?')).toBeNull();
  });

  it('draws nothing while the read is under way, when it failed and when no question matches', () => {
    vi.mocked(useConversation).mockReturnValue({ view: null, error: null, loading: true, retry: vi.fn() });
    const loading = render(<WaitedCard runKey="run-1" step="implement" attemptId="attempt-5" />);
    expect(loading.container).toBeEmptyDOMElement();

    vi.mocked(useConversation).mockReturnValue({ view: null, error: 'failed', loading: false, retry: vi.fn() });
    const failed = render(<WaitedCard runKey="run-1" step="implement" attemptId="attempt-5" />);
    expect(failed.container).toBeEmptyDOMElement();

    conversation([question('ask-implement-attempt-4', 'Other visit.')]);
    const none = render(<WaitedCard runKey="run-1" step="implement" attemptId="attempt-5" />);
    expect(none.container).toBeEmptyDOMElement();
  });
});
