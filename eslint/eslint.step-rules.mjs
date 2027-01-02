import { DATE_SYNTAX, DOOR_METHOD, GIT_PROCESS, RUN_STATE_WRITE } from './eslint.spec-rules.mjs';

const STEP_SYNTAX = [
  DATE_SYNTAX,
  RUN_STATE_WRITE,
  GIT_PROCESS,
  DOOR_METHOD,
  {
    selector: "CallExpression[callee.property.name='end'][arguments.length>=2]",
    message: 'Pass one object to end: { outcome, exitCode, line, ... }.',
  },
];

const DOCUMENT_CALL = {
  selector:
    'CallExpression[callee.property.name=/^(latestBody|latestDocument|hasDocument|listDocuments|putDocument)$/]',
  message: 'Read through the declared inputs or ctx.reread, and write through StepResult.outputs or ctx.write.',
};

// Folders under server/src/steps. A step reaches another step's behavior through a service in shared/, not its class.
const STEP_FOLDERS = [
  'branch',
  'code-review',
  'commit',
  'contract',
  'implement',
  'merge-request',
  'pipeline',
  'plan',
  'plan-improve',
  'prepare',
  'requirements',
  'research',
  'shared',
];

export const stepRuleBlocks = [
  {
    // Step code reads and writes documents through its declared inputs and outputs. The Date selector is repeated:
    // a later block replaces the options.
    files: ['server/src/steps/**/*.ts'],
    ignores: ['**/*.spec.ts', '**/*.spec-helpers.ts'],
    rules: { 'no-restricted-syntax': ['error', ...STEP_SYNTAX, DOCUMENT_CALL] },
  },
  {
    // The files that may call the document repository. Each reason is the whole case for the exception.
    files: [
      'server/src/steps/contract/**/*.ts', // the input reader is where a declared input is read
      'server/src/steps/step-core.ts', // the step core stores documents outside the visit and records the handoff
      'server/src/steps/agent-step.ts', // reads the parent's documents
      'server/src/steps/step-launch.ts', // reads the instructions a person gave the step, for each launch
      'server/src/steps/step.ts', // checks the stored plan and the required kind before a step starts
      'server/src/steps/run-rebase.ts', // a rebase of a stopped run has no visit to write through
      'server/src/steps/shared/planning/current-plan.ts', // reads the newest plan result of the run
      'server/src/steps/shared/screens/approved-looks.ts', // reads the stored plan result of the run and of each run above it, for the pages whose look the person approved: implement, checks and code review judge them outside the plan's own visit
      'server/src/steps/shared/planning/amendment.ts', // reads the plan chat revisions written after the latest implement visit
      'server/src/steps/shared/questions/stored-answer-errors.ts', // reads the validation errors attached to the agent's latest failed visit
      'server/src/steps/shared/visits/handoff.ts', // reads and merges the handoff document
      'server/src/steps/shared/visits/visit-input.ts', // reads the stored handoff, answers, returns, findings and plan chat a visit's input is made of
      'server/src/steps/shared/requirement-reads/requirements-review.ts', // reads the newest requirements review result and its document id, which names the review for a gap task
      'server/src/steps/shared/publishing/merge-summary.ts', // reads the summary a merged task's merge request wrote, for the parent's prompts
      'server/src/steps/shared/publishing/merged-files.ts', // reads the files a merged task changed, for the parent's prompts
      'server/src/steps/shared/publishing/merge-marks.ts', // reads the stored review, handoff, merged files and plan of a merged task, for the planner that looks at it
      'server/src/steps/shared/starters/starter-briefing.ts', // reads the parent's tasks, contract and requirements, and its children's results, for a subtask's prompts
      'server/src/steps/shared/starters/exchange-facts.ts', // reads the parent's contract and tasks and the run's answer record once per launch, for the starter exchange's check
      'server/src/steps/shared/starters/briefing-record.ts', // keeps what each chat of a subtask was told as a document of the run, between its visits
      'server/src/steps/shared/questions/answer-record.ts', // the one writer of a run's answers and answered_questions, and the one reader of the record its asks are checked against, outside any visit
      'server/src/steps/shared/questions/epic-copies.ts', // the one writer of the epic's copies of its parts' questions and of the record a part keeps of them, outside any visit
      'server/src/steps/shared/questions/part-asks.ts', // reads and closes the asks of a part between its visits: its questions and answers, outside any visit
      'server/src/steps/shared/subtasks/subtask-settled-at.ts', // reads the parent's task list, to say when a task was settled
      'server/src/steps/shared/subtasks/repository-docs.ts', // reads the run's repos, for the docs lists a rebase note leaves out, outside any visit
      'server/src/steps/shared/epics/epic-tasks-move.ts', // reads the parent's task list, to move each open task outside any visit: a Rebase or the end of a round has no visit to read through
      'server/src/steps/shared/publishing/rebased-publisher.ts', // records the refs it pushed for the implement step
      'server/src/steps/prepare/project-append.service.ts', // adds a project to a run between its visits
      'server/src/steps/commit/delivered.ts', // reads the stored reviews an unchanged tree is judged from
      'server/src/steps/code-review/input/review-input.ts', // reads the run's repos and records the ones it detaches
      'server/src/steps/code-review/round/review-round.ts', // reads the stored reviews a round continues from
      'server/src/steps/code-review/round/review-ask.ts', // reads the questions it asked and the answers a person gave
      'server/src/steps/code-review/round/review-exchange.ts', // reads the stored reviews and results an exchange is made from
      'server/src/steps/code-review/round/review-select.ts', // reads the stored reviews a round continues from
      'server/src/steps/code-review/report/review-report.ts', // reads the handoff the report is written from
      'server/src/steps/shared/reports/report-facts.ts', // reads the stored documents and visits a report is rendered from
      'server/src/steps/shared/reports/run-report.ts', // reads the stored parts of the report the merge request shows
      'server/src/steps/shared/publishing/merged-files-record.ts', // stores the files of a merge as a document of the run that merged, after its queue's pass and outside any visit
      'server/src/steps/shared/publishing/rebase-journal.ts', // keeps the rebase journal as a document of the run
      'server/src/steps/shared/reports/run-names.ts', // reads the stored plan and implement changes, and stores the branch names of the run
      'server/src/steps/shared/git-work/git-refusal.ts', // the answer to a host refusal is stored and read outside any visit: it happens inside the push or the open of another step
      'server/src/steps/shared/reports/report-refresh.ts', // a step end refreshes the merge request report of a run with no visit of its own to write through
      'server/src/steps/shared/planning/plan-conversation.ts', // a planner visit outside the plan step reads the repos of the run it mounts
      'server/src/steps/shared/screens/page-write.ts', // reads the stored checked pages of a run for a planner's reply, which a step's answer also gives outside any visit: a question has no step to read through
      'server/src/steps/shared/limits/spend-limit.ts', // a start over a limit is stopped before any visit: the spend document is written with the block
      'server/src/steps/shared/agent-start/agent-door.ts', // a start over a limit while a step holds the run writes the spend document, and the same-input digest reads the run's documents
      'server/src/steps/merge-request/draft.ts', // a Rebase or Replay turns the merge requests back into drafts with no visit to write through
    ],
    ignores: ['**/*.spec.ts', '**/*.spec-helpers.ts'],
    rules: { 'no-restricted-syntax': ['error', ...STEP_SYNTAX] },
  },
  {
    // These steps hold no document repository at all.
    files: [
      'server/src/steps/branch/branch.step.ts',
      'server/src/steps/commit/commit.step.ts',
      'server/src/steps/merge-request/merge-request.step.ts',
      'server/src/steps/pipeline/pipeline.step.ts',
      'server/src/steps/prepare/prepare.step.ts',
      'server/src/steps/requirements/requirements.step.ts',
    ],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...STEP_SYNTAX,
        DOCUMENT_CALL,
        {
          selector: 'MemberExpression[object.type="ThisExpression"][property.name="documents"]',
          message: 'Read through the declared inputs or ctx.reread, and write through ctx.write.',
        },
      ],
    },
  },
  ...STEP_FOLDERS.map((folder) => ({
    // A step imports no step class of another folder.
    files: [`server/src/steps/${folder}/**/*.ts`],
    ignores: ['**/*.spec.ts', '**/*.spec-helpers.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: `(^(\\.\\./)+|/steps/)(?!${folder}/)[^/]+/[^/]+\\.step$`,
              message: 'Share behavior between steps through a service in steps/shared, not another step class.',
            },
          ],
        },
      ],
    },
  })),
];
