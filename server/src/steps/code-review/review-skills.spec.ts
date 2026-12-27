import { readFileSync } from 'fs';
import { join } from 'path';
import { skillInstructions } from '../shared/prompts/skill-prompt';

/** A reviewer skill as the agent reads it, its shared files in place. */
const skill = (name: string) => skillInstructions(`code-review/${name}`, { screens: true });

const FAILED_JOB =
  "A change that makes a failed job pass is required only within the task's own files and the files of a sibling merged into its epic; outside them it is a return unless a planner's answer allowed it.\nWithin them, the exception is a change that loosens or removes an assertion, skips or deletes a test, or widens a tolerance. That is a return unless";

const FILES_OUTSIDE_THE_PLAN =
  "The Files outside the plan section lists the files the change touches outside the task's own files.";

const NAMES_EVERY_PLACE = 'names every place where the change does so';

const RULED_OUT_DECIDED = 'is decided and is not returned again';

describe('code-review skills', () => {
  it('has the requirements reviewer return a weakened test outside the plan unless it was approved', () => {
    const text = skill('requirements');
    expect(text).toContain(
      'A test file of the Files outside the plan section is returned, by name, when its edit removes, loosens, skips or changes an expectation, raises a time limit, or replaces what the test proves by a fake, unless the plan names it',
    );
    expect(text).toContain("a planner's or a person's answer approved that change");
    expect(text).not.toContain('an edit that keeps the expected value is no exception');
  });

  it('names a harmless test edit in the summary, with no return and no question', () => {
    expect(skill('requirements')).toContain(
      'An edit that adds a case, passes a new argument, or renames or moves a test unchanged is named in `summary` and is no return and no question.',
    );
  });

  it('states the two shared reviewer rules once in each reviewer skill', () => {
    for (const name of ['requirements', 'code', 'behavior']) {
      expect(skill(name).split(NAMES_EVERY_PLACE)).toHaveLength(2);
      expect(skill(name).split(RULED_OUT_DECIDED)).toHaveLength(2);
    }
  });

  it('tells every reviewer that gets the list what Files outside the plan means, once', () => {
    for (const name of ['requirements', 'code', 'behavior']) {
      expect(skill(name).split(FILES_OUTSIDE_THE_PLAN)).toHaveLength(2);
    }
  });

  it('tells every reviewer not to run git and not to open .git', () => {
    for (const name of ['requirements', 'code', 'behavior']) {
      expect(skill(name)).toContain('Do not edit files. Do not run git. Do not open .git.');
    }
  });

  it('words the failed-job rule the same in the requirements and behavior skills', () => {
    expect(skill('requirements')).toContain(FAILED_JOB);
    expect(skill('behavior')).toContain(FAILED_JOB);
    expect(skill('code')).not.toContain('A change that makes a failed job pass');
  });

  it('returns a change to the file of another task only when that task is not merged yet', () => {
    expect(skill('behavior')).toContain(
      'a change to a file that another task lists, when that task is not merged yet (the task map shows its state) and there is no dependency path',
    );
    expect(skill('requirements')).toContain(
      'another task lists is a return when that task is not merged yet (the task map shows its state), unless one of the two tasks depends on the other',
    );
  });

  it('gives the code skill its Quality and Security sections and the behavior skill its Regressions and Performance', () => {
    expect(skill('code')).toContain('\n## Quality\n');
    expect(skill('code')).toContain('\n## Security\n');
    expect(skill('behavior')).toContain('\n## Regressions\n');
    expect(skill('behavior')).toContain('\n## Performance\n');
  });

  it('has the code skill return a file outside its folder, a folder past the structure rules and a name that repeats its folder', () => {
    const sentence =
      "A new file outside the folder of its responsibility, a folder pushed past the project's structure rules, or a file name that repeats its folder is a return.";
    expect(skill('code')).toContain(sentence);
    expect(sentence).not.toMatch(/\d/);
  });

  it('has the code skill return work with no event and a change that costs more than what it touches', () => {
    const text = skill('code');
    const architecture = text.slice(text.indexOf('\n## Architecture\n'), text.indexOf('\n## The decision\n'));
    expect(architecture).toContain(
      'A timer that works out stored data again, a write of a value that did not change, and a write for each piece of a stream are findings too, because work follows an event and a write repeats nothing already stored.',
    );
    expect(architecture).toContain(
      'A loop that sends one query for each item and a change that reads all stored data again are findings too, because the cost of a change follows what changed, not how much is stored.',
    );
    expect(architecture).toContain(
      'Such a finding names the new code and the event or the change that the work should follow.',
    );
  });

  it('has each merged skill ask for one `sections` entry per section', () => {
    expect(skill('code')).toContain('one `sections` entry for each section, `quality`, `security` and `architecture`');
    expect(skill('behavior')).toContain('one `sections` entry for each section, `regressions` and `performance`');
  });

  it('has the code skill return a change that leaves the mechanism file untrue, and names no Today line', () => {
    expect(skill('code')).toContain("leaves that mechanism's architecture file");
    expect(skill('code')).not.toMatch(/`Today`/);
  });

  it('has the code and behavior skills judge only the change, return what the result of the task depends on and the diff left undone, and ask for no notes', () => {
    for (const name of ['code', 'behavior']) {
      const text = skill(name);
      expect(text).toContain(
        'You judge only the change and the task. Code the result of the task does not depend on is not reviewed and is no finding.',
      );
      expect(text).toContain(
        'What the result of the task depends on and the diff left undone is a return, whether the brief names its place or not, because the task missed it.',
      );
      expect(text).not.toContain('its brief asks to change');
      expect(text).not.toContain('Code the task does not touch');
    }
    for (const name of ['code', 'behavior', 'report']) {
      expect(skill(name)).not.toContain('`notes`, one line per item');
      expect(skill(name)).not.toContain('gives them to the backlog planner');
    }
  });

  it('has the requirements skill return what `Proving the work` names, and name it in its decision', () => {
    const text = skill('requirements');
    expect(text).toContain(
      'return what it says the reviewer returns, naming the features, the second path or the recorded behavior',
    );
    expect(text).toContain('and `Proving the work` finds nothing to return');
  });

  it('has the report list the recorded behavior of an upgrade in Done, and name the files when it does not fit', () => {
    const text = skill('report');
    expect(text).toContain('the behaviors recorded, those that hold and each named difference');
    expect(text).toContain('names the test files that record them all');
  });

  it('has the requirements skill judge screen requirements against the images, in a section only a screens prompt keeps', () => {
    const text = skill('requirements');
    expect(text).toContain('\n## Screens\n');
    expect(text).toContain('what the reference shows and the screen lacks');
    const plain = skillInstructions('code-review/requirements');
    expect(plain).not.toContain('what the reference shows and the screen lacks');
    expect(skillInstructions('code-review/requirements', { screens: true })).toContain(
      'what the reference shows and the screen lacks',
    );
  });

  it('has the requirements skill judge each approved picture by look, region by region, states and drawn pictures included', () => {
    const text = skill('requirements');
    expect(text).toContain('the size and weight of each text, which controls are large and which small');
    expect(text).toContain('Every visible difference is a return');
    expect(text).toContain('List for each page and size what differs, region by region, or that nothing does');
    expect(text).toContain("the person's or ones the plan drew");
    expect(text).toContain('every state, each picture against the screenshot it is paired with');
    expect(text).toContain('A state picture is judged as strictly as a page');
    expect(text).toContain("'no screenshot in the latest checks round' is a missing screenshot");
  });

  it('no longer carries the mockup this change drew, its carve-out or the planner note', () => {
    const text = skill('requirements');
    expect(text).not.toContain('mockup');
    expect(text).not.toContain('Note for the planner:');
    expect(text).not.toContain('Every other run');
  });
});

describe('the requirements reviewer, a rewrite and the way a look is compared', () => {
  const text = skill('requirements');

  it('reads the rewrite method and returns what it names, checking each reason against the legacy code', () => {
    expect(text).toContain('read /work/brief/skills/plan/legacy-rewrite.md');
    expect(text).toContain(
      "Return a change that edits a golden, records a case the coverage list lacks, gives a reason (of a row or of a break) that does not hold against the legacy's code, or has a rule of the normaliser that hides a value that could be fixed or compared.",
    );
    expect(text).toContain("Check each such reason against the legacy's code and accept only those that hold.");
  });

  it('judges a screenshot of the same renderer by pixel compare at the tolerance and a reference drawn elsewhere by eye', () => {
    const screens = text.split(/^## Screens$/m)[1] ?? '';
    expect(screens).toContain("is judged by the project's pixel compare at `design.tolerance` of `.swarmloop.json`");
    expect(screens).toContain('A reference drawn elsewhere is judged by eye as below.');
    expect(screens).toContain('With `design.compare` set to `eye`, every look is judged by eye.');
    expect(screens).toContain("The person's words set the way and the tolerance for one task.");
    expect(screens.indexOf('pixel compare')).toBeLessThan(screens.indexOf('region by region'));
  });
});

describe('the review skills and the architecture standard', () => {
  const standard = '/work/brief/skills/plan/architecture-standard.md';

  it('has the requirements reviewer check each entry of the architecture section and a base task against the standard', () => {
    const text = skill('requirements');
    expect(text).toContain(`/work/brief/skills/implement/project-base.md and ${standard}`);
    expect(text).toContain('Check each entry of the `architecture` section');
    expect(text).toContain('return a proof that passes while the rule is broken');
    expect(text).toContain('A `review` entry: return it when a check could hold the rule.');
    expect(text).toContain(
      "its words must stand in the task or in the project's `AGENTS.md`, otherwise return the entry",
    );
    expect(text).toContain(
      '`has` is true of the code in every task that brings a first table, route, account, page, job or outside service',
    );
    expect(text).toContain('every coverage-list entry has one new module as owner in the map');
    expect(text).toContain('a difference of kind `security` has a new-code test that shows the refusal');
  });

  it('has the requirements reviewer judge a point the requirements replace by them, never as missing', () => {
    const text = skill('requirements');
    expect(text).toContain('check every point against the diff');
    expect(text).toContain('naming each missing point in a return');
    expect(text).toContain(
      'A point that the requirements replace (another way to run or host the project, no containers at all, no license) is judged by what the requirements say and is never returned as missing.',
    );
  });

  it('points the requirements reviewer to a base that holds the compose run points it returns when missing', () => {
    const base = readFileSync(join(__dirname, '../../../../skills/implement/project-base.md'), 'utf8');
    expect(base).toContain('an image that runs it in production mode and not as root');
    expect(base).toContain('with a health check and a volume for what it keeps');
    expect(base).toContain('one CI job starts the compose file and opens the project at two host names');
    expect(base).toContain(
      'with no new build and no changed setting: a page answers, the API answers under `/api`, and a live channel connects when there is one',
    );
    expect(base).toContain(
      'Then it starts the profile `domain` once (`--profile domain`) with a test domain and a self-signed certificate and checks the same',
    );
    expect(base).toContain('with `docker compose up` as the first way to run it');
    expect(base).toContain('`docker compose --profile domain up` and the one setting `DOMAIN`');
    expect(base).toContain('The project has one public address: its pages are at `/`, its API under `/api`');
    expect(base).toContain('a live channel under `/api` too (for example `/api/socket.io`)');
    expect(base).toContain('The API itself answers under `/api` in every way it is started');
    expect(base).toContain('no image holds an address');
    expect(base).toContain('only where something outside a page needs it');
    expect(base).toContain('one entry service, Traefik, always runs and is the only one that publishes a port');
    expect(base).toContain('It sends `/api` to the API and the rest to the pages, WebSockets included.');
    expect(base).toContain('It reads its routes from a file of the repository, so it never gets the Docker socket.');
    expect(base).toContain('A project with one public part publishes its own port and has no entry service.');
    expect(base).toContain(
      "gets and renews the certificate from Let's Encrypt, keeps it in a volume and sends HTTP to HTTPS",
    );
    expect(base).toContain('Without the profile the project answers plain HTTP');
    expect(base).toContain("The project's `README.md` names both ways.");
    expect(base).not.toContain('at its own address under');
  });

  it('has the code review check access against closed-by-default and access-matrix, not the neighbours', () => {
    const text = skill('code');
    expect(text).toContain(`against the rules \`closed-by-default\` and \`access-matrix\` of ${standard}`);
    expect(text).toContain('each new route, live channel, command and file link');
    expect(text).not.toContain('neighbours');
  });

  it('has the code review check the shape of a module against the sample module of AGENTS.md', () => {
    const text = skill('code');
    expect(text).toContain("against the sample module that the project's `AGENTS.md` names");
    expect(text).toContain('names no sample module has no such check');
  });

  it('has the rewrite method point to the standard, with four steps for milestone 3 and the rewrite rules', () => {
    const text = readFileSync(join(__dirname, '../../../../skills/plan/legacy-rewrite.md'), 'utf8');
    expect(text).toContain(standard);
    expect(text).toContain(
      'The map from old to new: every table, route, page, command, job and mail of the coverage list has one new module as its owner.',
    );
    expect(text).toContain("An entry with no owner fails the list's check.");
    expect(text).toContain('One sample area, with its parity shown.');
    expect(text).toContain('The other areas side by side, then the closing task that makes the parity report.');
    expect(text).toContain('What it breaks of `schema` is a list that only shrinks.');
    expect(text).toContain("Milestone 4's migration empties that list, and the same parity suite passes again.");
    expect(text).toContain('a named difference of kind `security`');
    expect(text).toContain('a test of the new code shows the refusal');
    expect(text).toContain('Old password hashes keep working and are rehashed at the next sign-in.');
    expect(text).toContain('keeps its form as a budget exception with its reason, until milestone 4');
    expect(text).toContain('the structure rules only when the person asks');
    expect(text).toContain('is of kind `security`');
  });
});
