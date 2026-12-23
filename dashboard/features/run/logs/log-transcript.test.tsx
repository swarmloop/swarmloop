import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { LogMessage } from '@contract/readable-log/readable-log';
import { LogTranscript } from './log-transcript';

const note = (text: string): LogMessage => ({ type: 'note', text, code: null });

describe('LogTranscript', () => {
  it('renders each message', () => {
    render(<LogTranscript messages={[note('starting the agent'), note('reading the plan')]} />);

    expect(screen.getByText('starting the agent')).toBeInTheDocument();
    expect(screen.getByText('reading the plan')).toBeInTheDocument();
  });

  it('renders nothing for an empty log', () => {
    const { container } = render(<LogTranscript messages={[]} />);

    expect(container).toBeEmptyDOMElement();
  });

  it('shows the message type in the UI font and a shell block in the monospace font', () => {
    const messages: LogMessage[] = [
      { type: 'assistant', text: 'Running the tests.', code: null },
      { type: 'shell', text: 'npm test\nok', code: 'shell' },
    ];
    const { container } = render(<LogTranscript messages={messages} />);

    const fontOf = (element: Element | null) => getComputedStyle(element as HTMLElement).fontFamily;
    const header = container.firstElementChild?.firstElementChild?.firstElementChild;
    expect(header).toHaveTextContent('assistant');
    expect(fontOf(header ?? null)).not.toContain('--font-mono');
    expect(fontOf(container.querySelector('pre'))).toContain('var(--font-mono)');
  });

  it('asks for earlier output when the person scrolls the log to its top, and only when there is some', () => {
    const loadEarlier = vi.fn();
    const messages = [note('starting the agent')];
    const { container, rerender } = render(<LogTranscript messages={messages} loadEarlier={loadEarlier} />);
    expect(screen.queryByRole('button', { name: 'Show earlier output' })).toBeNull();
    fireEvent.scroll(container.firstElementChild as Element);
    expect(loadEarlier).not.toHaveBeenCalled();

    rerender(<LogTranscript messages={messages} hasEarlier loadEarlier={loadEarlier} />);
    fireEvent.scroll(container.firstElementChild as Element);

    expect(loadEarlier).toHaveBeenCalledTimes(1);
  });

  it('says the transcript was removed only for a run whose files were removed', () => {
    const { rerender } = render(<LogTranscript messages={[]} filesRemoved />);
    expect(screen.getByText(/full transcript was removed with the run.s old files/)).toBeInTheDocument();

    rerender(<LogTranscript messages={[note('starting the agent')]} />);
    expect(screen.queryByText(/removed/)).toBeNull();
  });
});
