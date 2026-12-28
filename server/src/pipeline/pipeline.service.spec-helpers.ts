import { seedMigratedDatabase } from '../testing/migrated-database.spec-helpers';
import 'reflect-metadata';
import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import { join } from 'path';
import { SwarmloopConfigModule } from '../config/config.module';
import { writeEnvOverrides } from '../testing/env.spec-helpers';
import { AGENT_RUNNER } from '../agent/run/runner';
import { SandboxService } from '../sandbox/sandbox.service';
import { backgroundWork } from '../core/runtime/background-work';
import { PipelineModule } from './pipeline.module';

/** A started step runs in the background. Wait for it to release the key before the app closes. */
export async function settle(): Promise<void> {
  await backgroundWork.settled();
}

export async function boot(root: string): Promise<TestingModule> {
  await seedMigratedDatabase(root);
  await writeEnvOverrides(root, {
    REQUIREMENTS_VIA: 'direct',
    GITLAB_BASE_URL: '',
    GITHUB_BASE_URL: '',
    MAX_RETURNS: '3',
    MAX_RUN_USD: '25',
    AGENTS_PLAN: 'cursor:opus-5.5-extra-high',
    AGENTS_IMPLEMENT: 'cursor:grok-4.7',
    AGENTS_REVIEW: 'cursor:opus-5.5-extra-high',
    SWARMLOOP_ROOT: root,
  });
  return Test.createTestingModule({
    imports: [SwarmloopConfigModule.forRoot(join(root, '.env')), PipelineModule],
  })
    .overrideProvider(AGENT_RUNNER)
    .useValue({ run: jest.fn() })
    .overrideProvider(SandboxService)
    .useValue({
      assertReady: jest.fn().mockResolvedValue(undefined),
      attemptRunning: jest.fn().mockResolvedValue(false),
      stopRun: jest.fn().mockResolvedValue('gone'),
    })
    .compile();
}
