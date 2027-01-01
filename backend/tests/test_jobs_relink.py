"""POST /api/jobs/{id}/relink-audio checks segment audio and re-attaches saved WAVs."""
import base64
import io

import numpy as np
import pytest
import soundfile as sf
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.routers import jobs as jobs_router
from core import audio_storage
from core.audio_check import analyze_wav
from db import database
from db.models import JobCreate, SubtitleSegmentData


def _wav(amplitude=0.3, seconds=0.5):
    t = np.arange(int(24000 * seconds)) / 24000
    buf = io.BytesIO()
    sf.write(buf, amplitude * np.sin(2 * np.pi * 220 * t), 24000, format="WAV")
    return buf.getvalue()


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(database, "DB_PATH", tmp_path / "jobs.db")
    monkeypatch.setattr(audio_storage, "AUDIO_RENDERING_ROOT", tmp_path / "audio")
    database.init_db()
    app = FastAPI()
    app.include_router(jobs_router.router)
    return TestClient(app)


def _create(urls):
    segs = [SubtitleSegmentData(index=i, start_ms=i, end_ms=i + 1, text="t", audioUrl=u)
            for i, u in enumerate(urls, 1)]
    return database.create_job(JobCreate(
        original_filename="My film.srt", subtitle_segments=segs, modified_segments=segs,
        voice_id="v", voice_name="V", model_name="m"))


def test_relinks_lost_segments_and_reports_missing_and_silent(client, tmp_path):
    data_url = "data:audio/wav;base64," + base64.b64encode(_wav()).decode()
    urls = [
        None,                                       # 1 lost, saved on disk
        "data/audio-rendering/custom/2.wav",        # 2 valid elsewhere: untouched
        "http://localhost/audio-files/x/3.wav",     # 3 unusable reference, silent on disk
        None,                                       # 4 header-only file
        None,                                       # 5 nothing on disk
        data_url,                                   # 6 embedded: untouched
        "data/audio-rendering/gone/7.wav",          # 7 file deleted, saved on disk
    ]
    job = _create(urls)
    folder = tmp_path / "audio" / f"My-film_{job.id}"
    folder.mkdir(parents=True)
    for i in (1, 2, 6, 7):
        (folder / f"{i}.wav").write_bytes(_wav())
    (folder / "3.wav").write_bytes(_wav(0))
    (folder / "4.wav").write_bytes(_wav(seconds=0))
    (tmp_path / "audio" / "custom").mkdir()
    (tmp_path / "audio" / "custom" / "2.wav").write_bytes(_wav())

    body = client.post(f"/api/jobs/{job.id}/relink-audio").json()

    assert body["relinked"] == [1, 3, 7]
    assert body["missing"] == [4, 5]
    assert body["silent"] == [3]
    base = f"data/audio-rendering/My-film_{job.id}"
    expected = [f"{base}/1.wav", urls[1], f"{base}/3.wav", None, None, data_url, f"{base}/7.wav"]
    assert [s["audioUrl"] for s in body["job"]["modified_segments"]] == expected
    assert [s.audioUrl for s in database.get_job(job.id).modified_segments] == expected

    again = client.post(f"/api/jobs/{job.id}/relink-audio").json()
    assert (again["relinked"], again["missing"], again["silent"]) == ([], [4, 5], [3])


def test_reference_outside_audio_folder_is_not_read(client, tmp_path):
    (tmp_path / "audio").mkdir()
    (tmp_path / "secret.wav").write_bytes(_wav())
    job = _create(["data/audio-rendering/../secret.wav"])
    assert client.post(f"/api/jobs/{job.id}/relink-audio").json()["missing"] == [1]


def test_unknown_job_returns_404(client):
    assert client.post("/api/jobs/999/relink-audio").status_code == 404


@pytest.mark.parametrize("data,state", [
    (_wav(), "ok"), (_wav(0.02), "ok"), (_wav(0), "silent"), (_wav(0.0005), "silent"),
    (_wav(seconds=0), "missing"), (b"not a wav", "missing"),
], ids=["speech", "quiet-speech", "zeros", "noise-floor", "empty", "corrupt"])
def test_analyze_wav(data, state):
    assert analyze_wav(data).state == state
