<div align="center">

<br>
<img src="dashboard/public/logo.svg" alt="swarmloop logo: a sailboat inside a loop arrow" width="112">

# swarmloop

[![CI](https://github.com/swarmloop/swarmloop/actions/workflows/ci.yml/badge.svg)](https://github.com/swarmloop/swarmloop/actions/workflows/ci.yml)

<p>
  <a href="LICENSE"><img alt="License: Apache 2.0" src="https://img.shields.io/badge/license-Apache%202.0-blue.svg"></a>
  <img alt="Agents: Cursor, Claude, and Codex" src="https://img.shields.io/badge/agents-Cursor%20%7C%20Claude%20%7C%20Codex-6fbf96.svg">
  <img alt="Runs on Docker" src="https://img.shields.io/badge/runs%20on-Docker-2496ED.svg?logo=docker&logoColor=white">
  <img alt="Built with NestJS and Next.js" src="https://img.shields.io/badge/built%20with-NestJS%20%2B%20Next.js-e0234e.svg">
</p>

[Quick start](#quick-start) · [Documentation](#documentation) · [Releases](https://github.com/swarmloop/swarmloop/releases)

</div>

swarmloop takes a ticket or a prompt and walks a coding agent through requirements, research, a plan and implementation.
Then the work has to earn your attention: your project's own checks run, three reviewers read the diff and any finding sends it back to the agent, and only when they agree does the server commit, push a branch, open a merge request and watch your pipeline.
You open the merge request when the reviewers and every check in your pipeline have passed.

![One real swarmloop run through planning, implementation, checks, three reviewers and CI.
Checks sent it back to implement once, code review twice and the pipeline once, then it merged.](swarmloop-pipeline.png)

![swarmloop over 30 days: 286 runs, 99% merged, and work sent back 922 times by checks, reviewers and CI before a person had to look.](swarmloop-stats.png)

## Key points

- **Work has to pass before it reaches you.**
  The project's checks, three reviewers (requirements, code and behavior) and your CI judge every change, and a finding or a red job sends the work back to the agent.
- **A locked container around every step.**
  An agent or a check reaches only its own worktrees and, through a proxy, only its own hosts.
  Model keys never enter the container.
- **Planners first, a person last.**
  A run, an epic and a backlog each have a planner.
  A question goes up the chain of planners and reaches you only when none can answer it.
- **Everything is recorded.**
  Every prompt, document, diff, review, token and dollar is kept in one PostgreSQL history, and spend, returns and waits are shown on the dashboard.
- **Your agents, your code host.**
  Cursor, Claude or Codex, and GitHub or GitLab, with Jira, Confluence and Google Drive for tickets.
  Runs work in parallel, each in its own worktree and branch.

## Quick start

You need Docker Engine 26 or newer.
No `.env`, no Jira and no CI are needed.
Install the latest release into an empty folder, which pulls the images:

```sh
mkdir swarmloop && cd swarmloop && curl -fsSLO https://github.com/swarmloop/swarmloop/releases/latest/download/compose.yml && docker compose up -d --wait && echo "swarmloop is ready: $(docker compose exec -T dashboard node -p process.env.SWARMLOOP_PUBLIC_URL)"
```

The commands print the dashboard's address once the stack is ready: [http://127.0.0.1:3921](http://127.0.0.1:3921) by default.
Open it, connect your code host and a model in **Connections**, and start a first task.
[Getting started](docs/getting-started.md) takes it from there.

## Documentation

- [Getting started](docs/getting-started.md): what swarmloop needs, install, update, connections, a project's `.swarmloop.json`, a first backlog and task, and the screens.
- [How it works](docs/how-it-works.md): how a task flows from requirements to merge, what sends work back, epics, planners, reviewers and how a question travels.
- [Philosophy](docs/philosophy.md): the principles swarmloop is built on.
- [Configuration](docs/configuration.md): every server setting with its default.
- [Metrics](docs/metrics.md): what swarmloop measures about its own work and where to read it.
- [Troubleshooting](docs/troubleshooting.md): what each readiness item checks and what to do when it warns or fails.

For contributors: [ARCHITECTURE.md](ARCHITECTURE.md) is the one model of the code, [CONTRIBUTING.md](CONTRIBUTING.md) says how to set up and send a change, and [AGENTS.md](AGENTS.md) holds the rules for every change.
See also [SECURITY.md](SECURITY.md).

## License

swarmloop is licensed under the [Apache License 2.0](LICENSE).
