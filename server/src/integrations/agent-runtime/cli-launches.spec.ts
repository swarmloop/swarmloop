import { readFileSync } from 'fs';
import { join } from 'path';
import { cliArgs } from '../../agent/launch/cli-args';
import { shippedDefaults } from '../../config/env/env.schema.spec-helpers';
import type { Effort } from '../../contract/steps/effort';
import { expectJsonFile } from '../../testing/golden-file.spec-helpers';
import type { AgentPrintInput } from './agent-runtime';
import { RUNTIME_NAMES, runtimeFor, type RuntimeName } from './agent-runtime.registry';

const LAUNCHES_FILE = join(__dirname, '../../../../docker/sandbox/cli-launches.json');
const CHAT_ID = '00000000-0000-4000-8000-000000000001';

/** The Claude model of the shipped plan setting; defaults.env names no Codex or Cursor model. */
function claudeModel(): string {
  const plan = shippedDefaults().AGENTS_PLAN ?? '';
  const [, model] = plan.split(':');
  if (!plan.startsWith('claude:') || !model) {
    throw new Error(`AGENTS_PLAN in defaults.env does not name a Claude model: ${plan}`);
  }
  return model;
}

function modelOf(name: RuntimeName): string {
  if (name === 'claude') return claudeModel();
  return name === 'codex' ? 'gpt-6.1-sol' : 'grok-4.7';
}

/** Every launch the runtime builds, by name, as the arguments after its command. */
function launchesOf(name: RuntimeName): Record<string, string[]> {
  const runtime = runtimeFor(name);
  const model = modelOf(name);
  const base: AgentPrintInput = {
    model,
    prompt: 'hi',
    mounts: [{ containerPath: '/work' }],
    resumeChatId: null,
    mode: 'agent',
    tools: 'write',
    instructionsFile: '/work/brief/instructions/implement.md',
  };
  const launch = (input: AgentPrintInput, effort?: Effort): string[] =>
    cliArgs(runtime, input, { briefs: true, effort }).args;
  const launches: Record<string, string[]> = {
    print: launch(base),
    effort: launch(base, 'high'),
    resume: launch({ ...base, resumeChatId: CHAT_ID }),
    plan: launch({ ...base, mode: 'plan' }),
    ask: launch({ ...base, mode: 'ask' }),
    'read-only': launch({ ...base, tools: 'none' }),
  };
  if (runtime.hasHelpers) {
    launches.helper = launch({ ...base, helper: { model, effort: 'medium', prompt: 'read' } });
  }
  const modelList = runtime.modelListArgs();
  if (modelList) {
    launches['model-list'] = modelList;
  }
  return launches;
}

describe('the launches of every runtime', () => {
  const recorded = readFileSync(join(__dirname, 'cursor/models.recorded.txt'), 'utf8');
  beforeAll(() => runtimeFor('cursor').useModelList(recorded));
  afterAll(() => runtimeFor('cursor').useModelList(''));

  it('equal docker/sandbox/cli-launches.json, which the image check runs in each CLI', () => {
    const value = Object.fromEntries(
      RUNTIME_NAMES.map((name) => [name, { command: runtimeFor(name).command, launches: launchesOf(name) }]),
    );
    expectJsonFile(LAUNCHES_FILE, `${JSON.stringify(value, null, 2)}\n`);
  });

  it('give the Cursor effort launch an effort id, and every print launch its partial output', () => {
    const cursor = launchesOf('cursor');
    expect(cursor.effort).toContain('grok-4.7-high');
    expect(cursor.print).not.toContain('grok-4.7-high');
    expect(launchesOf('claude').print).toContain('--include-partial-messages');
    expect(cursor.print).toContain('--stream-partial-output');
  });
});
