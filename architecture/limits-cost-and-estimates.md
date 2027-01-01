# Limits, cost and estimates

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.**
- **Per run:** `MAX_RUN_USD`, the run's one budget, checked in the door; the door checks it on a backlog planner turn's own spend too.
  Money is tokens weighted by their price, so it also follows the subscription's weekly limit; a count of agent calls or of raw tokens does not measure cost and is no budget.
- **Per step:** `STEP_USD_MAX`, `STEP_TOKEN_MAX` and a timeout for each step.
- **Per agent:** `IDLE_TIMEOUT_MS`, `MAX_LAUNCHES` and `LOOP_REPEAT`.
  The loop guards (`MAX_RETURNS`, `MAX_PIPELINE_RETURNS`, `MAX_LAUNCHES`, `LOOP_REPEAT`, the same-input refusal) are not budgets.
  A visit cut by a planned restart (a stop signal) is stored as interrupted and does not count toward `MAX_LAUNCHES`.
  A death without a signal still counts.
- **Stored values:** a stored value is worked out and written only when something happened; time that passes is counted by the one who shows it.
  A repeating timer only looks at what sends no event (a code host, a container, the disk, the end of a limit), and a look that finds nothing new writes nothing and tells nobody.

A limit stops the run in a wait that names it (rule 18).
Every call is a row of the log (rule 2, see [an agent visit](an-agent-visit.md)) with only its own cost and tokens, by one rule for a resumed chat, and a run's money, tokens, active time, CPU and memory peaks and returns are kept on its row (rule 20): money and tokens by the call log's writer in the write of the call row, active time and peaks by the visit writer in the write of the step row, returns by the loop writer.
Nothing sums those rows for a figure it shows or a limit it checks, and a start pass counts into their owners the rows an older build wrote, before any module that imports the history counts at its own init.
**One rule for every figure:** a figure is kept when its data arrives, by the writer of that data, in the same transaction, by adding what the new row adds.
A read only reads kept numbers and never counts call, step, loop, turn, event or document rows.
The figures above one run are rows that the same writers add to: the quarter-hour rows (`figure_quarters`, one per UTC quarter hour and split of backlog, milestone, step, runtime, model and effort), the totals per scope (`figure_totals`: `all`, a backlog, a milestone, and a backlog's tasks with no milestone) and an epic's totals on its row (the `subtasks_` columns).
The quarter rows serve what is cut by the day: the Stats charts and their ranges, and the Overview's days up to today.
They serve Stats too: its totals, days, steps, models, efforts, agents, CI returns, limits and working time.
A run's row also keeps the agents its visits ran on (`runs.runtimes`), added by the visit writer in the visit's transaction, so the agent split counts a run under every agent it ran on without reading a step row.
A finished backlog planner turn adds one visit to its quarter row, added by the turn writer when the turn's finish is written and taken back with its spend when the turn finishes again, so the split by step counts the turn once.
The figures of the backlogs and of their milestones read the runs' rows and the totals of their scopes, never a quarter row.
A scope's totals keep its returns by loop counter and by kind (`kinds`), because the kind `checks` of a return recorded under `implement` depends on its reason.
A local hour or day of a viewer is the quarter rows whose UTC start falls in it, so a viewer at +5:30 or +5:45 still has days cut at their own midnight.
`FigureReads` (`server/src/history/kept-figures/figure-reads.ts`) is the one door for these reads.
A migration filled these rows once from the rows stored before it.
A run's removal takes back, in the transaction that deletes its rows, what its rows added to these figures: its calls, visits, returns, people's messages and outcome, and its place in its parent's totals and outcome, so that a removed run is in no figure.
A call's cost prices every token: uncached input, cache reads, and cache writes at the rate of the cache they went to (the request's 5-minute and 1-hour split, else the column of the cache lifetime the runtime declares).
A rate the price page lacks is priced at the input rate and is never 0.
The estimate of time left comes from the history of finished runs of the same kind: for each step and kind the table keeps the sorted samples of the working time the newest 50 finished runs spent from their first entry into the step to their end, where a run that merges through a queue ends at its merge (a subtask into its epic, a backlog task into main that no person gave the OK for, so its turn in the queue and the wait for a green main count) and any other run, a backlog task with a person's OK included, at its last finished step, with the waits for a person or a next try left out.
A run's time left is what the earlier runs still needed once they had spent as long in the step as this run has since its first entry into it, measured the same way: the median of each longer sample minus that time.
A whole run is measured from its first entry into a step to its end, with the same waits left out, so a part created long before it started adds only its own time.
A part that has not started takes the median of the whole working times of the newest 50 finished subtasks, and a task of a milestone that has not started takes the median of the newest 50 finished plain and epic runs taken together, split or not; while the server has no such run, each takes the seed of a whole run.
A run that has just entered a step gets the median of the step; a run that has stayed past every sample has no time to show, and its estimate says it takes longer than usual, never a minimum time.
An epic's estimate is kept on its row by `RunEtaKeeper`, worked out from its task runs' stored estimates: the longest chain, with an overrunning task counted at no time left, plus the parent's next step, and while a task remains the epic's own step-table estimate is not read; an epic or milestone whose longest chain holds an overrunning task says it takes longer than usual too, and one with a task that waits for a person says it waits for you.
An epic's and a milestone's estimate spread their tasks' remaining time over the places their work may use: `RUNS_PARALLEL` less the places held by runs outside the work, at least 1, where an epic's own run and its parts are inside, and a milestone's task runs and their parts are inside.
The longest chain still bounds both from below.
The place keeper keeps the holders of its last hand-out in memory, each with the id of the run it is a part of, so both estimates read the places from memory and add no query.
The epic's estimate is worked out again at the run's next event, and a milestone's estimate whenever the backlog is read.
The estimate of a run is kept on its row (`runs.eta`, rule 20) by one writer, `RunEtaKeeper` in `server/src/pipeline/`: it hears the wait log's changes of a run and works the estimate out only when something happened to the run.
It sets no timer: the events are that the run enters a step, a wait starts or ends, the run is relaunched, the step numbers change, and a subtask starts, ends or has its stored estimate changed, which works out only its own epic again.
Its own write is a change of the run with the same inputs and works nothing out.
A run with no visit yet (a planned run, a part that waits for its first step) has no estimate: the keeper stores none for it, follows it no more and hears of it again at its next change, and the start of the server hears every open run.
The store writes the estimate and tells the live side only when its kind changed (timed, waits for a person, held by its planner, takes longer, or none) or its end moved by a minute or more.
A run past its end shows that it takes longer than usual.
A part not started shows no time of its own, and its epic still counts it at the median of finished subtasks, while its milestone counts a task not started at the median of finished plain and epic runs.
A read takes the stored estimate and counts it down to now: the run list, the run page, the task view, the backlog page and the Overview all read it so, with no waits for it, and a change of the estimate reaches an open page as a changed part like any other column.
**A done run's figures** (its elapsed time, merge request links, step entries and waits) are worked out once, by one function (`FinalFiguresStore` in `server/src/history/figures/`), when the run is done, has none and its waits are closed, and are stored on its row (`runs.final_figures`) without a run change or notice.
A reader that meets a done run with a wait still open has them worked out for its answer and stores nothing, and the wait log stores them once it has closed the wait.
The status writer clears them whenever a run is not done, so a run that goes back and is done again gets new ones.
Its spend, active time and returns are not stored there: they are kept on the run's own columns (`spent_usd`, `active_ms` and `returns`, one writer each), and the run list and the backlog page read them from the columns for every run, done or not.
A row stored before this holds the three as well and is read as it is, and nothing reads them from it.
Runs done before are filled in at start, in small batches with a pause between them, and a reader that meets a done run with none has them worked out by the same function.
The backlog page and the estimate read the stored figures for a done run's merge request links, elapsed time, steps and waits; the run list does not read them.
The estimate's table reads the newest finished runs of each kind once, at the first read, and then moves by each change of a done run the wait log sees: it takes the run into its kind's window, or out when it no longer counts, and never reads the database again.
The step numbers are worked out again only when a run enters or leaves a window, and then the keeper works out the estimate of every run it follows again.
The statistics read only kept numbers, through `FigureReads`: the quarter rows of their range and the server stall rows.
The rows of All runs are read from the runs' own rows, one row per run, by an index.
The Stats page's figures are not worked out from those rows: `StatsPageRepository` (`history/stats/page/repository.ts`) reads each period from one database statement over the runs created in it, found by the index of the top-level runs by their creation time, and returns one row holding a JSON document of the period's figures and its buckets by local day or hour and by kind of unit.
That statement builds on the one definition of a median in SQL (`exactMedianSql` in `unit-sql.ts`) and on the SQL forms of a planned, a merged and a skipped run.
A watched Stats answer holds the figures of each period in `HeldPeriods` (`api/stats/page/held.ts`), one copy for each window and slot, and a change drops the copies of the windows that a run's times, state, merge or spend move.
The check names of the page are held in the same push until a check returns or a run ends.
A run that ends (its end time is written, with or without a done time), moves or is taken back drops the copies its times fall in, and a visit end or a spend written for a run its views show as done does too, because a visit end adds the active time and the returns of the run.
The spend or the estimate of a running run reads no period again.
`FigureReads` holds each ended local day of a viewer's offset as its quarter rows summed by split: a copy of `figure_quarters` for each database connection.
It reads the database only for today and the days it does not hold.
The commit of any transaction that adds to a quarter drops every held day with that quarter in it, in every offset held, and not before.
A restart reads the days again, and one day by the hour is read as before.
The rule that cuts the quarter rows into local buckets is `server/src/api/stats/counting.ts`.
A step's spend counts when the step finishes; a turn's when its last launch ended (`backlog_turns.finished_at`, set where the turn's row is saved, and the turn's creation time for a turn saved before it); a merge when the run is done with a merged outcome; a return when it is recorded, whichever run it is of (a loop row of a step: the watches, the stall and the history line of an automatic rebase, which relaunches the run through no fault of its own work, are none; a rebase wrote its history line under the counter of a pipeline return until f131 (#821), and the rows of that kind stored before then, told apart by their reason `merge conflict: automatic rebase`, were given the rebase counter by a migration).
A task's time is the time its agents worked (its run's active time) and an epic's runs from its start to its done time, each defined once in the SQL of `server/src/history/kept-figures/units/unit-sql.ts` (`EPIC_MS` and the active time); every time, median and hour of a task or an epic on the Overview and in Stats is taken from there, and a median counts only times above 0.
Every bucket is a local hour or day of the viewer, and a range's totals are the sum of its buckets.
A turn is in every spend total and in each split of it (under `Backlog planner` by step, with its own model, effort and agent), and in no task's or epic's cost, median or average.
The Overview's answer reads only kept numbers: the quarter rows of every day up to today for the viewer's offset, `figure_totals` and one row per run.
It keeps in memory the held days of `FigureReads` and the held backlog facts and run rows, described in [what a person sees](what-a-person-sees.md).
A page read and the first answer of a watch read the backlog facts whole, and a live answer re-reads only the parts a change names.
Read whole, the backlogs, their milestones, the latest main events and the latest merge of each backlog (a task of no milestone included) are read in one statement each.
Read whole, the tasks of the backlogs, in a milestone or not, are read in one statement, the tasks of the active milestones in one more with the stored estimates of their runs, from which the one milestone estimate is worked out, and the cached readiness report is taken.
A milestone's estimate takes its places from the one rule of the epic's estimate above, with its own task runs and their parts inside.
The all-time medians of a task and of an epic are kept in the totals of `all` by the one writer of the outcome: their times (`task_median_ms`, `epic_median_ms`), their spend in cents (`task_median_cents`, `epic_median_cents`) and the tasks inside an epic (`epic_median_tasks`).
One statement works all five out together, only when a run ends merged, a merge is taken back or the done time of a merged run moves; a read takes the kept values.
What the units merged of a milestone come to (its epics' spend, time and tasks inside, its subtasks' count, spend and time) is kept in the totals of `milestone:<id>`, worked out again by one more statement of the same operation for the milestone of the run that ended merged or was taken back, and found by the index on the milestone.
The held facts take the figures of every milestone from those totals, and read the shape of the runs (the epics and subtasks among them) only for the milestones that are active, by the same index.
The count of the settled tasks, merged and skipped, of each milestone and of each backlog's tasks of no milestone is kept in the totals of `milestone:<id>` and `items:<backlogId>`.
One writer, `moveSettledCount`, moves it in the transaction of the write that changes a task's status, milestone or backlog, that stores a settled task or that deletes one: one down for the old place and one up for the new.
A read takes the counts by key, and no read counts the settled tasks.
The first start and the last merge of the settled tasks of a backlog, a milestone and a status are one seek each into the index on that backlog, milestone, status and time, so no read goes over the units of every run.
The latest merge of each backlog is one seek into the index of the merged top-level runs of that backlog and one read of the open tasks, so it goes over no settled task.
The Stats page's figures of a period are read by the database in one statement over the runs created in the period, which returns one row holding a JSON document of the period's figures and its buckets by day or hour and unit; the Overview reads no period.
The backlog figures read the counts by status and the totals per milestone in one grouped read, and the task rows only of the open tasks and of the active milestones, found by the index of the open tasks and by the index on the milestone.
A live change reads the settled tasks again only for the milestones, and the backlogs for their tasks of no milestone, that the runs it moved count in, and the shape of an active milestone only when a run of it moved.
The milestone and the backlog of a run are found by its key and by the held task rows, so no live change counts every run.
The elapsed time, the time left and the time since the last merge are worked out from kept times, and the page counts them on with its clock.
  In a paused backlog the server sends the estimate's own span as the time left, and the page keeps it as sent while the elapsed time counts on.

**A milestone's cost.**
A milestone's cost is its runs' spend, the subtasks of each run included, plus the backlog planner's turns stored with it.
Each turn stores the milestone that was active when it started (`backlog_turns.milestone_id`), written with its first row, and its dollars are kept on its row by the call log's writer.
A turn that started while no milestone was active, or that no recorded action places, is in no milestone.
No task's or subtask's cost includes a turn.
The server gives the backlog view each milestone's cost with its two parts, tasks and planner, and the dashboard adds nothing up.
