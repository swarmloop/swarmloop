# swarmloop architecture

swarmloop brings a task to a merged change.
Agents write the code.
The project's own checks and three reviewers judge it.
A person is asked only what no planner can answer.

This page is the yardstick for every change to swarmloop:

- **Part 1** is the core: the concepts, the states of a run and one rule per mechanism.
  It fits on a page and every contributor, human or agent, reads it first.
- **Part 2** maps the code onto the concepts.
- **Part 3** is an index of the processes, one file each under `architecture/`, stating the target and its rules.
- **Part 4** lists the decisions this model rests on.

How the page is used:

- A brief has the parts listed under `The brief of a task` in `skills/backlog-plan/SKILL.md`.
- A reviewer returns a change that adds a second way to do something this page does once, as it returns a red test.
- A change that changes a rule or the design of a mechanism updates that mechanism's file in the same change; a change that carries out a rule as written touches no architecture file.
  A task names the architecture files it changes in its files, as any other file.

---

# Part 1. The core

## 1.1 Concepts

| Concept | What it is |
|---|---|
| **Person** | Someone signed in to the server, an `admin` or a `member`. The person who starts a run is its *starter*. The run uses the starter's connections, and a child run uses its parent's starter. |
| **Repository** | A git clone under the checkouts root, with an `origin` on a code host. A repository with a `.swarmloop.json` is a *project*: the file says how to build and check it. |
| **Run** | One task, from its request to its merge. It has a key, a brief, a requirements list, one branch per written repository (a read-only one stands on main), a base, a flow of steps and a planner. There is one kind of run. |
| **Child run** | A run started by another run. Its base is the parent's branch, and it merges into that branch. |
| **Epic** | A run whose plan split the work into child runs. Its implement step runs them instead of an agent. It is not a separate kind of run. |
| **Requirements** | What the run must deliver, as a list with stable ids (`R1`, `R2`…). They are written once, can only grow, and are checked by the requirements reviewer. |
| **Step** | One stage of the flow (see 1.3). A step runs as an agent visit or as server code, and ends by one of the routes in 1.3. |
| **Visit** | One pass of a step: one or more agent launches (*attempts*) in one chat, with its cost, tokens, samples and outcome. |
| **Document** | Everything a run produces is a document of a named *kind*: requirements, plan, implementation, review, report, logs and so on. A step declares the kinds it reads and writes. |
| **Generation and gate** | A run's *generation* goes up with every Replay or Rebase. A *gate* is a document that judges work (a review, a CI result). It is stamped with the generation and the files it judged, and counts only for them. |
| **Agent** | A runtime (`claude`, `codex`, `cursor`), a model and an effort, written `runtime:model[:effort]`. Each *role* (plan, implement, review, subtask roles, backlog plan) has an ordered list of agents, and the next one takes over when a provider's limit stops the first. An entry without an effort runs at the level of the entry before it, else at the `defaults.env` level of its role and tier, capped to what its runtime offers. |
| **Chat** | The session an agent keeps across visits. Research, plan and plan-improve share one chat; implement and implement-improve share another; each reviewer has its own. |
| **Skill** | The instructions of one step's agent, kept in `skills/`. A skill is generic and knows no project. A project's own rules come from its `AGENTS.md`. |
| **Result block** | The only way an agent hands data to the server: a JSON block that is checked against the step's schema. An answer that fails the check gets up to two follow-ups, each listing every error with the part of the definition it is about. |
| **Planner** | The agent that owns a plan and answers questions about it. A run's planner is its plan chat, and an epic's planner answers for its child runs. The backlog planner works in *turns*. Planners form one chain: run → parent run → backlog → person. The nearest planner holds a run that cannot go on (rule 24). |
| **Question** | What an agent or a planner cannot decide. It goes up the chain (rule 9). |
| **Check** | A command from the project's `.swarmloop.json`, run in the project's image: tests, lint, types, build. The same commands run in CI. |
| **Reviewer** | One of three agents that judge a change: `requirements`; `code`, with a quality and a security section; and `behavior`, with a regressions and a performance section. A fourth visit writes the *report* a person reads. |
| **Merge request** | The change on the code host, with the report in its body. The host's CI judges it once more. |
| **Command** | Every change asked of a run (start, resume, replay, rebase, answer, stop…) is a command. It is asked of a run, or of a scope when there is no run (a person's repositories), through the same executor. It has an idempotency key that names the event it is for. A planner sends the same commands a person does. |
| **Wait** | A run that cannot go on now waits on one named thing (rule 10). |
| **Place** | A slot of a limited resource: the room of the sandbox containers (Docker's memory less `RESERVE_MEMORY_GB`, and Docker's CPUs for the agents, kept by `WorkRoom`), an agent container (`AGENTS_PARALLEL`, an upper bound when set), a check place (the cores a check names among Docker's CPUs, at most `CHECKS_PARALLEL` commands at once), a run working on the whole server, whether a task, a part of an epic or a run started by hand (`RUNS_PARALLEL`). |
| **Backlog** | A project's ordered work: repositories, milestones (a goal and its tasks), tasks with `depends`, decisions, items, events and a merge mode. It has its own planner and starts its tasks as runs. |
| **Sandbox** | The container an agent or a check runs in. It holds only the run's own worktrees and reaches the network only through the egress proxy. |
| **Connection** | A person's credential for a code host, an agent runtime or a tracker. It is stored encrypted, and a run uses its starter's connections. |

## 1.2 States of a run

A run is in exactly one of five states:

| State | Meaning |
|---|---|
| **working** | A step runs. |
| **waiting** | It waits on one named thing, with the time of its next try when there is one. The thing is one of: a child run, a planner's answer, the planner that holds it, a person, a merge, an outside service (model provider, code host, CI, docker, disk), a free place or its turn in the backlog. A backlog task that has not started is such a run, a planned run: it holds no place and nothing runs for it. |
| **stopped** | A person or a planner stopped it, and it says which. Only a Resume that carries a person's word starts it again: a person's own, the backlog planner's, or the run's own planner acting on a person's message; the machine and a subtask's planner cannot. A stopped run stays with whoever stopped it, and rule 24 covers the failed and waiting runs. |
| **done** | It is merged, or it was closed or skipped, and it says which. A skip ends a started run as skipped through one path and closes each of its open questions, a planner's escalation among them, with the skip as the reason, so no one is asked it again. |
| **failed** | A step could not go on; the nearest planner holds it, and the run says which step failed and why; a person is asked only after a planner passed it on. |

What a person may do in each state comes from the server, never from the dashboard.

## 1.3 The flow

`requirements → prepare → research → plan → plan-improve → branch → implement → implement-improve → checks → code-review → commit → merge-request → pipeline → done`

A step ends in one of these routes:

- **next**: go to the following step;
- **jump**: go to a later step the table allows;
- **return**: send the run back to an earlier step, with the reason;
- **wait**: wait on a named thing;
- **fail**: fail with the reason.

The tables of allowed returns and jumps are the only place a route is decided.

## 1.4 Rules, one per mechanism

1. **One kind of run.**
   A top-level run, a child run and an epic go through the same flow and the same code.
   A difference between them is data (the base, the parent, the task list), never a separate path.
2. **One door for every start.**
   Every agent start goes through one door: a step's agent, a reviewer, a planner visit or turn, a conflict agent, a merge look.
   The door checks that the input changed since the last start and that the run's one budget (money, `MAX_RUN_USD`, for every start but a person's) and the loop limits allow it.
   It also checks that the container fits the room, and that an agent place is free when `AGENTS_PARALLEL` is set, for every start but the planner's: a backlog planner turn and a planner's reply or merge look need no place and wait only for the server's pause, and their memory counts in the room.
   The renderer never waits either, and its last sample counts.
   A step's agent that runs beside its project's services takes no second place either: the step took its one place for the services, and every launch of the step's agent work, relaunches and failover included, runs in it.
   Then it records the start.
3. **One door for every state change.**
   A run's state changes only through `history/run-state.ts`, in the same write as the change that causes it.
   A step's status lives only in `step_stats.status`, and changes only through `history/step-status.ts`, in the same write as the change that causes it.
   While the server holds a run, the row of its current step reads running, though the run is stored waiting.
   That write is made when the drive takes the run, it is kept through every write while the run is held, and it is set back to the run's stored status when the drive lets go and at the server's start.
   It is never written for code review or for a reviewer.
   Code review is never written done without a stored verdict: a report or a reviewer's decision.
   A run that passes it without one stores skipped, and a run that moves back before it leaves its row as it was.
4. **Gates by generation.**
   A review, a check pass or a CI result counts only for the generation and the files it judged.
   Replay and Rebase raise the generation, so stale judgements stop counting by themselves.
5. **Returns go to the step that can fix.**
   A defect found by checks, review, commit or CI returns the run to implement with the reason.
   A run is never left waiting for a fix that no step will make.
   A defect that no step can fix goes to the planner that holds the run.
6. **Base moves.**
   A run moves onto its target when the host reads its request as behind or conflicting or refuses its merge as a conflict, when its head no longer merges into its target when its checks start, when its base is rewritten under it (an epic takes `main`), or when it needs a sibling's merged work.
   A sibling that lands only adds to its base: swarmloop adds no reading of "behind" of its own.
   A conflict goes to that run's implement agent, and the resolution passes checks and review like any change.
   No conflict waits for a person.
7. **One merge rule.**
   Work lands only in order, green, and when the host merges it, with green checks, reviews and, when the repository has CI, CI on the tree the run's own gates judged.
   This applies to a child run merging into its parent's branch and to a run merging into `main`.
   A part lands on its epic's branch as its own gates judged it.
   The epic's checks, review and CI on the whole branch judge the parts together before the epic lands on `main`.
8. **Questions go up one chain.**
   An agent that cannot decide asks its run's planner.
   A planner that cannot decide asks the next one up, and the last one asks the person.
   The answer comes back the same way.
   No question is dropped and none is asked twice.
   A stop goes up the same chain, and a person gets it only as a pass-on with the planner's reason.
9. **A person steers through planners.**
   A person's message goes to a run's planner.
   The planner changes the plan, answers, or sends a command, and a person's command goes the same way.
10. **Named waits, one wake rule.**
    A run waits only on a named thing.
    It says what that thing is and when the next try comes, and it wakes by one rule when the thing changes.
    A delay or outage of anything outside swarmloop is a wait, never a failure.
    A wait that runs out is held by the nearest planner, and a person is asked only after a pass-on.
11. **Commands are events.**
    Every command carries an idempotency key that names its event (the attempt that died, the outage, the commit), never a counter.
    Sending it twice does the work once.
12. **Recovery by one reconciler.**
    After a crash or a restart, one reconciler looks at every run.
    Each one either goes on from its journal or waits with a reason.
    Nothing needs a person to edit data.
13. **Verification before landing.**
    Every change passes the project's checks and the reviewers before it lands, including a conflict resolution and a fix after review.
    A check gives the same result on a busy machine.
    A red check the run did not cause goes to its planner, and it does not go into the run's diff.
14. **Agents hand data only in result blocks.**
    The server never reads structured data out of an agent's prose.
15. **Vendors only in adapters.**
    Code hosts, agent runtimes and trackers live behind their interface in `integrations/`.
    No vendor name appears in core code.
16. **The server never runs project commands.**
    Project commands run only in the project's image: in the agent sandbox, in the checks, and in CI.
17. **What a person sees is the run's own live state.**
    Every wait says what it waits on and until when.
    No screen shows a copy that another run wrote.
18. **Limits are waits with a reason.**
    Money, time and loop limits stop a run in a wait that says which limit it hit and what clears it.
19. **Tasks that change one file go one after another.**
    Every task of an epic or a backlog names every file it changes, docs included (`ARCHITECTURE.md`, `AGENTS.md`, skills), and one with no file is refused with `task <id> has no file to change`.
    An entry is compared with its repository: with several repositories an entry starts with its repository's name (`web/README.md`), and an entry that names none counts for each repository of its task, or of the run for a part of an epic.
    An entry is a doc only by its own repository's list: a file that the `docs` list of that repository's .swarmloop.json names ties nothing, and `RepositoryDocs` (`steps/shared/subtasks/repository-docs.ts`) reads one list per repository.
    `sharedFiles` (`steps/shared/subtasks/file-overlap.ts`) makes that comparison for the backlog chain, an epic's part order and the subtask rebase note.
    Tasks of different repositories run side by side unless `depends` orders them.
    Two entries of the files overlap when they are equal, or when one is a folder above the other at a `/` boundary, with or without a trailing slash (`server/src/agent` covers `server/src/agent/launch/launch.ts`, not `server/src/agents/x.ts`); one function, `filesOverlap` (`steps/shared/subtasks/file-overlap.ts`), decides it, and the chain and the subtask rebase note both use it.
    One function, `sharedFileEdges` (`steps/plan/tasks.ts`, `chainSharedFiles` for an epic's edges, which write no lines), makes the later of two tasks that are not settled and overlap in their files depend on the earlier one: a started task whose run is `working` or `waiting` counts as earlier than every task that has not started (one whose run is `failed` or `stopped` counts as no earlier task, see 3.15), the others go in plan order (in a backlog, by the order the milestones start in, then position: first the tasks that may start now (the active milestone, and a task the owner asked to run now, also when no milestone is active), then the chain queued behind the active one, the other milestones by number, and a task with no milestone last; so a task never waits for one that cannot start before it), and the chain adds no edge to a started task and never puts back one that was taken off: only a person or the backlog planner adds or removes a dependency of a started task, by a change that gives its `depends` alone (any other change of a started task stays refused), and the run waits for that task through the main wait (see `architecture/waits-places-and-timers.md`).
    An edge is the dependency itself and writes no decisions line.
    In a backlog the edges the chain makes are its own, marked in `run_dependencies.chained`, apart from the dependencies a person or the planner wrote: every run of the chain drops the chain edges of the tasks that have not started and makes them again from the current order, so an edge never outlives the order it was made in.
    It runs on every task an epic splits or adds, on every add, change and move of a backlog task, on every run of a milestone or of the backlog, when an epic's files grow, and once for each backlog that is not being deleted when the server starts, over every task of the backlog that is not settled.
    An add, a change or a move of a backlog task that would make the active or a queued milestone need an unfinished task of a milestone that is not active or queued before it is refused by the order check of a start, which names both milestones, and writes nothing.
    A break already stored stays as it is.
    An epic's backlog task names the files of its brief and every file its parts name: when the epic splits or its plan changes its parts, the pass of the backlog scheduler adds the files of the parts to the task's files, and the chain runs again.
    A backlog task with no file waits for its files, and one event asks the planner to name them.
20. **Figures are kept where their data arrives; a read takes only what it shows.**
    A figure summed from many rows is kept on its owner's row by the one writer of those rows, in the same write: a run's and a planner turn's money and tokens by the call log's writer, a visit's money, tokens and report time and a run's active time and peaks by the visit writer, its returns by the loop writer.
    No reader sums those rows for a figure it shows or a limit it checks; an epic's, a milestone's, a backlog's, the quarter-hour and the all-time figures are kept the same way, by the writer of the rows they come from, and never counted on a read.
    A read takes the columns it shows, and a part a page shows folded is read by its own request when it opens.
    A change says what changed; it redoes only what that touches and reaches an open page as its changed parts.
    A stored value is worked out and written only when something happened, and time that passes is counted by the one who shows it; a repeating timer only looks at what sends no event (a code host, a container, the disk, the end of a limit), and a look that finds nothing new writes nothing and tells nobody.
    The cost of a change follows what changed, not how much is stored: a loop does not send one query for each item, and what ended is not read again.
    A request, a change of a run's status and a background pass each send a few exact queries, inside the budget of `server/src/history/database/query-budget.ts`.
    A number in the budget file is a signal that an operation grew, not a requirement.
    A change that needs more queries while every strict rule holds raises its operation's number in the same change, with a reason that names what the added queries read and why a query already sent does not hold it, and the new number is the count measured.
    Raising a number this way is not a loosened assertion and needs no question to a person or a planner.
    The strict rules never move: no query twice with the same values, none once for each item, the same count and rows on a small and a large database, no full read of a growing table, and no read over every run.
    They read only the rows and columns they use, by an index.
    No query is sent twice with the same values, and none once for each item of a list.
    A value is stored in one place, and a sum kept beside it has one writer.
21. **One door for every input.**
    Every body, query, route parameter and socket message from outside is checked against its route's Joi schema by `input()` in `core/input` before its handler runs.
    A wrong, missing or unknown field is refused with 400 naming it, and nothing is written.
    `BacklogActions` checks the planner's turns with the same schemas, and the backlog turn's result reads its action fields from them.
    A lint rule fails a parameter without its schema.
22. **One path per mechanism.**
    Every repository has an architecture map, and a repository with none gets its map task before its other work, after its environment task, in a task of its own.
    The architecture rules of the skills hold in every repository, and a run in a repository with no map reads the mechanisms from the tree.
    Research names the mechanisms a task touches, each with its owner (the files of the one path that stays) and the map's rule for it.
    A job the code already does is named as its place, so no task builds it a second time.
    The plan names the mechanism of each item and changes its owner.
    Research names each other place of the same repository that does the same job in `also`, and a part of an epic names none.
    A change never adds a second place for one job.
    An edit that two places of one job would both need is made once, the owner doing the job and the other place calling it, inside the limits of `skills/plan/one-path.md`.
    A plan that keeps two places apart says why in `apart`.
    The server refuses a plan that neither joins a named second place nor lists it in `apart`, whether it comes as the first plan, as a planner's reply or from plan-improve; a task added later to a split is not asked.
    Implement works in those owners and calls the code of a job that already exists, and joins a second place that shows only while it works or that a return names; otherwise it edits both and says so.
    A review that finds a second copy of shared state, a second read of data the flow already holds, or state kept only in memory returns the run.
    The code reviewer also returns a diff that edits two places of one job with no reason, or that adds a second place.
23. **A test reads one settled state.**
    A test asserts only once the system it drives has settled, and each side has one rule for what settled means.
    On the server, every piece of work that runs after the call that started it runs through the register in `core/runtime`.
    `app.settled()` waits until the register is empty, work started by that work included.
    On the dashboard, the one settled-page rule in `contract/settled` is used by the renderer's capture and by the browser tests.
    The app marks the body `aria-busy` while any read is in flight.
    A spec reads that state and never a component's own door, and [tests, CI and releases](architecture/tests-ci-and-releases.md) says how.
24. **A stop has one holder.**
    A run that cannot go on, a failed step or a wait whose code is the planner's, is held by the nearest planner: a part's by its epic's planner, a backlog task's by the backlog planner, and any other run's by its own planner.
    The holder gets one stop event and acts on the run with the actions a person has.
    A person holds only `SPEND_LIMIT`, a picture OK that the person approves, and what a planner passed on with its reason.
    A run reads *needs you* only after a pass-on.
    A part's questions, hand-backs and `PIPELINE_UNFIXED` stay with the question chain (rule 8).
25. **A rule for an agent has one copy.**
    Every rule for an agent has one copy, in its role's skill, which the agent gets as its system instructions on every launch; the messages of a chat carry the visit's data and its ask.

---

# Part 2. Map of the code

A folder under `server/src` or `dashboard` holds at most 12 product files (specs, spec helpers and fixtures are not counted); with more, its files go into subfolders by responsibility, named for it, and a subfolder holds at least 3.
Three kinds of folder are units and skip the at-least-3 rule only, known by their position: a page folder anywhere under `dashboard/app`, a step folder directly under `steps/`, and an adapter folder directly under `integrations/<kind>/`.
A file name does not repeat its folder, and no folder is named `utils`, `helpers`, `misc` or `common`.
The entry files of a layer stay at its root, by kind: its Nest module, its `index.ts` barrel, a door that the project's rules name by path, and a file a tool loads by its path. `history/migrations/` is the one exception: its files are an ordered list, not responsibilities. `scripts/check-structure.mjs` enforces the rule, with its numbers in `scripts/structure-rules.json`.
The repository root holds only the entries that `scripts/structure-rules.json` lists under `root`, each read there by a tool or by swarmloop.
Any other file goes in the folder of its responsibility, and `scripts/check-structure.mjs` enforces this root rule too.

## 2.1 Server layers (`server/src`)

| Layer | Folders | Job |
|---|---|---|
| Input and output | `api/` (in `run-queries/`, `run-commands/`, `stats/`, `files/`, `backlogs/`, `system/`, `request/` and `repositories/`), `api/run-view/` (in `flow/` and `visits/`), `live/` | HTTP routes, the run page's view model, the websocket. They translate; they decide nothing. |
| Orchestration | `pipeline/` (in `lifecycle/`, `commands/`, `planner/`, `subtasks/`, `merges/`, `reconciler/` and `housekeeping/`), `pipeline/backlog/` (in `actions/`, `scheduling/`, `main/` and `checks-report/`), `pipeline/backlog/planner/` (in `turns/` and `facts/`) | Driving runs from step to step, the reconciler, commands, waits, merges, the backlog scheduler and planner turns. |
| Steps | `steps/<step>/` (in `implement/`, `pipeline/` and `code-review/`, grouped by `split/`, `asking/`, `conflicts/`, `returns/`, `state/`, `report/`, `ci/`, `delivery/`, `round/` and `input/`), `steps/shared/` (in `agent-start/`, `base-moves/`, `limits/`, `planning/`, `subtasks/`, `epics/`, `requirement-reads/`, `publishing/`, `ci-outage/`, `git-work/`, `reports/`, `questions/`, `review-rounds/`, `starters/`, `prompts/`, `visits/` and `screens/`), `steps/contract/` | One folder per step. Shared services hold whatever more than one step needs, and the contract holds routes, returns and document kinds. |
| Agents | `agent/` (in `launch/`, `run/`, `stream/`, `limits/` and `models/`), `agent-result/` (with `definitions/` in `plan/`, `implementation/` and `starter/`), `integrations/agent-runtime/` | Launching an agent process, streaming it, limits, sessions, prices, result blocks and their schemas. |
| Environment | `environment/` (in `checks/`, `image/`, `project/`, `screens/` and `services/`), `sandbox/` (in `launch/`, `containers/`, `limits/`, `mounts/`, `images/` and `render/`) | Project images, setup, checks, check slots and CPU slices, a project's services beside its checks and its agent (`ProjectServices` in `environment/services/`), containers, the egress proxy, memory caps, and the memory and CPU room that lets a container start (`WorkRoom` in `sandbox/limits/work-room.ts`). |
| Git | `git/`, `git/rebase/` (with `carry/`), `git/naming/` | Worktrees, fetch, rebase with its journal, squash, merge-tree, branch and commit names. |
| Storage | `history/` (in `runs/`, `commands/`, `visits/`, `agent-calls/`, `backlog/`, `stats/`, `documents/`, `waits/`, `accounts/`, `database/`, `files/`, `kept-figures/` and `checks-figures/`), `history/migrations/` | PostgreSQL with a pool, entities, repositories, additive migrations in `history/migrations/postgres/` (the exceptions are `1800900000000-drop-http-calls`, which drops the `http_calls` table because only the removed All history page read it, and `1801100000000-drop-backlog-tasks-and-run-split`, which drops the `backlog_tasks` table and the `runs.split` column because no code reads either after the release a rollback goes back to), a dump before a migration, visits, waits, stalls. |
| Integrations | `integrations/code-host/` (with `calls/` and `login/`), `issue-tracker/`, `linked-pages/`, `requirements-source/` | Adapters for GitHub, GitLab, Jira, Confluence, Drive and pasted pages. |
| Access | `auth/` (in `sessions/`, `people/`, `guard/`, `tokens/`, `oauth/` and `connections/`), `config/` (in `env/`, `defaults/` and `agents/`) | People, sessions, tokens, OAuth apps, connections, the secret box, env and redaction. |
| Shared language | `contract/` (in `states/`, `reasons/`, `commands/`, `documents/`, `readable-log/`, `steps/`, `backlog/`, `views/`, `people/` and `settled/`), `core/` (in `output/`, `runtime/`, `errors/`, `files/` and `input/`) | Types and words shared with the dashboard: states, reasons, error codes, steps, commands, and the clock; `core/runtime` also holds the register of background work, which `app.settled()` waits on. |
| Side services | `readiness/`, `eta/` | Readiness checks of the server and estimates of time left. |

The ESLint boundaries enforce these layers: input and output → orchestration → steps → storage.

## 2.2 Other parts

- **Dashboard** (`dashboard/`, Next.js): Overview, Runs, the Run page (flow board, step panel with Status, Output, Planner and Brief & plan), Backlogs (board, chat with the planner, progress), Stats, Settings (agents, API tokens, and the read-only server settings, grouped and described as in `defaults.env` through `DefaultsLayout`), Connections and Login.
  It reaches the API only through `lib/api.ts`, and live events only through `features/shell/use-live-bridge.ts`.
- **Skills** (`skills/`): one per agent step, plus `code-review/<reviewer>`, `backlog-plan` and `reader` (the prompt of a helper). `plan/planner-core.md` is the core text the three planners share; the `plan` and `backlog-plan` skills include it through one `[planner core]` line, the `plan` skill also takes the core's one section `A repository's environment` into its first prompt through a `[planner core: <heading>]` line, and `backlog-plan` takes its list of actions and their fields through one `[backlog actions]` line, written from the backlog turn's definition.
  Every skill of a role that can have a reader (`research`, `plan`, `plan-improve`, `backlog-plan`, `implement`, `implement-improve`, the three reviewers and the report) takes the shared `skills/reader/asking.md` through one `[reading with a reader]` line; the reviewers', the report's and implement's skills add one line that the diff and the lines being edited are read by the agent itself.
- **Images** (`docker/`): `server`, `dashboard`, `egress`, `renderer`, `service-tools` (docker-compose, which reads a project's compose file, and the tools that fill a service's volumes) and one agent image per runtime.
  A project image is built from the project's own config, and the agent CLI is mounted into it.
- **Docs** (`docs/`): the public documentation that `README.md` links: getting started, how it works, philosophy, configuration, metrics and troubleshooting.
- **Data** (`data/`): the `swarmloop-data` volume, with the database, the run logs, the secret key and backups.
  Worktrees and checkouts have their own volumes.

---

# Part 3. Processes

Each process has its own file under `architecture/` with its target and its rules; this index gives the rule of each in one line.

- [3.1 Starting a run](architecture/starting-a-run.md): a run starts from one of three sources (the New run dialog, a backlog task, an epic), all through the one start command, and its key follows one rule.
- [3.2 Steps one by one](architecture/steps-one-by-one.md): each step of the flow runs as an agent or as server code, does one job and ends by a route, research names the mechanisms a task touches with their owners, and one clone path places every repository in its checkout folder.
- [3.3 An agent visit](architecture/an-agent-visit.md): every agent start goes through the one door, then a launch, a logged stream, a limit failover, a result block checked against the step's schema and one row of the call log.
- [3.4 Documents, gates and generations](architecture/documents-gates-and-generations.md): a step reads and writes only the document kinds it declares, and a gate counts only for the generation and files it judged.
- [3.5 Returns and loops](architecture/returns-and-loops.md): checks, code review, commit and pipeline return to implement with the reason, and a loop past its limits stops in a wait its planner holds, the failed CI jobs being re-run once on their commit first only when every one looks flaky.
- [3.6 Checks and the project environment](architecture/checks-and-the-project-environment.md): a check runs from the project's `.swarmloop.json` in the project's image, only when the change touches its paths and once per tree, a project's services run beside it from its compose file, the checks step returns a first set of checks that does not show how each rule of the architecture section is held, and the tests run once in full, in CI.
- [3.7 Code review](architecture/code-review.md): three reviewers judge the change together, the code reviewer also judges its architecture, a result cannot be ok while a section holds a finding, any return sends the run to implement, and when all say ok a report visit writes the merge request report.
- [3.8 Commit, merge request and CI](architecture/commit-merge-request-and-ci.md): the server commits only the planned paths, opens the merge request with the report and reads CI on the exact head commit and re-runs the failed jobs once on their commit only when every one looks flaky, and a run writes only to the projects it changed.
- [3.9 Merge](architecture/merge.md): one merge rule with one queue per target branch, children into the epic's branch and backlog tasks into `main` in order, and every merge stores the files it changed.
- [3.10 Epics](architecture/epics.md): an epic is a run whose plan splits the work into tasks and whose implement step is the split pass that answers, merges and starts them.
- [3.11 Base moves and conflicts](architecture/base-moves-and-conflicts.md): when the host reads a run's request as behind or conflicting or refuses its merge as a conflict, its head no longer merges into its target when its checks start, its base is rewritten, or it needs a sibling's merged work, the run's branch is rebased onto the base with a journal, a conflict goes to implement, and no conflict waits for a person.
- [3.12 Planners and the conversation](architecture/planners-and-the-conversation.md): a run's planner is its plan chat, an epic's planner also answers its child runs, the backlog planner works in turns, the planners hold every stop of a run that cannot go on, and all three read one core text.
- [3.13 Questions to a person](architecture/questions-to-a-person.md): a question reaches a person only after every planner below them has tried, and an answer goes back down to the step that asked and is never asked again.
- [3.14 Commands and a person's actions](architecture/commands-and-a-persons-actions.md): a person acts by a message, an answer, Stop and Resume or a confirmed dangerous action, each a command with an idempotency key that names its event and an expected revision.
- [3.15 Waits, places and timers](architecture/waits-places-and-timers.md): a run waits only on a named thing, stored as one record with its next try and woken by one rule, a wait that runs out is held by the nearest planner, and a place is held only while work is in flight.
- [3.16 Recovery after a crash or restart](architecture/recovery-after-a-crash-or-restart.md): one reconciler looks at every run and command after a crash or restart, a step ended by a stopping signal (SIGTERM, SIGKILL or SIGHUP) that a restart or a stopped container sent starts again as a cut step, and a stall watch and a planned pause cover the rest, so nothing needs a person to edit data.
- [3.17 Backlog](architecture/backlog.md): each tick the scheduler merges the done tasks, starts the ready ones and says what every waiting task waits for, and tasks that share a file go one after another, a repository with no architecture map gets its map task before its other work, after its environment task, a tuning task of a repository takes its place first in the active milestone as a red main's does, and the planner gets a checks report of the repository's checks and CI, and the planner adds a task only for what is broken or missed.
- [3.18 Limits, cost and estimates](architecture/limits-cost-and-estimates.md): money, step and agent limits stop a run in a wait that names the limit, the run's one budget is `MAX_RUN_USD`, and every call is one row of the log.
- [3.19 Storage and housekeeping](architecture/storage-and-housekeeping.md): one PostgreSQL database with additive migrations, documents appended and never rewritten, one door to change a run's row, a disk guard and retention.
- [3.20 People, access and connections](architecture/people-access-and-connections.md): sign-in through a code host or a token, each person's own encrypted connections, a guard on every mutating request, and secrets never logged or sent to the browser.
- [3.21 Integrations](architecture/integrations.md): each vendor is one adapter behind the interface of its kind, found by folder, with a fake of each kind for the tests.
- [3.22 Sandbox and network](architecture/sandbox-and-network.md): a container holds only its run's worktrees, runs with no privileges, reaches the network only through the egress proxy and never outlives its step; a project's services beside it keep their image's own user, join only their step's network and are reached by one call through the call door.
- [3.23 What a person sees](architecture/what-a-person-sees.md): the dashboard reads the run's own state live, in plain words, and a cut text says how much is left out and where the whole is.
- [3.24 Tests, CI and releases](architecture/tests-ci-and-releases.md): each behavior is proven once at the cheapest level, no test depends on time or load, a test reads one settled state (rule 23), CI is one workflow, and golden traces change only when a task names that behavior.
- [3.25 The server process, health and readiness](architecture/the-server-process-health-and-readiness.md): the API server alone drives the reconciler and the scheduler, the main loop does no heavy work, and `/health` and `/readiness` say what the server needs.

---

# Part 4. Decisions (24.11, 20.12, 22.12)

1. **An epic is a run with child runs**, not a separate concept (rule 1).
2. **`blocked` goes.**
   A block becomes *waiting on a person* or *failed*.
   *Done* means merged, closed or skipped, and a run whose merge request is ready waits on its merge.
3. **One merge rule and one merge path** for children into an epic and for tasks into `main` (rule 7).
4. **A run waiting on its own thing holds no place.**
   A run that waits on a person, a merge or a sibling frees its place, and takes one again when it goes on; a run that a drive of this server holds keeps its place between its steps (`architecture/waits-places-and-timers.md`).
5. **The IDE bridge goes**, and with it `chat`, `shell`, `rewind`, the snapshots and the CLI login flow.
   A person steers only through planners (rule 9).
6. **The backlog planner's turns go through the same door** as every other agent start (rule 2).
7. **PostgreSQL replaces SQLite** (15.12).
   Every statement of the SQLite driver ran on the main thread, and the stall watch recorded gaps of seconds that began in the backlog reads and the reconciler pass.
   The database now runs as its own service with a pool, so no database work blocks the main loop.
8. **Second paths are refused before merge (20.12).**
   Reviewers named second paths and still said ok: in the 30 days to 20.12, 36 of 325 merged runs passed their last review with a finding called minor or non-blocking, among them a re-run loop that repeated another and a value read twice.
   Other second paths no review named: a figure computed in two places and a failed job's log read twice.
   So research names each mechanism with its owner, the plan refuses a second path, and the review returns a second path before merge (rule 22).
9. **A stop has one holder (22.12).**
   Stops of 07.12 to 21.12 stood from one to fifty-two hours with no planner able to act, and a part's stop reached only its epic as a blocked child.
   The nearest planner now holds every stop (rule 24), so each stop has one owner who can act on it.
