FROM node:22-bookworm-slim
ARG CLAUDE_VERSION
ARG CODEX_VERSION
RUN test -n "$CLAUDE_VERSION" && test -n "$CODEX_VERSION" \
    && apt-get update && apt-get install -y --no-install-recommends git ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && npm install -g "@anthropic-ai/claude-code@${CLAUDE_VERSION}" "@openai/codex@${CODEX_VERSION}" \
    && npm cache clean --force \
    && groupadd --gid 65532 fleetworker \
    && useradd --uid 65532 --gid 65532 --home-dir /workspace/.home --shell /bin/sh --no-create-home fleetworker \
    && test "$(getent passwd 65532)" = 'fleetworker:x:65532:65532::/workspace/.home:/bin/sh' \
    && mkdir -p /workspace/.home && chown -R 65532:65532 /workspace
ENV HOME=/workspace/.home
WORKDIR /workspace
USER 65532:65532
CMD ["sleep", "infinity"]
