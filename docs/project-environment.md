# Project environment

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
   | `checks` | Commands the agent must run and see pass before it finishes; optional. |
   | `docs` | Git pathspecs of the documentation files. Optional. |
   | `cache` | Absolute paths below `/home/sandbox/` that survive between runs, such as a package-manager cache. |
   | `network` | `registries` (default): the agent may install and upgrade packages itself. `setup`: only the setup reaches the registries, and the agent gets the model API alone. Choose `setup` when dependencies should change only by hand. Optional. |
   | `hosts` | Extra host names the project's steps may reach, within the ceiling `PROJECT_HOSTS_ALLOW` sets. Optional. |
   | `git` | The project's rules for branch names, commit messages and merge request titles. Optional. |
   | `screens` | The screens of the project, how to serve them and how to sign in. See [Screens and design](#screens-and-design). Optional. |
   | `design` | The project's design rules and who approves a picture of a page. See [Screens and design](#screens-and-design). Optional. |
   | `services` | The project's own containers (a database, a cache, a legacy system) that run beside its checks, its screens and the implementing agent: `compose` names the repository's compose file and `use` the services to start, with their extras. See [Services](#services). Optional. |
   | `architecture` | Which check holds each rule of the architecture standard. See [Architecture section](#architecture-section). Optional. |

   A `checks` entry is a command string, or an object with `run` and these keys, each optional:

   - `name` is the short name the dashboard shows.
   - `paths` are git pathspecs relative to the repository, and a command with them runs only as [Checks](#checks) says.
   - `"browser": true` makes it a browser check, see [Browser checks](#browser-checks).
   - `artifacts` is the folder it writes screenshots, videos, traces and reports to; a browser check uses `test-results/` by default, and any check may name one.
   - `cores` is the cores the command uses: four when absent, and all of Docker's CPUs when it is more than Docker has.
   - `browserCores` is the cores a browser check's browser uses on the renderer while it runs: two when absent, and only for a check with `"browser": true`.
   - `services` lists the services of `services.use` the command needs: `[]` starts none, and without the key all of them start.

2. `.devcontainer/devcontainer.json`, if the project already has one: `image`, or `build.dockerfile` with `build.context`, and `onCreateCommand`, `updateContentCommand` and `postCreateCommand` as the setup.
   Add the checks as `"customizations": { "swarmloop": { "checks": ["npm test"] } }`, and `"network": "setup"` there too if you want it. `features` and Docker Compose are not supported yet: put those tools in the Dockerfile.

How it runs:

- The image is pulled once, or built from the committed Dockerfile and reused until a file in its build context changes.
  It must be Debian or Ubuntu based and have `bash`, because the Claude and Cursor CLIs need glibc; Alpine images do not work for them, and Codex is one static binary that starts anywhere.
  If the image does not work, the step stops and says so.
- `setup` runs before implementation, in the project image, with the package registries and no model key.
  A successful setup is reused.
  A failure stops the step with its exit code and last lines; Resume retries setup.
- `implement` and `implement-improve` run in the image, with the agent CLI mounted read-only from its own image.
  The agent may run any command in its worktree: tests, lint, type checks and the package manager, so it can add or upgrade a dependency.
  The lockfile it writes is committed with the code.
  The sandbox's limits are in [The sandbox and its network](#the-sandbox-and-its-network).
- After `implement-improve`, the `checks` step runs every declared check in each repository's project image, without network or model credentials.
  It has no agent.
  Commands run at once on the whole server, each on the cores it names, as far as the memory of the machine allows: a check and its services are one need that fits in the room beside what runs, or the check waits with none of its services started.
  `CHECKS_PARALLEL` is an upper bound when it is set, and empty by default.
  The rest wait in line (`waiting for a free check slot (<n> ahead)`, or `waiting for memory: needs <x> GB, <y> GB free`).
  Checks and agents share one line order for the memory, so a large start gets its room though small ones keep coming.
  All of them run: a failure does not stop the others.
  When any failed, one return lists every failed command with its repository, exit code and the last lines of its output, and the run goes back to `implement`.
  A services failure is said once, first in the return, with its service, its repository, its commit, its path (the Dockerfile of a build, else the compose file) and docker's output.
  No command is named as its cause: each command that needed the services is in the return, and implement runs each of them again.
  The full output of every command is kept with the run, and a log that is cut says how many lines are left out.
  Its CPU and memory are sampled like the agent's.
- A command without a `name` is shown by a short label made from it (at most 24 characters), unique within the repository.
  Checks must be executable shell commands, without placeholders.
  Without declared checks there is no local completion gate; CI remains the final judge.
  The rules of checks are in [Checks](#checks).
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
- Project containers can read tracked files and diffs even in linked worktrees, as [What is mounted](#what-is-mounted) says.
- Planning and read-only review limits belong to those stages; they are not implementation requirements.
  Implementation and Resume receive the current environment's execution rules.
  Without a project environment, the agent keeps the local test restriction.
  Explicit task restrictions are preserved, and a conflict with a required check is reported.

## Checks

Checks have no network.
A plain check, one with no `services` and no browser, runs with no network at all.
A check that starts services runs on an internal network of its own with no route out, where its command reaches its services and the call that runs commands in them, and nothing else.
A browser check is served its app on a network of its own, which has no route out either.
Its browser reaches the app on every port, a WebSocket included.
The browser reaches other hosts only over HTTPS on port 443 or over plain HTTP, and only the `screens.hosts` that `PROJECT_HOSTS_ALLOW` allows.
A check has no Docker socket, so nothing it runs can start another container.
What needs the network, such as installing or upgrading a package, fetching a dependency or looking up known security holes, does not work in a check and runs in CI.
CI runs every command of the checks and may run more.
A command that does not pay for itself in a run's checks runs in CI only: the project decides which, and CI keeps every job it has.
The agent's shell has a network, unlike a check, so a command that passes there does not prove that the check passes.
Each command records when it waited for a place, when it started and when it ended, and the cores it holds, with its browser's cores.
A browser check's renderer CPU is sampled as well, and stored with the visit.
The files a check leaves in its artifacts folder are kept with the run when they are images, videos, traces (`.zip`), pages (`.html`, `.htm`), data (`.json`) or text (`.txt`, `.md`, `.log`, `.csv`).
Other file kinds in that folder are counted and not kept.
A folder that is missing, or that leads out of the worktree, keeps nothing.
A command with `paths` runs only when the run's diff against its base touches one of them; otherwise it is skipped with `no change under <paths>`, except when a failed pipeline named it and it has not passed in the run since.
A checks return forces nothing, and the implement step's rerun of a failed command follows the same rule.
A command with `paths` that passed earlier in the run on the same files under those `paths` is skipped with `passed on these files at <time>`.
A command without `paths` that passed earlier in the run on the very same tree is skipped with `passed on these files at <time>`.
Neither skip applies to a command that a failed pipeline named and that has not passed in the run since.
A change to `services` or to the compose file they name runs the command again, even when its `paths` are untouched.
When CI fails in a job named like a command that its paths skipped on the same commit, the return says `<name> was skipped by its paths`.

## What is mounted

A step or check that works on a repository gets its worktree, at the commit under test.
An implementing step may write in its worktree; reviewers get it read-only.
The agent CLI is mounted read-only from its own image.
An agent step gets the run's log folder at `/work/logs`, read-only, where a cut log is kept in full.
`/work/brief` holds the skills of a step that has a brief, and among them `skills/project-environment.md`, this contract.
Each `cache` folder of `.swarmloop.json` is mounted writable in the project's containers and is kept between runs; nothing else of a container survives from one run to the next.
Project containers receive their Git metadata (HEAD, refs, index and config) read-only, over the checkout's objects.
Host configuration, remotes, credentials and hooks are not mounted.
A service gets each repository folder it mounts as a volume filled from the commit under test, a new named volume for each step or check, and any single file it names, copied in from that commit.
When a service has `clock`, the project's container sees the clock file at `/swarmloop/clock/now`.
A service with `code` has its copy at `/swarmloop/services/<name>` in the project's container.
Secrets never enter a worktree: they reach an agent as its environment.

## The sandbox and its network

Every model step and every check runs in a fresh container that the server starts for the step and removes when it ends.
This section says what the sandbox means for a project; a check's network is in [Checks](#checks).

- **Disk.**
  This run's worktrees are mounted, and reviewers get them read-only; the other mounts are listed in [What is mounted](#what-is-mounted).
  Home, `~/.ssh` and other repositories are not there.
  A worktree holds only what is in git and what the run wrote; secrets never enter it, they live in Connections and reach an agent as its environment.
- **Process.**
  Never root: a launch as root is refused.
  All Linux capabilities are dropped, `no-new-privileges` is set, the root filesystem is read-only and the container gets at most 256 processes.
  There is no Docker socket, so it cannot start another container.
  A service of `services` is the one container that keeps its image's user; see [Services](#services).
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

## Architecture section

A project that has checks names, in `architecture`, the check that holds each rule of the standard.
Its shape is `{ "version": 1, "has": [...], "rules": { "<rule id>": <entry> } }`.
`has` lists what the project has now: `database`, `api`, `accounts`, `pages`, `jobs` and `outside-services`.
`rules` has one entry for each rule that applies to the version and to `has`, and also the entry of a rule that holds in this repository for a thing of another repository of the product, even when `has` lacks the kind.
A project with an empty `has` writes only the rules that always apply, and those for a thing of another repository of the product.
An entry has one of three forms:

- `{ "check": "<name>", "proof": "<file>" }`: the shown name of a check of the project, or a list of names when a suite is split by area and each of them must run.
  The proof is a test file of the repository, given as a path relative to its root.
  What a proof is, and how it is given, is defined by the architecture standard, `architecture-standard.md` of the plan skill.
- `{ "review": "<why no check can hold it>" }`: a rule that no check can hold, or that the project has nothing yet for a check to hold.
  The change that brings the first such thing puts a check and a proof in its place.
- `{ "changed": "<the person's words>" }`: a rule the person took out, with no check and no proof.
  A rule changed in part keeps its check and its proof for the rest, and `AGENTS.md` names the part and whose words changed it.

The checks step reads the section of the changed files itself, with no command of the project, reads every entry of it, also one of a rule that does not apply, and returns the work to implement when:

- a change takes out the section its base had;
- a change gives a repository its first checks and the section is missing;
- a rule that applies has no entry;
- a named check does not exist, or two checks share its name;
- a proof is an absolute path, leaves the repository with `..`, or is not a file of the changed files.

The return names each problem.
A repository that had checks and never had a section is checked as before.

## Screens and design

A project that has a user interface names its screens in `.swarmloop.json` under `screens`, with how to serve the app and how to sign in.
`screens.build` names an optional build that runs before `serve` starts the app, so a slow build never counts against the time the app has to start answering.
swarmloop ships one renderer, a browser in its own container, and every step that needs a picture draws it there.
A plan draws the pictures of the pages the brief names that have no approved picture, and the reviewers look at the pages the brief asks to check instead of judging them from code alone.
A run captures nothing unless its brief names pages by their names in `screens.pages`; a page in the config has a name, a path and sizes.
The screens may name `schemes`, `light` and `dark`, and every page and every drawn picture is drawn at each size in each of them; without it they are drawn in light only.

- `design` names the project's design rules (`DESIGN.md` by default) and who approves a picture: `person` (the default), `planner` or `agent`; `mockups` is still accepted and read by nothing.
  `compare` is `pixels` or `eye`: with `pixels` a screenshot whose reference the same renderer took is compared by pixels, with `eye` every look is judged by eye; absent, each reference is judged by its kind.
  `tolerance` is the percent of pixels, 0 to 100 and 0.1 by default, that a screenshot may differ from a reference the same renderer took.
- A picture must be approved before the work that builds on it goes on.
  With `person`, the question reaches a person; with `planner`, the planner above the run decides (in a backlog's run, the backlog planner), and with `agent` the implementing agent does.
- Every approved picture is held against a real screenshot, a state's saved by the project's browser test as `looks/<page>/<state>-<width>x<height>-<scheme>.png` in its check's artifacts folder.

`screens` is read from the tree under test, and the tree is captured only when the settings file is uncommitted; otherwise the committed file is read.
A browser check's pass stands only while `screens` are unchanged.
Research first records the checked pages, and the plan owns them after that.
A listed page that `screens` does not name fails the checks, and the return names the two ways on: put it back in `screens.pages`, or have the plan take it off.
A part of an epic leaves such a page out of that failure when only its epic's approved picture asks for it, and not its own research or a picture of its own: the checks line names the page and says the epic checks it.
The plan, its improvement, an amending reply and the answer to a step's question may change the checked pages, each change with its reason, and the revision shows that reason.
A page with an approved picture or an approved drawing stays checked and cannot be taken off.
A drawing makes an approved look only for a page that is still checked.
A page taken off stays off through later plan visits; only a new research records the pages the brief names again.
An answer to a step's question only takes pages off, and it changes nothing else of the plan.

A page may state the answers of its own requests that are right although they are a refusal or empty, with `answers`: each line has the method, the path with its query, and the status, or `empty` for an empty answer below 400.

```json
"answers": [{ "method": "GET", "path": "/api/x", "status": 403 }, { "method": "GET", "path": "/api/list", "status": "empty" }]
```

A line counts only when the run's base states it or the brief names it.
A line that only the run's tree states is not counted, and the failure says so.
Any status of 400 or more fails a picture unless a counted line states it, and a stated answer that does not come fails the picture too.
A failure names the page, the request and the screens version it was read from.

## Browser checks

A check with `"browser": true` needs `screens`.
It runs with the app served by `screens` and with swarmloop's browser attached, and gets two variables: `SWARMLOOP_CDP_URL`, the CDP endpoint of a browser context of its own, and `SWARMLOOP_APP_URL`, the address of the app.
It needs no browser of its own.
The browser of a check or a capture reaches the app it serves on every port, a WebSocket included.
It reaches other hosts only over HTTPS on port 443, or over plain HTTP.
After each check, its `artifacts` folder is moved into the run, so the screenshots, videos, traces, HTML, JSON and text files become files of the run.
A kept folder with an `index.html` at its root is a report: the run page opens it in an isolated frame and offers the folder as one archive.
Checks that name the same folder take turns.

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

## Services

A project's database, cache or legacy system runs in containers of its own, beside its checks, its browser checks, its screens captures and the implementing agent.
The services are described in the repository's own compose file.
`services.compose` names that file, and it is a separate thing from a devcontainer.

```json
{
  "services": {
    "compose": "compose.yaml",
    "use": { "legacy": { "code": "/var/www", "clock": true }, "db": {} }
  }
}
```

The server reads the file with `docker-compose config` in a container with no network, and starts only the services named in `use`, with the services they depend on, and a check starts only the ones its entry selects.
`use` adds what compose has no word for: `code`, the path at which the service sees its throwaway copy, `clock`, which gives the service the clock file, and `repository` with `commit` for a system of another repository of the run, which the run's own repositories name and no other checkout of the server can be.

When they start and end:

- The services start before each check, browser check, screens capture and implementing agent, on a network of that step or check, under their names.
- A check starts the services its entry names in `services`, and none when the list is empty; a check without the key starts all of `use`.
- A screens capture and the implementing agent start all of `use`.
- They are removed when it ends, also when it fails.

What the server takes from the compose file:

- `image` or `build`, `environment`, `command`, `entrypoint`, `user` and `working_dir`.
- The build's `args`, `target` and `additional_contexts`, and the service's `platform` for its build and its pull.
- A build runs with BuildKit (`docker buildx build --load`), so a server run outside its image needs the buildx plugin on its docker client.
- A build's path context comes from the commit under test, a git address needs a full commit, `docker-image://` is allowed in `additional_contexts`, and anything else is refused.
- With `repository` and `commit` in `use`, the named context of that repository is its checkout at that commit, in place of an `additional_contexts` entry of the same name, while the main context and the Dockerfile stay with the repository that holds the compose file.
- The order of `depends_on`.
- Readiness: a healthcheck that is healthy, else a container port of `ports` or `expose` that answers, else running and not exited.
- A repository folder it mounts is a volume filled from the commit under test, and no host path reaches a service.
- Named volumes, which are new for each step or check.
- `tmpfs`, `shm_size`, `init`, `ulimits`, `platform` and `hostname`, each as its plain docker flag.
- A mount, a tmpfs entry, a secret or a config exactly at the clock directory or the code path is left out, because the server mounts those itself.
- A repository folder exactly at the code path stays, because it fills the copy, and a mount inside the code path stays too.

What the server leaves out:

- Published host ports, `networks`, `restart`, `container_name`, `profiles`, `labels`, `logging`, `deploy`, `pull_policy` and `x-` keys.
- `env_file` and `label_file`, which compose has already merged into `environment` and `labels`.

What the server refuses, naming the service and the key:

- A mount outside the repository and the Docker socket.
- `privileged`, `cap_add`, `devices`, `network_mode`, `pid` and `ipc`.
- `secrets` and `configs` outside the repository.
- A mount inside the clock directory, which docker cannot create under the read-only clock.
- A named volume's `subpath` or `nocopy` at any other path, which the run does not carry out.
- A variable with neither a value nor a default.
- Any other key with a value, and a build key other than `context`, `dockerfile`, `args`, `target` and `additional_contexts`.

How a service runs:

- It keeps its image's own user, root included, and its own entrypoint.
- It has no added capability, no host path, no Docker socket, no credential and no route out.
- No port is published to the host, so a service answers only on the network of its own step or check.
- It runs under a process cap and on the cores and memory of what it serves.

### The call

The project's container gets `SWARMLOOP_SERVICES_URL`.
One call runs a command in a service or restarts it, and the project's test harness has one function for it.

- `POST /exec` takes `{ service, args, input?, env?, timeoutMs? }` and answers `{ stdout, stderr, exitCode, timedOut }`.
  `timeoutMs` is 1 to 600000 ms, 60000 by default.
  The arguments run with no shell, so nothing is quoted or expanded.
  Each output is cut at 16 MiB, with a last line that says how much is left out.
- A command that runs out of its time restarts the service and answers exit code 124 with `the command ran out of its <n> s limit; service <name> was restarted`.
- `POST /restart` takes `{ service }` and answers `{ restarted: true }`.
- Refusals: 403 for a caller that is not the egress proxy, 404 for another path, 404 for a service that is not in this step or check, 400 naming the field, 413 for a body over 16 MiB, and 502 when docker fails.

In the repository's own CI there is no server.
There the same compose file is started with `docker compose up --wait`, and the function uses `docker compose exec` and `docker compose restart`.

### The copy

A service with `code` has a new copy of its code for each step and check, readable and writable by all.
The copy is filled from the service's image at its `code` path, and the service sees it there.
A repository folder that the compose file mounts exactly at that path fills the copy instead, from the commit under test.
The copy is never filled from the run's repository apart from that exact-path case.
A repository folder mounted inside the code path covers that part in the service only, so the copy the project's container sees at `/swarmloop/services/<name>` does not show it.
The project's container sees the copy at `/swarmloop/services/<name>`.
A test changes a service's code by editing the copy and restarting the service.
A change made in the copy does not reach the next step or check, which gets a new copy.

### The clock

`/swarmloop/clock/now` starts at `SWARMLOOP_NOW`, in the form `@YYYY-MM-DD HH:MM:SS`.
The clock file is made only when a service of the step or check has `clock`.
The project's container writes it, and a service with `clock` reads it through the faketime library of its own image: its Dockerfile installs the faketime package of its own distribution and sets `LD_PRELOAD`, and a `clock` service with no `LD_PRELOAD` in its image or compose file is refused.
A program that does not take its time from the C library is not moved by it: a Go program, or a legacy that takes its time from its database.
