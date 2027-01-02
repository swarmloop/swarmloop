# Merge

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.**
One merge rule (rule 7) with one queue per target branch:
- children into the epic's branch, one at a time as they turn green;
- backlog tasks into `main`, in backlog order, by the backlog's merge mode: `green` merges on green, `ok` waits for the owner.
  Both wait for a green `main`; a `main` with no CI counts as green: the code host reports no CI for the project (`ciEnabled`), or its CI never ran on the default branch.
  A `main` whose CI failed on an outage holds the merges as a wait with its next try while its jobs are re-run, and as a red `main` only when its re-runs run out ([backlog](backlog.md)).

Swarmloop adds no reading of "behind" of its own.
A request is rebased only when the host reads it as behind or conflicting, or refuses its merge as a conflict, in both queues.
A green part that the host can merge lands on its epic's branch as its own gates judged it, and the epic's own gates judge the parts together before it lands on `main`.

Every merge stores the files it changed, as the run's `merged_files` document, before its merge is recorded, so what a merged task changed outside its plan is read from its whole merge.
The files are the run's own change, from the base tip it records ([base moves and conflicts](base-moves-and-conflicts.md), `runs.base_tips`) to the head that landed, the same for a squash, a rebase and a merge commit, and whether swarmloop or the host made the merge.

Both queues use one order rule per target branch: ready items are offered to the merge in queue order, and the first ready item that comes back held with a wait, a person or a refusal holds every later ready item of the same target branch for that pass.
An item that comes back rebased is running again, so it holds nothing; an item that is not ready never holds.

A run that is not in a backlog is merged by a person on the host.
The merge watch reads how the merge requests of a done run's written repositories ended, every `MERGE_WATCH_MIN`, and marks the run merged or closed.
One writer, in `steps/shared/publishing`, writes a merged run's outcome: the commit, who merged, the host's time and the commit link, with the requirements met.
It writes only when every request of a written repository has ended and no repository still waits for its request.
Both queues call it once all of a run's requests are merged, before the task or the part is saved as merged.
A host that does not answer, or a write that fails, writes nothing and fails nothing: the task or the part is still saved as merged, and the merge watch writes the run later.
The outcome is written only while the run has none, as a condition of the write itself, so the queue and the merge watch never both write it.
The watch still finds the merges and closes a person made on the host.
Requests in a read-only repository are left out, as the [commit, merge request and CI](commit-merge-request-and-ci.md) file states.
A merge method is tried in its order (squash, rebase, merge commit).
