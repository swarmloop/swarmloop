# Commands and a person's actions

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.**
A person acts by:
- a message to a planner;
- an answer;
- Stop and Resume;
- confirmed dangerous actions: Replay of a step, Rebase, Skip, Remove.

A Skip ends the task's started run as skipped and closes each of its open questions, a planner's escalation among them, with the skip as the reason; no planner or person is asked them afterwards.
A Replay closes the run's open questions the same way, a planner's escalation and the lines its epic holds for it among them, with `started again from <step>` as the answer.
A Resume closes none.

**Stop and Resume.**
A Stop stops every run that a start has taken and that has not ended, whatever it waits on.
A run has ended when it is done, waits on its merge, has failed or is already stopped.
A step in flight is halted: its containers are stopped, the driver is awaited, and an unconfirmed stop leaves its cleanup document.
Interrupting a step for a Replay, Remove, Skip, an epic's Replay or a Resume has one end: the step's drive has left.
A Replay, a Remove, a Skip and a Resume of a leaving run wait for the drive to leave before they do their work.
While one of them waits, the run reads the reason of that wait.
Only a Stop stores a run as stopped.
An interrupt that comes while a Stop is still at work waits until that Stop has stored its end.
A run in any wait (an outside service, main, another task or its parts, a planner, a person) is released to `stopped` with who stopped it and its step kept, so no wake, CI answer, main reading or merged dependency starts it again.
A run that no start has taken yet (a planned backlog task, a part its epic has not launched) has nothing to stop and starts only through its owner's start.
Stop is not a rollback: commits, pushes and merge requests stay.
A Stop of an ended run changes nothing.
Only a Resume with a person's word starts a stopped run, and it continues the step it was in.
A pipeline step reads its CI again, but a Resume of a run whose last CI run failed starts that run's failed jobs again on the same commit, instead of reading the old result.
A wait for main or for a task waits again.

Each one is a command with an idempotency key that names its event (rule 11) and an expected revision.
The server says which actions each state allows.
A dangerous action asks through one confirm dialog.
A planner sends the same commands; the backlog planner's skip of a started task (`skipBacklogTask`) is the person's Skip.
The nearest planner holds a run that cannot go on and acts on it with one set of actions: resume, replay with an instruction, amend the plan (name a file, change an item), skip, answer, or a fix task.
A planner that cannot clear the stop passes it on with its reason, and only then does a person hold it (rule 24 of ARCHITECTURE.md).

**Answering.**
A route's command of a run that has not ended after 8 s is answered 202 as taken, with its id, its run's key, the run's revision and its state.
Every ended command sends a `command` event to its actor, whether it belongs to a run or to no run.
A page that took a command and missed its end reads the command once after a reconnect.
A planner and any other in-process caller still wait for the end of the command they sent.

A command ended is replayed for its idempotency key: sending the same event again gives the same result without running it again.
A command refused as already running (code `RUN_BUSY`) is the one exception: it is a wait and not an answer, so it releases its key and the same event sent again runs.
