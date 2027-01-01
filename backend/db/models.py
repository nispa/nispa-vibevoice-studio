from datetime import datetime
from typing import Optional, List
from pydantic import BaseModel

from core.speech_speed import SegmentTiming, SpeechSpeed
from core.tts.direction import Direction

class SubtitleSegmentData(BaseModel):
    """
    Data model for an individual subtitle segment.

    Attributes:
        index (int): Sequence number.
        start_ms (int): Start time in milliseconds.
        end_ms (int): End time in milliseconds.
        text (str): Subtitle text.
        is_translated (Optional[bool]): Whether the segment has been translated. Defaults to False.
        original_text (Optional[str]): The source text if translated. Defaults to None.
        audioUrl (Optional[str]): Base64 encoded audio data or URL.
        audioBase64 (Optional[str]): Raw base64 encoded audio data.
        voice_id (Optional[str]): Specific voice used for this segment.
        model_name (Optional[str]): Specific model used for this segment.
        voice_description (Optional[str]): Voice Design prompt used for this segment, if any.
        language (Optional[str]): Target language of this segment.
        isApproved (Optional[bool]): Whether the user has verified this segment.
        speed (Optional[SpeechSpeed]): Speech speed of this segment; None follows the job.
        direction (Optional[Direction]): Emotion and style requested for this segment.
    """
    index: int
    start_ms: int
    end_ms: int
    text: str
    is_translated: Optional[bool] = False
    original_text: Optional[str] = None
    audioUrl: Optional[str] = None
    voice_id: Optional[str] = None
    model_name: Optional[str] = None
    voice_description: Optional[str] = None
    language: Optional[str] = None
    isApproved: Optional[bool] = False
    speed: Optional[SpeechSpeed] = None
    direction: Optional[Direction] = None
    
    class Config:
        extra = "ignore"

class JobCreate(BaseModel):
    """
    Data model for creating a new voiceover job.

    Attributes:
        original_filename (str): Name of the source subtitle file.
        subtitle_segments (List[SubtitleSegmentData]): Original subtitle segments.
        modified_segments (List[SubtitleSegmentData]): Subtitles after editing or grouping.
        voice_id (str): Reference ID for the TTS voice.
        voice_name (str): Human-readable name of the voice.
        model_name (str): TTS model to use.
        language (Optional[str]): Generation language selected for the job.
        group_by_punctuation (bool): Whether punctuation grouping was applied. Defaults to False.
        notes (Optional[str]): Optional user notes for the job.
    """
    original_filename: str
    subtitle_segments: List[SubtitleSegmentData]
    modified_segments: List[SubtitleSegmentData]
    voice_id: str
    voice_name: str
    model_name: str
    language: Optional[str] = None
    group_by_punctuation: bool = False
    notes: Optional[str] = None
    workflow_type: Optional[str] = "subtitle"
    speed: Optional[SpeechSpeed] = None
    follow_accent: bool = True

class JobUpdate(BaseModel):
    """
    Data model for updating an existing voiceover job.

    Attributes:
        modified_segments (Optional[List[SubtitleSegmentData]]): Updated subtitle segments.
        notes (Optional[str]): Updated user notes.
        language (Optional[str]): Generation language selected for the job.
        voice_id (Optional[str]): Updated voice ID.
        model_name (Optional[str]): Updated model name.
    """
    modified_segments: Optional[List[SubtitleSegmentData]] = None
    notes: Optional[str] = None
    language: Optional[str] = None
    voice_id: Optional[str] = None
    model_name: Optional[str] = None
    workflow_type: Optional[str] = None
    speed: Optional[SpeechSpeed] = None
    follow_accent: Optional[bool] = None

class JobResponse(BaseModel):
    """
    Data model for a voiceover job response from the database.

    Attributes:
        id (int): Unique job ID.
        original_filename (str): Name of the source file.
        subtitle_segments (List[SubtitleSegmentData]): Initial segments.
        modified_segments (List[SubtitleSegmentData]): Final segments used for TTS.
        voice_id (str): Voice identifier.
        voice_name (str): Voice name.
        model_name (str): TTS model name.
        group_by_punctuation (bool): Grouping status.
        notes: Optional[str]): Job notes.
        audio_url (Optional[str]): URL to the generated audio file.
        created_at (str): ISO timestamp of creation.
        updated_at (str): ISO timestamp of last update.
        status (str): Current status ('draft', 'processing', 'completed', 'failed').
        workflow_type (Optional[str]): 'subtitle' or 'script'.
    """
    id: int
    original_filename: str
    subtitle_segments: List[SubtitleSegmentData]
    modified_segments: List[SubtitleSegmentData]
    voice_id: str
    voice_name: str
    model_name: str
    language: Optional[str] = None
    group_by_punctuation: bool
    notes: Optional[str]
    audio_url: Optional[str]
    created_at: str
    updated_at: str
    status: str
    workflow_type: Optional[str] = "subtitle"
    speed: Optional[SpeechSpeed] = None
    follow_accent: bool = True

class JobRelinkResponse(BaseModel):
    """
    Result of re-attaching saved WAV files to a job's segments.

    Attributes:
        job (JobResponse): The job after the relink.
        relinked (List[int]): Indexes of the segments whose audio was re-attached.
        missing (List[int]): Indexes of the segments without readable audio.
        silent (List[int]): Indexes of the segments whose audio has no audible signal.
        timings (List[SegmentTiming]): Speed and duration of the segments that have audio.
    """
    job: JobResponse
    relinked: List[int]
    missing: List[int]
    silent: List[int]
    timings: List[SegmentTiming] = []

class JobLiteResponse(BaseModel):
    """
    Data model for a lightweight job response, excluding large subtitle segments.
    Used for the archive list view to prevent excessive data transfer.
    """
    id: int
    original_filename: str
    voice_id: str
    voice_name: str
    model_name: str
    group_by_punctuation: bool
    notes: Optional[str]
    audio_url: Optional[str]
    created_at: str
    updated_at: str
    status: str
    workflow_type: Optional[str] = "subtitle"
    has_audio: bool = False
    is_translated: bool = False

class JobListResponse(BaseModel):
    """
    Data model for a paginated list of jobs.

    Attributes:
        jobs (List[JobResponse]): The list of job records with full segments.
        total (int): Total number of jobs in the database.
    """
    jobs: List[JobResponse]
    total: int
