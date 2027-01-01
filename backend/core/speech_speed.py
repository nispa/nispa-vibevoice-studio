"""
Speech speed of job segments: natural, words per minute, or fitted to the subtitle.

Saved WAVs are never modified. The tempo is applied when the final file is built,
and the UI applies the same factor while playing, so a setting can always be undone.
"""
import io
import re
import subprocess
from typing import Literal, Optional

import numpy as np
import soundfile as sf
from pydantic import BaseModel, Field, model_validator
from pydub import AudioSegment

from core.audio_check import AudioInfo, analyze_wav

# Beyond these factors stretched speech is no longer usable.
MIN_FACTOR = 0.6
MAX_FACTOR = 1.6
# The rate of one or two words says nothing about how fast a voice speaks.
MIN_WORDS_FOR_GENERAL_WPM = 3
# Changes below 1% are inaudible and not worth reprocessing the audio.
NEUTRAL_RANGE = 0.01

_CONTROL_TAG = re.compile(r"<\|[^|>]*\|>|\[[a-z][a-z-]*\]")
_PHONEMES = re.compile(r"\[[A-Z0-9 ]+\]")
# Languages written without spaces: each character counts as a word.
_CJK = re.compile(r"[\u3040-\u30ff\u3400-\u9fff]")
_WORD = re.compile(r"[^\W_]+(?:['’.,:-][^\W_]+)*")


class SpeechSpeed(BaseModel):
    """
    Speed setting of a job or of one segment.

    Attributes:
        mode: 'natural' keeps the generated speed, 'wpm' targets a rate,
            'fit' speeds up only the audio that exceeds its subtitle.
        wpm (Optional[int]): Target words per minute, required by 'wpm'.
    """
    mode: Literal["natural", "wpm", "fit"] = "natural"
    wpm: Optional[int] = Field(default=None, ge=60, le=300)

    @model_validator(mode="after")
    def _wpm_is_set(self):
        if self.mode == "wpm" and self.wpm is None:
            raise ValueError("wpm is required when mode is 'wpm'")
        return self


class SegmentTiming(BaseModel):
    """
    Measured and adjusted timing of a segment.

    Attributes:
        index (int): Segment index.
        natural_wpm (Optional[int]): Rate of the generated audio.
        wpm (Optional[int]): Rate after the speed setting is applied.
        factor (float): Tempo factor; above 1 is faster.
        duration_ms (int): Duration after the speed setting is applied.
        limited (bool): True when the target needs more than the allowed factor.
    """
    index: int
    natural_wpm: Optional[int] = None
    wpm: Optional[int] = None
    factor: float = 1.0
    duration_ms: int = 0
    limited: bool = False


def count_words(text: str) -> int:
    """Spoken words of a text, ignoring control and non-verbal tags."""
    text = _PHONEMES.sub(" word ", _CONTROL_TAG.sub(" ", text))
    cjk = len(_CJK.findall(text))
    return cjk + len(_WORD.findall(_CJK.sub(" ", text)))


def effective_speed(text: str, general: Optional[SpeechSpeed], own: Optional[SpeechSpeed]) -> SpeechSpeed:
    """The segment's own setting if any, otherwise the general one."""
    if own is not None:
        return own
    if general is None or (general.mode == "wpm" and count_words(text) < MIN_WORDS_FOR_GENERAL_WPM):
        return SpeechSpeed()
    return general


def plan_timing(index: int, text: str, slot_ms: int, info: AudioInfo,
                general: Optional[SpeechSpeed], own: Optional[SpeechSpeed]) -> SegmentTiming:
    """Computes the tempo factor a segment needs."""
    speed = effective_speed(text, general, own)
    words = count_words(text)
    audible = info.state == "ok"
    natural = words / (info.speech_sec / 60) if audible and words else None

    wanted = 1.0
    if speed.mode == "wpm" and natural:
        wanted = speed.wpm / natural
    elif speed.mode == "fit" and audible and slot_ms > 0:
        wanted = max(1.0, info.duration_sec * 1000 / slot_ms)

    factor = min(MAX_FACTOR, max(MIN_FACTOR, wanted))
    if abs(factor - 1) < NEUTRAL_RANGE:
        factor = 1.0
    return SegmentTiming(
        index=index,
        natural_wpm=round(natural) if natural else None,
        wpm=round(natural * factor) if natural else None,
        factor=round(factor, 4),
        duration_ms=round(info.duration_sec * 1000 / factor),
        limited=not MIN_FACTOR <= wanted <= MAX_FACTOR,
    )


def target_duration_sec(text: str, general: Optional[SpeechSpeed], own: Optional[SpeechSpeed]) -> Optional[float]:
    """Duration to request from models that can generate at a given length."""
    speed = effective_speed(text, general, own)
    words = count_words(text)
    return words / speed.wpm * 60 if speed.mode == "wpm" and words else None


def change_tempo(wav: bytes, factor: float) -> bytes:
    """Changes the tempo of a WAV without altering its pitch."""
    samples, rate = sf.read(io.BytesIO(wav), dtype="int16", always_2d=True)
    channels = samples.shape[1]
    pcm = ["-f", "s16le", "-ar", str(rate), "-ac", str(channels)]
    result = subprocess.run(
        [AudioSegment.converter, "-v", "error", *pcm, "-i", "pipe:0", "-filter:a", f"atempo={factor}", *pcm, "pipe:1"],
        input=samples.tobytes(), capture_output=True, timeout=120,
    )
    if result.returncode != 0 or not result.stdout:
        raise RuntimeError(f"Could not change the speech speed: {result.stderr.decode(errors='replace').strip()}")
    out = io.BytesIO()
    sf.write(out, np.frombuffer(result.stdout, dtype="int16").reshape(-1, channels), rate, format="WAV", subtype="PCM_16")
    return out.getvalue()


def apply_speed(wav: bytes, text: str, slot_ms: int,
                general: Optional[SpeechSpeed], own: Optional[SpeechSpeed]) -> bytes:
    """Returns the segment's audio at its configured speed."""
    if effective_speed(text, general, own).mode == "natural":
        return wav
    factor = plan_timing(0, text, slot_ms, analyze_wav(wav), general, own).factor
    return wav if factor == 1.0 else change_tempo(wav, factor)


def apply_job_speed(job, audio_by_index: dict[int, bytes]) -> dict[int, bytes]:
    """Applies the saved settings of a job to the audio of its segments."""
    segments = {seg.index: seg for seg in job.modified_segments} if job else {}
    return {
        index: apply_speed(wav, seg.text, seg.end_ms - seg.start_ms, job.speed, seg.speed)
        if (seg := segments.get(index)) else wav
        for index, wav in audio_by_index.items()
    }
