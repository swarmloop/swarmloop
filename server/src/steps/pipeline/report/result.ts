import { returnNotes } from '../../shared/visits/handoff';
import { ARTIFACTS } from '../../contract/artifacts';
import type { ArtifactValue, Issue, Route, StepResult } from '../../contract/step-contract';
import { stopRoute } from '../../contract/route';

export function finish(
  outcome: 'ok' | 'failed' | 'waiting',
  line: string,
  visitStatus: string,
  body?: string,
  issues?: Issue[],
): StepResult {
  const outputs: ArtifactValue[] = [];
  if (body) {
    outputs.push({ artifact: ARTIFACTS.pipelineLog, value: body });
  }
  if (issues && body) {
    outputs.push(
      { artifact: ARTIFACTS.return, value: returnNotes([{ source: 'pipeline', body }]).body },
      { artifact: ARTIFACTS.issues, value: issues },
    );
  }
  let handoff: string | undefined;
  if (outcome === 'ok' || issues) {
    const head = issues
      ? 'Pipeline failed and returned to implement.'
      : body?.includes('CI skipped')
        ? body.trim()
        : body?.includes('result: none')
          ? 'Nothing started.'
          : 'Pipeline passed.';
    handoff = `- ${head}\n`;
  }
  return { route: routeOf(outcome, line, issues), summary: line, outputs, handoff, visit: { status: visitStatus } };
}

/** A step end that cannot go on and names why by its code: a wait on a person when the code has a row, else a failure. */
export function stopEnd(line: string, code: string, body?: string): StepResult {
  const route = stopRoute(code, line);
  const outcome = route.to === 'wait' ? 'waiting' : 'failed';
  return { ...finish(outcome, line, outcome, body), route };
}

function routeOf(outcome: 'ok' | 'failed' | 'waiting', line: string, issues?: Issue[]): Route {
  switch (outcome) {
    case 'ok':
      return { to: 'next' };
    case 'failed':
      return { to: 'fail', error: { code: 'pipeline', message: line } };
    case 'waiting':
      return issues ? { to: 'return', step: 'implement', issues } : { to: 'wait', reason: line };
  }
}
