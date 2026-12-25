# Storage and housekeeping

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.**
- **Where it lives:** the database and every other file of `data/` live in the `swarmloop-data` volume.
  The one-time move of an old host data folder is `scripts/move-to-volumes.sh`.
  The server opens no database while the volume is empty and the old host folder, mounted read-only at `/app/host-data`, still holds one (`assertDataMoved`).
- **The database** is PostgreSQL, a service of its own with its data in the `swarmloop-postgres` volume.
  The server reaches it through a pool (`DATABASE_POOL`), so no statement runs on the main thread.
  Its password is `DATABASE_PASSWORD` when set, otherwise one that the compose service `database-password` makes once at the first start into the volume `swarmloop-database-password`; PostgreSQL reads it as `POSTGRES_PASSWORD_FILE` and the server as `DATABASE_PASSWORD_FILE` (`databasePassword`).
  Changes come through additive migrations in `history/migrations/postgres/`, behind a guard.
  The one other kind is a drop of what no code reads anymore, made once the release a rollback goes back to no longer needs it (`drop-http-calls`, `drop-backlog-tasks-and-run-split`).
  Before a pending migration of a database that holds runs, the guard writes a `pg_dump` to `data/backups/swarmloop-<time>.dump`, with the password only in `PGPASSWORD`.
  It keeps the newest 3 of the dumps and the old `.sqlite.gz` backups together, and removes an old backup's `.sessions` folder with it.
  A failed dump stops the start with what failed and that nothing was migrated.
  There is no WAL checkpoint and no VACUUM step.
- **The one-time move:** the first start that finds `data/swarmloop.sqlite` and an empty PostgreSQL database copies every table row for row, in the migration transaction, from a work copy brought to the last SQLite schema by the frozen list in `history/migrations/`.
  The SQLite file is never changed.
  The move runs before the run-files pass, which then stores an old install's session and output files in the database.
- **What is written once:** documents, events and stalls are appended and never rewritten.
  A newer document of a kind supersedes the older one.
- **A write of a run** sets only the columns its writer changed, so a copy read earlier never sets back a change made since; after the write the copy is the stored row.
- **A change of a run's row** goes through one door, `RunRepository.change`.
  It writes the columns its apply changed only while each still holds the value read (c01's record, `history/runs/run-read.ts`, through `history/runs/conditional-write.ts`).
  A write that lost a race is applied again on the row as it is now, in the same process one at a time.
  Rows are created in two places inside `history/`: `RunRepository.insertRun`, and `CommandRepository.accept`, which creates the row of a command for a run that does not exist yet inside its own transaction.
- **The disk guard** stops a step from starting on a disk it may fill.
  It frees old runs first (not when the retention is never), then docker leftovers, and only then makes the run wait (`MIN_FREE_GB`).
- **Retention** removes everything a finished run leaves, and every ended command of no run (creating a repository, refreshing the remote list), after the retention days, a stored server setting an admin changes in Settings (3, 7 or 30 days, or never; 7 by default; the old `RETAIN_DONE_DAYS` of the environment is imported once), and deleting a run removes everything of it, the texts of its calls included.
  Each pass reads from the database only the finished runs whose workspace is still there or, with a retention in days, whose files are not yet removed (with never, only those whose workspace is still there), never the whole runs table, and lists no folder of `data/`.
  A run that comes back to work has `files_removed_at` cleared with its workspace flag, so its next stretch of files is cleaned in turn.
  Every `MERGE_WATCH_MIN` it frees the workspace of a merged, closed or skipped run that still has one: its worktrees, its agent state and its /tmp folders, while its files and pictures (`attachments/` and `images/` in its folder) stay in `data/runs/<key>/` until the retention removal.
  Once a day, and at a start more than a day after the last time, for each finished run that finished more than the retention days ago it removes the run's workspace and its one folder `data/runs/<key>/` (logs, agent state, files and pictures and the containers' Git metadata with it, also what a crash left), and in one transaction (`RunRemoval.removeDetails`) deletes the run's raw step events with their tool outputs, the texts of its agent calls and its resource samples, and sets `runs.files_removed_at`.
  The run, its step summaries, its call rows without texts, its documents and the backlog stay, so every figure of the Overview, Stats and the run page keeps its value; an old run loses only its resource chart and its full transcripts.
  It also frees the workspace of the other finished runs that old, and removes the /tmp folders of runs that no longer exist.
  Deleting a run goes through the same `removeDetails`, then removes the run's folder by its path.
- **Housekeeping** runs at startup and once a day: the daily pass prunes docker leftovers, sweeps old uploads, applies the daily retention and refreshes the stored prices, context windows, model lists and remote repository lists that are due; a start does the same retention when the last one was a day ago or more.
  A start refreshes the runtime rows (prices, context windows and model lists) that are due and fills the missing checkout origins before it serves requests, and starts refreshing the due remote lists without holding the start.
  A row is due when it is missing or its last try was a day ago or more, and a runtime's row is also due while the start needs its model list, the env holds its key and none is stored; no other timer refreshes them.
  Every `MERGE_WATCH_MIN` it frees the workspaces of settled runs.
  At startup and on every `MERGE_WATCH_MIN` pass, git's own loose-objects maintenance packs a checkout that gathered loose objects (it writes the pack on one run and removes the loose copies on the next), so no read walks thousands of loose files; a checkout that fails is logged and the next goes on.
  No sweep looks for left Git metadata: a crash leaves it inside its run's folder, which the retention removal takes.
  The only disk it measures is for the `DISK_LOW` message, which names the sizes of `data/runs`, the worktrees and docker.
- **The one-time upgrade** (`RunFilesUpgrade`, `history/upgrade/`) moves an installation from before a run kept its files in its own folder.
  It runs in `HistoryModule.onModuleInit`, which ends before any `onApplicationBootstrap` starts the pipeline or a backfill, and is marked done by the server setting `runFilesUpgrade`, set last and only when every removal it tried succeeded; until then every step is safe to run again.
  It reads the retention days first (`RetentionSetting.days()`, which also takes over the old `RETAIN_DONE_DAYS` once), lists `data/` once and its `run-logs/` and `agent-state/` folders (the only listing of `data/` in the server, `LegacyFiles`, which classifies each name with `core/files/legacy-output-name.ts` against the run keys and planner chat keys of the database), and then: (1) `StateImport` reads every `*-session.json` and `*-launches.txt` of a run with a row (past retention too) and of a planner chat into its `agent_steps` row, a session already stored staying and a launch count never going down; a file that is not a session stays and is logged; (2) `OutputImport` parses each agent output file of a run within retention (with never, every run) through the same `AgentWorkFeed` a running step uses, with launch markers dropped so a resumed chat counts once, and replaces that attempt's `agent.message`, `agent.tool` and `agent.block` events and their tool outputs in one transaction (`StepEventLog.replaceAgentEvents`); a file whose step does not resolve stays and is logged; (3) it renames `run-logs/<key>` and `agent-state/<key>` (a planner chat's home too) into `runFolder(key)`, each shell step output (`<key>-setup-output.txt`, `<key>-checks-output.txt`) to `logs/<phase>-output-log.txt` and each flat check log to its name in `logs/`, skipping a rename whose target exists; (4) it removes the files whose content is now stored, the reviewers' "starting" placeholders, every planner turn transcript, and every file and folder of a run past the retention or with no row.
  A file is removed only after its rows are committed, so nothing of a run within retention is lost.
  A run's own rows stay; the daily retention pass later removes the detail rows of a past-retention run.
  Named differences from the old behavior: a log is paged by byte offset where it was paged by line, the live log of an agent shows no text (its blocks are events), and an old run past the retention loses its resource chart and its full transcripts.
- **The one-time move of files** (`AttachmentsMove`, `history/upgrade/`) runs after `RunFilesUpgrade` at the start, and its server setting `attachmentsMove` marks it done, set only when nothing failed.
  For every run key, task owner and backlog chat key the database names (and no listing of `data/`) it moves the `attachments` and `images` folders out of the agent state into `data/runs/<key>/`, renaming only what the new place lacks.
  A task whose files are still held under its run's key gets its own owner (`backlog.<id>.task.<uuid>`) with a copy of them, written before `attachments_owner` is set, and a task that has not started loses the copy in its run; a task that has not started gets an owner even with no file, and a started task whose files are gone keeps none.
