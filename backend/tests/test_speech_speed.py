"""Speech speed: word count, tempo planning, rendering and the API around it."""
import io
import json
from unittest.mock import patch

import numpy as np
import pytest
import soundfile as sf
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError

from api.routers import generation, jobs
from core import audio_storage
from core.audio_check import AudioInfo
from core.speech_speed import (
    SpeechSpeed, apply_speed, change_tempo, count_words, plan_timing, target_duration_sec,
)
from db import database
from db.models import JobCreate, JobUpdate, SubtitleSegmentData

TEN = "one two three four five six seven eight nine ten"
WPM = lambda n: SpeechSpeed(mode="wpm", wpm=n)
FIT = SpeechSpeed(mode="fit")
NATURAL = SpeechSpeed()


def _wav(seconds, freq=220, rate=24000):
    t = np.arange(int(rate * seconds)) / rate
    buf = io.BytesIO()
    sf.write(buf, 0.3 * np.sin(2 * np.pi * freq * t), rate, format="WAV")
    return buf.getvalue()


def _seconds(wav):
    data, rate = sf.read(io.BytesIO(wav))
    return len(data) / rate


@pytest.mark.parametrize("text,words", [
    (TEN, 10), ("", 0), ("...", 0), ("l'uomo è qui", 3), ("It costs 1,250.50 pounds", 4),
    ("<|emotion:anger|>Get out!", 2), ("[laughter] You got me [sigh]", 3), ("play the [B EY1 S]", 3), ("你好", 2),
])
def test_count_words(text, words):
    assert count_words(text) == words


@pytest.mark.parametrize("general,own,slot,factor,limited", [
    (None, None, 0, 1.0, False),
    (WPM(150), None, 0, 1.25, False),       # 10 words in 5 s are 120 wpm
    (WPM(150), NATURAL, 0, 1.0, False),     # the segment overrides the general setting
    (WPM(150), WPM(96), 0, 0.8, False),
    (WPM(300), None, 0, 1.6, True),
    (FIT, None, 4000, 1.25, False),
    (FIT, None, 9000, 1.0, False),          # audio that fits is not slowed down
    (FIT, None, 0, 1.0, False),             # scripts have no subtitle time
    (None, FIT, 1000, 1.6, True),
])
def test_plan_timing(general, own, slot, factor, limited):
    plan = plan_timing(1, TEN, slot, AudioInfo("ok", 5.0, 5.0), general, own)
    assert (plan.factor, plan.limited, plan.natural_wpm) == (factor, limited, 120)
    assert plan.wpm == round(120 * factor)
    assert plan.duration_ms == round(5000 / factor)


def test_general_wpm_skips_one_word_lines_but_their_own_setting_applies():
    info = AudioInfo("ok", 0.5, 0.5)
    assert plan_timing(1, "No.", 0, info, WPM(150), None).factor == 1.0
    assert plan_timing(1, "No.", 0, info, None, WPM(150)).factor == 1.25


def test_silent_audio_is_never_stretched():
    assert plan_timing(1, TEN, 1000, AudioInfo("silent", 5.0), FIT, None).factor == 1.0


def test_change_tempo_keeps_pitch():
    out = change_tempo(_wav(2), 1.25)
    data, rate = sf.read(io.BytesIO(out))
    assert len(data) / rate == pytest.approx(1.6, abs=0.06)
    peak = np.argmax(np.abs(np.fft.rfft(data))) * rate / len(data)
    assert peak == pytest.approx(220, abs=5)


def test_natural_speed_returns_the_same_bytes():
    assert apply_speed(b"untouched", TEN, 0, None, None) == b"untouched"


def test_target_duration():
    assert target_duration_sec(TEN, WPM(120), None) == 5.0
    assert target_duration_sec(TEN, WPM(120), NATURAL) is None
    assert target_duration_sec(TEN, FIT, None) is None


@pytest.mark.parametrize("kwargs", [{"mode": "wpm"}, {"mode": "wpm", "wpm": 10}, {"mode": "warp"}])
def test_invalid_settings_are_rejected(kwargs):
    with pytest.raises(ValidationError):
        SpeechSpeed(**kwargs)


@pytest.fixture
def client():
    app = FastAPI()
    app.include_router(jobs.router)
    app.include_router(generation.router)
    return TestClient(app)


def _job(speed=None, own=None):
    segs = [SubtitleSegmentData(index=1, start_ms=0, end_ms=4000, text=TEN, speed=own)]
    job = database.create_job(JobCreate(
        original_filename="a.srt", subtitle_segments=segs, modified_segments=segs,
        voice_id="v", voice_name="V", model_name="m", speed=speed))
    path = audio_storage.save_segment_audio("a.srt", job.id, 1, _wav(5))
    segs[0].audioUrl = path
    return database.update_job(job.id, JobUpdate(modified_segments=segs))


def test_settings_survive_the_database_and_change_the_final_file(client):
    job = _job()
    assert job.speed is None
    url = f"/api/jobs/{job.id}"
    wav_url = f"{url}/finalize?output_format=wav"

    # The real loader reads from the repository root, tests store elsewhere.
    with patch.object(jobs, "load_segment_audio", return_value=_wav(5)):
        assert _seconds(client.post(wav_url).content) == pytest.approx(5, abs=0.05)
        assert client.put(url, json={"speed": {"mode": "fit"}}).json()["speed"]["mode"] == "fit"
        assert _seconds(client.post(wav_url).content) == pytest.approx(4, abs=0.1)

        timing = client.post(f"{url}/relink-audio").json()["timings"][0]
        assert (timing["natural_wpm"], timing["wpm"], timing["factor"]) == (120, 150, 1.25)

        segment = json.loads(job.modified_segments[0].model_dump_json())
        segment["speed"] = {"mode": "natural"}
        client.put(url, json={"modified_segments": [segment]})
        assert database.get_job(job.id).speed.mode == "fit"
        assert _seconds(client.post(wav_url).content) == pytest.approx(5, abs=0.05)
    assert client.put(url, json={"speed": {"mode": "wpm"}}).status_code == 422


def test_regeneration_asks_for_the_target_duration(client):
    job = _job(speed=WPM(120))
    form = {"text": TEN, "voice_id": "v", "model_name": "omnivoice-0.2", "job_id": job.id,
            "segment_index": 1, "original_filename": "a.srt"}
    with patch.object(generation.tts_engine, "synthesize", return_value=_wav(1)) as synth:
        assert client.post("/api/generate-segment", data=form).status_code == 200
    assert synth.call_args.kwargs["duration_sec"] == 5.0


@pytest.mark.parametrize("model,expected", [("omnivoice-0.2", {"duration_sec": 5.0}), ("higgs-audio-v3-4b", {})])
def test_duration_reaches_only_models_that_support_it(model, expected):
    from core.tts.catalog import resolve_model_capabilities
    from core.tts_provider import MultiModelProvider
    engine = MultiModelProvider()
    with patch.object(engine, "_resolve_provider") as resolve:
        provider = resolve.return_value = (resolve.provider, resolve_model_capabilities(model))
        engine.synthesize("hi", model, duration_sec=5.0)
        assert provider[0].synthesize.call_args.kwargs == expected
