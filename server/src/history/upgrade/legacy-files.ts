import { Injectable } from '@nestjs/common';
import { readdir, readFile, stat } from 'fs/promises';
import { join } from 'path';
import { AppConfig } from '../../config/env/env';
import { classifyLegacyName, type LegacyName } from '../../core/files/legacy-output-name';
import { isReviewStep } from '../../contract/steps/steps';
import type { RunEntity } from '../entities';
import { BacklogRepository } from '../backlog/backlog.repository';
import { root } from '../files/run-paths';
import { runOver } from '../runs/reads/run-over';
import { RunRepository } from '../runs/run.repository';

/** What a file or folder of an installation from before a run's files moved is. */
export type LegacyFileKind =
  | 'session'
  | 'launches'
  | 'output'
  | 'shell-output'
  | 'check-log'
  | 'placeholder'
  | 'planner-transcript'
  | 'unresolved'
  | 'logs-folder'
  | 'state-folder';

/** One legacy entry of `data/`, with the owner its name gives it. */
export interface LegacyFile {
  kind: LegacyFileKind;
  path: string;
  /** The run key, the planner chat key, or for a planner transcript the key of its turn. */
  key: string;
  /** The step the name gives; for a shell output its phase; for a flat check log its name in the run's logs folder. */
  step: string;
  attemptId: string | null;
  /** The run row of the key, or null for a planner chat, a planner transcript and a key with no row. */
  run: RunEntity | null;
  /** True when the key is no run's and no planner chat's. */
  orphan: boolean;
}

const DAY_MS = 86_400_000;

/** True when the run is over and finished more than `days` ago; with never (null days), or for no run, false. */
export function pastRetention(run: RunEntity | null, days: number | null, now: number): boolean {
  return (
    run !== null && days !== null && runOver(run) && Date.parse(run.doneAt ?? run.updatedAt) <= now - days * DAY_MS
  );
}

/** The reviewer's file before its stream starts: all it holds is this line. */
const PLACEHOLDER = 'starting';
const PLACEHOLDER_MAX_BYTES = 32;

/** The key a planner chat of a backlog has in the names of legacy files. */
function plannerKey(backlogId: number): string {
  return `backlog-${backlogId}-planner`;
}

/** Every key a name can start with, so that a file of a run with no row is still given to its key. */
function prefixKeys(names: readonly string[], known: Iterable<string>): Set<string> {
  const keys = new Set(known);
  for (const name of names) {
    for (let at = name.indexOf('-'); at !== -1; at = name.indexOf('-', at + 1)) {
      keys.add(name.slice(0, at));
    }
  }
  return keys;
}

/** The owner of a name: a known key that names its step wins; else any key a name starts with that does; else a known key. */
function ownerOf(name: string, known: ReadonlySet<string>, keys: ReadonlySet<string>): LegacyName | null {
  const own = classifyLegacyName(name, known);
  if (own && own.kind !== 'unknown-step') {
    return own;
  }
  const wide = classifyLegacyName(name, keys);
  return wide && wide.kind !== 'unknown-step' ? wide : own;
}

async function names(folder: string, directories: boolean): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => (directories ? entry.isDirectory() : entry.isFile())).map((entry) => entry.name);
}

async function isPlaceholder(path: string): Promise<boolean> {
  const size = (await stat(path).catch(() => null))?.size ?? Infinity;
  return size <= PLACEHOLDER_MAX_BYTES && (await readFile(path, 'utf8').catch(() => '')).trim() === PLACEHOLDER;
}

/** The files and folders an installation from before the run folders keeps in `data/`, found by one listing of it. */
@Injectable()
export class LegacyFiles {
  constructor(
    private readonly runs: RunRepository,
    private readonly backlogs: BacklogRepository,
    private readonly config: AppConfig,
  ) {}

  /**
   * Lists `data/` once, and its `run-logs/` and `agent-state/` folders, and gives each legacy entry its kind and owner.
   * `swarmloop.sqlite`, `runs/`, `uploads/`, backups and any name that is not one swarmloop wrote for a run are left
   * out. A name of a run with no row is listed as an orphan; a name whose step does not resolve is listed only when
   * its key has a row or is a planner chat, as `unresolved`.
   */
  async list(): Promise<LegacyFile[]> {
    const data = join(root(this.config), 'data');
    const runs = new Map((await this.runs.listRuns()).map((run) => [run.key, run]));
    const planners = new Set(
      (await this.backlogs.listBacklogs()).flatMap((backlog) =>
        backlog.id === undefined ? [] : [plannerKey(backlog.id)],
      ),
    );
    const files = await names(data, false);
    const known = new Set([...runs.keys(), ...planners]);
    const keys = prefixKeys(files, known);
    const listed: LegacyFile[] = [];
    for (const name of files) {
      const owner = ownerOf(name, known, keys);
      if (!owner) {
        continue;
      }
      const run = runs.get(owner.key) ?? null;
      const planner = planners.has(owner.key);
      const orphan = run === null && !planner && owner.kind !== 'planner-transcript';
      if (owner.kind === 'unknown-step' && orphan) {
        continue;
      }
      const path = join(data, name);
      const kind = owner.kind === 'unknown-step' ? 'unresolved' : owner.kind;
      const placeholder = kind === 'output' && isReviewStep(owner.step) && (await isPlaceholder(path));
      listed.push({ ...owner, kind: placeholder ? 'placeholder' : kind, path, run, orphan });
    }
    for (const [folder, kind] of [
      ['run-logs', 'logs-folder'],
      ['agent-state', 'state-folder'],
    ] as const) {
      for (const key of await names(join(data, folder), true)) {
        const run = runs.get(key) ?? null;
        const orphan = run === null && !planners.has(key);
        listed.push({ kind, path: join(data, folder, key), key, step: '', attemptId: null, run, orphan });
      }
    }
    return listed;
  }
}
