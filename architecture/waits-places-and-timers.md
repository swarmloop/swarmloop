# Waits, places and timers

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.**
Rule 10.

- **What a run can wait on:**
  - a child run;
  - a planner's answer;
  - its planner, which holds a run that cannot go on;
  - a person, only for `SPEND_LIMIT`, a picture OK that the person approves, and a pass-on with the planner's reason;
  - its children: an epic that waits for a blocked part waits on its children, not on a person;
  - its merge;
  - a model provider's limit, until its reset;
  - a code host, CI start, docker, disk space or a person's connection, each until its next try;
  - the environment of its repository on main: a run that starts while that environment does not build, and whose plan changes no environment file, waits on the main wait (`WAITS_FOR_MAIN`), the same one a red main uses, with words naming the repository and the file.
    A backlog's wake rule is the main wake: it holds the run while a fixes-main task of the repository is not merged.
    Otherwise it tries main's environment build on a timer through the clock (every five minutes, one try per repository, run outside the scheduler pass so that a slow build holds nothing else, and read by the pass that follows), with the wait's words and record naming the next try, and when main's environment builds it sends the run one rebase.
    A merged fix and an ended registry or network outage wake the run the same way, with no resume by a planner or a person; a task that started before the fix task existed waits at its first agent start.
    A run outside a backlog is woken by its starter's Rebase, since that person is its planner;
  - a task its backlog task depends on: a started task whose `depends` changed (a person's or the backlog planner's change of its `depends` alone, adding or removing; the backlog pass reads the wait anew and sends the one Rebase when a dependency is taken off) is held when its run's current step ends, or at once when its run waits on a block that its planner or a person clears (not a question, a return, a stall or a limit), on the main wait (`WAITS_FOR_MAIN`) with the words a backlog task shows, `waiting for <task>`.
    A run that waits on a stop starts no step, so the backlog pass holds it, before the main wakes, by the same hold; an epic one of whose parts waits on a limit is not held.
    The one check before every hop (`StartGate.admit`) releases the run to waiting and no step starts, so it holds no place; the first hop of a person's Resume asks it too.
    The main wake keeps it held while the task is not settled and, once it is merged or skipped, sends it the one plain Rebase of the red-main wake.
    That Rebase is keyed by the wait (its `since`) and the heads, so a task that is skipped on unchanged heads still wakes the run.
    An epic that the epic's main move takes is not moved while its task waits for a task; once the task is settled, the epic's main move sends it one Rebase per wait (its `since` in the key), also on heads it already holds, so a skipped task wakes it too.
    An epic held while its parts were blocked records those parts for that wait.
    Once its task is settled, its main move first resumes the parts still blocked as a person's Resume does, then sends its Rebase.
    A part that blocks again is held by its epic's planner;
  - a free place;
  - a backlog task's turn: a planned run, a backlog task that has not started.
    It holds no place, no step, worktree or container runs for it, and the backlog scheduler is its one wake rule: it starts the run when its turn comes.
    The wake pass, the relaunch settle, the stall watch and the merge watch leave it alone.
- **A git command that reaches a code host** is tried again by the policy of the host's HTTP calls whenever git ends without the host's answer, whatever its text.
  When the tries are used up, the caller's light read of that repository through the code host decides: access refused (401, 403) or no repository (404) fails the step with the host's reason; anything else is the code host wait with its next try.
- **Each wait** is stored as one record: what it waits on, since when, and its next try.
  One rule wakes it.
- **The scheduler tick** runs the timed wakes.
  A wait that runs out is handed once to the planner that holds the run, with what was tried, and a person is asked only after a pass-on.
- **A place** is held only while there is work in flight (decision 4 of Part 4).
  Runs working at once on the whole server are bounded by one limit, `RUNS_PARALLEL` as an upper bound.
  When it is empty the limit is half of Docker's CPUs, at least 1, and 1 until Docker has answered; `PlaceKeeper.limit()` gives it and the run estimates read it there.
  A place is held by a run with a step going (`stepRuns`: `working`, or its agent start waits for a free place or the server's pause), a backlog task, a part of an epic and a run started by hand alike, and by a run whose start is accepted and not claimed yet.
  A run that a drive of this server holds keeps its place between its steps: while it waits with no reason or returned to implement, or is `failed` while the drive tries again.
  The place is free when the drive leaves, through the hand-out that the drive's end causes (`RunDrives.release`), with no timer and nothing stored.
  A run that nothing drives is counted by its row and its pending start alone, so it holds none when `failed`, and a restart leaves none held.
  The keys a drive holds (`RunDrives.keys`) are passed to the count, which stays one query.
  A backlog task's run, and the run of a part, is stored as queued for its turn when its start is sent, so it holds its place until its first step is claimed.
  A queued start ends only by its first claim or by going back to the wait the run had before, through the one writer `handBackStart` in `server/src/history/backlog/task-rows.ts`: the planned wait of a backlog task, and no reason for a part, which its epic's pass sends again.
  It goes back when the start command fails, when this process's start of the run ends without a claim (its drive resolves or rejects, or the start returns without a drive, never on the busy refusal, where another drive owns the run), and in the startup pass after a restart.
  Going back to the planned wait gives the place back.
  Its change of the wait reason reaches the hand-out, which counts the places again.
  A drive that ends without a claim and without a failure, and a task start the restart lost, wake the backlog scheduler's pass at once, which offers the task in the line again, with no timer.
  A start command that failed is tried again on the next tick of the backlog pass, with its reason as the wait note that pass writes.
  A drive that rejected or ended in a failed result, or a start that returned without a drive, goes back with no reason of its own and waits for the next tick of the backlog pass.
  A rejected drive shows its failure as the run's failed pass, not as its wait reason.
  A part that goes back holds no place, and a pass of its epic is not quiet while a running part has never started and no start of it is on its way, so the pass offers the part to the keeper like a ready part, and it is sent only when the keeper grants it a place, with the place words otherwise.
  When the start of a part ended without a failure, its epic is woken at once, with a key that names that end; after a failed start the epic's timer finds the part, because the part's row changed.
  A held start of a part is still sent again by its epic's next pass.
  A run with a wait of its own holds none, driven or not, and so does a run in its `pipeline` step, which waits for CI, or an epic whose implement is the server's split pass over its parts, also while that pass runs.
  An epic holds one like any run when its own agent works (a conflict, a fix, its review, its merge request).
  A `stopped` run holds none, and a `failed` run holds one only while a drive of this server tries it again.
  Every claim stores which runner works the claimed step (`agent` or `split`), so the count of held places is one query.
  A run that goes on from a wait is never held back by the count: one that comes back red from CI, gets an answer or is resumed starts at once, and only new starts wait until the count is under the limit.
- **The place keeper** (`PlaceKeeper`) is the one that hands the places out, for the backlog scheduler and the epics' passes alike, one hand-out at a time, so two passes that run together never give the same place twice.
  Its line holds only what is ready: the dependencies, the file chain and the state of main decide what is ready, and the keeper gives places to that and to nothing else.
  Inside a backlog the ready tasks and the ready parts stand in one line by the position of their task, the parts of a task in the order of its plan, and a task a person asked to run now first.
  So an epic that is first takes every free place it has ready parts for, and the next task gets what is left.
  Between backlogs the places go in turn, from the turn served last (`handPlaces`), and an epic outside a backlog is a turn of its own.
  A hand-out gives that limit less the places held (`heldPlaces`, one query) less the places kept, and it keeps a place for each entry it serves.
  That one query returns each run that holds a place with the id of the run it is a part of, so the keeper knows whose each held place is, and the estimates read the same holders from memory.
  A source that takes again keeps the places already kept for it, for the first of its entries, and the hand-out gives only the free places beyond them, so a place kept for a woken pass is the pass's own when it takes and no other turn can take it back.
  A hand-out reads the rows of the epics that stand in the line or hold kept places in one query: it drops those that are gone, stopped, failed or done, and keeps no place for an epic whose pass is not due (its pass runs, or it waits on a person), because a wake would not start its pass.
  Such an epic keeps its entries, and the hand-out that follows the end of its pass gives it a place again.
  A hand-out with an empty line, no kept place and no run change sends no query and writes nothing.
  The hand-out of a run change reads the held places once even when the line is empty, so that the holders the estimates read follow the runs that start and end.
  A kept place counts in that number only while it fits the limit, because a source that started its run and has not released the place yet already shows in the count.
  A hand-out follows the event that freed a place: a run change of its state, its current step or its wait reason (a step ended, a run went to CI, stopped or began to wait, a queued start went back to its planned wait), folded into the one hand-out that is queued, and never a timer.
  It runs as the registered pass `place hand-out`.
  A place kept for a source that is not the caller wakes that source: the backlog scheduler's pass, or the pass of the epic, through its own wake with a key that names the hand-out.
  A place kept for a woken pass stays kept until the pass starts the part or gives the place back, and it is dropped when its epic is gone, stopped, failed or done.
  Kept places live only in memory: a start in flight is counted by `heldPlaces` through its accepted start command, and at a restart the one startup read of the epics between passes (`resumeSubtaskParents`) wakes each of them once, with a key that names the server start, so its pass offers its parts again.
  A run that goes on is never held back: it does not ask the keeper.
- **An agent place** (`AGENTS_PARALLEL`) is an upper bound on the agent containers when it is set, and the memory and CPU room of the sandbox decides what starts (`architecture/sandbox-and-network.md`).
  Every agent container except the planner's takes one place while a number is set.
  A step that runs its agent beside the project's services takes it once, for the services and for every launch of the step's agent work.
  Setups wait in the same line as the agents, in the order they came, and no agent place holds them.
  A wait for the room says what is missing, and a wait for a set number keeps the place text.
  The planner's calls are a backlog planner turn and a reply or merge look of the run planner.
  They wait only for the server's pause, so a planner that directs the agents never waits behind them, and their memory counts in the room.
- **No task waits for a task that cannot move by itself.**
  In the file chain (rule 19 of Part 1) a started task whose run is `failed` or `stopped` counts as no earlier task: a task that shares a file with it does not wait for it, and it gains no edge.
  When that run goes on again it moves onto `main` as after any merge, and that move settles a conflict.
  A started task whose run is `working` or `waiting` still makes a task that shares its file wait.
