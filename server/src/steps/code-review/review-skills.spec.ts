import { readFileSync } from 'fs';
import { join } from 'path';
import { skillInstructions } from '../shared/prompts/skill-prompt';
import { ONE_PATH_LINES } from '../shared/prompts/one-path.spec-helpers';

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
    expect(text).toContain('return what it says the reviewer returns, naming the features or the recorded behavior');
    expect(text).toContain('and `Proving the work` finds nothing to return');
  });

  it('has the requirements skill still read the Check and Pipeline items of an older brief, and a Removes or Behavior change section', () => {
    const text = skill('requirements');
    expect(text).toContain('every `Check` and `Pipeline` item');
    expect(text).toContain('`Removes` or `Behavior change`');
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

describe('the architecture standard, its rule lines and the words around them', () => {
  const text = readFileSync(join(__dirname, '../../../../skills/plan/architecture-standard.md'), 'utf8');
  const rule = (id: string) => text.split('\n').find((line) => line.startsWith(`- \`${id}\` `)) ?? '';

  it('says what errors-and-traces asks, and fails on a stack, an unlogged error, a secret in a log and a missing audit entry', () => {
    const line = rule('errors-and-traces');
    expect(line).toContain('a person gets a plain error with an id, never a stack, a query or a path');
    expect(line).toContain(
      'the log, where the project keeps one, holds every unexpected error under that id with its text, its cause and its place in the code, also one that the code caught and answered for',
    );
    expect(line).toContain(
      'a library or a command line tool with no log gives the same to its caller or on request, and a server always has a log (`runs-alone`)',
    );
    expect(line).toContain(
      'no secret and no personal data is in a log, wherever it came from (a request, the settings or the database), and such a value is masked, and the text is never dropped for it',
    );
    expect(line).toContain(
      'Fails on: an answer that shows a stack, a query or a path, on an unexpected error the log does not hold with its id, text and place, on a log line with a secret or a personal value that the check planted in a request, in a setting or in a record, and on one of these actions with no audit entry.',
    );
  });

  it('says what a repeat is for repeats, and fails on a repeat that changes the data twice and an operation with no data', () => {
    const line = rule('repeats');
    expect(line).toContain(
      'A repeat carries the mark of the first one: the id of the event or the job, a unique field, or a key the client (a page, an app, another service) sends with one action.',
    );
    expect(line).toContain('Two requests with no mark are two actions.');
    expect(line).toContain(
      'The check takes the operations that change data from what the started application has registered, as `access-matrix` does, and sends each one twice.',
    );
    expect(line).toContain(
      'Fails on: a repeat that changes the data twice, and on an operation with no data in the test.',
    );
  });

  it.each([
    ['boundaries', 'Fails on: an import past the public file, and a cycle between modules.'],
    [
      'table-owner',
      "Fails on: a write from outside the owner, and a read of another module's table past its public file and past the named read queries.",
    ],
    ['contract', 'and an application whose operations or answers differ from the description.'],
    ['transactions', 'a use case that fails half way and keeps a part of its changes'],
    [
      'input',
      'Fails on: a route with no schema, a field the schema does not know that is let through, and a value over its size limit that is let through.',
    ],
    ['accounts', 'a reset link that works after its time, a different answer for an unknown account'],
    ['page-weight', 'Fails on: a page over a limit, and a long list that draws rows nobody sees.'],
    ['schema', 'Fails on: any of these missing or broken in the real schema, which the check reads.'],
    ['dangerous-uses', 'Fails on: code or data that breaks any of these.'],
  ])('lists in the Fails on of %s what the check must see', (id, sentence) => {
    expect(rule(id)).toContain(sentence);
  });

  it('says what a proof is, what review and changed mean, and that jobs and several repositories hold a rule', () => {
    const lines = text.split('\n');
    expect(text).toContain(
      "The bad input is what the rule's `Fails on` names, one for each thing named there that the project has.",
    );
    expect(text).toContain(
      "The proof passes only when the check refuses each of them, and it runs with the project's checks, so a check that is weakened later turns its own proof red.",
    );
    expect(text).toContain(
      'A check runs the case or reads the code that does the work; one that finds the name of a test, a comment or a description holds nothing.',
    );
    expect(text).toContain(
      'The change that brings the first such thing puts a check and its proof in place of that entry.',
    );
    expect(text).toContain(
      "`changed` is for a rule the person took out: it holds the person's words, and needs no check and no proof.",
    );
    expect(text).toContain(
      'A rule changed in part keeps its check and its proof for the rest, and `AGENTS.md` says the part and whose words changed it.',
    );
    expect(text).toContain("The person's words and the project's own `AGENTS.md` change a single rule.");
    expect(text).not.toContain('and its entry is `changed`');
    expect(lines).toContain(
      '`jobs` is any work that takes long, runs on a schedule or comes from a queue, also before the project has a queue.',
    );
    expect(text).toContain(
      'When one product is several repositories, a rule holds in each repository where its thing lives: `contract` in the repository of each client, `browser-defences` in the one whose answers a browser reads, and its entry stands there even when `has` lacks the kind.',
    );
    expect(text).toContain(
      'A tool with an empty `has` writes only the rules that always apply and the rules whose thing lives in its repository of a product, and nothing about the others.',
    );
  });
});

describe('the review skills and the architecture standard', () => {
  const standard = '/work/brief/skills/plan/architecture-standard.md';

  it('has the requirements reviewer check each entry of the architecture section and a base task against the standard', () => {
    const text = skill('requirements');
    expect(text).toContain(`/work/brief/skills/implement/project-base.md and ${standard}`);
    expect(text).toContain(
      "Check against the standard each entry of the `architecture` section of the project's environment file that this change or its task adds or touches, or whose first thing this change brings; an old check in a task that does not touch it is no return.",
    );
    expect(text).toContain('return a proof that passes while the rule is broken');
    expect(text).toContain("compare the bad input of the proof with the rule's `Fails on`");
    expect(text).toContain(
      'that leaves out a thing named there that the project has, or that no check of the project runs.',
    );
    expect(text).toContain('Return a check that only finds the name of a test, a comment or a description.');
    expect(text).toContain('A `review` entry: return it when a check could hold the rule.');
    expect(text).toContain(
      'One whose reason is that the project has nothing yet for it to hold is not returned while that is true, and is returned when this change brings the first such thing.',
    );
    expect(text).toContain(
      "A `changed` entry: it is for a rule the person took out; its words must stand in the task or in the project's `AGENTS.md`, otherwise return the entry, and return one for a rule changed only in part.",
    );
    expect(text).toContain(
      '`has` is true of the code in every task that brings a first table, route, account, page, job or outside service',
    );
    expect(text).toContain('every coverage-list entry has one new module as owner in the map');
    expect(text).toContain('a difference of kind `security` has a new-code test that shows the refusal');
  });

  it('has plan-improve fix an item whose check would pass while its rule is broken, by the standard', () => {
    expect(skillInstructions('plan-improve')).toContain(
      'An item that adds or changes a check of a rule follows /work/brief/skills/plan/architecture-standard.md: fix an item whose check would pass while the rule is broken.',
    );
  });

  it('has implement-improve follow the standard for a check of a rule, before its improve pass', () => {
    const sentence =
      'A check of a rule of the architecture standard, and its proof, follows /work/brief/skills/plan/architecture-standard.md.';
    const raw = readFileSync(join(__dirname, '../../../../skills/implement-improve/SKILL.md'), 'utf8');
    expect(raw).toContain(sentence);
    expect(raw.indexOf(sentence)).toBeLessThan(raw.indexOf('## The improve pass'));
  });

  it('has the base give errors-and-traces a check and a proof, and name the standard for the forms of an entry', () => {
    const base = readFileSync(join(__dirname, '../../../../skills/implement/project-base.md'), 'utf8');
    expect(base).toContain('"errors-and-traces": { "check": "<name of a check>", "proof": "<file>" }');
    expect(base).not.toContain('small piece of bad code');
    expect(base).toContain(
      'the forms of an entry, what a proof is and how it is given are as /work/brief/skills/plan/architecture-standard.md says',
    );
  });

  it('has the environment contract give the three forms of an entry the standard meaning, and the removed-section return', () => {
    const contract = readFileSync(join(__dirname, '../../../../docs/project-environment.md'), 'utf8');
    expect(contract).toContain('`architecture-standard.md` of the plan skill.');
    expect(contract).toContain('The change that brings the first such thing puts a check and a proof in its place.');
    expect(contract).toContain('a rule the person took out, with no check and no proof.');
    expect(contract).toContain('- a change takes out the section its base had;');
    expect(contract).toContain('reads every entry of it, also one of a rule that does not apply');
    expect(contract).toContain('A repository that had checks and never had a section is checked as before.');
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
      'Where a rule of the standard would change an answer the legacy gives (one POST sent twice that makes two records), the recorded answer stays and the rule holds for the rest; a clear hole, below, is the exception.',
    );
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

describe('the one-path rule in the reviewer skills', () => {
  const REVIEWERS = ['requirements', 'code', 'behavior'];

  it('holds the shared one-path text once in each reviewer skill', () => {
    for (const name of REVIEWERS) {
      for (const line of ONE_PATH_LINES) {
        expect(skill(name).split(line)).toHaveLength(2);
      }
    }
  });

  it('states the join limits for every reviewer once, and the both-places return for the code reviewer alone', () => {
    for (const name of REVIEWERS) {
      expect(skill(name).split('A join inside the limits of that text is part of the task')).toHaveLength(2);
      expect(
        skill(name).split('A finding that lies in two places that do one job asks for one place that does it'),
      ).toHaveLength(2);
    }
    expect(skill('code')).toContain(
      "Returning a diff that edits both places of one job with no reason, or that adds a second place, is the code reviewer's alone.",
    );
  });

  it('has the code reviewer name both places and the true reasons, and no second-path finding', () => {
    const text = skill('code');
    expect(text).toContain(
      'a diff that makes the same edit in two places that do one job and gives no reason for keeping them apart, or that adds a second place',
    );
    expect(text).toContain('A finding about two places names both places and which one stays.');
    expect(text).toContain(
      "A reason to keep two places apart counts only when the code bears it out and the plan's kept-apart list or implement's account gives it",
    );
    expect(text).toContain('The finding names no place that the diff does not edit.');
    expect(text).toContain('In a later round it raises this only for what the new changes made.');
    expect(text).toContain(
      'A second place for one job is not a quality finding: it is named in the Architecture section.',
    );
    expect(text).not.toContain('a second path for one job');
  });

  it('has no reviewer keep the old second-path wording', () => {
    for (const name of REVIEWERS) {
      expect(skill(name)).not.toContain('a second path for one job');
      expect(skill(name)).not.toContain('work where a feature is built as a separate path');
    }
    expect(skill('requirements')).not.toContain('the second path');
  });
});
