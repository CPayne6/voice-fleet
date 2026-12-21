# Smart Turn v3.2 CPU feasibility

This isolated benchmark tests whether Smart Turn v3.2 can distinguish finished from unfinished English turns in a small generated-speech fixture set. It uses the int8 CPU checkpoint and runs locally. It also measures the Whisper feature extraction overhead separately from ONNX inference. It uses no microphone, LiveKit, cloud inference, or private audio.

## Reproduce

Use Python 3.12 and an FFmpeg build with the `flite` filter. From the repository root, put the evaluation environment and model in a temporary directory outside the repository.

```sh
eval_dir=$(mktemp -d)
python3.12 -m venv "$eval_dir/venv"
"$eval_dir/venv/bin/python" -m pip install -r tools/voice-eval/requirements-smart-turn.txt
curl --fail --location --proto '=https' --proto-redir '=https' \
  --output "$eval_dir/smart-turn-v3.2-cpu.onnx" \
  https://huggingface.co/pipecat-ai/smart-turn-v3/resolve/f766f81d3cfdf7737ac64aad813d91bbfd56bf93/smart-turn-v3.2-cpu.onnx
"$eval_dir/venv/bin/python" tools/voice-eval/smart_turn.py --model "$eval_dir/smart-turn-v3.2-cpu.onnx"
```

The script verifies the checkpoint's SHA-256 before loading it. The benchmark can run offline after setup. The GitHub Actions job uses a fresh network namespace for synthesis and inference.

## Read the results

Four paired English phrases run through two built-in synthetic voices for 16 inputs. Fixed 200 ms tails replace the variable trailing silence from synthesis. The waveform is mono 16 kHz PCM. As in the upstream recipe, the benchmark keeps up to the last eight seconds, pads shorter audio on the left, extracts normalized Whisper log-mel features, and classifies an end-of-turn probability above 0.5 as complete.

The report shows per-example decisions, early-end and missed-end counts, and latency medians and nearest-rank p95s. After three warmups, the default is five timed repeats per input using one ONNX thread. The report excludes model loading, speech synthesis and the 200 ms of supplied silence from its timings. The actual wait from the last syllable includes the time needed to decide when to run the model.

This is a feasibility probe. The fragments are synthesized as separate phrases, so their prosody may sound final despite the incomplete text. The sample is small and does not represent real hesitations, speakers, languages, noise, codecs, VAD behavior or phone-to-server latency. Treat false early-end decisions as a reason to test more realistic pauses before adopting a policy. The benchmark has no accuracy or latency pass threshold and changes no runtime defaults.

## Provenance

- Inference recipe adapted from Daily's Smart Turn example and input-window helper at source revision `4e12f2bbef04e47c348836f57100885f6973a5ae`. The upstream BSD-2-Clause notice is preserved in [THIRD_PARTY-smart-turn-LICENSE](THIRD_PARTY-smart-turn-LICENSE). [Inference example](https://github.com/pipecat-ai/smart-turn/blob/4e12f2bbef04e47c348836f57100885f6973a5ae/inference.py) · [Audio helper](https://github.com/pipecat-ai/smart-turn/blob/4e12f2bbef04e47c348836f57100885f6973a5ae/audio_utils.py)
- Pipecat's BSD-2-Clause v3.2 CPU checkpoint is pinned to model revision `f766f81d3cfdf7737ac64aad813d91bbfd56bf93` and SHA-256 `2bb026316b14a660486a75b1733cd3fbab8c2fd0314dc9af7be49f8cca967e4f`. The repository ships no model bytes. [Model card](https://huggingface.co/pipecat-ai/smart-turn-v3) · [Checkpoint and checksum](https://huggingface.co/pipecat-ai/smart-turn-v3/blob/main/smart-turn-v3.2-cpu.onnx)
- Synthesis calls the installed FFmpeg/Flite toolchain. Its binaries, voice data and generated speech remain outside the repository. [FFmpeg filter documentation](https://ffmpeg.org/ffmpeg-filters.html#flite) · [Flite notices](https://github.com/festvox/flite/blob/master/COPYING)
