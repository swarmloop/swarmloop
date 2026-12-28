# Both stages are on the legacy base, glibc 2.31. The `clock` stage is the last one, so a build that drops the target builds it
# instead, and the checks of `app` then fail.
FROM debian:bullseye-slim AS app
ARG GREETING=missing
COPY --from=extras extra.txt /srv/extra
RUN mkdir -p /srv/code \
 && echo "$GREETING" > /srv/arg \
 && echo app > /srv/target \
 && echo first > /srv/code/answer
CMD ["sh", "-c", "cp /srv/code/answer /tmp/answer && exec sleep infinity"]

FROM debian:bullseye-slim AS clock
RUN apt-get update \
 && apt-get install -y --no-install-recommends faketime \
 && rm -rf /var/lib/apt/lists/*
ENV LD_PRELOAD=/usr/lib/x86_64-linux-gnu/faketime/libfaketime.so.1
CMD ["sleep", "infinity"]
