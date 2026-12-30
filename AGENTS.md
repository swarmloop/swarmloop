# swarmloop: rules for agents and contributors

swarmloop runs coding agents through a fixed flow: requirements, research, plan, implement, checks, code review, merge request, CI.
These rules apply to every change in this repository, whoever writes it.
Read them before you plan or write code.
The lint config, `scripts/structure-rules.json` and `.github/workflows/ci.yml` enforce many of them; write the code so that they never fire.

## Architecture

- `ARCHITECTURE.md` is the core of swarmloop: its concepts, the states of a run, one rule per mechanism and the map of the code, with an index of its processes, one file each under `architecture/`.
  Read its Part 1, and the file of every process your change touches, before you plan or write code.
- A change that adds a second way to do something `ARCHITECTURE.md` does once is wrong: a second path for a mechanism, a new state or reason of a run, a new kind of run.
  Change the one path; when it cannot take the case, change the design and its file.
- A change that changes a rule or the design of a mechanism updates that mechanism's file in the same change; a change that carries out a rule as written touches no architecture file.
  A task names the architecture files it changes in its files, as any other file.
- A rule for an agent lives once, in the skill of its role; a text several roles share is a shared file behind a marker.
  Server code gives an agent only the visit's data, its ask and the result format, and a brief gives only its task.
  Never restate or reword a skill's rule in a prompt or a brief: change the skill.

## Product code

- Do not assume one project, language, repository name, path, toolchain or ecosystem folder.
  What one project needs comes from its own files (`.swarmloop.json`, `AGENTS.md`, its skills) or from env, never from code that knows the project, this repository included.
- The server never runs a project's commands (npm, pip, go…) itself.
  Project commands run only in the project's image (the agent sandbox and the checks step) and in CI.
- Vendor code (agent runtimes, code hosts, issue trackers, other providers) goes in its adapter under `server/src/integrations/`, behind the interface of its kind.
  Do not add a vendor name or a branch on a vendor (`if (runtime === 'claude')`) to code outside its adapter; when the core needs something new from a vendor, add it to the interface and implement it in every adapter.
- Every failure path ends in a state the flow already handles: a return with the reason, a retry with the reason, or a stop that says what to do.
  Never leave a run in a state that only a person editing data can fix.
- A delay or outage of something outside swarmloop (a code host, CI, docker, a model's usage limit) is a wait that shows its next try, never a failure.
  A person is asked only when such a wait runs out, and the message says what was tried.
- A new idempotency key names the event it is for (the attempt that died, the outage, the commit), never a counter that other writes move, such as a run's revision.
- Work a call starts (a file write, a timer, a background pass) ends before the call returns, or belongs to an owner that waits for it or stops it on close; writes to one file go one after another.
- What the dashboard shows of a run comes from that run's own state, live; never from a copy that another run wrote.
- Never log a secret, put it in a URL, or send it to the browser.
- Text the dashboard shows is plain words for a person: no raw JSON, no internal ids or class names, each document shown by its kind.
- Never cut text an agent or a person reads without saying so: a shortened log or text says how much is left out and where the whole is.
- An agent hands data to the server only as the JSON block of its step's result, declared with defineResult in server/src/agent-result/; never read structured data out of an agent's prose.
- A stored value is worked out and written only when something happened, and time that passes is counted by the one who shows it; a repeating timer only looks at what sends no event (a code host, a container, the disk, the end of a limit), and a look that finds nothing new writes nothing and tells nobody.
- The cost of a change follows what changed, not how much is stored: a loop does not send one query for each item, and what ended is not read again.
- A request, a change of a run's status and a background pass each send a few exact queries, inside the budget of `server/src/history/database/query-budget.ts`.
  A number in the budget file is a signal that an operation grew, not a requirement.
  A change that needs more queries while every strict rule holds raises its operation's number in the same change, with a reason that names what the added queries read and why a query already sent does not hold it, and the new number is the count measured.
  Raising a number this way is not a loosened assertion and needs no question to a person or a planner.
  The strict rules never move: no query twice with the same values, none once for each item, the same count and rows on a small and a large database, no full read of a growing table, and no read over every run.
  They read only the rows and columns they use, by an index.
  No query is sent twice with the same values, and none once for each item of a list.
  A value is stored in one place, and a sum kept beside it has one writer.

## Code structure

- The server layers under `server/src/` are fixed (`eslint.config.mjs`, boundaries): `server/src/api/` translates input and output, `server/src/pipeline/` orchestrates, `server/src/steps/` holds each step, `server/src/history/` owns persistence, `server/src/sandbox/` owns process and container boundaries, `server/src/integrations/` holds vendors. `server/src/contract/` is shared with the dashboard and imports only its own files.
- A step reaches another step's behavior through a service in `server/src/steps/shared/`, never through the other step's class.
- The state of a run is written only through `server/src/history/run-state.ts`.
- Time through `Clock`, config through `AppConfig`, logs through a Nest `Logger`.
  Named exports in the server.
- Dashboard: the API only through `dashboard/lib/api.ts`; socket events only in `dashboard/features/shell/use-live-bridge.ts`; list keys by the visit `key`, never by an id.
- Dashboard URL: (1) everything a person navigates by and could open from a link is in the URL: the open step, task, brief, planner panel, tabs, filters, sort, a run's history attempt, a page's section; menus, confirm dialogs, busy states, typed text and hovers stay in memory.
  (2) Paths are readable, in the style /runs/<key>/implement and /backlogs/<name>/tasks/<slug>; what sits over any page is a readable query word.
  (3) Both ways: a change writes the URL, and opening or refreshing the URL shows that state with current data.
  (4) Every change is a new history entry.
  (5) No link or button leads to a state that only memory holds.
- Prefer interfaces and small classes with one job (SOLID, KISS, DRY).
  Add an abstraction when it makes the code clearer and matches the tree, not before.
- Every dangerous action (stops work, throws work away, rewrites a branch or cannot be undone) asks through ConfirmDialog; never a confirm of its own.

## Size and shape

- A product file has at most 400 counted lines (blank lines and comments do not count); a spec file 800.
  A function has complexity 20 at most.
- A folder under `server/src` or `dashboard` holds at most 12 product files (specs, spec helpers and fixtures are not counted); with more, group them into subfolders by responsibility, named for it.
  A grouping subfolder holds at least 3 product files.
  Three kinds of folder are units, checked by their own rules (the 12 stay, the 3 do not): a page folder anywhere under `dashboard/app`, a step folder directly under `server/src/steps`, and an adapter folder directly under an integrations kind folder.
  A file name does not repeat its folder.
  No folder is named `utils`, `helpers`, `misc` or `common`.
  A spec stays next to the file it tests.
  The `postgres` folder of `server/src/history/migrations` is the one exception: its files are an ordered list.
  The entry files of a layer stay at its root, by kind and not by a list of names: its Nest module, its barrel file, a door that the project's rules name by path, and a file a tool loads by its path.
  The structure check (`scripts/check-structure.mjs`) enforces this.
  Complexity 20 has no listed exceptions: no function is exempt.
- The repository root holds only the entries that `scripts/structure-rules.json` lists under `root`, each read there by a tool or by swarmloop.
  Any other file goes in the folder of its responsibility, and `scripts/check-structure.mjs` fails a root entry the list lacks.
- Before adding code to a file, look at its size.
  When the change would take it past about 340 counted lines, first split the file by responsibility in a move-only change (no logic change), then add the new code to the file that now owns it.
  Plan that split as its own checklist item.
- Never squeeze code under a limit: no deleted comments, joined lines, shortened names, or branches moved into tables just to pass a count.
- A limit never decides which requirement goes.
  When a required change does not fit a limit (a prompt budget, a size or complexity limit, a time limit), do not drop it and do not cut another rule or requirement to make room.
  The plan names the conflict as a question to whoever started the run, before implement; found later, it is a `needs:` with the limit, the numbers and the change that does not fit.
  A limit that restructuring meets (file size, complexity, folder size: split by responsibility) is not such a conflict, and restructuring is the normal answer; the question is only for a limit that no change within the rules can meet.
- A new responsibility goes in its own file, named for it.
  Before writing a helper, search the tree for one that does the same.
- When a change leaves a file, export, import, comment or commented-out code with no remaining use, remove it in the same change.

## Tests

One approach for every test, whoever writes it:

1. **Prove each behavior once, at the cheapest level that proves it.**
   - Logic: a function or class through its own public interface.
     No DOM, git, process, container or network.
   - A component: that component alone, with only the props and providers it needs, not the page or dialog around it.
   - A flow: one whole-flow spec per flow.
     It boots the real application with the defaults the server ships with, sets only the setting it is about, and asserts the flow's own path.
     The details along the flow are proven at the levels above.
   - Before writing a test, extend the one that already covers that code.
2. **A test proves behavior.**
   It fails when the change is reverted.
   It goes through the public interface the tree already tests: no private calls, no mock call counts, no large snapshot where one value matters.
3. **A test does not depend on time or load.**
   - It waits only on fake time or on the promise or state it drives, never on a sleep or the wall clock.
   - It drives a component with the fewest events that prove the behavior: a long value is set in one step, not typed key by key, unless the behavior is about typing.
   - It starts real git, a process or a container only in a whole-flow spec or through `server/src/testing/git-fixture.ts` (the lint enforces it).
   - It starts every timer and background pass it depends on itself, and gives the same result on every run, under every seed of `server-test-seeds`, and on a busy machine.
     A failure under one seed is a race in the code or the test, to be found.
4. **A slow or load-sensitive test is a broken test: fix its design.**
   Move it to a cheaper level, split it into smaller tests, or make it wait on fake time.
   Never raise a timeout, add a retry, skip it, loosen an assertion or widen a tolerance.
   When a test is split, every assertion moves to the smaller test that proves it and still fails when its code is reverted, and the summary maps each old assertion to its new test.
   A test is deleted only when its assertions moved this way or the behavior it proves is removed on purpose.
5. **A red you did not cause is not yours.**
   A test outside your plan that also fails on the base is not yours: name it in your summary and do not change it.
   A test that passes on the base and fails or slows down with your change belongs to the change, on a busy machine too, and is fixed in the same run.
   When its file is outside your task's files, ask for the file with a `question`; the planner's answer gives it to the run, and no task comes from it.
6. Change a test only when the test itself is wrong or your task changes the behavior it proves, and say why in the summary.
7. Each test run prints the ten slowest spec files.
   A change that adds a spec file that shows up in that list names it in implement's account with its time and cause; the behavior reviewer reads it.
8. Test helpers live in `*.spec-helpers.ts`, `server/src/testing/` or `dashboard/test/`.
   Product code never imports a test library.
9. The golden traces in `server/src/testing/golden/` change only when the task names that behavior change.
10. Database changes are additive migrations in `server/src/history/migrations/postgres/`.
    The one other kind is a drop of what no code reads anymore, made once the release a rollback goes back to no longer needs it.

## Checks and CI

- Before handing over a change, run `bash scripts/autofix.sh origin/main` from the repository root once.
  It applies ESLint's fixers and Prettier to the files you changed, in seconds; do not run it again after its own fixes.
  A lint error it cannot fix is yours to fix, and after fixing it by hand you run it once more.
  The checks step runs the strict lint of the changed files (`scripts/lint-changed.sh`), and a lint error there costs a whole round.
- Before handing over a change, run the spec files you changed and, for each source file you changed, the specs whose names start with its name without the extension, with `npm test --prefix server -- <spec paths>` and `npm test --prefix dashboard -- <spec paths>`, until they pass.
  When the change touches `server/` or `skills/`, run the golden specs once before handing over, with `npm test --prefix server -- golden`.
  The golden specs record the main flows, so they catch a changed flow that the specs of the file miss.
  The checks step runs no tests, except the dashboard's Playwright tests, which swarmloop's own browser check runs when a change touches `dashboard/` or `server/src/contract`; CI runs every test, and a red test there returns the run after its review.
- Every check lives in the one workflow `.github/workflows/ci.yml`, and the checks step runs some of its commands from `.swarmloop.json`.
  The checks step runs the strict lint of the changed files, the type checks, knip, the worktree, structure, script tests and dashboard tree checks, and the browser check.
  Only CI runs eslint over the whole repository, cycles and the dashboard build, besides the server and dashboard tests, the server suite also under the seeds.
  A new lint rule or test goes into an existing job.
  No second workflow, no `paths` or `branches` filter.
- Never raise a timeout, a retry count or a poll limit to make a test pass.
  Find the cause.
- No new dependency unless the task needs it and says so.

## Changes

- The smallest change that does the task: no drive-by edits, no renames outside the scope.
- Fix the cause, not the symptom: a fix that only matches the name, message, id or value seen in the failure, while the same failure under another name still happens, is not a fix.
- Simple, transparent, stable: one general rule for every case.
  No special cases, no extra checks, no exceptions for one input or one name.
  When a fix needs an exception, change the design instead.
- In a subtask of an epic, change only your task's files, the files its own tests need and the shared files the contract names.
  A red check in code that another task owns, which your change did not cause, or in a test that also fails on the base, is not yours: name it in your summary and do not change it.
- A capability (what a screen shows, what a command does, what a step receives, what the server guarantees) changes or goes only when the task names it in `Removes` or `Behavior change` (see `.github/CONTRIBUTING.md`).
  Any other removed capability is a stop, not a silent change.
- Code, comments, commit messages and agent output are in English.
- `docs/` holds swarmloop's public documentation, which `README.md` links.
- Documentation (the text documents of the files and folders the `docs` list of `.swarmloop.json` names, never an image or another file that is not prose) is written one sentence per line, and the structure check fails a line with two sentences outside a code span.
