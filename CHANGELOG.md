# Changelog

All notable changes to this project are documented here.

This format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.11.0] - 2026-12-02

### Added
- f132: Screens are drawn in one place by swarmloop's renderer, and a project names its `screens` and `design` in `.swarmloop.json`; every change to a screen is judged by looking at it. (#795)
- b04: The Backlogs page shows each backlog as one table, grouped by milestone, with every task's order, state, dependencies, cost and time. (#809)
- f133: A project's browser tests run as a check on swarmloop's renderer, with the browser and the app address given to the check and its screenshots, videos and traces kept with the run. (#840)
- Public documentation in `docs/`: getting started, how it works, philosophy, configuration, metrics and troubleshooting, linked from a short `README.md`. A spec keeps the settings table and the links true, and a release tag needs its `CHANGELOG.md` section.

### Changed
- f131: The Overview shows where the work stands, what it costs per task and per epic and what sends work back, and every figure is counted by one rule. (#821)
- A live update costs what changed, never the size of the history, and the server logs where a slow one spent its time. (#838)
- Every figure of the Overview is counted by one rule, the live one included: a task's time means one thing everywhere, and an older rebase relaunch is not counted. (#843)
- A planned task's Brief shows the planner's last change of it however old that change is, and a later instruction keeps who added it in a field of its own. (#842)

### Fixed
- A browser check's window commands reach only the windows of its own browser context, so no check can change another check's window on the shared renderer. (#841)

## [0.10.0] - 2026-11-29

### Added
- A repository with no project environment starts with a task that only gives it one, so every later task, its setup included, runs with the project's own toolchain. (#780)
- The behavior reviewer checks a change under two requests at once and under a reload or reconnect. (#772)

### Changed
- The architecture files describe the design and its rules only, one file per mechanism, so a task touches them only when it changes a rule. (#779)
- The line that marks the start of each launch in a step's output file is written and read in one place, so the spend recount after a restart matches what the launch wrote. (#778)
- Every launch's tokens and cost are the ones its CLI reports at the end, so spend, stats and the spend caps are true. (#777)
- The code is laid out by responsibility into folders; no behavior changes. (#776)

## [0.9.0] - 2026-11-29

### Added
- The backlog planner's proposal of an action, such as starting a milestone, shows as a button the owner presses, instead of a planner turn answering "yes". (#749)
- Every planner is told which agents will plan, build and review the work it plans, and sizes the work for them. (#754)

### Changed
- Tasks that change the same file never run side by side: one rule keeps their order at the epic level and in a backlog. (#753)
- A step no longer hands back work that a later step of the same task does, and a question about how swarmloop's own steps work goes to the planner. (#751)
- Every question takes one path up the chain, shows where it came from and names the planner that holds it. (#750)
- Every run state is one of five, and `blocked` goes: a stop becomes a wait on a named thing or a failure, and limit stops are waits that name the limit. (#761)
- An epic reads in one place whether a part is still moving, and every reader gets the same answer. (#748)

### Fixed
- A start wait, for a free agent place or for the server's pause, ends however its launch ends, so no run or planner turn keeps showing a wait that no longer exists. (#762)

## [0.8.5] - 2026-11-28

### Added
- A person's agents never use paid usage past their plan's limit unless that person allowed it. (#733)
- Milestones have a lifecycle on the board: done milestones are accepted, one milestone is active, and the planned order and settled progress show. (#746)

### Changed
- A run moves onto a new base through one path, with its journal. (#735)
- Children of an epic and backlog tasks merge through one merge path with one queue per target branch. (#730)
- Whether a repository's CI is enabled is decided in one place. (#739)
- The merged files of every merge name every file the merge put on its target branch, for a squash, a rebase and a merge commit alike. (#745)
- The Claude adapter's paid-use reading is checked against a line of a real Claude stream. (#736)

### Fixed
- When an epic's resolution round ends and no reviewer returns it, the epic's open tasks move onto the new tip and the epic goes back to implement. (#726)
- A split parent's own conflict gets the planner's answer, the same as any rebase conflict. (#722)

## [0.8.4] - 2026-11-28

### Added
- Adding a repository to an existing backlog picks it by owner and name, as New backlog does, and clones it. (#721)
- A repository can be picked by its owner and name when a fork and its upstream are both visible. (#716)

### Changed
- Review runs three passes instead of five, with no loss of quality, to spare the weekly subscription limit. (#718)
- A task's editor and the planner's task actions carry the same fields. (#719)
- A run's delivery targets are decided per repository. (#713)
- The tests that prove a run is never done while a repository is still publishing fail when that rule breaks. (#720)
- A sandbox no longer covers a worktree's untracked `.env` files with an empty file, so a `.env` the run writes stays readable in its later steps. Secrets reach agents only as environment from Connections. (#714)
- When a reviewer returns a point and implement answers it in its account with no file change, the next review round starts by itself. (#706)
- The failure reason of a run is passed to the backlog planner. (#715)

### Fixed
- Creating a repository no longer shows "The server is busy, retrying" while the code host is still answering. (#711)
- `GET /stats` answers fast again and does not hold the server's main thread. (#712)
- Clicking another run in the left menu no longer scrolls the page to the end. (#710)
- A step event written twice in a row for one run no longer fails with a unique-key error. (#717)

## [0.8.3] - 2026-11-27

### Added
- Connecting GitLab is explained on the login page, with a link to GitLab and a check of the application that names the field to fix. (#697)

### Changed
- Every planner reads through the cheaper reader by default, any other role can be turned on, and every role reads the same way. (#702)
- A planner's answer has one contract for a question, a message and an event. (#698)

### Fixed
- A run's state is written in the same write as the change that makes it, and no later pass rewrites it. (#701)
- A code host is called only as the run's person, through one door, and no CI is decided once at the start of the pipeline step, so a run no longer loops there when the host refuses to read pipelines. (#704)

## [0.8.2] - 2026-11-27

### Added
- A check or CI job that fails only in tests the run's change does not touch goes to the run's planner as a question; a fix that lands on main reaches the run's tree. (#674)

### Changed
- A run has one budget, money (`MAX_RUN_USD`), checked in the door for every automatic start. A person's Resume runs the step past it, and a run blocked at it goes on by itself once `MAX_RUN_USD` is above its spend. Code review asks once for its whole round. The shipped `EPIC_EFFORT` is `high`, so no agent runs at `xhigh` by default. `MAX_AGENT_CALLS` and `MAX_RUN_TOKENS` are removed: a `.env` that still sets them starts, with one warning, and a stored `DID_NOT_FIT` block can still be resumed. (#688)
- A reader agent reads for the agents that ask it, and an agent with a reader reads itself only to settle a doubt. (#689)
- A merge request whose conflict keeps CI from starting moves onto its base or sends the conflict to implement, and never stops for a person. (#687)

### Fixed
- A run that changed one of several projects publishes only the projects it changed, and no longer fails at the pipeline step on the others. (#692)

## [0.8.1] - 2026-11-27

### Added
- Faults real runs met are injected by one test suite that drives the real application and checks that every run settles. (#670)

### Changed
- A repository with no CI merges its tasks once its checks and the reviewers pass. (#685)
- Pings that kept a chat warm are gone, and costs are counted as they are. (#682)
- A short message in the backlog chat is answered in about a minute, with the planner keeping the quality of its planning. (#675)
- Every wait on something outside swarmloop ends by one rule, for runs and for the backlog alike. (#658)
- Done lately reads only what it shows, so the Overview costs the same however many runs have finished. (#651)

### Fixed
- Signing in to Claude in Settings → Connections works on a release install; the sandbox mount it needed is allowed. (#678)
- A skip closes a part's open questions wherever they are held, so an epic whose part is skipped goes on with its finished parts. (#673)

## [0.8.0] - 2026-11-26

### Added
- A backlog planner turn takes the messages and events that arrive while it runs and answers them in the same reply. (#642)
- A backlog planner turn hands its heavy reading to read-only helper agents on a cheaper model, and reads code only through them. (#582, #589)
- Every agent call is one row of one log with its own cost, cache tokens and links; every reader of a cost reads that log. (#640)
- A person steers a run through its planners: stop, resume, answer, OK, a message to a planner, and the confirmed dangerous actions. (#590)
- The planner acts on every run of its backlog, the parts of an epic included, as a person does on the run's page. (#568)
- A running epic takes what lands on main by itself, and its open parts follow it. (#530, #584)
- A conflict in an epic's move onto main goes to implement's conflict agent. (#549)
- The three planners read one core text of the rules and flows they share. (#597)
- A planner escalates a question and it is never dropped, whatever it answers. (#593)
- The follow-up after a refused result block shows the part of the definition each error is about. (#604)
- An agent start that has not begun says on its page what it waits for. (#585)
- A server that starts to close says in its log what started it. (#534)
- The architecture model, `ARCHITECTURE.md`, and one approach for every test in `AGENTS.md`. (#552, #555)
- The README shows a real run's flow and swarmloop measured over 30 days. (#537, #538)

### Changed
- Every screen works on a phone. (#639)
- The screens say it plainly: short lines are cut by the server, and no ISO time, step id or raw list of paths reaches a person. (#629)
- The dashboard stands still: hover does not move rows, every agent entry runs at a named effort, and Settings → Server explains itself. (#616)
- A run changes through one door, and a change that lost a race is applied again on the row as it is now. (#611)
- A write of a run sets only the columns the writer changed. (#581)
- Skipping a task whose run has started ends that run as skipped and closes its open questions. (#614)
- A run moves onto a new base with only its own change. (#587)
- A step whose agent's model host does not answer waits for its next try instead of failing. (#579)
- Every live screen follows the server at once, with only what changed. (#562)
- A backlog's merged task gets the same look as a merged subtask. (#536)
- A failed planner turn holds its backlog only while it is the backlog's last turn. (#531)
- A question of a backlog's run reaches the person only when the backlog's planner passes it on. (#529)
- Every agent start of a run passes one door, planner turns, re-plans and reviewers included. (#528)
- Every visit stores only its own cost and tokens. (#520)
- Retention removes everything a finished run leaves, and deleting a run removes everything it left. (#533)
- A return always reaches implement, on an epic too, and no review runs twice on the same input.
- A part's run always starts: a slug run's part key is accepted as a ticket's is. (#551)
- The tests run only in CI. (#558)
- Dependency alerts of the packages in swarmloop's images are closed by patch and minor updates. (#583)
- Dashboard and server specs give the same result on a busy machine. (#560, #565)
- Code scanning runs again after GitHub failed to upload its results.

### Removed
- The IDE bridge: `bin/sloop`, its ACP agent (`acp.json`) and `sloop login` are gone, and with them the routes only they called: `POST /runs/:key/chat`, `POST /runs/shell`, `GET /runs/:key/shell`, `POST /runs/:key/shell/lock`, `POST /runs/:key/shell/unlock`, `GET /runs/:key/snapshots`, `POST /runs/:key/rewind` and `GET /checkouts/origins`, the CLI login (`POST /auth/cli/logins`, `GET /auth/cli/logins/:id`, `GET /tokens/cli/:code`, `POST /tokens/cli/:code/approve` and the dashboard page `/cli-login`), the chat and shell locks, and the per-step snapshots. A run that an old chat or shell lock still held is given back its status and reason at the first start. The server no longer reads `SWARMLOOP_API_URL`; a `.env` that sets it still starts. `bin/swarmloop` and personal API tokens stay. (#569)

### Fixed
- A planner turn with a run's files starts. (#586)
- An epic leaves no subtask behind when it is done. (#519)

## [0.7.1] - 2026-11-22

### Changed
- A person reads every question whole and sees where it came from; a card is never cut by its list. (#516)
- A planner turn that a code host outage stops waits and tries again by itself at the time it shows. (#517)
- A dashboard test gives the same result however busy the machine is. (#518)

## [0.7.0] - 2026-11-22

### Added
- The Overview reads at a glance: what runs now, whether a person is needed and what got done. (#482, #484)
- A planner decides what its saved decisions already answer, records the decision with a one-line reason and goes on. (#512)

### Changed
- Every agent start passes one gate: only on an input the step has not had, never a run a person stopped, with the spend limit checked on real costs. (#504)
- A block says why by its code, never by its text. (#514)
- A step's `/tmp` lives on a Docker volume, not in memory. (#507)
- A backlog notices within one pass that one of its runs waits for a person and wakes its planner. (#493)
- No agent prompt forbids what it asks for. (#483)
- A check never gets too few cores: swarmloop runs only as many checks at once as fit with four cores each. (#480)
- The environment specs no longer depend on which of two checks starts its container first. (#515)

### Fixed
- A rebase never loses a run's work: the squashed commit is taken from the clone that made it. (#479)

## [0.6.0] - 2026-11-21

### Added
- The Backlogs tab: one page to talk with each backlog's planner and see its milestones, tasks and decisions. (#463)
- GitLab sign-in with a personal access token, beside the application. (#475)
- Every run, task and epic shows an ETA learned from the server's own history. (#439)
- A parent and its subtasks talk both ways. (#461)

### Changed
- Worktrees and checkouts live in the Docker volumes `swarmloop-worktrees` and `swarmloop-checkouts`, not in folders of the host. An existing installation runs `scripts/move-to-volumes.sh` once with the server stopped (from a clone, or the one file fetched into the installation folder), then deletes `CHECKOUTS_ROOT` from `.env`, which the server no longer reads. A new installation needs nothing. (#455)
- Every project container gets its own cores, sized from the machine and `CHECKS_PARALLEL`. (#476)
- A run is checked on the toolchain and the dependencies it changed. (#466)
- The install and update commands end with the dashboard's address as the running stack has it. (#467)
- A dashboard that cannot reach the server says so instead of "The server is busy". (#458)
- The Stats spec checks the work, not the clock. (#462)

## [0.5.0] - 2026-11-20

### Added
- Every backlog has its planner, an agent that plans milestones with the person and answers its runs. (#413)
- A person can talk to the planner of any run at any time. (#378)
- The server records why it stalls and keeps ahead of the work. (#391)

### Changed
- Branches, commits and merge requests follow each repository's own rules. (#427)
- The conversation reads like a chat, with the newest at the bottom. (#434)
- The run list loads what is shown: active runs whole and done runs 20 at a time. (#412)
- The server keeps one row per run and recomputes only the run that changed. (#402)
- An epic is planned wide, not long. (#379)
- Checks run again only what can have changed. (#376)
- CI takes as long as one run of its longest check, not three. (#377)
- CI goes red only because of the change it tests. (#394)
- The reviewers catch what the scanners catch. (#392)
- The pipeline step judges the CI of the commit the branch really has. (#398)
- The run page shows as working only the reviewers the open round runs. (#386)
- The server's main thread does no heavy file work. (#419, #437)
- A database commit no longer stops the server while it waits for the disk. (#382)
- Every git the server runs on a checkout trusts it the same way. (#375)

### Fixed
- The run's chat no longer shows "Host suspended". (#423)
- An epic's own conflict goes to its agent, not to a person. (#420)
- An epic keeps its own work when it goes back to its tasks. (#416)
- An epic never waits on a merge it already made. (#405)
- A size measure asked while one runs waits for it. (#380)

## [0.4.0] - 2026-11-17

### Added
- Backlogs and milestones live in the server and carry tasks to main. (#339)
- Every requirement is traced from the input to the merged diff. (#324)

### Changed
- The run list and the run page read like a product: a short title, the state in plain words and the outcome on top. (#348)
- The review report reads like a product: a verdict and risk on top, one table of facts and where to look. (#330)
- Every action has a person: the anonymous machine token goes, and the CLI and scripts use personal API tokens. (#370)
- A run that changes nothing ends as done with no merge request. (#321)
- A run that stops moving with no reason goes on by itself after 15 minutes, then 30, then an hour. (#366)
- One limit on agents for the whole server: at most `AGENTS_PARALLEL` agent containers at once. (#302)
- Effort follows the weight of the work. (#306)
- Secrets are redacted by asking every adapter and the credential store. (#309)
- The database holds only what the code uses. (#299)
- The server tests are fast and each proves something; dashboard tests unmount before their mocks are reset. (#308, #311, #293)
- Small dashboard polish. (#360)

### Fixed
- A review stamps the tree it actually read. (#372)
- A backlog task always follows its own run. (#344)
- After a server restart, what the dead process left is closed at once and said in words. (#314)

## [0.3.1] - 2026-11-15

### Changed
- `CHECKS_PARALLEL` now defaults to `3`. A `.env` that sets it keeps its value.

### Fixed
- f78: An agent run returns only after its log and session writes have finished, one after another, so the session file holds the final state and no write outlives the run.

## [0.3.0] - 2026-11-15

### Added
- Public contribution, security, and project history documentation.
- GitHub issue forms and a pull request template.

### Changed
- f44: Install with one command and no `.env`. Every default lives in `defaults.env`, which replaces `.env.example`; `.env` only overrides, and a variable set in the shell now wins over `.env`. Checkouts default to the folder above `compose.yml` (`CHECKOUTS_ROOT=..`). A clone builds from source through `compose.override.yml`; delete an old `COMPOSE_FILE=compose.yml:compose.build.yml` line from `.env`. A release ships only `compose.yml`. `CHECKS_PARALLEL` is now `9`, and Settings → Server shows where each value comes from.
- Install and update with one `compose.yml` in the repository root: `docker compose up -d` pulls the release images (`:latest`, or `SWARMLOOP_VERSION`), `docker compose pull` updates them. `compose.build.yml` builds from a checkout. A release is a `v*` tag on `main`.
- The server backs up its database before a migration and refuses a database a newer version migrated.
- Key-shaped words in a prompt, such as `UTF-8` or `SHA-256`, no longer start a Jira run. Only keys of an existing Jira project count, and the new optional `JIRA_PROJECTS` limits them to a list of projects.
- Restore and `.env` masking follow git's ignore rules instead of a fixed folder name, tracked env files are not masked, and the plan skill's example is neutral.

## [0.1.0] - 2026-11-05

### Added
- Initial public release of swarmloop.
