# Commit, merge request and CI

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.**
- **Commit.**
  The server commits only the planned paths, as the starter (`run-author`), and pushes.
  Every commit the server makes for a run carries the starter's identity from `run-author`.
  A run with no starter keeps the server's identity.
  The identity of a starter is only the no-reply address of their account, which the code host adapter gives; never the account's own or primary email, a private address or the server's environment.
  When that address cannot be read, the commit path ends in the held stop of a refused push, whose words name the person, the host and the unread address.
  A host that cannot answer is the outage wait, never this stop.
  Before each push of a run with a starter, every commit of the branch that is not on the remote and carries another author or committer is made again with the starter's identity, with the same tree, message and author date.
  This one place covers the commits that replaying rebases and the workspace guard kept with an earlier author, and a commit already on the remote is never rewritten.
  Branch names, commit messages and titles follow the repository's own format, which is Conventional Commits by default.
  The words of these names come from the run's `change` (type, scope and subject), which the plan always gives in English.
  The run as a whole names the request's title, the first commit, a rebase's commit and a part's merge title, each from the first of these that gives a `change`: the answer to a refused name, the newest plan or plan-improve result, the `change` the parent's plan gave this part, implement's newest result.
  With none, the subject is the run's summary: its ticket's, else its title, else its prompt's first line.
  A commit after the push, which answers a red CI, and an epic's commit of its own edits take the answer first, then implement's newest `change`, then the plan's; a commit after the push that implement named no type for is a fix.
  Branch names take the answer first, then implement's newest `change`, then the plan's, so a name already stored keeps its words.
  Only a name that the host refuses (a branch, a commit message or a title) goes to the implement agent once.
  The rule it learns is written into the `git` section of the repository's `.swarmloop.json`.
  The naming rules of a run are read from the commit its worktree stands on, and from the run's base commit when that file does not parse.
  A learned rule is written into the file when it is learned and kept with the run until a commit holds it.
  A value that a person or the agent changed or removed in the file is left as it is, and no later visit writes it back.
  A file that does not parse goes back to the implement agent, and a conflict in it goes to the conflict agent.
  A push that the host refuses because of a commit's author address goes to no agent and writes no rule.
  It ends in the held stop of a refused push, whose words name the cause, the commit, its address and what a person can do.
  Each code host adapter tells the two refusals apart in its own words.
  A read-only repository is never committed, pushed or rebased.
  `RebasedPublisher.pushRef` refuses it.
  No gate fingerprint reads a read-only repository: neither the stamp nor the comparison of the pipeline ref, nor the review report, reads it.
  A merge request in a repository that is read only now stays open, is not merged or watched, and does not count towards a merge.
  The run, task or part ends `merged` with what was merged in its written repositories, which may be nothing.
- **Merge request.**
  The server opens or updates it from the repository's template, with the report in its body between markers, and keeps the report current.
- **CI.**
  The pipeline step reads CI on the exact head commit.
  A red whose jobs never ran, timed out or failed before any of the project's own steps ran (the code host or the network could not be reached) is infra: nothing goes to an agent.
  Its failed jobs are re-run after set pauses, and the planner that holds the run gets what was tried when the last re-run ends the same way.
  One rule in `steps/shared/ci-outage` serves this step and the reading of main's CI.
  The failed CI jobs run once more on the same commit, with the same matrix values, only when every failed job looks flaky.
  A failed job looks flaky when a job of its matrix (one whose name differs only in a bracketed part, as `server-test-seeds part 1 (1)`) passed on that commit, or when it is the only job of its matrix name and its log names no file the run changed.
  A canceled, skipped, manual or running job is no pass, and the passed jobs are read from the checks of the commit, since the adapters leave them out of the failed jobs.
  A failed job whose matrix has other jobs and none that passed does not look flaky: the failure does not depend on the matrix value or on chance, and the run returns to implement at once.
  A failed job that does not look flaky returns the run anyway, so a re-run beside it would only delay the return.
  That re-run is the one re-run of a failed CI job: it goes through the same re-run as an outage (`steps/shared/ci-outage`), without its pauses.
  It runs once per commit and failed jobs, read from the latest failed pipeline log (`pipeline_log`, with each job's pipeline id): a new commit or other failed jobs run once more.
  A pass is recorded flaky by the one flaky recorder, and the run goes on.
  Each job of a finished CI is kept with the run (`ci_jobs`): its name, result and minutes, its wait for a runner, its start and end, and the minutes of each of its steps where the host lists steps, set-up steps apart from the job's own.
  A job is named as its host lists it for the step's returns and flaky passes (a GitHub adapter gives `jobName` for a commit with one workflow run, where the list has no workflow name), so the report finds its returns and its passes on a re-run.
  The CI is kept each time the step reads it finished: before its failed jobs run once more, when it is red, whether its logs can be read or not, and when it is green.
  Both code host adapters fill them, and the checks report of the repository reads them.
  A second failure returns the run to implement with the trace, as below.
  A Resume by a person or a planner of a run whose last CI run failed starts that run's failed jobs again on the same commit, instead of reading the old result.
  A machine wake (a timer, the reconciler, a relaunch) is an automatic visit and keeps the once-per-commit rule above.
  The host names the attempt a re-run request starts (`CodeHost.rerunFailedJobs`), and the watch after the request reads a run still shown at an older attempt as waiting, never as the result of the re-run.
  The commit step's re-run writes the attempts it started into `pipeline_ref`, and the pipeline step's first look waits for them the same way.
  A red job that failed in a step of the project has its cleaned trace saved, and the run returns to implement with it.
  A job that only CI fails, on the same content the checks passed, is marked CI-only.
  A job that failed and then passes on the same code is flaky: the one flaky recorder stores it, shows it on the run and in its merge request, and never stops the run.
  The finding reaches a backlog's planner only in the checks report of its repository, and no event of its own is sent.
  The same rule covers a browser check of the checks step that fails and then passes on the same tree, recorded by the same recorder (never run again, never a return).
  At each look that finds no CI run, the step asks the host why.
  A conflict or a closed request ends the wait at once.
  When CI never starts and the host names no cause, the step looks again on a timer and then triggers it.
  A run is done only when its merge requests are ready for review.
  A run writes only to the projects it changed, and whether a project has CI is decided in one place: the code host's answer (`CodeHost.ciEnabled`, each adapter by its own API, no third state).
  A host that cannot answer (no access, an outage) is the outage wait of rule 10: the task waits with a note that names the repository and the access the token lacks, never a guess.
  A project with none is left out at once and not waited for; when no project has CI the step ends skipped, and the swarmloop checks and the reviewers are the gate.
  A project with CI is waited for and judged, CI that runs only for merge requests included.
  Which checks make a branch's state, for main and a run's branch alike, is decided per check by the code host adapter (`PipelineCheck.counts`).
  Counted: the branch's own runs (push and pull request events on it; on GitLab its own push and merge request pipelines, never a tag's or a schedule's) and the check runs and commit statuses of outside CI apps.
  Shown with the branch's checks but never red or pending: runs of a tag, a schedule or a dynamic event (CodeQL's default setup), and code scanning results.
- **Delivery list.**
  A run stores one list, one entry per repository of the run: `read` (no work of its own, or read only), `publishing` (it has work, but its branch, pipeline ref or merge request are not all made yet) or `published` (all three made).
  Only the steps that make them write it: commit decides `read` or `publishing` through `hasOwnWork`, the one place that decides it for a written repository, and a read-only repository is always `read`; the merge request step marks `published` and writes `read` for a repository the code host answers nothing-to-merge for, and for a repository marked read only since the commit step.
  Commit, the merge request step, the pipeline step, the merge watch, backlog merge and the run page read the list and derive nothing of their own.
  A `read` repository is never asked for a branch check, a merge request, a CI wait or a merge.
  A run is done only when no entry is `publishing`, except a run whose CI was skipped, which ends skipped as before and never reaches a merge request.
  A task is merged when every `published` entry of a written repository is merged.
  A run made before the list has none and reads as every repository `published`.
