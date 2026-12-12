import json
import sys
import wave
from pathlib import Path

import numpy as np
from faster_whisper import WhisperModel
from faster_whisper.vad import get_speech_timestamps

cache, audio, output, *options = sys.argv[1:]
with wave.open(audio, "rb") as wav:
    if wav.getframerate() != 16000 or wav.getnchannels() != 1 or wav.getsampwidth() != 2:
        raise ValueError("Expected 16 kHz, mono, 16-bit PCM from FFmpeg.")
    samples = np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2").astype(np.float32) / 32768
if "--speech-only" in options:
    regions = get_speech_timestamps(samples, min_silence_duration_ms=500)
    result = {"segments": [{"start": region["start"] / 16000, "end": region["end"] / 16000} for region in regions]}
else:
    model_name = "small"
    if "--subtitles" in options:
        turbo_cache = Path(cache) / "models--mobiuslabsgmbh--faster-whisper-large-v3-turbo" / "snapshots"
        turbo_weights = sorted(turbo_cache.glob("*/model.bin"))
        if turbo_weights:
            model_name = str(turbo_weights[-1].parent)
    model = WhisperModel(
        model_name, device="cpu", compute_type="int8",
        download_root=cache, local_files_only=True,
    )
    segments, info = model.transcribe(
        samples, task="transcribe", multilingual=True, vad_filter=True,
        beam_size=3, condition_on_previous_text=False,
    )
    result = {
        "language": info.language,
        "segments": [
            {"start": part.start, "end": part.end, "text": part.text.strip()}
            for part in segments
            if part.text.strip()
        ],
    }
temporary = Path(output).with_suffix(".tmp")
temporary.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
temporary.replace(output)
