import { Injectable } from '@nestjs/common';
import { RunEntity } from '../../history/entities';
import { DocumentRepository } from '../../history/documents/document.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { repoNames } from '../../git/repo-names';
import { BranchCheckout } from '../shared/git-work/branch-checkout';
import { CheckoutService } from '../shared/git-work/checkout.service';
import { appendProjectNames } from './append-projects';
import { CHECKOUT_NAME, renderProjects, storedProjects } from '../../config/agents/checkout-path';
import { repositoryPick } from '../../config/agents/repository-pick';
import { PrepareStep } from './prepare.step';
import { RemoteRepositories } from './remote-repositories.service';
import { ARTIFACTS } from '../contract/artifacts';

const PENDING = ARTIFACTS.pendingRepos.kind;
const READ_ONLY_NOTE = 'It is read only: write no change there.';
const WRITE_NOTE =
  "They were not in the earlier read. Write this task's contract changes there. That belongs to this task.";

@Injectable()
export class ProjectAppendService {
  constructor(
    private readonly runs: RunRepository,
    private readonly documents: DocumentRepository,
    private readonly prepare: PrepareStep,
    private readonly worktrees: CheckoutService,
    private readonly branches: BranchCheckout,
    private readonly remote: RemoteRepositories,
  ) {}

  async add(key: string, name: string): Promise<{ projects: string[]; applied: boolean }> {
    const trimmed = name.trim();
    if (repositoryPick(trimmed) === null && !CHECKOUT_NAME.test(trimmed)) {
      throw new SwarmloopError('checkout name is invalid');
    }
    const known = this.prepare.listProjects().projects;
    if (
      !known.includes(trimmed) &&
      !(await this.remote.offers(trimmed, (await this.runs.findRun(key))?.startedBy ?? null))
    ) {
      throw new SwarmloopError(`${trimmed} is not a checkout`);
    }
    const run = await this.runs.findRun(key);
    if (!run) {
      throw new SwarmloopError(`${key} is missing`);
    }
    const current = storedProjects(run.projects);
    if (current.includes(trimmed)) {
      return { projects: current, applied: true };
    }
    const folder = known.includes(trimmed) ? trimmed : await this.remote.clone(trimmed, run.startedBy);
    if (current.includes(folder)) {
      return { projects: current, applied: true };
    }
    if (run.status === 'running') {
      const pending = storedProjects((await this.documents.latestBody(key, PENDING)) ?? '');
      const queued = storedProjects(renderProjects([...pending, folder]));
      await this.documents.putDocument(run, PENDING, renderProjects(queued));
      return { projects: storedProjects(renderProjects([...current, ...queued])), applied: false };
    }
    const projects = await this.apply(run, [folder]);
    return { projects, applied: true };
  }

  async flush(key: string): Promise<void> {
    const run = await this.runs.findRun(key);
    if (!run || run.status === 'running') {
      return;
    }
    const pending = storedProjects((await this.documents.latestBody(key, PENDING)) ?? '');
    if (pending.length === 0) {
      return;
    }
    await this.apply(run, pending);
    await this.documents.putDocument(run, PENDING, '');
  }

  private async apply(run: RunEntity, incoming: string[]): Promise<string[]> {
    const current = storedProjects(run.projects);
    const { projects, added } = appendProjectNames(current, [...current, ...incoming]);
    if (added.length === 0) {
      return projects;
    }
    const readOnly = await this.worktrees.ensureDetached(run, added, run.prompt, false);
    if (await this.branches.made(run.id)) {
      const committed = (await this.documents.latestBody(run.key, ARTIFACTS.pipelineRef.kind)) !== null;
      for (const name of added.filter((item) => !readOnly.includes(item))) {
        await this.branches.ensure(run, name, committed);
      }
    }
    const stored = await this.runs.change(run.key, (row) => {
      const known = storedProjects(row.projects);
      row.projects = renderProjects(appendProjectNames(known, [...known, ...added]).projects);
    });
    const repos = await this.documents.latestBody(run.key, ARTIFACTS.repos.kind);
    if (repos?.trim()) {
      await this.documents.putDocument(stored, ARTIFACTS.repos.kind, renderProjects([...repoNames(repos), ...added]));
    }
    const earlier = mountedNames(await this.documents.latestBody(run.key, ARTIFACTS.addedRepos.kind));
    const names = storedProjects(renderProjects([...earlier, ...added]));
    await this.documents.putDocument(stored, ARTIFACTS.addedRepos.kind, `${addedNote(names, new Set(readOnly))}\n`);
    return projects;
  }
}

/** The repository names a note of added repositories lists. Its read-only marks are not kept: the run's access decides them. */
function mountedNames(body: string | null): string[] {
  if (!body) {
    return [];
  }
  return body.split('\n').flatMap((line) => {
    const match = /^- ([A-Za-z0-9][A-Za-z0-9._-]{0,63}) is mounted at \//.exec(line.trim());
    return match?.[1] ? [match[1]] : [];
  });
}

/** The note the agents read. A read-only name is marked; the write sentence stays while one name is written. */
function addedNote(names: string[], readOnly: Set<string>): string {
  const writable = names.some((name) => !readOnly.has(name));
  return [
    'Added repositories:',
    ...names.map((name) => `- ${name} is mounted at /work/${name}.${readOnly.has(name) ? ` ${READ_ONLY_NOTE}` : ''}`),
    ...(writable ? [WRITE_NOTE] : []),
  ].join('\n');
}
