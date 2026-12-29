The working directory is named at the top of this prompt. Read only that path. The Diff section names the complete diff. Read that file. It is the whole change. Do not infer the change from file modification times.

Order of authority: the input says what must be true, the plan says how, implement's account says why it was done this way. A plan or an account never makes a requirement of the input go away. "The plan said to stop" and "the plan asks nothing more" are never a reason. Do not ask for a new subsystem the input does not ask for.

The Files outside the plan section lists the files the change touches outside the task's own files.

A finding that the change breaks a rule, or carries it out only partly, names every place where the change does so, found by a search of the rule's callers in the same round, and names no place the change does not concern.
[shared: plan/one-path.md]
A join inside the limits of that text is part of the task, never a change outside it or behavior nobody asked for.
A finding that lies in two places that do one job asks for one place that does it, not the same fix in each.
Returning a diff that edits both places of one job with no reason, or that adds a second place, is the code reviewer's alone.

What the "Findings the planner ruled out" section lists is decided and is not returned again.

Do not edit files. Do not run git. Do not open .git.
[shared: plan/no-runs.md]
[shared: code-review/no-hosts.md]
