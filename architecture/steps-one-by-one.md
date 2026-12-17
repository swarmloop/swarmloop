# Steps one by one

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

| Step | Runs as | Does | Ends |
|---|---|---|---|
| requirements | server and agent | Builds the requirements record from the prompt, tickets (Jira) and linked pages (Confluence, Drive, paste), read with the starter's connections. | next |
| prepare | server | Puts the run's repositories in place (clone, add, create) and records them. | next |
| research | agent | Reads the code and writes the impact list, the questions it cannot settle, and the sibling tasks it needs (for a child run). | next; wait on questions |
| plan | agent (the run's planner) | Writes one checklist, or questions, or a split into tasks with `depends`, `covers`, a contract and kept capabilities (when `SPLIT` allows). Also answers a person's messages. | next; jump to branch |
| plan-improve | agent | Checks the requirements list against the input and the plan's coverage, and adds what is missing. | next; back to plan |
| branch | server | Creates the feature branch per repository. For an epic, it pushes the branch to every repository first: the child runs start from it, sync with it and target it, and nothing says yet which repositories they change. The worktree is not clean when it runs: the plan wrote its drawn mockups into it. The plan's own writes are the files its stored results record, from every visit of the plan that draws, including one that asks for a mockup's OK (each drawn mockup, at its path in the project's mockups folder, with the HTML of its latest entry). The step carries them onto the branch, where the run's commit commits them like any planned path and an epic's split pass commits them onto the epic's branch before its parts start. It reads the plan's own writes through the same rule as the mockups check (`ownWrites` and `foreignPaths`), the run's pictured pages included: the removal of a pictured page's committed HTML is the run's own write. A pictured page that an earlier visit of the plan drew has that drawing put back as the base holds it before the switch, since the picture is its mockup. It refuses a worktree with any other change, and the refusal names each path it refuses. | next |
| implement | agent, or server for an epic | Applies the checklist in the worktree; the agent never commits or pushes. For an epic, it runs the split pass (see [epics](epics.md)). It also takes returns, conflicts and a planner's answers. | next; jump (to implement, commit, checks or code-review); wait |
| implement-improve | agent | Looks for gaps in the change and fixes only those. An epic skips it, because each task checked its own work. | next |
| checks | server, in the project image | Runs the project's checks on the worktree (see [checks and the project environment](checks-and-the-project-environment.md)). | next; return to implement |
| code-review | three agents, then a report | Judges the change (see [code review](code-review.md)). | next; return to implement |
| commit | server | Commits the planned paths as the starter and pushes only the repositories whose branch has a commit beyond its base (`hasOwnWork`), or starts CI again for a branch that is already pushed. A repository the run only read gets no push, no pipeline ref and no merge request. | next; return to implement (a refused name); jump to done (nothing to merge) |
| merge-request | server and agent | Opens or updates the merge request, with the report in its body. It stays a draft until the run is done. | next; back to code-review on stale gates |
| pipeline | server | Waits for CI on the head commit of each project that has CI. A red job goes back to implement with its trace (see [commit, merge request and CI](commit-merge-request-and-ci.md)). | next (done); return to implement; back to code-review |
| done | — | The run waits for its merge (see [merge](merge.md)). | — |

**Where a repository lives.**
A remote repository is picked by owner and name (`acme/team/app`, the label the picker shows) and placed in the checkout folder of its bare name, or in `<name>-<owner>` (the owner path with `/` turned into `-`) when another repository holds the bare name. `RemoteRepositories.clone` is the one clone path: it takes an `owner/name`, or a bare name that one repository has, and returns the folder (`steps/prepare/checkout-placement.ts` chooses it).
A run's projects and a backlog's repositories end up holding folder names: the requirements step clones the picks and stores the folders, and creating a backlog and adding a repository to one (see [backlog](backlog.md)) do the same through the same call.
