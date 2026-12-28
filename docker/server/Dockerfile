FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends git python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY server/package.json server/package-lock.json ./server/
WORKDIR /app/server
RUN npm ci
COPY server/tsconfig.json server/tsconfig.build.json ./
COPY server/src ./src
COPY defaults.env /app/defaults.env
RUN npm run build && npm prune --omit=dev

# The engine stays on the host. This client talks to the mounted socket.
# postgresql-client-16 (PGDG) gives the server pg_dump for the backup before a migration.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl \
  && install -d /usr/share/keyrings \
  && curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc -o /usr/share/keyrings/postgresql.asc \
  && echo 'deb [signed-by=/usr/share/keyrings/postgresql.asc] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main' > /etc/apt/sources.list.d/pgdg.list \
  && apt-get update \
  && apt-get install -y --no-install-recommends postgresql-client-16 \
  && arch="$(dpkg --print-architecture)" \
  && case "$arch" in \
       arm64) docker_arch=aarch64 ;; \
       amd64) docker_arch=x86_64 ;; \
       *) echo "unsupported ${arch}" && exit 1 ;; \
     esac \
  && curl -fsSL "https://download.docker.com/linux/static/stable/${docker_arch}/docker-27.5.1.tgz" -o /tmp/docker.tgz \
  && tar -xzf /tmp/docker.tgz -C /tmp docker/docker \
  && mv /tmp/docker/docker /usr/local/bin/docker \
  && rm -rf /tmp/docker /tmp/docker.tgz \
  && apt-get purge -y curl \
  && apt-get autoremove -y \
  && rm -rf /var/lib/apt/lists/*
# BuildKit builds the images of a project's services, so the buildx plugin is pinned like the other binaries here.
COPY --from=docker/buildx-bin:0.20.1 --chmod=0755 /buildx /usr/local/libexec/docker/cli-plugins/docker-buildx

COPY skills /app/skills
COPY docs/project-environment.md /app/docs/project-environment.md
COPY scripts/agent-env-probe.sh /app/scripts/agent-env-probe.sh

ARG SOURCE_URL=unknown
ARG REVISION=
ARG VERSION=
LABEL org.opencontainers.image.source=$SOURCE_URL \
      org.opencontainers.image.revision=$REVISION \
      org.opencontainers.image.version=$VERSION
# A VERSION build arg is kept as given; without one, the version comes from the clone's .git.
RUN --mount=type=bind,target=/repo sh /repo/docker/server/build-version.sh /repo /app/build
COPY docker/server/start.sh /app/start.sh
ENV SWARMLOOP_SOURCE_URL=$SOURCE_URL

ENV SWARMLOOP_ROOT=/app
EXPOSE 3920
CMD ["sh", "/app/start.sh"]
