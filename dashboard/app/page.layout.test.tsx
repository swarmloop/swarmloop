import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Shell } from '../features/shell';
import { getBacklog, getBacklogChat, getBacklogFigures, listBacklogs } from '../lib/endpoints/backlog-endpoints';
import { getDoneLately, getFlow, getOverview, getReadiness, getSession, listRuns } from '../lib/endpoints/endpoints';
import { backlogChatView, backlogView } from '../test/fixtures/backlog-fixtures';
import { backlogFiguresView } from '../test/fixtures/backlog-figures-fixtures';
import { overviewView } from '../test/fixtures/overview-fixtures';
import { overviewScopes } from '../test/fixtures/overview-scopes';
import { listRunsFrom } from '../test/fixtures/runs-page';
import { QueryWrapper } from '../test/render/query-wrapper';
import HomePage from './page';

vi.mock('../lib/endpoints/endpoints', () => ({
  getReadiness: vi.fn(),
  listRuns: vi.fn(),
  getFlow: vi.fn(),
  getDoneLately: vi.fn(),
  getOverview: vi.fn(),
  getSession: vi.fn(),
}));
vi.mock('../lib/endpoints/backlog-endpoints', () => ({
  listBacklogs: vi.fn(),
  getBacklogFigures: vi.fn(),
  getBacklog: vi.fn(),
  getBacklogChat: vi.fn(),
}));
vi.mock('../lib/live', async () => (await import('../test/environment/fake-socket')).fakeLive());

const LONG_TITLE = 'A milestone title that is much longer than any column and must wrap instead of being cut '.repeat(
  3,
);

beforeEach(() => {
  window.localStorage.clear();
  window.innerWidth = 1440;
  window.innerHeight = 900;
  const scopes = overviewScopes();
  scopes[0].milestones[1].title = LONG_TITLE;
  vi.mocked(getReadiness).mockResolvedValue({ items: [], checkedAt: null });
  vi.mocked(listRuns).mockImplementation(listRunsFrom([]));
  vi.mocked(getFlow).mockReset();
  vi.mocked(getDoneLately).mockResolvedValue([]);
  vi.mocked(listBacklogs).mockResolvedValue([]);
  vi.mocked(getBacklogFigures).mockResolvedValue(backlogFiguresView());
  vi.mocked(getBacklog).mockImplementation(async (name) => backlogView({ name, owner: 'ada' }));
  vi.mocked(getBacklogChat).mockResolvedValue(backlogChatView());
  vi.mocked(getSession).mockResolvedValue({ user: 'ada' });
  vi.mocked(getOverview).mockResolvedValue({ ...overviewView(), range: 'all', scopes });
});

function renderPage(): void {
  render(
    <Shell onNewRun={vi.fn()}>
      <HomePage />
    </Shell>,
    { wrapper: QueryWrapper },
  );
}

/** The page's own box: the container its blocks are laid out by. */
async function pageRoot(): Promise<HTMLElement> {
  const heading = await screen.findByRole('heading', { level: 1 });
  return heading.closest('.overview-heading')?.parentElement?.parentElement as HTMLElement;
}

/** The CSS the page's styles wrote into the document, which jsdom keeps as text. */
function pageCss(): string {
  return Array.from(document.querySelectorAll('style'))
    .map((style) => style.textContent ?? '')
    .join('\n');
}

describe('Overview layout', () => {
  it('sets the progress card beside the heading from the md width of its own area, one column below it', async () => {
    renderPage();
    const page = await pageRoot();
    const heading = await screen.findByRole('heading', { level: 1 });
    const row = heading.closest('.overview-heading') as HTMLElement;
    expect(row).not.toBeNull();
    expect(await within(row).findByRole('region', { name: 'Milestone progress' })).toBeInTheDocument();
    expect(getComputedStyle(row).gridTemplateColumns).toBe('minmax(0, 1fr)');
    expect(getComputedStyle(page).containerType).toBe('inline-size');
    const css = pageCss();
    expect(css).toContain('@container (min-width: 900px)');
    expect(css).toMatch(
      /@container \(min-width: 900px\)\{[^}]*\.overview-heading\{grid-template-columns:minmax\(0, 1fr\) 360px/,
    );
    expect(css).not.toMatch(/@media[^{]*\{[^}]*overview-heading/);
  });

  it('sets three money columns from the container width, one column below it', async () => {
    renderPage();
    await pageRoot();
    const tiles = screen.getByRole('region', { name: 'Money' }).firstElementChild as HTMLElement;
    expect(getComputedStyle(tiles).gridTemplateColumns).toBe('minmax(0, 1fr)');
    const css = pageCss();
    expect(css).toMatch(/@container \(min-width: 900px\)\{[^}]*grid-template-columns:repeat\(3, minmax\(0, 1fr\)\)/);
  });

  it('puts the links last as a footer aligned right under a divider line', async () => {
    renderPage();
    const page = await pageRoot();
    const footer = screen.getByRole('navigation', { name: 'Links' });
    expect(page.firstElementChild?.lastElementChild).toBe(footer);
    expect(getComputedStyle(footer).justifyContent).toBe('flex-end');
    expect(getComputedStyle(footer).borderTopWidth).toBe('1px');
  });

  it('has no fixed height, and a long title wraps', async () => {
    renderPage();
    const page = await pageRoot();
    const heading = screen.getByRole('heading', { level: 1 });
    expect(heading).toHaveTextContent(LONG_TITLE.trim());
    expect(getComputedStyle(heading).overflowWrap).toBe('anywhere');
    const column = page.firstElementChild as HTMLElement;
    // The page's own boxes: the root, the column of blocks and each block. A part draws its own sizes (a ring, a pill).
    for (const element of [page, column, ...column.children]) {
      const style = getComputedStyle(element);
      expect(style.height).toBe('');
      expect(style.maxHeight).toBe('');
      expect(style.minHeight).toBe('');
    }
    expect(getComputedStyle(page).overflowWrap).toBe('');
    expect(pageCss()).toContain('overflow-wrap:anywhere');
  });
});
