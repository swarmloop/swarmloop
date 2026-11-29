# The server process, health and readiness

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.**
- **Two processes.** The API server drives runs and alone runs the reconciler, the scheduler, the merge watch and housekeeping. A CLI process drives only its own run.
- **The main loop does no heavy work.** Large file walks, git metadata copies and deletions run off the main thread, and a lint rule keeps them there. A worker thread ticks every second, so a blocked main loop or a sleeping machine is recorded as a stall.
- **Health and readiness.** `/health` answers whether the server is up and paused. `/readiness` lists what the server needs and whether it has it: docker, volume mounts, a model credential for every role, and stalls in the last hour. Each item links to where it is fixed.
