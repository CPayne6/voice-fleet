FROM node:22-trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends git tmux procps libssl3t64 \
    && rm -rf /var/lib/apt/lists/*
COPY aoe /usr/local/bin/aoe
WORKDIR /check
COPY *.js run.cjs ./
USER node
ENV HOME=/home/node SHELL=/bin/bash TERM=xterm-256color
CMD ["timeout", "75s", "node", "run.cjs"]
