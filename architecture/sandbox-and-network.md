# Sandbox and network

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.**
- **What a container sees.**
  It holds only its run's worktrees; reviewers get them read-only.
  An agent of a run also sees its brief at `/work/brief`, and under it only the read-only folders of the run's files that one list names (`server/src/core/files/brief-folders.ts`: today `attachments` and `images`).
  For a part of an epic the same list also names the same folders of each epic above it, at `/work/brief/epics/<epic key>/`.
  The launch builds those mounts from that list and the mount guard lets through exactly those, read-only only; a writable one, or any other path under the brief, is refused.
  A project container also gets Git metadata of its own: its HEAD, refs, index and config, written for it in its run's agent state, over its checkout's object store mounted read-only, with no host config, remote, credential or hook; nothing that grows with the repository's history is written per container, and the metadata goes when the container ends.
  A worktree holds only what is in git and what the run wrote; secrets never enter it, they live in Connections and reach an agent as its environment.
  A container of no run (a sign-in, a connection test) gets only one empty folder at `/work`.
- **How it runs.**
  It never runs as root.
  All capabilities are dropped, `no-new-privileges` is set, the root filesystem is read-only, and it has a process cap, a memory cap and its own `/tmp` on disk.
  It has no docker socket.
  An exit 137 of a container with a memory cap is the cap's kill unless swarmloop killed it itself (a timeout or another of its limits, or a Stop); one function, `sandbox/limits/memory-cap-kill.ts`, decides it for agents and project commands alike.
  An agent killed by the cap is relaunched like a crash and fails when its launches run out.
  A project command killed by it ends out of memory: a check runs once more under the same cap and then fails its row, and a setup stops with the out-of-memory error.
- **Network.**
  The only route out is the egress proxy.
  It allows each container's hosts by policy: a model step reaches its vendor only, and implement and setup may also reach the package registries.
  DNS answers nothing inside.
  The proxy resolves an allowed host name itself, connects to the address it checked, and refuses a name that resolves into any network the proxy is attached to, read from its own interfaces (the sandbox network, the render network and each check network of a capture), such as the name Docker's DNS gives the server or another run's serve container; only an address that a lease names itself (the serve container of a capture) is reached as an address.
  A request with no policy, or one that sends proxy credentials, is refused with 403; no policy is ever read from credentials.
  The server starts the proxy with one label that holds its whole `docker run` arguments, its image id included; it keeps a running proxy only when that label equals the arguments it would start it with now, the container runs, and it is at its address on the sandbox network with its way out, and otherwise it removes the proxy and starts it again.
- **The renderer.**
  Every picture is drawn by one container, `renderer`: the official Playwright image pinned to one version, whose only fonts are a pinned fallback set, running one long-lived headless Chromium.
  Steps attach to its CDP endpoint (`RENDERER_CDP_URL`) with `playwright-core` of the same version, through `RendererClient` in `sandbox/render/`; no other code starts a browser.
  While browser checks hold cores, the renderer container runs on those cores (`docker update --cpuset-cpus`, by `RendererCores`), and on all of Docker's cores otherwise.
  When the server starts, and whenever a check that held cores ends (it passes, fails, its command or the renderer goes away), the renderer's set is written again from what the checks hold now, all of Docker's cores when none hold any.
  It holds no credentials and no secret in its environment.
  It lives on `swarmloop-render`, an internal network with only the server (CDP is reachable from the server alone) and the egress proxy, so it cannot reach the server's API, another run or any other host.
  Chromium sends every request through the proxy, with no bypass list and WebRTC off.
  Each call opens a new browser context under a lease keyed by a port of the egress proxy (`Egress.leasePort`) that names only the hosts of that render.
  The proxy listens on 32 fixed ports, which the server gives it when it starts the proxy, and takes a request on one of them only when it arrived on the proxy's address on the render network, with the policy of the lease that holds that port (on any other address, and for a port no lease holds, it refuses). `Egress` gives a lease the lowest port that no lease holds, and a lease waits until a port is released while all are held; the server removes every port lease when it starts, since no render outlives the server that opened it.
  On one of those ports a CONNECT to an IP address that the lease's policy names, the serve container, passes on any port, while a CONNECT to a host name stays on port 443.
  The context names no proxy credentials, so Playwright turns on no request interception and no request of a renderer page waits on the server; a page waits for the server once, when it starts, for the server's steady settings.
  A project's font files (`screens.fonts`) are served the same way, by the lease and not by a route: `Egress.leasePort` copies them beside the lease's policy as `port-<n>.font-<i>` and names them there by file name, and the proxy answers a plain-http request for one of those names, by the last segment of its path, from that lease's own copy, with a font type, the request's origin allowed (a browser loads a font in CORS mode, as a route's answer did) and a `font` line in the lease's log; a request on another port never sees the copy, and every other request takes the host path.
  The copies are removed with the policy and the log when the lease is released, also on failure, and with the port leases a server removes when it starts.
  A target outside the lease is refused before anything is drawn, and the server is never in a lease.
  The proxy logs every request of the lease with the run, and that log is part of the call's result and is kept with the run, in `images/<step>/<round>/` beside the pictures of the call, whether the render went through or failed.
  A font that did not load fails the render with its family name.
  A renderer that cannot be reached, or that goes away during a call, is the docker outage wait with its next try, never a failure.
  The wait keeps the renderer's own words, and its next try asks the renderer as well as docker, so a run starts nothing again while docker answers and the renderer does not.
  When such a wait has lasted an hour, the run goes to a person with what was tried (connecting again every try, and the last answer) and Resume tries the step again.
- **Model keys** are swapped in by the proxy where the vendor allows it.
- **Lifetime.**
  A container never outlives its step.
- **The check network.**
  A screen capture, and each browser check, serves the project's app on a docker network of its own for that call, `swarmloop-check-<run>-<n>`, created `--internal` so it has no route out.
  The serve container, and the command of a browser check, are the only project containers that join a network named on its launch, and the launch guard refuses such a name for a container that has a host, an egress address or no project image.
  The egress proxy is connected to the network for the call, so the renderer reaches the app only through it, under a lease for that container's address and the project's `screens.hosts`.
  The network is removed when the call ends, also on failure, and a network left by a server that died mid-call is removed before the next call of the same run, and never a network that a call of this server is still using, since calls of one run run at once.
  Every other check and setup container keeps no network.
  The command of a browser check joins the network of its own app, where it reaches the app and the CDP door and nothing else, with the two variables `SWARMLOOP_CDP_URL` and `SWARMLOOP_APP_URL` as its only extra env, which the launch guard allows on such a network alone.
- **The CDP door.**
  The only way a check reaches the renderer's browser is the CDP door of the egress proxy and the scoped relay behind it.
  The proxy listens on port 9222 on its address on a check network; a connection on that address is forwarded, as HTTP and WebSocket, only to the target the server wrote for that address (`Egress.openCdpDoor`), and any other connection is refused.
  That target is a relay the server opens for one browser context of the renderer (`CdpRelay`), which runs in a thread of its own in the server's process, started with the relay and ended before its close returns, so no CDP message of a check, a worker's attach included, waits on the server's main thread.
  It accepts only the proxy and shows each connection exactly that context and, within it, only the targets of its own: the pages it created, the popups of its own pages and the targets attached on its own sessions.
  So the connections of one check (a test runner's workers) are kept apart as two checks are: a page of one connection, its events and its sessions never reach another, and another connection's page is resumed and detached when the browser attaches to it, never shown.
  A target no connection created (a service worker) is seen by every connection, and while a connection's `Target.createTarget` waits for its reply the attach of a new target with no owner is held, so it reaches its creator first and no other.
  A connection cannot create, list or reach another context, and `Browser.close` closes nothing.
  The scope is per connection within the check's one context, not a context per connection, because one context keeps one lease, one sign-in and the server's steady settings, where a context per connection would build signed-in contexts while the check's command runs.
  The relay passes only the commands a driver needs, from a list: a command that is not listed (exposing a page's protocol to the browser, attaching to the browser itself, crashing it) is refused, a command on a browser context runs in the context of the connection or is refused, a command that names a window, a target or a session passes only for one of the connection's own (its windows are those the browser named for its own targets) and is refused otherwise, and a frame larger than the relay keeps ends the connection.
  The door is released, the relay and the context closed and the lease ended when the check ends, also on failure; a check network joins no other network, and the renderer has no address a check can reach.
