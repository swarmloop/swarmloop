import { AGENT_FOREGROUND_RULE, agentLanguageRule } from './skill-prompt';
import { launchInstructions, launchPrompts, requestTextOf } from './launch-text';

describe('launchInstructions', () => {
  const language = agentLanguageRule();

  it('is the language line and the foreground rule when the launch has no role', () => {
    expect(launchInstructions(language)).toBe(`${language}\n${AGENT_FOREGROUND_RULE}`);
  });

  it('puts the role instructions after the two rules', () => {
    expect(launchInstructions(language, 'the skill')).toBe(`${language}\n${AGENT_FOREGROUND_RULE}\n\nthe skill`);
  });
});

describe('launchPrompts', () => {
  it('gives the prompt and the fresh prompt the files of the run, and no fresh prompt when there is none', () => {
    const wrapped = launchPrompts({ prompt: 'a', freshPrompt: 'b' }, ['spec.pdf'], [], false);
    expect(wrapped.prompt).toContain('/work/brief/attachments/spec.pdf');
    expect(wrapped.prompt).toContain('Attachments:');
    expect(wrapped.freshPrompt).toContain('/work/brief/attachments/spec.pdf');
    expect(launchPrompts({ prompt: 'a' }, [], [], false)).toEqual({ prompt: 'a', freshPrompt: undefined });
  });

  it('gives the prompt and the fresh prompt the folder of the files the checks kept', () => {
    const wrapped = launchPrompts({ prompt: 'a', freshPrompt: 'b' }, [], [], true);
    expect(wrapped.prompt).toContain('/work/brief/images/check-files/');
    expect(wrapped.freshPrompt).toContain('/work/brief/images/check-files/');
  });
});

describe('requestTextOf', () => {
  it('is the instructions, a blank line, then the message', () => {
    expect(requestTextOf('go', 'the skill')).toBe('the skill\n\ngo');
  });

  it('is the message alone for a launch with no instructions', () => {
    expect(requestTextOf('go', undefined)).toBe('go');
  });
});
