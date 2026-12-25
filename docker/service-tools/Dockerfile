FROM debian:bookworm-slim
ARG SOURCE_URL=unknown
ARG REVISION=unknown
ARG VERSION=dev
LABEL org.opencontainers.image.source=$SOURCE_URL \
      org.opencontainers.image.revision=$REVISION \
      org.opencontainers.image.version=$VERSION
# This image only fills volumes (libfaketime, a copy of a repository path, the clock file) and reads compose files.
# It runs with no network, so it has no entrypoint: each caller names its own sh command.
# The glob covers the library's folder on amd64 and on arm64. tar and sh come with the base image.
RUN apt-get update \
 && apt-get install -y --no-install-recommends libfaketime \
 && mkdir -p /opt/swarmloop-faketime \
 && cp /usr/lib/*/faketime/libfaketime.so.1 /opt/swarmloop-faketime/ \
 && rm -rf /var/lib/apt/lists/*
# docker-compose is pinned by its version tag, as the other images of this repository are. The image is multi-arch,
# so amd64 and arm64 each get their own static binary. The check fails the build on any other version.
COPY --from=docker/compose-bin:v5.8.1 --chmod=0755 /docker-compose /usr/local/bin/docker-compose
RUN docker-compose version --short | grep -qx '5.8.1'
