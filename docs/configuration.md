# Configuration

Every server setting is listed here with its default. [`defaults.env`](../defaults.env) is the one source of the names and the defaults, and this table follows it, group by group, in the same order.

To change a setting, copy its line from `defaults.env` into a `.env` file next to `compose.yml`, or set it in the shell.
A variable set in the shell wins over `.env`, and `.env` wins over `defaults.env`.
Restart the stack after a change: `docker compose up -d --wait`.
Settings → Server in the dashboard shows each value and where it comes from.

How long a finished run keeps its files, logs and transcripts, and an ended command of no run its record, is not an environment setting.
An admin chooses 3 days, 7 days, 30 days or Never in Settings → Server; the default is 7 days.
An installation that set the old `RETAIN_DONE_DAYS` to 3, 7, 30 or 0 (never) has it taken over once, at the first start of this version.

A project's own settings (its image, setup, checks, screens and design) are not here: they live in the project's `.swarmloop.json`, described in [Project environment](project-environment.md).

Times are in milliseconds unless the name says otherwise.
An agent entry is `runtime:model[:effort]`, with `runtime` one of `cursor`, `claude` or `codex` and `effort` one of `low`, `medium`, `high`, `xhigh` or `max`; a list is comma-separated, the first entry is used and the rest are the fallback order when a provider's limit stops the first.

| Setting | Default | What it does |
| --- | --- | --- |
| **Requirements and issue tracking** | | |
| `REQUIREMENTS_VIA` | `agent` | How the requirements record is built: `agent` or `direct`. Either way the server builds the record and the model does not rewrite it. |
| `ISSUE_TRACKER` | `jira` | The issue tracker that linked tickets are read from. Jira is the one that ships. |
| `JIRA_PROJECTS` | empty: every project on the Jira site | A comma-separated list of Jira project keys, such as `PROJ,OPS`. Only keys of these projects count as tickets in a prompt. |
| `GITLAB_BASE_URL` | `https://gitlab.com` | The address of your GitLab. Set it for a self-hosted GitLab. |
| `GITHUB_BASE_URL` | `https://github.com` | The address of your GitHub. Set it for GitHub Enterprise. |
| **Headless setup: credentials are normally set in Connections** | | |
| `GITHUB_TOKEN` | empty: no GitHub token from the environment | A GitHub token used when a person has no connection of their own: for scripts, CI and servers without a browser. |
| `GITLAB_TOKEN` | empty: no GitLab token from the environment | A GitLab token used when a person has no connection of their own. |
| `CURSOR_API_KEY` | empty: no Cursor key from the environment | A Cursor API key for the `cursor` runtime. |
| `ANTHROPIC_API_KEY` | empty: no Anthropic key from the environment | An Anthropic API key for the `claude` runtime. |
| `CLAUDE_CODE_OAUTH_TOKEN` | empty: no Claude subscription token | A Claude subscription token, made with `claude setup-token`, for the `claude` runtime. |
| `CODEX_AUTH` | empty: no Codex subscription login | The Codex subscription login (the content of `~/.codex/auth.json`, base64) used as the starting point for the `codex` runtime. If both this and `CODEX_API_KEY` are set, this one wins. |
| `CODEX_API_KEY` | empty: no Codex API key | An OpenAI API key for the `codex` runtime, billed per token. |
| `JIRA_BASE_URL` | empty: Jira is not connected from the environment | The address of your Jira site, such as `https://your-team.atlassian.net`. |
| `JIRA_EMAIL` | empty: no Jira email from the environment | The email you sign in to Atlassian with. |
| `JIRA_API_TOKEN` | empty: no Jira token from the environment | An Atlassian API token for that email. |
| **Pipeline limits and maintenance** | | |
| `MAX_RETURNS` | `10` | How many times the checks, the reviewers and the commit step may send a run back to implement before the run stops and asks its planner. |
| `MAX_PIPELINE_RETURNS` | `6` | How many times a red CI pipeline may send a run back to implement. It has its own count. |
| `MAX_LAUNCHES` | `3` | How many times one agent visit is launched before it fails. |
| `CHECKS_PARALLEL` | empty: the machine decides | An upper bound on check commands at once on the whole server, across all runs, when it is set. Empty, a container starts when its memory need fits the room, which is Docker's memory less `RESERVE_MEMORY_GB`, and a check command stays within the cores it names (four when it names none). The rest wait in line. |
| `AGENTS_PARALLEL` | empty: the machine decides | An upper bound on agent containers of the steps, the reviewers and the conflict agents at once on the whole server, when it is set. Empty, an agent starts when its memory need fits the room, which is Docker's memory less `RESERVE_MEMORY_GB`, and the agents together stay within Docker's CPUs. The planner's containers run on top and wait for no place. |
| `RESERVE_MEMORY_GB` | `2` | Memory in GB of the Docker host kept free for the server and the dashboard. A sandbox container may take at most the memory Docker has minus this reserve. Docker's own memory is set in Docker itself, and the server reads what Docker reports. |
| `LIMIT_COOLDOWN_MIN` | `60` | Minutes a runtime stays out of use after its provider reports a usage limit with no reset time. |
| `STOP_GRACE_S` | `10` | Seconds a container gets to stop when a run is stopped, before it is killed. |
| `RECONCILE_MS` | `60000` | How often the server looks for runs whose owner died. |
| `MERGE_WATCH_MIN` | `5` | Minutes between looks at finished runs for a merged or closed merge request. |
| `RECOVER_WAIT_MS` | `600000` | How long a run waits after a restart for a container left by the dead server to exit before it is killed. |
| `MIN_FREE_GB` | `10` | Free disk space in GB below which old runs are cleaned up and then steps are held back. |
| `DOCKER_PRUNE` | `true` | Once a day, remove dangling Docker images and build cache older than 24 hours. |
| `MAX_RUN_USD` | `100` | Dollars one run may spend, its one budget. When it is reached the next automatic start waits; a person's Resume runs past it. |
| `STEP_USD_MAX` | empty: no cap | Dollars one step may spend. |
| `STEP_TOKEN_MAX` | empty: no cap | Tokens one step may use. A step that reaches it is stopped. |
| `IDLE_TIMEOUT_MS` | `900000` | How long an agent may be silent before it is killed (15 minutes). |
| `LOOP_REPEAT` | `4` | How many times in a row the same command may fail before the agent gets one hint. That many more ends the step. |
| `SANDBOX_EGRESS` | `proxy` | `proxy`: all sandbox traffic goes through the egress proxy. `open`: per-host networks without the proxy, for debugging only. |
| `SANDBOX_DOCKER_RUNTIME` | empty: Docker's default runtime | The Docker runtime of the sandboxes, such as `runsc` for gVisor. |
| `PROJECT_HOSTS_ALLOW` | empty: every host under the built-in ceiling | A comma-separated list of host names a project's `hosts` may name. A host outside it is refused. Code hosts, model API hosts, local addresses and IP addresses are always refused. |
| `TICK_MS` | `15000` | How often a running pipeline is looked at. |
| `REQUIREMENTS_TIMEOUT_MS` | `600000` | The time limit of the requirements step (10 minutes). |
| `RESEARCH_TIMEOUT_MS` | `900000` | The time limit of the research step (15 minutes). |
| `PLAN_TIMEOUT_MS` | `1200000` | The time limit of the planning steps (20 minutes). |
| `BACKLOG_PLAN_TIMEOUT_MS` | `3600000` | The time limit of one backlog planner turn (1 hour). |
| `IMPLEMENT_TIMEOUT_MS` | `5400000` | The time limit of one implement launch (90 minutes). |
| `CODE_REVIEW_TIMEOUT_MS` | `900000` | The time limit of a code review (15 minutes). |
| `MERGE_REQUEST_TIMEOUT_MS` | `600000` | The time limit of the merge request step (10 minutes). |
| `PIPELINE_TIMEOUT_MS` | `1800000` | How long the pipeline step waits for CI to finish (30 minutes). |
| `PIPELINE_START_TIMEOUT_MS` | `180000` | How long the pipeline step waits for CI to start when the code host names no cause (3 minutes). |
| **Ordered runtime:model[:effort] agent lists. Subtask agents work at medium; plan, implement and review work at high** | | |
| `AGENTS_PLAN` | `claude:claude-opus-5-5:high` | Agents of the plan role: research, plan, plan improve and the merge request text. Each person can override it in Settings. |
| `AGENTS_IMPLEMENT` | `claude:claude-sonnet-5-5:high` | Agents of the implement role: implement, implement improve and rebase conflicts. Each person can override it in Settings. |
| `AGENTS_REVIEW` | `claude:claude-opus-5-5:high` | Agents of the review role: every code reviewer and the review report. Each person can override it in Settings. |
| `AGENTS_SUBTASK_PLAN` | `claude:claude-sonnet-5-5:medium` | The plan role for a run that has a parent. Empty: the main plan role. |
| `AGENTS_SUBTASK_IMPLEMENT` | `claude:claude-sonnet-5-5:medium` | The implement role for a run that has a parent. Empty: the main implement role. |
| `AGENTS_SUBTASK_REVIEW` | `claude:claude-sonnet-5-5:medium` | The review role for a run that has a parent. Empty: the main review role. |
| `AGENTS_BACKLOG_PLAN` | `claude:claude-opus-5-5:high` | Agents of the backlog planner, plan role only. Empty: the main plan role. |
| `AGENTS_READ` | `claude:claude-haiku-5-5:medium` | The reader list: agents that read for another agent, read only, one per runtime. An agent uses the first entry of its own runtime. Empty: no reader anywhere. The reader's requests count in the run's cost. |
| `READ_ROLES` | `backlog,research,plan,plan-improve,plan-answers` | The roles that read through the reader list: `backlog`, `research`, `plan`, `plan-improve`, `plan-answers`, `code-review`, `code-review-report`, `implement`, `implement-improve`. Add the reviewers and implement to turn them on. Empty: no role. |
| `BACKLOG_CHAT_CONTEXT_SHARE` | `0.5` | The share of the model's context, from 0 to 1, past which a backlog planner chat starts anew from the state brief. |
| `EPIC_EFFORT` | `high` | Lifts only the planning of an epic's parent (its plan improve pass after the split, its answers to its tasks and its merge request text) up to this effort. It never lowers an agent's effort. Empty: off. |
| `EPIC_REPLAN_EVERY_MERGE` | `true` | `true`: after every merged task the epic's planner looks at it before the tasks that depend on it start. `false`: only when the task differs from its plan. |
| `SPLIT` | `auto` | `auto`: the planner may split a big task into tasks of an epic. `off`: it never does. It is set per server, not per run. |
| `SPLIT_MAX_TASKS` | `48` | The most tasks a split plan may have. |
| `RUNS_PARALLEL` | empty: half of Docker's CPUs, at least 1 | An upper bound on how many runs work at once on the whole server: a backlog task, a part of an epic and a run started by hand alike. A run holds a place while a step of it is going or while its start is accepted and not taken up yet. A run in its pipeline step (waiting for CI), an epic while the server's pass over its parts runs, and every other wait hold none. |
| **Paths and server addresses** | | |
| `SWARMLOOP_ROOT` | empty: found automatically | Where the server's own files are, when it cannot find them. |
| `SWARMLOOP_REPOS` | empty: every repository in the checkouts volume | A comma-separated list of repository folder names. The server only works in these; a run that names another repository is refused. |
| `SWARMLOOP_PUBLIC_URL` | `http://127.0.0.1:3921` | The address of the dashboard. The API and the dashboard answer only to `127.0.0.1`, `localhost`, this host and the compose names; any other host name gets a 421. |
| `RENDERER_CDP_URL` | `http://198.19.0.3:9222` | The address of the renderer's DevTools endpoint on the render network. Every step that needs a picture attaches to it. |
| `SWARMLOOP_API_PORT` | `3920` | The port the API listens on. |
| `SWARMLOOP_API_HOST` | `127.0.0.1` | The address the API listens on. Without a login provider the server refuses to start on any other address. |
| `SWARMLOOP_BUILD_VERSION` | empty: the version the image was built with | The version shown as the server's version. It is set by the image: a release image carries its release version; an image built from a clone reads the tag at HEAD, or else the short commit hash. |
| `SWARMLOOP_BUILD_REVISION` | empty: the commit the image was built from | The commit shown as the server's revision, only when it differs from the version. It is set by the image: an image built from a clone reads the short commit hash. It also identifies the server in the checks fingerprint: checks that passed or failed under another revision count as new. |
| `SWARMLOOP_SOURCE_URL` | empty: the address the image was built with | The address of the source repository, set by the image. |
| `SWARMLOOP_ENV_FILE` | empty: the `.env` next to `compose.yml` | A settings file to use in place of that `.env`. It is read only from the environment the server starts in. |
| `SWARMLOOP_REGISTRY` | empty: local images | The registry the sandbox images are pulled from. |
| `SWARMLOOP_VERSION` | `latest` | The release of the images to run. Set it, for example to `0.2.0`, to stay on one release. |
| `SWARMLOOP_UID` | `1000` | The user ID the sandbox containers run as. |
| `GIT_AUTHOR_NAME` | empty: the name in the clone's git configuration | The name swarmloop commits as. |
| `GIT_AUTHOR_EMAIL` | empty: the email in the clone's git configuration | The email swarmloop commits as. Set both when a clone has none. |
| **Authentication** | | |
| `GITHUB_OAUTH_CLIENT_ID` | empty: no GitHub login button | The client ID of a GitHub OAuth App. The login page shows a button for each provider that has both its ID and its secret. |
| `GITHUB_OAUTH_CLIENT_SECRET` | empty: no GitHub login button | The client secret of that GitHub OAuth App. |
| `GITLAB_OAUTH_CLIENT_ID` | empty: no GitLab login button | The client ID of a GitLab application. |
| `GITLAB_OAUTH_CLIENT_SECRET` | empty: no GitLab login button | The client secret of that GitLab application. |
| `SWARMLOOP_ALLOW` | empty: a person who can push to a repository this server works on | Who may log in, comma-separated: `github:<user>`, `github-org:<org>`, `gitlab:<user>`, `gitlab-group:<group>`. A non-empty list works as written. |
| `SWARMLOOP_TOKEN` | empty: no token | A personal API token from Settings → API tokens, for scripts. A value set before personal tokens existed becomes the first admin's token. |
| `SWARMLOOP_SECRET` | empty: a key is made in `data/secret` | The secret that stored credentials are encrypted with. |
| **Database** | | |
| `DATABASE_HOST` | `postgres` | The host of the PostgreSQL server. |
| `DATABASE_PORT` | `5432` | The port of the PostgreSQL server. |
| `DATABASE_NAME` | `swarmloop` | The name of the PostgreSQL database. |
| `DATABASE_USER` | `swarmloop` | The PostgreSQL user. |
| `DATABASE_PASSWORD` | empty: made at the first start | The PostgreSQL password. When it is empty, the stack makes a random password at the first start and keeps it in the volume `swarmloop-database-password`. Set it before the first start: PostgreSQL keeps the password its volume was made with. |
| `DATABASE_PASSWORD_FILE` | empty: no file | A file that holds the PostgreSQL password, read when `DATABASE_PASSWORD` is empty. `compose.yml` sets it to the file its `database-password` service writes. |
| `DATABASE_POOL` | `10` | The size of the connection pool. |
