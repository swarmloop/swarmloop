# The rewrite method

This is the method for a rewrite, a port or an upgrade of a system.
The backlog planner, the run planner, implement and the requirements reviewer read it.
Its goal is one: the new system does what the legacy system does, proven by records of the legacy that pass unchanged on the new code, and the work ends with the parity report.

## When it applies

It applies when the person asks to rewrite, port or upgrade a system, or when the backlog holds the repositories of the system to replace and the repository of the new one.
The prompt needs no more.
The person's words change a default only where they name it.

## The legacy runs

A legacy repository is never changed.
Every legacy repository of the backlog is set read only with `setRepositoryAccess`.
Every task that reads the legacy system names the legacy system's repository among the task's repositories.
The new repository's environment runs each legacy repository at a pinned commit as services of the new repository's compose file, each named in `use` of `services` with its `repository` and `commit`.
The `services` rule itself is in the planner core's `A repository's environment` and in `project-base.md`, and this method does not restate it.

- A service's compose entry comes from the legacy's own container files (its Dockerfiles and compose file).
  Where the legacy has none, it comes from a Dockerfile the agent writes with the legacy's own toolchain versions, read from its files.
  The new repository holds the Dockerfile of each legacy service, written from the legacy's own, and takes the legacy's files with `COPY --from=<repository>`.
- The legacy runs in its own containers, built from its files through the new repository's Dockerfile: nothing of it is merged into the new project's image, and no script is added to it.
- Its services take the clock file, which starts at `SWARMLOOP_NOW`, and each service's Dockerfile installs the faketime package of its own distribution and preloads it.

## The four milestones

The backlog planner makes these four milestones only when the person asks for them or agrees to them, each after the one before, and each with its tasks in the same answer.

1. **The legacy runs.** The new repository's environment with its `services`, its base, the harness's targets, clock and snapshot, and a smoke check that every part of the legacy answers (its API, its pages, its commands). No recording starts before it is done.
2. **Record what the legacy system does.** The coverage list, one recording task per area, and a closing task.
3. **The rewrite.** The new code is built by the rules of /work/brief/skills/plan/architecture-standard.md, in four steps, each after the one before.
   1. The map from old to new: every table, route, page, command, job and mail of the coverage list has one new module as its owner.
      An entry with no owner fails the list's check.
   2. The base, as the planner core orders it.
   3. One sample area, with its parity shown.
   4. The other areas side by side, then the closing task that makes the parity report.
4. **Improvements.** What the person asks beyond parity (a new design, faster code, cleanup), each change a difference the requirements name, and a closing task that makes the parity report again.

Each milestone ends with its closing task, as the planner core's `Proving the work` says.

## What the standard changes in a rewrite

- The old schema stays until parity is proven.
  What it breaks of `schema` is a list that only shrinks.
  Milestone 4's migration empties that list, and the same parity suite passes again.
  A database that other systems also use keeps what they use, and the map names them.
- Where a rule of the standard would change an answer the legacy gives (one POST sent twice that makes two records), the recorded answer stays and the rule holds for the rest; a clear hole, below, is the exception.
- A clear hole of the legacy is closed in the new code and is a named difference of kind `security`: another tenant's record readable by anyone, a route with no sign-in among closed ones, an injection, a secret in an answer.
  Its recording stays as it was made, its row expects the difference, and a test of the new code shows the refusal.
  Any other question of who may do what stays as the legacy does it and is listed in the report for the person.
- Old password hashes keep working and are rehashed at the next sign-in.
- An answer that has no pages in the legacy keeps its form as a budget exception with its reason, until milestone 4.
- A new language or framework keeps the method.
  An upgrade of the same framework keeps its structure and gets the security and cost rules, and the structure rules only when the person asks.

## The harness

The harness lives in the new repository.

- It reaches a target only through what the outside sees: HTTP and every other protocol the legacy serves, the browser, the command line, queues, reads of the database and files, and what its stubs received.
  A setting picks the target, legacy or new.
- The paths of an old API that other systems call stay as they are, unless the requirements name another address.
  For paths that stay, this takes the place of the project base's `/api`, and the entry service sends them to the API.
  When the requirements name another address, the harness reaches each target through its own base address, so the new prefix is not a difference of any row.
- A golden is written only by its record mode on the legacy target, never by hand and never to make the new code pass.
- One normaliser makes values that cannot be fixed comparable the same way for both targets: ids, times, tokens, and the order of a list the legacy does not define, which is compared as a set.
  - A value is fixed before it is replaced: with the fixed clock, seeds and snapshot, dates and ids that come out the same on both targets are compared as they are.
  - Only what still cannot be fixed (a random token, a salted hash, the address of a target) is replaced, by a rule that names the one field and the form its value must have.
    A value of another form, or an empty one, is not replaced.
  - Equal values get the same placeholder with the same number, so a wrong link still shows.
  - What a token carries (its claims, its lifetime) is compared before the token is replaced.
- Each outside service is one stub that answers both targets and records what each asked.
- Runs are steady: one fixed clock and fixed seeds for every process, and the fixture snapshot restored before each test file.
- The legacy's command line, scheduled jobs and workers are run through the one call of the services, directly, never by waiting for their schedule.
  One test in the project's container does a whole case: it prepares the database, runs the command, job or worker, and reads the database, the output, the exit code and what the stubs received.
  No test is split into parts.
- Time: a scenario first shifts its data (a record made 25 hours ago), which works for every language and needs no tool.
  It moves the clock only where the calendar itself matters (a month end, a day of the week, the date on a document): the legacy reads the clock file, and the new code the one place it takes time from, which the harness sets.
  - A Go legacy does not see the clock file through the C library.
    Built from its source, it reads the same file through `go build -overlay` with a `time.go` of the harness, its code unchanged.
  - With only a binary, or where the legacy takes its time from its database, the data is shifted, or the rule is a line of the coverage list with its reason.
- Each stub, broker and outside service the suite needs runs as a service beside the check and the agent.

## What is recorded

Every entry the legacy has, in eleven groups, each row with its group, its area and its id.

- **API**: every endpoint of every protocol the legacy serves (REST, GraphQL, SOAP or XML, JSON-RPC, gRPC) and every inbound webhook, per scenario (success, each error, each role, each language): the status, the headers that matter (type, caching and 304, CORS, cookies with their flags, redirects, Content-Disposition, ranges, limits), the normalised body, and how content negotiation, pagination, filters, sorting and search answer.
- **Pages and screens**: every server page and every screen state (lists full and empty, filters, sorting, pages, forms with errors and with success, details, deletes, dialogs, special screens), at each width and scheme, in each language the legacy has: a screenshot and the visible texts.
- **Access and security**: who may do what, per role and per object (own records against others', one tenant against another); every sign-in path (password, single sign-on, MFA, tokens and their claims, refresh, sign-out, password reset, lockout, acting as another user); the security headers, CORS, CSRF and cookie flags; escaped output.
- **Commands**: arguments, input and environment, then exit code, output, error output and files written.
- **Background work and events**: each scheduled job, worker, queue consumer and event listener from its trigger to its effects, with retries and order; realtime channels (WebSocket, SSE) as the sequence of their messages; messages published to queues.
- **Data**: the database after each scenario, table by table; the database as an interface other systems use (views, procedures, triggers); and, when the schema changes, the migrated data: counts and checksums per table, relations, encodings, the time zone of stored times, the precision of money, soft deletes, the next number of every sequence, and accounts that still sign in.
- **Files and documents**: uploads and imports, downloads and exports, generated documents and images, and what lands in storage: type, size and content, compared by content where the bytes carry a date or a random id (a PDF by its text and the pictures of its pages, an archive by its entries, an image by its pixels at the tolerance).
- **Outbound**: mail (recipients, subject, HTML and text, attachments, language), SMS and push, calls to outside services and outbound webhooks as their stubs received them, and how the legacy behaves when such a service fails or times out.
- **Scenarios, rules and time**: flows across several features, and the rules people rely on: money, taxes and rounding; dates around time zones, daylight saving, month ends and deadlines on the fixed clock; numbering; limits; concurrent changes.
- **Settings and compatibility**: each legacy setting with its new name or its drop by the requirements; health endpoints, ports and start commands; old URLs that still answer or redirect, meta tags and sitemaps; older API versions that clients still call.
- **Speed**, for information only: each row's time on each target.

The coverage list `docs/PARITY.md` has one row per behavior, built from the legacy's own listings: router dump or API description, GraphQL schema, proto files, page routes or a crawl, command list, scheduler, queue bindings and consumers, mail templates, outside clients, the database schema, translation files, file storage settings and configuration files.
Its check fails when the legacy has an entry with no row, or a golden names no row.

- A distinct case is recorded once: one principal per distinct set of rights and one state per distinct look, never every user on every route.
- What a scenario sends comes from the legacy first: its fixtures, its own tests, and a copy of its data or its request log when the person gives one. The agent makes up a value only where these have none.
- Every condition in the legacy's code and every validation rule gets a scenario on each side of it (a link that lives 24 hours is tried at 23 and at 25 hours).
  The scenario shifts its data or writes the record it needs, and moves the clock only where the calendar matters.
- A row's status is one of: holds, differs, named difference (a hole of the legacy that the new code closes is of kind `security`), unsteady (it held on only one of the two runs), absent (the legacy has it in name only, with the reason), not provable (the method cannot prove it for this legacy, with the reason) or pending.
- What cannot be proven for one legacy is such a line, never silence.
  A row that is not provable first gets a scenario that tries it; only when that cannot work does it get a reason, which says what was tried.

## Data

The new code runs on the legacy database as it is, unless the requirements name a new schema.
Then the new repository has a data migration from the legacy schema, the new target's snapshot is made by running it on the legacy snapshot, so the suite proves the migration, and accounts keep their passwords.

## Screens

Screens go through swarmloop's renderer: the screen recordings are the project's browser tests in a browser check, and `screens.serve` or a service serves the legacy app in milestones 1 and 2 and the new app in milestones 3 and 4.
By default the new screens look the same and are compared by pixels at `design.tolerance`.
When the person asks for a new design, the screen recordings compare the visible texts and the behavior, and the new look comes from approved pictures judged by eye.

## Proving that the goldens notice a change

The parity suite is a heavy suite, split into areas as the project base says, with two more rules.
A change that writes or changes goldens runs its areas twice, and each milestone's closing task runs the whole suite twice.

A recording task proves that its goldens notice a change.

- Before the first break it lists what to break, made from the code of its area by search, in three kinds:
  - a condition or a validation rule (turned round, its limit moved, taken out);
  - a computed value people rely on (a formula, a rate, a rounding, a constant in it, an order the legacy defines);
  - an effect (a write to the database, a mail, a message, an outside call, a file: taken out).
- The coverage list holds that list's count per kind for each area, so a place that was skipped shows.
- In the throwaway copy of the legacy's code it makes one break at a time, restarts the service through the call, and replays the area's records. For each break at least one record must fail.
- A break that no record notices first gets a scenario that tries it.
  Only when that cannot work (it cannot be seen from outside, the legacy is given only as a binary, or its change needs a rebuild that does not work from the copy) does it get a reason, which says what was tried.
- The coverage list names each break with the records that noticed it, or with its reason.
- The legacy repository is not changed.
- This runs once, in the recording task, and is in no check and no CI job.

## When a milestone is done

- Milestone 1 is done when the smoke check passes.
  A reason, of a row or of a break, is accepted when the requirements reviewer has checked it against the legacy's code; the reviewer returns the ones that do not hold.
- Milestone 2 is done when every row is recorded, or absent or not provable with an accepted reason, every break is noticed or has an accepted reason, and the whole suite passes twice on the legacy target.
- Milestone 3 is done when every row holds on the new target or is a difference the requirements name, as its parity report shows.
  A row that does neither fails the closing task's check and returns it to implement.
  A row that is absent or not provable with an accepted reason does not fail it and is never counted as holding.
  A break that no record noticed and that has no accepted reason fails the closing task's check.
- The closing task of milestones 3 and 4 lists in its account, for its merge request, the behaviors recorded, those that hold and each named difference, with the numbers of the parity report's verdict.
- Milestone 4 is done when its changes are merged and its report shows each as a named difference, and its closing task's account says how to switch from the legacy: the data migration, the settings, and the order of the steps.

## The parity report

The project makes the parity report: the parity suite writes it into its check's artifacts folder as one static `index.html`, with the screenshots and long bodies as files beside it.
The check's kept report is kept, opened on the run page and downloaded as an archive as /work/brief/skills/project-environment.md says, and this method does not restate it.
The page opens with no network and no swarmloop, follows light and dark, and has a print style.
It holds three things.

- **The verdict.**
  - Its first line is in numbers (for example: 107 broken, 103 noticed, 4 not proven).
  - What holds, what differs, and the named differences with their requirement and kind; each of kind `security` shows the new-code test that shows the refusal.
  - The breaks per kind.
  - The rows that are absent or not provable with their reasons, shown apart and never counted as holding.
  - The commit and the time of each target.
  - Each rule of the normaliser with its field and how many values it replaced in each group on each target; a different count on the two targets is a difference.
  - What it rests on: the list of what the legacy does, records that held on both runs, records that noticed the breaks, and the same records on the new code. What is in neither the list nor the breaks is not proven.
  - What it does not prove: how the real outside services behave beyond what their stubs answered, a migration of real data unless the person gave an anonymised copy, mail delivery, and load.
- **One list of all rows** with a search, filters by group, area and status, and Only problems.
- **A row opened**: the legacy on the left and the new system on the right, the differences marked, one layout for every group, as text.
  For a screen, the two screenshots side by side with the share of differing pixels.

The suite's exit code is the report's check.
It fails on a row that neither holds nor is a named difference, on an unsteady row, and on a break that no record noticed and that has no accepted reason.
A row that is absent or not provable with an accepted reason does not fail it, and speed never fails it.

The harness has tests of its own for the compare and the report, on small records kept beside them, with no legacy and no new system running.
For each of the eleven groups, one test changes one value of an answer (a sum of 100 to 101, a missing row in a table, a mail to another address, a changed pixel area over the tolerance, a role that gets 200 for a 403), and one removes a row's record.
Each must turn the exit code red and show that row, and no other, as differing or missing in the report's page; the same records unchanged stay green.
These tests run in the checks of every change of the harness or the report, and in the closing task of each milestone.
