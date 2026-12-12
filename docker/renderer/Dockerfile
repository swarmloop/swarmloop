# The one renderer: a long-lived headless Chromium that the steps attach to over CDP for every picture.
# The Playwright image tag and playwright-core in server/package.json are the same version; change both together.
FROM mcr.microsoft.com/playwright:v1.65.1-noble
ARG SOURCE_URL=unknown
ARG REVISION=unknown
ARG VERSION=dev
LABEL org.opencontainers.image.source=$SOURCE_URL \
      org.opencontainers.image.revision=$REVISION \
      org.opencontainers.image.version=$VERSION
# The only fonts are one pinned fallback set, so a page that falls back renders the same everywhere.
# The font files of a project are served to its pages by the egress proxy's lease, never installed here.
# The pinned set goes in first: fontconfig depends on some font package, so removing every font before it would
# remove fontconfig and the libraries Chromium needs with it.
RUN apt-get update \
 && apt-get install -y --no-install-recommends fonts-liberation=1:2.1.5-3 \
 && apt-get purge -y $(dpkg-query -W -f='${Package}\n' 'fonts-*' 'xfonts-*' | grep -vx 'fonts-liberation') \
 && rm -rf /var/lib/apt/lists/* \
 && fc-cache -f
# The proxy on the render network (its address is RENDER_PROXY_IP in server/src/sandbox/containers/egress.ts).
# Chromium has no other way out: no bypass list, and WebRTC sends nothing outside the proxy.
ENV RENDERER_PROXY=http://198.19.0.2:3128
COPY serve.mjs /app/serve.mjs
USER pwuser
EXPOSE 9222
# The container has no user namespaces to give Chromium's sandbox, and it holds no credentials and has no network
# but the proxy. serve.mjs starts Chromium and forwards its DevTools port to all addresses; clients name it by IP,
# which passes Chromium's Host check.
CMD ["sh", "-c", "exec node /app/serve.mjs $(ls /ms-playwright/chromium-*/chrome-linux*/chrome | head -n 1)"]
