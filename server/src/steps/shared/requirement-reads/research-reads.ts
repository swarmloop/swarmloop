import type { ResearchResult } from '../../../agent-result/definitions/plan/research';
import { renderImpact, renderMechanisms } from '../../research/record';

/**
 * The impact list later steps read. It comes from the object of `research_result`; a run that started before
 * results were stored has the rendered `impact` document only, and that body is already what the steps take.
 */
export function storedImpact(result: ResearchResult | null, impactBody: string | null): string | null {
  return result ? renderImpact(result.impact) : impactBody;
}

/**
 * The mechanisms later steps read, with the same precedence as `storedImpact`: a stored result without the list gives ''.
 */
export function storedMechanisms(result: ResearchResult | null, mechanismsBody: string | null): string | null {
  return result ? renderMechanisms(result.mechanisms) : mechanismsBody;
}
