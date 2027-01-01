from dataclasses import dataclass
from typing import List, Optional, Literal
from pydantic import BaseModel, Field


class InlineTag(BaseModel):
    token: str
    label: str
    description: str


class ModelCapabilities(BaseModel):
    """
    Data-driven description of a model's capabilities and operational requirements.
    Eliminates the need for substring checks on model names across the codebase.
    """
    provider_id: str = Field(..., description="TTS provider ID, e.g. 'qwen', 'vibevoice', 'omnivoice'")
    model_id: str = Field(..., description="Unique canonical model identifier")
    display_name: str = Field(..., description="Human-readable label for UI and logs")
    supports_voice_clone: bool = Field(default=False, description="Whether zero-shot voice cloning is supported")
    supports_voice_design: bool = Field(default=False, description="Whether voice description/design is supported")
    supports_emotion_tags: bool = Field(default=False, description="Whether inline emotion and style tags are supported")
    supports_follow_accent: bool = Field(default=False, description="Whether the reference transcript is optional and, when used, makes the output follow the accent of the reference")
    direction_mode: Literal["none", "tags", "instruct"] = Field(default="none", description="How an emotion and a style can be requested: inline tags, a text instruction, or not at all")
    supports_duration_control: bool = Field(default=False, description="Whether the output duration can be requested at generation time")
    inline_tags: List[InlineTag] = Field(default_factory=list, description="Supported inline non-verbal controls")
    inline_tag_guidance: Optional[str] = None
    supports_batch: bool = Field(default=False, description="Whether native batch inference is supported")
    supports_native_dialogue: bool = Field(default=False, description="Whether multi-speaker dialogue can be generated natively in one shot")
    max_speakers: int = Field(default=1, description="Maximum number of distinct speakers supported in a single generation")
    requires_reference_audio: bool = Field(default=False, description="Whether a reference audio clip is mandatory for synthesis")
    requires_reference_transcript: bool = Field(default=False, description="Whether a text transcript of the reference audio is required")
    supported_languages: List[str] = Field(default_factory=list, description="List of supported language codes or names")
    sample_rate: int = Field(default=24000, description="Output sample rate in Hz (e.g. 24000)")
    execution: Literal["local_in_process", "local_worker"] = Field(
        default="local_in_process",
        description="Runtime execution model: in-process PyTorch or isolated local worker process"
    )
    upstream_repo: Optional[str] = Field(default=None, description="HuggingFace hub repository identifier")
    pinned_revision: Optional[str] = Field(default=None, description="Pinned commit SHA for deterministic offline verification")
    essential_files: List[str] = Field(default_factory=lambda: ["config.json"], description="Files required for valid installation")
    folder_name: Optional[str] = Field(default=None, description="Local folder name under data/ (defaults to display folder name)")
    destination_folder: str = Field(default="model", description="Destination directory under data/ ('model' or 'model-translation')")
    disk_size_gb: float = Field(default=0.0, description="Approximate disk size in GB when installed")
    vram_cost_gb: float = Field(default=1.5, description="Estimated VRAM cost per segment in GB")
    vram_peak_multiplier: float = Field(default=2.0, description="Overhead factor during model.generate()")
    max_batch_size: int = Field(default=8, description="Hard cap on batch size")
    description: Optional[str] = Field(default=None, description="Short human-readable description")


@dataclass
class DialogueTurn:
    """
    Typed container for a single line in a multi-turn dialogue.
    Prepares the contract for future native-dialogue providers without requiring it today.
    """
    speaker: str
    text: str
    voice_id: Optional[str] = None
    reference_audio_path: Optional[str] = None
    language: Optional[str] = None


# ==============================================================================
# Domain Exceptions
# ==============================================================================

class TTSError(Exception):
    """Base exception for all TTS-related domain errors."""
    pass


class ModelNotFoundError(TTSError):
    """Raised when a requested model ID or alias cannot be resolved."""
    pass


class ProviderNotFoundError(TTSError):
    """Raised when no provider factory is registered for a provider ID."""
    pass


class VoiceNotFoundError(TTSError):
    """Raised when a specified voice ID or reference audio file does not exist."""
    pass


class TranscriptRequiredError(TTSError):
    """Raised when a reference transcript (.txt) is required but missing or empty."""
    pass


class OutOfMemoryError(TTSError):
    """Raised when GPU or system memory is exhausted during synthesis."""
    pass


class SynthesisCancelledError(TTSError):
    """Raised when an ongoing synthesis job has been cancelled by the user."""
    pass


class InvalidAudioOutputError(TTSError):
    """Raised when synthesis completes but produces empty, corrupted, or invalid audio bytes."""
    pass
