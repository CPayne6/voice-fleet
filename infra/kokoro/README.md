# Optional local Kokoro Heart speech

This is an opt-in local CPU speech service. It loads the official [Kokoro-82M v1.0](https://huggingface.co/hexgrad/Kokoro-82M/tree/30618d04b530efb8e3ac3bace784f9d4a8dcaa01) model and `af_heart` voice, verifies each local model file at startup, and binds only `127.0.0.1:8880`. It never calls a hosted inference API. `GET /health` returns `{"ready":true}` after initialization and warmup. `POST /synthesize` accepts only JSON `{"text":"..."}` with 1–500 characters and returns `audio/wav`, mono PCM16 at 24 kHz, capped at 1.5 MiB. There is one active inference; busy requests receive 503. Responses time out after 25 seconds; a timed-out native inference can continue in the background and the service remains busy until it finishes. Client disconnects do not cancel inference. Restart the service if it becomes stuck.

The process discards stdout/stderr and HTTP request logs. It retains only four exact, fixed nonprivate stock phrases in memory: `Listening.`, `No pending updates.`, `Routine updates paused for fifteen minutes.`, and `Say check status or take a note.` It does not cache arbitrary text or audio. Requests and generated audio are not written to files by this service. Loopback is a host trust boundary: any process in the same network namespace can call it. Restrict access to trusted local processes; do not publish port 8880.

## Models and provenance

From a verified extracted Linux release, choose a new public-model-only directory and run:

```sh
bash infra/kokoro/prepare.sh /absolute/path/kokoro-model
```

The script downloads immutable upstream revision `30618d04b530efb8e3ac3bace784f9d4a8dcaa01` and verifies SHA-256 before installing `config.json` (`5abb01e2403b072bf03d04fde160443e209d7a0dad49a423be15196b9b43c17f`), `kokoro-v1_0.pth` (`496dba118d1a58f5f3db2efc88dbdc216e0483fc89fe6e47ee1f2c53f18ad1e4`), and `af_heart.pt` (`0ab5709b8ffab19bfd849cd11d98f75b60af7733253ad0d67b12382a102cb4ff`). These public files are readable by the unprivileged container. No model, key or credential is included in the release bundle. Protect parent directories according to their contents.

The official [Kokoro library](https://github.com/hexgrad/kokoro) and model declare Apache-2.0. The runtime is a mixed-license distribution: English dependencies include [eSpeak NG](https://github.com/espeak-ng/espeak-ng) and phonemizer components with their own licenses, including GPL terms. Review and satisfy all dependency and redistribution obligations. The Dockerfile pins major runtime package versions and verifies the official spaCy `en_core_web_sm` 3.8.0 wheel hash; transitive Python and OS packages are resolved during image build and are not a fully locked reproducible supply chain. Runtime model loading uses local paths, disables Hugging Face online access, and refuses to initialize if the English tokenizer is absent.

## Self-hosted Compose

Prepare the models separately. In the protected release-directory `.env`, set `FLEET_KOKORO_ENABLED=1` and `FLEET_KOKORO_MODEL_DIR=/absolute/path/kokoro-model`. The default is off. Build the local engine image explicitly once from the extracted bundle:

```sh
docker build -t voice-fleet-kokoro:local infra/kokoro
node infra/host/preflight.cjs
bash infra/host/install.sh
```

Preflight checks the model hashes, overlay, image and Compose configuration without printing settings. The installer, updater and rollback all select the same overlay from this file; they recreate and health-gate the engine along with Control. They do not download models or build the Kokoro image automatically. Keep the model files accessible to the unprivileged container, and rebuild the local image explicitly when upgrading the engine recipe. A missing image or model blocks an opted-in rollout. The existing stack remains unchanged when the setting is absent or zero. To disable speech, set it to zero and apply the normal installation procedure; remove the old service explicitly if it remains as a Compose orphan.

The engine shares Control's network namespace, mounts models read-only and has no published port. Protect the model directory and the private `.env`; this is a local trust boundary.

## Hosted systemd

Hosted mode runs Control on the Linux host, not in the Compose network namespace. Prepare the public models at `/var/lib/voice-fleet/kokoro-model`, and create a dedicated `fleet-kokoro` system user and group. In an isolated virtual environment at `/opt/voice-fleet/kokoro-venv`, install CPU `torch==2.6.0`, `kokoro==0.9.4`, `numpy==1.26.4`, `transformers==4.46.3`, `spacy==3.8.21`, and the official `en_core_web_sm` 3.8.0 wheel after verifying SHA-256 `1932429db727d4bff3deed6b34cfc05df17794f4a52eeb26cf8928f7c1a0fb85`. Install eSpeak NG according to your distribution. The [official wheel](https://github.com/explosion/spacy-models/releases/download/en_core_web_sm-3.8.0/en_core_web_sm-3.8.0-py3-none-any.whl) and runtime dependencies are downloaded only during setup, not inference.

For example, after installing Python venv support, curl, and eSpeak NG, an operator can prepare the dedicated runtime and models with:

```sh
sudo install -d -m 0755 /opt/voice-fleet /var/lib/voice-fleet
sudo python3 -m venv /opt/voice-fleet/kokoro-venv
sudo /opt/voice-fleet/kokoro-venv/bin/python -m pip install torch==2.6.0 --index-url https://download.pytorch.org/whl/cpu
sudo /opt/voice-fleet/kokoro-venv/bin/python -m pip install kokoro==0.9.4 numpy==1.26.4 transformers==4.46.3 spacy==3.8.21
wheel_dir=$(mktemp -d)
curl --fail --location --proto '=https' --proto-redir '=https' -o "$wheel_dir/en_core_web_sm-3.8.0-py3-none-any.whl" https://github.com/explosion/spacy-models/releases/download/en_core_web_sm-3.8.0/en_core_web_sm-3.8.0-py3-none-any.whl
printf '1932429db727d4bff3deed6b34cfc05df17794f4a52eeb26cf8928f7c1a0fb85  %s\n' "$wheel_dir/en_core_web_sm-3.8.0-py3-none-any.whl" | sha256sum -c -
sudo /opt/voice-fleet/kokoro-venv/bin/python -m pip install --no-deps "$wheel_dir/en_core_web_sm-3.8.0-py3-none-any.whl"
sudo bash infra/kokoro/prepare.sh /var/lib/voice-fleet/kokoro-model
sudo groupadd --system fleet-kokoro
sudo useradd --system --gid fleet-kokoro --no-create-home fleet-kokoro
```

These commands are examples for a new install; do not overwrite an existing account, environment, or model directory. Secure the release and virtual environment against writes by the service user.

Review `infra/kokoro/voice-fleet-kokoro.service`, adjust paths for your verified release, then install and start it under the dedicated account. Keep model files and runtime readable but not writable by that account. Set `FLEET_LOCAL_SPEECH=1` in the protected hosted Control environment and restart Control. The example unit restricts network access to localhost where supported; verify enforcement on your host. Check `curl --fail http://127.0.0.1:8880/health` locally. Never expose this unauthenticated port to a LAN or public network.

## Verification and measured latency

For an opt-in real-model test, set `FLEET_KOKORO_MODEL_DIR` to the verified model directory, then run the same Python environment with `python -I infra/kokoro/smoke.py`. It starts a temporary loopback service, sends fixed nonprivate phrases, verifies WAV format and prints timings only. It stops its child on exit. The no-model HTTP tests are `python infra/kokoro/test_server.py`.

On the development PC’s Ubuntu WSL environment (Intel Core i7-13700K), CPU PyTorch 2.6.0 with four threads loaded and warmed four cached phrases in 5.26 seconds. HTTP synthesis measured 0.0008 seconds for a cached phrase, 0.344 seconds for a 1.875-second uncached phrase, and 1.341 seconds for a 7.125-second uncached phrase. These single-run measurements exclude network, STT, queueing and phone playback; they are not an end-to-end latency guarantee. No phone, real microphone, or LiveKit was used in this test.

## Optional synthetic Whisper-to-speech integration

From a source checkout (the release bundle does not include this test), on a Windows development machine with Ubuntu WSL, the built Control and voice packages, an already-running loopback Whisper fixture on `127.0.0.1:8080`, and a pre-existing generated 16 kHz mono PCM16 status sample, `node infra/kokoro/reference-smoke.cjs` runs an opt-in, no-phone integration. Set `FLEET_KOKORO_LINUX_PYTHON` to the absolute Linux path of the prepared Kokoro virtualenv Python, `FLEET_KOKORO_MODEL_DIR` to the Linux model directory, `FLEET_USB_LINUX_NODE` to the absolute Linux Node 22 path, and `FLEET_SYNTHETIC_PCM` to the absolute Windows sample path. Do not point it at a microphone or private recording.

The fixture starts a temporary WSL Kokoro process with a 120-second upper lifetime, uses the existing disposable reference SDK agent, transcribes the synthetic sample through the local Whisper endpoint, and sends the bounded synthetic reply to the real owner-authenticated speech route using a simulated verified owner. It checks denial without the simulated owner and validates the returned WAV in memory. It prints timings only, not speech text or audio, and does not use LiveKit, a phone, a real identity service, or a real provider. The caller is responsible for securely starting and stopping the separate loopback Whisper fixture with audio and transcript logging disabled. This is not a CI gate or a physical-device test.

## First launch and checks

Server speech is off by default. For a self-hosted Linux Compose installation, first run `bash infra/kokoro/prepare.sh /absolute/new/kokoro-model`, set `FLEET_KOKORO_ENABLED=1` and `FLEET_KOKORO_MODEL_DIR` in the private `.env`, build the image and run the installer as shown above. The overlay enables `FLEET_LOCAL_SPEECH=1` for Control and defaults to four CPU threads; no port is published. From that same Compose invocation, check the engine from the Control namespace:

```sh
node infra/host/compose.cjs exec -T control node -e "fetch('http://127.0.0.1:8880/health').then(async r=>{if(!r.ok || !(await r.json()).ready)process.exitCode=1}).catch(()=>process.exitCode=1)"
```

For hosted Linux, use the separate systemd instructions above and enable `FLEET_LOCAL_SPEECH=1` only after the loopback health check passes. To use the separate development USB fixture with optional local speech, first ensure its Windows process can reach the engine at `127.0.0.1:8880`, check `/health` locally, then set `FLEET_LOCAL_SPEECH=1` before starting the bridge. Follow the source checkout's [USB fixture instructions](../../infra/usb-voice-check/README.md) for its disposable secret, Whisper, and explicit manual turn; this fixture is not a production phone connection. WSL loopback forwarding varies by installation, so verify the endpoint rather than assuming it is reachable. Disable the flag to use phone-local offline speech.

For a five-turn, source-checkout-only authenticated proxy benchmark on Windows + WSL, build the workspace, set `FLEET_KOKORO_LINUX_PYTHON` and `FLEET_KOKORO_MODEL_DIR` as in the synthetic integration section, and run `node infra/kokoro/proxy-benchmark.cjs`. The same fixed nonprivate reply is synthesized anew each time; it is not in the cache. `FLEET_KOKORO_THREADS` defaults to 4 and accepts 1–8. This runs a temporary loopback engine with a 120-second upper lifetime, verifies WAV in memory and prints timings only. The direct Linux engine benchmark is `python -I infra/kokoro/benchmark.py` after setting the model directory. Both require port 8880 to be free. These are not CI gates or physical-device tests.

On the development PC with concurrent local Whisper activity, five authenticated proxy runs at four CPU threads reached their first WAV byte in 955, 849, 873, 830 and 897 ms; at eight threads they took 1011, 954, 882, 864 and 844 ms. Both paths produced 5.025 seconds of audio. These are illustrative single-run measurements, not an isolated comparison or a latency guarantee. The engine and proxy currently buffer the whole WAV before returning its first byte, so these timings are not actual first-sentence playback or Bluetooth latency. Eight threads showed no clear benefit on this workload; the default stays four. Thread-count waveform differences and subjective voice quality were not evaluated by listening. No private response was cached.
