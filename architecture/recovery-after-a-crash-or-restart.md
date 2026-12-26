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
- **A queued backlog start** is a task's run stored as queued for its turn, holding a place until its first claim.
  At startup the reconciler first settles the commands a stopped process left.
  Then it hands back to its planned wait each backlog start still queued that has no accepted or executing start command and no drive in this process, found with one indexed query.
  It then wakes the backlog scheduler's pass, so the tasks are offered again at once.
  An accepted start that recover sends again keeps its place through its command and ends by its claim or by the end of its drive.
- **The stall watch** finds a run that stopped moving with no reason.
  It tries the step again up to three times, then the planner that holds the run decides.
  A person gets the stall only as a pass-on.
- **A planned restart** pauses the server: running visits end, no new ones start, and the dashboard says so.
- **Server stalls**, when the main loop was blocked or the machine slept, are recorded.
