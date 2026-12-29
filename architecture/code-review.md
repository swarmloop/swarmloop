# Code review

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.**
1. A round starts the three reviewers together.
   Each one reads only its own skill and the diff, the brief, the requirements list, the Mechanisms section, the plan and the decisions.
2. Each answers `ok` or `return` with findings, and the server checks the requirements reviewer's answer against the requirements list.
   The code and behavior reviewers answer each of their named sections (`quality`, `security` and `architecture` for the code reviewer; `regressions` and `performance` for the behavior reviewer) as `checked` or with its findings, and the server refuses a result that leaves a section out, as it refuses a missing decision.
   A result cannot be `ok` while a section holds a finding: the server refuses it and the agent answers again.
   The code reviewer searches the tree before it writes its `architecture` section for code that already does what each new function, module, route or piece of state of the diff does, by its name and by the calls it makes, and checks the diff against the Mechanisms section and the map.
   Its findings are a diff that edits two places of one job with no reason to keep them apart, or that adds a second place; a new state or reason of a run, or a new kind of run; a second copy of shared state; a second read of data the flow already holds; state kept only in memory; or a mechanism change that leaves the map untrue.
   A finding about two places names both places and which one stays; every other finding names the new code and the existing path it duplicates or bypasses.
   A reason to keep two places apart counts only when the code bears it out and the plan's kept-apart list or implement's account gives it, and the finding never asks for a join wider than the limits of `skills/plan/one-path.md`.
   The findings on a diff that edits two places with no reason, or that adds a second place, are the code reviewer's alone: the requirements and behavior reviewers hold to the same rule for two places, so a join inside those limits is part of the task, and a finding about two places asks for one place that does it.
   A timer that works out stored data again, a write of a value that did not change, a write for each piece of a stream, a loop that sends one query for each item and a change that reads all stored data again are findings too.
   The behavior reviewer's `performance` section names second reads and recomputations as such findings.
   A reviewer judges only the change and the task, and writes nothing about code the result of the task does not depend on.
   What the result of the task depends on and the diff left undone is a return, whether the brief names its place or not, because the task missed it.
   The run's planner can still rule a finding out.
   A ruled-out finding is stored as an ok review for the tree it judged, whether or not the round goes back to implement.
   Reviewers are told of the ruled-out findings in every prompt, under "Findings the planner ruled out".
3. Any `return` sends the run to implement with the findings.
4. When all three say `ok`, the report visit writes the report for the merge request: what was decided, where to look, and what was refused and why.
   The stored document and the merge request body head it from the facts of the checks and CI; the run page heads it from the run's outcome (`Merged` or `Closed without a merge`, else the same heading) through `RunReport.renderForPage`.
5. A reviewer's question that it cannot settle goes up the chain (rule 8).
   A reviewer and the report read through a reader only when `READ_ROLES` names `code-review` or `code-review-report`; the reader is for searching and reading around the change, and the diff and the lines under review are read by the reviewer itself.
6. A round interrupted by a restart resumes only its own reviewers' files.

**Screens.**
7. The requirements reviewer compares the screenshots of the checks with the reference images and the design rules, by layout and order, cut or overlapping text, what the reference shows and the screen lacks, and a broken design rule.
8. The reviewer judges each approved picture against its screenshot of the newest checks round, the pictures a plan drew included, as strictly as a page.
   A page's picture is paired with the page as it opens, at the first size of a person's picture and at a drawn picture's own size, in the picture's scheme.
   A state's screenshot is the one the project's browser test saved for it.
   Every visible difference is a return: the size and weight of each text, which controls are large and which small, what sits in a card or panel, spacing and alignment, colours and the room each block takes.
   The review lists each difference region by region, or says that nothing differs, and a part judges the piece its task builds while the epic judges the whole page.
   A design rule the approved picture itself breaks is a line that begins `Note for the planner:` in the review, and it does not make the decision a return.
