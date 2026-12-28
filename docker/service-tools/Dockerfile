FROM debian:bookworm-slim
ARG SOURCE_URL=unknown
ARG REVISION=unknown
ARG VERSION=dev
LABEL org.opencontainers.image.source=$SOURCE_URL \
      org.opencontainers.image.revision=$REVISION \
      org.opencontainers.image.version=$VERSION
# This image only fills volumes (a copy of a repository path, the clock file) and reads compose files.
# It runs with no network, so it has no entrypoint: each caller names its own sh command. tar and sh come with the base image.
# docker-compose is pinned by its version tag, as the other images of this repository are. The image is multi-arch,
# so amd64 and arm64 each get their own static binary. The check fails the build on any other version.
COPY --from=docker/compose-bin:v5.8.1 --chmod=0755 /docker-compose /usr/local/bin/docker-compose
RUN docker-compose version --short | grep -qx '5.8.1'
