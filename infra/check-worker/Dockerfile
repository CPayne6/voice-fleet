FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends git \
    && mkdir -p /workspace/.home && chown -R 65532:65532 /workspace
COPY --chmod=755 fixture.sh /usr/local/bin/claude
RUN ln -s /usr/local/bin/claude /usr/local/bin/codex
WORKDIR /workspace
USER 65532:65532
