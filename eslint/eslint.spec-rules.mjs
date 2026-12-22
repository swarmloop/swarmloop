// Lint rules for test code: specs wait on fake time only, and start a real process only in whole-flow specs or through git-fixture.
export const SOCKET_SYNTAX = {
  selector: "CallExpression[callee.object.name='socket'][callee.property.name=/^(on|off)$/]",
  message: 'Subscribe to socket events only in features/shell/use-live-bridge.ts',
};
export const KEY_ID_SYNTAX = {
  selector: "JSXAttribute[name.name='key'] > JSXExpressionContainer > MemberExpression[property.name='id']",
  message: 'An id can be -1 for a live visit: key a list by the visit `key`.',
};
export const DATE_SYNTAX = {
  selector: "NewExpression[callee.name='Date'][arguments.length=0]",
  message: 'Read time through Clock.',
};

// The fields of a run that one module writes: history/run-state.ts. Every other writer calls it.
export const RUN_STATE_WRITE = {
  selector:
    'AssignmentExpression[left.type="MemberExpression"][left.property.name=/^(status|currentStep|ownerPid|ownerInstance|activeAttempt|state|stateReason)$/]',
  message: 'Write the state of a run through history/run-state.ts (writeRunState, claim, release or finalize).',
};

// Git runs on a checkout through the runners that trust it: git.ts, worktree-tree.ts and sandbox/mounts/project-git.ts.
export const GIT_PROCESS = {
  // Any call that takes 'git' first: execFile, spawn, or a promisified alias such as run('git', ...).
  selector: "CallExpression[arguments.0.value='git']",
  message:
    'Run git through server/src/git/git.ts, worktree-tree.ts or sandbox/mounts/project-git.ts, which trust the checkout.',
};

// A component's own idle, settled or whenIdle method, async or returning a Promise, is a door around the register.
export const DOOR_METHOD = {
  selector:
    "MethodDefinition[key.name=/^(idle|settled|whenIdle)$/]:matches([value.async=true], [value.returnType.typeAnnotation.typeName.name='Promise'])",
  message:
    'Run work that outlives a call through backgroundWork (core/runtime/background-work.ts) and wait with app.settled(), not a door of your own.',
};

// The receivers a spec waits through: a TestApp under each name the tree gives it, and the register. The default config has
// no type information, so a receiver is matched by the name it is called by.
export const SETTLE_RECEIVERS = ['app', 'world', 'test', 'testApp', 'served', 'shared', 'backgroundWork'];
const SETTLE_RECEIVER = `/^(${SETTLE_RECEIVERS.join('|')})$/`;

// A spec never calls a component's idle or whenIdle, and calls settled only on one of the receivers above.
const SPEC_DOOR_SYNTAX = {
  selector: `:matches(CallExpression[callee.property.name=/^(idle|whenIdle)$/], CallExpression[callee.property.name='settled']:not([callee.object.name=${SETTLE_RECEIVER}]):not([callee.object.property.name=${SETTLE_RECEIVER}]):not([callee.object.callee.name=${SETTLE_RECEIVER}]))`,
  message: "Wait with app.settled() or backgroundWork.settled(), never a component's idle, settled or whenIdle.",
};

const TIMER_MODULE = '/^(node:)?timers\\/promises$/';
const PROCESS_MODULE = '/^(node:)?child_process$/';
const CLOCK_READ = "CallExpression[callee.object.name=/^(Date|performance)$/][callee.property.name='now']";

const WAIT_SYNTAX = [
  {
    selector: 'CallExpression[callee.name=/^(setTimeout|setInterval)$/]',
    message: 'Use fake timers instead of waiting on real time in specs.',
  },
  {
    selector: `ImportDeclaration[source.value=${TIMER_MODULE}]`,
    message: 'Use fake timers instead of timers/promises in specs.',
  },
  {
    selector: `CallExpression[callee.name='require'][arguments.0.value=${TIMER_MODULE}]`,
    message: 'Use fake timers instead of timers/promises in specs.',
  },
  {
    selector: `:matches(WhileStatement, DoWhileStatement, ForStatement, ForInStatement, ForOfStatement):has(${CLOCK_READ})`,
    message: 'Do not poll real time in a loop in specs: use fake timers.',
  },
];

const PROCESS_SYNTAX = [
  {
    selector: `ImportDeclaration[source.value=${PROCESS_MODULE}]`,
    message:
      'Start git through server/src/testing/git-fixture.ts, and a process or container only in a whole-flow spec.',
  },
  {
    selector: `CallExpression[callee.name='require'][arguments.0.value=${PROCESS_MODULE}]`,
    message:
      'Start git through server/src/testing/git-fixture.ts, and a process or container only in a whole-flow spec.',
  },
];

// Specs that keep a real process on purpose, one line each with its reason.
export const PROCESS_EXCEPTIONS = [
  // Proves the lock between two real processes, which a fake cannot show.
  'server/src/pipeline/subtasks/worktree-lock.spec.ts',
  // Runs the real hook script as a child process.
  'server/src/integrations/agent-runtime/claude/hook.spec.ts',
  // Proves what a real child process reads from stdin.
  'server/src/sandbox/launch/stdin.spec.ts',
  // Proves the conditional write against a second real process on the same database file.
  'server/src/testing/faults/concurrent-run-change.spec.ts',
  // Starts the private PostgreSQL cluster of the specs with initdb and pg_ctl, which only a real process can do.
  'server/src/testing/postgres-server.spec-helpers.ts',
];

const PROCESS_IGNORES = ['**/*.e2e.spec.ts', 'server/src/testing/git-fixture.ts', ...PROCESS_EXCEPTIONS];

const GROUPS = [
  {
    files: ['server/src/**/*.spec.ts', 'server/src/**/*.spec-helpers.ts', 'server/test/**'],
    ignores: [],
    extra: [SPEC_DOOR_SYNTAX],
  },
  {
    // Testing support that is not a spec keeps the clock and run-state rules of the server, and the door rules.
    files: ['server/src/testing/**'],
    ignores: ['**/*.spec.ts', '**/*.spec-helpers.ts'],
    extra: [DATE_SYNTAX, RUN_STATE_WRITE, DOOR_METHOD, SPEC_DOOR_SYNTAX],
  },
  {
    // The socket selector is repeated: a later block replaces the options.
    files: ['dashboard/**/*.test.{ts,tsx}', 'dashboard/test/**'],
    ignores: [],
    extra: [SOCKET_SYNTAX],
  },
  {
    files: ['dashboard/features/run/**/*.test.{ts,tsx}'],
    ignores: [],
    extra: [SOCKET_SYNTAX, KEY_ID_SYNTAX],
  },
];

// Test support that keeps a real timer on purpose: only its wait rule is lifted, and the other rules of its group stay.
export const WAIT_EXCEPTIONS = [
  // The give-up of TestApp.settled(): a real timer just under the test timeout, which fires only when a wait never ends,
  // so the register can name the owners left.
  'server/src/testing/test-app.ts',
];

// The register's own spec calls the owner handles it tests, so it keeps every rule of its group but the door rule.
export const DOOR_EXCEPTIONS = ['server/src/core/runtime/background-work.spec.ts'];

export const specRuleBlocks = [
  ...GROUPS.flatMap(({ files, ignores, extra }) => [
    { files, ignores, rules: { 'no-restricted-syntax': ['error', ...extra, ...WAIT_SYNTAX] } },
    {
      files,
      ignores: [...ignores, ...PROCESS_IGNORES],
      rules: { 'no-restricted-syntax': ['error', ...extra, ...WAIT_SYNTAX, ...PROCESS_SYNTAX] },
    },
  ]),
  // The testing group's extra rules, without the wait rule and the product door rule, for the files that WAIT_EXCEPTIONS names.
  {
    files: WAIT_EXCEPTIONS,
    rules: { 'no-restricted-syntax': ['error', DATE_SYNTAX, RUN_STATE_WRITE, ...PROCESS_SYNTAX, SPEC_DOOR_SYNTAX] },
  },
  {
    files: DOOR_EXCEPTIONS,
    rules: { 'no-restricted-syntax': ['error', ...WAIT_SYNTAX, ...PROCESS_SYNTAX] },
  },
];
