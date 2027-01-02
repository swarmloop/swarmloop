# What a person sees

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.**
Rule 17.
The dashboard reads the run's own state live over the websocket.
Its screens:
- **Backlog switch:** the header holds it after the logo: a button with the selected backlog's name, a list of backlog names with the selected one marked, and `+ New backlog` under the list.
  One backlog at a time scopes the Overview, the Backlog page and both left panels.
  The selected backlog is decided only in `useSelectedBacklog`, in this order: the page's own backlog, else the `in` word, else the backlog selected before in this tab, else the default (the first backlog with an active milestone, else the first).
  The page's own backlog is the `/backlogs/<name>` path, on a run's page the run's backlog (a part's is its epic's), and on the Runs page a `backlog` filter that names a backlog.
  A run's page answers from its own report once that report is the run's.
  Until then it shows the backlog the run holds in the active runs or the shown list, a part's being its epic's, and with no such row no name.
  A run of no backlog keeps the backlog selected before.
  A run's address is `/runs/<key>` and names no backlog, so an `in` word on it is taken out.
  Picking another backlog on a run's page opens that backlog's Overview, since the run does not belong to it.
  On the Runs page a pick moves the `backlog` filter when one is set, and the filter All leaves the header on the backlog it shows.
  There is no All backlogs scope.
  A page whose name changes in place reads it from `useSelectedBacklog` and never from the route params.
- **Overview:** one milestone of the selected backlog at a glance, every figure from the server's `scopes` (one per backlog, in the answer to the viewer's time zone, which the page asks for): a milestone switch (with All milestones, the same blocks summed), the milestone's title and goal as the backlog holds them, three chips (the state: all moving, N waits for you, blocked by a failing readiness item or a blocked task, or Paused when the backlog is paused and nothing is blocked or waits for a person; the time since the backlog's last merge; its repositories' main), one milestone progress card (a status line with Pause or Resume, a ring of merged, running and the rest, merged of total, running, money so far and time left, which an active milestone that has not started does not show, and the merge mode), its time (in a paused backlog it says paused, keeps the time left as the server sent it and names no end time), its money in three tiles, what was sent back before main by source, Working now (every running task and every task waiting on its watched merge, as the task row, newest first, and how many run in all).
  At its top stands the readiness panel, only while an item warns or fails or the report cannot be read; with every item fine nothing stands there, and nothing while the report loads.
  The Overview has no links at its foot: every main page is in the header's menu.
  Live, the server sends an `overview` event for each viewer's own time zone, only when what it would answer changes, for as long as the page is open (leaving it ends the watch).
  It answers a watched query when a change touches its figures, a merge, an estimate or a backlog, and sends only the parts that differ; no timer answers it again.
  Every answer is read from kept numbers: the quarter rows of every day up to today for the viewer's offset (its ended local days held summed by split as a copy of `figure_quarters`, dropped after the commit of any write to them and read again after a restart) and `figure_totals`.
  The settled counts of a milestone and of a backlog's items are kept in `figure_totals` by `moveSettledCount`, and no read counts the settled tasks.
  The live Overview and the figures watch read the rest from one held copy of the backlog facts and run rows (every run's figure row, the tasks' rows, the backlogs, milestones, main events, merges, estimates and readiness items).
  The live publisher lays each batch of changes over that copy once, before the watches and the Overview answer from it, and re-reads only the parts the batch names (the readiness items after a rebuild of the report).
  The page read and a watch's first answer read the copy whole, so the Overview has one path.
  A batch that is published while no socket is connected, or while no Overview or figures watch answers from the copy, is not laid over it, and every first answer then reads it whole.
  The page counts the times on with its own clock from the times it was sent: the elapsed time, the time left and the time since the last merge.
  In a paused backlog the time left is the estimate's own span, which the server sends and the page keeps as sent.
  A reconnect and a change of the time zone read `GET /overview` again.
  A strip above the header asks for a star on GitHub when the session gives a source address and the shown backlog has a last merge.
  After a close it stays away for a full day, and then shows again only when the backlog's last merge is later than that close.
  The link or the seventh close ends it for good, kept in the browser, and the open page holds the answer when the browser keeps nothing.
  The figures watch of the backlogs works out again only the backlogs a change names from the held copy (a backlog change reaches a watch as a backlog change, and a run change names the backlog of its top-level run), takes their change times from one read of the backlogs, lays them over the view it holds by backlog name, and sums All backlogs again from the held scopes.
  A page or route read builds fresh, and a live update over a second logs one line with each phase's time;
- **Runs:** the run column shows one list of the selected backlog's active runs, a run that needs you first (a planner passed it on with its reason, or it waits on spending or a picture OK that the person approves) and then the newest start first, with no group headings, and the status icon tells the state; its `+ New` opens New run, and the Planned and Done counts of that backlog open the Runs page.
  Its `+ New` is off, with the failing item's action as its hover text, while a readiness item fails, and on when the report cannot be read.
  It shows on every page but the Backlogs pages, the Runs page included, and is 360 px wide.
  Its active rows and counts come from the parts of its own watched view, the plain active part with no text, no filter and no cursor, which holds every active run of every backlog with its backlog; the view the Runs page holds never narrows it, and a panel that narrows it to one backlog does so over the rows it holds, with no read.
  The list holds every run not yet merged, closed or skipped, so a run that waits on a merge swarmloop still watches is active and its row reads `Ready to merge`.
  A run with no merge request, or one the merge watch gave up on, is done.
  Picking a run opens it without scrolling the list or the page, and the page keeps its height while the picked run loads.
  A run that is merged, closed or skipped, or no longer watched, while it is open, moves the page to the first run of the left list without it.
  A run that starts to wait on its watched merge does not move the page; it moves when the merge lands.
  With no such run, the Overview of the run's backlog opens.
  A failed or stopped run stays open.
  The Overview never moves on by itself when a run starts later.
  A run opened after it had finished never hands over.
  A failed or held run is not a run that needs you; its status reads as held by its planner, "with its planner".
- **Runs page:** `/runs` holds every run, and `Runs` in the top bar opens it and is marked there and on a run's page; the logo opens the Overview.
  Its title is followed by the parts as pills with the server's counts (`Active`, `Needs you`, `Planned`, `Done`, `All`), a search over title, key and task, and three filters: `Backlog`, `Outcome` and `Ended`.
  A run is in `Needs you` only after a planner passed it on with its reason, or when it waits on spending or a picture OK that the person approves.
  A failed or held run reads "with its planner" and is not in `Needs you`.
  The runs of the part are a table grouped by the day each ended, with the state, title and key, backlog and milestone, outcome (the step while a run is active), time, cost and when it ended; an epic opens to its subtasks; below 900 px the table is the run column's rows. `Newer` and `Older` follow the cursors the server gives, with the part's count in words.
  While a merge is waited for, the outcome reads the state word and the Ended cell is empty, and the time shows again once the run is merged or closed.
  Every word of the view is in the URL (`show`, `filter`, `backlog`, `outcome`, `ended`, `from`, and `in` for the selected backlog), each change is a history entry, and a word the page cannot read is ignored.
  Every figure is the server's.
  The page reads its view when it opens, when its view changes and after a reconnect, and the parts of that view keep its rows, counts and cursors current; an open epic watches its own subtask view the same way.
  A pick goes through the shell's one `openRun`, so it starts the page hold as in the run column; the title stays a link for a new tab;
- **Run page:** a header with one card of figures (time, cost, left, returns, started), and the flow board by phase (above the board, a line for each return to implement, tagged with the step that sent work back and how many times, with why on hover, and a line for each automatic rebase, which says the target branch moved and the run was rebased and points at the step the run went to: checks or commit after a clean move, implement after a conflict), and one panel for the chosen step with its tabs Status, Output, Planner and Brief & plan, each read on its first open and kept current by its watch;
  the line over the title starts with where the run belongs: a task's backlog and milestone, or for a part the link `Epic · <key>` to its epic, on the run page and on its report page;
  under the flow board a small decorative strip shows a robot and a bug acting out the step the run is at, only while the run reads Working, waits for a usage limit or reads Merged, and the `Robot` row of the account menu turns it off, kept in the browser;
  the board's word of each step, the panel's status, the step's visit list and the report's card read the stored statuses of the run's step rows, one read of them by the run's index, and never launch events, call rows or memory;
  a row is written by its one writer when the step's status changes, so the board never works a word out of its own;
  the panel and the visit list show the stored word, and the dashboard only turns a stored status (for a waiting step, with the run's wait reason) into a word and an icon, with `interrupted` for a dead process as the one word of its own;
  a step's visit list keeps each visit's own word, so a step the run left after a failed or waited visit reads done on the board while its visit keeps failed or waited;
  a finished visit that waited reads `waited` in the panel chip and the visit list, in the neutral tone and with no icon, and a visit that sent work back reads `returned` at every step;
  the Status tab of a finished visit that waited for the planner shows a card titled `Waited for the planner` with the questions that visit asked, read from the run's plan chat by the visit's attempt id, and it shows no card when the visit asked none or the read is not there;
  a visit that waited offers Replay also while the run is running, and the confirm then says that the running step stops;
  an epic has a first tab, Subtasks, which shows the page's own tasks and reads nothing more;
  the page read carries no conversation and, of the brief, only whether the run is planned: the Planner tab reads the conversation and the Brief & plan tab reads the brief, the plan and, for an epic, the decisions;
  there is no history of visits, documents and logs: each part of it is in the step it belongs to;
  the reference images, the pictures the plan drew that no ask showed and each round's screenshots as thumbnails next to the step that made them, and the run's attachments, each opening full size;
  a picture an ask showed is in the conversation and not in those thumbnails, while `/runs/<key>/files` still lists every picture;
  the conversation shows a planner's answer to a step as talk between agents and never as a reply to the person, also when the chat holds no question entry for it, and each ask's pictures stand once: on its question card, open or answered, else on its line of talk;
  one picture viewer opens every thumbnail and chip, as a full-window dialog over the series it was opened from, and its picture fits the width, is never enlarged past its own size and scrolls down inside, with a sign while more is below;
  a series of more than one picture shows `n of m`, Previous and Next buttons (off at the ends), the left and right arrow keys, a sideways swipe (a vertical drag still scrolls) and a strip of small thumbnails to jump to, and a single picture shows none of these;
  the viewer keeps the scroll place between two pictures with the same `pair` (a `New look` and its `Now`) and opens any other at its top, and one control switches between the whole picture in the window and its full width;
  Escape and the close button close the viewer, focus goes back to what opened it, the open picture stays in memory and not in the address, every control is at least 40 px tall below `md`, and nothing slides, with `prefers-reduced-motion` any motion is off;
  a check's kept files sit under the check: screenshots as thumbnails, videos in a player and traces as downloads, and the pages, data and text of a check with no report as links that open in a tab;
  a kept folder with an `index.html` at its root is a report, and a line `Report` names it first under its check, with `Open report` and `Download archive`;
  `Open report` opens the report page, `/runs/<key>/reports` for the newest report and `/runs/<key>/reports/<attempt>/<repo>/<index>` for one, which reads the run's own live files;
  the report page has the way back to the run, the heading `Report`, the check's command, attempt and repository, `Download archive`, `Open alone` and the report in a frame that fills the rest of the page;
  the page has no layout of its own for the report: it shows the report as its project made it, and a run with no report says `No report yet` and offers the run;
  the frame is sandboxed without `allow-same-origin`, so the report's script runs in an origin of its own and reaches neither the dashboard, its login nor its API, and the page lets the frame show only the dashboard's own files;
  `Open alone` opens the report in a tab of its own, where the browser prints it by the report's own print style, and swarmloop makes no PDF;
- **A waiting run's words:** every wait says in one sentence what the run waits for, by the name of the task, the planner, the host or the person, and whether it goes on by itself or needs the person.
  The sentence comes from one table, `wait-sentences.ts`, with one entry for each code of `WAITS`, built from the run's stored reason; a code with no entry fails a test, so no wait reads as a general sentence.
  The holder of a held stop is said once, by the stored reason: `reasonText` adds the holder sentence once, the step close writes it for every held code, and the page adds no holder sentence of its own and matches no text.
  A part that waits for another part names it by its title in its stored reason, and the sentence says it goes on by itself once that task merges.
  The title of the wait card comes from one table too, `wait-titles.ts` in `contract/states`, with one entry for each code of `WAITS`; the dashboard keeps no table of its own.
  A failed end has its title and sentence in the same two tables: `FAILED_ENDS` in `waits.ts` lists every code a run ends failed with, and a code with no entry fails a test.
  A failed run whose code is not listed, or that stores none, reads as a failed step.
  A sentence says the cause is outside the run's change only where the code settles it (a missing input, a missing image, a lost workspace), and says nothing about the cause otherwise.
  Every failed sentence says that the planner has the run, so the person need do nothing unless it is passed on, and names the next step.
  A failed end stores one line as its reason, the first line of its text, written by the step close; a failed CI end names the failed jobs and their count on that line.
  The whole of the end stays in a document or log of the step, also where the step wrote its own error document.
  The Status card and the Planner tab show a failed run the same way: the title, the sentence, the stored line, how many lines the whole leaves out and a link to the step that holds it (Open CI for CI), never the log.
  A run that waits for a task says so in its title and sentence, names each task it still waits for and links it from the header's data, and says it goes on by itself once they merge.
- **Resume and the top card of a step:** Resume is the main button of the step only when the person alone moves the run on: a wait on a person that nothing else ends, and a stop that has no wait of its own.
  While a planner holds a run, a failed one included, Resume is only in the step menu and is on no card as a main button; a stop with no wait of its own and a run its planner passed on keep it main.
  On every other wait it is an item of the step menu, with a sentence under it (`resumeEffect`) that says what pressing it does.
  The command and the actions the API allows do not change; the item shows only when the actions hold resume.
  The top card of a step is what holds the run now: the newest return that no later attempt worked on, else the card of the wait with its sentence.
  A return edge is `workedOn` when an attempt of the step it went to started after it, which the server marks from the step stats it already reads; a worked-on return stays in the history of its attempt.
- **Live messages of every page:** one rule holds for every page.
  A page reads over HTTP only when it opens, when a person opens a folded part (that part's own read), and after a reconnect.
  The socket keeps what a read gave current only with parts of that read's own answer: a `ViewPart` or `ListPart` of the same type, made by `live-parts.ts`.
  No message is a signal to read again, and no message has a shape of its own; no poll and no read on a message.
  The first message after `watch` or after a reconnect is the whole view.
  The run page, the run list, the Overview, Stats, the backlog page and the backlogs list follow this one rule.
  A page asks for the parts of a read by sending a client message named after the read with the read's query, or null to stop, and the server answers on the same name with the query words and the part, as `overview` does with its time zone.
  The watched reads are `step` (key and step, a part of the step view), `transcript` (key, step and attempt, a part of the raw log events), `conversation` (run key, a part of the conversation view), `brief` (run key, a part of the brief view), `readiness` (the items of the report as a list part by id, and the time its result last changed), `figures` (the time zone, a part of the backlog figures), `signIn` (id and session, a part of the sign-in view), `remote` (the repositories and the owners as list parts, and the rest of the list as a view part) and `runs` (a list of run queries, one for each view the socket shows: the run column's active view, the Runs page's view and an open epic's subtask view; an empty list stops them).
  A `runs` message names its query and carries the rows of that query as a list part by run key and the rest of its page (counts, other matches and cursors) as a view part; the whole page comes first, then only the rows that changed, left or moved and the parts of the rest that changed.
  A spend of a run is a change of that run in the same batch as any other change, so it reaches the lists as a changed row and the run's room as a part of its `metrics`; no message of its own carries it.
  A batch is the changes of a 100 ms window that starts at the first change.
  One batch runs at a time: a batch starts after the one before it has ended, the Stats refresh included, and the changes that come meanwhile are the next batch.
  A change names what it wrote: a run change its columns, a document change its kind and its row id, a visit change its step and its row id, a check change its step and its round, a status change its step, and a step event its seq.
  A watch's `next` gets the changes of the batch that it heeds, so a definition reads only the part they name.
  A watch's own owner names the items it rebuilt or wrote (a readiness item's id, a remote host) in one change of kind `items`, which reaches a watch only through a refresh and never the hub.
  Readiness sends a part only when a rebuild changed an item for that login: the changed items as a list part by id, with the caller's own model-credential item when that moved, and the time the result last changed.
  A rebuild that changes nothing sends nothing, and the panel counts the time since the result last changed ("unchanged for N").
  Remote sends the repositories and the owners of the hosts a write named as list parts by repository and by owner, and the rest of the list (reason, allowed names, loading and error) as a view part, and a write reads only the stored rows of the hosts it named.
  The `server` message carries a view part of the pause state, whole on connect and again when the pause changes; a socket gets no run list on connect.
  One socket holds one watch for each name, and for each query of `runs` and `step`; a disconnect ends them all.
  A watched read is held once for each name and query, however many sockets watch it, and once for each login when its answer depends on the login (`readiness`, `remote` and `signIn`).
  Every socket that watches the read gets the parts of that one read.
  A socket that joins a held read gets its held view whole from the state it keeps, with no read.
  A command that ends reaches the sockets of its actor, and no other, as a `command` message with a part holding its command view, with no watch message and no read; a page that missed it reads the command once after a reconnect.
  A read of a taken remove's command that answers not found is a remove that succeeded, because a run's removal deletes its command with the run.
  A Stats report that cannot be worked out reaches the page as a failure with its reason in plain words, in the place of a part; the page shows it and asks again by watching again.
  A message of a watched run carries only what is new.
  A log message of a shell step or a check holds the text appended since the last one with its offset in the log file (`at`, in bytes) and only the samples added since; the server appends to the log file while the step runs and never rewrites it.
  A check's log message is the same, with its command index.
  An agent attempt's push is a note with no body: it carries only the samples added since and the usage so far, never output text, since the raw stream is stored nowhere.
  The blocks of a running agent step reach the page as step events carried in appended parts, a list that only grows at its end, with no read after them.
  A client that joins mid-step, or whose next part starts past the end it holds, reads the log's last bytes once from the log route and applies the appended text after it; both clients then show the same window of the log (its last 128 KiB, 16 KiB for a check command, cut at a line start), with one line saying how many bytes are left out.
  The log route pages a file log by byte offset: it takes `before` (a byte offset) and `size` (bytes), serves the last `size` bytes, or the `size` bytes that end at `before`, starting at a line start, with one positioned read and never the whole file.
  It answers one JSON page: `text`, `from` (the offset of the first byte served), `length` (the file size from stat) and, when the read asks with `messages=1`, `messages`, the text read into readable messages on the server.
  The dashboard parses no agent output: a visit's log from before events were kept reaches it as `logMessages` of the visit and as `messages` of a log page.
  The live text of a running visit is a shell log or a note of words, never agent output, so the dashboard reads it as plain blocks.
  A client reads the last bytes first and earlier parts as the person scrolls up, and a visit has a log when its `logBytes` is above 0.
  No code counts the lines of a log.
  The flow is sent to a room as the top-level parts that changed since the last one that room got, with removed keys named; the first message after `watch` is the whole view.
  The step view is the watched step view: its parts reach the page when a visit of the step starts or ends, and when a command of that step starts or ends or an attempt of it starts (an event stored in the window that sends the room its `events`), so a live visit shows the command it runs now; a read of the view that waits to start serves every change asked for meanwhile, so a slow read leaves no queue behind it; a revision of the run alone does not move it.
  The step, conversation and brief watches keep what their view is built from.
  After the first answer, a change reads only what it names: a visit by its id, a document by its id, a check round's commands, the run row for the columns written, the running visit and the events cursor for a command or attempt event, the label.
  The run's state is worked out again only when a change names one of its sources: a run write or a document of the state kinds.
  The watch lays what it read over what it keeps, builds the view from that, and sends the top-level keys that changed.
  One shared file, `server/src/contract/views/live-parts.ts`, holds the rules of a part for the server, the dashboard and the whole-flow spec helper.
- **Backlogs:** the page of one backlog shows its milestone at a glance:
  the backlog switch of the header names the backlog, and the page holds no pill row of backlogs;
  a milestone switch with the pills of the Overview;
  the switch always holds a `Backlog items <n>` pill after the milestone pills and before `All milestones`, reading 0 when no task is without a milestone, with n the running and waiting tasks of the scope's items block, which the server always gives and counts as a milestone's tasks are, and the URL word `milestone=items`, which picks it also when it is empty;
  picking it shows the heading `Backlog items`, its count the total of that block with skipped tasks left out as a milestone's count leaves them, with the line `Tasks with no milestone. They start only when you start them or move them into a milestone.`, no progress card and no milestone actions, the same three sections for those tasks, and `+ Task` adds a task with no milestone;
  in All milestones every task row names its milestone (`M8`) or `Backlog items`;
  the milestone's title and goal with three chips (the state in words, the time since the last merge, main) and its repositories, above the same milestone progress card as the Overview's (which holds the running count), which stack on a narrow area;
  the tabs `Tasks <n>` and `Planner chat`, a path segment each (`/backlogs/<name>` and `/backlogs/<name>/chat`);
  the page reads only the tasks of the milestone it shows, by the milestone word of its read (a number, `items` or `all`), each row with the slug it waits for, and the backlog's task count, which opens the Planner on the first visit of a backlog with no tasks;
  the task editor reads the task's files and the names of the other tasks when it opens, and a task outside the shown milestone is read through the task's own read;
  the Tasks tab holds the three sections Running, Up next (three shown, in order, put in order by dragging with mouse, touch or keyboard, with Run now or `waits for <slug>`) and Merged (five shown, latest first), every task, epic and subtask row opening its run;
  a dragged task the server refuses, for a break of the queue's order as for any other reason, shows the server's sentence under Up next;
  a dragged task can be dropped at the end of a milestone of the list on the left that is not accepted, also an empty one, and on `Backlog items` in the switch, which takes it back out of its milestone, and the drop is the one move of a task that `Move to` makes too;
  a drag by mouse or touch shows the task's title following the pointer, above the place it would land on, and outlines that place in the primary colour;
  the card carries one `newest report` link at the right of its merge mode line, to the newest report of the task merged last among the tasks the page shows, and none while none has merged; and the Overview's card has none;
  the owner's `Delete backlog` icon ends the card's buttons, the Overview's card has none, and the Repositories row has no delete;
  the list on the left holds the backlog's milestones newest first, by number whatever their status, each with its status icon, and its `+ New`, shown to the backlog's owner only, opens a dialog for a title and a goal, which may be empty, and the page then shows the new milestone, also on another open page;
  picking a milestone in the list opens it without scrolling the list or the page, and the Planner chat's message box takes no focus on its own;
- **Planner panel:** the backlog's chat and events, opened from the `Planner` button in the header on every screen as a drawer over the page, on one conversation.
  The panel is on the selected backlog, as the Backlog switch entry decides, and has no switch of its own.
  It shows that backlog's name.
  The `planner` word of the address only says the panel is open and names no backlog, so an old address with a name in it opens the panel on the selected backlog.
  A change of the selected backlog changes the chat and drops the task chip of the other backlog.
  Text typed and not sent stays with the backlog it was typed for.
  The chat's own read carries the backlog's latest events and the names of the tasks they and the messages name, so the panel never reads the task list, and a planner message sent live carries the names of the tasks it offers; a task's or a run's page adds that task to the message as a chip; the chat shows a turn at work and where each of the person's messages stands, and each decision that holds as a small grey line that says who said it, `planner decided:` or the person's name before `decided:`, among the messages.
- **Main menu:** the header's menu has Overview, Runs, Backlogs and Statistics, each keeping the selected backlog; the page shown is marked (Overview on `/` alone, Statistics on both tabs).
  On a narrow desktop the words beside the logo and the live dot go before the backlog's name does; in a phone's drawer the entries may take two rows.
- **Statistics, Settings, Connections:** Statistics (the Stats page) has one period at `/stats`, and its `Checks and CI` tab is at `/stats/checks`, where a tab change keeps the query words, the header's `in` among them.
  The `range` word of the URL (`1d`, `7d`, `30d` or `all`, `30d` by default) picks the period, and its seven figures show the period before beside them except for All time.
  The figure, spend, back, sort, order and the picked day (`at`) are URL words too, and each choice is one history entry.
  The page watches the live socket for its range and time zone, and the server answers with the whole page of that range, then sends only the parts that change.
  The rows of All runs hold the first ten by cost on the page; any other choice reads `GET /stats/runs`, and reads again whenever the watched answer changes.
  A watched answer holds the figures of each period in `HeldPeriods`, one copy for each window and slot, and a change of a run drops only the copies of the windows its times fall in.
  The check names of the page are held until a check returns or a run ends.
  A running run's spend or estimate reads no period again.
  The Checks and CI tab shows the backlog chosen in the header from the `checks` watch, which is sent again only when a run finishes.
  Settings' Server section is read only except its Retention choice, which an admin changes; its groups, order and descriptions are those of `defaults.env`, read once through `DefaultsLayout`.

**Brief & plan.**
Every run page, planned, running or finished, has the tab `Brief & plan`.
Its Brief part shows, as markdown at reading width, the prompt the run started with (the task's description while it is planned) and, under it, the instructions a person added later with their time and author.
`Edit` and the planner's change of the description, shown as a diff with `Keep` and `Undo` (the text it replaced and the text it wrote, both recorded with the change; a later change of the description by a person replaces it, so a diff and Undo never cover text the planner did not write), exist only while the run is planned; once it has started the brief is read only.
Its Plan part shows what the planner made of it, and its Decisions part, for an epic only, what the plan and the subtasks agreed on for the other subtasks and the review.
The server gives the page the brief, `Depends on` and `Needed by` chips (`dependsOn`, `neededBy` of the flow view) from the run's own record and its dependency rows.

**Planned runs.**
A backlog task that has not started is a run in `waiting` with the reason `NOT_STARTED`.
Its page is the run page: the same header, board of steps and step panel, with its state as the icon before the title, labelled `Waiting to start`,
and the `Depends on` and `Needed by` chips that link to the runs it waits for and the runs that need it.
It offers no person action: no Replay or Stop, and a replay command on it is refused with a 409; only the backlog scheduler starts it, and Delete and Skip stay the task's own actions.

**Phones.**
Below 900 px these screens use the layout of the shell: the board shows a task as a two-line card, the `Planner` drawer is a full-screen sheet closed by the back gesture, and every touch target is at least 40 px.

**Files.**
One route serves every picture and attachment: `GET /files/<owner>/<folder>/<name>`, behind the same login as every route, from the owner's `attachments` or `images` folder in its folder `data/runs/<owner>/`, beside its agent state, and nothing outside that folder.
A run's owner is its own key, and a backlog task's is its own file owner.
Raster images are shown in the page, and so are the HTML, JSON and text files a check kept in the run's `images` folder; every other file, and every attachment that is not a raster image, is a download.
Every file the route sends carries a content security policy that sandboxes it to an origin of its own and lets it load only its own files and data, so a report opened outside the page's frame is isolated too.
The run view carries the run's pictures and attachments, and the route `GET /runs/<key>/files` stays.
It also carries the kept folders that are reports, the newest attempt first.
A report's files load without the session, because the frame's origin of its own sends no session cookie.
The route lets in a signed-in person, and the files of a check folder that person opened as a report: a signed-in request for a check folder's root `index.html` sets the `swarmloop_report` cookie (HttpOnly, Secure, SameSite=None, 12 hours), and that pass covers the files of that folder and no other file or route.
A browser accepts that cookie on https and on localhost, so on a plain-http address that is neither the report page loads and its own pictures do not.
`GET /runs/<key>/check-files/<attempt>/<repo>/<index>/archive`, behind the login, sends a kept check folder as one zip of every file it holds.
The files of a message in the plan and backlog chats open through the same route, and the merge request links the run's pictures in a short Screens section.
A run's files stay until retention removes its run folder, a merge freeing only its agent state, and a task's files stay as long as the task.

The text is plain words for a person: no raw JSON and no internal ids.
A cut text says how much is left out and where the whole is.

Every view state a person navigates by lives in the URL, as a readable path or query word, both ways: a change writes the URL as a new history entry, opening or refreshing it shows that state with current data, and no link or button leads to a state that only memory holds.
