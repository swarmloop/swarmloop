# Tests, CI and releases

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.**
- **How a test is written** is defined once, in the Tests section of `AGENTS.md`:
  - each behavior is proven once, at the cheapest level: logic, a component alone, or one whole-flow spec per flow;
  - no test depends on time or load;
  - a slow or load-sensitive test is fixed by its design (a cheaper level, a split, fake time), never by its limit.
- **Whole-flow specs** boot the real application with the shipped defaults and assert the flow invariants after every tick.
- **Golden traces** record the exact behaviour of the main flows and change only when a task names that behaviour change.
- **CI** is one workflow with the same commands as the checks, and it alone runs the server and dashboard tests ([checks and the project environment](checks-and-the-project-environment.md)).
- **The dashboard's own browser test** (`*.browser.test.ts`, run by `npm run test:browser`) runs in the `dashboard-test` job, against the renderer, built from `docker/renderer` and started in that job, attached over CDP. Vitest excludes it. swarmloop's own `.swarmloop.json` gains no browser check.
- **A release** tags a version, builds the images, runs a smoke test and publishes. A release tag that is not a prerelease needs its `## [<version>]` section in `CHANGELOG.md`, and the release refuses it without one.
