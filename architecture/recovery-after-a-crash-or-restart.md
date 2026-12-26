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
- **A queued start** is the run of a backlog task or of a part stored as queued for its turn, holding a place until its first claim.
  At startup the one recovery of the commands a stopped process left runs first.
  Then the reconciler hands back each start still queued that has no accepted or executing start command and no drive in this process, found with one indexed query: a backlog task to its planned wait, a part to the wait it had, which its epic's pass sends again.
  It then wakes the backlog scheduler's pass when a task went back, so the tasks are offered again at once.
  The startup read of the epics between passes comes after it, and wakes each of those epics once, so the pass of an epic finds a part that went back.
  An accepted start that recover sends again keeps its place through its command and ends by its claim or by the end of its drive.
- **The stall watch** finds a run that stopped moving with no reason.
  It tries the step again up to three times, then the planner that holds the run decides.
  A person gets the stall only as a pass-on.
- **A planned restart** pauses the server: running visits end, no new ones start, and the dashboard says so.
- **Server stalls**, when the main loop was blocked or the machine slept, are recorded.
