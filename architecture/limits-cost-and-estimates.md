# Limits, cost and estimates

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.**
- **Per run:** `MAX_RUN_USD`, the run's one budget, checked in the door. Money is tokens weighted by their price, so it also follows the subscription's weekly limit; a count of agent calls or of raw tokens does not measure cost and is no budget.
- **Per step:** `STEP_USD_MAX`, `STEP_TOKEN_MAX` and a timeout for each step.
- **Per agent:** `IDLE_TIMEOUT_MS`, `MAX_LAUNCHES` and `LOOP_REPEAT`. The loop guards (`MAX_RETURNS`, `MAX_PIPELINE_RETURNS`, `MAX_LAUNCHES`, `LOOP_REPEAT`, the same-input refusal) are not budgets.

A limit stops the run in a wait that names it (rule 18). Every call is a row of the log (rule 2, see [an agent visit](an-agent-visit.md)) with only its own cost and tokens, by one rule for a resumed chat, and a run's spend is the sum of its rows. A call's cost prices every token: uncached input, cache reads, and cache writes at the rate of the cache they went to (the request's 5-minute and 1-hour split, else the runtime's declared cache). A rate the price page lacks comes from the runtime's declared cache and is never 0. The estimate of time left comes from the history of finished runs of the same kind, and an epic's estimate from its tasks. The statistics read the same records.

**A milestone's cost.** A milestone's cost is its runs' spend, the subtasks of each run included, plus the backlog planner's turns stored with it. Each turn stores the milestone that was active when it started (`backlog_turns.milestone_id`), written with its first row, and its dollars are the log's sum for the turn. A turn that started while no milestone was active, or that no recorded action places, is in no milestone. No task's or subtask's cost includes a turn. The server gives the backlog view each milestone's cost with its two parts, tasks and planner, and the dashboard adds nothing up.
