"""Subtitle tasks report the audio path of every segment and apply its direction."""
import asyncio
from types import SimpleNamespace
from unittest.mock import patch

from api.routers import tasks
from db.models import SubtitleSegmentData


def test_progress_updates_include_segment_audio_path():
    existing = "data/audio-rendering/a_5/1.wav"
    job = SimpleNamespace(original_filename="a.srt", speed=None, modified_segments=[
        SubtitleSegmentData(index=1, start_ms=0, end_ms=1, text="old", audioUrl=existing),
        SubtitleSegmentData(index=2, start_ms=1, end_ms=2, text="new", direction={"emotion": "anger"}),
    ])
    captured = {}

    def submit(fn):
        captured["fn"] = fn
        return "t"

    async def run():
        await tasks.create_subtitle_task(
            subtitle_file=None, voice_id="v", model_name="higgs-audio-v3-4b", group_by_punctuation=False,
            subtitle_segments=None, output_format="wav", voice_description=None, language="English", job_id=5,
            follow_accent=False)
        # Stop before the final export, which writes to the real outputs folder.
        updates = []
        async for u in captured["fn"]("t"):
            if u["message"] == "Finalizing audio file...":
                break
            updates.append(u)
        return updates

    with patch.object(tasks.queue_manager, "submit_task", side_effect=submit), \
         patch.object(tasks.queue_manager, "get_task", return_value={}), \
         patch.object(tasks.queue_manager, "update_task"), \
         patch.object(tasks.gpu_manager, "get_devices", return_value=[]), \
         patch.object(tasks, "get_job", return_value=job), \
         patch.object(tasks, "update_job") as update_job, \
         patch.object(tasks, "load_segment_audio", return_value=b"old"), \
         patch.object(tasks, "save_segment_audio", return_value="data/audio-rendering/a_5/2.wav"), \
         patch.object(tasks.tts_engine, "synthesize_batch", side_effect=lambda texts, *a, **k: [b"new"] * len(texts)) as synth:
        updates = asyncio.run(run())

    paths = {u["segment_index"]: u["segment_audio_path"] for u in updates if "segment_index" in u}
    assert paths == {1: existing, 2: "data/audio-rendering/a_5/2.wav"}
    # The tag reaches the model, not the stored text.
    assert synth.call_args.args[0] == ["<|emotion:anger|>new"]
    assert synth.call_args.kwargs == {"follow_accent": False}
    saved = update_job.call_args[0][1].modified_segments
    assert [s.audioUrl for s in saved] == list(paths.values())
    assert saved[1].text == "new"
