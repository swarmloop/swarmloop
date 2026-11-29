# Epics

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.** An epic is a run (rule 1). Its plan splits the work into tasks, only when its own implement and review agents would not do the whole change well in one pass, and sizes each task for the subtask agents. A task has:
- `depends`, and `covers` (requirement ids);
- a **contract**: decisions any task may rely on, with a log of who decided what;
- **kept capabilities**: what must keep working, and which tasks touch it.
- **files**: every task names every file it changes, and tasks that share a file go one after another (rule 19).

Its implement step is the **split pass**, which runs on every change and in this order:

1. Commit the epic's own edits onto its branch. A conflict here goes to the epic's implement agent once every task is settled.
2. Take the child runs' reports and questions, and answer them through the epic's planner (rule 8). An answer may add, change or drop a task that has not started, or make a task wait for a sibling.
3. Turn the final review's partial or missing requirements into new tasks (gaps).
4. Take each task's *needs*: what it needs from a sibling, and wait for it.
5. Follow each task's state from its run.
6. Merge the green tasks into the epic's branch (rule 7). After each merge, the planner looks at what merged (*merge look*): it is told which files the task changed outside its plan, and it may change the open tasks. The other tasks move onto the new tip (rule 6).
7. Start the tasks whose dependencies are merged or skipped, up to `SUBTASKS_PARALLEL`. A task that waits for a sibling takes no place.
8. Then wait on the open tasks, or go on when all are settled. The epic then runs its own checks, review, merge request and CI on the whole branch like any run.

When `main` moves while the epic waits, the epic takes it (rule 6). A conflict goes to its implement agent, and the resolution is checked and reviewed before the open tasks move. An epic that ends closes every child that did not finish.
