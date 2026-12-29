# Steps one by one

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

| Step | Runs as | Does | Ends |
|---|---|---|---|
| requirements | server and agent | Builds the requirements record from the prompt, tickets (Jira) and linked pages (Confluence, Drive, paste), read with the starter's connections. | next |
| prepare | server | Puts the run's repositories in place (clone, add, create) and records them. | next |
| research | agent | Reads the code and writes the impact list, the mechanisms the task touches with their owners and the map's rule (each with its name, its owner files, its rule, the job's existing place, its other places of the same job as `also` (a part sends none), and `new` with its reason when the tree lacks it, kept by the server as the `mechanisms` artifact for later steps), the questions it cannot settle, and the sibling tasks it needs (for a child run). | next; wait on questions |
| plan | agent (the run's planner) | Writes one checklist, or questions, or a split into tasks with `depends`, `covers`, a contract and kept capabilities (when `SPLIT` allows), and names each item's mechanism from the research list; the server refuses an item that names no listed mechanism, and a `new` mechanism whose items list no architecture file, and a plan that leaves a named second place out, neither joined nor listed in `apart`, is refused however the plan comes (not an answer with no plan, nor a task added later to a split); for a page the brief names to check that has no approved picture, it draws pictures of the page and of each state it builds, sees its renders and redraws until they follow the brief and the design rules, then asks for the OK as `design.approval` says; also answers a person's messages. | next; jump to branch |
| plan-improve | agent | Checks the requirements list against the input and the plan's coverage, adds what is missing, and checks each item's mechanism and each `also` place the same way, refusing a second place the plan neither joins nor lists in `apart`. | next; back to plan |
| branch | server | Creates the feature branch per repository. For an epic, it pushes the branch to every repository first: the child runs start from it, sync with it and target it, and nothing says yet which repositories they change. The worktree is clean when it runs: the branch step carries no drawn files. It refuses a worktree with any change, and the refusal names each path it refuses. | next |
| implement | agent, or server for an epic | Applies the checklist in the worktree, in the owners the Mechanisms section names and calling the code of each job the section says exists, and joining a second place that shows while it works or that a return names (its summary says which); the agent never commits or pushes. For an epic, it runs the split pass (see [epics](epics.md)). It also takes returns, conflicts and a planner's answers. | next; jump (to implement, commit, checks or code-review); wait |
| implement-improve | agent | Looks for gaps in the change and fixes only those. An epic skips it, because each task checked its own work. | next |
| checks | server, in the project image | Runs the project's checks on the worktree (see [checks and the project environment](checks-and-the-project-environment.md)). | next; return to implement |
| code-review | three agents, then a report | Judges the change (see [code review](code-review.md)). | next; return to implement |
| commit | server | Commits the planned paths as the starter and pushes only the repositories whose branch has a commit beyond its base (`hasOwnWork`), or starts CI again for a branch that is already pushed. A repository the run only read gets no push, no pipeline ref and no merge request. | next; return to implement (a refused name); jump to done (nothing to merge) |
| merge-request | server and agent | Opens or updates the merge request, with the report in its body. It stays a draft until the run is done. | next; back to code-review on stale gates |
| pipeline | server | Waits for CI on the head commit of each project that has CI. A red job goes back to implement with its trace (see [commit, merge request and CI](commit-merge-request-and-ci.md)). | next (done); return to implement; back to code-review |
| done | — | The run waits for its merge (see [merge](merge.md)). | — |

**The start of a step.**
Every step start goes through the run driver, and it waits for the moves of its run to end first (see [base moves and conflicts](base-moves-and-conflicts.md)), so a step opens the moved tree: a start by a command, by the driver after a planner's answer, by a planner's turn or by a person.
From the moment no move is in flight until its step ends, the run reads as stepping (`RunMoves.beginStep`), and a move sent then does not touch its tree.

**Where a repository lives.**
A remote repository is picked by owner and name (`acme/team/app`, the label the picker shows) and placed in the checkout folder of its bare name, or in `<name>-<owner>` (the owner path with `/` turned into `-`) when another repository holds the bare name. `RemoteRepositories.clone` is the one clone path: it takes an `owner/name`, or a bare name that one repository has, and returns the folder (`steps/prepare/checkout-placement.ts` chooses it).
A run's projects and a backlog's repositories end up holding folder names: the requirements step clones the picks and stores the folders, and creating a backlog and adding a repository to one (see [backlog](backlog.md)) do the same through the same call.
