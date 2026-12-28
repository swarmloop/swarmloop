# The legacy repository has no Dockerfile of its own: this one is the new repository's, and it copies the legacy's files.
FROM debian:bullseye-slim
COPY --from=legacy legacy.txt /srv/legacy.txt
CMD ["sleep", "infinity"]
