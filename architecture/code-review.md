# Code review

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.**
1. A round starts the three reviewers together. Each one reads only its own skill and the diff, the brief, the requirements list, the plan and the decisions.
2. Each answers `ok` or `return` with findings, and the server checks the requirements reviewer's answer against the requirements list. The code and behavior reviewers answer each of their named sections (`quality` and `security`; `regressions` and `performance`) as `checked` or with its findings, and the server refuses a result that leaves a section out, as it refuses a missing decision.
3. Any `return` sends the run to implement with the findings.
4. When all three say `ok`, the report visit writes the report for the merge request: what was decided, where to look, and what was refused and why. The stored document and the merge request body head it from the facts of the checks and CI; the run page heads it from the run's outcome (`Merged` or `Closed without a merge`, else the same heading) through `RunReport.renderForPage`.
5. A reviewer's question that it cannot settle goes up the chain (rule 8). A reviewer and the report read through a reader only when `READ_ROLES` names `code-review` or `code-review-report`; the reader is for searching and reading around the change, and the diff and the lines under review are read by the reviewer itself.
6. A round interrupted by a restart resumes only its own reviewers' files.
