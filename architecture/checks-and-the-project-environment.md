# Checks and the project environment

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.
`docs/project-environment.md` is the contract of a run's environment, and each brief folder gets a copy of it as `skills/project-environment.md`.

**Target.**

`.swarmloop.json` gives:
- the image (a base image or a Dockerfile);
- the setup command;
- the checks, each with an optional name and the paths it covers, and `browser` when it is a browser check, `artifacts` when it leaves files, and `services` when it names the services of `use` it needs (`[]` for none, all of them without the key);
- `docs`, optional: git pathspecs of the documentation files;
- the cache folders;
- the network mode (`setup` keeps the agent off the registries);
- `screens`, when the project has pages a picture can be taken of: `build`, the optional command that builds the app before `serve` starts it, the command that serves the app in the check image on its own fixture data, its URL, the pages (each with its name, path and sizes), `schemes` (`light` and `dark`, `light` only when it is absent), how to sign in (none, a form, or a command that writes the browser's session state), `fonts` (font files of the repository) and `hosts` (outside hosts the pages may reach, never more than `PROJECT_HOSTS_ALLOW`, none by default).
  Every step reads `screens` from the tree under test through the one reader, `repositoryScreens`: the screen captures of plan, implement and checks, research's pages and the browser check.
  The tree is captured only when `.swarmloop.json` is uncommitted, and otherwise HEAD is read, so a run that changes `screens.build` or `screens.serve` is served with its own settings.
  A broken `.swarmloop.json` gives the screens of the last commit whose file parses, and none when no commit has one.
  The checks take the image, the Dockerfile and the services from the same tree, and the commands, setup, network and caches from the run's base;
- `services`, optional: `compose`, the path of the repository's own compose file, and `use`, the services of it to start, each with the extras compose has no word for: `code` (the path at which the service sees its throwaway copy), `clock` (it takes the clock file), and `repository` with `commit` for a system of another repository of the run, which no other checkout of the server can be;
- `design`: `rules` (the design rules file, `DESIGN.md` by default), `approval` (`person`, `planner` or `agent`), `compare` (`pixels` or `eye`) and `tolerance` (the percent of differing pixels, 0 to 100, 0.1 by default); `mockups` is accepted by the schema and read by nothing, as the two-step rule below says.
  The schema accepts `compare` and `tolerance`; the project's own screenshot compare and the requirements reviewer read them from `.swarmloop.json`, and no `.swarmloop.json` sets them until the second step of the two-step rule below.

A checks visit first checks that the run's head, with its uncommitted work, merges into its target, and moves the run by the automatic rebase of `base-moves-and-conflicts.md` when it does not, before any command.
A target that cannot be fetched is named in the visit, and the checks run on the current head.

A check runs:
- a command with `paths` runs only when the run's change touches its own `paths`, or when a failed pipeline named it and it has not passed in the run since (a return from the checks step forces nothing); a change outside every `paths` list runs no command with `paths` but those a failed pipeline named and that have not passed since, and the implement step's rerun of failed commands follows the same rule;
- a command without `paths` covers the whole tree and runs on every change of it, `docs` included;
- a browser check that keeps state files runs on every visit while the run has a state look, whatever its `paths` and the skips below say;
- only once per tree: the checks of a repository that already passed on the same tree, image and server revision (`SWARMLOOP_BUILD_REVISION`) are not run again as a whole; a server update ends that whole skip, and a repository with a command that a failed pipeline named and that has not passed in the run since is never skipped as a whole.
  Within a run, a command that passed earlier on the same files (a command with `paths`: the same files under its `paths`; a command without `paths`: the very same tree this visit starts on), under the same generation, image, command, setup, hosts and services (the services config and the compose file at the visit's tree), and that no failed pipeline forces (the rule for a command with `paths` above), is skipped with the reason `passed on these files at <time>`; a command whose start or pass cannot be read runs.
  A pass stored without its services does not count, so its command runs.
  A browser check's pass stands only while `screens` are unchanged.

A capture of the pages in `screens`:
- runs after the other checks are green, and only for the pages the run's brief explicitly asks to check, by their names in `screens.pages`; none means no capture, no renders and no design rules for that reason;
  research first records the checked pages, and the plan owns them after that;
  a listed page that `screens` does not name is a failed check that says to put it back or have the plan take it off;
  an amending reply or the planner's answer to a step's question may take a page off, and the answer changes nothing else of the plan;
  a page with an approved picture or approved drawing stays checked and cannot be taken off;
  a drawing makes an approved look only for a page that is still checked;
  a page taken off stays off through later plan visits, and only a new research records the pages the brief names again;
- runs `screens.build` first, when the project names one, to its end as its own phase in the check image with the worktree mounted, under the command limits of every check and with its output a file of the run; only then serves the app with `screens.serve` in the check image, with the worktree mounted, on an internal docker network of its own for that call (`sandbox-and-network.md`).
  The serve command listens on an address that is reachable on that network, not on loopback alone, and the capture waits for `screens.url` to answer, within a bound that covers only the app's start (`READY_WAIT_MS`), never the build, so a slow build on a busy machine never fails the wait;
- signs in as the config says, with values from the project's own config and fixtures only, never a real credential;
- renders each page at each of its sizes in each scheme of `screens.schemes` through the one renderer (`RendererClient`, called by `ScreenCapture` and by the browser check below, and by no other code), with the browser's colour scheme (`prefers-color-scheme`) set for that scheme, and keeps the PNGs as files of the run, named `<name>-<width>x<height>-<scheme>.png`.
  A drawing of the plan is rendered the same way, from its HTML file of the run, at each of the page's sizes in each scheme.
  The lease of a render holds the serve container's address and the `screens.hosts` that pass `PROJECT_HOSTS_ALLOW`; a host that does not is left out and named in the capture log;
- the renderer draws WebGL: Chromium starts with `--enable-unsafe-swiftshader`.
  It renders only the project's own pages and the plan's drawings, in its container with no credentials and no network but the egress proxy.
  A page marks its scene `aria-busy="true"` until the scene's first frame is drawn, and the capture already waits for it.
- ends when the call ends: the serve container is killed and the network removed, also on failure;
- fails as a check when a page renders and fails (the build fails, a service does not build, does not start or does not answer, the serve command exits, the app does not answer, the sign-in fails, a font does not load, the page's fonts are still loading after the limit, a page is refused, a request of the page had not finished answering when the limit ended, which the log names by its path, or a fetch or xhr request of the page to the app gets a status of 400 or more or an empty answer, unless a counted line states it, which the failure names by the page, its request and the screens version it was read from, or the page still shows an element marked `aria-busy="true"` after the limit, that is, it is still loading, or the boxes of the page's landmarks still move between two animation frames after the limit): the renderer opens an app page until its network is idle and then waits until no such element is left, so a loading screen is never kept as a result; the app marks what stands for data that has not arrived (the dashboard's theme marks every skeleton); a failed capture is a failed check with its log, which holds the serve output, the sign-in, the renderer's request lines and the font failures;
- the capture and the dashboard's browser tests judge a page by the one settled-page rule in `server/src/contract/settled/`, which runs the same checks in the same order for both.
- A page of `screens.pages` may state its own answers that are right although they are a refusal or empty: `answers` lists each request with its method, its path with its query, and its status or `empty` for an empty answer below 400.
  A stated answer counts only when the run's base states the same line or the task's brief names it; a line only the run's tree states is judged as if it were absent, and the failure says it was not counted.
  Every other answer is judged as before: a status of 400 or more fails the picture unless a counted line states it.
  A stated answer that does not come fails the picture too, so a line that is no longer true is found.
- is never a failure when the renderer cannot be reached: that is the docker wait with its next try, as for any container outage; the wait says the renderer did not answer, its next try asks the renderer, and a person is asked only when it has lasted an hour (`sandbox-and-network.md`).
- keeps the log of every call, with the renderer's request lines, as a file of the run beside its images, also when the capture went through.

Approved looks:
- A page's look is an approved picture.
  A person's picture is attached to the task, its epic or its backlog task, and it always comes first.
  Nothing is drawn for a page that has a person's picture.
  The plan names a person's picture in `approvedLooks`, the server refuses a name that is not such an attachment, and nobody redraws or approves it.
  The plan adds that page to the checked pages of the task and of each of its parts, whatever research names.
  A part leaves such a page out of the screens check when no screens name it and only its epic's approved picture asks for it; the checks line says so, and the epic checks the page.
- Otherwise the look is one the plan drew from the brief alone and got approved as `design.approval` says.
  The brief alone decides which pages are drawn: the plan draws a page the brief names to check that has no approved picture, and it never judges a change small.
  A drawn picture is of the page or of a state, at each of the page's sizes in each scheme.
  Its HTML is a file of the run beside its renders, never in the worktree.
  The plan sees its renders and redraws until they follow the brief and the design rules, before anything is asked.
  An answer with changes is drawn and asked again.
- On the OK the pictures become approved looks of the run, and an epic's become approved looks of the epic, so its parts see them.
  From then on they are judged as a person's pictures are.
  The run that builds a page with an approved picture gives the page's fixture the data the picture shows.
  Each entry also names in `scheme` the colour scheme its picture shows, one of the schemes of `screens`; the server refuses an entry that names none or one the screens do not draw.
  `judgedLooks` judges every checked page with its held approved pictures against each of them, the whole page and its pieces, in the task and in its parts.
- No mockup lives in the repository.
- Every picture of a page, a piece, a state, a page the task adds or a 3D scene is held against a real screenshot from the newest checks round.
  A page's picture as it opens is paired with the screenshot of its page at the page's first size in the picture's scheme, and a drawn picture at its own size and scheme.
  A state is saved by the project's browser test in its check's artifacts folder as `looks/<page>/<state>-<width>x<height>-<scheme>.png`, and the entry of `approvedLooks` names its `state`.
  A state or page screenshot the checks did not produce, and a page that the run's own `.swarmloop.json` lacks, is a failed check named `looks` that returns to implement and names the missing files.
  A page the task adds is accepted at plan time when the plan's own items change `.swarmloop.json`, and the checks step checks it against the run's own `.swarmloop.json`.
  Implement sees the difference in a return, and the requirements reviewer judges each picture against its screenshot.
  A run holds its own looks, and an epic's looks only for a page its own brief names.
  The epic holds every look of its own, so a part is not returned for a piece it does not build.
  A design task, whose files are the design rules file only, holds none: it draws pictures and builds no page.

How a look is compared:
- A screenshot whose reference the same renderer took from the same kind of app (a legacy golden, the app's own baseline) is compared by pixels in the project's browser test, which fails on more than `design.tolerance` percent of differing pixels.
- A screenshot whose reference was drawn elsewhere (an approved picture, a drawn mockup) is judged by eye by the requirements reviewer, region by region, as the approved looks above say.
- `design.compare` set to `eye` judges every look by eye, for a project that does not need pixels.
- A person's words set the way and the tolerance for one task.

Screens are served steady, for a capture and a browser check alike: the app gets a fixed clock and seed (`SWARMLOOP_NOW`, `SWARMLOOP_SEED`) and UTC, and every browser context of the renderer has the same clock, the same seeded `Math.random`, UTC and reduced motion, so the same app is seen on every run.

A browser check is a check marked `"browser": true` (it needs `screens`).
It runs in the project's check image like any check, and only when the change touches its paths, or on every visit while the run has a state look.
It needs no browser of its own and no network but its own:
- it starts after the other checks of its repository have ended, and holds no place while it waits, because its build and serve commands build in the same worktree those checks use; repositories still run side by side;
- it runs on a check network of its own (`sandbox-and-network.md`), with the app that `screens` serves on that network (serve command, fixture data, sign-in), so two browser checks at once have two networks, two apps and two browser contexts;
- its screens build and serve containers run on the check command's cores at the check's weight, as its services do, and a screens capture's hold none;
- it gets a browser context of its own on the one renderer (`RendererClient.openCheckBrowser`), isolated from every other check and capture, under a lease of the app's address and the `screens.hosts` that pass `PROJECT_HOSTS_ALLOW`;
- its command gets `SWARMLOOP_CDP_URL`, the endpoint of that context through the CDP door of the egress proxy (`sandbox-and-network.md`), where each connection to it sees only its own pages of the context, and `SWARMLOOP_APP_URL`, the served app's base URL. swarmloop knows no test framework: the project's own one attaches to the browser over CDP;
- when the command ends, its `artifacts` folder (`test-results/` by default, a path inside the repository like any check path) is moved into the run, whatever the result.
  Every check that names `artifacts` keeps its folder this way, and a browser check keeps the default folder when it names none; a check that names none and is not a browser check keeps nothing.
  The kept kinds are images, videos and traces, HTML pages (`.html`, `.htm`), JSON (`.json`) and text (`.txt`, `.md`, `.log`, `.csv`).
  They become files of the run, listed with it and shown under the check on the run page; any other file in the folder is counted and not kept, and a folder that leads out of the worktree keeps nothing.
  A kept folder with an `index.html` at its root is a report: the run page names it under its check, opens it in an isolated frame and offers the folder as one archive (`what-a-person-sees.md`).
  The core knows nothing of what a report says.
  Checks of one repository that name the same folder take turns, each waiting for its turn before it takes a check place, so a check that waits holds no place and never keeps or removes the files of another;
- a failing browser check returns to implement like any check, with its log followed by the list of its kept files, at the paths where implement finds them; a failed build, serve or sign-in is a failed check with its log;
- the implement step does not run it again after a fix: the checks step, which alone gives it the renderer and the app, judges it;
- is never a failure when the renderer cannot be reached, or goes away while the command runs: that is the renderer wait above, ended after every check has ended, and the checks step goes on waiting with its next try.
  A browser check that fails and then passes on the same tree under the same server revision is recorded as flaky by the one flaky recorder, never stops the run and reaches the backlog planner in the checks report (see [backlog](backlog.md)); it is never run again to pass.
  A failure on an older server and a pass after the server changed are no flaky pair, and are not one repeated failure either: the checks fingerprint holds the server's revision.

A project's services (its database, its cache, a legacy system) run beside a check, a browser check, a screens capture and the agent of implement and implement-improve.
Services are the one way a project's other containers run beside its work: one start, one network per step or check, one call, one copy, one clock file.
- `services` in `.swarmloop.json` names the compose file and the `use` extras; the repository's own compose file describes the services, and the person never has to write them.
  The server starts every container itself, with its own launch, limits, network and names, and never runs `docker compose up`.
  The one start is `ProjectServices` (`environment/services/with-services.ts`), which the checks and the agent both call;
- the file is read with `docker-compose config` in a container of the `service-tools` image with no network, no env and the repository mounted read-only, and `planServices` makes one plan of each service the start selects (the `services` of the check's entry, or all of `use`) and of the services they depend on, and an empty selection starts none;
- it takes `image` or `build`, `environment`, `command`, `entrypoint`, `user` and `working_dir`, the order of `depends_on`, and readiness: a healthcheck that is healthy, else a container port of `ports` or `expose` that answers, else running and not exited.
  It takes the bind mounts of the repository and the named volumes;
- it takes `tmpfs`, `shm_size`, `init`, `ulimits`, `platform` and `hostname` as their plain docker flags;
- it leaves out published host ports, `networks`, `restart`, `container_name`, `profiles`, `labels`, `logging`, `deploy`, `pull_policy`, `x-` keys, `env_file` and `label_file`, which compose has merged already;
- a mount, a tmpfs entry, a secret or a config exactly at the clock directory or the code path is left out, since the server mounts those;
- a repository folder exactly at the code path stays, as the fill of the copy, and a mount inside the code path stays too;
- it refuses, naming the service and the key, a mount outside the repository, the Docker socket, a mount inside the clock directory, `privileged`, `cap_add`, `devices`, `network_mode`, `pid`, `ipc`, `secrets` and `configs` outside the repository, a named volume's `subpath` or `nocopy` outside the clock directory and the code path, a variable with neither a value nor a default, any other key with a value, and a build key other than `context`, `dockerfile`, `args`, `target` and `additional_contexts`;
- a repository folder that a service mounts is a volume, filled from the commit under test (`git archive`); a single file, whether a bind, a secret or a config, is copied into the created container from that commit before it starts, so no host path is used and the service's image is not changed;
- an `image` is pulled when docker does not have it, or does not have it for the service's `platform`, and a `build` is built with BuildKit once per content and commit, under a tag of its own that never takes the place of a tag of the project's image;
  - Images are built with BuildKit (`docker buildx build --load`), and a server run outside its image needs the buildx plugin.
  - `args`, `target`, `additional_contexts` and `platform` are carried out.
  - A path context comes from the commit under test, a git address needs a full commit, `docker-image://` is allowed in additional_contexts, and anything else is refused.
  - `repository` with `commit` adds the named build context while the Dockerfile stays with the holding repository.
  - The tag names all of these.
- one network per step or check: a check's services join its check network (`sandbox-and-network.md`), and an agent step's join `swarmloop-services-<run>-<step>-<n>`, which the agent's own container joins beside the egress network;
- one call: the project's container gets `SWARMLOOP_SERVICES_URL`, and one call through the call door of the egress proxy runs a command in a named service or restarts it, in a service of its own step or check only;
- one copy: a service with `code` has a new throwaway copy for each step and check, readable and writable by all, from its image or, when its own files mount the code, from the commit under test; the project's container sees it at `/swarmloop/services/<name>`;
- one clock file: `/swarmloop/clock/now` starts at `SWARMLOOP_NOW`, the project's container writes it, and a service with `clock` reads it through the faketime library of its own image, which its Dockerfile installs and preloads with `LD_PRELOAD`; a `clock` service with no `LD_PRELOAD` in its compose file or image is refused;
- the services are given the steady env of a served app (`SWARMLOOP_NOW`, `SWARMLOOP_SEED`, `TZ=UTC`), and they run on the cores and at the weight of the check or step they serve, taking none of their own from the check line;
- they start one after another in the order of `depends_on`, a dependent when what it depends on is ready, or has exited 0 for `service_completed_successfully`, each probed every 3 s on the clock under one limit of 300 s from its own start;
- they start inside the check's place (`CheckSlots`) and under the one agent place of the step (`ContainerGate`), so a check or an agent and its services are one start and take no second place;
- a check and its services are one need that fits in the room (`WorkRoom`): the kept memory of the check plus that of each service its entry selects, asked as one start, so the check starts with all of its services or waits with none of them started;
- a service that does not build, does not start, exits, is unhealthy or does not answer in time is a services failure of the checks step, said once for all the checks that needed it (the next item), and ends an agent's step as a failed setup ends it, with the service's log; so is a service's copy or clock volume that cannot be made, and the call that cannot open;
  - a services failure names the service (or the compose file when no service is known), the repository, the commit, the path (the Dockerfile of a build, else the compose file) and docker's output, once and first in the return; the checks that needed the services are failed command rows that implement runs again, and no check is named as the cause; a screens capture that fails for its services says the same;
  - the checks loop records only the commands that failed on their own, and the run view and the run report say the services for a return whose commands the services stopped, so no command is named as its cause; a log that is cut says how many lines are left out, and its whole is in a run log file that the agent reads, while the service's container is removed; a docker that does not answer is the docker wait, never this failure;
- everything is removed when the step or check ends, also on failure: the call door, the call handler, the containers, then the volumes and the network, and what a server that died left is removed by its label before the next call of the same run (`CheckNetworks`), never what a call of this server still uses.

A change to the environment files (`.swarmloop.json`, `.swarmloop/`, the devcontainer) is proven by building its image from the head and running the setup in it, before it can merge:
- the checks take only the image from the head (rule 13 of Part 1); the setup, hosts, network and checks stay the base's.
  A base with no environment has none to keep: the head's image, setup and caches are the source, with no hosts, no network and no checks, and the setup's result is stored nowhere, so the agent still reads the base;
- the checks of a run that changes the compose file or `services` start the services from its head, so such a change is proven by its own run and never merges unproven;
- a build or a setup that fails in the head image is a failed check: the run returns to implement with the output, as any failed check returns it.
- the checks step reads the head's `architecture` section itself, with no command of the project, from the config it already read and one git listing of the proof files, and returns the problems as a failed check of the repository beside its commands;
  the problems are a first set of checks with no section, a section that the head takes out when its base had one, an applying rule with no entry, a named check that does not exist or that two checks share in any entry, and a proof that is absolute, leaves the repository or is not a file of the head;
  every entry is read, also one of a rule that does not apply;
  a changed tree that names no environment is a head with no section and no checks, so a change that deletes the environment file and its section fails as well;
  a repository that had checks and never had a section, and a head whose tree could not be captured, are left as they were.

When the environment of the base does not build, the one path of the agent's start decides, where the base image is built (`ProjectPreparation.prepare`):
- a run whose plan names an environment file of that repository works without the base's image, as a run on a repository with no environment does, and keeps the base's setup, hosts and network; its checks are the proof above;
- any other run waits on the main wait (`waits-places-and-timers.md`), with words naming the repository and the file, and records an `environment_build` document (the repository, the file, the content id of the Dockerfile and its context, the build's output).
  It is no failure and no new state.

A change to the shape of `.swarmloop.json` is made in two steps, because the server that checks the change reads the file with the schema it already runs: first the schema accepts both shapes (a field that goes becomes optional and nothing reads it, and the file keeps it), and the old part is removed only after the server runs the new build.

Each check takes the cores it names: `cores` in its entry, four when it names none, and all of Docker's CPUs when it names more than Docker has.
A command starts when its cores are free among Docker's CPUs, its start fits in the room's memory (`sandbox-and-network.md`), and fewer than `CHECKS_PARALLEL` commands run when that is set.
`CHECKS_PARALLEL` is an upper bound, empty by default, so the machine decides.
Its container gets those cores as its own.
The checks never hold more cores than Docker has.
A browser check's place also holds `browserCores` (two when it names none) for its browser on the renderer, for as long as the check runs, so no other check takes them and no agent or setup that starts meanwhile is given them; one that already runs keeps its cores at its lower weight.
The renderer's browser runs on the cores the running browser checks hold, set before the check's browser work starts and given back when it ends, and on all of Docker's cores when none is held.
Each check command records when it waited for a place, when it started and the cores it holds with its browser's, so the checks report can say what a check holds against what it uses.
While a browser check holds cores for its browser, the renderer's CPU is sampled like a command's and stored with the visit under a source of its own, `renderer:<command index>`.
The visit's figures and the run page leave those samples out.
A screens capture holds no place and renders on the renderer's cores as they are.
A capture that runs while a browser check holds cores renders on those cores, which on 8 CPUs with the default 4 + 2 cores is 2 of 8, since only one such check fits at a time, instead of all of Docker's cores.
With no browser check running it has all of them.
Agents and setup otherwise take a share of the cores in turns, and use cores only after the checks by their lower weight.
Commands that wait for a check place are served first for a run that fixes main (its `fixes_main` is set), then by the age of their run, the oldest first (its createdAt, then its key), then by arrival.
Every checks step of a run keeps that place: a relaunch, a return from implement and a step after a server restart.
A checks step puts its browser checks in the line when it starts, right behind its repository's other checks.
Such a command starts once those have ended and its artifacts folder's turn is its own, and it keeps its place while it waits.
A command starts ahead of an older waiting command only on the cores, places and memory that command does not need.
What the older command still lacks is kept for it, counting as its own what its run's running checks will give back.
A check and its services are one need in the room: the kept memory of the check and of each service its entry selects, asked as one start that the check container and its services join.
A failed command that implement runs again inside its own step joins the start the step already holds for its agent and services (`heldStart`), so it asks the room nothing and never waits for memory that its own step holds until the step ends.
The room asks no CPU of a check, so checks keep their cores and their weight, and go before agents by it.
A command that waits for memory shows the room's words in its log (`waiting for memory: needs 2.7 GB, 1.9 GB free`) in place of `waiting for a free check slot (<n> ahead)`, and a command held by a set `CHECKS_PARALLEL` or by cores keeps the slot words.
Checks and agents share one arrival order in the room: each command takes its arrival number from the room's one sequence, as an agent or a setup does, so what an older start lacks is kept against every later start of either line and small work does not pass a large start for ever.
Only a command that fits the places and cores asks the room, and a command that the line holds back (a command before it keeps its place or cores) gives back what the room kept for it, so it asks again in its turn and never keeps memory against the command before it.
With Docker's cores unknown only the places count.
CI runs every command of a run's checks from the one workflow, and more besides.
A run's checks run the strict lint of the changed files against `origin/main`, the type checks, knip, the worktree, structure, script tests and dashboard tree checks, and the browser check.
Only CI runs eslint over the whole repository, the strict config over the whole repository, cycles, the dashboard build and the server and dashboard tests, the server suite also under the seeds.
The one exception is swarmloop's own `.swarmloop.json`: its browser check runs the dashboard's Playwright tests (`npm run test:browser --prefix dashboard`) on the renderer when a change touches `dashboard/` or `server/src/contract`, so their failure returns to implement at checks.
The Playwright config records a trace for a failing test, and only for one that fails, under `dashboard/test-results/`, the check's artifacts folder, so the trace is kept with the check's files and a flaky failure can be read; CI runs every test in full on a pull request into the default branch and on a push to it, and on a pull request into another branch only the related server specs ([tests, CI and releases](tests-ci-and-releases.md)).
Before handing over, the implement agent runs only the spec files of the files it changed, and runs a test again only after an edit or after it was red.
It may run a type check while it edits, to find what a change broke, but not as a last check before the hand-over.
It gives a long command its time, up to 10 minutes, and waits for it in the foreground, never in a loop of `sleep` or `pgrep`.
It leaves the project's check commands (lint, types, builds and the checks of `.swarmloop.json`) to the checks step that runs right after, except a command that came back red, run again until it passes, and what the project's own rules ask for before a hand-over, run once.
The project's formatter, the fixer the project's rules name, is one case of that last exception.
The checks step and CI run the strict lint of the changed files.
The tests therefore run in full on the code host's runners, once for a pull request into the default branch, not on the machine that runs the agents.
