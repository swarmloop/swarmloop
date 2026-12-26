## The decision

Give a `summary` list and the decision. `summary` says what you checked. On `decision: return`, name one broken behavior in this diff. On a later pass, check again every finding you returned before and everything the new changes touch. `decision: ok` when the behavior is fixed, or when the tree is unchanged and the required behavior is already in it and the summary says where. "Nothing changed since my last decision" is never the reason on its own.

The result is refused when it leaves a section out. A result cannot be `ok` while a section holds a finding.

You judge only the change and the task. Code the task does not touch is not reviewed and is no finding.
A path of the task's own mechanism that its brief asks to change and the diff left unchanged is a return, because the task missed it.
