# Recovery after a crash or restart

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.**
Rule 12.

- **Ownership.**
  Each run is owned by one server process: an instance id, the attempt and a claim on its step.
- **The reconciler.**
  At startup and every `RECONCILE_MS`, it looks at every run in flight and every command left accepted or executing.
  For each one it:
  - ends every container a stopped server left, of an agent, a check or a setup alike, even when the result of its attempt was stored;
  - settles the cut visit from what the log holds for it, and relaunches the step at once, in its stored chat when it has an agent;
  - finishes a rebase from its journal;
  - runs again a command a stopped server left executing when it is a Stop, a Remove, a Rebase, a Replay, a Skip or a Resume, each under its own command id;
  - settles a Replay, a Skip or a Resume that a Stop of its run was created after as failed with `overtaken by a Stop`, so it runs no more and the run stays stopped;
  - settles any other command as before, failed with `server restarted`, or confirmed when its run is done;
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
- **A planned restart** is a stop signal (SIGTERM or SIGINT).
  The first thing the closing server does, before anything else closes, is to mark the runs it owns as left, with one indexed update.
  It takes none of them up after that: no claim, no pass of the reconciler and no next step of a drive.
  The next server stores the cut visits of those runs as interrupted, with `process died` as the reason, so they count neither toward `MAX_LAUNCHES` nor as a failed launch of the driver.
  The mark goes when the run is claimed again.
  A server that died without a signal, or before it stored the mark, leaves its visits failed, and they count as before.
- **The server's pause** pauses the server: running visits end, no new ones start, and the dashboard says so.
- **Server stalls**, when the main loop was blocked or the machine slept, are recorded.
