# Waits, places and timers

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.** Rule 10.
- **What a run can wait on:**
  - a child run;
  - a planner's answer;
  - a person;
  - its merge;
  - a model provider's limit, until its reset;
  - a code host, CI start, docker, disk space or a person's connection, each until its next try;
  - a free place.
- **Each wait** is stored as one record: what it waits on, since when, and its next try. One rule wakes it.
- **The scheduler tick** runs the timed wakes. A wait that runs out asks the person once, saying what was tried.
- **A place** is held only while there is work in flight (decision 4 of Part 4).
