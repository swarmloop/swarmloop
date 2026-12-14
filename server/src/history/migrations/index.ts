import { CommandActor1796800000000 } from './1796800000000-command-actor';
import { VisitStarts1797000000000 } from './1797000000000-visit-starts';
import { AgentCallLog1797300000000 } from './1797300000000-agent-call-log';
import { AgentCallFirstRead1797300000001 } from './1797300000001-agent-call-first-read';
import { PlannerChat1797600000000 } from './1797600000000-planner-chat';
import { RunStateFilled1797700000000 } from './1797700000000-run-state-filled';
import { CommandsWithoutRun1797800000000 } from './1797800000000-commands-without-run';
import { TaskRevision1797900000000 } from './1797900000000-task-revision';
import { BacklogMessageOffers1798000000000 } from './1798000000000-backlog-message-offers';
import { StepReasonCode1798100000000 } from './1798100000000-step-reason-code';
import { RunStateFive1798150000000 } from './1798150000000-run-state-five';
import { BlockedRowsWait1798200000000 } from './1798200000000-blocked-rows-wait';
import { NoCiVisitCode1798300000000 } from './1798300000000-no-ci-visit-code';
import { AgentCallUsageFrom1798400000000 } from './1798400000000-agent-call-usage-from';
import { BacklogTaskAttachments1798500000000 } from './1798500000000-backlog-task-attachments';
import { RunTaskColumns1798600000000 } from './1798600000000-run-task-columns';
import { TurnMilestone1798700000000 } from './1798700000000-turn-milestone';
import { BacklogTasksIntoRuns1798800000000 } from './1798800000000-backlog-tasks-into-runs';
import { TurnMilestoneChain1798900000000 } from './1798900000000-turn-milestone-chain';
import { TaskSlugUnique1799000000000 } from './1799000000000-task-slug-unique';
import { AgentExchangeChatIndex1797000000002 } from './1797000000002-agent-exchange-chat-index';
import { BlockedCodes1797100000000 } from './1797100000000-blocked-codes';
import { ExchangeReportedTotals1797200000000 } from './1797200000000-exchange-reported-totals';
import { VisitOwnCosts1797200000001 } from './1797200000001-visit-own-costs';
import { VisitStartLanes1797300000000 } from './1797300000000-visit-start-lanes';
import { RunBaseTips1797400000000 } from './1797400000000-run-base-tips';
import { PersonAvatar1797500000000 } from './1797500000000-person-avatar';
import { FlowCause1797500000001 } from './1797500000001-flow-cause';
import { VisitCostDeltas1797000000001 } from './1797000000001-visit-cost-deltas';
import { IntegrationSecrets1796000000000 } from './1796000000000-integration-secrets';
import { CredentialCooldowns1796000000001 } from './1796000000001-credential-cooldowns';
import { DropUnusedData1796100000000 } from './1796100000000-drop-unused-data';
import { Backlogs1796200000000 } from './1796200000000-backlogs';
import { RunTitle1796200000000 } from './1796200000000-run-title';
import { PeopleAndTokens1796300000000 } from './1796300000000-people-and-tokens';
import { BacklogPlanner1796500000000 } from './1796500000000-backlog-planner';
import { BacklogTurnVisit1796600000000 } from './1796600000000-backlog-turn-visit';
import { RunWaits1796700000000 } from './1796700000000-run-waits';
import { BacklogMessageAttachments1796700000000 } from './1796700000000-backlog-message-attachments';
import { ServerStalls1796400000000 } from './1796400000000-server-stalls';
import { DocumentLatestIndex1796400000000 } from './1796400000000-document-latest-index';
import { AgentEffort1795900000000 } from './1795900000000-agent-effort';
import { InterruptedCheckRows1795900000000 } from './1795900000000-interrupted-check-rows';
import { InitialSchema1793664000000 } from './1793664000000-initial-schema';
import { RetireVerifyStep1793800000000 } from './1793800000000-retire-verify-step';
import { RunAttempts1793900000000 } from './1793900000000-run-attempts';
import { StepEvents1794000000000 } from './1794000000000-step-events';
import { Commands1794100000000 } from './1794100000000-commands';
import { RunGeneration1794200000000 } from './1794200000000-run-generation';
import { RunWorkspace1794300000000 } from './1794300000000-run-workspace';
import { ReleaseMeta1794400000000 } from './1794400000000-release-meta';
import { DropReleaseMeta1794500000000 } from './1794500000000-drop-release-meta';
import { StepRuntime1794600000000 } from './1794600000000-step-runtime';
import { RunParent1794600000000 } from './1794600000000-run-parent';
import { RunSplit1794700000000 } from './1794700000000-run-split';
import { RuntimeCooldown1794700000000 } from './1794700000000-runtime-cooldown';
import { Sessions1794800000000 } from './1794800000000-sessions';
import { RunIndexes1794800000000 } from './1794800000000-run-indexes';
import { EmptyLogBodies1794900000000 } from './1794900000000-empty-log-bodies';
import { ChecksStep1795000000000 } from './1795000000000-checks-step';
import { PreparedMs1795100000000 } from './1795100000000-prepared-ms';
import { Connections1795200000000 } from './1795200000000-connections';
import { MergeOutcome1795200000000 } from './1795200000000-merge-outcome';
import { ShellEdits1795200000000 } from './1795200000000-shell-edits';
import { CheckCommandName1795300000000 } from './1795300000000-check-command-name';
import { ReturnDetail1795300000000 } from './1795300000000-return-detail';
import { UserSettings1795400000000 } from './1795400000000-user-settings';
import { SubtaskFingerprint1795500000000 } from './1795500000000-subtask-fingerprint';
import { DropPersonalSplit1795600000000 } from './1795600000000-drop-personal-split';

// To add a migration: run `npm run migration:generate -- src/history/migrations/<name>`, export the generated class
// from its own file, and append it here. Migrations run in list order at startup.
import { FlakyTests1795700000000 } from './1795700000000-flaky-tests';
import { CheckCommandsAttemptIndex1795800000000 } from './1795800000000-check-commands-attempt-index';
import { TurnFinishedAt1799100000000 } from './1799100000000-turn-finished-at';
import { DocumentAuthor1799200000000 } from './1799200000000-document-author';
import { RebaseCounter1799300000000 } from './1799300000000-rebase-counter';
import { EpicFromSplit1799400000000 } from './1799400000000-epic-from-split';
import { TurnInputDigest1799500000000 } from './1799500000000-turn-input-digest';
import { RunMainAtStart1799500000000 } from './1799500000000-run-main-at-start';
import { BusyCommandsReleased1799600000000 } from './1799600000000-busy-commands-released';
import { AgentCallTexts1799700000000 } from './1799700000000-agent-call-texts';
import { BacklogTurnMilestoneIndex1799700000001 } from './1799700000001-backlog-turn-milestone-index';
import { RunFixesFlaky1799800000000 } from './1799800000000-run-fixes-flaky';
import { RunFinalFigures1799900000000 } from './1799900000000-run-final-figures';
import { StoredHostFacts1800000000000 } from './1800000000000-stored-host-facts';
import { RunEndedAt1800000000001 } from './1800000000001-run-ended-at';
import { ChainedDependencies1800100000000 } from './1800100000000-chained-dependencies';
import { VisitAttemptCalls1800300000000 } from './1800300000000-visit-attempt-calls';
import { KeptFigures1800300000001 } from './1800300000001-kept-figures';
import { RunFilesInDatabase1800400000000 } from './1800400000000-run-files-in-database';
import { RunLastPassFailure1800500000000 } from './1800500000000-run-last-pass-failure';

export const migrations = [
  InitialSchema1793664000000,
  RetireVerifyStep1793800000000,
  RunAttempts1793900000000,
  StepEvents1794000000000,
  Commands1794100000000,
  RunGeneration1794200000000,
  RunWorkspace1794300000000,
  ReleaseMeta1794400000000,
  DropReleaseMeta1794500000000,
  StepRuntime1794600000000,
  RunParent1794600000000,
  RunSplit1794700000000,
  RuntimeCooldown1794700000000,
  Sessions1794800000000,
  RunIndexes1794800000000,
  EmptyLogBodies1794900000000,
  ChecksStep1795000000000,
  PreparedMs1795100000000,
  Connections1795200000000,
  MergeOutcome1795200000000,
  ShellEdits1795200000000,
  CheckCommandName1795300000000,
  ReturnDetail1795300000000,
  UserSettings1795400000000,
  SubtaskFingerprint1795500000000,
  DropPersonalSplit1795600000000,
  FlakyTests1795700000000,
  CheckCommandsAttemptIndex1795800000000,
  AgentEffort1795900000000,
  InterruptedCheckRows1795900000000,
  IntegrationSecrets1796000000000,
  CredentialCooldowns1796000000001,
  DropUnusedData1796100000000,
  Backlogs1796200000000,
  RunTitle1796200000000,
  PeopleAndTokens1796300000000,
  ServerStalls1796400000000,
  DocumentLatestIndex1796400000000,
  BacklogPlanner1796500000000,
  BacklogTurnVisit1796600000000,
  RunWaits1796700000000,
  BacklogMessageAttachments1796700000000,
  CommandActor1796800000000,
  VisitStarts1797000000000,
  VisitCostDeltas1797000000001,
  AgentExchangeChatIndex1797000000002,
  BlockedCodes1797100000000,
  ExchangeReportedTotals1797200000000,
  VisitOwnCosts1797200000001,
  VisitStartLanes1797300000000,
  RunBaseTips1797400000000,
  PersonAvatar1797500000000,
  FlowCause1797500000001,
  AgentCallLog1797300000000,
  AgentCallFirstRead1797300000001,
  PlannerChat1797600000000,
  RunStateFilled1797700000000,
  CommandsWithoutRun1797800000000,
  TaskRevision1797900000000,
  BacklogMessageOffers1798000000000,
  StepReasonCode1798100000000,
  RunStateFive1798150000000,
  BlockedRowsWait1798200000000,
  NoCiVisitCode1798300000000,
  AgentCallUsageFrom1798400000000,
  BacklogTaskAttachments1798500000000,
  RunTaskColumns1798600000000,
  TurnMilestone1798700000000,
  BacklogTasksIntoRuns1798800000000,
  TurnMilestoneChain1798900000000,
  TaskSlugUnique1799000000000,
  TurnFinishedAt1799100000000,
  DocumentAuthor1799200000000,
  RebaseCounter1799300000000,
  EpicFromSplit1799400000000,
  TurnInputDigest1799500000000,
  RunMainAtStart1799500000000,
  BusyCommandsReleased1799600000000,
  AgentCallTexts1799700000000,
  BacklogTurnMilestoneIndex1799700000001,
  RunFixesFlaky1799800000000,
  RunFinalFigures1799900000000,
  StoredHostFacts1800000000000,
  RunEndedAt1800000000001,
  ChainedDependencies1800100000000,
  VisitAttemptCalls1800300000000,
  KeptFigures1800300000001,
  RunFilesInDatabase1800400000000,
  RunLastPassFailure1800500000000,
];
