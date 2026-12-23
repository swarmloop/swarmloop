import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { LogMessage } from '@contract/readable-log/readable-log';
import { LegacyLog } from './step-document-parts';

describe('LegacyLog', () => {
  it('shows the messages it is given under its legacy caption', () => {
    const messages: LogMessage[] = [
      { type: 'note', text: 'starting the agent', code: null },
      { type: 'shell', text: 'npm test\nok', code: 'shell' },
    ];

    render(<LegacyLog messages={messages} />);

    expect(screen.getByText('legacy: details not recorded')).toBeInTheDocument();
    expect(screen.getByText('starting the agent')).toBeInTheDocument();
    expect(screen.getByText(/npm test/)).toBeInTheDocument();
  });
});
