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
- **Golden traces** record the exact behaviour of the main flows and change only when a task names that behaviour change.
- **CI** is one workflow with the same commands as the checks.
  A pull request into the default branch and a push to it run every job and every server and dashboard test in full, with the seeds.
  A pull request into another branch runs `dashboard-test` and `docker` only when it changes their files, and `server-test` and `server-test-seeds` only for the specs related to its changed `.ts` files under `server/`.
  It runs the whole server suite when it changes a file that is not a `.ts` file under `server/`, under `dashboard/` or in the `docs` list, and no server spec when it changes no such file.
  A job skipped this way reads green.
  Each pass of the server suite, `server-test` and each seed of `server-test-seeds`, runs as two jobs side by side, each with one half of jest's `--shard`, so the two halves run the whole suite between them under the same seed.
  A half is named `server-test part 1|2` or `server-test-seeds part 1|2 (<seed>)`, with only the seed in brackets.
  A failed CI job runs once more when a job whose name differs only in a bracketed part passed, and the two halves of a pass run different tests, so the half stays outside the brackets.
  A failed half stops no other job, and each half keeps its own jest cache.
  The checks step runs only the dashboard's Playwright tests, through swarmloop's own browser check ([checks and the project environment](checks-and-the-project-environment.md)).
- **The dashboard's own browser test** (`*.browser.test.ts`, run by `npm run test:browser`) runs in the `dashboard-test` job, against the renderer, built from `docker/renderer` and started in that job, attached over CDP.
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
