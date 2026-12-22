# Recovery after a crash or restart

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.**
Rule 12.
- **Ownership.**
  Each run is owned by one server process: an instance id, the attempt and a claim on its step.
- **The reconciler.**
  At startup and every `RECONCILE_MS`, it looks at every run in flight and every command left accepted or executing.
  For each one it:
  - relaunches the step it cut, or waits for the agent that a dead process started;
  - finishes a rebase from its journal;
  - settles the command;
  - starts again a step whose agent a stopping signal ended (SIGTERM, SIGKILL or SIGHUP, which a restart or a stopped container sends), as a cut step does after a crash;
  - keeps a step ended by its own time limit at that limit, so it is not a cut step;
  - leaves a step whose agent crashed by another signal (SIGSEGV, SIGABRT) to fail as ended by that signal, which its planner holds.
- **The stall watch** finds a run that stopped moving with no reason.
  It tries the step again up to three times, then the planner that holds the run decides.
  A person gets the stall only as a pass-on.
- **A planned restart** pauses the server: running visits end, no new ones start, and the dashboard says so.
- **Server stalls**, when the main loop was blocked or the machine slept, are recorded.
