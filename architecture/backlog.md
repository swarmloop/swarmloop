# Backlog

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.**
- **What a backlog holds:**
  - repositories, each with its access: written, or read only;
  - milestones: at most one active, the others queued behind it in order, accepted by the planner alone through one accept action that refuses while work is left;
  - tasks with a brief, `depends`, a milestone and a state; a task is one run (below);
  - decisions;
  - items (ideas outside milestones);
  - events.
- **Each tick, the scheduler:**
  1. merges the done tasks ([merge](merge.md)), then observes the events for the planner, then sends the checks reports (below);
  2. starts the ready ones: their dependencies have merged, their files are named, and the place keeper gives them a place.
     A ready task gets it in one line with the parts of its backlog's epics, as [waits, places and timers](waits-places-and-timers.md) says.
     A task starts whatever the CI of the `main` of the repositories it touches reads (green, running, red or unreadable): the start never waits for main's CI.
     While a fixes-main task of a repository is not merged, every other task of that repository waits for it (a red main or a broken environment), and the fix task itself starts on its red main.
  When the fix task's run starts, the server writes the whole log of main's failed job into the run's files as `main-failed-job.txt`, beside the task's own files, so the run reads it under `/work/brief/attachments`; a main with no failed workflow job, or one whose read fails, gives no file, and the start never waits for that read.
  The check commands of a run that fixes main go first in the check line.
  When the run of a task that tunes the checks starts, the server writes more files of its own into the run's files.
  `ci-last-job.txt` holds the whole log of the CI job that ends last, a green one included, read through the code host.
  `costliest-check.txt` holds the whole output of the check that costs most, read from the run log of the run that owns it.
  Those two come from the newest stored checks report of the repository, and a repository with no stored report gets neither.
  `flaky-<record id>-<test>.txt` holds the newest failed log of each flaky test of the repository recorded since the last merged tuning task started, up to this start, one file for each, also when no report is stored.
  All are written redacted, and a read that fails or finds nothing is logged, gives no file and never holds the start.
     A task the owner runs now starts once its dependencies have merged and a place is free, also with a fix task unmerged.
     It stands first in that line.
     The start still reads each main, to record its state on the run (`main_at_start`); the code host reports no CI for a project, or its CI never ran on its default branch, as a main with no CI, which a merge accepts as green (that reading is logged once per repository and state change, never an error of the call; a host that cannot say whether the project has CI is the outage wait that names the repository and the access the token lacks).
     A repository whose environment does not build on main is told once to the planner as an `environment-broken` event (per repository and content id, from a run that waits on it, with the file and the build's output); the planner adds the fixes-main task first, which starts as on a red main and works without the base's image, and every other task of the repository waits on the same main wait.
     A task that started before the fix task exists waits at its first agent start.
     Places go to the backlogs in turn, through the keeper.
     The keeper wakes the scheduler's pass when it kept a place for its backlog, and a wake that comes while a pass runs makes one more pass after it;
  3. says what every waiting task waits for.
- **A task is one run, from its add.**
  Adding a task inserts its run in the same transaction as the add: a row of `runs` with the task's fields (`backlog_id`, `milestone_id`, `position`, `files`, `proof`, the slug as `task_id`, the title as `title`, the description as `prompt`), its flow noted as a New run notes it, and the key `<slug>-<base 36 of now>` (`--2` and on when a run holds it).
  A backlog holds one task of each id: a unique index on `backlog_id` and `task_id` of the runs that are tasks refuses a second add of one id, however the two adds race.
  There is no second row when the task starts and no second key.
  Until it starts the run is planned: `waiting`, step `requirements`, reason `NOT_STARTED` on `backlog`, with no step, worktree, container or spend, and it holds no agent place and no run place (`RUNS_PARALLEL` counts the places held, see [waits, places and timers](waits-places-and-timers.md)).
  The scheduler's third step writes what the task waits for (its files, its dependencies, the fix of main, a free place) as the message of that reason. `BacklogTaskRecord` (`history/backlog/task-rows.ts`) is the one mapping between a run row and a task: its status is the settled one the run keeps in `task_status` (`merged` or `skipped`), else `waiting` while planned, else the status its run's state gives; its note is the planned reason's message while planned, else `task_note`; its revision is `task_revision`, which only a person's or the planner's change moves.
  What a task depends on is rows of `run_dependencies` (through `dependencyLinks`).
- **Starting a task** starts that same run: the scheduler gives the port the task's key, its title and the owner of its files, and the API starts the row through the same start command a New run uses, without opening a session or a row.
  Before the run leaves its wait the start asks for the credentials of the owner's agents, as a New run does, so a missing one keeps the task planned and the next tick tries again.
  A run that has a title keeps it, and research titles only a run that has none.
  The start records each repository's main state on the run (`main_at_start`), which the run page shows.
  The run's own time starts here, not at the add: its `created_at` is the start, so the days a task waited planned are no run time in a task's elapsed time, the stats or the estimates.
  A start that fails leaves the run planned, with a note that says why and that the next tick tries again; a start that arrived is not repeated, because the run has left its wait.
  The start takes the run out of its planned wait first, then copies the task's files into it and submits the start command; a copy or a submit that fails puts the run back to planned.
  The run goes on from `requirements`.
- **Files and attachments of a task.**
  A task's attachments are held under the key in `attachments_owner`, which is never a run's key: `backlog.<id>.task.<uuid>` for a new task, `backlog-task-<old id>` for a task the migration brought over.
  The start copies the files that are present into the run, after it took the run out of its planned wait, when that owner differs from the run's key, and keeps `attachments_owner`; a start that a pause refused copies nothing.
  The Backlog page serves a task's files from its owner.
  Deleting the task, or its run, removes them, and nothing else does.
- **The main wake.**
  A run, or an epic one of whose parts is held, because its red is main's red goes on, with the plain rebase onto main, as soon as the task that fixes that main is merged, without waiting for main's CI.
  A main that cannot be read holds the wake, with the outage's next try in the words, because the rebase needs main's head.
  The planner holds the run by adding the fix task to the started task's `depends` with a `changeTask` in the same turn as its answer (for a part, to its epic's task).
  If main's CI is red again afterwards, the planner's answer holds the run again the same way.
  A merge still waits for a green main, or one with no CI ([merge](merge.md)).
- **An outage on main's CI is a wait, not a red main.**
  A main whose CI failed only because its jobs did not run the project's own steps (a job that failed before any of them ran, because the code host or the network could not be reached, a job that never ran, or one that timed out) is not red.
  The one outage rule of `steps/shared/ci-outage` decides it, the same rule that a run's CI step uses for infra.
  The main reads as a wait that names its next try, and its failed jobs are re-run on the same commit through `CodeHost.rerunFailedJobs`, after the pauses of a run's CI step, keyed by the commit and the failed jobs.
  The main becomes a red main, and the planner gets the `main-red` event with what was tried, only when the last re-run fails the same way.
  A job that failed in a step of the project reads red at once, as before, and sends `main-red` with its fix task.
  A main reading is kept for a head only when it is green or has no CI.
  A pending or red main is read again on each backlog pass, so a re-run that passes on the same commit is seen within one pass.
  For a backlog that is not paused, a pass reads the mains of its open tasks, of the merged tasks of its active milestone and of the repositories whose newest main event is `main-red`.
  A green after a red is told in the first pass that sees it, with or without an open task.
- **A pass reads its state once.**
  A pass reads its state at its start, one statement for each kind of fact for all backlogs: the backlogs, their tasks with their dependencies (the tasks not merged or skipped, the closed ones of a milestone that is not accepted, and any task they depend on; the tasks of an accepted milestone are no part of the read), the runs of the tasks that are not settled, their parts, the milestones, and the latest documents the pass looks at.
  Every sub-pass takes them from that state, and a task a sub-pass saves goes into the state, so no sub-pass reads tasks, runs, milestones or dependencies again.
  The whole row of a run that a sub-pass acts on is read only for the runs that need it, in one statement for all of them in a pass (the merge, the epic main moves and the main wake).
  The main wake reads, once before its first wake, the rows of the runs it may wake, their environment builds and their last tries of a rebase, each in one statement for all of them.
  The epic main moves read which epics the main move takes with one statement for the documents of all of them.
  The rare epic whose routing needs the settle time of its parts has its parts and the versions of its task list read once each for all such epics, so the pass sends up to two more reads for them.
  The main wake takes the answer for an epic from the epic main moves of the same state, and reads it again only for the epics the moves did not look at or after a re-read of the state.
  The questions a waiting run holds are read once for all the waiting runs the pass looks at.
  What decides a merge, a main move or a wake is still read fresh right before the action.
  The notes the scheduler writes for the tasks of a backlog are written in one transaction, each as one conditional update of the run row the pass holds.
  An update changes only the note, and only while the row is still as the pass read it, with its revision, its task status and the columns that carry the note.
  The live change of a note takes the backlog's name and the milestone's number from the pass state, so a note reads nothing.
  A start that did not arrive reads its task once, as the start left it, before it writes its failure note.
  The start refuses, inside its own transaction, a run whose task was skipped or merged since, whose revision is not the one the pass read, or that has ended.
  After the merges and the moves the pass reads again only the backlogs they changed, and nothing when none changed; the main wake and the scheduler's own say and start take their state from that read.
  The other reads of a pass (the plan chats, the latest visits, the newest main events and which event keys are stored) are one statement for each kind for all backlogs.
  What a pass reads costs what changed, never what is stored: it sends the same statements whatever the number of open or settled tasks.
  A merge and an epic's main move name the repository they change with `noteChanged`, so the budget of the pass counts it.
  The checks report pass notes each repository it looks at and each report it sends in the same way, so the budget of the pass counts them.
- **A paused backlog starts nothing and changes nothing.**
  A pass skips a backlog it read as paused.
  A backlog it read as open can be paused while the pass works, so every acting sub-pass (a task's merge, an epic's main move, a wake of a main wait, a hold of a person's block) reads the flag again right before its first change to that backlog and stops that backlog's work when it is paused.
  A wake of a main wait reads it before it starts a try of main or takes a finished result, so a backlog paused since the pass read it starts no build.
  The scheduler reads it once for a backlog, right before it writes what the tasks wait for and starts them, and reads no flag for a backlog with nothing to say or start.
  The start reads the flag in the transaction that takes the run out of its planned wait (`RunRepository.changeUnlessBacklogPaused`), so a pause that landed before that write is always seen: the run stays planned, the note says nothing about a failure, no place is taken and nothing is submitted, and the first pass after the unpause starts the task.
- **Remove.**
  Removing the run of a task from the run list removes the task: its run row, its dependency rows (both ways) and its flow go, as for any run.
  Delete and skip below are the task's own paths and stay.
- **Delete and skip.**
  Deleting a task that has not started deletes its run row with its dependency rows and its flow; a started task is refused (skip it).
  Skipping a task that has not started ends its run `done` with the reason `SKIPPED` through the one skip path, with nothing to stop; a started run is stopped first.
  A task delete and a task claim take several tasks in one batch (`deleteTasks`, `claimTasks`): a statement for all of them, so the queries of a delete do not grow with the number of tasks.
  A claim of several tasks moves all of them, or none when one changed since it was read.
- **The old table.**
  The migration `backlog-tasks-into-runs` copies every row of `backlog_tasks` into `runs`: a task with a run fills that run's backlog fields, one without becomes a planned run (a done run when it is merged or skipped).
  No code reads or writes `backlog_tasks` after it.
  The table was kept for one release so that a rollback found it, and the migration `1801100000000-drop-backlog-tasks-and-run-split` now drops it.
- **A flaky check** never stops a run.
  A finding comes from two places: a local check that failed and then passed on the same code, and a CI job that failed and then passed on its one re-run on the same commit.
  The flaky recorder records each finding in the `flaky_tests` of the run, shows it on the run and in its merge request, and sends no event.
  Each finding stores the repository folder it is for (`flaky_tests.repository`, indexed with its time), which the checks step and the CI pass both fill.
  A finding reaches the planner only in the checks report of its repository, as a flaky line.
  A flaky check whose run went on adds no task of its own: every flaky test the report lists is fixed by the one tuning task.
  The tuning run gets the newest failed log of each flaky test of its repository recorded since the last merged tuning task started, up to its start, also when no report is stored.
  A check that stops a run is a run that cannot go on.
  A task added with `tunesChecks` names one of its repositories and, with no milestone, goes first in the active milestone as a `fixesMain` task does, so it starts by the scheduler's rules and not when its owner starts it.
  A task with `tunesChecks` holds no other task, since the main wait reads `fixesMain` alone.
  A second task with `tunesChecks` for the same repository is refused while one is open.
  Every other new task still starts only when its owner starts it.
  A run with no backlog only shows the finding.
- **The checks report.**
  Each repository of a backlog that has runs of its own gets reports over the runs their triggers count, and each report says how many runs it covers.
  A finished run of a repository is a done run of the backlog, a task's run or a part of it, that publishes the repository and has check or CI rows of it.
  A report is computed once, for the key of the event that asks for it, stored with that event (`checks_reports`, one row per backlog and key), and never computed on a read.
  Its figures are the median minutes a run spends in checks and in CI, then a line for each check command and for each CI job, ordered by the time each costs (its own time, its wait and its returns).
  A check line holds how often it ran, its median and longest minutes, the minutes it waited for a place, the median cores its runs held (a browser check's browser too) and the cores it used, the returns it caused and its passes after a failure on the same files.
  A job line holds its median and longest minutes, how much of them its set-up steps took and how much its own commands, its wait for a runner, the returns it caused with the step that failed and its passes on a re-run of the same commit.
  The report names the job that ends last, because that job alone sets how long CI takes, and the check that costs most.
  It lists each flaky test or job of its repository recorded since the newest merged tuning task was started (every one while none merged), with how often it was recorded and in which runs, and no such line when there is none.
  These lines come from one indexed read of `flaky_tests` by repository and time and do not depend on the runs of the report, so a test recorded while a tuning task is open is listed by the first report after that task merges, and one recorded before the task started is not.
  Summed times read as minutes a run, and each count names the runs it was counted in, for this report and for the one before it.
  A report stored before the lines existed reads as having none.
  It carries the same figures of the report before it and the tuning task merged between the two.
  The scheduler's tick sends it as one `checks-report` event, after it observes the events (`ChecksReportPass`).
  A run that finishes is added to the pass's list of runs it has not looked at (`checks_pending_runs`) in the same write that records its end.
  Only a run of a backlog, its own or a part of one, is added, and removing a run removes its row.
  The pass looks only at the pairs with a run on that list that publishes the repository, found by one query for all backlogs, and after its triggers and their events it saves the newest run it looked at in `checks_baselines`.
  Whether a run publishes a repository is read from its delivery list with the one rule for it (`deliveryOf` and `toPublish`), and a run that only reads the repository is no finished run of it for the report.
  Only after every looked-at pair is saved the pass takes the runs it handled off the list, so a pass that failed on a pair sees that pair again.
  One look reads the pair's newest 100 finished runs in one query, and the delivery lists of those the pass does not hold yet in one more, whatever the number of older finished runs.
  The one rule picks the runs among them that publish the repository, and the newest 40 of those are held only to count: a report covers at most 20 of them, so a look never reads further back.
  When fewer than 40 of the newest 100 publish the repository, the runs found are the ones counted from.
  A report covers only what its trigger takes: the new runs it was counted by, at most 20, for a count report, and the last 20 for the slower one.
  The pair's newest stored report and its last merged tuning task are read once each.
  A look reads its kinds of facts once each: the delivery lists, the baseline, the open tuning task and the finished runs.
  A report also reads the last report, the last tuning merge, six kinds of rows of the runs of the report and the flaky tests recorded since the last tuning start.
  That is more than the 2 a change adds, so the budget of the backlog pass adds 8 for each repository looked at and 30 for each report sent.
  While a repository has 20 or fewer finished runs, a report comes after every 5 new ones.
  After that it comes when 20 new runs finished, or when 24 hours passed and at least 5 did.
  New runs and the 24 hours are counted from the later of the last stored report and the merge of the last tuning task.
  It is looked at when a run finishes, with no timer.
  Such a report covers exactly the new runs it was counted by, at most 20.
  The slower report covers the last 20 runs, which are the ones it compared.
  Two runs that finish between two passes never skip a count, and a merged tuning task starts the count again.
  The event of a count report is recorded under the key `checks-report:<repository>:runs:<key of the newest finished run>`.
  A pass sends at most one report for a repository, the slower one first.
  When the newest stored report has no event, because the pass failed after it stored the report, the next pass records the event again under the same key.
  The slower trigger starts from 20 finished runs: when the newest finished run is not the one the baseline took in, the median of checks and CI minutes over the last 20 is compared with the lowest median since the last tuning task of the repository merged (`checks_baselines`).
  At twice that median or more, one event is recorded under the key `checks-report:<repository>:slower:<key of the newest finished run>`, and no second one is sent while the baseline keeps that key.
  A merged tuning task resets the baseline, so the next slowdown is measured from its own figures.
  The event is recorded before the baseline is saved, so a pass that fails tries again under the same key and repeats nothing.
  No report is sent while a task with `tunesChecks` for the repository is open, for a repository with fewer than 5 finished runs, for a repository the backlog only reads (a run that does not publish it, and a run of another backlog, is no finished run of it for this backlog) or while the backlog is paused.
  The planner gets the head of the report in the event's facts, with how many lines are left out, and the whole report as `<repository>-checks-report.md` in the turn's files.
  A report with a flaky line always gives one tuning task, which names every flaky test of the report whatever time it costs, and no task for each flaky test.
- **Files.**
  A task names every file it changes and the backlog chains it by them, except a doc file of its own repository, which ties no tasks (rule 19): the chain reads one docs list per repository of the backlog at each run, so edges that doc files alone made go at the next run; every add, change and move of a task, every run of a milestone or of the backlog and every growth of an epic's files runs `chainBacklog` (`pipeline/backlog/scheduling/file-chain.ts`) over every task that is not settled, through the epic's `sharedFileEdges`.
  A task that fixes main gains no chain edge and counts as started in the chain, so it starts on its red main beside the started tasks it shares files with, which rebase onto it after it merges; a dependency a person or the planner wrote stays.
  Two entries overlap when they are equal or one is a folder above the other (`filesOverlap`, with or without a trailing slash).
  An entry is compared with its repository as rule 19 says, so tasks of different repositories run side by side unless `depends` orders them.
  The edges the chain makes are marked `chained` in `run_dependencies` and are the chain's, apart from the dependencies a person or the planner wrote: each run drops the chain edges of the tasks that have not started and makes them again from the current order.
  No edge writes a decisions line.
  A task whose chain edges were remade is written only when unchanged since it was read, and keeps its revision (the `BacklogTaskRecord` rule).
  At server start every backlog that is not being deleted, paused ones included, is chained once by `TaskMoves.onApplicationBootstrap` before the scheduler's first pass, so the edges an older rule made go and a task that waited only for one starts on that pass; a backlog that fails is logged with its name and the reason while the others go on, and its next change or the next start chains it.
  An epic's task names the files of its brief and every file its parts name: the backlog scheduler's pass (`EpicFiles`) adds the files of the parts when the epic splits or its plan changes them.
  An epic task whose files grow is written only when unchanged since it was read, and keeps its revision.
  A task that may start and names no file does not start: its note says it waits for its files, and one `tasks-need-files` event asks the planner to name them for every such task of the turn.
- **A repository with no architecture map** gets its map first.
  The backlog planner adds the map task as a task of its own, before every task of that repository except its environment task.
  For a new repository the map task depends on the environment task and writes `ARCHITECTURE.md` from the requirements, before the base and the sample module.
  For an existing repository the map task writes `ARCHITECTURE.md` from the code as it stands, and names at each mechanism every place that does its job today, its owner first.
  A read-only repository gets no map task.
- **A brief.**
  Before a planner adds a task or changes its brief, it compares the brief with the project's `AGENTS.md` and `ARCHITECTURE.md`, as `A new task or a plan change` of the planner core says.
- **A merged task** is read by its planner against its brief and the milestone's goal.
  The task-merged facts carry the report, the review's per-id statuses, the marks and the commit note, and no reviewer notes.
  The planner adds a task only by the cases of the backlog skill's `When a task is added`: a red main, an environment on main that does not build, a run that cannot go on for a cause no task fixes, a merged task that missed what its brief or the milestone's goal asked, a part of the goal no task covers, and a point of the person's messages for a ready milestone that no merged task carries out, no waiting task or backlog item holds and the person did not drop.
  A milestone's work is done when it has a task and every task is merged or skipped (`milestoneWorkDone`, one rule for the server and the dashboard); a milestone with no task is not done.
  The pass that sees the active milestone's work done, and the mains of its merged tasks green or with no CI, raises `milestone-ready` for the planner in the same pass, before the planner wakes.
  The event is raised once for each time the work becomes done: its key is `milestone-ready:<number>:<mark>`, where the mark of the milestone (`work_mark`) names the last time a task joined it (the run of the task and the time), written by the one task writer when a task is added to the milestone or moved into it.
  Tasks added since the last event, whether they were then merged, skipped, deleted or moved away, give the next pass a new key, so the planner is told again.
  The mark is no counter and a save that keeps a task's milestone writes none.
  The planner checks the person's messages before it accepts; the event names the file that holds them (see the process file of the planners).
  A paused backlog or a main that is red or pending raises no event, so the way past them is a message to the planner, which may accept a milestone whose work is done.
  A pending or unreadable main leaves it for a later pass; a red one is told as `main-red`, so its fix joins the milestone that is still active.
  A repository a merged task names that the backlog does not hold has no main the pass reads, so it does not hold the milestone.
  A task counts as done with its merge, not with main's CI, and the accept action does not check main or a pause.
- **One active milestone.**
  A milestone is made queued, behind the last one, by the owner's `POST /backlogs/:name/milestones` or the planner's `addMilestone` (`BacklogActions.addMilestone`), and no action makes one active or starts it by hand.
  One function says which milestone is active (`keepOneActiveMilestone`, `scheduling/rules.ts`): a milestone is active only while it has a task, of any status.
  An active milestone with no task goes back to the queue, first in it.
  With none active, the first queued milestone in queue order that has a task becomes active, and the others stay linked behind it in order.
  A milestone with no task waits in its place and holds none behind it.
  Of several active milestones with a task the lowest-numbered stays and each later one queues behind the chain so far, followed by its own chain.
  The scheduler's pass applies the function to the milestones and tasks it already holds, paused or not, and writes only the rows that change, so a task added, moved or deleted by anyone needs no code of its own.
  Accept and the delete of a milestone apply it in their own write, so the next milestone with a task starts in the same write that ends the one before it.
  With an empty queue nothing starts, whatever the backlog items hold.
  A task write that makes the active or a queued milestone need an unfinished task of a milestone that is not active or queued before it is refused and writes nothing.
  A need is a written `depends` on an unfinished task of another milestone, not a chain edge.
  The needed milestone must be active, or queued before the one that needs it; the refusal names both and says the needing one cannot come before the needed one in the queue (`checkMilestoneOrder`, `scheduling/rules.ts`).
  A task write checks the active and every queued milestone, against the tasks as read before it, with the tasks as they will be after it (`TaskMoves.checkQueueOrder`): it refuses only a break the write makes, names both milestones, and writes nothing, and a break already stored between a pair of milestones stays as it is.
  `do not run this yet` has one place, the backlog items: a task with no milestone starts only by Run now.
- **Delete a milestone.**
  `DELETE /backlogs/:name/milestones/:number` is the owner's, and the planner takes the same action as `deleteMilestone`, only when the person asked for it in the chat.
  It takes a queued or the active milestone when none of its tasks has started; an accepted one is refused with a sentence that says so.
  It is refused, with nothing deleted, when one of the milestone's tasks has started or a task outside the milestone declares a dependency on one of them (`milestoneDeleteRefusal`), because it would wait for good; a chain edge does not hold it, because the chain is made again in the same write.
  One transaction claims the milestone's tasks in one write (so a task that changed since it was read refuses the delete as it refuses a task delete), deletes them as a batch, deletes the milestone, applies the one function for the active milestone to the others, so the next one with a task starts when the active one was deleted, and makes the file chain again.
  It records a `delete milestone` action with the milestone and its tasks, removes the attachments of the tasks after the commit, and reaches every open page as the change of that transaction: the milestone's number leaves the order of the items part, and its tasks are removed.
  A milestone number is never given again: `backlogs.last_milestone_number` holds the highest number the backlog gave, and a new milestone takes one above it (or above the highest milestone it holds, when that is more) in one statement, so an old chat message that named the deleted milestone names no other one.
- **Delete a backlog.**
  `DELETE /backlogs/:name` is the owner's only (`BacklogActions.deleteBacklog`), and the dashboard asks for it through the confirm dialog, as a dangerous action.
  The delete writes nothing to the code host or to git: it removes only what swarmloop keeps on this machine.
  The mark (`backlogs.deleting`) is written at once: the backlog leaves every list, lookup and open check, and its name stays taken until it is gone, so a new backlog under it is refused as still being deleted.
  The planner halts with the mark: a turn under way is stopped, and no turn starts for the backlog again.
  Each pass sees the mark and resumes the removal, which runs until its last row is gone: it stops every top-level run that runs or waits (an epic's stop reaches its parts), removes each top-level run with its parts and closes no merge request, removes the folders of the planner's turns, its chat and its messages, and then purges the rows and figures in one transaction.
  The purge refuses while a run row of the backlog remains, so the next pass tries the removal again from what is left.
  The purge takes the planner's cost out of the totals of `all`, and removes the figures of the backlog's own totals, so the other backlogs keep theirs.
  The mark and the purge each send the list the removal, so an open page drops the backlog's entry at once, and a page at the address of a backlog the list does not hold goes to the default backlog.
- **Order by position.**
  Tasks start in their stored `position` order within the start rules (files named, the file chain, one active milestone): position decides only among tasks the dependencies and the rules already allow, and never starts a task before them.
  A change of a task with a `position` (`PATCH /backlogs/:name/tasks/:slug`) puts it at that 0-based place of its group (its milestone, or the items with none), renumbers the group in one write, and runs the file chain again.
  The moved task goes through the revision check of every change and its revision moves by one.
  The tasks the move renumbers are written only when unchanged since they were read, and keep their revisions.
  Because a remake keeps the revision, every change and every remake also checks, once it holds the task, that the task's place, chain edges and files are still as it read them, and is refused with the task as it is now when they are not.
  A drop above a task it depends on, or of a dependency below its dependent, is refused with a 409 only when a person or the planner wrote that dependency and neither task has started: `f121 waits for f95: it stays below it`.
  A chain edge and a started task hold no move, in either direction: the chain is made again from the new order.
  Two may set the order, and by the same change: a person, by dragging the task on the board, and the backlog planner, by a `changeTask` with a `position`; the revision check, the file chain run and the 409 are the same for both.
  The planner places a task it adds by a `changeTask` after the `addTasks` of the same answer, at revision 0; a started task takes no move.
- **The dashboard** shows no button that accepts a milestone (the planner does, through the one accept action), lists the milestones in the left panel newest first, and counts a skipped task as done in every progress.
- **When `main` moves,** an epic takes a green head that carries a merged fix of main its worktree lacks, also while its parts run ([epics](epics.md)); any other head waits for its merge.
- **Another running task** is rebased only when the host reads its request as behind or conflicting or refuses its merge as a conflict.
- **Decisions.**
  A decision is a line that later work must follow; the planner core says when one is recorded.
  No chain edge, merge or answer to a run writes one by itself.
  A line holds until another line replaces it or `endDecision` ends it, and a line of a milestone also ends when that milestone is accepted or deleted.
  Ending a line deletes nothing: it keeps its text and why it ended.
  Each line says who said it, the person or the planner.
  A line with no speaker is an old line: it is not in the list and stays open until `endDecision` ends it or another line replaces it; recording its text again does not close it.
- **Writes.**
  The planner ([planners and the conversation](planners-and-the-conversation.md)) and the person write through one writer (`backlog-actions`), which validates the change, writes it in one transaction and records who did it.
  A task change or delete carries the revision it read (the expected revision of [commands and a person's actions](commands-and-a-persons-actions.md)), and a stale one is refused with the current task.
  Every write answers with a `BacklogItemsPart` of the parts it changed, built by `itemsPart` from the change its transaction recorded, which the dashboard applies as it applies a live part; a write never answers with the whole page.
  The read of a page takes the tasks of the milestone it shows with the fields their rows show, and a task's files and the backlog's events are read by their own request when the task editor or the planner chat opens them.
- **Creating a backlog** first clones the picked repositories that are not cloned yet, by the same `RemoteRepositories.clone` a new run uses (see [steps one by one](steps-one-by-one.md)), then stores their folders.
  A repository that cannot be cloned is named with the reason and no backlog is written; a code host outage is a wait as everywhere else.
- **Adding a repository** to a backlog clones its pick the same way and adds the folder the clone returns.
  A repository that cannot be cloned is refused with the reason and nothing is written; a code host outage is a wait as everywhere else.
  A repository already in scope, picked or named by its folder, changes nothing.
- **Repository access.**
  A repository is written unless the backlog marks it read only, and a repository added without the flag is written.
  The owner sets the access of a repository of the backlog, and the planner sets it from the person's words; a value that is already set writes nothing.
  A task names at least one written repository, and its fixes_main and tunes_checks name a written one.
  A task names no file of a read-only repository.
  A task whose repositories were all marked read only after it was added does not start, even when a person asked to run it, and its note says why.
- **Attachments and picture approvals.**
  A task carries attachments, which are held under its file owner and copied into its run when it starts.
  The design task of a backlog draws the pictures of its screens and writes no file of the repository.
  A run that waits for the OK of a picture waits on its open question as any run does and holds only itself: the other tasks of the backlog go on.
  The backlog planner passes a picture question the person approves on to the person with its images in the chat, and relays the person's chat words with `answerRun`, naming their message of the turn (the server refuses a relay that names none), and answers what it decides itself as its own decision; it approves a question the planner approves itself, and never passes that on.
  On the OK the backlog planner attaches the approved pictures to the tasks that build those screens, and a page with such a picture gets no question.
