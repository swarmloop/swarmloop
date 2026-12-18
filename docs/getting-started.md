# Getting started

This page takes you from an empty machine to a first merge request: what swarmloop needs, how to install and update it, how to connect a code host and a model, how to describe a project, and how to start a first task.
[How it works](how-it-works.md) tells what happens to a task after you start it, and [Configuration](configuration.md) lists every server setting.

## What swarmloop needs

- **Docker Engine 26 or newer**, with Docker Compose.
  Everything runs in containers: the server, the dashboard, the egress proxy, the renderer and one fresh sandbox for every agent visit and every check command.
- **Cores and memory for every agent visit and every check command.**
  The server runs at most `AGENTS_PARALLEL` agent containers (default 4) of the steps, reviewers and conflict agents, with the planner's on top, and `CHECKS_PARALLEL` check commands (default 3) at once.
  Your project's own tools decide what one of them takes: a visit that only edits files is light, and a check command that runs a whole test suite is heavy.
  To size Docker:
  - Memory: about 2 GB for the server and the dashboard, plus what one agent visit takes times `AGENTS_PARALLEL` plus the planner's containers, plus what one check command takes times `CHECKS_PARALLEL`.
  - Cores: every CPU but two (macOS and its file sharing need them) given to Docker Desktop. swarmloop starts a check command when the cores it names are free (four when it names none) and fewer than `CHECKS_PARALLEL` commands run, and gives each command those cores as its own.
  - On a smaller machine, lower `AGENTS_PARALLEL` and `CHECKS_PARALLEL`.
    The Readiness list shows the server's stalls when the machine is short: see [Troubleshooting](troubleshooting.md#server-stalls).
- **A model account for each runtime you use**: Claude, Codex or Cursor.
  See [Runtimes](#runtimes).
- **A code host token or app**: GitHub or GitLab.
  See [GitHub and GitLab](#github-and-gitlab).

A sizing example from one TypeScript repository, measured as the 90th percentile of the peak per agent visit and per check command: one agent visit took 1.7 GB and up to 3 cores, and up to 6 GB when the agent ran the project's whole test suite itself; one check command took 3.3 GB and up to 3.7 cores, and the heaviest took 6 GB and 5 cores.
With the defaults that is about 19 GB for the work plus 2 GB for the server and the dashboard, so Docker was given about 20 GB.
Your project will differ.

## Install

You need Docker.
No `.env`, no Jira and no CI are needed to start.
The database lives in the Docker volume `swarmloop-postgres`.
Its password is made at the first start and kept in the Docker volume `swarmloop-database-password`.
To choose it, set `DATABASE_PASSWORD` in `.env` before the first start, since a later value no longer matches the database.
The rest of the data (each run's folder with its logs, backups and secrets) lives in the Docker volume `swarmloop-data`.
A release ships `compose.yml` and `move-to-volumes.sh`, the script for the one-time move of an older install.
Install the latest release into an empty folder, which pulls the images:

```sh
mkdir swarmloop && cd swarmloop && curl -fsSLO https://github.com/swarmloop/swarmloop/releases/latest/download/compose.yml && docker compose up -d --wait && echo "swarmloop is ready: $(docker compose exec -T dashboard node -p process.env.SWARMLOOP_PUBLIC_URL)"
```

The commands print the dashboard's address once the stack is ready: [http://127.0.0.1:3921](http://127.0.0.1:3921) by default.
The installation folder can sit anywhere; it does not need to be next to your repositories.
Repositories come in through **New run** and **New backlog** (clone or create) as swarmloop's own clones in the `swarmloop-checkouts` volume, and run worktrees live in the `swarmloop-worktrees` volume, so nothing a run writes lands in a folder of the host.

To change a setting, copy its line from [`defaults.env`](../defaults.env) into a `.env` next to `compose.yml`, or set it in the shell.
A variable set in the shell wins over `.env`, and `.env` wins over `defaults.env`.
[Configuration](configuration.md) lists them all. `SWARMLOOP_HOME`, `UID` and `COMPOSE_FILE` are Compose controls, not server settings. `SWARMLOOP_HOME` is where an old `data/` folder is looked for.

### Build from a clone

```sh
git clone https://github.com/swarmloop/swarmloop && cd swarmloop && docker compose up -d --wait && echo "swarmloop is ready: $(docker compose exec -T dashboard node -p process.env.SWARMLOOP_PUBLIC_URL)"
```

Compose reads `compose.override.yml` next to `compose.yml` and builds the images from the checkout.
The server reports the tag at HEAD as its version, or else the short commit hash. `docker/sandbox/build.sh` builds the three agent images and the `swarmloop-egress` proxy image by hand, and `compose.override.yml` builds them too.
Run it again after you update swarmloop.
Docker reuses its cache, so to get newer agent CLIs and certificates run `docker/sandbox/build.sh --fresh`; every few months is enough.
Each image keeps its whole CLI under `/opt/swarmloop`, so swarmloop can mount the CLI into a project's image.

### Update

From a release folder, one command downloads the latest `compose.yml` and pulls the images.
While the folder still holds an old `data/` folder, it also fetches `move-to-volumes.sh` and runs the move, see [Move an existing install into the volumes](#move-an-existing-install-into-the-volumes), before it starts the services:

```sh
curl -fsSLO https://github.com/swarmloop/swarmloop/releases/latest/download/compose.yml && docker compose pull && { [ ! -d data ] || { curl -fsSLO https://github.com/swarmloop/swarmloop/releases/latest/download/move-to-volumes.sh && docker compose down && bash move-to-volumes.sh; }; } && docker compose up -d --wait && echo "swarmloop is ready: $(docker compose exec -T dashboard node -p process.env.SWARMLOOP_PUBLIC_URL)"
```

From a clone:

```sh
git pull && docker compose up -d --build --wait && echo "swarmloop is ready: $(docker compose exec -T dashboard node -p process.env.SWARMLOOP_PUBLIC_URL)"
```

- To stay on one release, set `SWARMLOOP_VERSION` in `.env`, for example `0.2.0`.
- If your `.env` still has a `COMPOSE_FILE=compose.yml:compose.build.yml` line, delete it: that file is gone, and Compose refuses to start while the line is there.
- An install whose database was made before the stack made its own password sets `DATABASE_PASSWORD` in `.env` to the password its database was made with, the default of its earlier `compose.yml`, before it updates.
  Otherwise the stack makes a new random password while PostgreSQL keeps the one its volume was made with, so the server no longer reaches its database and the stack does not start.
  To recover, set `DATABASE_PASSWORD` that way and start the stack again.
- Before it migrates the database, the server runs a `pg_dump` into `/app/data/backups` in the data volume and keeps the last 3.
  List the backups with `docker compose exec server ls /app/data/backups` and copy one out with `docker compose cp server:/app/data/backups/<file> .`.
  Each run's files are in the volume too, in `/app/data/runs/<run>`, its logs in `/app/data/runs/<run>/logs`; list and copy them the same way.
  The first start of this version moves an older install's files once: chat sessions and launch counts go into the database, agent outputs of runs within the retention become stored events, logs and agent homes move into the run's folder, and the files of runs past the retention are removed.
  An older version refuses a database a newer one migrated and names the backup.
- To go back: run `docker compose down`, then `docker compose up -d --wait postgres`, so that only PostgreSQL runs.
  `docker compose down` removed the server container, so copy the chosen `.dump` out of the data volume with `docker compose run --rm --no-deps -v "$PWD":/out --entrypoint cp server /app/data/backups/<file> /out/`.
  Restore it into the `swarmloop` database with `docker compose exec -T postgres pg_restore --clean --if-exists -U swarmloop -d swarmloop < <file>`.
  Then set the older `SWARMLOOP_VERSION`, one that runs on PostgreSQL, and run `docker compose up -d`.
- An install that still keeps its data, worktrees or checkouts in folders of the host moves them once; see [Move an existing install into the volumes](#move-an-existing-install-into-the-volumes).
  A new install needs nothing.
- An install that still has `data/swarmloop.sqlite` moves it into PostgreSQL once; see [Move an existing database into PostgreSQL](#move-an-existing-database-into-postgresql).

### Move an existing install into the volumes

Older installs kept `data/`, the worktrees and the checkouts in folders of the host.
The move copies them into the volumes `swarmloop-data`, `swarmloop-worktrees` and `swarmloop-checkouts` once, and a rerun changes nothing.
The server refuses to start until the move is done while the old `data/` folder still holds the database; `docker compose logs server` shows why.

From a clone:

```sh
docker compose down && bash scripts/move-to-volumes.sh && docker compose up -d --wait
```

From a release folder, one command fetches the new `compose.yml` and `move-to-volumes.sh`, stops the stack, moves and starts it:

```sh
curl -fsSLO https://github.com/swarmloop/swarmloop/releases/latest/download/compose.yml && curl -fsSLO https://github.com/swarmloop/swarmloop/releases/latest/download/move-to-volumes.sh && docker compose down && bash move-to-volumes.sh && docker compose up -d --wait
```

The host folders are left as they are.
Delete the host `data/` folder once swarmloop runs from the volume, and delete `CHECKOUTS_ROOT` from `.env`.
A new install needs nothing.

### Move an existing database into PostgreSQL

The first start of this version copies `data/swarmloop.sqlite` into PostgreSQL before the server listens.
A move cut by a restart starts over at the next start.
The file is left as it was and can be removed once the server runs.

## Connect a code host and a model

Open the dashboard and go to **Connections**.
Each connection belongs to the person who made it, is tested before it is saved and is stored encrypted (with `SWARMLOOP_SECRET`, or a key made in `data/secret` in the data volume).
Every run then uses the connections of the person who started it.
The server starts without a model key, and the Readiness list shows which runtime still needs one.

### GitHub and GitLab

- **GitHub.** **Connect GitHub** makes a private GitHub App from a manifest, on the account that owns your repositories.
  After the app is made, the page asks you to install it on the repositories, and the login comes after the install.
  A private app can be installed only on its owner, and only that account or the members of the owning organization can sign in to it: add outside collaborators to the organization instead. **Replace app** (for the person who made the app and for admins) starts the same flow again; the old app keeps working until GitHub returns the new one, and only then are the connections made through the old app removed.
  Their runs wait until those people log in again.
- **GitLab.** **Connect GitLab** takes a personal access token first, the quickest way: create one at `<GITLAB_BASE_URL>/-/user_settings/personal_access_tokens` (for example `https://gitlab.com/-/user_settings/personal_access_tokens`) with the scopes `read_user`, `api` and `write_repository`, and paste it.
  A team that wants OAuth registers an application instead, see [For a team](#for-a-team).
- **Headless.**
  For scripts, CI and servers without a browser, set `GITHUB_TOKEN` or `GITLAB_TOKEN` (and `GITLAB_BASE_URL` for a self-hosted GitLab).
  The server picks the host whose host name equals the checkout's `origin`, and the same token fetches the base branch.
  A run on an SSH origin stops at prepare without a token.
  The server commits as the clone's own `user.email`; if the clone has none, set `GIT_AUTHOR_NAME` and `GIT_AUTHOR_EMAIL`.

A person's own connection is used first, and an environment token is only the fallback.
A run whose token was revoked waits until its starter reconnects.

<details>
<summary><strong>GitLab token permissions</strong></summary>

Create `GITLAB_TOKEN` from [Personal access tokens](https://gitlab.com/-/user_settings/personal_access_tokens): **Generate token** → **Fine-grained token**, scoped to the group that owns the repositories.
Grant only these permissions:

| Resource | Permission |
| --- | --- |
| Code | Download, Push |
| Pipeline | Read |
| Job | Read |
| Merge request | Read, Create, Update |

**Code: Download** is the git read.
A rebase fetches the remote source branch with this token.
Without Download, GitLab refuses the fetch: `This operation requires a fine-grained personal access token with the following project permissions: [Code: Download].` **Code: Push** is the git write the server uses once the reviewers pass.
Your role on each project still has to be at least Developer.

</details>

<details>
<summary><strong>GitHub token permissions</strong></summary>

Create `GITHUB_TOKEN` from [Fine-grained personal access tokens](https://github.com/settings/personal-access-tokens): **Generate new token**.
The resource owner is the account or organization that owns the repositories.
Repository access is only the repositories a run pushes.
Grant only these permissions:

| Resource | Permission |
| --- | --- |
| Contents | Read and write |
| Pull requests | Read and write |
| Actions | Read |
| Workflows | Read and write |
| Metadata | Read |

**Contents: Read and write** is the git read and the git write.
A rebase fetches the remote source branch with this token, and that fetch uses the read half.
The write half is what the server uses once the reviewers pass.
Your account still has to be able to push to each repository. **Workflows: Read and write** is required when a commit creates or changes a file under `.github/workflows`.
Without it GitHub rejects the push: `refusing to allow a Personal Access Token to create or update workflow ... without workflow scope`.
GitHub shows the token once.

</details>

### Runtimes

Each role names its agents as `runtime:model` pairs, with `runtime` one of `cursor`, `claude` or `codex`: `AGENTS_PLAN`, `AGENTS_IMPLEMENT` and `AGENTS_REVIEW`, and their subtask, backlog and reader siblings (see [Configuration](configuration.md)).
Change a list and restart the server: the next step uses that agent.
A step whose agent runs on another runtime than its stored chat opens a new chat with the full brief.

- An agent can add how hard it works, `runtime:model:effort`, with `effort` one of `low`, `medium`, `high`, `xhigh` or `max`, the same words for every runtime.
  Without it the agent runs at its runtime's default; a level the runtime or model does not support is refused at start-up or in Settings.
  Each person can choose agents per role in **Settings** for their own runs; the choice is read when a run starts and kept on the run.
- Dollars come from the vendor's published price list, which the server stores and refreshes once a day.
- **Claude**: in **Connections**, sign in with your Claude account or paste an API key.
  For a headless server set `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`, to use your Claude subscription) or `ANTHROPIC_API_KEY` (from [Claude Console](https://platform.claude.com/settings/keys)).
- **Cursor**: in **Connections**, paste an API key from the [Cursor dashboard](https://cursor.com/dashboard), **API Keys** (it uses your Cursor plan, so there is no separate API bill), or set `CURSOR_API_KEY`.
  Switch `AGENTS_PLAN`, `AGENTS_IMPLEMENT` and `AGENTS_REVIEW` to `cursor:<model>`.
- **Codex**: switch the three lists to `codex:<model>`.
  In **Connections**, sign in with ChatGPT or paste an API key.
  - Subscription (ChatGPT Plus or Pro, no API bill): on your own machine run `codex login`; on a server without a browser run `codex login --device-auth`.
    Then put the file in `.env` as one line: `CODEX_AUTH=$(base64 -w0 ~/.codex/auth.json)` (macOS: `base64 -i ~/.codex/auth.json | tr -d '\n'`), pasted as the value, not as a command.
    The file is a password: never commit it, never share it.
    Use this login only for swarmloop: a ChatGPT login can be refreshed from one place at a time, so also running `codex` with it on your laptop would log the server out.
  - API key instead: `CODEX_API_KEY` from the [OpenAI platform dashboard](https://platform.openai.com/api-keys), billed per token.
    If both are set, `CODEX_AUTH` wins.
  - The server keeps the login in `data/codex/` of the data volume, which survives restarts, and refreshes it itself every few days. `CODEX_AUTH` in `.env` is only the starting point: it is used again only when you change its value.
    Nothing to do by hand, unless the log says `Codex login expired`: then run `codex login`, paste the new value into `CODEX_AUTH` and restart the server.
  - A quick check: start a run with the three lists on `codex:<model>`; the first step answers if the login works.
- **Subscriptions and automated use.**
  A subscription (Claude, ChatGPT or Cursor plan) has usage windows, and swarmloop stops using a runtime for the rest of a window when its CLI reports the limit (see `LIMIT_COOLDOWN_MIN`).
  Whether a plan may drive a CLI unattended is the provider's rule, not swarmloop's: read [Anthropic's terms](https://www.anthropic.com/legal), [OpenAI's terms of use](https://openai.com/policies/terms-of-use/) and [Cursor's terms of service](https://cursor.com/terms-of-service) before you run a subscription login unattended.
  The API-key settings (`ANTHROPIC_API_KEY`, `CODEX_API_KEY`) are the metered, automation-friendly path.
  A subscription login is for your own use on your own server, not one plan shared by a team.

How an agent runtime plugs in is in [Integrations](../architecture/integrations.md).

### Jira, Confluence and Google Drive

Only for prompts that name a ticket.
A prompt without a ticket number never calls Jira.

- Connect Jira in **Connections**: the site URL, your email and an API token from [Atlassian API tokens](https://id.atlassian.com/manage-profile/security/api-tokens) (**Create API token**).
  For a headless server set `JIRA_BASE_URL` (such as `https://your-team.atlassian.net`), `JIRA_EMAIL` and `JIRA_API_TOKEN`.
- Put a Jira key in the prompt, or use it as the run key. swarmloop pulls the description, acceptance criteria, comments, attachments, the epic, linked issues and one level of subtasks.
  Confluence pages on the same site and Google Drive documents, sheets, slides and files are copied into the requirements record.
  The agent gets a brief of that record, not raw JSON.
- `JIRA_PROJECTS` is a comma-separated list of project keys, such as `PROJ,OPS`.
  Only keys of these projects count as tickets in a prompt.
  Empty means every project that exists on the site.
- Jira is the tracker that ships.
  How another tracker plugs in is in [Integrations](../architecture/integrations.md).

## A project's environment and `.swarmloop.json`

Without any file the agent works as it would anywhere: it writes code and CI is the judge.
Describe the project's environment, and the implementation agent works inside it with your toolchain and checks its own work before the reviewers see it.
Give one of these; swarmloop reads the first it finds on the committed branch:

1. `.swarmloop.json` in the repository root:

   ```json
   {
     "version": 1,
     "image": "node:22-bookworm-slim",
     "setup": "npm ci",
     "checks": ["npm run lint", "npm test"],
     "cache": ["/home/sandbox/.npm"]
   }
   ```

   | Key | Meaning |
   | --- | --- |
   | `image` | The image to work in. Give this or `dockerfile`, not both. |
   | `dockerfile` | A file under `.swarmloop/` that builds the image, with `.swarmloop/` as its build context. |
   | `setup` | One command that installs dependencies. Optional. |
   | `checks` | Commands the agent must run and see pass before it finishes. Optional. Each entry is a command string, or `{ "run", "name"?, "paths"?, "browser"?, "artifacts"?, "cores"?, "browserCores"? }`: `name` is the short name the dashboard shows, `paths` are git pathspecs relative to the repository, and a command with `paths` runs only when the run's change touches them. A command that passed earlier in the run on the same files under its `paths` is skipped with `passed on these files at <time>`; so is a command without `paths` that passed earlier in the run on the very same tree. `"browser": true` makes it a browser check (see below); `artifacts` is the folder it writes screenshots, videos and traces to, `test-results/` by default. `cores` is the cores the command uses, four when absent, and all of Docker's CPUs when it is more than Docker has. `browserCores` is the cores a browser check's browser uses on the renderer while it runs, two when absent, and only for a check with `"browser": true`. |
   | `docs` | Git pathspecs of files that no check reads unless its own `paths` name them, such as documentation. Optional. A change only there no longer runs the commands with `paths`; a command whose `paths` name the file still runs, and commands without `paths` still run on every change. |
   | `cache` | Absolute paths below `/home/sandbox/` that survive between runs, such as a package-manager cache. |
   | `network` | `registries` (default): the agent may install and upgrade packages itself. `setup`: only the setup reaches the registries, and the agent gets the model API alone. Choose `setup` when dependencies should change only by hand. Optional. |
   | `hosts` | Extra host names the project's steps may reach, within the ceiling `PROJECT_HOSTS_ALLOW` sets. Optional. |
   | `git` | The project's rules for branch names, commit messages and merge request titles. Optional. |
   | `screens` | The screens of the project, how to serve them and how to sign in. See [Screens and design](#screens-and-design). Optional. |
   | `design` | Where the project's design rules and mockups are and who approves a mockup. See [Screens and design](#screens-and-design). Optional. |

2. `.devcontainer/devcontainer.json`, if the project already has one: `image`, or `build.dockerfile` with `build.context`, and `onCreateCommand`, `updateContentCommand` and `postCreateCommand` as the setup.
   Add the checks as `"customizations": { "swarmloop": { "checks": ["npm test"] } }`, and `"network": "setup"` there too if you want it. `features` and Docker Compose are not supported yet: put those tools in the Dockerfile.

How it runs:

- The image is pulled once, or built from the committed Dockerfile and reused until a file in its build context changes.
  It must be Debian or Ubuntu based and have `bash`, because the Claude and Cursor CLIs need glibc; Alpine images do not work for them, and Codex is one static binary that starts anywhere.
  From a clone, `scripts/agent-env-probe.sh <image>` tells you whether an image works.
  If it does not, the step stops and says so.
- `setup` runs before implementation, in the project image, with the package registries and no model key.
  A successful setup is reused.
  A failure stops the step with its exit code and last lines; Resume retries setup.
- `implement` and `implement-improve` run in the image, with the agent CLI mounted read-only from its own image.
  The agent may run any command in its worktree: tests, lint, type checks and the package manager, so it can add or upgrade a dependency.
  The lockfile it writes is committed with the code.
  The sandbox's limits are in [Sandbox and network](../architecture/sandbox-and-network.md).
- After `implement-improve`, the `checks` step runs every declared check in each repository's project image, without network or model credentials.
  It has no agent.
  Up to `CHECKS_PARALLEL` commands run at once on the whole server, each on the cores it names, and the rest wait in line (`waiting for a free check slot (<n> ahead)`).
  All of them run: a failure does not stop the others.
  When any failed, one return lists every failed command with its repository, exit code and the last lines of its output, and the run goes back to `implement`.
  The full output of every command is kept in the data volume under `data/`, and its CPU and memory are sampled like the agent's.
- A command without a `name` is shown by a short label made from it (at most 24 characters), unique within the repository.
  A command with `paths` runs only when the run's diff against its base touches one of them; otherwise it is skipped with `no change under <paths>`, except when the last return named it.
  A change outside every `paths` list runs every command with `paths`, unless it lies under `docs`.
  A command that passed earlier in the run on the same files under its `paths` is skipped with `passed on these files at <time>`, and so is a command without `paths` that passed earlier in the run on the very same tree.
  When CI fails in a job named like a command that its paths skipped on the same commit, the return says `<name> was skipped by its paths`.
  Checks must be executable shell commands, without placeholders.
  Without declared checks there is no local completion gate; CI remains the final judge.
  The rules of checks are in [Checks and the project environment](../architecture/checks-and-the-project-environment.md).
- The reviewers and CI come after it.
  CI stays the final judge.
  The environment is frozen during a run: an explicit Rebase refreshes it from the new base commit, including its Dockerfile, and reruns setup.
  Uncommitted or feature-branch manifest edits do not replace these trusted checks.
- A change to the environment files is proven before it can merge.
  The checks build the image from the changed files and run the setup in it, also in a repository whose base has no environment yet (there the changed files' setup runs with no extra hosts and no checks).
  Only the image comes from the changed files: the base's setup, hosts and network stay.
  A build or a setup that fails returns the run to `implement` with its output, as a failed check does.
- When the environment on the base does not build, a run whose plan changes the environment files works without the image, in the agent image with the base's hosts and network, and its checks build the changed image.
  Any other run waits (`waits for the environment of <repository> to build`) until main's environment builds again, and then goes on by itself after a rebase.
  A backlog's planner is told once which file broke the build and adds the fix task first; nobody has to change main by hand.
- Keep it the same as CI: the same image or version, and one command, such as `npm run check`, that both CI and `checks` call.
- Project containers receive their own small Git metadata files (HEAD, refs, index and config) over the checkout's objects, mounted read-only, so tools can read tracked files and diffs even in linked worktrees.
  Host configuration, remotes, credentials and hooks are not mounted.
- Planning and read-only review limits belong to those stages; they are not implementation requirements.
  Implementation and Resume receive the current environment's execution rules.
  Without a project environment, the agent keeps the local test restriction.
  Explicit task restrictions are preserved, and a conflict with a required check is reported.

### The sandbox and its network

Every model step and every check runs in a fresh container that the server starts for the step and removes when it ends.
[Sandbox and network](../architecture/sandbox-and-network.md) holds the rules; this is what it means for a project.

- **Disk.**
  Only this run's worktrees are mounted, and reviewers get them read-only.
  Home, `~/.ssh` and other repositories are not there.
  A worktree holds only what is in git and what the run wrote; secrets never enter it, they live in Connections and reach an agent as its environment.
- **Process.**
  Never root: a launch as root is refused.
  All Linux capabilities are dropped, `no-new-privileges` is set, the root filesystem is read-only and the container gets at most 256 processes.
  There is no Docker socket, so it cannot start another container.
  The sandboxes share the host kernel: with gVisor installed on the Docker host, `SANDBOX_DOCKER_RUNTIME=runsc` gives each one a kernel of its own, so a kernel bug does not reach the host.
- **Network.**
  A step that names no hosts runs with `--network none`.
  Every other step runs on `swarmloop-sandbox`, an internal Docker network with no route out.
  Its only exit is the `swarmloop-egress` proxy container, which the server starts by itself.
  Before a container starts, the server writes a policy for that container's address: which hosts it may reach.
  The proxy refuses everything else.
  - A model step reaches only its vendor's API.
    Implementation and setup may also reach package registries: npm, Yarn, PyPI, Go, RubyGems, crates.io, Packagist, Maven and Gradle.
    Setup also reaches GitHub release downloads and `nodejs.org`, where packages with native code fetch their prebuilt binaries; the agent does not, because `github.com` also takes pushes.
    With `"network": "setup"` in `.swarmloop.json` only the setup reaches the registries.
  - Only HTTPS on port 443 passes, plus plain HTTP to those same hosts.
    The container gets `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY`, `NODE_USE_ENV_PROXY` and `JAVA_TOOL_OPTIONS`, so npm, pip, Go, Composer, cargo, Node and Gradle go through the proxy.
    Maven ignores these: give it a `<proxy>` for `198.18.0.2:3128` in `settings.xml`.
    A tool that ignores them is not let out at all, because there is no other route.
    DNS inside the sandbox answers nothing: the proxy resolves names, so DNS cannot carry data out either.
  - A refused request is logged: `docker logs swarmloop-egress` shows the address and host.
    If a project needs another host, name it in `hosts` (within `PROJECT_HOSTS_ALLOW`), or set `SANDBOX_EGRESS=open` for a while to check.
    That brings back per-host networks without the proxy, which do not filter by host, so use it for debugging only.
- **Model key.**
  Claude (API key or `CLAUDE_CODE_OAUTH_TOKEN`) and Codex with `CODEX_API_KEY` get a placeholder key, and their API address points at the proxy.
  The proxy replaces the placeholder with the real key, so the agent cannot print it, send it anywhere or leave it in a file.
  A Cursor key and a Codex ChatGPT login (`CODEX_AUTH`) cannot be replaced this way, so those stay in the container, but they can only reach their own vendor.
- **What the proxy can't stop.**
  The proxy only sees host names, not what is sent to them.
  An agent that wants to leak code could publish it to a package registry under an account of its own. `"network": "setup"` closes that for the agent, though the setup can still reach the registries.
  Keep secrets out of the worktree.
- **Lifetime.**
  The step time limit, silence longer than `IDLE_TIMEOUT_MS` or a token ceiling kills the container.
  It never outlives its step.
  The Jira, GitLab and GitHub tokens stay in the server process.

CI configuration is committed like other project files when the task requires it; explicit deny paths still apply.
CI can execute changed workflows and scripts on push or when a pull request or merge request is created, before human review.
Keep privileged secrets and deployment credentials behind protected branches or environments and required approvals, restrict job-token permissions and isolate runners used for unreviewed code.
Human review before merge does not by itself protect earlier CI execution.

A project also puts its own rules in an `AGENTS.md` at the repository root; every step of every runtime gets that file, for every repository of a run.
The instructions for every step are Markdown files in `skills/` of swarmloop, and a project may tailor them.

### Screens and design

A project that has a user interface names its screens in `.swarmloop.json` under `screens`, with how to serve the app and how to sign in. `screens.build` names an optional build that runs before `serve` starts the app, so a slow build never counts against the time the app has to start answering. swarmloop ships one renderer, a browser in its own container, and every step that needs a picture draws it there: a plan can carry a mockup, and the reviewers look at the pages the brief asks to check instead of judging them from code alone.
A run captures nothing unless its brief names pages by their names in `screens.pages`; a page in the config has a name, a path and sizes.
The screens may name `schemes`, `light` and `dark`, and every page and mockup is drawn at each size in each of them; without it they are drawn in light only.

- `design` names the project's design rules (`DESIGN.md` by default), the folder of its mockups (`design/mockups/` by default) and who approves a mockup: `person` (the default), `planner` or `agent`.
- A mockup must be approved before the work that builds on it goes on.
  With `person`, the question reaches a person; with `planner`, the planner above the run decides (in a backlog's run, the backlog planner), and with `agent` the implementing agent does.
- Only a plan writes the mockups folder, and a page the run builds from a mockup its plan drew is judged against that mockup by look.
- How this fits the flow is in [How it works](how-it-works.md#screens-judged-by-looking).

### Browser checks

A check with `"browser": true` needs `screens`.
It runs with the app served by `screens` and with swarmloop's browser attached, and gets two variables: `SWARMLOOP_CDP_URL`, the CDP endpoint of a browser context of its own, and `SWARMLOOP_APP_URL`, the address of the app.
It needs no browser of its own.
After each check, its `artifacts` folder is moved into the run, so the screenshots, videos and traces become files of the run.

- Playwright Test: a fixture attaches to the browser, and `baseURL` comes from the app address.

  ```ts
  // playwright.config.ts
  export default defineConfig({ use: { baseURL: process.env.SWARMLOOP_APP_URL } });

  // in the test file
  const test = base.extend<object, { browser: Browser }>({
    browser: [
      async ({ playwright }, use) => {
        const browser = await playwright.chromium.connectOverCDP(process.env.SWARMLOOP_CDP_URL ?? '');
        await use(browser);
        await browser.close();
      },
      { scope: 'worker' },
    ],
  });
  ```

- TesterArmy e2e: connect with `web({ connect: { cdpEndpoint: () => process.env.SWARMLOOP_CDP_URL } })` and run `npx e2e run --strict-cache` with `E2E_TELEMETRY_DISABLED=1`.
  Commit the cache folder; the check runs no model.

A browser check that passes on one run and fails on another is named flaky in the run.

## Your first backlog and first task

1. Open the dashboard and, in **Connections**, connect your code host (GitHub or GitLab) and a model for the runtime your `AGENTS_*` lists name (Claude by default).
   The start page shows what a run needs: Docker, images, disk, folders, ports and your keys. **New run** stays off while an item says `fail`, and the item says what to do ([Troubleshooting](troubleshooting.md) has one entry for each).
2. Connect a repository.
   In **New backlog** (or **New run**) pick a repository from your code host; swarmloop clones it into its own `swarmloop-checkouts` volume, or creates it. `SWARMLOOP_REPOS` narrows the list to the clones you name.
   A run `path` must lie inside one of those clones or inside the worktrees, and a run that names another repository is refused.
   The agent edits its own worktree, never your working copy.
3. Make a backlog.
   A backlog plans the work of your repositories with you: on **Backlogs**, **New backlog**, give it a name and a merge mode (**merge on green**, or **wait for my OK**), and add the repository.
   Then talk with its planner in the backlog's chat: it proposes milestones, requirements and tasks, and you answer or change them.
4. Start a task.
   On the board, **Run now** starts one task once its dependencies have merged, whatever the state of main and also in the active milestone, and **Run milestone** starts a milestone's tasks in order.
   For a single task without a backlog, click **New run**, pick a repository, choose which phases run, and describe the change; leave ticket numbers out unless the task is a Jira ticket.
   With **ci** ticked the server pushes a feature branch, opens a merge request and watches your pipeline; unticked, the run stops at commit and shows the file list, and nothing is pushed.
5. Follow it to its merge request.
   The run page shows the flow board and the conversation.
   Questions an agent cannot decide go to the run's planner first, and reach you only when no planner can answer them.
   When the reviewers and your pipeline are green, open the merge request, and read the diff.
   It is one that already passed its own checks.

Passing review and CI is a minimum bar, not proof that the change is right.
The reviewers run on the same family of models as the author, and green tests only show what the tests cover.
You still read the diff.

## What the main screens show

The left menu lists the runs, with a filter by key, and the top bar holds the readiness list, the theme (light, dark or system) and your account.
The **Planner** panel is on every screen: it opens the chat with the planner of the run or backlog you are looking at, and a dot says when it has something for you.
The panel updates live as each step runs.

- **Overview** (`/`).
  One calm screen of where the work stands: what runs now, whether a person is needed (**Needs you**), what got done lately, what it costs per task and per epic, and what sends work back.
  [Metrics](metrics.md) explains each figure.
- **Backlogs** (`/backlogs`).
  Every backlog with its progress, and **New backlog**.
- **A backlog** (`/backlogs/<name>`).
  The backlog as one board, grouped by milestone: every task a row with its order, title, state, dependencies, cost and time, and a task that split into subtasks opens to show them.
  Beside it are the backlog's planner chat, its requirements and its decisions, and **Add a repository**.
  A task that has not started is a planned run that waits for its turn.
- **A run** (`/runs/<key>`).
  The flow board (one card per step with its agent, tokens, cost and result), the conversation with the planner and the questions waiting for you, the logs, and the **Brief** on every run: what was asked, which a person may change while the run is open. **Run again** replays a step and lets you choose which later phases run; a replay never moves a run that is further ahead back.
  The same dialog adds another repository to an open run.
  Removing a run deletes its rows, its worktrees and its files, and asks first.
- **All history** (`/runs/<key>/history`).
  Everything a run kept: documents, prompts and responses, tokens by model, CPU and memory, loops and HTTP calls to the code host and the tracker.
  Anyone who can open the panel can open any run and see how the task was done.
- **Stats** (`/stats`).
  Spend, returns and why work came back, over a period, by step, with the backlog planner's own row.
- **Settings** (`/settings`).
  The agents per role and tier for your own runs, your API tokens, and the read-only server settings, grouped and described as in [Configuration](configuration.md).
- **Connections** (`/connections`).
  The code host, the model runtimes and Jira you connected, each with its test.
- **Login** (`/login`).
  Sign in with GitHub or GitLab, or with a GitLab personal access token.

## For a team

Put swarmloop on one machine.
Everyone who can open the panel sees the same runs, the same plans and the same bill.
The flow is the same for every ticket, and the limits on spend, tokens and returns are server settings, not a choice the agent makes.

### Login

The panel has a login with GitHub and with GitLab.
Nothing acts without a session or a personal API token.
People are members or admins, and the first person is an admin; an admin can make another person one, or take it back, as long as one admin stays.
A session lasts until 14 days pass without a visit, or until Logout.
Every run records who started it, and the run page shows it.

1. **GitLab, with a personal access token** (the first way, no application to make): on the login page, click **Create a token**, or open `<GITLAB_BASE_URL>/-/user_settings/personal_access_tokens`, make a token with the scopes `read_user`, `api` and `write_repository`, and paste it.
   **GitLab, with an application** (for a team that wants OAuth): open `<GITLAB_BASE_URL>/-/user_settings/applications`, add an application with the callback `SWARMLOOP_PUBLIC_URL` plus `/auth/gitlab/callback`, the scopes `read_user`, `api` and `write_repository`, and **Confidential** on, then paste its Application ID and Secret into the first-run form.
   Saving checks the application with GitLab and refuses a wrong one, naming the field to check.
   A stored application that GitLab rejects can be replaced with **Replace application**, on the login problem page and in Connections.
   **GitHub:** create an OAuth App on GitHub.
   Its callback is `SWARMLOOP_PUBLIC_URL` plus `/auth/github/callback`.
2. Put the id and secret in `.env`: `GITHUB_OAUTH_CLIENT_ID` and `GITHUB_OAUTH_CLIENT_SECRET`, `GITLAB_OAUTH_CLIENT_ID` and `GITLAB_OAUTH_CLIENT_SECRET`.
   The login page shows a button for each provider that has both.
3. Say who may log in with `SWARMLOOP_ALLOW`, comma-separated: `github:<user>`, `github-org:<org>`, `gitlab:<user>`, `gitlab-group:<group>`.
   Empty means a person whose own token can push to at least one repository this server works on, on the host they log in with; read access is not enough, and a refusal says `<host>:<login> can't push to any repository this server works on`.
   A plain GitHub OAuth App from `.env` keeps the owner of `GITHUB_TOKEN` as the default.
   A non-empty list works as written and only narrows or names people.
   Membership is checked once, at login, with the person's own token, which is not kept.
   A refused login names the account and the reason.

Scripts send a personal token from Settings → API tokens as `Authorization: Bearer <token>`.
Pausing the server is for admins, so a queue runner's token must be an admin's.

Without a login provider the server answers only on loopback and the panel works for one person on this machine.
A server that listens on another address without a provider refuses to start and says which variables to set.
The compose file publishes the ports on `127.0.0.1`: to reach them from other machines, set a provider and `SWARMLOOP_PUBLIC_URL`, then publish the ports on an address your team can reach.
Do not put this on the public internet.

The server mounts the Docker socket, so whoever controls the server controls the host.
Only let in people you would give that.
Report a security problem as [SECURITY.md](../SECURITY.md) says.
