# Limits, cost and estimates

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.**
- **Per run:** `MAX_RUN_USD`, the run's one budget, checked in the door; the door checks it on a backlog planner turn's own spend too.
  Money is tokens weighted by their price, so it also follows the subscription's weekly limit; a count of agent calls or of raw tokens does not measure cost and is no budget.
- **Per step:** `STEP_USD_MAX`, `STEP_TOKEN_MAX` and a timeout for each step.
- **Per agent:** `IDLE_TIMEOUT_MS`, `MAX_LAUNCHES` and `LOOP_REPEAT`.
  The loop guards (`MAX_RETURNS`, `MAX_PIPELINE_RETURNS`, `MAX_LAUNCHES`, `LOOP_REPEAT`, the same-input refusal) are not budgets.

A limit stops the run in a wait that names it (rule 18).
Every call is a row of the log (rule 2, see [an agent visit](an-agent-visit.md)) with only its own cost and tokens, by one rule for a resumed chat, and a run's money, tokens, active time, CPU and memory peaks and returns are kept on its row (rule 20): money and tokens by the call log's writer in the write of the call row, active time and peaks by the visit writer in the write of the step row, returns by the loop writer.
Nothing sums those rows for a figure it shows or a limit it checks, and a start pass counts into their owners the rows an older build wrote, before any module that imports the history counts at its own init.
A call's cost prices every token: uncached input, cache reads, and cache writes at the rate of the cache they went to (the request's 5-minute and 1-hour split, else the runtime's declared cache).
A rate the price page lacks comes from the runtime's declared cache and is never 0.
The estimate of time left comes from the history of finished runs of the same kind: for each step and kind the table keeps the sorted samples of the working time the newest 50 finished runs spent from their first entry into the step to their end, waits for a person or a next try left out.
A run's time left is what the earlier runs still needed once they had spent as long in the step as this run has since its first entry into it, measured the same way: the median of each longer sample minus that time.
A run that has just entered a step gets the median of the step; a run that has stayed past every sample has no time to show, and its estimate says it takes longer than usual, never a minimum time.
An epic's estimate is worked out from its task runs' stored estimates: the longest chain, with an overrunning task counted at no time left, plus the parent's next step; an epic or milestone whose longest chain holds an overrunning task says it takes longer than usual too, and one with a task that waits for a person says it waits for you.
The estimate of a run is kept on its row (`runs.eta`, rule 20) by one writer, `RunEtaKeeper` in `server/src/pipeline/`: it hears the wait log's changes of a run and works the estimate out only when it can change, when the run enters a step, when a wait starts or ends, when the run's time in the step passes the next longer sample (a moment it knows in advance and keeps one timer for) and when the step numbers change; its own write is a change of the run with the same inputs and works nothing out.
A read takes the stored estimate and counts it down to now; the run list, the run page, the backlog page and the Overview read no waits for it, and a change of the estimate reaches an open page as a changed part like any other column.
**A done run's figures** (its spend, elapsed and active time, merge request links, step entries and waits, and returns) are worked out once, by one function (`FinalFiguresStore` in `server/src/history/figures/`), when the run is done, has none and its waits are closed, and are stored on its row (`runs.final_figures`) without a run change or notice; a reader that meets a done run with a wait still open has them worked out for its answer and stores nothing, and the wait log stores them once it has closed the wait; the status writer clears them whenever a run is not done, so a run that goes back and is done again gets new ones.
Runs done before are filled in at start, in small batches with a pause between them, and a reader that meets a done run with none has them worked out by the same function.
The backlog page, Done lately, the run list and the estimate read these figures and work out live figures only for runs that are not done.
The estimate's table reads the newest finished runs of each kind once, at the first read, and then moves by each change of a done run the wait log sees: it takes the run into its kind's window, or out when it no longer counts, and never reads the database again.
The step numbers are worked out again only when a run enters or leaves a window, and then the keeper works out the estimate of every run it follows again.
The statistics read the same records: the step rows and the backlog planner's turns, each counted once by one rule in `server/src/api/stats/counting.ts`.
A step's spend counts when the step finishes; a turn's when its last launch ended (`backlog_turns.finished_at`, set where the turn's row is saved, and the turn's creation time for a turn saved before it); a merge when the run is done with a merged outcome; a return when it is recorded, whichever run it is of (a loop row of a step: the watches, the stall and the history line of an automatic rebase, which relaunches the run through no fault of its own work, are none; a rebase wrote its history line under the counter of a pipeline return until f131 (#821), and the rows of that kind stored before then, told apart by their reason `merge conflict: automatic rebase`, were given the rebase counter by a migration).
A task's time is the time its agents worked (its run's active time) and an epic's runs from its start to its done time, each defined once in `server/src/api/stats/units.ts`; every time, median and hour of a task or an epic on the Overview and in Stats is taken from there, and a median counts only times above 0.
Every bucket is a local hour or day of the viewer, and a range's totals are the sum of its buckets.
A turn is in every spend total and in each split of it (under `Backlog planner` by step, with its own model, effort and agent), and in no task's or epic's cost, median or average.
The Overview's answer reads each of these tables in one statement, the backlogs, their milestones, the latest main events and the latest merge of each backlog (a task of no milestone included) in one statement each, the tasks of the active milestones in one more (with the stored estimates of their runs, from which the one milestone estimate is worked out, its step numbers being the ones kept in memory), the milestone task statement covers every milestone, and it takes the cached readiness report; it reads nothing else of the history; its all-time figures (the first-try share of all time, what an epic costs in tasks, the priciest epic) are kept in memory, counted when the server starts and again when a run merges, from the figures kept on the runs' rows, and no request counts them.

**A milestone's cost.**
A milestone's cost is its runs' spend, the subtasks of each run included, plus the backlog planner's turns stored with it.
Each turn stores the milestone that was active when it started (`backlog_turns.milestone_id`), written with its first row, and its dollars are kept on its row by the call log's writer.
A turn that started while no milestone was active, or that no recorded action places, is in no milestone.
No task's or subtask's cost includes a turn.
The server gives the backlog view each milestone's cost with its two parts, tasks and planner, and the dashboard adds nothing up.
