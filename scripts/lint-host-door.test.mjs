import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const eslint = new ESLint({ cwd: root });

async function count(rule, filePath, code) {
  const [result] = await eslint.lintText(code, { filePath: join(root, filePath) });
  assert.deepEqual(
    result.messages.filter((message) => message.fatal),
    [],
    `${filePath} parses`,
  );
  return result.messages.filter((message) => message.ruleId === `door/${rule}`).length;
}

// A class that declares the receivers a body uses with the type the tree gives them.
function inClass(
  body,
  parameters = 'private readonly hosts: CodeHostRegistry, private readonly starts: VisitStartRepository',
) {
  return `export class Subject {\n  constructor(${parameters}) {}\n  async run(): Promise<void> {\n${body}\n  }\n}\n`;
}

const BY_NAME = inClass('    const host = (await this.hosts.forRun(run.startedBy)).byName(run.codeHost);');
const TOKEN = inClass('    const scoped = host.withToken(token);');

test('a code host is reached only through the door of the run person', async () => {
  assert.equal(await count('code-host', 'server/src/steps/implement/split/merge.ts', BY_NAME), 1);
  assert.equal(await count('code-host', 'server/src/pipeline/lifecycle/run-driver.ts', TOKEN), 1);
  for (const allowed of [
    'server/src/integrations/code-host/code-host.registry.ts',
    'server/src/steps/prepare/remote-repositories.service.ts',
    'server/src/steps/shared/git-work/repository-host.ts',
    'server/src/steps/shared/publishing/rebased-publisher.ts',
    'server/src/readiness/readiness.service.ts',
    'server/src/testing/flow-harness.ts',
    'server/src/steps/implement/split/rebase.spec.ts',
  ]) {
    assert.equal(await count('code-host', allowed, BY_NAME + TOKEN), 0, allowed);
  }
});

test('the run-start repository has a forRun of its own, which is no host door', async () => {
  const starts = inClass('    await this.starts.forRun(run.id);');

  assert.equal(await count('code-host', 'server/src/steps/shared/agent-start/call-context.ts', starts), 0);
  assert.equal(await count('code-host', 'server/src/steps/implement/split/merge.ts', starts), 0);
});

test('a registry held in a const, destructured or built for a run fails, and the same name on another type does not', async () => {
  const path = 'server/src/steps/implement/split/merge.ts';
  const held = inClass('    const hosts = this.hosts;\n    await hosts.forRun(person);');
  const destructured = inClass('    const { forRun } = this.hosts;');
  const built = 'export const hosts = (registry: unknown) => new RunHosts(registry);\n';
  const typed =
    'export async function hostOf(registry: CodeHostRegistry, person: string) {\n  return registry.forRun(person);\n}\n';
  const other =
    'export async function hostOf(registry: SomethingElse, person: string) {\n  return registry.forRun(person);\n}\n';

  for (const text of [held, destructured, built, typed]) {
    assert.equal(await count('code-host', path, text), 1);
  }
  assert.equal(await count('code-host', path, other), 0);
});

test('only the code host folder builds a host from an adapter with the server env', async () => {
  const lookup = 'export const host = codeHostAdapter(run.codeHost)!.create(this.config.env, this.clock);\n';
  const each = 'export const hosts = codeHostAdapters().map((adapter) => adapter.create(env, clock));\n';

  assert.equal(await count('adapter-create', 'server/src/steps/merge-request/draft.ts', lookup), 1);
  assert.equal(await count('adapter-create', 'server/src/pipeline/merges/merge-watch.ts', each), 1);
  for (const allowed of [
    'server/src/integrations/code-host/code-host.registry.ts',
    'server/src/steps/merge-request/draft.spec.ts',
  ]) {
    assert.equal(await count('adapter-create', allowed, lookup + each), 0, allowed);
  }
  const registry = 'export const registry = CodeHostRegistry.create(hosts, clock);\n';
  assert.equal(await count('adapter-create', 'server/src/git/rebase/fetch.ts', registry), 0);
});

test('an adapter held in a variable of any name fails', async () => {
  const path = 'server/src/pipeline/merges/merge-watch.ts';
  const cases = {
    constant: 'const h = codeHostAdapter(name)!;\nexport const host = h.create(env, clock);\n',
    destructured: 'const [first] = codeHostAdapters();\nexport const host = first.create(env, clock);\n',
    callback: 'codeHostAdapters().forEach((x) => x.create(env, clock));\n',
    typed: 'export function build(h: CodeHostAdapter) {\n  return h.create(env, clock);\n}\n',
    indexed: 'const list = codeHostAdapters();\nexport const host = list[0].create(env, clock);\n',
    found: "export const host = codeHostAdapters().find((a) => a.name === 'x')?.create(env, clock);\n",
    loop: 'for (const entry of codeHostAdapters()) {\n  entry.create(env, clock);\n}\n',
    copy: 'codeHostAdapters().filter((a) => a.ok).slice(1).map((a) => a.create(env, clock));\n',
    spread: 'const all = [...codeHostAdapters()];\nall.some((a) => a.create(env, clock));\n',
    typedList:
      'export function build(list: readonly CodeHostAdapter[]) {\n  return list.map((a) => a.create(env, clock));\n}\n',
  };

  for (const [name, code] of Object.entries(cases)) {
    assert.equal(await count('adapter-create', path, code), 1, name);
  }
});

test('a create call on something that holds no adapter passes, in the code host folder and anywhere', async () => {
  const path = 'server/src/pipeline/merges/merge-watch.ts';
  const code =
    'const entry = makeEntry();\nentry.create(env);\ncodeHostAdapters().forEach((x) => registry.create(x));\n';

  assert.equal(await count('adapter-create', path, code), 0);
  assert.equal(
    await count(
      'adapter-create',
      'server/src/integrations/code-host/code-host.registry.ts',
      'codeHostAdapter(n)!.create(env, clock);\n',
    ),
    0,
  );
});

test('a registry that is a member of a typed parameter, found by get or of unknown origin is the door, and another type is not', async () => {
  const path = 'server/src/steps/implement/split/merge.ts';
  const literal =
    'export async function host(deps: { registry: CodeHostRegistry }, person: string) {\n  return deps.registry.forRun(person);\n}\n';
  const declared =
    'interface Deps {\n  registry: CodeHostRegistry;\n}\nexport async function host(deps: Deps, person: string) {\n  return deps.registry.forRun(person);\n}\n';
  const narrowed =
    "export async function host(registry: Pick<CodeHostRegistry, 'forRun'>, person: string) {\n  return registry.forRun(person);\n}\n";
  const fetched =
    "import { CodeHostRegistry } from './registry';\nexport const host = (app: App, person: string) => app.get(CodeHostRegistry).forRun(person);\n";
  const unknown = 'export async function host(registry, person: string) {\n  return registry.forRun(person);\n}\n';
  const other =
    'export async function wait(deps: { starts: VisitStartRepository }, id: number) {\n  return deps.starts.forRun(id);\n}\n';

  for (const text of [literal, declared, narrowed, fetched, unknown]) {
    assert.equal(await count('code-host', path, text), 1);
  }
  assert.equal(await count('code-host', path, other), 0);
});

test('an adapter held in a let or in a class field fails', async () => {
  const path = 'server/src/pipeline/merges/merge-watch.ts';
  const cases = {
    let: 'let h = codeHostAdapter(name)!;\nexport const host = h.create(env, clock);\n',
    assigned: 'let h;\nh = codeHostAdapter(name)!;\nexport const host = h.create(env, clock);\n',
    field:
      "export class Watch {\n  private readonly source = codeHostAdapter('x')!;\n  build() {\n    return this.source.create(env, clock);\n  }\n}\n",
    typedLet: 'let h: CodeHostAdapter | undefined;\nexport const host = h?.create(env, clock);\n',
  };
  const other = 'let h = makeEntry();\nexport const host = h.create(env);\n';

  for (const [name, code] of Object.entries(cases)) {
    assert.equal(await count('adapter-create', path, code), 1, name);
  }
  assert.equal(await count('adapter-create', path, other), 0);
});
