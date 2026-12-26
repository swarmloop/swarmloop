# Metrics

swarmloop records what its own work costs and where it goes wrong, and the dashboard shows it in words.
This page says what is measured and where you read it.
Every figure comes from the server's own history, so the screens agree with each other; the page quotes no figures of its own.

The rules that keep these numbers honest (every agent call is one row of one log, money is the run's one budget) are in [Limits, cost and estimates](../architecture/limits-cost-and-estimates.md) and [What a person sees](../architecture/what-a-person-sees.md).

## Cost and tokens per visit

A visit is one pass of a step.
Each visit stores its model, its duration, its input and output tokens and its dollars.
The same figures show up in four places:

- **The agent card** on the run page shows `N in · N out · $cost` for each agent visit.
- **The step panel** on the run page shows the chosen attempt's model, time, cost and tokens in and out on one line.
  Its **Status** tab draws the **Resources** card, the CPU cores and memory the visit used as an average and a peak.
  CPU and memory are sampled every 5 seconds and drawn as a chart.
- **The run header** shows the run's running totals in its figures: **Time**, **Cost** with the run's tokens under it, **Left** and **Returns**.
- **The run list** on the left shows each run's cost and duration.

Dollars come from the vendor's published price list.
Each visit stores only its own cost and tokens, so a resumed chat does not count twice.

## Cost per planner turn

A backlog planner works in turns, and a turn belongs to no run.
Its spend and tokens still count:

- In the **Stats** page, in the split of spend by step (**Where the money goes**, by **Step**), as the row **Backlog planner**, and in the split by **Model** and by **Effort**.
- In the totals of the Stats page and of the Overview.
- In the Overview's **Where the money goes**, as the line **Backlog planner**, beside **Reviewers with their report**, **Writing code and fixing returns** and **Planning and research**.
  The four lines add up to the range's spend.

The readers a planner hands its reading to count in the cost of the run or turn that asked.

## The Overview's one counting rule

Every figure of the Overview is counted by one rule, in one place.
Every figure is read from numbers kept when their data arrives, and a figure is counted in the hour or the day, in your time zone, when it happened.
A visit's spend falls in the time it finished, a merge in the time the run was done, and a return in the time it was recorded, as Stats counts it.
The backlog planner's turns are added to the same days and the same totals.
A return counts for its milestone and for its run, and for its epic, whenever the run was created.
So the spend in **Where the money goes**, the daily chart and the cost of the tasks and epics are parts of one sum, and a figure never counts the same work twice.

**Tasks and epics** shows, for the range you chose, how many tasks and epics merged, their **Average cost**, **Median cost** and **Median time** (an epic's cost includes all its tasks). **Worth knowing** says how many tasks merged on the first try, and how an epic compares with a task. **Where we are** shows the active milestone of each backlog and what has been spent on it.

## Review rounds and returns

A return is work sent back to implement, with the reason. swarmloop counts each one, by what sent it back:

- On the **Overview**, **What sends work back** lists the sources, the largest first: each check by its name, and each reviewer as "requirements reviewer", "code reviewer" or "behavior reviewer", and CI.
  One return can name several sources, so the bars can add up to more than the returns.
- On the **Stats** page, **Returns** is the count and the kinds of return in the range; **Why work came back** lists the reasons, a CI return as **CI pipeline**; **Returns per run** shows how many runs went back once, twice and so on; and **First-pass rate** is the share of done runs that never went back.
- The limits on returns are [MAX_RETURNS](configuration.md) for the checks and the reviewers and [MAX_PIPELINE_RETURNS](configuration.md) for CI.
  A loop that passes them stops in a wait for the planner, not in a failure.
  See [Returns and loops](../architecture/returns-and-loops.md).

## Waits and stops

A run is in one of five states: working, waiting, stopped, done or failed.
The word on the run list and on the run page says what it waits on:

- **Waiting for you**: a person has to answer, approve or reconnect.
  These runs are listed on the Overview under **Needs you**, with a button (**Answer** or **Resume**), together with failed runs and milestones that ask to run.
- **Waiting for the planner**: a question went to a planner and its answer is still to come.
- **Waiting for subtasks**: an epic waits for its tasks.
- **Waiting to start**: a planned task waits for its turn, for a free place or for a task it depends on.
- **Ready to merge**: the checks, the reviewers and CI passed and the merge request waits for the merge.
- **Retrying at** a time: something outside swarmloop did not answer (CI, a model provider, Docker).
  The run tries again by itself at that time.
- **Waiting for the host**: the code host did not answer, and the run tries again by itself.
- **Paused until** a time: a model provider's usage limit stopped the runtime until its window resets.
- **Stopped**: a person or the backlog planner stopped the run, and the run says which.
  A person's Resume starts it again, and so does a planner's resume: the backlog planner's, or the run's own planner on a person's word.
  The server never starts it again by itself.
- **Blocked**: a task of an epic or a backlog that cannot go on; its row says why.
- **Done** ends as **Merged**, **Closed** or **Skipped**; **Failed** says which step failed and why.

A wait for something outside swarmloop is never a failure.
See [Waits, places and timers](../architecture/waits-places-and-timers.md).

## A milestone's cost

On the board of a backlog, each milestone header shows its **Cost** in whole dollars.
Hover it to see the two parts: `tasks`, what the milestone's tasks spent, and `planner`, what the backlog planner's turns about it spent.
Each task row shows its own cost and time.

## Checks and CI report

The server tells a backlog's planner how long the checks and the CI of each repository take and what they lose.
The planner gets it as a `checks-report` event, once for each repository.
The report covers the last 20 finished runs, or all of them while there are fewer, and says how many.
It comes after every 5 finished runs while the repository has 20 or fewer, and after every 20 finished runs after that.
The runs are counted from the last report or from the merge of the last tuning task, whichever is later.
It also comes at once when the checks and CI of the last 20 finished runs have become twice as slow as their lowest median since the last tuning task merged.
No report is sent for a repository with fewer than 5 finished runs, or while a task that tunes its checks is open.
The report holds the median minutes a run spends in checks and in CI, then each check and each CI job, ordered by the hours it costs.
A check shows how often it ran, its median and longest minutes, its wait for a place, the median cores its runs held and the cores it uses, the returns it caused and its passes after a failure.
A CI job shows its median and longest minutes, its set-up and its own minutes, its wait for a runner, the returns it caused and its passes on a re-run, and the report names the job that ends last.
It lists each flaky test or job recorded since the last tuning task started, with how often it was recorded and in which runs, whatever runs the report covers.
It also gives the same figures of the report before it, and the tuning task merged between the two.
The planner reads the first lines of the report in the event, with how many lines are left out, and the whole report as `<repository>-checks-report.md` in the turn's files.
The run of a tuning task gets the whole log of the CI job that ends last as `ci-last-job.txt`, and the whole output of the check that costs most as `costliest-check.txt`.
It also gets the newest failed log of each flaky test of the report, one file for each.
It starts without a file whose read fails.

## Checks and CI tab

The Checks and CI tab of Stats shows the backlog chosen in the header, for the last 24 hours and the last 7 days.
It reads kept figures only, and it is sent again only when a run finishes.
The card Time in checks and CI gives the median minutes a finished run spent in checks and in CI, waits and repeats included.
Each median comes with the count of runs that finished in its period.
Its chart gives the same two medians for each of the last 7 days in the viewer's time zone.
A dashed mark `tuning, <day>` shows the day a tuning task merged.
The card Tunings lists the merged tuning tasks, newest first.
A row gives the time it merged, the task as a link to its run, and the median minutes of checks and of CI per run in the 24 hours before and after it.
A row also gives how many runs finished in the 24 hours after it.
No word judges a tuning.
The card Checks gives, for each local check, its median minutes of running, its median minutes of waiting before it starts and the share of its runs that failed.
The longest check comes first.
A value of the last 24 hours that is at least one and a half times the 7-day value is in the warning colour.
A difference below half a minute of running, a minute of waiting or ten points of failures is not marked.
The card CI jobs gives each job's median minutes in both periods, the longest first.
The first job ends last, so it sets how long CI takes.
Jobs under a minute in both periods are counted in the card's sentence and not listed.

## Slow lines

The server says in its log when it was slow, so a slow dashboard can be traced to the work that caused it.
A warning is written when:

- a live update takes longer than one second: `live update of <runs> took <n> ms`, followed by the time each phase took and the runs it had to read;
- the answer to **Stats** takes longer than one second: `GET /stats took <n> ms`, with its phases;
- the list of backlogs takes longer than one second: `GET /backlogs took <n> ms`, with its phases.

Every API request that takes longer than one second from arrival to answer is also counted per route.
When the server itself stalls, the readiness list shows it as **Server stalls**; see [Troubleshooting](troubleshooting.md#server-stalls).

Read the log with `docker compose logs server`.
For the design of the server's main loop, see [The server process, health and readiness](../architecture/the-server-process-health-and-readiness.md).
