"""
Tests for POST /api/jobs/{id}/finalize, including persist=true which rebuilds
the final voiceover after single segments are regenerated.
"""
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.routers import jobs as jobs_router
from db.models import SubtitleSegmentData


@pytest.fixture
def client():
    app = FastAPI()
    app.include_router(jobs_router.router)
    return TestClient(app)


@pytest.fixture(autouse=True)
def update_status():
    """Keeps these tests away from the real database."""
    with patch.object(jobs_router, "update_job_status") as mock:
        yield mock


def _job(seg_paths, workflow_type="subtitle"):
    segs = [
        SubtitleSegmentData(index=i, start_ms=i * 1000, end_ms=i * 1000 + 900, text=f"line {i}", audioUrl=p)
        for i, p in enumerate(seg_paths)
    ]
    return SimpleNamespace(modified_segments=segs, subtitle_segments=[], workflow_type=workflow_type,
                           status="completed", speed=None)


def test_finalize_persist_writes_current_segments_to_outputs(client, tmp_path, update_status):
    job = _job(["data/audio-rendering/x_7/0.wav", "data/audio-rendering/x_7/1.wav"])
    loaded = []

    def fake_load(path):
        loaded.append(path)
        return b"wav:" + path.encode()

    with patch.object(jobs_router, "get_job", return_value=job), \
         patch.object(jobs_router, "load_segment_audio", side_effect=fake_load), \
         patch.object(jobs_router, "align_subtitles_audio", side_effect=lambda segs, fmt: b"FINAL-" + segs[1][1]), \
         patch("core.config.OUTPUTS_DIR", tmp_path):
        res = client.post("/api/jobs/7/finalize?output_format=mp3&persist=true")

    assert res.status_code == 200
    assert res.json() == {"audio_url": "/outputs/job_7_final.mp3", "format": "mp3"}
    assert loaded == ["data/audio-rendering/x_7/0.wav", "data/audio-rendering/x_7/1.wav"]
    assert (tmp_path / "job_7_final.mp3").read_bytes() == b"FINAL-wav:data/audio-rendering/x_7/1.wav"
    assert not list(tmp_path.glob("*.tmp"))
    update_status.assert_called_once_with(7, "completed", "/outputs/job_7_final.mp3")


def test_finalize_persist_keeps_the_old_file_when_segments_are_missing(client, tmp_path, update_status):
    (tmp_path / "job_7_final.mp3").write_bytes(b"COMPLETE")
    with patch.object(jobs_router, "get_job", return_value=_job([None, "data/audio-rendering/x_7/1.wav"])), \
         patch.object(jobs_router, "load_segment_audio", return_value=b"x"), \
         patch("core.config.OUTPUTS_DIR", tmp_path):
        res = client.post("/api/jobs/7/finalize?persist=true")
    assert res.status_code == 409
    assert "1 of 2 segments" in res.json()["detail"]
    assert (tmp_path / "job_7_final.mp3").read_bytes() == b"COMPLETE"
    update_status.assert_not_called()


def test_finalize_script_job_joins_lines_in_requested_format(client, silent_wav):
    with patch.object(jobs_router, "get_job", return_value=_job(["a", "b"], "script")), \
         patch.object(jobs_router, "load_segment_audio", return_value=silent_wav(500)):
        res = client.post("/api/jobs/7/finalize?output_format=wav")
    assert res.status_code == 200
    assert res.content[:4] == b"RIFF"


def test_finalize_persist_replaces_previous_rebuild(client, tmp_path):
    (tmp_path / "job_7_final.mp3").write_bytes(b"OLD")
    job = _job(["data/audio-rendering/x_7/0.wav"])
    with patch.object(jobs_router, "get_job", return_value=job), \
         patch.object(jobs_router, "load_segment_audio", return_value=b"new"), \
         patch.object(jobs_router, "align_subtitles_audio", return_value=b"NEW"), \
         patch("core.config.OUTPUTS_DIR", tmp_path):
        client.post("/api/jobs/7/finalize?persist=true")
    assert (tmp_path / "job_7_final.mp3").read_bytes() == b"NEW"


def test_finalize_without_persist_still_streams_file(client, tmp_path):
    job = _job(["data/audio-rendering/x_7/0.wav"])
    with patch.object(jobs_router, "get_job", return_value=job), \
         patch.object(jobs_router, "load_segment_audio", return_value=b"x"), \
         patch.object(jobs_router, "align_subtitles_audio", return_value=b"AUDIO"), \
         patch("core.config.OUTPUTS_DIR", tmp_path):
        res = client.post("/api/jobs/7/finalize?output_format=wav")
    assert res.status_code == 200
    assert res.content == b"AUDIO"
    assert res.headers["content-type"] == "audio/wav"
    assert not list(tmp_path.iterdir())


def test_finalize_rejects_unknown_format(client):
    res = client.post("/api/jobs/7/finalize?output_format=../../evil&persist=true")
    assert res.status_code == 422


def test_segment_model_keeps_voice_description_and_accepts_legacy_rows():
    seg = SubtitleSegmentData(index=1, start_ms=0, end_ms=10, text="hi",
                              model_name="qwen3-1.7b-voicedesign", voice_description="calm UK male")
    assert seg.model_dump()["voice_description"] == "calm UK male"
    legacy = SubtitleSegmentData(index=1, start_ms=0, end_ms=10, text="hi")
    assert legacy.voice_description is None
