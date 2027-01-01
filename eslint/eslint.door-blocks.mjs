// One block for each door. Its files and ignores are the scope the door had as a structure rule: the files that may
// pass the door are in ignores, each with its reason where one was written down. Each door has its own rule key.
import { doorPlugin } from './eslint.door-rules.mjs';

const SPECS = ['**/*.spec.ts', '**/*.spec-helpers.ts'];
const SERVER = ['server/src/**/*.ts'];

const START_GATE_FILES = [
  'server/src/pipeline/commands/start-gate.ts',
  'server/src/api/**',
  'server/src/pipeline/pipeline.service.ts',
  'server/src/pipeline/lifecycle/run-lifecycle.ts',
  'server/src/pipeline/planner/act-sender.ts', // sends a planner's act (its resume, replay or skip) through CommandService, the one send of them
];

function door(key, { files = SERVER, ignores = SPECS, ...options }) {
  return { files, ignores, plugins: { door: doorPlugin }, rules: { [`door/${key}`]: ['error', options] } };
}

export const doorRuleBlocks = [
  door('derive-state', {
    ignores: [
      'server/src/history/run-state.ts', // the one door through which a run's state is derived
      'server/src/history/run-state.spec.ts',
    ],
    names: ['deriveState'],
    message: "Derive a run's state only in history/run-state.ts.",
  }),
  door('outside-wait-test', {
    ignores: [
      ...SPECS,
      'server/src/steps/shared/limits/model-host-unavailable.ts', // raises ModelHostUnavailable and tells a model host outage from a code host outage (isModelOutage)
    ],
    names: ['HostUnavailable', 'RuntimeLimit', 'ModelHostUnavailable'],
    message: 'Tell a wait from a failure through the outside-wait table, not by testing the class of the error.',
  }),
  door('state-write', {
    ignores: [
      ...SPECS,
      'server/src/history/run-state.ts', // the one door through which a run's state changes
      'server/src/history/runs/run-state-sql.ts', // the SQL that reads a run's state columns, re-exported by run-state.ts; it writes nothing
      'server/src/history/migrations/**', // a migration rewrites stored rows, not a run's change
    ],
    message: 'Write the state of a run through history/run-state.ts.',
  }),
  door('history-state-write', {
    files: ['server/src/history/**/*.ts'],
    ignores: [
      ...SPECS,
      'server/src/history/run-state.ts', // the one door through which a run's state changes
      'server/src/history/runs/run-state-sql.ts', // the SQL that reads a run's state columns, re-exported by run-state.ts; it writes nothing
      'server/src/history/migrations/**', // a migration rewrites stored rows, not a run's change
      'server/src/history/runs/run.entity.ts', // declares the columns
      'server/src/history/runs/conditional-write.ts', // writes the columns its caller changed, which come from run-state.ts
      'server/src/history/commands/command.repository.ts', // a command's own state column, not a run's
      'server/src/history/commands/accepted-command.ts', // a command's own state column, not a run's
    ],
    message: 'Write the state of a run through history/run-state.ts: a write of the run row takes columns it built.',
  }),
  door('agent-launcher', {
    ignores: [
      ...SPECS,
      'server/src/steps/shared/agent-start/agent-door.ts',
      'server/src/steps/shared/agent-start/agent-launcher.ts',
      'server/src/pipeline/pipeline.module.ts',
      'server/src/pipeline/lifecycle/run-settler.ts',
    ],
    names: ['AgentLauncher'],
    message: 'Start an agent through AgentDoor, not AgentLauncher.',
  }),
  door('start-gate-detached', {
    ignores: [...SPECS, ...START_GATE_FILES],
    names: ['startDetached'],
    message: 'Start a run through the start gate.',
  }),
  door('start-gate-resume', {
    ignores: [...SPECS, ...START_GATE_FILES],
    message: 'Accept a resume only in the start gate: a command whose type is not written out may be one.',
  }),
  door('by-parent', {
    ignores: [...SPECS, 'server/src/pipeline/subtasks/rebases.ts'],
    key: 'byParent',
    value: true,
    message: 'Only subtask rebases send a part its move as its parent.',
  }),
  door('takes-main', {
    ignores: [
      ...SPECS,
      'server/src/steps/shared/epics/epic-between-passes.ts',
      'server/src/steps/run-rebase.ts',
      'server/src/pipeline/backlog/main/epic-main-moves.ts',
      'server/src/pipeline/backlog/main/wait-wake.ts', // leaves an epic that the epic main move takes to it
    ],
    names: ['takesMain'],
    message: 'Only the epic main door decides which epic takes main.',
  }),
  door('code-host', {
    ignores: [
      ...SPECS,
      'server/src/integrations/code-host/**', // the door itself: the registry builds the hosts of a person
      'server/src/steps/prepare/remote-repositories.service.ts', // a person's own list, clone and create
      'server/src/steps/shared/git-work/repository-host.ts', // a person's own main reading
      'server/src/steps/shared/publishing/rebased-publisher.ts', // git push credentials of the run's person, no host API call
      'server/src/readiness/readiness.service.ts', // the server's own token, no person
      'server/src/testing/**', // test harness that stubs the door; product code never imports it
    ],
    message: "Reach a code host through CodeHostRegistry.hostFor(run) or forRun(person): the door of the run's person.",
  }),
  door('adapter-create', {
    ignores: [
      ...SPECS,
      'server/src/integrations/code-host/**', // the door itself: the registry builds the hosts from the adapters
    ],
    message: 'Only the code host registry builds a host from an adapter.',
  }),
  door('own-change', {
    ignores: [...SPECS, 'server/src/git/rebase/carry/own-change.ts', 'server/src/pipeline/merges/parent-tree-sync.ts'],
    sequences: [['--onto'], ['merge-base', 'HEAD']],
    message: 'Only the own-change files say what a move carries.',
  }),
  door('start-wait', {
    ignores: [...SPECS, 'server/src/steps/shared/agent-start/start-waits.ts'],
    names: ['recordStartWait'],
    message: 'Only start-waits records the wait of an agent start.',
  }),
  door('log-document-kind', {
    ignores: ['**/*.spec.ts', 'server/src/api/run-view/visits/live.ts'],
    key: 'kind',
    value: 'log',
    message: 'The log document is written by the agent launcher and read by the live view.',
  }),
  door('log-document-artifact', {
    ignores: ['**/*.spec.ts', 'server/src/api/run-view/visits/live.ts'],
    receivers: ['ARTIFACTS'],
    member: 'log',
    message: 'The log document is written by the agent launcher and read by the live view.',
  }),
  door('server-checks', {
    ignores: [...SPECS, 'server/src/steps/checks/checks.step.ts', 'server/src/environment/**'],
    receivers: ['EnvironmentService', 'ProjectEnvironments'],
    member: 'check',
    message: 'Only the checks step calls the server checks.',
  }),
  door('state-icon-table', {
    files: ['dashboard/**/*.{ts,tsx}'],
    ignores: ['**/*.test.{ts,tsx}', 'dashboard/test/**', 'dashboard/components/ui/status/state-icon.tsx'],
    message: 'The one table from a state to its icon is in components/ui/status/state-icon.tsx.',
  }),
  door('step-stats-read', {
    ignores: [
      ...SPECS,
      'server/src/history/step-status.ts', // the one reader of every row, the status of a step
      'server/src/history/runs/run-removal.ts', // removes every row of a run, open ones included
      'server/src/history/migrations/**', // a migration corrects the stored rows as they are
    ],
    message:
      'Read step rows through history/stats/finished.ts: take FINISHED_ROW or finishedSql, so an open row is never read as a visit.',
  }),
  door('step-status-write', {
    ignores: [
      ...SPECS,
      'server/src/history/step-status.ts', // the one writer of a step's status
      'server/src/history/migrations/**', // a migration corrects the stored rows as they are
    ],
    message: 'Write a step status only through history/step-status.ts: it is the one writer of step_stats.status.',
  }),
  door('input-schema', { message: 'Check this input through input(schema), the one input door.' }),
];
