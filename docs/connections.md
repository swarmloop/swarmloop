# Connections

Open the dashboard and go to **Connections**.
Each connection belongs to the person who made it, is tested before it is saved and is stored encrypted (with `SWARMLOOP_SECRET`, or a key made in `data/secret` in the data volume).
Every run then uses the connections of the person who started it.
The server starts without a model key, and the Readiness list shows which runtime still needs one.

## GitHub and GitLab

- **GitHub.** **Connect GitHub** makes a private GitHub App from a manifest, on the account that owns your repositories.
  After the app is made, the page asks you to install it on the repositories, and the login comes after the install.
  A private app can be installed only on its owner, and only that account or the members of the owning organization can sign in to it: add outside collaborators to the organization instead. **Replace app** (for the person who made the app and for admins) starts the same flow again; the old app keeps working until GitHub returns the new one, and only then are the connections made through the old app removed.
  Their runs wait until those people log in again.
- **GitLab.** **Connect GitLab** takes a personal access token first, the quickest way: create one at `<GITLAB_BASE_URL>/-/user_settings/personal_access_tokens` (for example `https://gitlab.com/-/user_settings/personal_access_tokens`) with the scopes `read_user`, `api` and `write_repository`, and paste it.
  A team that wants OAuth registers an application instead, see [Login](#login).
- **Headless.**
  For scripts, CI and servers without a browser, set `GITHUB_TOKEN` or `GITLAB_TOKEN` (and `GITLAB_BASE_URL` for a self-hosted GitLab).
  The server picks the host whose host name equals the checkout's `origin`, and the same token fetches the base branch.
  A run on an SSH origin stops at prepare without a token.
  The server commits as the clone's own `user.email`; if the clone has none, set `GIT_AUTHOR_NAME` and `GIT_AUTHOR_EMAIL`.

A person's own connection is used first, and an environment token is only the fallback.
A run whose token was revoked waits until its starter reconnects.

<details>
<summary><strong>GitLab token permissions</strong></summary>

Create `GITLAB_TOKEN` from [Personal access tokens](https://gitlab.com/-/user_settings/personal_access_tokens): **Generate token** → **Fine-grained token**, scoped to the group that owns the repositories.
Grant only these permissions:

| Resource | Permission |
| --- | --- |
| Code | Download, Push |
| Pipeline | Read |
| Job | Read |
| Merge request | Read, Create, Update |

**Code: Download** is the git read.
A rebase fetches the remote source branch with this token.
Without Download, GitLab refuses the fetch: `This operation requires a fine-grained personal access token with the following project permissions: [Code: Download].` **Code: Push** is the git write the server uses once the reviewers pass.
Your role on each project still has to be at least Developer.

</details>

<details>
<summary><strong>GitHub token permissions</strong></summary>

Create `GITHUB_TOKEN` from [Fine-grained personal access tokens](https://github.com/settings/personal-access-tokens): **Generate new token**.
The resource owner is the account or organization that owns the repositories.
Repository access is only the repositories a run pushes.
Grant only these permissions:

| Resource | Permission |
| --- | --- |
| Contents | Read and write |
| Pull requests | Read and write |
| Actions | Read |
| Workflows | Read and write |
| Metadata | Read |

**Contents: Read and write** is the git read and the git write.
A rebase fetches the remote source branch with this token, and that fetch uses the read half.
The write half is what the server uses once the reviewers pass.
Your account still has to be able to push to each repository. **Workflows: Read and write** is required when a commit creates or changes a file under `.github/workflows`.
Without it GitHub rejects the push: `refusing to allow a Personal Access Token to create or update workflow ... without workflow scope`.
GitHub shows the token once.

</details>

## Runtimes

Each role names its agents as `runtime:model` pairs, with `runtime` one of `cursor`, `claude` or `codex`: `AGENTS_PLAN`, `AGENTS_IMPLEMENT` and `AGENTS_REVIEW`, and their subtask, backlog and reader siblings (see [Configuration](configuration.md)).
Change a list and restart the server: the next step uses that agent.
A step whose agent runs on another runtime than its stored chat opens a new chat with the full brief.

- An agent can add how hard it works, `runtime:model:effort`, with `effort` one of `low`, `medium`, `high`, `xhigh` or `max`, the same words for every runtime.
  Without it the agent runs at its runtime's default; a level the runtime or model does not support is refused at start-up or in Settings.
  Each person can choose agents per role in **Settings** for their own runs.
  The choice is read at each launch of an agent, so a change holds from the next launch, also in a run that is already going.
  A part of a split uses the choice of its epic's starter.
  The run keeps a copy of the choice made when it was created, as history only.
- Dollars come from the vendor's published price list, which the server stores and refreshes once a day.
- **Claude**: in **Connections**, sign in with your Claude account or paste an API key.
  For a headless server set `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`, to use your Claude subscription) or `ANTHROPIC_API_KEY` (from [Claude Console](https://platform.claude.com/settings/keys)).
- **Cursor**: in **Connections**, paste an API key from the [Cursor dashboard](https://cursor.com/dashboard), **API Keys** (it uses your Cursor plan, so there is no separate API bill), or set `CURSOR_API_KEY`.
  Switch `AGENTS_PLAN`, `AGENTS_IMPLEMENT` and `AGENTS_REVIEW` to `cursor:<model>`.
- **Codex**: switch the three lists to `codex:<model>`.
  In **Connections**, sign in with ChatGPT or paste an API key.
  - Subscription (ChatGPT Plus or Pro, no API bill): on your own machine run `codex login`; on a server without a browser run `codex login --device-auth`.
    Then put the file in `.env` as one line: `CODEX_AUTH=$(base64 -w0 ~/.codex/auth.json)` (macOS: `base64 -i ~/.codex/auth.json | tr -d '\n'`), pasted as the value, not as a command.
    The file is a password: never commit it, never share it.
    Use this login only for swarmloop: a ChatGPT login can be refreshed from one place at a time, so also running `codex` with it on your laptop would log the server out.
  - API key instead: `CODEX_API_KEY` from the [OpenAI platform dashboard](https://platform.openai.com/api-keys), billed per token.
    If both are set, `CODEX_AUTH` wins.
  - The server keeps the login in `data/codex/` of the data volume, which survives restarts, and refreshes it itself every few days. `CODEX_AUTH` in `.env` is only the starting point: it is used again only when you change its value.
    Nothing to do by hand, unless the log says `Codex login expired`: then run `codex login`, paste the new value into `CODEX_AUTH` and restart the server.
  - A quick check: start a run with the three lists on `codex:<model>`; the first step answers if the login works.
- **Subscriptions and automated use.**
  A subscription (Claude, ChatGPT or Cursor plan) has usage windows, and swarmloop stops using a runtime for the rest of a window when its CLI reports the limit (see `LIMIT_COOLDOWN_MIN`).
  Whether a plan may drive a CLI unattended is the provider's rule, not swarmloop's: read [Anthropic's terms](https://www.anthropic.com/legal), [OpenAI's terms of use](https://openai.com/policies/terms-of-use/) and [Cursor's terms of service](https://cursor.com/terms-of-service) before you run a subscription login unattended.
  The API-key settings (`ANTHROPIC_API_KEY`, `CODEX_API_KEY`) are the metered, automation-friendly path.
  A subscription login is for your own use on your own server, not one plan shared by a team.

How an agent runtime plugs in is in [Integrations](../architecture/integrations.md).

## Jira, Confluence and Google Drive

Only for prompts that name a ticket.
A prompt without a ticket number never calls Jira.

- Connect Jira in **Connections**: the site URL, your email and an API token from [Atlassian API tokens](https://id.atlassian.com/manage-profile/security/api-tokens) (**Create API token**).
  For a headless server set `JIRA_BASE_URL` (such as `https://your-team.atlassian.net`), `JIRA_EMAIL` and `JIRA_API_TOKEN`.
- Put a Jira key in the prompt, or use it as the run key. swarmloop pulls the description, acceptance criteria, comments, attachments, the epic, linked issues and one level of subtasks.
  Confluence pages on the same site and Google Drive documents, sheets, slides and files are copied into the requirements record.
  The agent gets a brief of that record, not raw JSON.
- `JIRA_PROJECTS` is a comma-separated list of project keys, such as `PROJ,OPS`.
  Only keys of these projects count as tickets in a prompt.
  Empty means every project that exists on the site.
- Jira is the tracker that ships.
  How another tracker plugs in is in [Integrations](../architecture/integrations.md).

## Login

Put swarmloop on one machine.
Everyone who can open the panel sees the same runs, the same plans and the same bill.
The flow is the same for every ticket, and the limits on spend, tokens and returns are server settings, not a choice the agent makes.

The panel has a login with GitHub and with GitLab.
Nothing acts without a session or a personal API token.
People are members or admins, and the first person is an admin; an admin can make another person one, or take it back, as long as one admin stays.
A session lasts until 14 days pass without a visit, or until Logout.
Every run records who started it, and the run page shows it.

1. **GitLab, with a personal access token** (the first way, no application to make): on the login page, click **Create a token**, or open `<GITLAB_BASE_URL>/-/user_settings/personal_access_tokens`, make a token with the scopes `read_user`, `api` and `write_repository`, and paste it.
   **GitLab, with an application** (for a team that wants OAuth): open `<GITLAB_BASE_URL>/-/user_settings/applications`, add an application with the callback `SWARMLOOP_PUBLIC_URL` plus `/auth/gitlab/callback`, the scopes `read_user`, `api` and `write_repository`, and **Confidential** on, then paste its Application ID and Secret into the first-run form.
   Saving checks the application with GitLab and refuses a wrong one, naming the field to check.
   A stored application that GitLab rejects can be replaced with **Replace application**, on the login problem page and in Connections.
   **GitHub:** create an OAuth App on GitHub.
   Its callback is `SWARMLOOP_PUBLIC_URL` plus `/auth/github/callback`.
2. Put the id and secret in `.env`: `GITHUB_OAUTH_CLIENT_ID` and `GITHUB_OAUTH_CLIENT_SECRET`, `GITLAB_OAUTH_CLIENT_ID` and `GITLAB_OAUTH_CLIENT_SECRET`.
   The login page shows a button for each provider that has both.
3. Say who may log in with `SWARMLOOP_ALLOW`, comma-separated: `github:<user>`, `github-org:<org>`, `gitlab:<user>`, `gitlab-group:<group>`.
   Empty means a person whose own token can push to at least one repository this server works on, on the host they log in with; read access is not enough, and a refusal says `<host>:<login> can't push to any repository this server works on`.
   A plain GitHub OAuth App from `.env` keeps the owner of `GITHUB_TOKEN` as the default.
   A non-empty list works as written and only narrows or names people.
   Membership is checked once, at login, with the person's own token, which is not kept.
   A refused login names the account and the reason.

Scripts send a personal token from Settings → API tokens as `Authorization: Bearer <token>`.
Pausing the server is for admins, so a queue runner's token must be an admin's.

Without a login provider the server answers only on loopback and the panel works for one person on this machine.
A server that listens on another address without a provider refuses to start and says which variables to set.
The compose file publishes the ports on `127.0.0.1`: to reach them from other machines, set a provider and `SWARMLOOP_PUBLIC_URL`, then publish the ports on an address your team can reach.
Do not put this on the public internet.

The server mounts the Docker socket, so whoever controls the server controls the host.
Only let in people you would give that.
Report a security problem as [SECURITY.md](../.github/SECURITY.md) says.
