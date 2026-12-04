import type { Route } from 'next';

interface RunView {
  step: string | null;
  attempt: number | null;
  check: string | null;
}

interface HistoryVisit {
  step: string;
  attempt: number;
}

const HISTORY = 'history';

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
  if (page !== 'runs' || step === undefined || step === HISTORY) return none;
  const number = attemptOf(attempt);
  return { step, attempt: number, check: number === null ? null : (check ?? null) };
};

/** The path of a run's history, with the visit open in it. */
export const historyPath = (key: string, visit?: HistoryVisit): Route =>
  visit === undefined ? build('runs', key, HISTORY) : build('runs', key, HISTORY, visit.step, String(visit.attempt));

/** The visit a history path names, or null unless it names a step and a numeric attempt. */
export const historyVisitOf = (pathname: string): HistoryVisit | null => {
  const [page, , history, step, attempt] = segmentsOf(pathname);
  const number = attemptOf(attempt);
  if (page !== 'runs' || history !== HISTORY || step === undefined || number === null) return null;
  return { step, attempt: number };
};

/** The path of a backlog's open task. */
export const backlogTaskPath = (name: string, slug: string): Route => build('backlogs', name, 'tasks', slug);

/** The slug of the task a backlog path names, or null. */
export const openTaskOf = (pathname: string): string | null => {
  const [page, , tasks, slug] = segmentsOf(pathname);
  if (page !== 'backlogs' || tasks !== 'tasks' || slug === undefined) return null;
  return slug;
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
