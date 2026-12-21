FROM node:22-trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends git tmux procps ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY aoe /usr/local/bin/aoe
COPY LICENSE THIRD_PARTY_NOTICES.md /usr/share/doc/aoe/
COPY licenses/ /usr/share/doc/aoe/licenses/
WORKDIR /check
COPY connectors.js run.cjs structured.cjs fixture.cjs ./
COPY core/ ./node_modules/@fleet/core/dist/
USER node
ENV HOME=/home/node USER=node LANG=C.UTF-8 SHELL=/bin/bash TERM=xterm-256color
CMD ["timeout", "165s", "node", "run.cjs"]
