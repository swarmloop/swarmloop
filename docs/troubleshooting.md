# Troubleshooting

The start page of the dashboard lists what a run needs, one item each, while an item warns or fails or the report cannot be read; the setup warning in the top bar leads to the same list.
An item reads **ready**, **warning** or **problem**, and says what was found and what to do. **New run** stays off while an item is a problem.
The checks only read: they pull no image, write to no remote and call no model.
The list is refreshed in the background about once a minute.

Settings named here are in [Configuration](configuration.md).
For how the server keeps itself healthy, see [The server process, health and readiness](../architecture/the-server-process-health-and-readiness.md).

## Docker

**What it checks.**
That swarmloop can talk to Docker, and that Docker Engine is version 26 or newer, which is the first that can mount a part of a volume.
When Docker answers, the item also shows how many CPUs and how much memory it has, and the room for sandbox work, which is Docker's memory less `RESERVE_MEMORY_GB`.
It says that the agents stay within Docker's CPUs, and names `AGENTS_PARALLEL` or `CHECKS_PARALLEL` when either is set as an upper bound.
Each check command takes the cores its check names, so fewer run at once when they name more cores.
Docker's memory is set in Docker itself.

**On fail.**

- `docker is not running`: start Docker, or mount the Docker socket into the server.
  With the install from `compose.yml` the socket is already mounted; look at `docker compose logs server`.
- `Docker Engine <version> cannot mount a volume subpath`: update Docker to Engine 26 or newer.

**On warn or a low count.**
Give Docker more CPUs and memory in Docker itself, or set a lower `AGENTS_PARALLEL` or `CHECKS_PARALLEL` to bound them.
See "What swarmloop needs" in [Getting started](getting-started.md).

## Platform

**What it checks.**
That the host is x64 or arm64.

**On fail.**
Use an x64 or arm64 host: other processor types are not supported.

## Images

**What it checks.**
That the images a run starts are on the machine: one agent image for each runtime your agent lists name, and the egress proxy's image.

**On fail.**
An image is missing.
Run `docker compose up -d` in the installation folder: it pulls them.
When you build from a clone, the images are built by the same command with `--build`.
The check does not pull anything by itself.

## Disk

**What it checks.**
The free disk space of the volumes swarmloop writes to, against `MIN_FREE_GB`.

- **Warning**: free space is below one and a half times `MIN_FREE_GB`.
  Free some space before long runs.
- **Problem**: free space is below `MIN_FREE_GB`.
  Old runs are cleaned first, and then steps are blocked until there is room.
  Free some disk space, or lower `MIN_FREE_GB`.

Done runs keep their files for the days an admin chose in Settings → Server (3, 7 or 30 days, or Never), and `DOCKER_PRUNE` removes unused images and build cache daily; choosing fewer days frees space sooner.

## Folders

**What it checks.**
That the folders a run writes to are writable by the user the sandbox runs as (`SWARMLOOP_UID`) or by the server's user, and that the Docker daemon can see each of them, as a volume or as a path of the host.

**On fail.**

- `<folder> has another owner` or `is not writable`: change the owner of the folder to the user named in the message and make it writable.
- `<folder> has no path the Docker daemon can see`: mount the folder from the host, and mount the Docker socket.

A folder that does not exist yet is fine: it is created on the first run.

## Ports

**What it checks.**
The API port (`SWARMLOOP_API_PORT`) and the dashboard port.
Each must be free or answered by swarmloop itself, including the dashboard's "the server is busy" answer when the API is slow.

**On fail.** `<name> port <n> is used by another process`.
Stop that process, or change the port.
The dashboard is published on the address `compose.yml` names.

**On warn.** `<name> port <n>: the server did not answer within 1.5 s` means the server was too busy to answer itself in time.
Check again, and see [Server stalls](#server-stalls) if it repeats. `<name> port <n> could not be checked (<code>)` means the check itself failed with that error.
Check again.

## Model key

**What it checks.**
That each runtime your agent lists name has a credential: your own connection first, then the server's setting.
Which runtimes count comes from your own choice in Settings when you made one, else from the server's `AGENTS_*` lists.

**On fail.**
The item says which runtime is missing and links to its card on the **Connections** page.
Open **Settings → Connections** and connect it: sign in, or paste an API key.
The server starts without a key; only runs that use the runtime wait for it.
Without a browser, set the runtime's key in `.env` as described under "Runtimes" in [Connections](connections.md#runtimes).

## Git token

**What it checks.**
That a run can publish.
A person connected to GitHub or GitLab in Connections is enough.
Otherwise, for each code host whose token is set in `.env` (`GITHUB_TOKEN`, `GITLAB_TOKEN`), swarmloop makes one free, read-only call that asks whom the token belongs to.

- **Warning, `no code host token is set`**: connect GitHub or GitLab in **Connections** to publish.
  The item links there.
  Runs can still be planned and reviewed.
- **Warning, `<token> could not be checked`**: the host did not answer.
  Check the network and the base URL (`GITHUB_BASE_URL`, `GITLAB_BASE_URL`).
- **Problem, `<token> was rejected`**: the host refused the token.
  Replace it with a valid one with the permissions "Getting started" lists.

## Backlog pass

**What it checks.**
Whether the last pass over the backlogs failed.
The item shows `The backlog pass works`, or a warning while the pass fails: `The backlog pass fails since <time>: <first line> (<error id>)`.
It names since when the pass fails, the first line of the error and the error id.

**On warn.**
Look the error id up in the server log, where its whole stack is written.
Fix the data or the cause it names, for example a task field of the wrong type, through a PATCH on the task.
While the pass fails, no task starts and no task is merged.
The next pass that works clears the item.

## Server stalls

**What it checks.**
Whether the server itself stopped for a moment in the last hour, because it or the whole machine ran short of CPU or memory.
The item shows only when there was a stall, as a warning: `The server stalled <n> times in the last hour, <n> s in all`, with the kinds of stall.

**On warn.**
Give Docker more CPUs or memory in Docker itself, or set a lower `AGENTS_PARALLEL` or `CHECKS_PARALLEL` to bound them.
The item opens the Statistics page with **Server stalls** chosen, where the stalls are counted by day or hour.
Slow requests and live updates are also named in the server's log; see "Slow lines" in [Metrics](metrics.md#slow-lines).
