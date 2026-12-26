# Base moves and conflicts

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.**
Rule 6, one path:
1. The base moved: the host reads the run's request as behind or conflicting or refuses its merge as a conflict, the run's head no longer merges into its target when its checks start, the run's base is rewritten under it (an epic takes `main`), or the run needs a sibling's merged work.
   A move happens before checks, when the run's head with its uncommitted work no longer merges into its target (git's merge check against the fetched target, with git's own merge base), and at the pipeline as soon as the host names a conflict.
   A head that is only behind its target and still merges into it is not moved.
   A target that cannot be fetched is named in the checks visit, and checks run as before.
   A sibling that lands only adds to the base: a green part that the host can merge is not moved.
2. Fetch it and rebase the run's branch onto it, writing a journal first.
   A move carries only the run's own change: what lies between the base tip the run stands on and its head, as `git rebase --onto <new> <tip>` does, never what git's merge base adds once the base was rewritten.
   The tip is recorded per repository in `runs.base_tips`: when the worktree is made (prepare), after each move (written with the move, before the journal completes) and after a child catches up.
   A run with no recorded tip takes it, at its first move, from the journal history main already keeps: its own completed moves and its parent's heads before they moved.
   A run with no change of its own stands on the new tip, with no agent, no conflict and no commit; so does a run whose worktree is still detached because it has not reached its branch step (`isBeforeBranch`, `git/rebase/carry/before-branch.ts`), such as a child that asked for needs at research or plan.
3. On a conflict, park it and go to implement.
4. The conflict agent resolves it.
5. The resolution goes through checks and review.
6. Publish the rebased branch, and move the run's children onto it.

No rebase of an epic waits for its parts: a clean rebase of an epic, whoever sends it, moves its open parts onto the new tip (see [epics](epics.md)).
A move and a step of one run never overlap.
`RunMoves` keeps every move of a run in flight from when it is sent (a rebase command, from its acceptance) until it ends, and a step start of that run waits for it (see [steps one by one](steps-one-by-one.md)).
When a move runs, it looks again whether the run works or a step of it is under way (`RunMoves.stepping`): a part its parent moves then keeps its tree, and the move becomes its pending rebase, taken before its next step.
Any other sender (a person, a planner, the epic's main move) is refused as a running run is, the refusal that frees the command's key, so the sender tries again.
A server that stops in the middle of a move goes on with it, and the step still waits for it.

The journal makes a rebase that a crash cut finish or roll back.
Every git operation on a worktree takes that worktree's lock, so two operations never touch one worktree at once.
