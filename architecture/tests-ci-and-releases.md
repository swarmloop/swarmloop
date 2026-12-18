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
- **CI** is one workflow with the same commands as the checks, and it runs every server and dashboard test in full; the checks step runs only the dashboard's Playwright tests, through swarmloop's own browser check ([checks and the project environment](checks-and-the-project-environment.md)).
- **The dashboard's own browser test** (`*.browser.test.ts`, run by `npm run test:browser`) runs in the `dashboard-test` job, against the renderer, built from `docker/renderer` and started in that job, attached over CDP.
  Vitest excludes it.
  A run's checks also run it, on the renderer of the run, as swarmloop's own browser check.
- **A release** tags a version, builds the images, runs a smoke test and publishes.
  The smoke test runs each architecture (amd64, arm64) on its own native runner, with no emulation.
