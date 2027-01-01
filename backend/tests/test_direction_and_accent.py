"""Emotion and style per segment, and the follow_accent switch."""
from unittest.mock import MagicMock, patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError

from api.routers import generation
from core.parser import parse_script
from core.tts.catalog import list_supported_models
from core.tts.direction import Direction, apply_direction, directed_batch
from core.tts_provider import MultiModelProvider

HIGGS, DESIGN, BASE = "higgs-audio-v3-4b", "qwen3-1.7b-voicedesign", "qwen3-1.7b-base"
ANGRY = Direction(emotion="anger")
BOTH = Direction(emotion="sadness", style="whispering")


@pytest.mark.parametrize("text,direction,model,voice,expected", [
    ("Go.", BOTH, HIGGS, None, ("<|emotion:sadness|><|style:whispering|>Go.", None)),
    # The setting replaces a tag of the same kind and keeps the others.
    ("<|emotion:pride|> Go <|sfx:sigh|>.", ANGRY, HIGGS, None, ("<|emotion:anger|>Go <|sfx:sigh|>.", None)),
    ("Go.", BOTH, DESIGN, "Calm man", ("Go.", "Calm man. Speak with sadness, whispering.")),
    ("Go.", Direction(style="singing"), DESIGN, None, ("Go.", "Speak singing.")),
    ("Go.", ANGRY, BASE, None, ("Go.", None)),
    ("Go.", ANGRY, "omnivoice-0.2", None, ("Go.", None)),
    ("Go.", None, HIGGS, "x", ("Go.", "x")),
    ("Go.", Direction(), HIGGS, "x", ("Go.", "x")),
])
def test_apply_direction(text, direction, model, voice, expected):
    assert apply_direction(text, direction, model, voice) == expected


def test_batch_keeps_order_and_groups_equal_descriptions():
    calls = []

    def synthesize(texts, description):
        calls.append((texts, description))
        return [t.encode() for t in texts]

    out = directed_batch(synthesize, ["a", "b", "c", "d"], [None, None, ANGRY, None], DESIGN, "Calm.")
    assert out == [b"a", b"b", b"c", b"d"]
    assert calls == [(["a", "b"], "Calm."), (["c"], "Calm. Speak with anger."), (["d"], "Calm.")]


@pytest.mark.parametrize("kwargs", [{"emotion": "angry"}, {"style": "anger"}])
def test_unknown_values_are_rejected(kwargs):
    with pytest.raises(ValidationError):
        Direction(**kwargs)


def test_tag_is_not_read_as_a_speaker():
    lines = parse_script("<|emotion:anger|>Get out!\nAnn: <|style:whispering|>Please.\n[Bob]: Hi")
    assert [(l.speaker, l.text) for l in lines] == [
        ("Speaker1", "<|emotion:anger|>Get out!"), ("Ann", "<|style:whispering|>Please."), ("Bob", "Hi")]


@pytest.mark.parametrize("model", [m.model_id for m in list_supported_models() if m.max_speakers])
def test_accent_switch_reaches_only_models_with_an_optional_transcript(model):
    engine = MultiModelProvider()
    _, caps = MagicMock(), next(m for m in list_supported_models() if m.model_id == model)
    provider = MagicMock()
    with patch.object(engine, "_resolve_provider", return_value=(provider, caps)):
        engine.synthesize("hi", model, follow_accent=False)
        engine.synthesize_batch(["hi"], model, follow_accent=False)
    for call in (provider.synthesize, provider.synthesize_batch):
        assert ("follow_accent" in call.call_args.kwargs) == caps.supports_follow_accent
    assert not (caps.supports_follow_accent and caps.requires_reference_transcript)


@pytest.mark.parametrize("follow,ref_text,x_vector", [(True, "ciao", False), (False, None, True)])
def test_qwen_ignores_the_transcript_when_accent_is_off(tmp_path, follow, ref_text, x_vector):
    from core.tts.qwen_provider import Qwen3TTSProvider
    (tmp_path / "it-x.wav").write_bytes(b"wav")
    (tmp_path / "it-x.txt").write_text("ciao", encoding="utf-8")
    provider = Qwen3TTSProvider.__new__(Qwen3TTSProvider)
    provider.voices_dir = str(tmp_path)
    provider.model = MagicMock()
    provider.model.generate_voice_clone.return_value = (["audio"], 24000)
    with patch.object(provider, "_load_model"), patch.object(provider, "_vram_cleanup"), \
         patch.object(provider, "_wav_from_tensor", return_value=b"w"):
        provider.synthesize("Hello", BASE, voice_id="it-x", language="English", follow_accent=follow)
        single = provider.model.generate_voice_clone.call_args.kwargs
        provider.synthesize_batch(["Hello"], BASE, voice_id="it-x", language="English", follow_accent=follow)
        batch = provider.model.generate_voice_clone.call_args.kwargs
        for kwargs in (single, batch):
            assert (kwargs["ref_text"], kwargs["x_vector_only_mode"]) == (ref_text, x_vector)

        # An edited transcript is used without restarting.
        (tmp_path / "it-x.txt").write_text("nuovo", encoding="utf-8")
        provider.synthesize("Hello", BASE, voice_id="it-x", language="English")
        assert provider.model.generate_voice_clone.call_args.kwargs["ref_text"] == "nuovo"


def test_single_segment_endpoint_applies_direction_and_accent():
    app = FastAPI()
    app.include_router(generation.router)
    client = TestClient(app)
    form = {"text": "Go.", "voice_id": "v", "model_name": HIGGS, "follow_accent": "false",
            "direction": '{"emotion": "anger"}'}
    with patch.object(generation.tts_engine, "synthesize", return_value=b"w") as synth:
        assert client.post("/api/generate-segment", data=form).status_code == 200
        assert synth.call_args.args[0] == "<|emotion:anger|>Go."
        assert synth.call_args.kwargs == {"follow_accent": False}
        assert client.post("/api/generate-segment", data={**form, "direction": '{"emotion": "x"}'}).status_code == 400
