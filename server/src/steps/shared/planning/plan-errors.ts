import { planShapeError, type PlanResult } from '../../../agent-result/definitions/plan/plan';
import { isSplit, taskErrors, unbounded, type TaskLimits } from '../../plan/tasks';
import { itemFiles } from './item-files';

/** A mechanism of the run's Mechanisms section: its name, and `new` when the code does not have it yet. */
export interface MechanismName {
  name: string;
  new?: boolean;
}

/** The fields of a plan answer the mechanism check reads. */
type MechanismValue = Pick<PlanResult, 'plan' | 'tasks' | 'mechanism'>;

/** One checklist item or one task: its label in the error lines, the mechanisms it names and the files it changes. */
interface Site {
  label: string;
  names: string[];
  files: string[];
}

const ARCHITECTURE_FILE = 'ARCHITECTURE.md';

function sitesOf(value: MechanismValue): Site[] {
  if (isSplit(value)) {
    return value.tasks.map((task) => ({ label: `task ${task.id}`, names: task.mechanisms ?? [], files: task.files }));
  }
  return value.plan.map((item, index) => {
    const name = value.mechanism?.[index];
    return { label: `plan item ${index + 1}`, names: name ? [name] : [], files: itemFiles(item) };
  });
}

/** The lines of a site that names no mechanism, or one the Mechanisms section does not list. */
function unlistedLines(site: Site, listed: string[]): string[] {
  const names = listed.join(', ');
  if (site.names.length === 0) {
    return [`${site.label} names no mechanism; name the one it works in from the Mechanisms section: ${names}`];
  }
  return site.names
    .filter((name) => !listed.includes(name))
    .map((name) => `${site.label} names "${name}", which the Mechanisms section does not list: ${names}`);
}

function isArchitectureFile(file: string): boolean {
  const segments = file.split('/');
  return segments[segments.length - 1] === ARCHITECTURE_FILE || segments.slice(0, -1).includes('architecture');
}

/** A new mechanism that a site works in needs an architecture file in the files of one of those sites. */
function newMechanismLines(sites: Site[], mechanisms: MechanismName[]): string[] {
  return mechanisms
    .filter((mechanism) => mechanism.new)
    .filter((mechanism) => {
      const working = sites.filter((site) => site.names.includes(mechanism.name));
      return working.length > 0 && !working.some((site) => site.files.some(isArchitectureFile));
    })
    .map(
      (mechanism) =>
        `mechanism "${mechanism.name}" is new: list ${ARCHITECTURE_FILE} or a file under architecture/ in the files of a plan item or task that works in it`,
    );
}

/** The lines the mechanism check refuses in a plan answer. An empty list refuses nothing. */
export function mechanismErrors(value: MechanismValue, mechanisms: MechanismName[]): string[] {
  if (mechanisms.length === 0) {
    return [];
  }
  const listed = mechanisms.map((mechanism) => mechanism.name);
  const sites = sitesOf(value);
  return [...sites.flatMap((site) => unlistedLines(site, listed)), ...newMechanismLines(sites, mechanisms)];
}

/** What the server checks on a plan answer after its schema: the shape, which `needs` lifted for a subtask only, and the split. */
function shapeAndSplitErrors(value: PlanResult, limits: TaskLimits, subtask: boolean): string[] {
  if (subtask && value.needs?.length) {
    return [];
  }
  const shape = value.needs?.length ? planShapeError(value) : null;
  return [...(shape ? [shape] : []), ...(isSplit(value) ? taskErrors(value, unbounded(limits)) : [])];
}

/** The shape and split errors, and the mechanism check of the names the run's Mechanisms section lists. */
export function planErrors(
  value: PlanResult,
  limits: TaskLimits,
  subtask: boolean,
  mechanisms: MechanismName[] = [],
): string[] {
  return [...shapeAndSplitErrors(value, limits, subtask), ...mechanismErrors(value, mechanisms)];
}
