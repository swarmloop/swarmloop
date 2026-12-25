# People, access and connections

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.**
- **Sign-in** is through a code host (GitHub or GitLab OAuth), or with a personal API token for scripts.
  On first run the server creates its OAuth app.
  GitLab sign-in leads with a personal access token and offers an OAuth application second.
  The server checks an application with an invalid-code token request before it stores it.
  Its maker or an admin can replace it from Connections, or this machine from the login page while nobody has signed in through it.
- **Login sessions.**
  A login session lives 14 days from the person's last request, not from sign-in.
  When the HTTP guard lets a request in by its session and the stored expiry is more than a day short of 14 days from now, it moves the expiry to now + 14 days and sets the session cookie again with the same 14 days, so a session is written at most once a day.
  The live socket, the upload check and the files route read the session without renewing it.
  The files route is the one route that checks its own credentials (`@ChecksOwnCredentials()`), and it lets in a person who is signed in, or the files of a report folder by a report pass.
  A report's frame has an origin of its own, so it sends no session cookie for the report's own files; a signed-in request for a check folder's root `index.html` sets the `swarmloop_report` cookie (HttpOnly, Secure, SameSite=None, 12 hours after the last grant), kept on the server by browser.
  A pass covers the files of the folders it was granted and no other file or route, and a file of a check folder is read inside that folder.
  Logout ends a session at once, and a session with no request for 14 days is gone.
  The server holds a live session by its id after its first read, so a request with a held session reads no row.
  A sign-out, an expiry and a renewal change the held session at once, through the one writer of the sessions table.
  A restart holds nothing, and reads each session again from the database at its first request.
  Personal tokens keep their own expiry.
- **The first person** is an admin, and one admin always stays.
- **Connections.**
  Each person keeps their own connections (code hosts, agent runtimes, Jira, Confluence, Drive), encrypted with the server's secret.
  A connection is tested when it is saved and refreshed before it expires.
  A run uses its starter's connections.
- **Request guard.**
  Every mutating request must:
  - carry `X-Swarmloop: 1`;
  - be JSON;
  - come from an allowed host and origin.
- **Secrets** are never logged, never put in a URL, and never sent to the browser.
