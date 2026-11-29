# People, access and connections

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.**
- **Sign-in** is through a code host (GitHub or GitLab OAuth), or with a personal API token for scripts. On first run the server creates its OAuth app. GitLab sign-in leads with a personal access token and offers an OAuth application second. The server checks an application with an invalid-code token request before it stores it. Its maker or an admin can replace it from Connections, or this machine from the login page while nobody has signed in through it.
- **The first person** is an admin, and one admin always stays.
- **Connections.** Each person keeps their own connections (code hosts, agent runtimes, Jira, Confluence, Drive), encrypted with the server's secret. A connection is tested when it is saved and refreshed before it expires. A run uses its starter's connections.
- **Request guard.** Every mutating request must:
  - carry `X-Swarmloop: 1`;
  - be JSON;
  - come from an allowed host and origin.
- **Secrets** are never logged, never put in a URL, and never sent to the browser.
