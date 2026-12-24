# Code review

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.**
1. A round starts the three reviewers together.
   Each one reads only its own skill and the diff, the brief, the requirements list, the Mechanisms section, the plan and the decisions.
2. Each answers `ok` or `return` with findings, and the server checks the requirements reviewer's answer against the requirements list.
   The code and behavior reviewers answer each of their named sections (`quality`, `security` and `architecture` for the code reviewer; `regressions` and `performance` for the behavior reviewer) as `checked` or with its findings, and the server refuses a result that leaves a section out, as it refuses a missing decision.
   A result cannot be `ok` while a section holds a finding: the server refuses it and the agent answers again.
   The code reviewer searches the tree before it writes its `architecture` section for code that already does what each new function, module, route or piece of state of the diff does, by its name and by the calls it makes, and checks the diff against the Mechanisms section and the map.
   Its findings are a second path for one job, a second copy of shared state, a second read of data the flow already holds, state kept only in memory, or a mechanism change that leaves the map untrue, and each names the new code and the existing path.
   The behavior reviewer's `performance` section names second reads and recomputations as such findings.
   A reviewer judges only the change and the task, and writes nothing about code the change did not touch.
   A path of the task's own mechanism that its brief asks to change and the diff left unchanged is a return, because the task missed it.
   The run's planner can still rule a finding out.
3. Any `return` sends the run to implement with the findings.
4. When all three say `ok`, the report visit writes the report for the merge request: what was decided, where to look, and what was refused and why.
   The stored document and the merge request body head it from the facts of the checks and CI; the run page heads it from the run's outcome (`Merged` or `Closed without a merge`, else the same heading) through `RunReport.renderForPage`.
5. A reviewer's question that it cannot settle goes up the chain (rule 8).
   A reviewer and the report read through a reader only when `READ_ROLES` names `code-review` or `code-review-report`; the reader is for searching and reading around the change, and the diff and the lines under review are read by the reviewer itself.
6. A round interrupted by a restart resumes only its own reviewers' files.

**Screens.**
7. The requirements reviewer compares the screenshots of the checks with the reference images and the design rules, by layout and order, cut or overlapping text, what the reference shows and the screen lacks, and a broken design rule.
8. A page the run builds from a mockup its own work drew (see [checks and the project environment](checks-and-the-project-environment.md)) is also judged by look against the render of that mockup at the same size: the size and weight of each text, which controls are large and which small, what sits in a card or panel, spacing and alignment, colours and the room each block takes.
   The data is the same and one renderer draws both, so every visible difference is a return, and the review lists for each page and size what differs, region by region, or that nothing does.
   A page with approved pictures is judged against each of them the same way, the whole page and its pieces, though the picture is not drawn by the renderer: every visible difference is a return listed region by region, a part judging the piece its task builds and the epic the whole page.
9. An approved mockup is final: the reviewer never returns its look.
   A design rule the mockup itself breaks is a line that begins `Note for the planner:` in the review, and it does not make the decision a return.
   Only a plan writes the mockups folder, which the checks step enforces before review.
