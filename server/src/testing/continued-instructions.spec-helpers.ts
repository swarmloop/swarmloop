import { agentLanguageRule } from '../steps/shared/prompts/skill-prompt';

/**
 * A runtime without an instructions argument puts the launch's instructions at the head of every message, a continue
 * prompt too. The continued prompt is those same instructions (the head of the first launch, cut by the length the
 * continued prompt gives it), a blank line and the continue text.
 */
export function expectContinuedWithInstructions(continued: string, first: string, continueText: string): void {
  const head = first.slice(0, continued.length - continueText.length - 2);
  expect(head.startsWith(agentLanguageRule())).toBe(true);
  expect(head.length).toBeGreaterThan(agentLanguageRule().length);
  expect(continued).toBe(`${head}\n\n${continueText}`);
}
