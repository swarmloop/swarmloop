import { checkedPageLines, mockupPromptLines } from './prompt-lines';
import { SCREENS_ENVIRONMENT } from './mockups.spec-helpers';

describe('the plan prompt lines of a project with screens', () => {
  it('name the design rules file and the mockups folder', () => {
    const [line] = mockupPromptLines(SCREENS_ENVIRONMENT);
    expect(line).toContain('DESIGN.md');
    expect(line).toContain('design/mockups/');
  });

  it('are none for a project without screens', () => {
    expect(mockupPromptLines({ ...SCREENS_ENVIRONMENT, screens: undefined })).toEqual([]);
    expect(mockupPromptLines(undefined)).toEqual([]);
  });
});

describe('the plan prompt line of the pages a run checks', () => {
  it('lists the pages and says the plan adds none', () => {
    const [line] = checkedPageLines(SCREENS_ENVIRONMENT, ['run', 'settings']);
    expect(line).toContain('This run checks these pages: run, settings.');
    expect(line).toContain('Do not add a page the brief did not ask for');
    expect(line).toContain('names it in its description as a page to check');
  });

  it('says nothing is captured when the brief asks for none', () => {
    expect(checkedPageLines(SCREENS_ENVIRONMENT, [])).toEqual(['This run checks no page: nothing is captured.']);
  });

  it('adds nothing for a project without screens', () => {
    expect(checkedPageLines({ ...SCREENS_ENVIRONMENT, screens: undefined }, ['run'])).toEqual([]);
    expect(checkedPageLines(undefined, [])).toEqual([]);
  });
});
