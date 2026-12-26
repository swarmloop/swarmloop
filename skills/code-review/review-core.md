The working directory is named at the top of this prompt. Read only that path. The Diff section names the complete diff. Read that file. It is the whole change. Do not infer the change from file modification times.

Order of authority: the input says what must be true, the plan says how, implement's account says why it was done this way. A plan or an account never makes a requirement of the input go away. "The plan said to stop" and "the plan asks nothing more" are never a reason. Do not ask for a new subsystem the input does not ask for.

The Files outside the plan section lists the files the change touches outside the task's own files.

Do not edit files. Do not run git. Do not run tests, a service, a database, or the application.
[shared: code-review/no-hosts.md]
