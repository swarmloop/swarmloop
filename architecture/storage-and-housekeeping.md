# Storage and housekeeping

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.**
- **The database** is one SQLite database in WAL mode. Changes come only through additive migrations, behind a guard that backs up the database before it migrates.
- **What is written once:** documents, events and stalls are appended and never rewritten. A newer document of a kind supersedes the older one.
- **A write of a run** sets only the columns its writer changed, so a copy read earlier never sets back a change made since; after the write the copy is the stored row.
- **A change of a run's row** goes through one door, `RunRepository.change`. It writes the columns its apply changed only while each still holds the value read (c01's record, `history/runs/run-read.ts`, through `history/runs/conditional-write.ts`). A write that lost a race is applied again on the row as it is now, in the same process one at a time. Rows are created in two places inside `history/`: `RunRepository.insertRun`, and `CommandRepository.accept`, which creates the row of a command for a run that does not exist yet inside its own transaction.
- **The disk guard** stops a step from starting on a disk it may fill. It frees old runs first, then docker leftovers, and only then makes the run wait (`MIN_FREE_GB`).
- **Retention** removes everything a finished run leaves, and every ended command of no run (creating a repository, refreshing the remote list), after `RETAIN_DONE_DAYS`, and deleting a run removes everything of it, the texts of its calls included. Each pass reads only the runs it acts on, by query, never the whole runs table. Every `MERGE_WATCH_MIN` it frees the workspace of a merged, closed or skipped run that still has one. Once a day, and at a start more than a day after the last time, it removes the files of runs that finished more than `RETAIN_DONE_DAYS` ago, frees the workspace of the other finished runs that old, and removes the /tmp folders of runs that no longer exist.
- **Housekeeping** runs at startup and once a day: the daily pass prunes docker leftovers, sweeps old uploads and applies the daily retention; a start does the same retention when the last one was a day ago or more. Every `MERGE_WATCH_MIN` it frees the workspaces of settled runs. It measures no disk.
