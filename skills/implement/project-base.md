# Project base

A repository with no CI starts from its base, which is the repository's setup. Its environment is the one the repository already has on main; when the repository had none, it comes from the task before it, as the planner core's `A repository's environment` says. The base is the best of what swarmloop does in its own repository, said without a language or a tool: each point names what a piece does, and the stack's usual tool fills it.

The one principle: the base changes no existing code, and every check it adds passes on the code as it is.

Defaults: a product file has at most 400 counted lines (blank lines and comments do not count); a function has complexity 20 at most; a folder holds at most 12 product files; a subfolder holds at least 3; a file is split before it passes about 85% of its limit. These numbers are written into the project's own `AGENTS.md` and checks. From then on those two files hold them, and the project may change them there.

Every point of this base is a default, and what the requirements say about a point takes its place, for example another way to run or host the project, or no containers at all. A license file is written only when the requirements name a license.

When the requirements name no stack, the plan picks one and says why.

## (a) Files

- The project, initialised for the stack the requirements name, when the repository has none yet, with the lockfiles its toolchain makes.
- `.gitignore`.
- `.env.example` naming every setting with its meaning and no real value. The defaults of the settings are in one place, never scattered through the code. A real `.env` is never committed.
- `README.md`: what the project is, how to set it up and run it, with `docker compose up` as the first way to run it, and the commands of the checks.
- When the project ships a service or pages, an image that runs it in production mode and not as root, and one more service of the repository's own compose file (the base writes that file when the repository has none), beside its database and the rest, with a health check and a volume for what it keeps. Every variable of the compose file has a default, except a secret, which the project makes at its first start and keeps in a volume, never a known default.
- The project has one public address: its pages are at `/`, its API under `/api`, and a live channel under `/api` too (for example `/api/socket.io`). The API itself answers under `/api` in every way it is started, so nothing on the way changes a path. A page calls the address it was opened at, so no image holds an address and no setting names one for the pages. The public address is a setting, read when the project starts with a local default, only where something outside a page needs it: a link in a mail, the return address of a sign-in, a phone app. These apply to the parts the project has.
- When one product is several repositories, the compose file of the repository with the pages starts all of them, so one clone is enough.
- When the project has more than one public part, one entry service, Traefik, always runs and is the only one that publishes a port, and that port is one setting. It sends `/api` to the API and the rest to the pages, WebSockets included. It reads its routes from a file of the repository, so it never gets the Docker socket. A project with one public part publishes its own port and has no entry service.
- The profile `domain` is off by default and is started with `docker compose --profile domain up` and the one setting `DOMAIN`. It adds HTTPS for that one name in front of the same entry (with one public part, in front of that part's port) and publishes the HTTP and HTTPS ports. Traefik also reads its routes from a file of the repository, so it never gets the Docker socket. It gets and renews the certificate from Let's Encrypt, keeps it in a volume and sends HTTP to HTTPS. With `DOMAIN` set, the public address follows from it. Without the profile the project answers plain HTTP, so it also runs behind a tunnel or a proxy that already ended HTTPS. The project's `README.md` names both ways.
- The checks, each check its own command, added to the environment's own file: `.swarmloop.json`, or `customizations.swarmloop.checks` of the devcontainer when that is the repository's environment, never a `.swarmloop.json` with checks and no image or Dockerfile. A minimal example of a whole `.swarmloop.json`, with placeholders:

```json
{
  "version": 1,
  "image": "<image>",
  "setup": "<setup command>",
  "cache": ["/home/sandbox/.cache/<tool>"],
  "checks": [
    "<format check command>",
    "<lint command>",
    "<type check command>",
    "<test command>",
    { "name": "<suite> <area>", "run": "<command for one area>", "paths": ["<suite>/<area>/", "<suite>/<shared>/"] }
  ],
  "architecture": {
    "version": 1,
    "has": [],
    "rules": {
      "modules": { "check": "<name of a check>", "proof": "<file>" },
      "boundaries": { "check": "<name of a check>", "proof": "<file>" },
      "shared-once": { "check": "<name of a check>", "proof": "<file>" },
      "dangerous-uses": { "check": "<name of a check>", "proof": "<file>" },
      "supply-chain": { "check": "<name of a check>", "proof": "<file>" },
      "errors-and-traces": { "review": "<why no check can hold it>" }
    }
  }
}
```

- One CI workflow for the repository's code host. It runs on every push to every branch, with no path filter and no branch filter, and it runs every command of the checks and may run more: a command that does not pay for itself in a run's checks runs in CI only, as /work/brief/skills/project-environment.md says, and CI keeps every job it has. A dependency audit that looks up known holes belongs to this CI, not to a check of the run, since checks have no network, and a source that does not answer fails it. The workflow has no path filter, so the audit step itself decides when it runs: at a change of the lockfile or the base image, and before every release.
- When the project ships a service or pages, one CI job starts the compose file and opens the project at two host names, with no new build and no changed setting: a page answers, the API answers under `/api`, and a live channel connects when there is one. Then it starts the profile `domain` once (`--profile domain`) with a test domain and a self-signed certificate and checks the same. Each check applies to the parts the project has. It runs in CI only: `services.use` does not name the project, so no check of a run builds or starts it.
- `ARCHITECTURE.md` is not written by the base. A new repository takes its map from the map task before the base, and an existing repository gets its map from the map task its backlog planner adds first.
- The shared parts of the standard in /work/brief/skills/plan/architecture-standard.md that the project has a use for now, each made when the first module needs it and never as an empty shell.
- `AGENTS.md` (part c), with the one-path rule: every project keeps one path per mechanism, and a change that adds a second way to do a job the map does once is returned.

## (b) Checks

Each check is its own command.

Format, lint, types, unit tests and the build are fast checks: they have no `paths` and run on every change.
A heavy suite (browser, end to end, parity, any suite that takes minutes) is split into areas by folders, as one check entry per area, whose `paths` list the area's folder and the suite's shared parts (its harness, fixtures, helpers and its list of areas).
So a change runs only the areas it touches, against the base branch as the check reads it, and a change to a shared part runs every area.
A task that adds or grows a heavy suite splits it this way in the same change.

- Format: a check that the files are formatted.
- Lint: the stack's strictest standard preset, with unhandled async results and untyped values as errors where the stack can see them.
- Type check, when the stack has one.
- Tests: at least one from the first commit, run in random order where the runner supports it.
- Size: a product file has at most 400 counted lines (blank lines and comments do not count); a function has complexity 20 at most.
- Structure: a folder holds at most 12 product files (tests and fixtures do not count) and otherwise is split into subfolders by responsibility; a subfolder holds at least 3; a file name does not repeat its folder; no grab-bag folder named `utils`, `helpers`, `misc` or `common`.
- No import cycles, and no unused files or exports, where the stack has a tool for each.
- When the project has more than one layer, the rule of which layer may import which.
- The build, when the project builds.
- The lockfile and the secrets: a check of the run holds both, and a dependency audit is a CI step instead, since a check has no network.
- When the project ships a runnable service, a smoke check that starts it the way a user will and checks that it answers.
- The checks of the standard in /work/brief/skills/plan/architecture-standard.md, one check for each rule that applies, each with its proof, a test that gives the check a small piece of bad code or data and passes only when the check refuses it, and the `architecture` section of the environment's own file, which names for each rule that applies its check and proof, or `review`, or `changed`, as the standard says.
- When the project has pages, `screens` in `.swarmloop.json` with every page, its fixture data, the sizes 1440x900 and 390x844 and each colour scheme the app draws, and a check with `"browser": true` that runs the project's browser tests on swarmloop's renderer (`SWARMLOOP_CDP_URL` and `SWARMLOOP_APP_URL`), never a browser of its own.
  A task that adds a page adds it to `screens`; the person's words change the widths or the schemes.
  The project's screenshot compare reads `design.tolerance` and `design.compare` from `.swarmloop.json`.

## (c) AGENTS.md rules

Rules for every change. Each is checked by a check or by a reviewer reading the diff.

- Size and shape: before a file passes about 85% of its limit, split it by responsibility in a move-only change. Never squeeze code under a limit. A new responsibility goes in its own file, named for it, in the folder of that responsibility. Search for an existing helper before writing one. Remove what a change leaves unused.
- Tests: a test fails when the change is reverted. It checks behavior through the public interface, with no private calls, no mock call counts, no large snapshots, and fake time instead of sleeping. Product code never imports a test library. Never loosen, skip or delete a test, or raise a timeout or a retry count, to make a check pass.
- Changes: the smallest change that does the task. Fix the cause, not the symptom. One general rule, no special case for one input or one name. A capability goes away only when the task says so. No new dependency unless the task needs it.
- Architecture: every project keeps one path per mechanism. A change that adds a second way to do a job the map does once, a second copy of shared state, or a second read of data the flow already holds is returned, and a mechanism change that leaves the map untrue is returned with it.
- Code: an external service sits behind an interface of its kind. Time, configuration and logs each go through one place. No value that belongs in the settings is written in the code. A secret is never logged, put in a URL or sent to a client.
- Each rule whose entry is `review` is written here as a rule the reviewer reads by hand. `AGENTS.md` names the sample module as the example of the shape of a module.
- Database changes are migrations, and a migration never edits an older one.
- Code, comments and commit messages are in one language, English unless the requirements say otherwise.

## (d) A project's services

- When the project's `.swarmloop.json` has `services`, the project's test harness has one function for the call.
- That function posts JSON to `$SWARMLOOP_SERVICES_URL/exec` with `{ service, args, input?, env?, timeoutMs? }` and reads back `{ stdout, stderr, exitCode, timedOut }`.
- `args` is a list that runs with no shell, and `timeoutMs` is 1 to 600000 ms, 60000 by default.
- A command that runs out of its time restarts the service and answers exit code 124 with `timedOut` true.
- To restart a service, it posts `{ service }` to `$SWARMLOOP_SERVICES_URL/restart` and reads back `{ restarted: true }`; both bodies are those of contract `call-protocol`.
- In the repository's own CI, where there is no server, the same compose file is started with `docker compose up --wait`, and that function uses `docker compose exec` and `docker compose restart`.
- A test changes a service's code by editing `/swarmloop/services/<name>` and restarting the service.
- A test moves the clock by writing `/swarmloop/clock/now` in libfaketime's form `@YYYY-MM-DD HH:MM:SS`.
- A service with `clock` installs its distribution's faketime package in its Dockerfile and preloads it with `LD_PRELOAD`.

A repository that already has its checks is not touched by this base. The order of a new project (the map, the base, the sample module) and whose words win are those of the planner core.

Every task after the base adds its own tests on top of it.
