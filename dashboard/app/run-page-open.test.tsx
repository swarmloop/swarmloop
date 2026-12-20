import { act, render, screen, waitFor } from '@testing-library/react';
import { createTheme, ThemeProvider } from '@mui/material/styles';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FlowView } from '@contract/api';
import { RunScreen } from '../features/run';
import { answer } from '../test/fixture-api';
import { emitted, receive, resetFakeSocket } from '../test/environment/fake-socket';
import { fakeIntersectionObserver } from '../test/environment/intersection-observer';
import { mediaWidth } from '../test/environment/viewport';
import { RUN_KEY, runFlow } from '../test/fixtures/run-fixtures';
import { runStep } from '../test/fixtures/run-steps';
import { QueryWrapper } from '../test/render/query-wrapper';
import { DashboardShell } from './dashboard-shell';

vi.mock('../lib/live', async () => (await import('../test/environment/fake-socket')).fakeLive());

const theme = createTheme({ cssVariables: true, colorSchemes: { light: true, dark: true } });

/** The run of the fixture API, finished: the page shows its summary until a step is chosen. */
function finishedFlow(): FlowView {
  return {
    ...runFlow(RUN_KEY),
    status: 'done',
    phases: runFlow(RUN_KEY).phases.map((phase) => ({
      ...phase,
      steps: phase.steps.map((step) => ({ ...step, status: 'done', current: false })),
    })),
  };
}

/** Every request the page sends, as method and address. */
let requests: string[] = [];

/** The fixture API behind `fetch`: it answers each address with its fixture and records what was asked. */
async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).replace(
    '/swarmloop-api',
    '',
  );
  requests.push(`${init?.method ?? 'GET'} ${url}`);
  const { pathname } = new URL(url, 'http://fixture.test');
  const reviewed = pathname === `/runs/${RUN_KEY}/steps/code-review` ? runStep('implement') : undefined;
  const { status, body } =
    pathname === `/runs/${RUN_KEY}`
      ? { status: 200, body: finishedFlow() }
      : reviewed
        ? { status: 200, body: { ...reviewed, step: 'code-review' } }
        : await answer(url);
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function renderRunPage(): void {
  render(
    <ThemeProvider theme={theme}>
      <QueryWrapper>
        <DashboardShell>
          <RunScreen runKey={RUN_KEY} />
        </DashboardShell>
      </QueryWrapper>
    </ThemeProvider>,
  );
}

/** The `step` queries the page asks the server to watch, as its latest message lists them. */
function watchedSteps(): string[] {
  const last = emitted.mock.calls.filter(([name]) => name === 'step').at(-1);
  return ((last?.[1] ?? []) as { step: string }[]).map((query) => query.step);
}

beforeEach(() => {
  requests = [];
  resetFakeSocket();
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
  window.history.pushState(null, '', `/runs/${RUN_KEY}`);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

fakeIntersectionObserver();

describe('Opening a run page', () => {
  mediaWidth(1280);

  async function opened(): Promise<void> {
    renderRunPage();
    await screen.findByRole('region', { name: 'Summary' });
    act(() => receive('connect'));
    await act(async () => {});
    await waitFor(() => expect(requests.length).toBeGreaterThan(5));
    await act(async () => {});
  }

  it('reads each route once, watches the step of the summary and then reads nothing more', async () => {
    await opened();

    const repeated = requests.filter((request, index) => requests.indexOf(request) !== index);
    expect(repeated).toEqual([]);
    expect(requests).toContain('GET /auth/me');
    expect(requests).toContain('GET /runs?part=active');
    expect(watchedSteps()).toEqual(['code-review']);

    const before = [...requests];
    vi.useFakeTimers();
    act(() => receive('flow', { key: RUN_KEY, part: { changed: { title: 'Another title' }, removed: [] } }));
    act(() => receive('events', { key: RUN_KEY, step: 'implement', part: { appended: [] } }));
    act(() => receive('backlog', { backlog: 'shop', tasks: [], milestones: [], messages: [] }));
    act(() => receive('step', { key: RUN_KEY, step: 'implement', part: { changed: { visits: [] }, removed: [] } }));
    await act(async () => vi.advanceTimersByTimeAsync(60_000));

    expect(requests).toEqual(before);
  });

  it('opens a step panel on its own watch and reads its step once', async () => {
    window.history.pushState(null, '', `/runs/${RUN_KEY}/implement`);
    renderRunPage();
    await waitFor(() => expect(watchedSteps()).toEqual(['implement']));
    await waitFor(() => expect(requests).toContain(`GET /runs/${RUN_KEY}/steps/implement`));

    expect(requests.filter((request) => request.includes('/steps/'))).toEqual([`GET /runs/${RUN_KEY}/steps/implement`]);

    const before = [...requests];
    vi.useFakeTimers();
    act(() => {
      window.dispatchEvent(new Event('visibilitychange'));
    });
    await act(async () => vi.advanceTimersByTimeAsync(10));
    expect(requests).toEqual(before);
  });
});
