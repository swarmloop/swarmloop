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
  A project's service is the one exception to the user, the entrypoint and the root filesystem, because an ordinary database or web server image does not start otherwise: it keeps its image's own user (root included), takes compose's entrypoint, user and working directory when the file sets them, and has a writable root filesystem.
  It has a process cap, and the memory and the cores of the check or step it serves, and none of its own.
  It has no added capability, no privileged mode, no host path, no docker socket, no credential and no route out: its only network is the one of its step or check.
  An exit 137 of a container with a memory cap is the cap's kill unless swarmloop killed it itself (a timeout or another of its limits, or a Stop); one function, `sandbox/limits/memory-cap-kill.ts`, decides it for agents and project commands alike.
  An agent killed by the cap is relaunched like a crash and fails when its launches run out.
  A project command killed by it ends out of memory: a check runs once more under the same cap and then fails its row, and a setup stops with the out-of-memory error.
- **The room.**
  One door, `WorkRoom` in `sandbox/limits/work-room.ts`, lets a sandbox container start when its need fits beside what runs; the line of the agents and setups (`ContainerGate`) and the line of the checks ask it, and nothing else decides.
  The room is Docker's memory less `RESERVE_MEMORY_GB`, the value of the memory cap of each container, and Docker's CPUs; it sends no query and is unbounded while Docker's machine is unknown.
  Each running start counts the larger of its need and the last samples of its containers (`RunningWork`), and a container that belongs to no start (the renderer) counts its last sample.
  A container with its services is one need and starts whole or not at all, so nothing holds room while it waits for more, and a container that joins a start the room already holds is not counted twice.
  The services take the memory they are kept for, and a service has no cores of its own.
  An agent also starts only while the cores of the agents that run, with its own, stay within Docker's CPUs; a setup and a check are not bounded by cores here.
  The lines keep their order: a start that does not fit keeps what it lacks, so a younger start fits only in what the older ones do not need.
  A start runs alone when no other start is admitted and no older one waits, even when its need is larger than the whole room or a container of no start fills it, so nothing waits for ever.
  A wait says why on its run, as `waiting for memory: needs 2.7 GB, 1.9 GB free` or `waiting for CPU: needs 1.0 CPUs, 0.0 free`, and it ends when a start ends, is forgotten, or a sample frees memory; a sample that frees nothing wakes nobody.
  The planner's start and the renderer never wait, and their memory counts.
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
  A container the server removes takes its unnamed volumes with it.
- **The check network.**
  A screen capture, and each browser check, serves the project's app on a docker network of its own for that call, `swarmloop-check-<run>-<n>`, created `--internal` so it has no route out.
  The serve container and the command of a browser check are the only project containers that join a check network named on their launch, and the launch guard refuses a check network for a container that has a host, an egress address or no project image.
  A project's services join it too, but the server starts them itself with their own launch (`ProjectServices`), never through that guard.
  The one other network a launch may name is the services network of the agent's own step, below, and only together with its egress address.
  The egress proxy is connected to the network for the call, so the renderer reaches the app only through it, under a lease for that container's address and the project's `screens.hosts`.
  The network is removed when the call ends, also on failure, and a network left by a server that died mid-call is removed before the next call of the same run, and never a network that a call of this server is still using, since calls of one run run at once.
  Every other check and setup container keeps no network.
  A project's services join the network of their check, or for an agent step the services network of that step, `swarmloop-services-<run>-<step>-<n>`, created and removed the way a check network is (`CheckNetworks` with its own name prefix), with the egress proxy joined.
  The agent's container may join its own step's services network beside the egress network, and nothing else: the launch guard accepts exactly that pair, the step's own services network and the egress address, and still refuses a check network for a launch that has an egress address.
  The launch gives both `--network` flags, and `NO_PROXY` of that container holds the services' names and the door's address, so a request to a service never goes to the egress proxy.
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
- **The call door.**
  The only way the project's container reaches its services is the call door of the egress proxy and the handler behind it, beside the unchanged CDP door.
  The proxy listens on port 9223 on its address on the network, and a connection on that address is forwarded only to the target the server wrote for that address in `call-<address>.json` (`Egress.openServiceDoor`); any other connection is refused with 403.
  The CDP door on port 9222 reads only its own `cdp-` files, so a browser check that has services keeps its browser door as it is.
  The target is a handler the server opens for the services of that one step or check (`openCallHandler`), bound to the server's address on the render network, and it accepts only the proxy.
  The project's container gets the URL as `SWARMLOOP_SERVICES_URL`.
  `POST /exec` runs a command in a named service with `docker exec`, with an argument list, input, environment and a time limit, and answers its output, its error output and its exit code; a command cut off by its time limit gets its service restarted, and the answer says the time ran out.
  `POST /restart` restarts a named service.
  The caller names a service of its own step or check, never a container, and a name that step or check does not have is refused with that reason.
  The door is released and the handler closed, which waits for the calls that run, when the step or check ends, also on failure.
- **The services volumes.**
  Every volume of the services is new for its step or check, labelled with its network, and removed when it ends, also on failure; what a server that died left is removed by its label before the next call of the same run.
  A service with `code` has a copy of its code, filled from its image or, when its own files mount the code, from the commit under test, readable and writable by all because a service often runs as root with workers of another user; the project's container sees it at `/swarmloop/services/<name>`.
  A repository folder that a service mounts is a volume filled from the commit under test, and a single file is copied into the created container from it, so no host path reaches a service.
  A named volume of the compose file is empty and new each time.
  The clock file `/swarmloop/clock/now` starts at `SWARMLOOP_NOW` in its own volume, which the project's container writes and a service with `clock` reads.
  libfaketime reaches a service from a read-only volume that the server fills once from the `service-tools` image, as the agent's CLI is filled from its image, so no service's image is changed.
