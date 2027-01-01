"""Checks whether the audio of job segments exists, can be read and contains speech."""
import base64
import io
from typing import Literal, Optional, Tuple

import numpy as np
import soundfile as sf

from core import audio_storage
from core.audio_storage import find_segment_audio, is_file_path

AudioState = Literal["ok", "silent", "missing"]

FRAME_SEC = 0.02
ACTIVE_FRAME_DBFS = -45.0
# The shortest real utterances carry about half a second of signal; failed ones carry none.
MIN_ACTIVE_SEC = 0.1


def classify_wav(data: bytes) -> AudioState:
    """'missing' when unreadable or empty, 'silent' when there is no audible signal."""
    try:
        samples, rate = sf.read(io.BytesIO(data), dtype="float32", always_2d=True)
    except (sf.SoundFileError, ValueError):
        return "missing"
    if len(samples) == 0:
        return "missing"
    mono = samples.mean(axis=1)
    frame = max(1, int(rate * FRAME_SEC))
    count = len(mono) // frame
    if count == 0:
        return "silent"
    rms = np.sqrt((mono[:count * frame].reshape(count, frame) ** 2).mean(axis=1))
    active_sec = np.count_nonzero(rms > 10 ** (ACTIVE_FRAME_DBFS / 20)) * FRAME_SEC
    return "ok" if active_sec >= MIN_ACTIVE_SEC else "silent"


def _read_reference(audio_url: Optional[str]) -> Optional[bytes]:
    """Reads a stored reference; None if it is lost or outside the audio folder."""
    if not audio_url:
        return None
    try:
        if audio_url.startswith("data:"):
            return base64.b64decode(audio_url.split(",", 1)[1])
        prefix = "data/audio-rendering/"
        if not is_file_path(audio_url) or not audio_url.startswith(prefix):
            return None
        root = audio_storage.AUDIO_RENDERING_ROOT.resolve()
        path = (root / audio_url[len(prefix):]).resolve()
        return path.read_bytes() if path.is_relative_to(root) else None
    except (OSError, ValueError, IndexError):
        return None


def check_segment(original_filename: str, job_id: int, index: int,
                  audio_url: Optional[str]) -> Tuple[Optional[str], AudioState]:
    """
    Returns the reference to use and its state. A lost or unreadable reference
    is replaced by the WAV saved for the segment, when there is a readable one.
    """
    data = _read_reference(audio_url)
    state = classify_wav(data) if data is not None else "missing"
    if state != "missing":
        return audio_url, state

    saved = find_segment_audio(original_filename, job_id, index)
    if saved and saved != audio_url:
        data = _read_reference(saved)
        saved_state = classify_wav(data) if data is not None else "missing"
        if saved_state != "missing":
            return saved, saved_state
    return audio_url, "missing"
