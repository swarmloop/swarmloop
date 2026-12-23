import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactNode, useEffect } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { StepEvent } from '@contract/steps/step-events';
import { StepDocuments } from '../flow/step-detail/step-documents';
import { getDocument, getRunTranscript } from '../../../lib/endpoints/endpoints';
import { receive } from '../../../test/environment/fake-socket';
import { LiveBridgeProvider, useLiveActions } from '../../shell';
import { transcriptMessage, transcriptPage, visitView } from '../../../test/fixtures/fixtures';
import { QueryWrapper } from '../../../test/render/query-wrapper';
import { commandEvents, stepEvent } from '../../../test/fixtures/step-events';
import type { AgentRole } from './cards/agent-card';
import { TranscriptFeed } from './feed';
import { issueLinks } from './model/model';

vi.mock('../../../lib/endpoints/endpoints', () => ({ getDocument: vi.fn(), getRunTranscript: vi.fn() }));
vi.mock('../../../lib/live', async () => (await import('../../../test/environment/fake-socket')).fakeLive());

function Watching({ children }: { children: ReactNode }) {
  const { watchRun } = useLiveActions();
  useEffect(() => watchRun('run-1'), [watchRun]);
  return children;
}

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryWrapper>
      <LiveBridgeProvider>
        <Watching>{children}</Watching>
      </LiveBridgeProvider>
    </QueryWrapper>
  );
}

const launch = { runtime: 'claude', model: 'opus', tools: 'write' as const, chatId: null, resumed: false };
const requirements = JSON.stringify({
  prompt: '# Run lifecycle l13: one command path\n\nMore text.',
  tickets: [{ key: 'PROJ-30', summary: 'Ship the field', url: 'https://jira.example/browse/PROJ-30' }],
  plan: { name: 'Plan', overview: 'Do it in two steps.', items: ['first item', 'second item'], decision: 'approve' },
});

/** A command that ran inside an activity. */
function inActivity(seq: number, span: string, parent: string, args: string[], executable = 'git'): StepEvent[] {
  return commandEvents(seq, span, { executable, args }).map((event) => ({ ...event, parentSpanId: parent }));
}

/** One attempt that holds an event of every kind the window shows. */
function fixtureRun(): StepEvent[] {
  const tools = Array.from({ length: 10 }, (_, index) =>
    stepEvent(20 + index, {
      kind: 'agent.tool',
      tool: 'shell',
      target: `npm run step-${index}`,
      status: 'ok',
      durationMs: 1200,
      resultLine: 'exit 0',
    }),
  );
  return [
    stepEvent(1, {
      kind: 'attempt.started',
      stepKind: 'agent',
      agent: { ...launch, mode: 'agent', tools: 'write', timeLimitMs: 1, session: 'fresh' },
    }),
    stepEvent(2, {
      kind: 'input.received',
      name: 'requirements',
      inputKind: 'requirements',
      documentId: 12112,
      summary: 'PROJ-30 Ship the field',
      meta: '1 tickets · plan: 2 items · plan approved',
    }),
    stepEvent(3, {
      kind: 'input.received',
      name: 'pipelineRef',
      inputKind: 'pipeline_ref',
      documentId: 'absent',
      summary: 'absent',
    }),
    stepEvent(4, { kind: 'handoff.received', handoffId: 77, issueIds: ['i-1'], from: 'pipeline' }),
    stepEvent(5, { kind: 'activity.started', spanId: 'act', title: 'Check out feature/ship-the-field' }),
    ...inActivity(6, 'c1', 'act', ['-C', '/app/worktrees/PROJ-30/swarmloop', 'branch', '--show-current']),
    ...inActivity(8, 'c2', 'act', ['-C', '/app/worktrees/PROJ-30/swarmloop', 'rev-parse', 'HEAD']),
    ...inActivity(10, 'c3', 'act', [
      '-C',
      '/app/worktrees/PROJ-30/swarmloop',
      'switch',
      '-c',
      'feature/ship-the-field',
    ]),
    stepEvent(12, {
      kind: 'activity.finished',
      spanId: 'act',
      title: 'Check out feature/ship-the-field',
      result: 'on feature/ship-the-field at a1b2c3d',
      failed: false,
      durationMs: 900,
    }),
    ...commandEvents(13, 'r1', {
      executable: 'git',
      args: ['-C', '/app/worktrees/PROJ-30/swarmloop', 'status', '--porcelain'],
    }),
    ...commandEvents(15, 'r2', { executable: 'git', args: ['rev-parse', 'HEAD'] }),
    stepEvent(17, {
      kind: 'session.changed',
      session: 'new chat',
      runtime: 'claude',
      model: 'opus',
      reason: 'no stored chat',
    }),
    stepEvent(18, {
      kind: 'context.manifest',
      sections: [
        { heading: 'prompt', size: 2283 },
        { heading: 'Requirements', size: 416 },
      ],
      artifacts: ['/work/swarmloop'],
      cut: [],
    }),
    stepEvent(19, { kind: 'agent.launched', ...launch }),
    ...tools,
    stepEvent(30, { kind: 'agent.message', text: 'All steps ran.', chars: 14 }),
    stepEvent(31, { kind: 'agent.finished', ...launch, killReason: null, tokensIn: 3000, tokensOut: 900, usd: 0.4 }),
    stepEvent(32, {
      kind: 'http.call',
      method: 'GET',
      url: 'https://jira.example/rest/api/2/issue/PROJ-30',
      statusCode: 200,
      durationMs: 340,
    }),
    stepEvent(33, {
      kind: 'artifact.produced',
      artifactKind: 'plan',
      documentId: 123,
      summary: 'plan: 2 checklist items: first item',
    }),
    stepEvent(34, {
      kind: 'issue.opened',
      issueId: 'i-1',
      source: 'pipeline',
      title: 'unit failed',
      line: 'expected 1 got 2',
      returnedTo: 'implement',
    }),
    stepEvent(35, { kind: 'issue.resolved', issueId: 'i-1', evidence: 'pipeline a-2' }),
    stepEvent(36, {
      kind: 'handoff.sent',
      handoffId: 78,
      targetStep: 'code-review',
      artifactKinds: ['implementation'],
      issueIds: [],
      summaries: ['added the field'],
    }),
    stepEvent(37, {
      kind: 'attempt.finished',
      route: 'ok',
      summary: 'implement done',
      facts: { details: ['checks: 8 of 8 passed'] },
    }),
    stepEvent(38, { kind: 'attempt.interrupted', route: 'wait', summary: 'stopped by a person' }),
  ];
}

function feed(events: StepEvent[], role: AgentRole | null = null) {
  return render(<TranscriptFeed runKey="run-1" events={events} issues={issueLinks(events)} role={role} />, {
    wrapper: QueryWrapper,
  });
}

const ISO = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

describe('the step window for a fixture run', () => {
  it('has no raw id, bracket, timestamp or absolute path as the main line of any card', () => {
    feed(fixtureRun());

    const mains = screen.getAllByTestId('card-main').map((node) => node.textContent ?? '');
    expect(mains.length).toBeGreaterThan(8);
    for (const text of mains) {
      expect(text).not.toMatch(/document \d+/);
      expect(text).not.toMatch(/handoff \d+/);
      expect(text).not.toMatch(/^[[{]/);
      expect(text).not.toMatch(ISO);
      expect(text).not.toMatch(/\/app\/|\/work\/|\/checkouts\//);
    }
    const whole = screen.getByTestId('transcript-feed').textContent ?? '';
    expect(whole).not.toMatch(ISO);
    expect(whole).not.toContain('{');
    expect(whole).not.toMatch(/\/app\/|\/checkouts\//);
  });

  it('shows no read-only git query as a top-level card, only a count', () => {
    feed(fixtureRun());

    const whole = screen.getByTestId('transcript-feed').textContent ?? '';
    expect(whole).not.toMatch(/rev-parse|--show-current|status --porcelain|show-ref|merge-base|ls-tree/);
    expect(screen.getByText('2 git reads')).toBeInTheDocument();
  });

  it('shows the branch as one activity card whose commands open on request, with the repo name for the path', async () => {
    const user = userEvent.setup({ delay: null });
    feed(fixtureRun());

    expect(screen.getByText('Check out feature/ship-the-field')).toBeInTheDocument();
    expect(screen.getByText('on feature/ship-the-field at a1b2c3d')).toBeInTheDocument();
    expect(screen.getByText(/2 git reads · 1 commands|1 commands · 2 git reads/)).toBeInTheDocument();
    expect(screen.queryByText(/switch -c/)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Show commands' }));

    expect(screen.getByText('git -C swarmloop switch -c feature/ship-the-field')).toBeInTheDocument();
  });

  it('never shows an activity that did not finish as running once the visit ended', () => {
    const events = [stepEvent(1, { kind: 'activity.started', spanId: 'a', title: 'Server checks' })];
    const view = render(<TranscriptFeed runKey="run-1" events={events} live={false} />, { wrapper: QueryWrapper });

    expect(screen.getByText('Server checks')).toBeInTheDocument();
    expect(screen.getByText('ended')).toBeInTheDocument();
    expect(screen.queryByText(/running/)).not.toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();

    view.rerender(<TranscriptFeed runKey="run-1" events={events} live />);

    expect(screen.getByText('running')).toBeInTheDocument();
  });

  it('leaves the activity cards out when the window lists its commands itself', () => {
    const events = [stepEvent(1, { kind: 'activity.started', spanId: 'a', title: 'Server checks' })];
    render(<TranscriptFeed runKey="run-1" events={events} live={false} activities={false} />, {
      wrapper: QueryWrapper,
    });

    expect(screen.queryByText('Server checks')).not.toBeInTheDocument();
  });

  it('shows what the attempt came to, and the changed files and the checks of an implement attempt', () => {
    feed(fixtureRun());

    expect(screen.getByText('Done, next: code-review · checks: 8 of 8 passed')).toBeInTheDocument();
    expect(screen.getAllByText('Stopped: stopped by a person')).toHaveLength(2);
  });

  it('words the cards of the table in sentences', () => {
    feed(fixtureRun());

    expect(screen.getByText('Jira: read PROJ-30')).toBeInTheDocument();
    expect(screen.getByText('plan: 2 checklist items: first item')).toBeInTheDocument();
    expect(screen.getByText('Passed to code-review')).toBeInTheDocument();
    expect(screen.getByText('added the field')).toBeInTheDocument();
    expect(screen.getByText('From pipeline: 1 issues')).toBeInTheDocument();
    expect(screen.getByText(/Resolved in attempt 1: pipeline passed/)).toBeInTheDocument();
    expect(screen.getByText('returned to implement')).toBeInTheDocument();
    expect(screen.getByText('Watched branch is not available')).toBeInTheDocument();
  });

  it('folds the session into the agent card, and shows the cost in its footer', () => {
    feed(fixtureRun());

    expect(screen.getByText('claude · opus · new chat: no stored chat')).toBeInTheDocument();
    expect(screen.getByText(/3k in · 900 out · \$0\.40/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show context' })).not.toBeInTheDocument();
  });

  it('opens the launch context of the agent from Prompt and context, and has no button without one', async () => {
    const user = userEvent.setup({ delay: null });
    feed(fixtureRun());

    await user.click(screen.getByRole('button', { name: 'Prompt and context' }));
    const dialog = screen.getByRole('dialog', { name: 'Prompt and context' });
    expect(
      within(dialog).getByText('Context: prompt 2.3k chars, requirements 0.4k, workspace: swarmloop'),
    ).toBeInTheDocument();
    expect(within(dialog).getByText('claude · opus · new chat: no stored chat')).toBeInTheDocument();

    cleanup();
    feed([stepEvent(1, { kind: 'agent.launched', ...launch })]);
    expect(screen.queryByRole('button', { name: 'Prompt and context' })).not.toBeInTheDocument();
  });

  it('names the role, runtime and model of the agent, and the subtask tier', () => {
    feed(fixtureRun(), { role: 'review', tier: 'main' });
    expect(screen.getByText('review · claude · opus · new chat: no stored chat')).toBeInTheDocument();
    cleanup();
    feed(fixtureRun(), { role: 'implement', tier: 'subtask' });
    expect(screen.getByText('implement · claude · opus · subtask · new chat: no stored chat')).toBeInTheDocument();
  });

  it('lists the tools the step had under the agent line', () => {
    feed([stepEvent(1, { kind: 'agent.launched', ...launch, tools: 'read' })]);
    expect(screen.getByText('tools: read, search, Bash')).toBeInTheDocument();
    cleanup();
    feed([stepEvent(1, { kind: 'agent.launched', ...launch, tools: 'plan' })]);
    expect(screen.getByText('tools: read, search, Bash, skills')).toBeInTheDocument();

    feed([stepEvent(1, { kind: 'agent.launched', ...launch, tools: 'write' })]);
    expect(screen.getByText('tools: all')).toBeInTheDocument();
  });

  it('shows a failed agent tool as a row with a failed mark and its result when opened, and no problem', async () => {
    feed([
      stepEvent(1, { kind: 'agent.launched', ...launch }),
      stepEvent(2, {
        kind: 'agent.tool',
        tool: 'shell',
        target: 'npm test',
        status: 'failed',
        durationMs: 1200,
        resultLine: 'exit 1',
      }),
    ]);

    const row = screen.getByRole('button', { name: /npm test/ });
    expect(within(row).getByRole('img', { name: 'failed' })).toBeInTheDocument();
    expect(row).toHaveTextContent('1s');
    await userEvent.setup({ delay: null }).click(row);
    expect(screen.getByText('exit 1')).toBeInTheDocument();
    expect(screen.queryByRole('article', { name: /Error/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /problem/ })).not.toBeInTheDocument();
  });

  it('lists every tool call in order as a row, with the message of the agent as a line of its own', () => {
    feed(fixtureRun());

    const listed = screen.getAllByRole('button', { name: /npm run step-/ }).map((node) => node.textContent ?? '');
    expect(listed).toHaveLength(10);
    expect(listed.map((text) => /step-(\d)/.exec(text)?.[1])).toEqual([
      '0',
      '1',
      '2',
      '3',
      '4',
      '5',
      '6',
      '7',
      '8',
      '9',
    ]);
    expect(screen.getByText('All steps ran.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /show all/ })).not.toBeInTheDocument();
  });

  it('says that tool details are not available when a runtime recorded only messages', () => {
    feed([
      stepEvent(1, { kind: 'agent.launched', ...launch, runtime: 'other' }),
      stepEvent(2, { kind: 'agent.message', text: 'I changed the config.', chars: 21 }),
      stepEvent(3, {
        kind: 'agent.finished',
        ...launch,
        runtime: 'other',
        killReason: null,
        tokensIn: 1,
        tokensOut: 1,
        usd: 0,
      }),
    ]);

    expect(screen.getByText('tool details not available from other')).toBeInTheDocument();
  });

  it('shows no card for a stored host suspension', () => {
    const tool = (seq: number, target: string) =>
      stepEvent(seq, {
        kind: 'agent.tool',
        tool: 'shell',
        target,
        status: 'ok',
        durationMs: 1200,
        resultLine: 'exit 0',
      });
    feed([
      stepEvent(1, { kind: 'agent.launched', ...launch }),
      tool(2, 'npm run first'),
      stepEvent(3, { kind: 'host.suspended', durationMs: 40 * 60_000 }),
      tool(4, 'npm run second'),
    ]);

    expect(screen.getByText(/npm run first/)).toBeInTheDocument();
    expect(screen.getByText(/npm run second/)).toBeInTheDocument();
    expect(screen.queryByText(/Host suspended/)).toBeNull();
    expect(screen.queryByText(/not counted/)).toBeNull();
  });

  it('turns the kill reason of an agent into a problem card', () => {
    feed([
      stepEvent(1, { kind: 'agent.launched', ...launch }),
      stepEvent(2, { kind: 'agent.finished', ...launch, killReason: 'time limit', tokensIn: 1, tokensOut: 1, usd: 0 }),
    ]);

    expect(screen.getByRole('article', { name: 'Error: killed: time limit' })).toBeInTheDocument();
  });
});

describe('the requirements input card', () => {
  const stored = { kind: 'requirements', body: requirements, createdAt: '2026-01-01T00:00:00.000Z' };

  it('shows the ticket as its title, one meta line, and the structured document on request', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(getDocument).mockResolvedValue(stored);
    feed(fixtureRun().slice(0, 3));

    expect(screen.getAllByText('Requirements').length).toBeGreaterThan(0);
    expect(screen.getByText('PROJ-30 Ship the field')).toBeInTheDocument();
    expect(screen.getByText('1 tickets · plan: 2 items · plan approved')).toBeInTheDocument();
    expect(screen.getByText('document 12112')).toBeInTheDocument();
    expect(screen.queryByText('first item')).not.toBeInTheDocument();

    await user.click(screen.getAllByRole('button', { name: 'Show document' })[0]);

    expect(await screen.findByRole('link', { name: 'PROJ-30 Ship the field' })).toHaveAttribute(
      'href',
      'https://jira.example/browse/PROJ-30',
    );
    expect(screen.getByRole('heading', { name: 'Run lifecycle l13: one command path' })).toBeInTheDocument();
    const list = within(screen.getByRole('list', { name: 'Plan checklist' }));
    expect(list.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['☐ first item', '☐ second item']);
    expect(screen.getByText('Do it in two steps.')).toBeInTheDocument();
  });

  it('shows the first line of the prompt as its title for a run with only a prompt', () => {
    feed([
      stepEvent(1, {
        kind: 'input.received',
        name: 'requirements',
        inputKind: 'requirements',
        documentId: 5,
        summary: 'Run lifecycle l13: one command path',
        meta: 'plan not approved yet',
      }),
    ]);

    expect(screen.getByText('Run lifecycle l13: one command path')).toBeInTheDocument();
    expect(screen.getByText('plan not approved yet')).toBeInTheDocument();
  });
});

describe('a running agent step with events', () => {
  const events = [
    stepEvent(1, {
      kind: 'attempt.started',
      stepKind: 'agent',
      agent: { ...launch, mode: 'agent', tools: 'write', timeLimitMs: 1, session: 'fresh' },
    }),
    stepEvent(2, { kind: 'agent.launched', ...launch }),
  ];

  function documents() {
    return (
      <StepDocuments
        runKey="run-1"
        events={events}
        issues={new Map()}
        shownChecks={[]}
        check={null}
        setCheck={vi.fn()}
        visit={visitView({
          status: 'running',
          attemptId: 'att-1',
          exchanges: [{ id: 4, model: 'claude-opus', durationMs: 2500 }],
        })}
        step="implement"
        filesRemoved={false}
        logs={[]}
        document=""
        now={0}
      />
    );
  }

  it('shows the raw log from the stored events as the transcript parts add blocks with no request, and the exchanges', async () => {
    vi.mocked(getRunTranscript).mockResolvedValueOnce(transcriptPage([transcriptMessage(1, 'starting the agent')]));
    render(documents(), { wrapper: Wrapper });

    expect(await screen.findByText('starting the agent')).toBeInTheDocument();
    expect(screen.getByText(/claude-opus · /)).toBeInTheDocument();

    act(() =>
      receive('transcript', {
        key: 'run-1',
        step: 'implement',
        attempt: 'att-1',
        part: { appended: [transcriptMessage(2, 'reading the plan')] },
      }),
    );

    expect(await screen.findByText(/reading the plan/)).toBeInTheDocument();
    expect(getRunTranscript).toHaveBeenCalledTimes(1);
  });
});
