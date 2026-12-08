# Commands and a person's actions

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.** A person acts by:
- a message to a planner;
- an answer;
- Stop and Resume;
- confirmed dangerous actions: Replay of a step, Rebase, Skip, Remove.

A Skip ends the task's started run as skipped and closes each of its open questions, a planner's escalation among them, with the skip as the reason; no planner or person is asked them afterwards.

Each one is a command with an idempotency key that names its event (rule 11) and an expected revision. The server says which actions each state allows. A dangerous action asks through one confirm dialog. A planner sends the same commands; the backlog planner's skip of a started task (`skipBacklogTask`) is the person's Skip.

A command ended is replayed for its idempotency key: sending the same event again gives the same result without running it again. A command refused as already running (code `RUN_BUSY`) is the one exception: it is a wait and not an answer, so it releases its key and the same event sent again runs.
