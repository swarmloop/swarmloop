import { readFileSync } from 'fs';
import { join } from 'path';
import { skillInstructions } from '../shared/prompts/skill-prompt';
import { ONE_PATH_LINES } from '../shared/prompts/one-path.spec-helpers';

const raw = skillInstructions('implement', { screens: true });

describe('the implement skill', () => {
  it('leaves a red outside the task own files alone and lets only a run that is not a subtask send it up as a need that names no task', () => {
    expect(raw).toContain(
      "is not changed until the plan or a planner's answer gives you the file. Name it in `cause`.",
    );
    expect(raw).toContain(
      'and a run that is not a subtask a failed test or job in a file outside its own files, up as a `question` that names the failed test or job and the file',
    );
    expect(raw).not.toContain(
      "Only a run that is not a subtask sends a failed test or job in a file outside the task's own files up as a `needs:`",
    );
    expect(raw).not.toContain('in a run that is not a subtask too');
    expect(raw).not.toContain('sends no `needs`');
  });

  it('says a failing test is left alone only when it also fails on the base, and that a slowed one belongs to the change', () => {
    for (const name of ['implement', 'implement-improve']) {
      const text = skillInstructions(name);
      expect(text).toContain('left alone only when it also fails on the base');
      expect(text).toContain('on a busy machine too');
      expect(text).toContain('no task comes from it');
      expect(text).not.toContain('fails only on a busy machine');
    }
  });

  it('asks for a new file in the folder of its responsibility and names no number', () => {
    const sentence =
      "Put a new file in the folder of its responsibility, and follow the project's own structure rules (AGENTS.md, structure checks). When a folder would hold too many files for one responsibility, group them into subfolders by responsibility. A file name does not repeat its folder.";
    expect(raw).toContain(sentence);
    expect(sentence).not.toMatch(/\d/);
  });

  it('fixes a red test in the code unless the task changes that behavior on purpose, and makes a failed job pass only in its own files', () => {
    expect(raw).toContain(
      'Existing tests keep their names, and an assertion changes only where the task changes that behavior on purpose (its `Behavior change` or its checklist); any other red test is fixed in the code.',
    );
    expect(raw).toContain(
      "A change that makes a failed job pass is required only within the task's own files and the files of a sibling merged into its epic; outside them it is a return unless a planner's answer allowed it.",
    );
    expect(raw).toContain(
      'When an assertion changes, `summary` says why the old assertion was wrong and what the new one still proves.',
    );
    expect(raw).not.toContain('Change a test only when the test is wrong');
    expect(raw).not.toContain('Change the code or that test');
    expect(raw).not.toContain('it is never edited without that');
  });

  it('tells the agent to read a file before editing it, and to run a failed command again after the fix', () => {
    expect(raw).toContain('Read a file before editing it.');
    expect(raw).toContain('Rerun each failed command in the sandbox after the change, and end only when it passes.');
  });

  it('leaves the rule not to run git to the conflict agents, which have no skill', () => {
    expect(raw).not.toContain('Do not run git.');
    expect(raw).not.toContain('is not merged by hand');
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

  it('judges a page built from approved pictures by look, gives its fixture the data the picture shows, and names the state screenshot', () => {
    const screens = raw.split(/^## Screens$/m)[1] ?? '';
    expect(screens).toContain('the size and weight of each text, which controls are large and which small');
    expect(screens).toContain(
      'what sits in a card or panel, spacing and alignment, colours, and the room each block takes',
    );
    expect(screens).toContain(
      "Give the page's fixture exactly the data the picture shows (texts, counts, list lengths)",
    );
    expect(screens).toContain('looks/<page>/<state>-<width>x<height>-<scheme>.png');
    expect(screens).toContain("in the check's artifacts folder");
    expect(screens).toContain('A `looks` failure in a return names the missing files');
  });

  it('has no mockup left in the Screens section and no rule to never write the mockups folder', () => {
    const screens = raw.split(/^## Screens$/m)[1] ?? '';
    expect(screens).not.toContain('mockups folder');
    expect(screens).not.toMatch(/mockup/i);
    expect(raw).not.toContain('Never write the mockups folder');
  });

  it('lets a part change the files of a merged sibling and keeps an unfinished sibling waiting through needs', () => {
    expect(raw).toContain('which is not merged yet (the task map says who owns what and shows each sibling');
    expect(raw).toContain('A sibling that is already merged into the epic no longer holds its files back');
    expect(raw).toContain('make it as part of the task and name the file and why in `implementation`');
    expect(raw).toContain(
      'its failed job is in the code of a sibling that is not merged yet and your change did not cause it, fill `needs`',
    );
    expect(raw).not.toContain('such as a sibling that is already merged');
  });

  it('says that an answer to a checks return that changes nothing and asks nothing is refused', () => {
    expect(raw).toContain(
      'An answer to a checks return that leaves the files as the return found them, with no `question` and no `needs`, is refused',
    );
  });
});

describe('the implement skill, a rewrite', () => {
  it('follows the rewrite method, records only on the legacy target and never edits a golden', () => {
    expect(raw).toContain('A rewrite, a port or an upgrade follows /work/brief/skills/plan/legacy-rewrite.md');
    expect(raw).toContain("you record only on the legacy target through the harness's record mode");
    expect(raw).toContain('a golden is never edited by hand or to make the new code pass');
  });
});

describe('the project base, the architecture standard', () => {
  const base = readFileSync(join(__dirname, '../../../../skills/implement/project-base.md'), 'utf8');

  it('points to the standard by its path, writes each review rule into AGENTS.md and leaves a repository with checks alone', () => {
    expect(base).toContain('/work/brief/skills/plan/architecture-standard.md');
    expect(base).toContain('Each rule whose entry is `review` is written here as a rule the reviewer reads by hand.');
    expect(base).toContain('A repository that already has its checks is not touched by this base.');
  });

  it('words its one-path lines in its own sentences, with the second home, the same edit and the reason to stay apart', () => {
    expect(base).toContain('a change that gives a job of the map a second home is returned');
    expect(base).toContain(
      'An edit that two places of one job would both need is made in one of them, or the change says why they stay apart.',
    );
    expect(base).toContain('a second copy of shared state or a second read of data the flow already holds is returned');
    expect(base).toContain('a mechanism change that leaves the map untrue');
    for (const line of ONE_PATH_LINES) expect(base).not.toContain(line);
  });
});

describe('the one-path rule in the implement skills', () => {
  const skills = {
    implement: skillInstructions('implement', { screens: true }),
    'implement-improve': skillInstructions('implement-improve'),
  };

  it('holds the shared one-path text once in implement and in implement-improve', () => {
    for (const prompt of Object.values(skills)) {
      for (const line of ONE_PATH_LINES) expect(prompt.split(line)).toHaveLength(2);
    }
  });

  it('keeps the ban on a new state or kind of run and drops the second way from it', () => {
    expect(raw).toContain('Do not add a new state or a new kind of run for one case.');
    expect(raw).not.toContain('Do not add a second way');
  });

  it('joins a second place that shows while it works or that a return names, else edits both, and says which in its own summary line', () => {
    for (const prompt of Object.values(skills)) {
      expect(prompt).toContain(
        'when the second place shows only while you work or a return names it; otherwise you edit both.',
      );
      expect(prompt).toContain(
        'Say which in a `summary` line of its own that does not begin `not built:`, so no task comes from it.',
      );
    }
  });
});
