# Tests, CI and releases

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.**
- **How a test is written** is defined once, in the Tests section of `AGENTS.md`:
  - each behavior is proven once, at the cheapest level: logic, a component alone, or one whole-flow spec per flow;
  - no test depends on time or load;
  - a slow or load-sensitive test is fixed by its design (a cheaper level, a split, fake time), never by its limit.
- **The database of a spec** is PostgreSQL: each test gets its own database, cloned from one migrated template, and drops it when it closes.
  Without `DATABASE_HOST` the Jest global setup starts a private cluster; CI runs a `postgres` service for `server-test` and `server-test-seeds`.
- **Whole-flow specs** boot the real application with the shipped defaults and assert the flow invariants after every tick.
- **The query budget spec** (`server/src/testing/query-budget.e2e.spec.ts`) proves the budget of every operation on a small and on a large database.
  It boots the app with every controller `ApiModule` declares, once on a small history and once on a history of 400 tasks, 100 days of figures and 50,000 visits with their agent calls.
  The large history also holds 50,000 documents, step events, commands, dependencies, waits, agent launches and decisions, each written by one set-based insert, so a scan of any of these tables shows.
  The operations come from the app itself: every GET route of its router, every watch of `LiveWatches`, the Overview push and every pass of `passRegister`, and an operation with no data entry in the spec fails it.
  Each operation runs on both databases: it sends the same statements on both, inside its budget, with no query sent twice or for each item, and it reads the same rows except the listed answers that list what grows.
  On the large database every SELECT is planned, and no table that grows is scanned: such a scan gets an index in a migration.
  The answers that list what the person opened (the table of the runs of a range, a backlog page, the finished runs) may read more rows on the large database, and the spec names each with its reason.
  A read of a range is planned with `IDX_runs_done_at` and `IDX_runs_created_at`, and neither a page, a live change nor a pass works the merged runs of all time out again: the medians of a range are worked out by the database, and a live change reads them again only when a run that counts in the range ended or was taken back.
  The statements that work the all-time medians and the units of a milestone out at a merge or a takeback are one operation, named in the exceptions of `query-budget.ts` with that reason.
  The whole read of the backlog facts counts no unit and reads the first start and the last merge of the settled tasks by `IDX_runs_settled_created` and `IDX_runs_settled_done`, one seek each, and the spec asserts both.
  On both databases the plan of each SELECT is also run, and the rows its scans visit, those they give and those their filter drops, are compared: `GET /overview`, `GET /backlog-figures`, the Overview push and the live backlog facts visit no more on the large database than on the small one.
  The large database holds the same active milestones as the small one and adds accepted milestones with many merged and many skipped tasks, so a read that goes over them shows.
  The reads of a range, which find the runs of that range by design, are left out of that comparison.
  The counts of the settled tasks are kept, so the Backlog page and the Overview read the same rows on both databases.
  A run that ends and a run that is taken back in an accepted milestone send the same statements as in an active one, and visit no more rows on the large database.
  The seed runs `VACUUM (ANALYZE)` at its end, as the server's database does on its own, so the plans the spec reads are the plans of a database that has run for a while.
  A second case stops a waiting run with a Backlog page, a run page and the Overview open, and counts the one status change it ends.
  The status change and everything it causes outside the answers of the open pages send at most 20 statements, and each page's answer stays within its own live budget, with no finding.
  The whole count is the same on both databases.
  A third case stops the same run with no page open, and counts every statement the stop and what it causes send, at most 20, the same on both databases.
- **Golden traces** record the exact behaviour of the main flows and change only when a task names that behaviour change.
- **CI** is one workflow with the same commands as the checks.
  A pull request into the default branch and a push to it run every job and every server and dashboard test in full, with the seeds.
  A pull request into another branch runs `dashboard-test`, `dashboard-browser` and `docker` only when it changes their files, and `server-test` and `server-test-seeds` only for the specs related to its changed `.ts` files under `server/`.
  It runs the whole server suite when it changes a file that is not a `.ts` file under `server/`, under `dashboard/` or in the `docs` list, and no server spec when it changes no such file.
  A job skipped this way reads green.
  Each pass of the server suite, `server-test` and each seed of `server-test-seeds`, runs as four jobs side by side, each with one fourth of jest's `--shard`, so the four parts run the whole suite between them under the same seed.
  Four parts are chosen for the time of the whole CI run, because about 20 jobs run at once and more server jobs queue.
  The parts of a pass are balanced by the measured times in `server/spec-times.json`, which the sequencer `server/jest.sequencer.js` reads to give each part files of about equal total time.
  To refresh the table, take each spec file's time from the `PASS` and `FAIL` lines and the slowest-files lists of the server job logs of CI, the median where a file has several.
  Scale every other entry by the median ratio of CI time to table time over the files both hold, so the table has one scale, and commit the file.
  The whole suite is not timed in a sandbox, whose speed is not the speed of CI.
  A spec file the table does not list counts as the median time of the table until the table is refreshed.
  A part is named `server-test part 1|2|3|4` or `server-test-seeds part 1|2|3|4 (<seed>)`, with only the seed in brackets.
  A failed CI job runs once more when a job whose name differs only in a bracketed part passed, and the parts of a pass run different tests, so the part stays outside the brackets.
  A failed part stops no other job, and each part keeps its own jest cache.
  The checks step runs only the dashboard's Playwright tests, through swarmloop's own browser check ([checks and the project environment](checks-and-the-project-environment.md)).
- **The dashboard's own browser test** (`*.browser.test.ts`, run by `npm run test:browser`) runs in the `dashboard-browser` job, against the renderer, built from `docker/renderer` and started in that job, attached over CDP.
  Vitest excludes it.
  A run's checks also run it, on the renderer of the run, as swarmloop's own browser check.
- **A release** tags a version, builds the images, runs a smoke test and publishes.
  The smoke test runs each architecture (amd64, arm64) on its own native runner, with no emulation.
- **The agent CLIs** are the newest ones at each build.
  CI and a release build the agent images with the newest Claude Code, Codex and Cursor CLI read at build, and a repository variable holds one back.
  `docker/sandbox/cli-launches.json` records every launch the runtimes build, and `cli-launches.spec.ts` keeps it equal to them.
  The CI docker job and the release smoke on each architecture run every launch in its image and fail on an argument the CLI does not know.

**How a test settles.**

Rule 23.
- A spec calls only `app.settled()`, or `backgroundWork.settled()` where there is no app, and no component has a door of its own, such as `idle()`, `settled()` or `whenIdle()`.
- Work that runs after a call is tracked by its owner through the register in `core/runtime`, so `app.settled()` waits for it.
- A restart drops the counted work of the process that died, and a simulated crash drops the counted work of the owner that ran the crashed step, so `app.settled()` does not wait for work a crash left.
- Every browser test calls `settledPage(page)` after each navigation or action, and before it reads or measures.
- `settledPage(page)` is the one settled-page rule in `contract/settled` that the capture also uses, as [checks and the project environment](checks-and-the-project-environment.md) describes.
- It checks that the page has no failed answer, no element marked `aria-busy`, every font face the page asked for loaded or failed, and the boxes of the page's landmarks equal over two animation frames.
- The app marks the body `aria-busy` while any read is in flight, from the live bridge, `api()` and the QueryClient, so a page with a read in flight is not settled.
- When the wait runs out, the error names the owners of the work left as `still running: <owners>`, and `app.settled()` gives up on a real timer that counts from the start of each test, just under the test timeout.
- The settled-page waits of a browser test count down to the test's own deadline, which the shared fixtures hand to `settledPage`, and end a margin before it, as the timer of `app.settled()` does.
- Each call's budget is the lesser of `BUSY_LIMIT_MS` and what is left of the test's time less that margin, however many calls the test makes, and the capture, which has no test deadline, keeps `BUSY_LIMIT_MS` for each call.
- Every read of the rule, the font-face read and the single check on a spent budget included, ends within what its budget leaves, and its line names what it found or that the page did not answer in time.
- The browser tests' worker start bounds each stage, from the attach to the window close, to what is left of its fixture's timer less a margin, and when a stage runs out the worker line is still written and names the stage that stalled.
- The lint rules that hold this fail a call of a component's door in a spec, a new `idle`, `settled` or `whenIdle` method in product code, and a `boundingBox` or `screenshot` call in a browser test with no `settledPage` before it in the same test.
- The wait rules of `eslint/eslint.spec-rules.mjs` keep sleeps and real timers out of specs, except the one in `test-app.ts`.
