# Philosophy

swarmloop is built on five principles.
Each says how swarmloop holds it and links the rule that holds it, so this page restates none of them: [ARCHITECTURE.md](../ARCHITECTURE.md) is the one model, and its rules and process files are the owner of every detail.

## A deterministic server owns the flow

An agent does the work of one step; the server decides what runs next.
The steps, the routes between them, the limits and the waits are code and tables, not a model's choice, and an agent hands data to the server only as a result block that is checked against the step's schema.
So the same task takes the same path on every machine, and what happened to it can be read afterwards from one history.

See [the flow](../ARCHITECTURE.md#13-the-flow), [the rules, one per mechanism](../ARCHITECTURE.md#14-rules-one-per-mechanism) and [An agent visit](../architecture/an-agent-visit.md).

## Planners decide what their decisions cover, and a person is asked only what nothing covers

A person's time comes last.
When an agent cannot decide, it asks the planner that owns the plan; a planner that cannot decide asks the next one up; only the last one asks a person.
A planner acts on what its saved decisions already answer and records why, so the same question is not asked twice.
See [what swarmloop remembers](how-it-works.md#what-swarmloop-remembers).
A person steers through the planners the same way, by a message to the planner of the run.

See [Planners and the conversation](../architecture/planners-and-the-conversation.md), [Questions to a person](../architecture/questions-to-a-person.md) and [how a question travels](how-it-works.md#how-a-question-travels).

## One entry and one exit for every start and every question

There is one way to start a run, one door every agent start passes, one door through which a run's state changes and one chain every question goes up.
A new case is handled by changing that one path, never by adding a second one beside it, so a limit or a rule that holds in one place holds everywhere.

See [Starting a run](../architecture/starting-a-run.md), [Commands and a person's actions](../architecture/commands-and-a-persons-actions.md) and the [rules of the model](../ARCHITECTURE.md#14-rules-one-per-mechanism).

## Causes are fixed in the structure, never by one-off limits

When something fails, swarmloop looks for the cause and changes the design that allowed it.
It does not raise a timeout, add a retry or special-case one name to make a failure go away.
A wait for something outside swarmloop shows its next try, and a failure always ends in a state the flow already handles, so nothing needs a person to edit data.

See [Waits, places and timers](../architecture/waits-places-and-timers.md), [Recovery after a crash or restart](../architecture/recovery-after-a-crash-or-restart.md) and [the decisions the model rests on](../ARCHITECTURE.md#part-4-decisions-2411-2012-2212).

## Quality before speed

Work reaches you only after it has earned your attention: the project's own checks, three reviewers who can say no, and your CI, on the very tree that merges.
A change that passes is still a minimum bar, not proof that it is right, so you read a diff that already passed its own checks.
Nothing lands out of order, and a tested behavior is proven once, at the cheapest level that proves it.

See [Code review](../architecture/code-review.md), [Merge](../architecture/merge.md) and [Tests, CI and releases](../architecture/tests-ci-and-releases.md).
