# Starting a run

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.**
A run starts from one of three sources, all through the one start command:

- the New run dialog (a prompt, tickets, linked pages, attachments and repositories);
- a backlog task;
- an epic starting a child run.

The key follows one rule, the key definition in `server/src/core/errors/pipeline-result.ts`: a slug `^[a-z][a-z0-9-]{1,48}$`, a ticket key, a session key `<ticket or slug>--<n>`, or a child key.
A child run's key is `<parent>-<task id>`, so a task id is checked when the plan is made, never at launch.
A task id has at most 41 characters, so the longest child key of a slug run has 91 (`RUN_KEY_MAX_LENGTH`).
Every name the server makes from a key (the run folder, the agent state, the run's temporary folder, the container name and label, the check networks and the brief folders) is the key itself, and takes every key of the rule up to `RUN_KEY_MAX_LENGTH`.
A name check takes that bound from the definition and never keeps a length of its own.
