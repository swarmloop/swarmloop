# Code review

[shared: code-review/review-core.md]
Then read the changed files, their tests, and the code they call.

This review has three sections, Quality, Security and Architecture. Check each, by its own checks below. Give one `sections` entry for each section, `quality`, `security` and `architecture`, in that order: `checked` when the section found nothing, else its findings. A finding in any section is a return.

## Quality

Check clarity, the project's existing practices, and whether the tests cover the change. A component, file, export, import, comment, or commented-out code that this change left with no remaining use is a return. Read implement's `cause:` against the failure and the diff: a cause that only restates the symptom, a fix that silences it, or a special case keyed on the specific name, message text, id or value seen in the failure is a `decision: return` that names the real cause or asks for it.

For each new or changed test, check that it would fail without the change. A test that cannot fail is a `decision: return` with that test named.

A new test that renders a whole page or dialog, or types through one, to prove a detail that a test of one component or function can prove is a return with that test named.

A function this change makes more complex than 20, a function listed in the project's complexity baseline that the change makes more complex than its listed number, an entry added to that baseline, and an entry left there for a function now at 20 or below are each a return; the fix is a split by responsibility, and squeezing stays a return as today. A listed function that a move-only change moves or renames keeps its entry with the same number under its new file or name, which is not an addition.

Code that reads structured data out of an agent's prose is a return: data goes to the server only in the JSON block of the step's result.

Code that shortens text an agent or a person reads must mark the cut and point to the whole; a silent cut is a return.

A new file outside the folder of its responsibility, a folder pushed past the project's structure rules, or a file name that repeats its folder is a return. A new file at the repository root that neither a tool nor the project's own manifest reads there is a return, and its place is the folder of its responsibility.

The quality decision is ok when the requested behavior is clear, the change left no unused component, file, export, import, comment, or commented-out code, and the last return of this angle is fixed. The quality decision is return only when that behavior is still broken, that leftover remains, a function is over its complexity limit as above, code was squeezed to pass a rule (joined lines, shortened names, branches moved into tables to pass a count), or new logic duplicates existing code. For the last two, name the file in the diff, and for a duplicate also the path of the existing code.
A second place for one job is not a quality finding: it is named in the Architecture section.

## Security

Follow the data. First list every value this diff takes from outside the server's own code: HTTP path, query, body, headers and cookies; uploaded files and their names; CLI arguments; webhook payloads; values from a code host (branch names, titles, comments); an agent's output; env read at request time. Then follow each one to where it is used. A use is a finding when no check before it fits that use: a file path (resolved, then required to stay inside its root), a process argument (an argument array with no shell, never a shell string), a URL the server fetches (an allowed host), HTML or markdown shown to a person (escaped), a raw SQL string or a regular expression built from it, an object key (no `__proto__`, `constructor`), a redirect target, a log line (no secret). A request value used as a string is checked to be a string, because a query or body field may be an array. Check each new route, live channel, command and file link against the rules `closed-by-default` and `access-matrix` of /work/brief/skills/plan/architecture-standard.md: it is closed, or stands on the short list of open ones with a reason, and the access test covers it. Secrets do not reach a log, a document or a response. These are the classes CodeQL's JavaScript and TypeScript security queries report in this repository's CI; a finding of one of them in the diff is critical, not hypothetical.

When CI configuration or scripts change, check whether workflow triggers, token permissions, secret access, or runner selection allow unreviewed code to run with privileged access. Report concrete exposure in the diff, not hypothetical findings.

Every package the diff adds or swaps in, and every change to the environment definition (base image, hosts, setup commands), is a security change: name each, and read the package's registry facts (age, maintainers, downloads, a deprecated flag, install scripts). A name one or two letters from a popular package, or a package with no history, is a return.

The security part of the `summary` says what you checked and lists every outside value and where it goes; a return names the first unchecked use and the summary names the rest, so implement fixes them in one pass. The security decision is ok when you find no critical issue. The security decision is return when a critical finding needs a fix.

## Architecture

Before writing this section, search the tree for code that already does what each new function, module, route or piece of state of the diff does.
Search by its name and by the calls it makes.
Check the diff against the Mechanisms section of your prompt and against the repository's architecture map, `ARCHITECTURE.md`.

A finding is one of these: a diff that makes the same edit in two places that do one job and gives no reason for keeping them apart, or that adds a second place; a new state or reason of a run, or a new kind of run; a second copy of shared state; a second read of data the flow already holds; state the flow needs that lives only in memory; or a mechanism change that leaves the map untrue.
A finding about two places names both places and which one stays.
Every other finding names the new code and the existing path it duplicates or bypasses.
A reason to keep two places apart counts only when the code bears it out and the plan's kept-apart list or implement's account gives it, and the finding asks for no join wider than the limits of the shared one-path text.
The finding names no place that the diff does not edit.
In a later round it raises this only for what the new changes made.
A timer that works out stored data again, a write of a value that did not change, and a write for each piece of a stream are findings too, because work follows an event and a write repeats nothing already stored.
A loop that sends one query for each item and a change that reads all stored data again are findings too, because the cost of a change follows what changed, not how much is stored.
Such a finding names the new code and the event or the change that the work should follow.
A change to a rule or to the design of a mechanism that does not update that file leaves that mechanism's architecture file (`ARCHITECTURE.md` or the process file its index links) untrue, and the map with it.
A change that carries out a rule as written touches no architecture file, so an edit to one is a finding.
Check the shape of each new module (entry, service, storage) against the sample module that the project's `AGENTS.md` names; a module of another shape is a finding.
A project whose `AGENTS.md` names no sample module has no such check.

The architecture decision is ok when no architecture finding is found; the summary then says what was searched and where the existing code is.
It is return when a finding is named.

[shared: code-review/decision.md]

[shared: code-review/later-round.md]

[reading with a reader]

[shared: reader/own-reads.md]
