import type { AgentEnvironment, PreparedEnvironment } from '../../../environment/project/types';
import type { ProjectEnvironments } from '../../../environment/project/environments';
import type { RunEntity } from '../../../history/entities';
import { packageRegistries } from '../../../sandbox/launch/hosts';
import { skillPrompt, LOCAL_RUN_RULE } from '../prompts/skill-prompt';
import { NEAR_TESTS_RULE } from '../git-work/near-tests-rule';
import { implementFollowUp, implementImproveFollowUp } from '../../implement/implement.prompts';
import { agentWorkplace } from './agent-environment';

const input = { run: {} as RunEntity, key: 'k', step: 'implement', mounts: [], runtime: 'claude' as const };

function environments(prepared: AgentEnvironment | null): Pick<ProjectEnvironments, 'prepare'> {
  return { prepare: () => Promise.resolve(prepared) };
}

function prepared(network?: 'registries' | 'setup'): PreparedEnvironment {
  return {
    launch: {
      image: 'img',
      cliVolume: 'swarmloop-cli-codex-0123456789ab',
      path: '/usr/bin',
      certFile: false,
      caches: [],
    },
    record: {
      repo: 'shop',
      config: { source: '.swarmloop.json', cache: [], checks: [], ...(network ? { network } : {}) },
    },
  };
}

describe('agentWorkplace hosts', () => {
  const withHosts = (network?: 'registries' | 'setup'): PreparedEnvironment => {
    const project = prepared(network);
    project.record.config.hosts = { agent: ['pub.dev'] };
    project.origins = ['git.corp.example'];
    return project;
  };

  it('adds the manifest hosts to the registries and reports them as their own field', async () => {
    const place = await agentWorkplace(environments(withHosts()), input, 'p');
    expect(place.allowHosts).toEqual([...packageRegistries(), 'pub.dev']);
    expect(place.manifestHosts).toEqual({ hosts: ['pub.dev'], origins: ['git.corp.example'] });
  });

  it('gives the agent no host when only the setup reaches the registries', async () => {
    const place = await agentWorkplace(environments(prepared('setup')), input, 'p');
    expect(place.allowHosts).toEqual([]);
    expect(place.manifestHosts).toBeUndefined();
  });

  it('keeps exactly the registries without hosts', async () => {
    const place = await agentWorkplace(environments(prepared()), input, 'p');
    expect(place.allowHosts).toEqual(packageRegistries());
    expect(place).not.toHaveProperty('manifestHosts');
  });
});

describe('agentWorkplace without a project image', () => {
  it('works in the agent image under the local rule and keeps the hosts and network of the record', async () => {
    const { launch: _launch, ...record } = prepared('registries');
    record.record.config.hosts = { agent: ['pub.dev'] };
    record.origins = ['git.corp.example'];
    const place = await agentWorkplace(environments(record), input, 'p');
    expect(place.executionRules).toBe(LOCAL_RUN_RULE);
    expect(place.project).toBeUndefined();
    expect(place.allowHosts).toEqual([...packageRegistries(), 'pub.dev']);
    expect(place.manifestHosts).toEqual({ hosts: ['pub.dev'], origins: ['git.corp.example'] });
    const setupOnly = await agentWorkplace(environments({ record: prepared('setup').record }), input, 'p');
    expect(setupOnly.allowHosts).toEqual([]);
  });
});

describe('agentWorkplace', () => {
  it.each(['implement', 'implement-improve'])(
    'uses current environment permissions for fresh and resumed %s',
    async (step) => {
      const first = skillPrompt(step, '{"prompt":"Update the field"}', ['shop'], [], [], { deferExecutionRules: true });
      const resumed =
        step === 'implement'
          ? implementFollowUp('- update the field', null, [], null)
          : implementImproveFollowUp(null, null);
      const checks = ['npm test', 'npm run lint', 'npm run typecheck'];
      for (const prompt of [first, resumed]) {
        for (const network of ['registries', 'setup'] as const) {
          const project = prepared(network);
          project.record.config.checks = checks;
          const place = await agentWorkplace(environments(project), { ...input, step }, prompt);
          expect(place.prompt).not.toContain('Do not run tests');
          expect(place.prompt).not.toContain('Tests run only');
          expect(place.prompt.split(NEAR_TESTS_RULE)).toHaveLength(2);
          const [beforeList, list = ''] = place.prompt.split('leave them to it, except a check that came back red:');
          expect(list).not.toBe('');
          for (const check of checks) {
            expect(beforeList).not.toContain(`\`${check}\``);
            expect(list.split(`- \`${check}\``)).toHaveLength(2);
          }
          for (const phrase of ['You may run any command', 'build, lint, type check', 'name the checks you ran']) {
            expect(place.prompt).not.toContain(phrase);
          }
          expect(place.prompt).toContain('name the tests you ran');
        }
        const fallback = await agentWorkplace(environments(null), { ...input, step }, prompt);
        expect(fallback.prompt).toContain(LOCAL_RUN_RULE);
        expect(fallback.project).toBeUndefined();
      }
    },
  );

  it('retains an old checklist and scopes inherited planning restrictions on resume', async () => {
    const plan = '- Fix the field.\n- Do not run tests in this sandbox.';
    const place = await agentWorkplace(
      environments(prepared()),
      input,
      implementFollowUp(plan, '## checks\nFAIL npm test', [], null),
    );
    expect(place.prompt).toContain(plan);
    expect(place.prompt).toContain('including resumed sessions');
    expect(place.prompt).toContain(
      'A sandbox test ban copied from those stages into a checklist does not restrict this project environment.',
    );
    expect(place.prompt).toContain(
      'The repository names no checks, so the checks step runs none; CI on the pushed branch is the first full check.',
    );
  });

  it('lets an agent without a project environment reach the registries', async () => {
    const place = await agentWorkplace(environments(null), input, 'prompt');
    expect(place).toEqual({
      prompt: `prompt\n\n${LOCAL_RUN_RULE}\n`,
      executionRules: LOCAL_RUN_RULE,
      allowHosts: packageRegistries(),
    });
  });

  it('gives the registries to the agent by default', async () => {
    expect((await agentWorkplace(environments(prepared()), input, 'p')).allowHosts).toEqual(packageRegistries());
  });

  it('keeps the agent to the model API when the project keeps the registries to its setup', async () => {
    const place = await agentWorkplace(environments(prepared('setup')), input, 'p');
    expect(place.allowHosts).toEqual([]);
    expect(place.project?.image).toBe('img');
  });
});
