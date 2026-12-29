import type { StepInput, StepResult } from '../contract/step-contract';
import type { ModelStepContext } from '../agent-step';
import { ARTIFACTS } from '../contract/artifacts';
import { textDocument } from '../shared/visits/handoff';
import type { GitRulesWriter } from '../shared/git-work/git-rules-writer';
import type { RunNames } from '../shared/reports/run-names';
import { correctedPlan, renderSummary } from '../plan/record';
import { worktreeStatus } from '../../git/worktree-git';
import { writtenMounts } from '../shared/git-work/repository-access';
import { withAssumptions } from './asking/asks';
import { gitRulesNoteOutputs, learnedRulesOutputs, renderCause, renderImplementation } from './state/record';
import type { Followed, VisitStart } from './state/produce-state';
import type { INPUTS } from './inputs';

/** The result of a finished implement visit: its checklist, its summary and the git rules it wrote. */
export async function concluded(
  gitRules: GitRulesWriter,
  names: RunNames,
  input: StepInput<typeof INPUTS>,
  ctx: ModelStepContext,
  start: VisitStart,
  { value, corrected }: Followed,
  assumed: string[],
): Promise<StepResult> {
  const { current, mounts } = start;
  const repos = writtenMounts(mounts);
  const body = renderImplementation(value.implementation);
  const change = correctedPlan(input.requirements, corrected, current?.items ?? []);
  const reasons = renderSummary(value.summary, value.implementation);
  const why = change ? `${reasons.trimEnd()}\n${change.handoff}` : reasons;
  const written = await gitRules.write(
    repos,
    value.gitRules,
    await names.learnedRules(ctx.opened.run),
    ctx.opened.run.baseTips,
  );
  const summary = withAssumptions(value.cause?.length ? `${renderCause(value.cause)}${why}` : why, assumed);
  const status = await worktreeStatus(repos);
  return {
    route: { to: 'next' },
    summary: `${ctx.opened.startedAt} implement done\n${body.trimEnd()}\n${status}`,
    outputs: [
      { artifact: ARTIFACTS.implementation, value: body },
      // The checklist in force goes with the result, so a later result without a correction keeps it for `currentPlan`.
      { artifact: ARTIFACTS.implementationResult, value: { ...value, plan: corrected ?? current?.items } },
      ...gitRulesNoteOutputs(written.note),
      ...learnedRulesOutputs(written.learned),
    ],
    handoff: summary,
    visit: change ? { documents: [textDocument(ARTIFACTS.requirements.kind, change.requirements)] } : undefined,
  };
}
