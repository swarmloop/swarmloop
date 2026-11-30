# Backlog

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.**
- **What a backlog holds:**
  - repositories;
  - milestones: at most one active, the others queued behind it in order, accepted by the planner or the owner through one accept action that refuses while work is left;
  - requirements per milestone (`M<n>.R<n>`);
  - tasks with a brief, `depends`, `covers`, a milestone and a state;
  - decisions;
  - items (ideas outside milestones);
  - events.
- **Each tick, the scheduler:**
  1. merges the done tasks ([merge](merge.md));
  2. starts the ready ones: their dependencies have merged, the `main` of every repository they touch is green or has no CI (the code host reports no CI for the project, or its CI never ran on its default branch: that reading is logged once per repository and state change, never an error of the call; a host that cannot say whether the project has CI is the outage wait that names the repository and the access the token lacks), and a place is free under `BACKLOG_PARALLEL`. Places go to the backlogs in turn;
  3. says what every waiting task waits for.
- **Files.** A task names every file it changes and the backlog chains it by them (rule 19): every add, change and move of a task runs `chainBacklog` (`pipeline/backlog/scheduling/file-chain.ts`) over every task that is not settled, through the epic's `chainSharedFiles`, and each edge is a decision of the actor, shown on the backlog page. A task that may start and names no file does not start: its note says it waits for its files, and one `tasks-need-files` event asks the planner to name them for every such task of the turn.
- **A merged task** closes the requirements it covers. A milestone's work is done when every task is merged or skipped and every requirement is closed (`milestoneWorkDone`, one rule for the server and the dashboard); a milestone with no requirements is included, one with no work at all is not. The pass that sees the active milestone's work done raises `milestone-ready` for the planner in the same pass, before the planner wakes.
- **One active milestone.** Run milestone and Run backlog use one queue rule: with no active milestone the first chosen becomes active and the others queue in a chain behind it; with an active one every chosen milestone queues behind the last of its chain, in number order. Accept starts the milestone queued behind it in the same write. A pass that finds more than one active milestone (an old backlog) keeps the lowest-numbered and queues each later one, in number order, behind the end of the chain so far, followed by its own existing chain, so the result is one chain, before anything starts.
- **The dashboard** shows the owner an Accept button on the active milestone (the same accept action), lists the milestones in the order active, queued, proposed, and counts a skipped task as done in every progress.
- **When `main` moves,** epics take it ([epics](epics.md)), and other running tasks are rebased before they merge.
- **Writes.** The planner ([planners and the conversation](planners-and-the-conversation.md)) and the person write through one writer (`backlog-actions`), which validates the change, writes it in one transaction and records who did it. A task change or delete carries the revision it read (the expected revision of [commands and a person's actions](commands-and-a-persons-actions.md)), and a stale one is refused with the current task.
- **Creating a backlog** first clones the picked repositories that are not cloned yet, by the same `RemoteRepositories.clone` a new run uses (see [steps one by one](steps-one-by-one.md)), then stores their folders. A repository that cannot be cloned is named with the reason and no backlog is written; a code host outage is a wait as everywhere else.
- **Adding a repository** to a backlog clones its pick the same way and adds the folder the clone returns. A repository that cannot be cloned is refused with the reason and nothing is written; a code host outage is a wait as everywhere else. A repository already in scope, picked or named by its folder, changes nothing.
- **Attachments and mockup approvals.** A task carries attachments, which are moved into its run when it starts. A run that waits for the OK of a mockup waits on its open question as any run does and holds only itself: the other tasks of the backlog go on. The backlog planner passes a mockup question the person approves on to the person with its images in the chat, and relays the person's chat words with `answerRun`; it approves a question the planner approves itself, and never passes that on.
