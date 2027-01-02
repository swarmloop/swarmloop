import type { MigrationInterface } from 'typeorm';
import { InitialSchema1800600000000 } from './1800600000000-initial-schema';
import { SqliteMove1800600000001 } from './1800600000001-sqlite-move';
import { ForeignKeys1800600000002 } from './1800600000002-foreign-keys';
import { RunEta1800700000000 } from './1800700000000-run-eta';
import { BacklogChangeTimes1800800000000 } from './1800800000000-backlog-change-times';
import { DropHttpCalls1800900000000 } from './1800900000000-drop-http-calls';
import { HeldWaits1801000000000 } from './1801000000000-held-waits';
import { DropBacklogTasksAndRunSplit1801100000000 } from './1801100000000-drop-backlog-tasks-and-run-split';
import { KeptFigures1801200000000 } from './1801200000000-kept-figures';
import { TurnPlacedFigures1801300000000 } from './1801300000000-turn-placed-figures';
import { ReturnKinds1801400000000 } from './1801400000000-return-kinds';
import { ShareCounts1801500000000 } from './1801500000000-share-counts';
import { CountedAgentVisits1801600000000 } from './1801600000000-counted-agent-visits';
import { ChecksReport1801700000000 } from './1801700000000-checks-report';
import { ReadIndexes1801700000001 } from './1801700000001-read-indexes';
import { ChecksPendingRuns1801800000000 } from './1801800000000-checks-pending-runs';
import { RuntimeModelContexts1801900000000 } from './1801900000000-runtime-model-contexts';
import { BudgetIndexes1802000000000 } from './1802000000000-budget-indexes';
import { KeptMedians1802100000000 } from './1802100000000-kept-medians';
import { OpenReads1802200000000 } from './1802200000000-open-reads';
import { RangeIndexes1802300000000 } from './1802300000000-range-indexes';
import { FlakyRepository1802400000000 } from './1802400000000-flaky-repository';
import { RunRunner1802500000000 } from './1802500000000-run-runner';
import { BriefRulesBlock1802600000000 } from './1802600000000-brief-rules-block';
import { KeptNeeds1802700000000 } from './1802700000000-kept-needs';
import { MilestoneNumbers1802800000000 } from './1802800000000-milestone-numbers';
import { TuningMerges1802900000000 } from './1802900000000-tuning-merges';
import { RunLeftAt1803000000000 } from './1803000000000-run-left-at';
import { BacklogDeleting1803100000000 } from './1803100000000-backlog-deleting';
import { StatsPage1803200000000 } from './1803200000000-stats-page';
import { ReplayCommand1803300000000 } from './1803300000000-replay-command';
import { ReadOnlyRepositories1803400000000 } from './1803400000000-read-only-repositories';
import { DecisionLife1803500000000 } from './1803500000000-decision-life';
import { UnwatchedMergeWaits1803600000000 } from './1803600000000-unwatched-merge-waits';
import { OpenStepRows1803700000000 } from './1803700000000-open-step-rows';
import { StepStatuses1803800000000 } from './1803800000000-step-statuses';
import { WaitedReviewers1803900000000 } from './1803900000000-waited-reviewers';
import { ReviewWithoutVerdict1804000000000 } from './1804000000000-review-without-verdict';
import { OldRunRows1804100000000 } from './1804100000000-old-run-rows';
import { MilestoneRequirementsToDecisions1804200000000 } from './1804200000000-milestone-requirements-to-decisions';
import { MilestoneReadyWork1804300000000 } from './1804300000000-milestone-ready-work';
import { NoProposedMilestones1804400000000 } from './1804400000000-no-proposed-milestones';

type MigrationClass = new () => MigrationInterface;

/** The PostgreSQL migrations in run order. Later migrations are only appended. */
export function postgresMigrations(): MigrationClass[] {
  return [
    InitialSchema1800600000000,
    SqliteMove1800600000001,
    ForeignKeys1800600000002,
    RunEta1800700000000,
    BacklogChangeTimes1800800000000,
    DropHttpCalls1800900000000,
    HeldWaits1801000000000,
    DropBacklogTasksAndRunSplit1801100000000,
    KeptFigures1801200000000,
    TurnPlacedFigures1801300000000,
    ReturnKinds1801400000000,
    ShareCounts1801500000000,
    CountedAgentVisits1801600000000,
    ChecksReport1801700000000,
    ReadIndexes1801700000001,
    ChecksPendingRuns1801800000000,
    RuntimeModelContexts1801900000000,
    BudgetIndexes1802000000000,
    KeptMedians1802100000000,
    OpenReads1802200000000,
    RangeIndexes1802300000000,
    FlakyRepository1802400000000,
    RunRunner1802500000000,
    BriefRulesBlock1802600000000,
    KeptNeeds1802700000000,
    MilestoneNumbers1802800000000,
    TuningMerges1802900000000,
    RunLeftAt1803000000000,
    BacklogDeleting1803100000000,
    StatsPage1803200000000,
    ReplayCommand1803300000000,
    ReadOnlyRepositories1803400000000,
    DecisionLife1803500000000,
    UnwatchedMergeWaits1803600000000,
    OpenStepRows1803700000000,
    StepStatuses1803800000000,
    WaitedReviewers1803900000000,
    ReviewWithoutVerdict1804000000000,
    OldRunRows1804100000000,
    MilestoneRequirementsToDecisions1804200000000,
    MilestoneReadyWork1804300000000,
    NoProposedMilestones1804400000000,
  ];
}
