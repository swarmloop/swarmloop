import type { Route } from 'next';
import type { Part } from '@contract/views/run-list';

interface RunView {
  step: string | null;
  attempt: number | null;
  check: string | null;
}

/** A segment with a malformed escape (a bare %) is kept as written, so a hand-typed URL never throws. */
const decode = (part: string): string => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

const segmentsOf = (pathname: string): string[] =>
  pathname
    .split('/')
    .filter((part) => part !== '')
    .map(decode);

const build = (...parts: string[]): Route => `/${parts.map(encodeURIComponent).join('/')}` as Route;

const attemptOf = (segment: string | undefined): number | null => {
  if (segment === undefined || !/^\d+$/.test(segment)) return null;
  return Number(segment);
};

/** The path of a run, and of the step, attempt and review check open on it. A part without the part before it is dropped. */
export const runPath = (key: string, view: { step?: string; attempt?: number; check?: string } = {}): Route => {
  const parts = ['runs', key];
  if (view.step === undefined) return build(...parts);
  parts.push(view.step);
  if (view.attempt === undefined) return build(...parts);
  parts.push(String(view.attempt));
  if (view.check !== undefined) parts.push(view.check);
  return build(...parts);
};

/** What a path names of a run's open step, attempt and check; null for each part it does not name. */
export const runViewOf = (pathname: string): RunView => {
  const [page, , step, attempt, check] = segmentsOf(pathname);
  const none: RunView = { step: null, attempt: null, check: null };
  if (page !== 'runs' || step === undefined) return none;
  const number = attemptOf(attempt);
  return { step, attempt: number, check: number === null ? null : (check ?? null) };
};

/** One check's report, as the report page names it. */
export interface ReportAt {
  attempt: number;
  repo: string;
  index: number;
}

/** The path of a run's report page: the newest report, or the one of a check's attempt, repository and index. */
export const reportPath = (key: string, report?: ReportAt): Route =>
  report === undefined
    ? build('runs', key, 'reports')
    : build('runs', key, 'reports', String(report.attempt), report.repo, String(report.index));

/** The report a path names: `newest` for the report page alone, the check it names, or null when it names no report. */
export const reportOf = (pathname: string): ReportAt | 'newest' | null => {
  const [page, , word, attempt, repo, index, ...rest] = segmentsOf(pathname);
  if (page !== 'runs' || word !== 'reports') return null;
  if (attempt === undefined) return 'newest';
  const [at, position] = [attemptOf(attempt), attemptOf(index)];
  if (at === null || repo === undefined || position === null || rest.length > 0) return null;
  return { attempt: at, repo, index: position };
};

const RUN_TABS = ['subtasks', 'status', 'output', 'planner', 'brief'] as const;

/** A tab of the step panel on the run page. */
export type RunTab = (typeof RUN_TABS)[number];

/** The query word that names the open tab. */
const TAB_WORD = 'tab';

/** The open tab a run's query words name; null when there is none or the word is not a tab. */
export const tabOf = (words: URLSearchParams): RunTab | null => {
  const word = words.get(TAB_WORD);
  return RUN_TABS.find((tab) => tab === word) ?? null;
};

/** The change of the query words that opens a tab, to hand to `useViewUrl().go`. */
export const tabWords = (tab: RunTab): Record<string, string> => ({ [TAB_WORD]: tab });

/** The query word that names the open part of the Brief & plan tab; the Brief part has none. */
export const PART_WORD = 'part';

/** The change of the query words that opens the Brief & plan tab on its Brief part. */
export const briefTabWords = (): Record<string, string | null> => ({ ...tabWords('brief'), [PART_WORD]: null });

/** The path of the Runs page on one part, with the backlog filter when a backlog is given. */
export const runsPath = (show: Part, backlog: string | null): Route => {
  const query = new URLSearchParams({ show, ...(backlog === null ? {} : { backlog }) });
  return `/runs?${query.toString()}` as Route;
};

/** The path of a backlog's Planner chat tab; the Tasks tab is the backlog's own path. */
export const backlogChatPath = (name: string): Route => build('backlogs', name, 'chat');

/** The tab a backlog path names: the Planner chat for `/backlogs/<name>/chat`, else the tasks. */
export const backlogTabOf = (pathname: string): 'tasks' | 'chat' => {
  const [page, , tab] = segmentsOf(pathname);
  return page === 'backlogs' && tab === 'chat' ? 'chat' : 'tasks';
};

/** The path of Stats' Overview tab; the Checks and CI tab is `statsChecksPath`. */
export const statsPath = (): Route => build('stats');

/** The path of Stats' Checks and CI tab. */
export const statsChecksPath = (): Route => build('stats', 'checks');

/** The tab a Stats path names: Checks and CI for `/stats/checks`, else the Overview. */
export const statsTabOf = (pathname: string): 'overview' | 'checks' => {
  const [page, tab] = segmentsOf(pathname);
  return page === 'stats' && tab === 'checks' ? 'checks' : 'overview';
};

/** The path of the settings, and of one section when given. */
export const settingsPath = (section?: string): Route =>
  section === undefined ? build('settings') : build('settings', section);

/** The section a settings path names; null means the default one (agents). */
export const settingsSectionOf = (pathname: string): string | null => {
  const [page, section] = segmentsOf(pathname);
  if (page !== 'settings' || section === undefined) return null;
  return section;
};
