import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { EnvironmentService } from '../environment/environment.service';
import { mkdirSync } from 'fs';
import { copyMainWithOrigin, git } from './git-fixture';
import { join } from 'path';
import { writeEnvOverrides } from './env.spec-helpers';
import { seedMigratedDatabase } from './migrated-database.spec-helpers';
import { SwarmloopConfigModule } from '../config/config.module';
import { AuthModule } from '../auth/auth.module';
import { HistoryModule } from '../history/history.module';
import { storeOrigins } from './stored-origins.spec-helpers';
import { AppConfig } from '../config/env/env';
import { DocumentRepository } from '../history/documents/document.repository';
import { RunRepository } from '../history/runs/run.repository';
import { LiveModule } from '../live/live.module';
import type { VisitDraft } from '../history/visits/visit';
import type { AgentCallRepository } from '../history/agent-calls/agent-call.repository';
import { CommandService } from '../pipeline/commands/command.service';
import { StartGate } from '../pipeline/commands/start-gate';
import { RunGuards } from '../pipeline/lifecycle/run-guards';
import { SubtaskPort } from '../pipeline/subtasks/port';
import { SubtaskMergeRecord } from '../pipeline/subtasks/merge-record';
import { MergeOutcomeRecord } from '../steps/shared/publishing/merge-outcome';
import { MergeRequestLookup } from '../steps/merge-request/lookup';
import { specPlanning } from '../pipeline/subtasks/port.spec-helpers';
import { PlanConversation } from '../steps/shared/planning/plan-conversation';
import { Clock } from '../core/clock';
import { VisitRepository } from '../history/visits/visit.repository';
import { SubtaskOps } from '../steps/shared/subtasks/subtask-ops';
import { EpicTasksMove } from '../steps/shared/epics/epic-tasks-move';
import { AgentDoor } from '../steps/shared/agent-start/agent-door';
import { AgentLauncher } from '../steps/shared/agent-start/agent-launcher';
import { SpendLimit } from '../steps/shared/limits/spend-limit';
import { TurnInput } from '../steps/shared/visits/turn-input';
import { CodeHostRegistry } from '../integrations/code-host/code-host.registry';
import { RunStop } from '../agent/run/stop';
import { PipelineService } from '../pipeline/pipeline.service';
import { writeRunState } from '../history/run-state';
import { QuestionHolds } from '../steps/shared/questions/question-holds';
import { QuestionPassOn } from '../pipeline/planner/question-pass-on';
import { StepRegistry } from '../steps/step.registry';
import { RunFolders } from '../pipeline/lifecycle/run-folders';
import { ProjectAppendService } from '../steps/prepare/project-append.service';
import { ISSUE_TRACKER } from '../integrations/issue-tracker/tokens';
import { SubtaskClose } from '../api/run-commands/subtask-close';
import { RunAnswersService } from '../api/run-commands/run-answers.service';
import { RunCommandsService } from '../api/run-commands/run-commands.service';
import { RunSubtaskCommandsService } from '../api/run-commands/run-subtask-commands.service';
import { StatsPageReport } from '../api/stats/page/report';
import { CheckNames } from '../api/stats/page/check-names';
import { RunQueriesService } from '../api/run-queries/run-queries.service';
import { RunFiles } from '../api/files/run-files';
import { RunListRows } from '../api/run-queries/run-list/rows';
import { EtaSummary } from '../pipeline/eta-summary';
import { RunReport } from '../steps/shared/reports/run-report';
import { RunRebaseService } from '../api/run-commands/run-rebase.service';
import { WorkspaceGuard } from '../pipeline/lifecycle/workspace-guard';
import { RunAuthor } from '../steps/shared/reports/run-author';
import { RebasedPublisher } from '../steps/shared/publishing/rebased-publisher';
import { RunRebase, RunRebaseEnvironment } from '../steps/run-rebase';
import { RunMoves } from '../steps/shared/base-moves/run-moves';
import { RunNames } from '../steps/shared/reports/run-names';
import { MergeRequestDrafts } from '../steps/merge-request/draft';

export { git };

const agent = { runtime: 'claude', model: 'opus', mode: 'agent', timeLimitMs: 1000, session: 'fresh' as const };
const descriptors = [
  { name: 'implement', kind: 'agent', agent },
  { name: 'code-review', kind: 'agent', agent, reviewers: [{ name: 'quality', model: 'opus', mode: 'agent' }] },
  { name: 'commit', kind: 'server' },
];

export async function boot(
  root: string,
  pipeline: {
    startDetached: jest.Mock;
    stop?: jest.Mock;
    replay?: jest.Mock;
    interrupt?: jest.Mock;
    claimed?: (key: string) => boolean;
    leaving?: (key: string) => { command: string; step: string; retryAt?: string } | null;
  } = {
    startDetached: jest.fn(),
  },
  folders?: { remove: jest.Mock },
  env: Record<string, string> = {},
) {
  await seedMigratedDatabase(root);
  await writeEnvOverrides(root, {
    GITLAB_BASE_URL: 'https://gitlab.example',
    GITLAB_TOKEN: 'token',
    SWARMLOOP_ROOT: root,
    ...env,
  });
  const app = await Test.createTestingModule({
    imports: [SwarmloopConfigModule.forRoot(join(root, '.env')), HistoryModule, LiveModule, AuthModule],
    providers: [
      RunQueriesService,
      StatsPageReport,
      CheckNames,
      RunFiles,
      QuestionHolds,
      QuestionPassOn,
      RunListRows,
      EtaSummary,
      RunReport,
      RunCommandsService,
      RunAnswersService,
      RunSubtaskCommandsService,
      SubtaskClose,
      CommandService,
      StartGate,
      AgentDoor,
      SpendLimit,
      TurnInput,
      {
        provide: RunGuards,
        useFactory: (runs: RunRepository, documents: DocumentRepository, limit: SpendLimit) =>
          new RunGuards(runs, documents, limit, {} as never, {} as never),
        inject: [RunRepository, DocumentRepository, SpendLimit],
      },
      {
        provide: PlanConversation,
        useFactory: specPlanning,
        inject: [AgentDoor, VisitRepository, DocumentRepository, AppConfig, Clock, RunRepository],
      },
      SubtaskMergeRecord,
      MergeOutcomeRecord,
      MergeRequestLookup,
      SubtaskPort,
      { provide: SubtaskOps, useExisting: SubtaskPort },
      EpicTasksMove,
      { provide: AgentLauncher, useValue: {} },
      {
        provide: CodeHostRegistry,
        useValue: { gitAccessFor: () => Promise.resolve({ readerFor: () => null }) },
      },
      RunStop,
      RunRebaseService,
      RunRebase,
      RunMoves,
      {
        provide: RunNames,
        useFactory: (documents: DocumentRepository, config: AppConfig, runs: RunRepository) =>
          new RunNames({ documents, config, runs } as never),
        inject: [DocumentRepository, AppConfig, RunRepository],
      },
      { provide: RunAuthor, useValue: { of: async () => null } },
      {
        provide: RebasedPublisher,
        useValue: { publishRebased: async () => undefined, written: async (_run: unknown, names: string[]) => names },
      },
      MergeRequestDrafts,
      { provide: WorkspaceGuard, useValue: { ensureForRequest: async () => undefined } },
      { provide: RunRebaseEnvironment, useExisting: EnvironmentService },
      { provide: EnvironmentService, useValue: { refreshAfterRebase: jest.fn().mockResolvedValue(undefined) } },
      {
        provide: PipelineService,
        useValue: {
          claimed: () => false,
          leaving: () => null,
          interrupt: async () => ({ kind: 'left', hold: { stopped: () => false, release: () => undefined } }),
          ...pipeline,
        },
      },
      {
        provide: StepRegistry,
        useValue: {
          describe: () => descriptors,
          get: (name: string) => (name === 'implement' ? { usesModel: true } : null),
        },
      },
      { provide: ProjectAppendService, useValue: { add: jest.fn(), flush: jest.fn() } },
      folders
        ? { provide: RunFolders, useValue: folders }
        : {
            provide: RunFolders,
            // No checkout lists a worktree, so every worktree folder goes through the plain removal.
            useFactory: (config: AppConfig, runs: RunRepository) =>
              new RunFolders(
                runs,
                { registered: async () => false, removeWorktree: async () => undefined } as never,
                config,
              ),
            inject: [AppConfig, RunRepository],
          },
      {
        provide: ISSUE_TRACKER,
        useValue: { fetch: jest.fn(), ticketKeys: async (text: string) => text.match(/PROJ-\d+/g) ?? [] },
      },
    ],
  }).compile();
  await storeOrigins(app, root);
  return app;
}

export function visit(step: string, status: string): VisitDraft {
  const now = new Date().toISOString();
  return {
    step,
    model: null,
    mode: null,
    startedAt: now,
    finishedAt: now,
    durationMs: 0,
    status,
    exitCode: 0,
    killReason: null,
    tokensIn: 0,
    tokensOut: 0,
    usd: 0,
    samples: [],
    document: null,
    resumed: false,
  };
}

/** One finished call of the log, as the launcher writes it, for a visit's `callIds`. */
export async function loggedCall(
  calls: AgentCallRepository,
  call: {
    model: string;
    startedAt: string;
    finishedAt: string;
    durationMs: number;
    requestText: string;
    responseText: string;
    chatId?: string;
  },
): Promise<number> {
  const id = await calls.open({
    kind: 'call',
    startedAt: call.startedAt,
    ...(call.chatId ? { chatId: call.chatId } : {}),
    resumed: false,
    runtime: 'claude',
    model: call.model,
    requestText: call.requestText,
  });
  await calls.finish(id, {
    endKind: 'done',
    finishedAt: call.finishedAt,
    durationMs: call.durationMs,
    responseText: call.responseText,
  });
  return id;
}

export async function remember(
  runs: RunRepository,
  documents: DocumentRepository,
  key: string,
  step: string,
  status: string,
) {
  const run = await save(runs, key, step, status);
  await documents.putDocument(
    run,
    'requirements',
    `${JSON.stringify({
      prompt: 'Ship the field\n',
      tickets: [{ key, summary: 'Ship the field', description: '', acceptanceCriteria: '', comments: [] }],
      epic: null,
      epics: [],
      files: [],
      pages: [],
    })}\n`,
  );
  await documents.putDocument(run, 'repos', 'demo\n');
  return run;
}

export function featureWorktree(root: string, key: string, repo = 'demo'): { tree: string; clone: string } {
  const { clone } = copyMainWithOrigin(root, repo);
  const tree = join(root, 'worktrees', key, repo);
  mkdirSync(join(tree, '..'), { recursive: true });
  git(clone, ['worktree', 'add', '-b', `feature/${key}-ship-the-field`, tree, 'main']);
  return { tree, clone };
}

export function isAncestor(cwd: string, base: string): boolean {
  try {
    git(cwd, ['merge-base', '--is-ancestor', base, 'HEAD']);
    return true;
  } catch {
    return false;
  }
}

export function hostFetch(bare: string, token: string): () => void {
  const entries = [
    ['protocol.file.allow', 'always'],
    [`url.${bare}.insteadOf`, `https://oauth2:${token}@gitlab.example/group/demo.git`],
  ];
  const start = Number(process.env.GIT_CONFIG_COUNT);
  const base = Number.isInteger(start) && start > 0 ? start : 0;
  const savedCount = process.env.GIT_CONFIG_COUNT;
  const saved = entries.map((_, index) => {
    const slot = String(base + index);
    return { slot, key: process.env[`GIT_CONFIG_KEY_${slot}`], value: process.env[`GIT_CONFIG_VALUE_${slot}`] };
  });
  entries.forEach(([key, value], index) => {
    const slot = String(base + index);
    process.env[`GIT_CONFIG_KEY_${slot}`] = key;
    process.env[`GIT_CONFIG_VALUE_${slot}`] = value;
  });
  process.env.GIT_CONFIG_COUNT = String(base + entries.length);
  return () => {
    if (savedCount === undefined) {
      delete process.env.GIT_CONFIG_COUNT;
    } else {
      process.env.GIT_CONFIG_COUNT = savedCount;
    }
    for (const item of saved) {
      if (item.key === undefined) {
        delete process.env[`GIT_CONFIG_KEY_${item.slot}`];
      } else {
        process.env[`GIT_CONFIG_KEY_${item.slot}`] = item.key;
      }
      if (item.value === undefined) {
        delete process.env[`GIT_CONFIG_VALUE_${item.slot}`];
      } else {
        process.env[`GIT_CONFIG_VALUE_${item.slot}`] = item.value;
      }
    }
  };
}

export async function save(runs: RunRepository, key: string, step: string, status: string, attemptsReview = 0) {
  await runs.begin(key, step);
  return runs.change(key, (run) => {
    writeRunState(run, { status, currentStep: step });
    run.attemptsReview = attemptsReview;
    if (status === 'running' && step === 'code-review') {
      // A log counts for the open round only when its file is newer than the round start. The kernel dates files with a coarser clock than the one that dated the claim, so a log written right after it can look older. The round began a minute ago.
      run.stepStartedAt = new Date(Date.now() - 60_000).toISOString();
    }
  });
}
