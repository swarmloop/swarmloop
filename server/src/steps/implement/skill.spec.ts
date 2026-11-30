import { readFileSync } from 'fs';
import { join } from 'path';

const raw = readFileSync(join(__dirname, '../../../../skills/implement/SKILL.md'), 'utf8');

describe('the implement skill', () => {
  it('leaves a red outside the task own files alone and sends it up as a need that names no task', () => {
    expect(raw).toContain('is not changed. Name it in `cause` and send it up as a `needs:` entry that names no task');
    expect(raw).toContain('in a run that is not a subtask too');
    expect(raw).not.toContain('sends no `needs`');
  });

  it('asks for a new file in the folder of its responsibility and names no number', () => {
    const sentence =
      "Put a new file in the folder of its responsibility, and follow the project's own structure rules (AGENTS.md, structure checks). When a folder would hold too many files for one responsibility, group them into subfolders by responsibility. A file name does not repeat its folder.";
    expect(raw).toContain(sentence);
    expect(sentence).not.toMatch(/\d/);
  });

  it('limits changing a test to the own files and fixes a broken outside test in the code or the plan', () => {
    expect(raw).toContain("Change the code or that test; this holds for the task's own files.");
    expect(raw).toContain('or the plan is amended to name it');
    expect(raw).toContain('it is never edited without that');
  });

  it('has a change update the architecture file only when it changes a rule or a design', () => {
    expect(raw).toContain("updates that mechanism's architecture file");
    expect(raw).toContain('touches no architecture file');
    expect(raw).not.toMatch(/`Today`/);
  });

  it('asks for renders of the touched screens and forbids a browser of its own', () => {
    const screens = raw.split(/^## Screens$/m)[1] ?? '';
    expect(screens).toContain('name them in `render`');
    expect(screens).toContain('Open the images');
    expect(screens).toContain('never start a browser of your own');
  });
});
