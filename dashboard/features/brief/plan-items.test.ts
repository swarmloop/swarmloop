import { describe, expect, it } from 'vitest';
import { readPlanItem } from './plan-items';

describe('readPlanItem', () => {
  it('takes the text before the first colon as the title and the rest as sentences', () => {
    const item = readPlanItem('Fix the cause: Read the log. Run the spec. - files: a.ts, b.ts - proof: it passes');

    expect(item).toEqual({
      title: 'Fix the cause',
      sentences: ['Read the log.', 'Run the spec.'],
      files: ['a.ts', 'b.ts'],
      proof: 'it passes',
      keep: false,
    });
  });

  it('takes the first sentence as the title when no colon comes before its end', () => {
    const item = readPlanItem('Add the tab. Then wire it: with care. - files: a.ts - proof: p');

    expect(item.title).toBe('Add the tab');
    expect(item.sentences).toEqual(['Then wire it: with care.']);
  });

  it('cuts no sentence inside brackets or code', () => {
    const item = readPlanItem('Title: Run `npm test. now` (see a. b). Then stop. - files: a.ts - proof: p');

    expect(item.sentences).toEqual(['Run `npm test. now` (see a. b).', 'Then stop.']);
  });

  it('cuts no colon inside brackets, code or a link', () => {
    expect(readPlanItem('Read (the file: a.ts) at https://x.test/a now. - files: a - proof: p').title).toBe(
      'Read (the file: a.ts) at https://x.test/a now',
    );
  });

  it('reads a title without files or proof as one item', () => {
    expect(readPlanItem('Only a title')).toEqual({
      title: 'Only a title',
      sentences: [],
      files: [],
      proof: null,
      keep: false,
    });
  });

  it('reads a capability with a proof and no files as a keep item', () => {
    const item = readPlanItem('The drawer reads nothing while closed - proof: side-panel.test.tsx');

    expect(item).toMatchObject({
      title: 'The drawer reads nothing while closed',
      files: [],
      proof: 'side-panel.test.tsx',
      keep: true,
    });
  });
});
