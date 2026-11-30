# Checks and the project environment

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.**

`.swarmloop.json` gives:
- the image (a base image or a Dockerfile);
- the setup command;
- the checks, each with an optional name and the paths it covers;
- the cache folders;
- the network mode (`setup` keeps the agent off the registries);
- `screens`, when the project has pages a picture can be taken of: the command that serves the app in the check image on its own fixture data, its URL, the pages (each with its sizes and the source paths whose change calls for it), how to sign in (none, a form, or a command that writes the browser's session state), `fonts` (font files of the repository) and `hosts` (outside hosts the pages may reach, never more than `PROJECT_HOSTS_ALLOW`, none by default);
- `design`: `rules` (the design rules file, `DESIGN.md` by default), `approval` (`person`, `planner` or `agent`) and `mockups` (the folder of approved mockups, `design/mockups/` by default).

A check runs:
- only when the change touches its paths;
- only once per tree: a command that already passed on the same tree and image is not run again.

A capture of the pages in `screens`:
- runs after the other checks are green, and only when the change touches the paths of a page;
- serves the app with `screens.serve` in the check image, with the worktree mounted, on an internal docker network of its own for that call (`sandbox-and-network.md`). The serve command listens on an address that is reachable on that network, not on loopback alone, and the capture waits for `screens.url` to answer, within a bound;
- signs in as the config says, with values from the project's own config and fixtures only, never a real credential;
- renders each page at each of its sizes through the one renderer (`RendererClient`, called only by `ScreenCapture`), and keeps the PNGs as files of the run. The lease of a render holds the serve container's address and the `screens.hosts` that pass `PROJECT_HOSTS_ALLOW`; a host that does not is left out and named in the capture log;
- ends when the call ends: the serve container is killed and the network removed, also on failure;
- fails as a check when a page renders and fails (the serve command exits, the app does not answer, the sign-in fails, a font does not load, a page is refused): a failed capture is a failed check with its log, which holds the serve output, the sign-in, the renderer's request lines and the font failures;
- is never a failure when the renderer cannot be reached: that is the docker wait with its next try, as for any container outage; the wait says the renderer did not answer, its next try asks the renderer, and a person is asked only when it has lasted an hour (`sandbox-and-network.md`).
- keeps the log of every call, with the renderer's request lines, as a file of the run beside its images, also when the capture went through.
- can also be asked of a checkout with no run, from the CLI (`capture <path> [pages...]`), through the same `ScreenCapture` and the same steps above. The call sets `detached`: no run row is read, no environment record is stored and no setup runs; the image is the one the checkout's own manifest and files define (`EnvironmentService.detachedImage`), and the tree is mounted at `/work`. Its images are files of the key `capture-cli`, under `images/checks/1/`. CI uses it to capture swarmloop's own `overview` page (`scripts/capture-screens.sh`), and a failed capture exits non-zero with the log.

Each check gets its own cores. Only as many checks run at once as fit with at least four cores each (`CHECKS_PARALLEL`), and agents and setup use cores only after the checks. CI runs the same commands from the one workflow, and the tests besides: a run's checks run the static checks and the build, and only CI runs the server and dashboard tests, the server suite also under the seeds. Before handing over, the implement agent runs the specs of the files it changed and the golden specs. The tests therefore run once in full, on the code host's runners, not on the machine that runs the agents.
