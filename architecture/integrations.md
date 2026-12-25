# Integrations

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.**
Rule 15.
Each vendor is one adapter behind the interface of its kind:
- **code host:** repositories, pushes, merge requests, CI, merge methods and push-refusal rules, which tell a refused name from a refused author address;
- **agent runtime:** launch, helpers, how it words a limit, its model list and the context windows of its models (stored in the database and refreshed daily by housekeeping);
- **issue tracker;**
- **linked-page reader;**
- **requirements source.**

Adapters are found by folder.
A review's status on the run page comes from its stored result and never from a reviewer's log, so no core or dashboard code reads a runtime's stream shape.
A fake of each kind serves the tests.
