import { mockupPromptLines } from './prompt-lines';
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
