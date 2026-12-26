import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { chatHoldsInstructions, recordChatInstructions } from './chat-instructions';

describe('chat instructions', () => {
  const folder = () => mkdtempSync(join(tmpdir(), 'swarmloop-chat-instructions-'));

  it('holds the instructions the chat was opened with', () => {
    const statePath = folder();
    recordChatInstructions(statePath, 'plan skill');
    expect(chatHoldsInstructions(statePath, 'plan skill')).toBe(true);
  });

  it('does not hold other instructions, or any when the chat has no note', () => {
    const statePath = folder();
    expect(chatHoldsInstructions(statePath, 'plan skill')).toBe(false);
    recordChatInstructions(statePath, 'research skill');
    expect(chatHoldsInstructions(statePath, 'plan skill')).toBe(false);
  });

  it('holds only the instructions of the chat opened last', () => {
    const statePath = folder();
    recordChatInstructions(statePath, 'research skill');
    recordChatInstructions(statePath, 'plan skill');
    expect(chatHoldsInstructions(statePath, 'plan skill')).toBe(true);
    expect(chatHoldsInstructions(statePath, 'research skill')).toBe(false);
  });
});
