import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { QuestionCard } from './question-card';

describe('QuestionCard', () => {
  const parts = {
    decide: 'Which database?',
    sides: [
      { who: 'run planner', text: 'Use sqlite.' },
      { who: 'run planner', text: 'Or postgres.' },
    ],
    full: '',
    askedAt: '2026-01-01T00:00:00.000Z',
    asker: 'research',
  };
  const attachments = [
    { id: 'run-1440x900.png', name: 'run-1440x900.png', size: 3, path: '/files/run-1/images/plan/run-1440x900.png' },
    { id: 'run-390x844.png', name: 'run-390x844.png', size: 3, path: '/files/run-1/images/plan/run-390x844.png' },
  ];

  it('shows two sides that share a who', () => {
    render(<QuestionCard item={{ label: 'Which database?', parts }} />);

    expect(screen.getAllByText('run planner')).toHaveLength(2);
    expect(screen.getByText('Use sqlite.')).toBeInTheDocument();
    expect(screen.getByText('Or postgres.')).toBeInTheDocument();
  });

  it('keeps the line breaks of the question and its explanation', () => {
    render(<QuestionCard item={{ label: 'Q', parts: { ...parts, decide: 'Approve?\n\nWhat to change.' } }} />);

    expect(screen.getByText(/Approve\?/)).toHaveStyle({ whiteSpace: 'pre-line' });
  });

  it('says who asks', () => {
    render(<QuestionCard item={{ label: 'Which database?', parts }} />);

    expect(screen.getByText('Research asks')).toBeInTheDocument();
  });

  it('shows the pictures of a question under it and opens one full size', async () => {
    const { container } = render(
      <QuestionCard item={{ label: 'Which database?', parts: { ...parts, attachments } }} />,
    );

    const first = screen.getByRole('button', { name: 'run-1440x900.png' });
    expect(screen.getByRole('button', { name: 'run-390x844.png' })).toBeInTheDocument();
    const sources = [...container.querySelectorAll('img')].map((image) => image.getAttribute('src'));
    expect(sources).toEqual(attachments.map((file) => `/swarmloop-api${file.path}`));
    expect(screen.getByText('Or postgres.').compareDocumentPosition(first)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(first.compareDocumentPosition(screen.getByText(/^Asked /))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

    await userEvent.click(screen.getByRole('button', { name: 'run-390x844.png' }));
    const dialog = screen.getByRole('dialog', { name: 'run-390x844.png' });
    expect(within(dialog).getByRole('img', { name: 'run-390x844.png' })).toHaveAttribute(
      'src',
      '/swarmloop-api/files/run-1/images/plan/run-390x844.png',
    );
  });

  it("names a picture by its words and pages through the question's series", async () => {
    const words = [
      { ...attachments[0], label: 'New look: Home, computer, light', pair: 'home' },
      { ...attachments[1], label: 'Now: Home, computer, light', pair: 'home' },
    ];
    render(<QuestionCard item={{ label: 'Which database?', parts: { ...parts, attachments: words } }} />);

    expect(screen.queryByRole('button', { name: 'run-1440x900.png' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Now: Home, computer, light' }));
    const dialog = screen.getByRole('dialog', { name: 'Now: Home, computer, light' });
    expect(within(dialog).getByText('2 of 2')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Previous picture' }));
    expect(screen.getByRole('dialog', { name: 'New look: Home, computer, light' })).toBeInTheDocument();
  });

  it('shows no pictures for a question without any', () => {
    const { container } = render(<QuestionCard item={{ label: 'Which database?', parts }} />);

    expect(container.querySelector('img')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('Which database?')).toBeInTheDocument();
    expect(screen.getByText('Use sqlite.')).toBeInTheDocument();
  });
});
