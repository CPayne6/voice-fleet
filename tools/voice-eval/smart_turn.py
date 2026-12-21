"""Offline Smart Turn v3.2 CPU feasibility check using synthetic speech only.

Waveform preparation and inference follow Daily's BSD-2-Clause example.
See THIRD_PARTY-smart-turn-LICENSE and README.md for the pinned source.
"""

import argparse
import hashlib
import json
import math
import os
import platform
import statistics
import subprocess
import time
from pathlib import Path

# Build the extractor locally, without Hugging Face caches or network lookups.
os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"
os.environ["OPENBLAS_NUM_THREADS"] = "1"
os.environ["OMP_NUM_THREADS"] = "1"

import numpy as np
import onnxruntime as ort
from transformers import WhisperFeatureExtractor

MODEL_SHA256 = "2bb026316b14a660486a75b1733cd3fbab8c2fd0314dc9af7be49f8cca967e4f"
SAMPLE_RATE = 16000
WINDOW_SECONDS = 8
WINDOW_SAMPLES = SAMPLE_RATE * WINDOW_SECONDS
TAIL_MS = 200
WARMUPS = 3
VOICES = ("slt", "rms")
PAIRS = (
    ("tests", "Check the status of the browser tests.", "Check the status of the browser tests and"),
    ("sessions", "Please list the active sessions.", "Please list the active"),
    ("verification", "The runner has finished the verification.", "The runner has finished the"),
    ("task", "The next job is ready to start.", "The next job is ready to"),
)


def checked_model(path):
    with path.open("rb") as model:
        if hashlib.file_digest(model, "sha256").hexdigest() != MODEL_SHA256:
            raise ValueError("Model SHA-256 did not match the pinned Smart Turn v3.2 CPU checkpoint")
    options = ort.SessionOptions()
    options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    options.inter_op_num_threads = 1
    options.intra_op_num_threads = 1
    options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    session = ort.InferenceSession(str(path), sess_options=options, providers=["CPUExecutionProvider"])
    if session.get_providers() != ["CPUExecutionProvider"]:
        raise RuntimeError("Expected CPU-only ONNX Runtime")
    return session


def synthetic_speech(phrase, voice):
    # Both filter arguments come from the constants above. PCM is piped in memory.
    result = subprocess.run(
        [
            "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", f"flite=voice={voice}:text={phrase}",
            "-ac", "1", "-ar", str(SAMPLE_RATE), "-f", "s16le", "pipe:1",
        ],
        check=True,
        capture_output=True,
        timeout=15,
    )
    waveform = np.frombuffer(result.stdout, dtype="<i2").astype(np.float32) / 32768
    audible = np.flatnonzero(np.abs(waveform) >= 0.005)
    if audible.size == 0:
        raise ValueError("Synthetic fixture contained no audible samples")
    # Replace the synthesizer's variable trailing silence with the same exact tail.
    return np.pad(waveform[:audible[-1] + 1], (0, SAMPLE_RATE * TAIL_MS // 1000))


def extract_features(extractor, waveform):
    audio = waveform[-WINDOW_SAMPLES:]
    audio = np.pad(audio, (WINDOW_SAMPLES - len(audio), 0))
    features = extractor(
        audio,
        sampling_rate=SAMPLE_RATE,
        return_tensors="np",
        padding="max_length",
        max_length=WINDOW_SAMPLES,
        truncation=True,
        do_normalize=True,
    )
    return np.asarray(features.input_features, dtype=np.float32)


def infer(session, features):
    output = session.run(None, {"input_features": features})[0]
    if output.size != 1:
        raise ValueError("Expected one completion probability")
    probability = float(output.item())
    if not 0 <= probability <= 1:
        raise ValueError("Completion probability was outside the expected range")
    return probability


def timing_summary(samples):
    return {
        "median_ms": round(statistics.median(samples), 3),
        "p95_ms": round(sorted(samples)[math.ceil(len(samples) * 0.95) - 1], 3),
    }


def evaluate(model_path, repeats):
    session = checked_model(model_path)
    extractor = WhisperFeatureExtractor(chunk_length=WINDOW_SECONDS)
    fixtures = [
        (f"{voice}/{pair}/{label}", label, synthetic_speech(phrase, voice))
        for voice in VOICES
        for pair, complete, incomplete in PAIRS
        for label, phrase in (("complete", complete), ("incomplete", incomplete))
    ]
    for _ in range(WARMUPS):
        infer(session, extract_features(extractor, fixtures[0][2]))

    cases = []
    feature_times, inference_times, total_times = [], [], []
    for name, expected, waveform in fixtures:
        probabilities = []
        for _ in range(repeats):
            start = time.perf_counter_ns()
            features = extract_features(extractor, waveform)
            extracted = time.perf_counter_ns()
            probabilities.append(infer(session, features))
            finished = time.perf_counter_ns()
            feature_times.append((extracted - start) / 1e6)
            inference_times.append((finished - extracted) / 1e6)
            total_times.append((finished - start) / 1e6)
        decisions = {"complete" if score > 0.5 else "incomplete" for score in probabilities}
        if len(decisions) != 1:
            raise RuntimeError("Repeated CPU predictions crossed the completion threshold")
        cases.append({
            "case": name,
            "expected": expected,
            "predicted": decisions.pop(),
            "completion_probability": round(statistics.median(probabilities), 6),
        })

    return {
        "model_sha256": MODEL_SHA256,
        "platform": platform.system() + " " + platform.machine(),
        "onnxruntime": ort.__version__,
        "provider": "CPUExecutionProvider",
        "onnx_threads": 1,
        "tail_ms": TAIL_MS,
        "warmups": WARMUPS,
        "measurements": len(total_times),
        "threshold": 0.5,
        "feature_extraction": timing_summary(feature_times),
        "onnx_inference": timing_summary(inference_times),
        "total": timing_summary(total_times),
        "correct": sum(case["expected"] == case["predicted"] for case in cases),
        "false_end": sum(case["expected"] == "incomplete" and case["predicted"] == "complete" for case in cases),
        "missed_end": sum(case["expected"] == "complete" and case["predicted"] == "incomplete" for case in cases),
        "cases": cases,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", required=True, type=Path, help="Local pinned Smart Turn v3.2 CPU ONNX file")
    parser.add_argument("--repeats", type=int, default=5, help="Measured repeats per synthetic input")
    args = parser.parse_args()
    if not 1 <= args.repeats <= 100:
        parser.error("--repeats must be between 1 and 100")
    print(json.dumps(evaluate(args.model, args.repeats), indent=2))


if __name__ == "__main__":
    main()
