# The architecture standard

Every project swarmloop starts or rewrites is built to these rules, and each rule is held by a check of the project.
Each rule has an id, what it asks, what the project must have for it to apply, and what its check must fail on.
A rule applies when its kind is in the `has` of the project's `architecture` section, or always, and in each repository of a product where its thing lives.
The kinds are database, api, accounts, pages, jobs and outside-services.
`jobs` is any work that takes long, runs on a schedule or comes from a queue, also before the project has a queue.
When one product is several repositories, a rule holds in each repository where its thing lives: `contract` in the repository of each client, `browser-defences` in the one whose answers a browser reads, and its entry stands there even when `has` lacks the kind.
The standard names no language and no tool: the stack's usual tool fills each rule, or a small script of the repository where the stack has none.
The size, folder and cycle rules stand in /work/brief/skills/implement/project-base.md, and the query rule stands where the skills already state it; this file points to them and does not repeat them.

## Structure

- `modules` (applies: always): the code is cut by business area, one application, and every module has the same shape of entry, service and storage, where the entry holds no business rule and the storage no decision. Fails on: a folder that no module or named shared part owns, and on a module of another shape.
- `boundaries` (applies: always): a module reaches another only through its one public file, and no cycle exists between modules. Fails on: an import past the public file, and a cycle between modules.
- `table-owner` (applies: database): one module writes a table, and another module reads it through the owner's public file, which offers reads by a list of ids, or through a named read query that joins what one page needs and writes nothing. Fails on: a write from outside the owner, and a read of another module's table past its public file and past the named read queries.
- `shared-once` (applies: always): access, input checks, errors, lists, money, time, settings, logs, mail, files, the queue and the audit log each have one place, made when the first module needs it and never as an empty shell. Fails on: a direct call past that place.
- `contract` (applies: api): the API has one description, and the types of every client come from it, and with several repositories the client keeps the description with the commit it came from. Fails on: a client and the description that differ, and an application whose operations or answers differ from the description.

## Data

- `schema` (applies: database): foreign keys, unique keys for what must be unique, an index for each foreign key and, on a growing table, for each filter or order of a list, exact money with its currency, times in UTC, and no JSON in place of a relation. Fails on: any of these missing or broken in the real schema, which the check reads.
- `growth-marked` (applies: database): each table is marked as growing or fixed. Fails on: a table with no mark.
- `transactions` (applies: database): one use case is one transaction opened by the service that starts it, no outside call, mail or message is sent inside it, and two people who change one record at once do not lose a change. Fails on: an outside call inside a transaction, a use case that fails half way and keeps a part of its changes, and on a test of two changes at the same time that loses one.
- `migrations` (applies: database): every schema change is a migration, run on an empty and on a filled database. Fails on: a schema change with no migration, and on a migration that breaks on either database.

## Security

- `closed-by-default` (applies: accounts): a route, a live channel, a command and a file link need a signed-in person and a named right, unless they stand on a short list of open ones with a reason. Fails on: one that is neither closed nor on the list.
- `access-matrix` (applies: accounts): each route, channel, command and file link is called without a sign-in, with a role that lacks the right, and for a record of another person or tenant, for read, change, delete, list, search, export and file, and the list is what the started application has registered, never one written by hand. Fails on: a call that is let through, and on a new route with no data in the test.
- `input` (applies: api): a schema at the entry checks every outside value, refuses a field it does not know and limits every size. Fails on: a route with no schema, a field the schema does not know that is let through, and a value over its size limit that is let through.
- `dangerous-uses` (applies: always): SQL only with parameters, output escaped by default, no shell string, a path kept inside its root, an outside address from a list, an upload checked on the server by its content and not by the type the sender names, with an archive kept inside its folder and its size, a drawing or document that can carry a script cleaned or served as a download, and no outside entities read from XML. Fails on: code or data that breaks any of these.
- `accounts` (applies: accounts): a slow password hash from a known library, a limit on sign-in tries, a new session after sign-in, reset links that work once and expire, the same answer for a known and an unknown account, and no default password. Fails on: a weak hash, an unlimited try, a kept session, a reusable link, a reset link that works after its time, a different answer for an unknown account, and a default password.
- `browser-defences` (applies: pages): cookies closed to scripts, protection against requests from other sites, a strict list of origins and security headers. Fails on: a real answer that lacks one of them, which the test reads.
- `supply-chain` (applies: always): no secret in the repository, a lockfile, and no dependency with a known serious hole, meaning high or critical with a fixed version out; a check holds the secrets and the lockfile, and the known holes are a step of the project's CI, not a check of the run, because checks have no network, so a source that does not answer fails that CI step and is never a pass. Fails on: a secret, a missing lockfile, a serious hole, and a source that does not answer.
- `errors-and-traces` (applies: always): a person gets a plain error with an id, never a stack, a query or a path; the log, where the project keeps one, holds every unexpected error under that id with its text, its cause and its place in the code, also one that the code caught and answered for; a library or a command line tool with no log gives the same to its caller or on request, and a server always has a log (`runs-alone`); no secret and no personal data is in a log, wherever it came from (a request, the settings or the database), and such a value is masked, and the text is never dropped for it; sign-in, rights, deletes and money are written to the audit log. Fails on: an answer that shows a stack, a query or a path, on an unexpected error the log does not hold with its id, text and place, on a log line with a secret or a personal value that the check planted in a request, in a setting or in a record, and on one of these actions with no audit entry.

The known-holes step of CI runs when the lockfile or the base image changes and before every release, against that day's list, so a hole published overnight never turns unrelated work red. The check that holds the secrets and the lockfile and that step each keep their proof.
An exception to it names the hole and its reason, and is read again at the next such run.

## Cost

- `query-budget` (applies: database): each request, status change and background job has a limit of queries and sends the same number of queries and reads the same number of rows on a small and on a large database, except for an answer whose own size is what the person asked for. Fails on: a count over the limit, a different count or rows between the two databases, and a growing table read from end to end, shown by the plan the database makes for each query on the large database after its statistics are refreshed.
- `lists` (applies: database): every list has pages and a largest page, filters and sorts only by what has an index, and a count or a sum that a page shows often is kept when it is written. Fails on: a list with no page limit, and on a filter or sort with no index.
- `slow-work` (applies: jobs): what takes long goes to the queue, and the request answers at once. Fails on: a request that does the long work itself.
- `page-weight` (applies: pages): a limit in bytes for the script and for each answer, a limit for the requests one page sends in all, and a long list draws only what is seen. Fails on: a page over a limit, and a long list that draws rows nobody sees.

The checks of this group count queries, rows and bytes, never seconds, because seconds change with the machine.
For `query-budget`, rows read are the rows the database hands to the application, and the plan covers what it reads inside.
A sum, a count or a median over all of the history is kept when it is written, by one writer.
Over a range the person picks, the database works it out through an index and hands back a fixed number of rows.
The counts are taken with empty caches and with the largest page of a list, a batch counts as the queries it sends, and the list of operations comes from the application itself.

## Work in the real world

- `outside-failures` (applies: outside-services): every outside call has a time limit and a defined answer when the service is slow, wrong or gone. Fails on: a call with no limit or no defined answer.
- `repeats` (applies: api, jobs): a double click, a repeated webhook and a job that runs twice change the data once. A repeat carries the mark of the first one: the id of the event or the job, a unique field, or a key the client (a page, an app, another service) sends with one action. Two requests with no mark are two actions. The check takes the operations that change data from what the started application has registered, as `access-matrix` does, and sends each one twice. Fails on: a repeat that changes the data twice, and on an operation with no data in the test.
- `runs-alone` (applies: api, jobs): a health answer, a clean stop, structured logs with a request id, settings checked at start, a container that does not run as root, and debug off outside development. Fails on: any of these that is missing.

## When two rules pull apart

The order is security, then correct data, then cost, then one path for a job, then shape.
The plan names the case and the rule that won.

## The `architecture` section

The environment's own file gets a section `architecture` with `version`, `has` and `rules`.
`has` lists which kinds the project has now, and `rules` has one entry for each rule that applies to that list, and the entry of a rule whose thing lives in a repository of a product stands there even when its `has` lacks the kind.
An entry has exactly one of three forms: `check` with `proof`, `review`, or `changed`.
`check` names a check of the project, and may be a list of names, for a suite split by area and for a repository with several applications, so that the rule holds only when each of them runs.
`proof` is a repository file with a test that gives the check itself small pieces of bad code or data, with the project's own settings and not a copy of them.
The bad input is what the rule's `Fails on` names, one for each thing named there that the project has.
The proof passes only when the check refuses each of them, and it runs with the project's checks, so a check that is weakened later turns its own proof red.
A check runs the case or reads the code that does the work; one that finds the name of a test, a comment or a description holds nothing.
`review` gives the reason that no check can hold the rule, or that the project has nothing yet for it to hold, and the rule is written into `AGENTS.md` for the reviewer to read by hand.
The change that brings the first such thing puts a check and its proof in place of that entry.
`changed` is for a rule the person took out: it holds the person's words, and needs no check and no proof.
A rule changed in part keeps its check and its proof for the rest, and `AGENTS.md` says the part and whose words changed it.
A tool with an empty `has` writes only the rules that always apply and the rules whose thing lives in its repository of a product, and nothing about the others.
The task that brings the first table, route, account, page, job or outside service adds its kind to `has` with the entries of its rules in the same change.
A project is held to the version its section names, and a later version of the standard never makes an older section wrong.
Taking a check out, or adding an exception to one, weakens a project rule and is decided as the planner's core rules say.

## Whose words win

The person's words and the project's own `AGENTS.md` change a single rule.
The rest of the standard stays.
With only "rewrite it" or "build it" said, all of it applies and nobody is asked.
