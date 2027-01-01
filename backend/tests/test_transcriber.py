"""Voice transcription endpoint, file installation and the optional real engine."""
import io
from dataclasses import replace
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.routers import voices
from core import transcriber


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(voices, "VOICES_DIR", tmp_path)
    for name in ("uk-ann_woman", "en-mislabelled", "xx-bob"):
        (tmp_path / f"{name}.wav").write_bytes(b"wav")
    app = FastAPI()
    app.include_router(voices.router)
    return TestClient(app)


def test_transcript_is_returned_but_not_saved(client, tmp_path):
    with patch.object(voices, "transcribe", return_value="Hello.") as run:
        body = client.post("/api/voices/uk-ann_woman/transcribe").json()
    assert body == {"text": "Hello.", "language": "en", "matches_voice": True}
    assert run.call_args.args[1] == "uk"
    assert not list(tmp_path.glob("*.txt"))


def test_wrongly_labelled_voice_is_recognized_in_the_other_language(client):
    with patch.object(voices, "transcribe", side_effect=lambda path, lang: "Ciao." if lang == "it" else ""):
        body = client.post("/api/voices/en-mislabelled/transcribe").json()
    assert body == {"text": "Ciao.", "language": "it", "matches_voice": False}


@pytest.mark.parametrize("outcome,status", [
    (transcriber.TranscriberNotInstalledError("x"), 503), (transcriber.TranscriberError("x"), 500), (lambda *a: "", 422),
])
def test_failures_are_explained(client, outcome, status):
    with patch.object(voices, "transcribe", side_effect=outcome):
        res = client.post("/api/voices/uk-ann_woman/transcribe")
    assert res.status_code == status and res.json()["detail"]


def test_unknown_voice_and_language(client):
    assert client.post("/api/voices/en-none/transcribe").status_code == 404
    assert client.post("/api/voices/xx-bob/transcribe").status_code == 400


def test_british_prefix_is_not_ukrainian():
    assert transcriber.LANGUAGES["uk"][0] == "en"


def test_install_rejects_a_file_with_the_wrong_checksum(tmp_path, monkeypatch):
    monkeypatch.setattr(transcriber, "TRANSCRIBER_DIR", tmp_path)
    monkeypatch.setattr(transcriber, "FILES", (replace(transcriber.VAD, sha256="0" * 64),))
    with patch.object(transcriber.urllib.request, "urlopen", return_value=io.BytesIO(b"tampered")):
        with pytest.raises(transcriber.TranscriberError):
            transcriber.install_transcriber()
    assert not list(tmp_path.iterdir())


@pytest.mark.skipif(not transcriber.is_transcriber_installed(), reason="TinyASR is not installed")
def test_real_engine_finds_no_words_in_silence(tmp_path):
    import numpy as np
    import soundfile as sf
    sf.write(tmp_path / "s.wav", np.zeros(24000 * 2, dtype="float32"), 24000)
    assert transcriber.transcribe(tmp_path / "s.wav", "en") == ""
