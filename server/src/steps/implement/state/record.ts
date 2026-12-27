import type { ArtifactValue, StepResult } from '../../contract/step-contract';
import type { AttemptFacts } from '../../../contract/steps/step-events';
import type { ImplementationResult } from '../../../agent-result/definitions/implementation/implementation';
import { legacyImplementation } from '../../../agent-result/legacy/implementation';
import { REASON } from '../../../contract/states/run-state';
import type { LearnedRules } from '../../../git/naming/learned-rules';
import { ARTIFACTS } from '../../contract/artifacts';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunEntity } from '../../../history/entities';
import type { ModelStepContext } from '../../agent-step';

/** The `implementation` document: one `- item` line each, the later lines of an item indented by two spaces. */
export function renderImplementation(items: string[]): string {
  const lines = items.map((item) => `- ${item.split('\n').join('\n  ')}`);
  return lines.length > 0 ? `${lines.join('\n')}\n` : '';
}

/** The `cause` lines of an answer, ahead of its summary in the handoff. */
export function renderCause(cause: string[]): string {
  return `cause:\n${cause.map((line) => `- ${line}`).join('\n')}\n\n`;
}

/**
 * The newest stored result of the run whose list is not empty: the last pass that changed something. A pass that
 * answered a return or waited on a sibling stores an empty list and never hides the changes before it. The bodies are
 * oldest first; older ones are parsed only while the newer ones are empty. Null when no result has a list.
 */
export function lastChange(bodies: string[]): ImplementationResult | null {
  for (const body of [...bodies].reverse()) {
    const result = ARTIFACTS.implementationResult.parse(body);
    if (result.implementation.length > 0) {
      return result;
    }
  }
  return null;
}

/** The last pass of the run that changed something, read from every result the run stored. */
export async function latestChange(
  documents: DocumentRepository,
  run: RunEntity,
): Promise<ImplementationResult | null> {
  return lastChange(await documents.bodiesOfKind(run.id, ARTIFACTS.implementationResult.kind));
}

/**
 * The latest first pass of a run: the last stored result with changes, else the `implementation` document of a run that
 * started before results were stored. Null when the run has neither.
 */
export async function firstPass(
  ctx: ModelStepContext,
  documents: DocumentRepository,
): Promise<ImplementationResult | null> {
  const stored = await latestChange(documents, ctx.opened.run);
  if (stored) {
    return stored;
  }
  const body = await ctx.reread(ARTIFACTS.implementation);
  return body?.trim() ? legacyImplementation(body) : null;
}

export function withReturnNotes(
  sections: { heading: string; body: string }[],
  returned: string | null,
): { heading: string; body: string }[] {
  return returned?.trim() ? [...sections, { heading: 'Why this returned', body: returned }] : sections;
}

/** A check that failed again on unchanged files: the step fails with its code, and the stored return notes stay. */
export function checkRepeatedBlock(startedAt: string, step: string, error: Error): StepResult {
  return {
    route: { to: 'fail', error: { code: REASON.checkFailed, message: error.message }, code: REASON.checkFailed },
    summary: `${startedAt} ${step} failed: ${error.message}`,
    outputs: [],
  };
}

/** The checks result as a line: `8 of 8 passed`. */
export function checksLine(result: { passed: number; total: number }): string {
  return result.total === 0 ? 'no checks' : `${result.passed} of ${result.total} passed`;
}

/** What the server checks said, for the event that ends an implement attempt. */
export function implementFacts(checks: string | null): AttemptFacts | undefined {
  return checks ? { details: [`checks: ${checks}`] } : undefined;
}

/** The git_rules_note document of a visit: only when the writer left lines for a person to add. */
export function gitRulesNoteOutputs(note: string): ArtifactValue[] {
  return note ? [{ artifact: ARTIFACTS.gitRulesNote, value: note }] : [];
}

/** The learned_git_rules document of a visit: only when the visit learned rules. */
export function learnedRulesOutputs(record: LearnedRules | null): ArtifactValue[] {
  return record ? [{ artifact: ARTIFACTS.learnedGitRules, value: record }] : [];
}
