# How it works

This page tells what happens to a task from the moment you start it to its merge, in a user's words.
The model it rests on is [ARCHITECTURE.md](../ARCHITECTURE.md), and each part below links the file that holds the rules; this page restates none of them.

## The flow of a task

A task is a **run**.
It goes through one fixed flow, the same for a single task, an epic and a task of a backlog ([the flow](../ARCHITECTURE.md#13-the-flow)):

1. **Requirements.**
   The ticket or the prompt, with the pages it links, becomes a numbered list of what the run must deliver (`R1`, `R2`…).
   It is written once and can only grow.
2. **Research.**
   An agent reads the code and says what has to change and which repositories are involved.
   It asks questions when something is open.
3. **Plan.**
   An agent writes a checklist that names every file it changes and says which requirements each item covers. **Plan improve** reads it again, and checks that the checklist covers everything the task asks for.
4. **Implement.**
   The server prepares the repositories and a feature branch for each, then an agent writes the code in a locked container, and **implement improve** reads the change again and fixes what it finds.
   The agent never commits and never pushes.
5. **Checks.**
   The commands in the project's `.swarmloop.json` run in the project's image, on the change.
   One return lists every failed command.
6. **The reviewers.**
   Three reviewers read the diff at the same time, on a read-only mount: *requirements*, *code* (its quality, its security and its architecture) and *behavior* (its regressions and its performance).
   Each ends with `ok` or `return`.
   When all say ok, a **report** visit joins their findings into the text a person reads in the merge request.
   A diff that was already reviewed is not returned a second time.
   See [Code review](../architecture/code-review.md).
7. **Commit.**
   The server commits only the planned paths and pushes the branch.
8. **Merge request.**
   The server opens it (or updates the existing one) with the report in its body.
9. **Pipeline.**
   The server watches the code host's CI on the exact head commit.
   A red job's log goes back to implement.
10. **Merge.**
    When the reviewers and every check of your pipeline have passed, you open the merge request.
    In a backlog, the server merges done tasks in order, as its merge mode says.
    See [Commit, merge request and CI](../architecture/commit-merge-request-and-ci.md) and [Merge](../architecture/merge.md).

With **ci** unticked the run stops at commit and shows the file list, and nothing is committed or pushed.
A checkout with no `origin` still gets the full review; CI is skipped, and the panel says why.
A run that changes nothing ends as done, with no merge request.
Each step is a skill, a Markdown file in `skills/`, so a change to a rule reaches every run after the next server rebuild; a project tailors the flow with its `.swarmloop.json` and its own `AGENTS.md`.

Every agent step ends its answer with one JSON block, and that block is all the server reads from it.
A missing or wrong block gets up to two follow-ups in the same chat, each listing every error and the part of the definition it is about, and then the step fails with those errors ([An agent visit](../architecture/an-agent-visit.md)).

## What sends work back, and the limits

A defect found by the checks, a reviewer, the commit step or CI sends the run **back to implement** with the reason.
A run is never left waiting for a fix that no step will make ([Returns and loops](../architecture/returns-and-loops.md)).

- `MAX_RETURNS` bounds how many times checks, reviewers, pipeline and commit send a run back, and how many times one step runs again in a row in one drive; `MAX_PIPELINE_RETURNS` bounds red pipelines, on its own count.
  Past a limit the run stops in a wait for its planner, which decides.
- `MAX_RUN_USD` is a run's one budget. `STEP_USD_MAX`, `STEP_TOKEN_MAX`, `IDLE_TIMEOUT_MS` and the step timeouts bound one step; `LOOP_REPEAT` bounds a command that keeps failing. `MAX_LAUNCHES` bounds the launches of one agent visit.
  A limit is a wait that says which limit it hit and what clears it ([Limits, cost and estimates](../architecture/limits-cost-and-estimates.md)).
  Every limit is listed in [Configuration](configuration.md).
- A check or CI job that fails only in tests the change does not touch goes to the run's planner as a question, not back to implement.
- A delay or outage of something outside swarmloop (a code host, CI, Docker, a model provider's usage limit) is a wait that shows its next try, never a failure.
  A person is asked only when such a wait runs out, and the message says what was tried ([Waits, places and timers](../architecture/waits-places-and-timers.md)).

## Sandbox and one history

Every model step and every check runs in a fresh container that holds only the run's own worktrees.
It reaches the network only through the egress proxy, which lets a step reach only its own hosts, and a model key is replaced by a placeholder inside the container, so the agent cannot print it.
Nothing a run writes lands in a folder of your machine.
The rules are in [Sandbox and network](../architecture/sandbox-and-network.md).

The server keeps one PostgreSQL history of every run: its prompt, each document a step wrote, each model request and response, each return, each call to the code host and the tracker, tokens, dollars, CPU and memory.
An identical document is stored once.
The data volume `swarmloop-data` holds secrets (the Codex login), and the volume `swarmloop-postgres` holds the database, which also holds the agents' chat sessions.
The volume `swarmloop-database-password` holds the database password.
Never share any of these three volumes and never serve one.
The dashboard mounts no host folder and reads step logs only through the API ([Storage and housekeeping](../architecture/storage-and-housekeeping.md)).

## Rebase in one click

**Rebase** works on a run that is done, failed or waiting.
The server fetches the base branch from the remote, squashes the branch to one commit on the fresh base and pushes it with a lease.
A conflict goes to the run's implement agent, which resolves it, and code review then runs on the new diff.
A clean rebase of a finished run reruns code review and CI on the new base and keeps the existing merge request.
When CI does not start and the code host confirms a merge conflict for the published commit, the server invokes the same rebase by itself, once per commit, and it counts toward `MAX_PIPELINE_RETURNS`.
No conflict waits for a person ([Base moves and conflicts](../architecture/base-moves-and-conflicts.md)).

## Epics and gap tasks

When a plan is too big for one run, the planner may split it (`SPLIT`, at most `SPLIT_MAX_TASKS` tasks).
The run is then an **epic**: still one kind of run, but its implement step starts child runs instead of an agent.
Each child run is a task with its own branch, based on the epic's branch, and merges into it through the same merge rule as a task merges into `main`.
Tasks that change the same file go one after another, never side by side, and `RUNS_PARALLEL` bounds how many runs work at once on the whole server, the tasks of an epic included.

- The epic is planned wide, not long: changes several tasks need go into one first task, and a dependency exists only when a task needs another's result.
- When a task's result differs from its plan, or after every merged task (`EPIC_REPLAN_EVERY_MERGE`), the epic's planner looks at what is left, and may add a **gap task** for work the plan missed.
- A running epic takes `main` when a green head of `main` carries a merged fix of main that the epic lacks, also while its parts run, and its open tasks follow.
  Any other new head of `main` waits for the epic's merge.
  A conflict goes to implement like any other.
- When an epic is done, every task of it that is not done is closed with the reason in words.

See [Epics](../architecture/epics.md).

## Backlogs and the three planners

A **planner** is the agent that owns a plan and answers questions about it.
There are three levels, and they read one core text of the rules they share ([Planners and the conversation](../architecture/planners-and-the-conversation.md)):

- **The run's planner** is the run's own plan chat.
  It answers its agents and changes its plan.
- **An epic's planner** also answers for the child runs of its epic, and looks at every merged task.
- **The backlog planner** plans milestones with you, in turns, and starts the backlog's tasks as runs.
  It answers the questions of its tasks.
  Its turns hand heavy reading to cheaper read-only helper agents (`AGENTS_READ`, `READ_ROLES`), and their cost counts in the run's.

A **backlog** is a project's ordered work: repositories, milestones (a goal and its tasks), tasks with their dependencies, decisions and a merge mode.
Each task is a run from the start: a task that has not started is a **planned run** that waits for its turn and holds no place.
`RUNS_PARALLEL` bounds how many runs work at once on the whole server.
A run holds a place while a step of it is going or while its start is accepted and not taken up yet; a run in its pipeline step (waiting for CI), an epic while the server's pass over its parts runs, and every other wait hold none.
See [Backlog](../architecture/backlog.md).

## What swarmloop remembers

| What | Where it is kept | Until when | Who is told |
|---|---|---|---|
| the brief of a task | on the task in its backlog | as long as the task | the task's run and the backlog planner |
| the contract of an epic | with the epic's run | as long as that run | the epic's planner, its parts and its code review |
| a decision of a milestone | in the backlog | until the milestone is accepted or deleted, or the line is replaced or ended | the backlog planner, and you in the chat |
| a decision of a backlog | in the backlog | until it is replaced or ended | the backlog planner, and you in the chat |
| `AGENTS.md` and the architecture files | in the repository | until a merged change rewrites them | the agents that work in that repository |

To change any of it, tell the planner in the chat.

## Screens judged by looking

A change to a screen is judged by looking at it. swarmloop ships one renderer, a browser in its own container, and every step that needs a picture draws it there ([`RENDERER_CDP_URL`](configuration.md)).
A project names its `screens`, how to serve them and how to sign in, and its `design` in `.swarmloop.json`: its design rules (`DESIGN.md`) and who approves a picture.
A page's look is an approved picture, a person's or one the plan drew.
A picture the plan drew is approved by a person (the default), by the planner or by an agent before the work builds on it; the reviewers then look at the drawn screens instead of reading code alone.
Every approved picture of a page, a piece, a state, a page the task adds or a 3D scene is held against a real screenshot, region by region.
A project's browser checks run in the same renderer.
See [Project environment](project-environment.md#screens-and-design).

## How a question travels

An agent that cannot decide asks.
The question goes up one chain, and an answer comes back down the same way ([Questions to a person](../architecture/questions-to-a-person.md)):

1. **The run's own planner** answers when its saved decisions or its plan cover the question, and gives the answer with a one-line reason that the conversation shows.
2. **The planner of each epic above the run**, one level at a time, when the run is a child of an epic.
3. **Whoever started the run.**
   For a run of a backlog that is the backlog planner: the question is held with it until it passes the question on, and only then does it reach the person.
   A run a person started directly asks that person.

A question that a planner marks for a person, or escalates, goes straight to the person.
No question is dropped and none is asked twice, and a skip of a run closes its open questions with the skip as the reason.
You steer a run the same way: your message goes to the run's planner, which changes the plan, answers or sends a command, and your commands (Stop, Resume, Replay, Rebase, Skip, Remove, an answer) go through the same executor ([Commands and a person's actions](../architecture/commands-and-a-persons-actions.md)).
