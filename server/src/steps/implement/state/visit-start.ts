import type { AppConfig } from '../../../config/env/env';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import { root } from '../../../history/files/run-paths';
import { isEpic } from '../../../contract/steps/subtask';
import { checkedRepoNames } from '../../../git/repo-names';
import type { RuntimeName } from '../../../integrations/agent-runtime/runtime-name';
import { ARTIFACTS } from '../../contract/artifacts';
import type { ModelStepContext } from '../../agent-step';
import type { RunNames } from '../../shared/reports/run-names';
import type { RepositoryAccess } from '../../shared/git-work/repository-access';
import { returnedNotes, withContract, withSubtasks } from '../../shared/visits/handoff';
import { currentPlan } from '../../shared/planning/current-plan';
import { requireApprovedPlan } from '../../plan/record';
import { storedMechanisms } from '../../shared/requirement-reads/research-reads';
import { amendmentOf } from '../../shared/planning/amendment';
import { planAmendment } from '../implement.prompts';
import type { VisitStart } from './produce-state';

/** What the start of an implement visit reads besides the step's context. */
interface StartSetup {
  config: AppConfig;
  documents: DocumentRepository;
  runNames: RunNames;
  access: RepositoryAccess;
  runtime: RuntimeName;
}

/** What an implement visit starts from: its approved checklist, its repositories and mounts, and what earlier steps sent back. */
export async function visitStart(setup: StartSetup, ctx: ModelStepContext): Promise<VisitStart> {
  const { key } = ctx.opened.run;
  const current = await currentPlan(setup.documents, key);
  const plan = requireApprovedPlan(current);
  const names = checkedRepoNames((await ctx.reread(ARTIFACTS.repos)) ?? []);
  const mounts = await setup.access.mounts(ctx.opened.run, root(setup.config), key, names, ctx.opened.run.targetPath);
  const notes = await returnedNotes(setup.documents, ctx.opened.run.id);
  const merged = await mergedSections(setup.documents, ctx);
  const research = await ctx.reread(ARTIFACTS.researchResult);
  const mechanisms = storedMechanisms(research, await ctx.reread(ARTIFACTS.mechanisms));
  const checkAnswers = research?.checkAnswers ?? [];
  const handoff = await ctx.reread(ARTIFACTS.handoff);
  const branch = await setup.runNames.branchOf(ctx.opened.run, names);
  return {
    key,
    current,
    plan,
    names,
    mounts,
    notes,
    merged,
    mechanisms,
    checkAnswers,
    handoff,
    branch,
    runtime: setup.runtime,
  };
}

/** The subtask list and contract of a split run, then the amendment its answers made. */
async function mergedSections(documents: DocumentRepository, ctx: ModelStepContext): Promise<VisitStart['merged']> {
  const split = isEpic(ctx.opened.run)
    ? withSubtasks(withContract([], await ctx.reread(ARTIFACTS.contract)), await ctx.reread(ARTIFACTS.subtasks))
    : [];
  return [...split, ...planAmendment(await amendmentOf(documents, ctx.opened.stats, ctx.opened.run))];
}
