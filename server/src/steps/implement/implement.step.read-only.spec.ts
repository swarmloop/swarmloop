import 'reflect-metadata';

import { readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

import type { AgentRunInput } from '../../agent/run/runner';
import { recordReturnTree } from '../../environment/checks/return-tree';
import { SWARMLOOP_FILE } from '../../environment/project/config';
import { EnvironmentService } from '../../environment/environment.service';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { NOW, task } from '../../history/backlog/backlog.repository.spec-helpers';
import { DocumentRepository } from '../../history/documents/document.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { REBASE_CONFLICT } from '../../git/rebase';
import { PipelineService } from '../../pipeline/pipeline.service';
import { writtenMounts } from '../shared/git-work/repository-access';
import { stepHeads } from './state/workplace';
import { bootOnce, git, implAnswer, rebaseReply, reply, result, seed } from './implement.step.spec-helpers';

const once = bootOnce();
const WRITTEN = 'billing-api';
const COPY = 'billing-web';
/** A manifest that holds no git rules yet, committed before the visit. */
const MANIFEST = '{\n  "version": 1,\n  "git": {}\n}\n';
/** The commit rule the agent's answer gives, which the written repository's manifest must take. */
const RULE = 'feat(billing): <subject>';
const branchOf = (key: string) => `feature/${key}-ship-the-field`;

/** The two trees of a run: the written repository and the read-only copy, which stands detached at main. */
interface Trees {
  written: string;
  copy: string;
}

function treesOf(key: string, written: string = once.tree(key, WRITTEN)): Trees {
  return { written, copy: once.detached(key, COPY) };
}

/** The mounts of the step: the written repository, and the read-only copy marked as scratch. */
function mountsOf({ written, copy }: Trees): SandboxMount[] {
  return [
    { hostPath: written, containerPath: `/work/${WRITTEN}` },
    { hostPath: copy, containerPath: `/work/${COPY}`, scratch: true },
  ];
}

/** A backlog that marks the copy read only, and the run of its task under `key`, with both repositories. */
async function readOnlyRun(app: ReturnType<typeof once.app>, key: string): Promise<void> {
  const backlogs = app.get(BacklogRepository);
  const backlog = await backlogs.saveBacklog({
    name: `backlog-${key}`,
    owner: 'ada',
    repositories: [WRITTEN, COPY],
    readOnly: [COPY],
    mergeMode: 'ok',
    paused: true,
    createdAt: NOW,
  });
  await backlogs.saveTask(task(backlog.id as number, 'ship', { key, repositories: [WRITTEN, COPY], depends: [] }));
  await seed(app, key, 'approve', `${WRITTEN}\n${COPY}\n`);
}

describe('implement step with a read-only repository', () => {
  it('gives a read-only copy its detached head, and the written repository the head of its branch', async () => {
    const key = 'PROJ-201';
    const trees = treesOf(key);

    const heads = await stepHeads(mountsOf(trees), branchOf(key));

    expect(heads.get(trees.written)).toBe(git(trees.written, ['rev-parse', 'HEAD']));
    expect(heads.get(trees.copy)).toBe(git(trees.copy, ['rev-parse', 'HEAD']));
  });

  it('gives the agent both repositories, and refuses a checks answer that only edits the copy', async () => {
    const key = 'PROJ-202';
    const trees = treesOf(key);
    const agent = jest.fn(async (_input: AgentRunInput) => {
      const edited = agent.mock.calls.length === 1 ? trees.copy : trees.written;
      writeFileSync(join(edited, 'fixed.ts'), 'export const fixed = true;\n');
      return result(reply);
    });
    const app = once.app();
    once.use(agent);
    await readOnlyRun(app, key);
    const documents = app.get(DocumentRepository);
    const run = (await app.get(RunRepository).findRun(key))!;
    await documents.putDocument(run, 'return', '## checks\nbilling-api: required check failed (exit 1):\n$ npm test\n');
    await recordReturnTree(documents, run, writtenMounts(mountsOf(trees)));

    const done = await app.get(PipelineService).step('implement', key);

    expect(done.exitCode).toBe(0);
    const first = agent.mock.calls[0]?.[0];
    expect(first.mounts.map((mount) => [mount.containerPath, mount.scratch ?? false])).toEqual([
      [`/work/${WRITTEN}`, false],
      [`/work/${COPY}`, true],
    ]);
    expect(agent.mock.calls).toHaveLength(2);
    expect(agent.mock.calls[1]?.[0].prompt).toContain('the files are unchanged since the checks return');
  });

  it('reads an edit of the read-only copy alone as unchanged on a pipeline return', async () => {
    const key = 'PROJ-203';
    const trees = treesOf(key);
    const agent = jest.fn(async (_input: AgentRunInput) => {
      writeFileSync(join(trees.copy, 'fixed.ts'), 'export const fixed = true;\n');
      return result(reply);
    });
    const app = once.app();
    once.use(agent);
    await readOnlyRun(app, key);
    const run = (await app.get(RunRepository).findRun(key))!;
    await app
      .get(DocumentRepository)
      .putDocument(run, 'return', '## pipeline\nresult: fail\njob: test\n\nFAIL nest npm test\n');

    const done = await app.get(PipelineService).step('implement', key);

    expect(done.exitCode).toBe(0);
    expect(done.message).toContain('pipeline failure left unchanged, CI rerun: ');
    expect((await app.get(RunRepository).findRun(key))?.agentCalls).toBe(2);
  });

  it('lets an install and a commit stay in the copy, and finishes on the written repository alone', async () => {
    const key = 'PROJ-204';
    const trees = treesOf(key);
    // A committed manifest in both trees: the git rules of the answer can only reach a file the commit holds.
    for (const tree of [trees.written, trees.copy]) {
      writeFileSync(join(tree, SWARMLOOP_FILE), MANIFEST);
      git(tree, ['add', SWARMLOOP_FILE]);
      git(tree, ['-c', 'user.email=dev@example.com', '-c', 'user.name=Dev', 'commit', '-m', 'manifest']);
    }
    const agent = jest.fn(async (_input: AgentRunInput) => {
      writeFileSync(join(trees.copy, 'package-lock.json'), '{"lockfileVersion":3}\n');
      git(trees.copy, ['add', 'package-lock.json']);
      git(trees.copy, ['-c', 'user.email=dev@example.com', '-c', 'user.name=Dev', 'commit', '-m', 'install']);
      writeFileSync(join(trees.written, 'fixed.ts'), 'export const fixed = true;\n');
      return result(implAnswer(['changed the field parser'], ['finished'], { gitRules: { commit: RULE } }));
    });
    const app = once.app();
    once.use(agent);
    await readOnlyRun(app, key);

    const done = await app.get(PipelineService).step('implement', key);

    expect(done.exitCode).toBe(0);
    expect(done.message).toContain(`${WRITTEN}\nM ${SWARMLOOP_FILE}\n?? fixed.ts`);
    expect(done.message).not.toContain(COPY);
    expect(JSON.parse(readFileSync(join(trees.written, SWARMLOOP_FILE), 'utf8')).git).toEqual({ commit: RULE });
    expect(readFileSync(join(trees.copy, SWARMLOOP_FILE), 'utf8')).toBe(MANIFEST);
    expect((await app.get(RunRepository).findRun(key))?.currentStep).toBe('implement-improve');
  });

  it('lets implement-improve edit and commit in the read-only copy', async () => {
    const key = 'PROJ-205';
    const trees = treesOf(key);
    const agent = jest.fn(async (_input: AgentRunInput) => {
      writeFileSync(join(trees.copy, 'fixed.ts'), 'export const fixed = true;\n');
      git(trees.copy, ['add', 'fixed.ts']);
      git(trees.copy, ['-c', 'user.email=dev@example.com', '-c', 'user.name=Dev', 'commit', '-m', 'fix']);
      return result(reply);
    });
    const app = once.app();
    once.use(agent);
    await readOnlyRun(app, key);
    const run = (await app.get(RunRepository).findRun(key))!;
    await app.get(DocumentRepository).putDocument(run, 'implementation', '- changed the field parser\n');

    const done = await app.get(PipelineService).step('implement-improve', key);

    expect(done.exitCode).toBe(0);
    const input = agent.mock.calls[0]?.[0];
    expect(input.mounts.map((mount) => mount.scratch ?? false)).toEqual([false, true]);
  });

  it('publishes the written repository of a conflict rebase and leaves the copy detached at its commit', async () => {
    const key = 'PROJ-206';
    const trees = treesOf(key, once.conflicted(key, WRITTEN));
    const copyHead = git(trees.copy, ['rev-parse', 'HEAD']);
    const agent = jest.fn(async (input: AgentRunInput) => {
      if (input.prompt.includes('The commit being replayed is')) {
        writeFileSync(join(trees.written, 'src', 'field.ts'), 'export const field = 3;\n');
        return result(rebaseReply);
      }
      return result(reply);
    });
    const app = once.app();
    once.use(agent);
    await readOnlyRun(app, key);
    const documents = app.get(DocumentRepository);
    const run = (await app.get(RunRepository).findRun(key))!;
    await documents.putDocument(run, 'implementation', '- existing implementation\n');
    await documents.putDocument(run, REBASE_CONFLICT, 'pending\n');

    const done = await app.get(PipelineService).step('implement', key);

    expect(done.exitCode).toBe(0);
    expect(git(`${once.clone(key, WRITTEN)}.git`, ['rev-parse', `refs/heads/${branchOf(key)}`])).toBe(
      git(trees.written, ['rev-parse', 'HEAD']),
    );
    expect(git(trees.copy, ['rev-parse', 'HEAD'])).toBe(copyHead);
    expect(git(trees.copy, ['branch', '--show-current'])).toBe('');
    expect(git(`${once.clone(key, COPY)}.git`, ['for-each-ref', '--format=%(refname)', 'refs/heads/feature/'])).toBe(
      '',
    );
  });

  it('reruns the failed commands of the written repository and never prepares the read-only copy', async () => {
    const key = 'PROJ-207';
    const trees = treesOf(key);
    const app = once.app();
    await readOnlyRun(app, key);
    const run = (await app.get(RunRepository).findRun(key))!;
    const environments = app.get(EnvironmentService);
    jest.spyOn(environments as never, 'prepareForChecks' as never).mockImplementation((async (input: {
      mounts: SandboxMount[];
    }) => {
      if (input.mounts[0]?.scratch) throw new Error('the copy was prepared for checks');
      return null;
    }) as never);

    const red = await environments.rerun(
      { run, key, step: 'implement', mounts: mountsOf(trees), runtime: 'claude' },
      [{ repo: WRITTEN, command: 'npm test', tail: 'failed' }],
      () => false,
    );

    expect(red).toEqual([]);
  });
});
