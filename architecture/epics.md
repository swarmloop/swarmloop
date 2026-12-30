# Epics

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.**
An epic is a run (rule 1).
Its plan splits the work into tasks, only when its own implement and review agents would not do the whole change well in one pass, and sizes each task for the subtask agents.
A task has:
- `depends`, and `covers` (requirement ids);
- a **contract**: decisions any task may rely on, with a log of who decided what;
  A merge look or a planner's reply writes a line into it only when the planner gives a decision, and the file chain writes none.
- **kept capabilities**: what must keep working, and which tasks touch it.
  The lines follow the task list: a dropped task leaves each line that names it, a line left with no task moves to the tasks that cover the dropped task's requirements, or goes with a recorded reason.
  A reply is checked only for what it adds, never for a stored line it cannot change.
- **files**: every task names every file it changes, and tasks that share a file go one after another, except a file the docs list of its repository names, which ties nothing (rule 19).
  With several repositories each file starts with its repository (`web/README.md`), and a docs list covers only its own repository.
- **mechanisms**: the plan lists the mechanisms of the whole epic, from the research list, and every task names the mechanism it works in.
- **one owner per shared change**: a change several parts need is a contract item with one owner task, and no other part makes it.
- **no new mechanism in a part**: a part works only in the mechanisms its epic listed and never adds one of its own.

A task **has not started** while its status is `pending` (as planned) or `waiting` (as the split pass stores it); `hasStarted` (`contract/steps/subtask.ts`) is the one test.
Only a task that has not started may change or go: the plan review, a plan reply, a starter answer and merge look all use it.
The one exception is a `changeTask` that only adds files to a started task, as the failed job of a part needs.
Every planner turn of an epic with started parts uses one action set and `applyStarterAnswer`: a part's question, the look after a merge, a message while a step drives the run, a message while none does, and a held stop.
A turn outside the pass stores a pending planner change, and the pass the server starts takes it.
Every other status (running, green, blocked, merged, skipped) is started, and is only taken as stored.

**An epic's Stop and Resume.**
An epic's Stop records in `epic_stopped_tasks` every part it stops this way (a part that has started and not ended, whatever it waits on), kept with those an earlier Stop recorded, and sends a stop to each part.
A part the epic has not launched stays as it is, and the epic's pass launches it after the Resume.
A person's Resume of the epic resumes exactly the recorded parts that are still stopped and empties the record.

**A replay of an epic.**
A replay halts the epic's work in flight without recording a stop, then removes part runs.
A replay from plan or plan-improve removes only the runs of the tasks that have not started (the stored plan's `hasStarted`): the new plan keeps every started task as stored, so a started part keeps its run, work and merge requests.
A replay from an earlier step removes every part's run, as does Remove of the epic.
One removal path serves all three, with the task ids to keep.

**When a run may split, and what marks an epic.**
A run may split when it is not a subtask and either the server's `SPLIT` is `auto` or the run is already an epic (`splitLimits`, `steps/plan/tasks.ts`); there is no per-run flag, and no start, create body or row decides it.
An epic keeps its tasks and may add tasks whatever `SPLIT` is now, and its planner changes them with the part actions in every turn.
An epic is a run whose plan split: plan-improve marks it with `epicAt` when the plan becomes a split and clears the mark when the improved plan does not split.
Every check of an epic (stop, remove, rebase, branch names, implement, code review, wakes, epic leftovers, task figures, open items) reads that mark through `isEpic` (`contract/steps/subtask.ts`); a run whose plan did not split is no epic, whoever made its row and whatever `SPLIT` was.

**What a part sees of its epic.**
Every visit of a part sees, read-only, the attachments and images of its epic, the approved pictures among them, and a person never sends them again.
The part's prompt says where they are, in the place it says where the part's own attachments are ([an agent's visit](an-agent-visit.md)).
Every part of an epic whose plan names a page's approved picture checks that page, and judges the piece its task builds against the picture; the epic judges the whole page.
A part leaves out a checked page that no screens name when only the epic's approved picture asks for it, and the epic checks that page.
An epic draws in its own plan, before it splits, so one look covers all its parts.
Its approved pictures are attached to the epic.
A part draws nothing for a page its epic has a picture of.

**A part's failure.**
A failure in a part of an epic is fixed or asked about, never left as a silent block.
A part fixes its red check, also in the files of a sibling that is already merged into the epic, or asks through `needs` for an unfinished sibling it waits for.
A part's asks are its planner's: its question, a need that names no task, a hand-back and a pipeline failure that repeats on the same commit wait for the epic's planner, and reach a person only when that planner passes them on.
Every open item of a part, answered or not, is held by the epic's planner (`markHolders`, `steps/shared/questions/question-holds.ts`), so a part reads "waiting for the epic's planner" and never `NEEDS_ANSWERS`.
A part's question holds only that part: the epic counts it toward neither `needsAnswers` nor `asksPlanner`, and the epic's pass, which merges green parts and starts ready ones, goes on while it is open.
The epic's page shows it at every step of the epic (`openItems`, `steps/shared/questions/open-items.ts`) until it is answered or its task is skipped.
A part's question goes up releasing the part that asked, never the epic (`releaseAsked`, `pipeline/planner/escalation.ts`).
The part holds its question: it waits for the epic's planner while the planner holds it, and for the person once it is passed on or when no backlog started the epic.
The part's wait is worked out and written when its question changes (asked, passed on, answered), through `releaseAsked`, `releaseNewAsks` and `releaseAsking` in `pipeline/planner/escalation.ts`, with one read of the epic's questions for all its parts (`QuestionHolds.partFacts`), and never on a pass or a read.
The epic's own question, told from a part's by the asker in the stored parts (`isPartQuestion`, `steps/shared/questions/question-parts.ts`), still holds the epic.
A failed job in a file that no task of the epic lists goes to the part, and so does a test that the part's change broke or slowed in a file that an unfinished sibling lists too.
The part sends it up as a `question` that names the failed job and the file, and a CI failure that repeats on the same commit goes up the same way (`retryUnchangedPipeline`, `steps/implement/returns/pipeline-return.ts`).
Its planner gives the part the file with a `changeTask` that only adds files, the one change a started task takes, and the file reaches the part as a revision of its plan.
When the sibling that lists the file has not started, the planner gives it a `changeTask` `depends` with the part added, so it waits for the part; when it has started, the planner makes the part wait for it with `waitFor`, since the chain adds no edge between two started parts.
The part then fixes the cause of the failure in that file, never by loosening an assertion, raising a timeout or adding a retry.
`outOfScope` names the files of the work a part leaves out, and never another task's work.
An entry with a file that another task of the epic lists in the parent's `subtasks` is refused in the launch with "outOfScope: <file> is <task>'s; that work is <task>'s, leave it out", so it never becomes a wait.
An entry whose files no task lists is a hand-back to the epic's planner.
Only the escalations of a part's implement and implement-improve wait in the part's chat for the epic's planner.
The chain closes the part's other escalations (plan, research, code review) as taken when it hands their questions up, so the epic's questions carry them and the part's own drive is not held by them.
A machine's start of a part that waits for its planner goes through while the part's own chat holds its question or an escalation, so its own planner takes that first.
With neither in the chat, the start is refused on the same input as any other.
The start after an answer is named by the newest answer that waits for the step.
Implement and implement-improve read and take every answer that waits for them, oldest first, and the later one holds where two differ.
It never does an unfinished sibling's work, and the code reviewers hold the same line: they return a change to another task's file only when that task is not merged.
An answer to a checks return that changes nothing and asks nothing is refused ([returns and loops](returns-and-loops.md)).

**A busy part.**
Every start, resume and answer an epic sends to a part (launch of a task, a stopped part's resume, a planner's answer, a needs rerun) goes through the one part delivery, and the epic waits for the door's answer and for the command's outcome.
A refusal as already running (code `RUN_BUSY`, one typed refusal wherever a start meets it: the door, the start itself, a lost claim) is stored on the part and sent again at the epic's next pass; the epic's step goes on and waits.
A part that is busy is a wait of its epic, never a failure.
Any other error fails the epic's step.

Its implement step is the **split pass**, which runs on every change and in this order:

1. Commit the epic's own edits onto its branch.
   A conflict here goes to the epic's implement agent once every task is settled.
2. Take the child runs' reports and questions, and answer them through the epic's planner (rule 8).
   Each answer is kept in the part's one record of answers, and a later launch of the part that asks the same line is told that answer in the launch ([planners and the conversation](planners-and-the-conversation.md)).
   An answer may add, change or drop a task that has not started (defined above), or make a task wait for a sibling.
   An answer that tells a started part to wait (`waitFor`, in the epic planner's answer or in its answer through the planners' chain) stores the part's needs and starts no pass, also when it answers a need of the part that names no task; the part waits as in step 4.
3. Turn the final review's partial or missing requirements into new tasks (gaps).
4. Take each task's *needs*: what it needs from a sibling, and wait for it.
   A part whose needs leave it waiting for siblings (each need names a sibling it depends on, or that this pass makes it depend on, and not every one has settled: `waitsForSiblings`) waits for them: the pass shows the wait on its run (`waiting for <sibling>: <what>`), it holds no place, and nothing is asked of a planner or a person.
   Every start of such a part that is not a person's (a held start sent again, a planner's answer or resume, the machine's resume) is held at the start gate with the same wait, so it is never the same input asked again; a person's start is not held and clears the needs, which belong to the visit that wrote them.
   Once every sibling it named has merged, the pass moves the part onto the epic's tip and reruns it, with the sibling's merge as a line of its handoff.
   A need outside `depends` on an open sibling gets its new edge from this pass and then waits, and is held like the others.
   A need on a sibling that depends on the part, or on a task that does not exist or that merged before the need was written, is not held and keeps its own path: a refusal or a question.
5. Follow each task's state from its run.
   A task marked running whose run never started (waiting at requirements, with no attempt), such as the new run `open` makes after a replay removed the old one, is a new start: it waits for a place like a ready part, and the keeper's grant launches its run through the one part delivery.
6. Merge the green tasks into the epic's branch (rule 7).
   After each merge, the planner looks at what merged (*merge look*): it is told which files the task changed outside its plan, and it may change the open tasks.
   After a merge only the tasks whose merge request conflicts, or that wait on a person or a sibling, move onto the new tip (rule 6).
   A green task that does not conflict lands as it is.
7. Start the tasks whose dependencies are merged or skipped, in plan order, that the place keeper grants.
   The pass gives back the places it did not use.
   A task that waits for a sibling holds no place.
   A part's run is stored queued from its start until its claim, so the count holds it.
   The epic's own pass holds no place; its own agent (a conflict, a fix, its review, its merge request) holds one like any run.
8. Then wait on the open tasks, or go on when all are settled.
   The epic then runs its own checks, review, merge request and CI on the whole branch like any run.

A pass that drops a task closes its run at once, with the planner's reason.
Every pass closes an open part run whose task the list no longer holds, so a close that failed is tried again.
A part has ended when its run is done or its task the list no longer holds; a closed part's id is not used again.
A task the planner adds under the id of a part that has ended is refused, in a stored change, in an answer to a part's question, in a message and in the epic planner's own turn, so the planner gives it another id.
A gap task takes the first `gap-<n>` id that no part that has ended holds.

An epic takes `main` (rule 6) when a green head of `main` carries a merged fix of main (a task of its backlog with `fixesMain` for that repository) that the epic's worktree does not hold, also while its parts run.
It also takes `main` at its merge, on the main wake of a held run (the epic or one of its parts), and on a planner's or a person's Rebase.
Any other new head of `main` waits for the epic's merge.
No rebase of an epic waits for its parts: a clean one moves every open part onto the epic's new tip with a note, whoever sent it.
A part that waits moves now and keeps its wait, a part that waits for its merge moves now, and a part that works takes the move as its pending rebase before its next step.
A conflict goes to its implement agent, and the resolution is checked and reviewed before the open tasks move.
An epic that ends closes every child that did not finish.
