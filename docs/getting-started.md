# Getting started

This page takes you from an empty machine to a first merge request.
[How it works](how-it-works.md) tells what happens to a task after you start it.

## What swarmloop needs

- **Docker Engine 26 or newer**, with Docker Compose.
- **Memory and cores.**
  Every agent step and every check command runs in a container of its own.
  On one TypeScript repository the defaults needed about 20 GB for Docker.
  On a smaller machine, lower `AGENTS_PARALLEL` and `CHECKS_PARALLEL`.
- **A model account**: Claude, Codex or Cursor.
- **GitHub or GitLab.**

## Install

```sh
mkdir swarmloop && cd swarmloop && curl -fsSLO https://github.com/swarmloop/swarmloop/releases/latest/download/compose.yml && docker compose pull && docker compose up -d --wait && echo "swarmloop is ready: $(docker compose exec -T dashboard node -p process.env.SWARMLOOP_PUBLIC_URL)"
```

The commands print the dashboard's address once the stack is ready: [http://127.0.0.1:3921](http://127.0.0.1:3921) by default.
All data lives in Docker volumes, and nothing a run writes lands in a folder of the host.
To change a setting, copy its line from [`defaults.env`](../defaults.env) into a `.env` next to `compose.yml`; [Configuration](configuration.md) lists them all.

### Update

From a release folder, the install command without `mkdir swarmloop && cd swarmloop && ` updates the stack.
It downloads the latest `compose.yml`, pulls the images and starts them.

```sh
curl -fsSLO https://github.com/swarmloop/swarmloop/releases/latest/download/compose.yml && docker compose pull && docker compose up -d --wait && echo "swarmloop is ready: $(docker compose exec -T dashboard node -p process.env.SWARMLOOP_PUBLIC_URL)"
```

To stay on one release, set `SWARMLOOP_VERSION` in `.env`.
Before it migrates the database, the server runs a `pg_dump` into `/app/data/backups` in the data volume and keeps the last 3.

## Connect a code host and a model

Open the dashboard and go to **Connections**.

- **GitHub**: **Connect GitHub** makes a private GitHub App on the account that owns your repositories, then asks you to install it on them.
- **GitLab**: paste a personal access token with the scopes `read_user`, `api` and `write_repository`.
- **A model**: sign in with your Claude account or paste an API key, sign in to Codex with ChatGPT or paste an API key, or paste a Cursor API key.
- **Jira** is optional, and only a prompt that names a ticket uses it.

The start page lists what a run still needs, and **New run** stays off while an item fails.
A subscription login is for your own use on your own server: whether a plan may drive a CLI unattended is the provider's rule, and API keys are the metered path.
Tokens for a server without a browser, the runtimes and a team login are in [Connections](connections.md).

## Describe your project

Without any file, the agent writes code and your CI is the judge.
Add `.swarmloop.json` to the repository root, and the agent works in your toolchain and runs your checks before the reviewers see the work:

```json
{
  "version": 1,
  "image": "node:22-bookworm-slim",
  "setup": "npm ci",
  "checks": ["npm run lint", "npm test"],
  "cache": ["/home/sandbox/.npm"]
}
```

Put the project's own rules in `AGENTS.md` at the repository root: every agent gets that file.
Every key, the sandbox and its network, screens and browser checks are in [Project environment](project-environment.md).

## Your first backlog and task

1. On **Backlogs**, click **New backlog**, give it a name and a merge mode (**merge on green**, or **wait for my OK**), and add a repository from your code host.
   swarmloop clones it into its own volume, or creates it.
2. Talk with the backlog's planner in its chat: it plans milestones and tasks with you, and makes a milestone with its tasks when you ask for it or agree to it.
   You can also make a milestone yourself: as the owner, click **+ New** over the milestones on the left, give a title and a goal, which may be empty, and click **Create**.
   Drag a task from **Up next** or from **Backlog items** onto a milestone on the left to put it last in that milestone, and drag it onto the **Backlog items** pill to take it out again.
   Below 900 px the list is in a drawer, so use **Move to** in the task's menu.
3. A milestone runs once it has a task and no other milestone is active, and **Run now** starts one task of the backlog items once its dependencies have merged.
   For a one-off change without a backlog, click **New run**, pick a repository and describe the change.
4. Follow it on the run page.
   Its header shows the time, cost, time left, returns and start of the run, and the board shows its steps.
   The panel under the board has the tabs **Status**, **Output**, **Planner** and **Brief & plan**, and an epic has a first tab, **Subtasks**.
   Each tab reads its data when you first open it and keeps it current after that.
   A question reaches you only when no planner can answer it.
   When the reviewers and your pipeline are green, read the diff.

Passing review and CI is a minimum bar, not proof that the change is right.
The reviewers run on the same family of models as the author, and green tests only show what the tests cover.
You still read the diff.

## For a team

Without a login provider, the server answers only on loopback and the panel works for one person on this machine.
For a team, set up a GitHub or GitLab login as [Connections](connections.md#login) says, and only then publish the ports on an address your team can reach.
The server mounts the Docker socket, so whoever controls the server controls the host.
Do not put it on the public internet.
