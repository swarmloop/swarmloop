# Security

## Reporting a vulnerability

Please report vulnerabilities privately through [GitHub security advisories](https://github.com/swarmloop/swarmloop/security/advisories/new).
Do not open a public issue for an unpatched vulnerability.

## Trust model

By default, sandbox containers granted network access can reach external hosts only through the egress proxy, which filters destinations by host.
Claude and Codex API keys stay outside the container and are replaced by the proxy.
Cursor keys and the Codex ChatGPT login cannot be replaced and stay inside the container.

The server holds the Docker socket and can control containers on its host.
Without a login provider it answers only on loopback, and the panel works for one person on that machine.
With a GitHub or GitLab login, only the people `SWARMLOOP_ALLOW` names, or by default people who can push to a repository this server works on, can sign in, and everyone who signs in sees every run's history.
Treat the server and its network accordingly, and do not put it on the public internet.
