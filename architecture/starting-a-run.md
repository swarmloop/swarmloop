# Starting a run

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.** A run starts from one of four sources, all through the one start command:

- the New run dialog (a prompt, tickets, linked pages, attachments and repositories);
- the CLI (`bin/swarmloop run`);
- a backlog task;
- an epic starting a child run.

The key follows one rule, `^[a-z][a-z0-9-]{1,48}$`. A child run's key is `<parent>-<task id>`, so a task id is checked when the plan is made, never at launch.
