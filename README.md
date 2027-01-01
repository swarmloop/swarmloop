<div align="center">

<br>
<img src="dashboard/public/logo.svg" alt="swarmloop logo: a sailboat inside a loop arrow" width="104">

# swarmloop

### Coding agents that work through a whole milestone for days, and check every change before it merges.

<img src="docs/images/one-task.gif" width="100%" alt="One task moving through the steps of swarmloop: planning and implementation pass, checks send it back once, two reviewers send it back one after the other, CI sends it back once, main moves and the server rebases it by itself, then every step is green and it merges">

One task on its way to `main`: checks, reviewers and CI send it back until everything is green.

<img src="docs/images/pillars.svg" width="100%" alt="Long runs: milestones and epics run for hours and days without you, and legacy rewrites are coming soon; quality at every step: numbered requirements, your checks, three reviewers, screenshots against approved designs and your CI gate every change; no babysitting: rebase with conflict resolution, CI re-runs, red-main fixes, the next agent on a usage limit and recovery after a restart are built in">

[![CI](https://github.com/swarmloop/swarmloop/actions/workflows/ci.yml/badge.svg)](https://github.com/swarmloop/swarmloop/actions/workflows/ci.yml)
<a href="LICENSE"><img alt="License: Apache 2.0" src="https://img.shields.io/badge/license-Apache%202.0-blue.svg"></a>
<img alt="Agents: Claude, Codex and Cursor" src="https://img.shields.io/badge/agents-Claude%20%7C%20Codex%20%7C%20Cursor-6fbf96.svg">
<img alt="Runs on Docker" src="https://img.shields.io/badge/runs%20on-Docker-2496ED.svg?logo=docker&logoColor=white">

**[Quick start](#quick-start)** · **[How it works](#how-it-works)** · **[What it does](#what-it-does)** · **[Numbers](#numbers)** · **[Docs](#documentation)**

</div>

<br>

<a href="docs/images/swarmloop-overview.png"><img src="docs/images/swarmloop-overview.png" width="100%" alt="The Overview of a backlog: the milestone's progress, time, spend, returns and the runs working now"></a>

## Quick start

You need Docker Engine 26 or newer.
No `.env`, no Jira and no CI are needed.
Install the latest release into an empty folder:

```sh
mkdir swarmloop && cd swarmloop && curl -fsSLO https://github.com/swarmloop/swarmloop/releases/latest/download/compose.yml && docker compose pull && docker compose up -d --wait && echo "swarmloop is ready: $(docker compose exec -T dashboard node -p process.env.SWARMLOOP_PUBLIC_URL)"
```

Open the address it prints, [http://127.0.0.1:3921](http://127.0.0.1:3921) by default.
Connect your code host and a model in **Connections**, and start a first task.
[Getting started](docs/getting-started.md) takes it from there.

## How it works

<img src="docs/images/flow.svg" width="100%" alt="Three levels of planners: each backlog has a backlog planner that plans milestones with you, starts every task and epic and merges them in order; each epic has an epic planner that splits a task into subtasks and plans again what is left; each subtask is a run with a run planner that owns its plan, going through requirements, research, plan, implement, checks, three reviewers whose report goes into the merge request, commit and merge request, CI and a merge into the epic, while checks, reviewers and CI send work back to implement; after every merge the planner one level up gets it and looks at what is left; a question climbs from the run planner to the epic planner and the backlog planner, and reaches you only when none of them can answer it">

Every task runs the same fixed flow, and the flow is code, not a model's choice.
Anything that fails goes back to the agent with its reason, not to you.
A pull request reaches you, or merges by itself in a backlog, only after your checks, three reviewers and your CI have all passed it.

## What it does

### Long runs

- **A backlog planner** plans milestones with you in a chat: numbered requirements (`M1.R1`), tasks, their dependencies and your decisions.
  It starts the tasks as runs, answers their questions and merges them into `main` in backlog order, on green or after your OK.
- **Epics:** A plan too big for one run splits into parts, planned wide rather than long, so the parts run side by side.
  Each part has its own branch and merges into the epic's branch as it turns green.
  When a part's result differs from its plan, the epic's planner looks at what is left, and the final review turns every requirement not fully met into a gap task.
- **Decisions that stay:** What you or a planner decide is kept until it is replaced or its milestone ends.
  The parts of an epic are told each other's decisions, the planner plans the next tasks by them, and a rule that holds for good moves into the repository's own files.
- **A file chain:** Tasks whose files overlap run one after another, and the rest run side by side.
- **Estimates** come from the history of finished runs of the same kind, count the time already spent and say plainly when a run takes longer than usual.
- **Legacy rewrites** *(coming soon)*: Add the legacy repositories and an empty new one and say "rewrite".
  The legacy system runs as services, its behaviour is recorded as golden tests, the new code is built until they pass, and a parity report (a page, its offline archive and a PDF) shows both systems side by side.

### Quality at every step

- **Requirements first:** The ticket or prompt, with the pages it links, becomes a numbered list (`R1`, `R2`, …) that can only grow.
  The plan names every file it changes and the requirements each item covers, and a second pass reads it again before any code is written.
- **Your checks** run in your project's image, only when their answer can change: a check runs when the run's own change touches its paths, and not again on a tree it already passed.
  The check line serves the oldest run first and gives each check the cores it uses.
- **Three reviewers** read every diff at once, on a read-only mount: requirements, code (quality, security and architecture) and behaviour (regressions and performance).
  A finding the agent refuses goes back to the reviewer with its reason, and a disagreement goes to the planner, then to you.
  Their report becomes the merge request's description.
- **Screens judged by looking:** Pages are drawn in swarmloop's own browser in every colour scheme your app has.
  A page's look is an approved picture, a person's or one the plan drew, and it is approved before the work builds on it.
  Every approved picture of a page, a piece, a state, a page the task adds or a 3D scene is held against a real screenshot, region by region.
  Pictures of a page's states, such as an open menu or a dialog, are judged as pages are: the project's browser test saves each state's screenshot.
  Your browser tests run in that same browser.
- **Your CI** runs on the exact head commit, and a red job's log goes back to the agent.
- **Checks that pay their way** *(coming soon)*: Every check and CI job is measured: what it catches, how often, and what a late catch costs.
  A local check that does not pay for its minutes runs in CI only, and the backlog planner keeps one task per repository that tunes them.

### No babysitting

- **Rebase and conflict resolution:** When `main` moves, the server fetches it and moves the run's own change onto it, with a journal that a crash cannot cut in half.
  A conflict goes to the implement agent, which resolves it, and the resolution goes through checks and review again.
  A running epic takes `main` by itself and its open parts follow.
  When CI does not start because the code host reports a merge conflict, the server rebases on its own: no conflict waits for a person.
- **A red `main`** gets one fix task with the failed job's whole log, first in the check line, and the repository's merges wait for it.
- **CI outages and flaky tests:** Failed jobs are re-run through one loop, and an outage is a wait with its next try, never a red `main`.
  A test that fails and then passes on the same tree never stops a run: the planner gets one fix task for it.
- **Usage limits:** When a provider's limit stops an agent, the next agent of that role takes over; when none is left, the run waits for the reset and goes on.
- **Crashes and restarts:** At start the server relaunches every step a crash cut and finishes every rebase from its journal; a run that stopped moving is tried again three times.
- **Bounded loops:** A run's returns, its repeats of the same input and its money (`MAX_RUN_USD`) have limits, and a limit stops it in a wait for its planner that names the limit.

### You, only where you are needed

- **Questions climb:** A question goes from the run's planner to the epic's and the backlog's, and reaches you only when none of them can answer it.
  Every answer records who decided it and why, and no question is asked twice.
- **Steer by chat:** Your message goes to the planner, which changes the plan, answers or sends a command: Stop, Resume, Replay, Rebase or Skip.
- **Your language:** Planners answer you in your language and agents write in the one you pick, while the repository stays in English.

### Every token on record

- **One PostgreSQL history** keeps every prompt, document, model request and response, return, token, dollar, CPU and memory peak of every run.
- **A live dashboard** shows a milestone at a glance, each run's steps with its returns drawn between them, and every agent's output as it streams, sent as small deltas over one socket.
- **Statistics** split spend, time and returns by task, epic, milestone and planner.

### Locked down

- Every agent step and check command runs in a fresh container: not root, all capabilities dropped, a read-only root filesystem and no Docker socket.
- Its only way out is a proxy that lets each step reach only its own hosts, and DNS inside answers nothing.
- A Claude or Codex API key never enters the container: the agent holds a placeholder, and the proxy puts the real key in on the way out.

### Your agents, your stack

- **Claude, Codex or Cursor** for each role, as `runtime:model:effort`, and each person can pick their own.
- **GitHub or GitLab**, with Jira, Confluence and Google Drive for tickets.
- **Your project's rules:** Each step is a Markdown skill, and your `.swarmloop.json` and `AGENTS.md` shape the work.
  Databases and other services your tests need will run beside the checks, from your project's own container files *(coming soon)*.

## Screens

<p align="center">
<a href="docs/images/swarmloop-run-planner.png"><img src="docs/images/swarmloop-run-planner.png" width="49%" alt="A run: its steps from plan to CI, and its planner answering a reviewer"></a>
<a href="docs/images/swarmloop-run-epic.png"><img src="docs/images/swarmloop-run-epic.png" width="49%" alt="An epic: its parts with their state, order, time and cost"></a>
</p>

<p align="center"><b>A run</b>: every step, and its planner answering a reviewer &nbsp;·&nbsp; <b>An epic</b>: its parts with their state, time and cost</p>

## One agent, or swarmloop

<img src="docs/images/compare.svg" width="100%" alt="One agent in your terminal against swarmloop: you plan the work, run one session, run and read checks, look at UI changes and restart it yourself, while swarmloop plans with you, runs many tasks in their own containers, sends anything red back to the agent, holds UI changes against approved pictures, rebases and waits out limits and outages, keeps Claude and Codex API keys outside the agent and records every token and dollar">

## swarmloop builds swarmloop

<img src="docs/images/figures.svg" width="100%" alt="237 pull requests merged into swarmloop since 25 November, none by hand; 322 runs merged in 30 days and 0 failed; 6,690 of 6,699 numbered requirements met; a median task costs $3.65 and takes 65 minutes">

swarmloop's code changes through swarmloop: its own backlog plans each pull request, writes it, checks it, reviews it and merges it.
One person runs that backlog: says what a milestone is for, approves the tasks and answers the questions that reach the top.

<img src="docs/images/self-build.svg" width="100%" alt="Pull requests merged into swarmloop's main per day from 26 November to 19 December, 231 in all, between 0 and 24 a day, none by hand">

## Numbers

Measured on the server that builds swarmloop, over the 30 days to 19 December.

<img src="docs/images/returns.svg" width="100%" alt="Sent back to the agent in 30 days: 492 times by reviewers, 446 by checks and 183 by CI, 1,121 in all">

<img src="docs/images/numbers.svg" width="100%" alt="In 30 days: 683 tasks finished and 0 failed; 700 messages from people, about one per finished task; 1,121 times sent back to the agent before a person looked; an epic with its parts costs $41.95 and takes 8.8 hours at the median">

[Metrics](docs/metrics.md) says what each figure counts, and the dashboard's Statistics page shows them for your own server.

## Documentation

- **[Getting started](docs/getting-started.md)**: what swarmloop needs, install, update, connections and a first task.
- **[Connections](docs/connections.md)**: GitHub, GitLab, the model runtimes, Jira, tokens for a server without a browser, and a team login.
- **[Project environment](docs/project-environment.md)**: a project's `.swarmloop.json`, the sandbox and its network, screens and browser checks.
- **[How it works](docs/how-it-works.md)**: how a task flows from requirements to merge, what sends work back, epics, planners and reviewers.
- **[Philosophy](docs/philosophy.md)**: the principles swarmloop is built on.
- **[Configuration](docs/configuration.md)**: every server setting with its default.
- **[Metrics](docs/metrics.md)**: what swarmloop measures about its own work and where to read it.
- **[Troubleshooting](docs/troubleshooting.md)**: what each readiness item checks and what to do when it warns or fails.

For contributors: [ARCHITECTURE.md](ARCHITECTURE.md) is the one model of the code, [CONTRIBUTING.md](.github/CONTRIBUTING.md) says how to set up and send a change, and [AGENTS.md](AGENTS.md) holds the rules for every change.
See also [SECURITY.md](.github/SECURITY.md).

## License

swarmloop is licensed under the [Apache License 2.0](LICENSE).
