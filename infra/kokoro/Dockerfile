FROM python:3.11-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl espeak-ng && rm -rf /var/lib/apt/lists/*
RUN python -m pip install --no-cache-dir torch==2.6.0 --index-url https://download.pytorch.org/whl/cpu && \
    python -m pip install --no-cache-dir kokoro==0.9.4 numpy==1.26.4 transformers==4.46.3 spacy==3.8.21 && \
    curl -fLsS --proto '=https' --proto-redir '=https' -o /tmp/en_core_web_sm-3.8.0-py3-none-any.whl https://github.com/explosion/spacy-models/releases/download/en_core_web_sm-3.8.0/en_core_web_sm-3.8.0-py3-none-any.whl && \
    echo '1932429db727d4bff3deed6b34cfc05df17794f4a52eeb26cf8928f7c1a0fb85  /tmp/en_core_web_sm-3.8.0-py3-none-any.whl' | sha256sum -c - && \
    python -m pip install --no-cache-dir --no-deps /tmp/en_core_web_sm-3.8.0-py3-none-any.whl && rm /tmp/en_core_web_sm-3.8.0-py3-none-any.whl
RUN groupadd --system --gid 10001 fleet && useradd --system --uid 10001 --gid 10001 --no-create-home fleet
WORKDIR /app
COPY server.py /app/server.py
USER 10001:10001
ENV HOME=/tmp HF_HOME=/tmp/fleet-hf XDG_CACHE_HOME=/tmp/fleet-cache HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 CUDA_VISIBLE_DEVICES="" PYTHONUNBUFFERED=1
ENTRYPOINT ["python", "-I", "/app/server.py"]
