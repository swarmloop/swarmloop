import { Injectable } from '@nestjs/common';
import type { SettingsBody, StoredAgents } from '../../contract/api';
import { RunRepository } from '../runs/run.repository';
import { startersOf } from '../runs/run-starter';
import { UserSettingRepository } from './user-setting.repository';

/** What a run has of who started it and which agents it carries. */
interface Viewed {
  startedBy?: string | null;
  parentRunId?: number | null;
  agents?: StoredAgents | null;
}

/** The person a run belongs to, their saved settings, and the run as a launch to come sees it. */
export interface SettingsView<R> {
  person: string | null;
  saved: SettingsBody | null;
  /** The language the person saved, for the rule a launch starts with; none means English. */
  language: string | undefined;
  /** The run with `agents` reading as the person's saved lists, or null for the server's lists. It is never saved. */
  run: R;
}

/**
 * The run as a launch sees it: every read and write goes to the run itself, so a launch's counters reach it, except
 * that `agents` reads as the given lists. The view is never saved.
 */
function withAgents<R extends Viewed>(run: R, agents: StoredAgents | null): R {
  return new Proxy(run, { get: (target, key) => (key === 'agents' ? agents : Reflect.get(target, key)) });
}

/**
 * What a launch to come uses for a run: the agents and the language the person it belongs to has saved now, a part
 * by its epic's starter. The copy of the lists on the run is the setting when it was written, and is history.
 */
@Injectable()
export class RunSettings {
  constructor(
    private readonly runs: RunRepository,
    private readonly settings: UserSettingRepository,
  ) {}

  /** One run: the parent's starter when it is a part, then the person's settings. */
  async of<R extends Viewed>(run: R): Promise<SettingsView<R>> {
    const [view] = await this.ofRuns([run]);
    return view;
  }

  /** Many runs with one read of their parents and one read of their people's settings. */
  async ofRuns<R extends Viewed>(list: readonly R[]): Promise<SettingsView<R>[]> {
    const people = await startersOf(
      this.runs,
      list.map((run) => ({ startedBy: run.startedBy ?? null, parentRunId: run.parentRunId ?? null })),
    );
    const saved = await this.settings.readMany([...new Set(people.flatMap((person) => (person ? [person] : [])))]);
    return list.map((run, index) => {
      const person = people[index];
      const own = (person && saved.get(person)) || null;
      return { person, saved: own, language: own?.language, run: withAgents(run, own?.agents ?? null) };
    });
  }
}
