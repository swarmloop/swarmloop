import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { getDocument } from '../../../lib/endpoints/endpoints';
import { createTheme } from '@mui/material/styles';
import { stripeColor } from '../../../test/render/card-stripe';
import { QueryWrapper } from '../../../test/render/query-wrapper';
import { commandEvents, stepEvent } from '../../../test/fixtures/step-events';
import { overflowing, narrowViewport } from '../../../test/environment/viewport';
import { interruptionSentence } from '@contract/states/interruption';
import { localTime } from '../../../lib/format/format';
import { TranscriptFeed } from './feed';
import { issueLinks } from './model/model';

vi.mock('../../../lib/endpoints/endpoints', () => ({ getDocument: vi.fn() }));

narrowViewport();

const input = stepEvent(1, {
  kind: 'input.received',
  name: 'plan',
  inputKind: 'plan',
  documentId: 3,
  summary: 'the plan',
});
const artifact = stepEvent(3, {
  kind: 'artifact.produced',
  artifactKind: 'diff',
  documentId: 4,
  summary: 'a diff of 3 files',
});

function feed(events: Parameters<typeof TranscriptFeed>[0]['events']) {
  const view = render(<TranscriptFeed runKey="run-1" events={events} />, { wrapper: QueryWrapper });
  return {
    ...view,
    again: (next: typeof events) => view.rerender(<TranscriptFeed runKey="run-1" events={next} />),
  };
}

function scrollBox() {
  const box = screen.getByTestId('transcript-feed');
  Object.defineProperty(box, 'scrollHeight', { configurable: true, value: 1000 });
  Object.defineProperty(box, 'clientHeight', { configurable: true, value: 100 });
  return box;
}

describe('TranscriptFeed', () => {
  it('shows a failed command as an error with the word, an accessible name, its cause, id and action', () => {
    feed([...commandEvents(1, 's', { executable: 'make', args: ['test'], exitCode: 2, actor: 'server' })]);

    const card = screen.getByRole('article', { name: 'Error: exit code 2' });
    expect(within(card).getByText('Error')).toBeInTheDocument();
    expect(within(card).getByText('exit code 2')).toBeInTheDocument();
    expect(within(card).getByText(/command: make test · id event-1/)).toBeInTheDocument();
    expect(card).toHaveAttribute('id', 'problem-event-1');
  });

  it('puts inputs and actions in seq order under a divider for each attempt', () => {
    const second = { attemptId: 'attempt-2' };
    feed([
      input,
      stepEvent(2, { kind: 'attempt.finished', route: 'return', summary: 'tests failed' }),
      stepEvent(4, { kind: 'attempt.started', stepKind: 'server', agent: null }, second),
      stepEvent(
        5,
        { kind: 'artifact.produced', artifactKind: 'diff', documentId: 4, summary: 'a diff of 3 files' },
        second,
      ),
    ]);

    const dividers = screen.getAllByRole('separator').map((item) => item.textContent);
    expect(dividers).toEqual(['Attempt 1 · first runMoved to return', 'Attempt 2 · run again']);
    const text = screen.getByTestId('transcript-feed').textContent ?? '';
    expect(text.indexOf('the plan')).toBeLessThan(text.lastIndexOf('Moved to return'));
    expect(text.lastIndexOf('Moved to return')).toBeLessThan(text.indexOf('a diff'));
  });

  it('lists every check of the pipeline attempt and opens the annotations of a failed one', async () => {
    const user = userEvent.setup({ delay: null });
    const check = { durationMs: 65000, url: '', summary: '', annotations: [] };
    feed([
      stepEvent(
        2,
        {
          kind: 'attempt.finished',
          route: 'return',
          summary: 'pipeline failed',
          facts: {
            details: ['group/demo: success'],
            checks: [
              { ...check, name: 'ci / lint', app: 'GitHub Actions', status: 'success', url: 'https://ci.example/lint' },
              {
                ...check,
                name: 'Code scanning results',
                app: 'CodeQL',
                status: 'failed',
                summary: '2 new alerts',
                annotations: [
                  { path: 'src/a.ts', line: 3, level: 'failure', title: 'Path injection', message: 'first' },
                  { path: 'src/b.ts', line: 8, level: 'warning', title: '', message: 'second' },
                ],
              },
            ],
          },
        },
        { step: 'pipeline' },
      ),
    ]);

    const list = screen.getByRole('list', { name: 'Checks' });
    expect(within(list).getByText(/ci \/ lint · GitHub Actions · success · 1m/)).toBeInTheDocument();
    expect(within(list).getByRole('link', { name: 'Open ci / lint' })).toHaveAttribute(
      'href',
      'https://ci.example/lint',
    );
    expect(within(list).getByText(/Code scanning results · CodeQL · failed/)).toBeInTheDocument();
    expect(screen.queryByText(/src\/a.ts:3/)).not.toBeInTheDocument();
    expect(within(list).queryByRole('button', { name: /ci \/ lint/ })).not.toBeInTheDocument();

    await user.click(within(list).getByRole('button', { name: 'Show annotations of Code scanning results' }));
    const notes = screen.getByRole('list', { name: 'Annotations of Code scanning results' });
    expect(within(notes).getByText('2 new alerts')).toBeInTheDocument();
    expect(within(notes).getByText('src/a.ts:3 · failure · Path injection: first')).toBeInTheDocument();
    expect(within(notes).getByText('src/b.ts:8 · warning · second')).toBeInTheDocument();
  });

  it('keeps the order when a filter is chosen', () => {
    feed([
      input,
      ...commandEvents(2, 's', { executable: 'make', exitCode: 1, actor: 'server' }),
      stepEvent(4, { kind: 'handoff.received', handoffId: 7, issueIds: ['i'] }),
      artifact,
    ]);

    expect(screen.queryByRole('button', { name: /^(all|inputs|actions|problems)\b/ })).not.toBeInTheDocument();
    const text = screen.getByTestId('transcript-feed').textContent ?? '';
    expect(text.indexOf('the plan')).toBeLessThan(text.indexOf('make'));
    expect(text.indexOf('make')).toBeLessThan(text.indexOf('From pipeline / review'));
  });

  it('shows a chip for the problems that scrolls to the first one', async () => {
    const user = userEvent.setup({ delay: null });
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    feed([
      ...commandEvents(1, 's', { executable: 'make', exitCode: 1, actor: 'server' }),
      ...commandEvents(4, 's', { executable: 'lint', exitCode: 2, actor: 'server' }),
    ]);

    await user.click(screen.getByRole('button', { name: '2 problems' }));
    expect(scroll).toHaveBeenCalledWith({ block: 'center' });
    expect(scroll.mock.contexts[0]).toBe(document.getElementById('problem-event-1'));
  });

  it('keeps a problem card under every filter, so the chip still has its target', async () => {
    const user = userEvent.setup({ delay: null });
    Element.prototype.scrollIntoView = vi.fn();
    feed([...commandEvents(1, 's', { executable: 'make', exitCode: 1, actor: 'server' })]);

    await user.click(screen.getByRole('button', { name: /^Notes/ }));

    expect(screen.getByRole('article', { name: 'Error: exit code 1' })).toHaveAttribute('id', 'problem-event-1');
  });

  it('shows no problem for an answer of a server call or for an agent command that exits non-zero', () => {
    feed([
      ...commandEvents(1, 'a', {
        executable: 'git',
        args: ['config', '--get', 'user.email'],
        exitCode: 1,
        actor: 'server',
        answer: true,
      }),
      ...commandEvents(4, 'b', { executable: 'make', exitCode: 1 }),
    ]);

    expect(screen.queryByRole('article', { name: /Error/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /problem/ })).not.toBeInTheDocument();
    expect(screen.getByText(/make/)).toBeInTheDocument();
  });

  it('shows each command as a row that opens its whole command and output', async () => {
    const user = userEvent.setup({ delay: null });
    feed(commandEvents(1, 's', { executable: 'make', args: ['test'], output: 'all green' }));

    const row = screen.getByRole('button', { name: /make test/ });
    expect(row).toHaveTextContent('Run');
    expect(row).toHaveTextContent('2s');
    expect(screen.queryByText('all green')).not.toBeInTheDocument();
    await user.click(row);
    expect(screen.getByText('all green')).toBeInTheDocument();
    expect(screen.getByText('exit 0 · 2s')).toBeInTheDocument();
  });

  it('does not fold seven commands in a row: every one is its own row', () => {
    feed(
      Array.from({ length: 7 }, (_, index) =>
        commandEvents(index * 3 + 1, `s${index}`, { executable: `tool${index}` }),
      ).flat(),
    );

    expect(screen.getAllByRole('button', { name: /tool\d/ })).toHaveLength(7);
    expect(screen.queryByRole('button', { name: /actions$/ })).not.toBeInTheDocument();
  });

  it('counts each filter and shows only its rows, with the cards under All', async () => {
    const user = userEvent.setup({ delay: null });
    const tool = (seq: number, name: string, target: string) =>
      stepEvent(seq, { kind: 'agent.tool', tool: name, target, status: 'ok', durationMs: 5, resultLine: '' });
    feed([
      input,
      stepEvent(2, {
        kind: 'agent.launched',
        runtime: 'claude',
        model: 'opus',
        tools: 'write',
        chatId: null,
        resumed: false,
      }),
      stepEvent(3, { kind: 'agent.message', text: 'Looking around', chars: 14 }),
      tool(4, 'Edit', 'src/a.ts'),
      ...commandEvents(5, 's', { executable: 'make' }),
    ]);

    expect(screen.getByRole('button', { name: 'All 3' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Commands 1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edits 1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Notes 1' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Edits 1' }));
    expect(screen.getByRole('button', { name: /src\/a\.ts/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /make/ })).not.toBeInTheDocument();
    expect(screen.queryByText('Looking around')).not.toBeInTheDocument();
    expect(screen.queryByText('the plan')).not.toBeInTheDocument();
    expect(window.location.search).toBe('?filter=edits');

    await user.click(screen.getByRole('button', { name: 'Notes 1' }));
    expect(screen.getByText('Looking around')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /src\/a\.ts/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'All 3' }));
    expect(screen.getByText('the plan')).toBeInTheDocument();
    expect(window.location.search).toBe('');
  });

  it('follows new events while the reader is at the bottom', () => {
    const { again } = feed([input]);
    const box = scrollBox();
    box.scrollTop = 0;

    again([input, artifact]);

    expect(box.scrollTop).toBe(1000);
    expect(screen.queryByRole('button', { name: 'New messages' })).not.toBeInTheDocument();
  });

  it('stops following once the reader scrolled up, and offers the new messages instead', async () => {
    const user = userEvent.setup({ delay: null });
    const { again } = feed([input]);
    const box = scrollBox();
    box.scrollTop = 0;
    fireEvent.scroll(box);

    again([input, artifact]);

    expect(box.scrollTop).toBe(0);
    await user.click(screen.getByRole('button', { name: 'New messages' }));
    expect(box.scrollTop).toBe(1000);
    expect(screen.queryByRole('button', { name: 'New messages' })).not.toBeInTheDocument();
  });

  it('shows New messages for a new row while Follow is off, and goes to the bottom when it is turned on', async () => {
    const user = userEvent.setup({ delay: null });
    const { again } = feed([input]);
    const box = scrollBox();
    box.scrollTop = 0;

    await user.click(screen.getByRole('switch', { name: 'Follow' }));
    again([input, artifact]);

    expect(box.scrollTop).toBe(0);
    expect(screen.getByRole('button', { name: 'New messages' })).toBeInTheDocument();
    await user.click(screen.getByRole('switch', { name: 'Follow' }));
    expect(box.scrollTop).toBe(1000);
    expect(screen.queryByRole('button', { name: 'New messages' })).not.toBeInTheDocument();
  });

  it('wraps a long command line and a 5000-line output inside the feed', async () => {
    const user = userEvent.setup({ delay: null });
    const long = 'x'.repeat(400);
    const output = Array.from({ length: 5000 }, (_, index) => `line ${index} ${long}`).join('\n');
    const { container } = feed(commandEvents(1, 's', { executable: 'curl', args: [long], output }));

    expect(screen.queryByText(/line 4999/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Run curl/ }));
    await user.click(screen.getByRole('button', { name: 'Show whole output' }));

    expect(await screen.findByText(/line 4999/)).toBeInTheDocument();
    expect(window.innerWidth).toBe(320);
    // Code scrolls sideways inside its own block and the header cuts a long title with an ellipsis; the rest wraps.
    const clipped = (element: HTMLElement) =>
      element.closest('[data-code]') !== null || getComputedStyle(element).textOverflow === 'ellipsis';
    expect(overflowing(container).filter((element) => !clipped(element))).toEqual([]);
  });

  it('shows no output block for a command whose output is not stored', async () => {
    feed(commandEvents(1, 's', { executable: 'ls' }));

    await userEvent.setup({ delay: null }).click(screen.getByRole('button', { name: /^Run ls/ }));
    expect(screen.queryByRole('button', { name: 'Show whole output' })).not.toBeInTheDocument();
    expect(screen.getByText('exit 0 · 2s')).toBeInTheDocument();
  });

  it('reads each document by its kind when its card opens', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(getDocument).mockImplementation(async (_key, kind) => ({
      kind,
      body: `the ${kind}`,
      createdAt: '2026-01-01T00:00:00.000Z',
    }));
    feed([
      stepEvent(1, { kind: 'artifact.produced', artifactKind: 'plan', documentId: 3, summary: 'a plan' }),
      stepEvent(2, { kind: 'artifact.produced', artifactKind: 'diff', documentId: 4, summary: 'a diff' }),
    ]);

    for (const button of screen.getAllByRole('button', { name: 'Show document' })) {
      await user.click(button);
    }
    await act(async () => {});

    expect(vi.mocked(getDocument).mock.calls).toEqual([
      ['run-1', 'plan'],
      ['run-1', 'diff'],
    ]);
  });

  it('links the input card of a returned issue to the source card and marks it resolved', () => {
    const source = [
      stepEvent(
        1,
        { kind: 'issue.opened', issueId: 'i-1', source: 'pipeline', title: 'lint failed' },
        { step: 'pipeline' },
      ),
      stepEvent(9, { kind: 'issue.resolved', issueId: 'i-1', evidence: 'pipeline a-2' }, { step: 'pipeline' }),
    ];
    const target = [stepEvent(5, { kind: 'handoff.received', handoffId: 3, issueIds: ['i-1'] })];
    render(<TranscriptFeed runKey="run-1" events={target} issues={issueLinks(source)} />, {
      wrapper: QueryWrapper,
    });

    expect(screen.getByText('Input from pipeline / review')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'lint failed' })).toHaveAttribute('href', '#problem-event-1');
    expect(screen.getByText(/resolved/)).toBeInTheDocument();
  });

  it('shows the problem card of an issue and the card of its resolution side by side', () => {
    feed([
      stepEvent(1, { kind: 'issue.opened', issueId: 'i-1', source: 'pipeline', title: 'lint failed' }),
      stepEvent(2, { kind: 'issue.resolved', issueId: 'i-1', evidence: 'pipeline a-2' }),
    ]);

    expect(screen.getByRole('article', { name: 'Error: lint failed' })).toHaveAttribute('id', 'problem-event-1');
    expect(screen.getByText('Issue resolved')).toBeInTheDocument();
  });

  it('shows a handoff that carries issues as returned to its target step', () => {
    const events = [
      stepEvent(
        1,
        {
          kind: 'handoff.sent',
          handoffId: 3,
          targetStep: 'implement',
          artifactKinds: [],
          issueIds: ['i-1'],
        },
        { step: 'pipeline' },
      ),
    ];
    render(<TranscriptFeed runKey="run-1" events={events} />, { wrapper: QueryWrapper });

    expect(screen.getByText('Passed to implement')).toBeInTheDocument();
  });

  it('the process died card is neutral with the sentence', () => {
    const note = { at: '2026-01-01T10:00:00.000Z', relaunched: true };
    render(
      <TranscriptFeed
        runKey="run-1"
        events={[stepEvent(1, { kind: 'attempt.interrupted', route: 'process died', summary: 'process died' })]}
        interruptions={new Map([['attempt-1', note]])}
      />,
      { wrapper: QueryWrapper },
    );

    const card = screen.getByRole('article', { name: /Attempt ended/ });
    expect(within(card).getByText(interruptionSentence(note, localTime))).toBeInTheDocument();
    expect(stripeColor(card)).toBe(createTheme().palette.text.secondary);
    expect(screen.queryByRole('article', { name: /^Error:/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/\d+ problems?/)).not.toBeInTheDocument();
  });

  it('a stopped attempt keeps Stopped: and the warning style', () => {
    const note = { at: '2026-01-01T10:00:00.000Z', relaunched: true };
    render(
      <TranscriptFeed
        runKey="run-1"
        events={[stepEvent(1, { kind: 'attempt.interrupted', route: 'stopped', summary: 'stopped by a person' })]}
        interruptions={new Map([['attempt-1', note]])}
      />,
      { wrapper: QueryWrapper },
    );

    const card = screen.getByRole('article', { name: 'Error: stopped by a person' });
    expect(within(card).getByText('Stopped: stopped by a person')).toBeInTheDocument();
    expect(stripeColor(card)).toBe(createTheme().palette.error.main);
    expect(screen.getByText('1 problem')).toBeInTheDocument();
  });

  it('shows a step label in the UI font and a command with its path in the monospace font', () => {
    feed([
      stepEvent(1, {
        kind: 'agent.launched',
        runtime: 'claude',
        model: 'opus',
        tools: 'write',
        chatId: null,
        resumed: false,
      }),
      stepEvent(2, { kind: 'agent.message', text: 'Looking around', chars: 14 }),
      stepEvent(3, {
        kind: 'agent.tool',
        tool: 'Read',
        target: 'src/app/main.ts',
        status: 'ok',
        durationMs: 5,
        resultLine: '',
      }),
    ]);

    const fontOf = (element: HTMLElement) => getComputedStyle(element).fontFamily;
    expect(fontOf(screen.getByText('Looking around'))).not.toContain('--font-mono');
    const file = screen.getByText('src/app/main.ts');
    expect(fontOf(file)).toContain('var(--font-mono)');
    expect(screen.getByRole('button', { name: /^Read src\/app\/main\.ts/ })).toBeInTheDocument();
  });

  it('shows the note in the top line beside the problems chip', () => {
    render(
      <TranscriptFeed
        runKey="run-1"
        events={commandEvents(1, 's', { executable: 'make', args: ['test'], exitCode: 2, actor: 'server' })}
        note="This step started no container."
      />,
      { wrapper: QueryWrapper },
    );

    const note = screen.getByText('This step started no container.');
    expect(note.parentElement).toContainElement(screen.getByRole('button', { name: /problem/ }));
  });

  it('shows no note line when none is given', () => {
    feed([input]);

    expect(screen.queryByText('This step started no container.')).toBeNull();
  });

  describe('the status line of a live step', () => {
    const quiet = [{ ...input, occurredAt: '2026-01-01T10:00:00.000Z' }];
    const later = Date.parse('2026-01-01T10:05:00.000Z');

    it('says how long the step has been silent', () => {
      render(<TranscriptFeed runKey="run-1" events={quiet} live now={later} />, { wrapper: QueryWrapper });

      expect(screen.getByText('no output for 5 min')).toBeInTheDocument();
    });

    it('says it waits for a free check slot in place of the silence', () => {
      render(<TranscriptFeed runKey="run-1" events={quiet} live now={later} waitsForSlot />, {
        wrapper: QueryWrapper,
      });

      expect(screen.getByText('waits for a free check slot')).toBeInTheDocument();
      expect(screen.queryByText(/no output for/)).toBeNull();
    });
  });
});
