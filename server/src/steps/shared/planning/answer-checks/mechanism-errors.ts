import type { PlanResult } from '../../../../agent-result/definitions/plan/plan';
import type { AlsoPlace } from '../../../../agent-result/definitions/plan/mechanisms';
import type { ApartPlace } from '../../../../agent-result/definitions/plan/split-fields';
import { sameFile } from '../../subtasks/file-overlap';
import { itemFiles } from './item-files';

/** A mechanism of the run's Mechanisms section: its name, and `new` when the code does not have it yet. */
export interface MechanismName {
  name: string;
  new?: boolean;
  /** The files of the one path that stays. */
  owner?: string[];
  /** The other places that do the job of the mechanism, which the plan joins or lists in `apart`. */
  also?: AlsoPlace[];
}

/** The fields of a plan answer the mechanism check reads. */
type MechanismValue = Pick<PlanResult, 'plan' | 'tasks' | 'mechanism'>;

/** The fields of a plan answer the `also` check reads: the mechanism check's, and the places the plan keeps apart. */
type AlsoValue = MechanismValue & { apart?: ApartPlace[] };

/** One checklist item or one task: its label in the error lines, the mechanisms it names and the files it changes. */
interface Site {
  label: string;
  names: string[];
  files: string[];
}

const ARCHITECTURE_FILE = 'ARCHITECTURE.md';

function sitesOf(value: MechanismValue): Site[] {
  if (value.tasks.length > 0) {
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

/** A site that works in the mechanism and holds the place's file; in a split, one that also holds a file of the owner. */
function joinedBy(
  place: AlsoPlace,
  mechanism: MechanismName,
  value: AlsoValue,
  sites: Site[],
  repos: string[],
): boolean {
  const owner = mechanism.owner ?? [];
  const ownerHeld = (site: Site) =>
    value.tasks.length === 0 || site.files.some((file) => owner.some((item) => sameFile(file, item, repos)));
  return sites.some(
    (site) =>
      site.names.includes(mechanism.name) &&
      site.files.some((file) => sameFile(file, place.file, repos)) &&
      ownerHeld(site),
  );
}

function alsoLine(mechanism: MechanismName, place: AlsoPlace, splitting: boolean): string {
  const where = splitting
    ? `a task that works in ${mechanism.name} and also holds a file of its owner`
    : `a plan item that works in ${mechanism.name}`;
  return `${mechanism.name} has a second place, ${place.file} ${place.symbol}: join it, with ${place.file} in the files of ${where}, or list ${place.file} in apart with why`;
}

/** The lines the `also` check refuses: a second place the plan neither joins nor lists in `apart`. A plan with no items or tasks refuses nothing. */
export function alsoPlaceErrors(value: AlsoValue, mechanisms: MechanismName[], repos: string[] = []): string[] {
  const sites = sitesOf(value);
  if (sites.length === 0) {
    return [];
  }
  const apart = value.apart ?? [];
  return mechanisms.flatMap((mechanism) =>
    (mechanism.also ?? [])
      .filter(
        (place) =>
          !apart.some((item) => sameFile(item.file, place.file, repos)) &&
          !joinedBy(place, mechanism, value, sites, repos),
      )
      .map((place) => alsoLine(mechanism, place, value.tasks.length > 0)),
  );
}
