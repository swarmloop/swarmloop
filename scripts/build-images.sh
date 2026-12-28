#!/usr/bin/env bash
# Builds the named images of the repository for a CI job: `build-images.sh <image>...`, in the order given.
# The job's environment holds the CLI versions (CLAUDE_VERSION, CODEX_VERSION, CURSOR_VERSION) and the commit (GITHUB_SHA).
set -eu

args="--build-arg REVISION=$GITHUB_SHA --build-arg VERSION=ci --build-arg SOURCE_URL=$GITHUB_SERVER_URL/$GITHUB_REPOSITORY"
args="$args --build-arg CLAUDE_VERSION=$CLAUDE_VERSION --build-arg CODEX_VERSION=$CODEX_VERSION --build-arg CURSOR_VERSION=$CURSOR_VERSION"

# build <image> <docker args...>: a missing cache folder only means a full build. The saved cache is
# replaced only after the build succeeded.
build() {
  image=$1
  shift
  docker buildx build $args --pull --load \
    --cache-from type=local,src=/tmp/docker-layers/$image \
    --cache-to type=local,dest=/tmp/docker-layers/$image-new,mode=max \
    -t local/swarmloop-$image:ci "$@"
  rm -rf /tmp/docker-layers/$image
  mv /tmp/docker-layers/$image-new /tmp/docker-layers/$image
}

for image in "$@"; do
  case "$image" in
    server | dashboard) build "$image" -f docker/$image/Dockerfile . ;;
    agent-*) build "$image" -f docker/sandbox/Dockerfile.${image#agent-} docker/sandbox ;;
    egress | renderer | service-tools) build "$image" docker/$image ;;
    *)
      echo "build-images.sh: there is no build of $image" >&2
      exit 1
      ;;
  esac
done
