# The server process, health and readiness

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.**
- **One process.**
  The API server drives runs and runs the reconciler, the scheduler, the merge watch and housekeeping.
- **The main loop does no heavy work.**
  Large file walks, metadata writes and deletions run off the main thread, and a lint rule keeps them there.
  A worker thread ticks every second, so a blocked main loop or a sleeping machine is recorded as a stall.
- **Health and readiness.** `/health` answers whether the server is up and paused. `/readiness` lists what the server needs and whether it has it: docker, volume mounts, a model credential for every role, and stalls in the last hour.
  The backlog pass is an item too: a warning while the pass fails, with since when, the error's first line and its id, and ok again after a pass that works.
  Each item links to where it is fixed.
  Readiness rebuilds its report every minute while a page watches it.
  A rebuild that finds nothing new keeps the report and its time and sends nothing.
  The panel counts the time since the result last changed ("unchanged for 2 h"), and "could not refresh, retrying" says that a read failed.
