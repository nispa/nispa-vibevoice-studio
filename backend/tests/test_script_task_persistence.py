"""Script Mode stores every generated line and the parameters used for it."""
import asyncio
import json
from unittest.mock import patch

import pytest

from api.routers import tasks
from core import audio_storage
from db import database


@pytest.fixture
def storage(tmp_path, monkeypatch):
    monkeypatch.setattr(database, "DB_PATH", tmp_path / "jobs.db")
    monkeypatch.setattr(audio_storage, "AUDIO_RENDERING_ROOT", tmp_path / "audio")
    database.init_db()
    return tmp_path


def _run(batch, single):
    captured = {}

    def submit(fn):
        captured["fn"] = fn
        return "t"

    async def go():
        res = await tasks.create_generation_task(
            script_file=None, script_text="Ann: Hello\nBob: Bye",
            speaker_voice_map=json.dumps({"Ann": "uk-ann", "Bob": "uk-bob"}),
            model_name="omnivoice-0.2", voice_description="calm", language="English",
            speed='{"mode": "wpm", "wpm": 150}', follow_accent=False)
        updates = []
        async for u in captured["fn"]("t"):
            if u["message"] == "Finalizing audio file...":
                break  # the final export writes to the real outputs folder
            updates.append(u)
        return res["job_id"], updates

    with patch.object(tasks.queue_manager, "submit_task", side_effect=submit), \
         patch.object(tasks.queue_manager, "get_task", return_value={}), \
         patch.object(tasks.queue_manager, "update_task"), \
         patch.object(tasks.tts_engine, "synthesize_batch", side_effect=batch), \
         patch.object(tasks.tts_engine, "synthesize", side_effect=single):
        return asyncio.run(go())


def test_lines_are_saved_with_voice_model_language_and_description(storage):
    job_id, updates = _run(lambda texts, *a, **k: [t.encode() for t in texts], None)
    job = database.get_job(job_id)
    assert [(s.voice_id, s.model_name, s.language, s.voice_description) for s in job.modified_segments] == [
        ("uk-ann", "omnivoice-0.2", "English", "calm"), ("uk-bob", "omnivoice-0.2", "English", "calm")]
    assert json.loads(job.notes)["voice_description"] == "calm"
    assert job.speed.wpm == 150
    assert job.follow_accent is False

    folder = storage / "audio" / audio_storage.get_job_folder(job.original_filename, job_id)
    assert (folder / "1.wav").read_bytes() == b"Hello"
    assert (folder / "2.wav").read_bytes() == b"Bye"
    sent = [u["segment_audio_path"] for u in updates if "segment_index" in u]
    assert sent == [s.audioUrl for s in job.modified_segments]
    assert all(sent)


def test_failed_line_is_left_without_audio(storage):
    def single(text, *a, **k):
        if text == "Bye":
            raise RuntimeError("boom")
        return text.encode()

    def batch(*a, **k):
        raise RuntimeError("batch failed")

    job_id, _ = _run(batch, single)
    first, second = database.get_job(job_id).modified_segments
    assert first.audioUrl and second.audioUrl is None
