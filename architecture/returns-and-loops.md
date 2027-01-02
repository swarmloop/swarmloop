# Returns and loops

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.**
- Checks, code-review, commit and pipeline return to implement with the reason.
- Whatever returns a run to implement replaces the return notes with its own in the one step close, the step's own notes when it writes them, else the notes of its issues.
  A checks return stores the tree it judged, whatever failed in it: a command, `looks` or the render of the pages.
  A stop at the loop limit carries the notes of the last return as its log when the step left no other text.
- The return limits are `MAX_RETURNS` and `MAX_PIPELINE_RETURNS`.
- `MAX_RETURNS` counts the visits of checks, code-review and pipeline, and the visits of commit that sent work back to implement.
- `MAX_RETURNS` also counts the turns of one drive that open the same step with no other step between them.
- A failed visit that runs again is counted by `MAX_LAUNCHES` alone, and a rebase or another step opens a new count.
- A run is never stopped by how many steps it took, and every such stop is a `LOOP_LIMIT` wait that names its step.
  A loop that goes on past them, or the same input twice, stops in a wait its planner holds, with the history of the returns.
  A part of an epic that waits for an unmerged sibling it named in its needs is not the same input asked again: the start gate holds every start of it but a person's until its epic reruns it once the sibling has merged ([epics](epics.md)).
- After a return is answered, the next round reviews again: by a fix, or by implement's account explaining why no change is needed.
  A checks return is the exception: an answer to it that leaves the files as the return found them (`changeFingerprint` of each repository, stored with the return when the checks step writes it, so a visit that runs again after a wait compares with the same tree; the visit that carries the planner's answer to its question is not refused) and has no question and no `needs` is refused with the reason, since the same failing check would only run again; a code review return and a pipeline return keep their no-change answers.
  A code review's input includes implement's account, so only the same tree with the same account is refused as the same input.
  A machine's start on the same input is admitted when the person answered every open question of the run after the step's last start, since those answers are input the step has not read ([planners](planners-and-the-conversation.md)).
- The failed CI jobs run once more on the same commit, with the same matrix values, only when every failed job looks flaky: a job of its matrix passed on that commit (the matrix jobs are those whose names differ only in a bracketed part, as `server-test-seeds part 1 (1)`), or it is the only job of its matrix name and its log names no file the run changed.
  A matrix whose jobs all failed, or any other failed job that does not look flaky, returns the run to implement at once.
  The re-run goes through the one re-run the server has for an outage, without its pauses.
  It happens once per commit and failed jobs: the latest failed log names them with their pipeline, so a new commit or other failed jobs run once more, and a Resume of a failed CI run still starts its failed jobs again.
  A pass is flaky: it is recorded through the flaky path, and the run goes on.
  A second failure returns the run to implement with the reason, as before.
- A finding that implement refuses comes back to the reviewer with implement's reason.
  If the two still disagree, it goes to the planner and then to the person.
- A finding the planner ruled out is closed and not returned again.
- A code-review visit that starts no reviewer does not count against `MAX_RETURNS`.
  A visit counts only when a reviewer's row comes before its own row, so a visit that only takes the planner's answers does not count.
