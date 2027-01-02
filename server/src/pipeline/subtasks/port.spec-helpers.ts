import type { AppConfig } from '../../config/env/env';
import { runSettingsOf } from '../../testing/run-settings.spec-helpers';
import type { Clock } from '../../core/clock';
import type { BacklogRepository } from '../../history/backlog/backlog.repository';
import { PlanChatStore } from '../../history/backlog/plan-chat.store';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { RunRepository } from '../../history/runs/run.repository';
import type { VisitRepository } from '../../history/visits/visit.repository';
import type { AgentDoor } from '../../steps/shared/agent-start/agent-door';
import { RepositoryAccess } from '../../steps/shared/git-work/repository-access';
import { PlanConversation } from '../../steps/shared/planning/plan-conversation';
import { RepositoryDocs } from '../../steps/shared/subtasks/repository-docs';

/**
 * The planner conversation a port takes in a spec, built from the spec's own stand-ins with the server's class. No
 * repository is marked read only.
 */
export function specPlanning(
  door: AgentDoor,
  visits: VisitRepository,
  documents: DocumentRepository,
  config: AppConfig,
  clock: Clock,
  runs: RunRepository,
): PlanConversation {
  return new PlanConversation(
    door,
    visits,
    documents,
    config,
    clock,
    new PlanChatStore(runs, documents),
    new RepositoryDocs(config, documents),
    new RepositoryAccess({ readOnlyOfRun: () => Promise.resolve([]) } as unknown as BacklogRepository),
    runs,
    runSettingsOf(),
  );
}

/** The checked pages of a fake conversation: none to change, so an answer takes no page off. */
export const noCheckedPages = () =>
  Promise.resolve({ stored: [], known: [], offered: false, looks: [], ownLooks: () => Promise.resolve([]) });
