"""
Acting direction of a segment: at most one emotion and one style.

It is stored apart from the text, so it never reaches subtitles or translations,
and is turned into the syntax of the model only when the audio is generated.
"""
import re
from typing import Callable, List, Optional, Sequence, Tuple

from pydantic import BaseModel, field_validator

from core.tts.catalog import resolve_model_capabilities

EMOTIONS = (
    "elation", "amusement", "enthusiasm", "determination", "pride", "contentment", "affection",
    "relief", "contemplation", "confusion", "surprise", "awe", "longing", "arousal", "anger",
    "fear", "disgust", "bitterness", "sadness", "shame", "helplessness",
)
STYLES = ("whispering", "shouting", "singing")


class Direction(BaseModel):
    """
    How a segment should be performed.

    Attributes:
        emotion (Optional[str]): One of EMOTIONS.
        style (Optional[str]): One of STYLES.
    """
    emotion: Optional[str] = None
    style: Optional[str] = None

    @field_validator("emotion")
    @classmethod
    def _known_emotion(cls, value):
        if value is not None and value not in EMOTIONS:
            raise ValueError(f"unknown emotion '{value}'")
        return value

    @field_validator("style")
    @classmethod
    def _known_style(cls, value):
        if value is not None and value not in STYLES:
            raise ValueError(f"unknown style '{value}'")
        return value


def apply_direction(text: str, direction: Optional[Direction], model_name: str,
                    voice_description: Optional[str]) -> Tuple[str, Optional[str]]:
    """
    Returns the text and the voice description to send to the model.
    Models that do not understand directions receive both unchanged.
    """
    if direction is None or not (direction.emotion or direction.style):
        return text, voice_description
    mode = resolve_model_capabilities(model_name).direction_mode

    if mode == "tags":
        tags = ""
        for category, value in (("emotion", direction.emotion), ("style", direction.style)):
            if value:
                # The setting replaces tags of the same kind written in the text.
                text = re.sub(rf"<\|{category}:[^|>]*\|>\s*", "", text)
                tags += f"<|{category}:{value}|>"
        return tags + text.lstrip(), voice_description

    if mode == "instruct":
        parts = [f"with {direction.emotion}" if direction.emotion else "", direction.style or ""]
        request = f"Speak {', '.join(p for p in parts if p)}."
        base = (voice_description or "").strip()
        if base and base[-1] not in ".!?":
            base += "."
        return text, f"{base} {request}".strip()

    return text, voice_description


def directed_batch(synthesize: Callable[[List[str], Optional[str]], List[bytes]],
                   texts: Sequence[str], directions: Sequence[Optional[Direction]],
                   model_name: str, voice_description: Optional[str]) -> List[bytes]:
    """
    Generates a batch applying each segment's direction. `synthesize` takes one
    description per call, so consecutive texts sharing it are generated together.
    """
    runs: List[Tuple[Optional[str], List[str]]] = []
    for text, direction in zip(texts, directions):
        text, description = apply_direction(text, direction, model_name, voice_description)
        if runs and runs[-1][0] == description:
            runs[-1][1].append(text)
        else:
            runs.append((description, [text]))
    return [wav for description, group in runs for wav in synthesize(group, description)]
