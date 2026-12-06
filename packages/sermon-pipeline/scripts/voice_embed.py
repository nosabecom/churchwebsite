#!/usr/bin/env python3
"""
Local CPU ONNX speaker-embedding extractor for @churchwebsite/sermon-pipeline.

Runs completely free inside GitHub Actions (or locally) using sherpa-onnx with a
WeSpeaker ResNet34 ONNX model. Outputs JSON to stdout:
  {"model": "...", "embeddings": {"/path/to/clip.wav": [0.012, ...]}}
"""

import argparse
import json
import math
import os
import sys
import wave


def read_wav_mono_float(path: str) -> tuple[list[float], int]:
    with wave.open(path, "rb") as wf:
        sample_rate = wf.getframerate()
        channels = wf.getnchannels()
        sample_width = wf.getsampwidth()
        if sample_width != 2:
            raise ValueError(f"Expected 16-bit PCM WAV for {path}, got {sample_width * 8}-bit")
        raw = wf.readframes(wf.getnframes())

    total_samples = len(raw) // 2
    samples = []
    step = max(1, channels)
    for i in range(0, total_samples, step):
        val = int.from_bytes(raw[i * 2 : i * 2 + 2], byteorder="little", signed=True)
        samples.append(val / 32768.0)
    return samples, sample_rate


def l2_normalize(vec: list[float]) -> list[float]:
    norm = math.sqrt(sum(x * x for x in vec))
    if norm == 0:
        return [0.0 for _ in vec]
    return [round(x / norm, 6) for x in vec]


def main() -> int:
    parser = argparse.ArgumentParser(description="Compute speaker embeddings with sherpa-onnx")
    parser.add_argument("--model", required=False, default=os.environ.get("VOICE_EMBED_MODEL_PATH", ""))
    parser.add_argument("files", nargs="+", help="16kHz mono PCM WAV file paths")
    args = parser.parse_args()

    if not args.model or not os.path.exists(args.model):
        print(
            json.dumps({"error": f"ONNX speaker embedding model not found at: {args.model!r}"}),
            file=sys.stderr,
        )
        return 2

    try:
        import sherpa_onnx  # type: ignore
    except ImportError as exc:
        print(json.dumps({"error": f"sherpa-onnx is not installed: {exc}"}), file=sys.stderr)
        return 3

    config = sherpa_onnx.SpeakerEmbeddingExtractorConfig(
        model=args.model,
        num_threads=2,
        debug=False,
        provider="cpu",
    )
    extractor = sherpa_onnx.SpeakerEmbeddingExtractor(config)

    embeddings: dict[str, list[float]] = {}
    for file_path in args.files:
        samples, sample_rate = read_wav_mono_float(file_path)
        if len(samples) < sample_rate * 2:
            continue
        stream = extractor.create_stream()
        stream.accept_waveform(sample_rate=sample_rate, waveform=samples)
        stream.input_finished()
        if extractor.is_ready(stream):
            vec = list(extractor.compute(stream))
            embeddings[file_path] = l2_normalize(vec)

    print(
        json.dumps(
            {
                "model": os.path.basename(args.model),
                "embeddings": embeddings,
            }
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
