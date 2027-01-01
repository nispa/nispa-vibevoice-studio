import os
import io
from typing import Optional, List
from fastapi import APIRouter, File, UploadFile, Form, HTTPException, Body
from fastapi.responses import FileResponse
from pydub import AudioSegment
from core.config import VOICES_DIR, MODELS_DIR

router = APIRouter(prefix="/api")

from core.tts.catalog import resolve_model_capabilities, list_supported_models, is_model_installed, ModelNotFoundError
from core.tts.direction import EMOTIONS, STYLES
from core.transcriber import (
    LANGUAGES, TranscriberError, TranscriberNotInstalledError, UnsupportedLanguageError, transcribe,
)

@router.get("/models")
def list_models(include_all: bool = False):
    """
    Lists available TTS models with data-driven capabilities from the catalog.
    By default returns only models currently installed and verified on disk.
    If include_all=True, returns all catalog models with their installed status.
    """
    models_metadata = []
    for caps in list_supported_models():
        # Skip internal artifacts or non-synthesis entries in general synthesis dropdown
        if caps.provider_id == "translation" or (caps.max_batch_size == 0 and caps.max_speakers == 0):
            continue
        installed = is_model_installed(caps)
        if not installed and not include_all:
            continue
        models_metadata.append({
            "id": caps.model_id,
            "name": caps.display_name,
            "engine": caps.provider_id,
            "supports_voice_design": caps.supports_voice_design,
            "supports_emotion_tags": caps.supports_emotion_tags,
            "supports_follow_accent": caps.supports_follow_accent,
            "emotions": list(EMOTIONS) if caps.direction_mode != "none" else [],
            "styles": list(STYLES) if caps.direction_mode != "none" else [],
            "inline_tags": [tag.model_dump() for tag in caps.inline_tags],
            "inline_tag_guidance": caps.inline_tag_guidance,
            "requires_reference": caps.requires_reference_audio,
            "requires_transcript": caps.requires_reference_transcript,
            "max_speakers": caps.max_speakers,
            "sample_rate": caps.sample_rate,
            "execution": caps.execution,
            "installed": installed,
            "disk_size_gb": caps.disk_size_gb,
            "description": caps.description,
        })

    return {"models": models_metadata}


@router.get("/voices")
def list_voices():
    """
    Lists all available voices in the voices directory.

    Parses voice filenames following the convention: {lang}-{name}_{gender}.wav
    or {lang}-{accent}-{name}_{gender}.wav.

    Returns:
        dict: A dictionary containing a list of voice metadata objects.
    """
    voices = []
    
    if VOICES_DIR.exists():
        for filename in sorted(os.listdir(VOICES_DIR)):
            if filename.endswith('.wav'):
                voice_id = filename[:-4]  # Remove .wav extension
                parts = voice_id.split('-', 1)  # Split by first dash
                
                if len(parts) == 2:
                    lang = parts[0]
                    name_gender = parts[1]  # e.g., "davide_man"
                    
                    # Extract name, accent, and gender from "name_gender"
                    if '_' in name_gender:
                        name_part, gender = name_gender.rsplit('_', 1)
                    else:
                        name_part = name_gender
                        gender = "unknown"
                    # Determine accent if name_part contains '-'
                    if '-' in name_part:
                        accent, name = name_part.split('-', 1)
                    else:
                        accent = ""
                        name = name_part
                    
                    # Check for associated transcription
                    transcription = ""
                    txt_path = VOICES_DIR / f"{voice_id}.txt"
                    if txt_path.exists():
                        with open(txt_path, "r", encoding="utf-8") as f:
                            transcription = f.read()

                    voices.append({
                        "id": voice_id,
                        "filename": filename,
                        "language": lang,
                        "accent": accent,
                        "name": name,
                        "gender": gender,
                        "transcription": transcription
                    })
    
    return {"voices": voices}

@router.delete("/voices/{voice_id}")
def delete_voice(voice_id: str):
    """
    Deletes a voice reference file and its associated transcription.
    """
    safe_voice_id = os.path.basename(voice_id)
    voice_path = VOICES_DIR / f"{safe_voice_id}.wav"
    txt_path = VOICES_DIR / f"{safe_voice_id}.txt"
    
    if not voice_path.exists():
        raise HTTPException(status_code=404, detail="Voice not found")
    
    try:
        os.remove(voice_path)
        if txt_path.exists():
            os.remove(txt_path)
        
        # Invalidate biometric prompt cache for this voice
        from core.tts.prompt_cache import invalidate_voice_cache
        invalidate_voice_cache(safe_voice_id)

        return {"status": "success", "message": f"Voice {voice_id} and its transcription deleted"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to delete voice: {str(e)}")

@router.get("/voices/{voice_id}/audio")
def get_voice_audio(voice_id: str):
    """
    Serves the audio file for a voice reference.
    """
    safe_voice_id = os.path.basename(voice_id)
    voice_path = VOICES_DIR / f"{safe_voice_id}.wav"
    
    if not voice_path.exists():
        raise HTTPException(status_code=404, detail="Voice not found")
    
    return FileResponse(voice_path, media_type="audio/wav")

@router.post("/upload-voice")
async def upload_voice(
    voice_file: UploadFile = File(...),
    voice_id: str = Form(...),
    transcription: Optional[str] = Form(None)
):
    """
    Uploads and processes a new voice reference file.

    Converts the uploaded file (MP3 or WAV) to a standard WAV format 
    compatible with the TTS engine and saves it to the voices directory.

    Args:
        voice_file (UploadFile): The audio file to upload.
        voice_id (str): The desired ID for the voice (must include language prefix).

    Returns:
        dict: Metadata about the saved voice file and its audio specifications.

    Raises:
        HTTPException: If the format is unsupported, the ID is invalid, or processing fails.
    """
    _, ext = os.path.splitext(voice_file.filename)
    if ext.lower() not in ['.mp3', '.wav']:
        raise HTTPException(status_code=400, detail="Only MP3 and WAV files are supported")
    
    if '-' not in voice_id:
        raise HTTPException(status_code=400, detail="voice_id must contain language prefix (e.g., 'en-myvoice')")
    
    # Sanitize voice_id to prevent path traversal
    safe_voice_id = os.path.basename(voice_id)
    
    try:
        file_content = await voice_file.read()
        
        if ext.lower() == '.mp3':
            audio = AudioSegment.from_mp3(io.BytesIO(file_content))
        else:
            audio = AudioSegment.from_wav(io.BytesIO(file_content))
        
        reference_audio = None
        reference_specs = {"sample_rate": 16000, "channels": 1}
        
        if VOICES_DIR.exists():
            for filename in os.listdir(VOICES_DIR):
                if filename.endswith('.wav'):
                    try:
                        reference_audio = AudioSegment.from_wav(VOICES_DIR / filename)
                        reference_specs = {
                            "sample_rate": reference_audio.frame_rate,
                            "channels": reference_audio.channels
                        }
                        break
                    except Exception:
                        continue
        
        if audio.frame_rate != reference_specs["sample_rate"]:
            audio = audio.set_frame_rate(reference_specs["sample_rate"])
        
        if audio.channels != reference_specs["channels"]:
            audio = audio.set_channels(reference_specs["channels"])
        
        output_filename = f"{safe_voice_id}.wav"
        output_path = VOICES_DIR / output_filename
        
        audio.export(output_path, format="wav")
        
        # Save transcription if provided
        if transcription and transcription.strip():
            txt_path = VOICES_DIR / f"{safe_voice_id}.txt"
            with open(txt_path, "w", encoding="utf-8") as f:
                f.write(transcription.strip())
        
        return {
            "status": "success",
            "voice_id": voice_id,
            "filename": output_filename,
            "path": str(output_path),
            "specs": {
                "sample_rate": audio.frame_rate,
                "channels": audio.channels,
                "duration_ms": len(audio)
            }
        }
        
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Error processing voice file: {str(e)}")

@router.post("/voices/{voice_id}/transcription")
def update_voice_transcription(voice_id: str, transcription: str = Body(..., embed=True)):
    """
    Updates the transcription text for an existing voice reference.
    """
    safe_voice_id = os.path.basename(voice_id)
    txt_path = VOICES_DIR / f"{safe_voice_id}.txt"
    
    try:
        with open(txt_path, "w", encoding="utf-8") as f:
            f.write(transcription.strip())
        
        # Invalidate biometric prompt cache because transcript changed
        from core.tts.prompt_cache import invalidate_voice_cache
        invalidate_voice_cache(safe_voice_id)

        return {"status": "success", "message": "Transcription updated"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to update transcription: {str(e)}")


@router.post("/voices/{voice_id}/transcribe")
def transcribe_voice(voice_id: str):
    """
    Transcribes a voice locally and returns the text for the user to check.
    Nothing is saved: the text becomes the transcription only when confirmed.

    Returns:
        dict: The text and the language it was recognized in. When nothing is
            recognized in the language of the voice, English and Italian are tried.
    """
    safe_voice_id = os.path.basename(voice_id)
    voice_path = VOICES_DIR / f"{safe_voice_id}.wav"
    if not voice_path.exists():
        raise HTTPException(status_code=404, detail="Voice not found")

    declared = safe_voice_id.split("-", 1)[0].lower()
    try:
        text = transcribe(voice_path, declared)
        language = LANGUAGES[declared][0]
        for other in ("en", "it"):
            if text:
                break
            if other != language:
                text = transcribe(voice_path, other)
                language = other
    except TranscriberNotInstalledError as e:
        raise HTTPException(status_code=503, detail=str(e))
    except UnsupportedLanguageError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except TranscriberError as e:
        raise HTTPException(status_code=500, detail=str(e))
    if not text:
        raise HTTPException(status_code=422, detail="No speech was recognized in this recording.")
    return {"text": text, "language": language, "matches_voice": language == LANGUAGES[declared][0]}


@router.delete("/voices/cache/omnivoice")
def clear_omnivoice_cache():
    """
    Clears all cached biometric voice clone prompts for OmniVoice.
    """
    from core.tts.prompt_cache import clear_all_omnivoice_prompts
    removed = clear_all_omnivoice_prompts()
    return {"status": "success", "removed_prompts": removed}

@router.post("/voices/{voice_id}/reprocess")
async def reprocess_voice(voice_id: str):
    """
    Applies noise reduction and normalization to a voice reference file, 
    saving it as a new 'processed' version.
    """
    safe_voice_id = os.path.basename(voice_id)
    voice_path = VOICES_DIR / f"{safe_voice_id}.wav"
    
    if not voice_path.exists():
        raise HTTPException(status_code=404, detail="Voice not found")
    
    try:
        # Load audio
        audio = AudioSegment.from_wav(voice_path)
        
        # Basic Noise Reduction logic
        import numpy as np
        from scipy.signal import butter, lfilter
        
        samples = np.array(audio.get_array_of_samples()).astype(np.float32)
        
        def butter_bandpass(lowcut, highcut, fs, order=5):
            nyq = 0.5 * fs
            low = lowcut / nyq
            high = highcut / nyq
            b, a = butter(order, [low, high], btype='band')
            return b, a

        fs = audio.frame_rate
        b, a = butter_bandpass(80, min(8000, fs/2 - 1), fs, order=5)
        processed_samples = lfilter(b, a, samples)
        
        max_val = np.max(np.abs(processed_samples))
        if max_val > 0:
            processed_samples = processed_samples / max_val * 32767.0
            
        processed_audio = audio._spawn(processed_samples.astype(np.int16).tobytes())
        
        # New filename logic
        new_voice_id = f"{safe_voice_id}_processed"
        new_path = VOICES_DIR / f"{new_voice_id}.wav"
        
        # Save new WAV
        processed_audio.export(new_path, format="wav")
        
        # Copy transcription if exists
        old_txt = VOICES_DIR / f"{safe_voice_id}.txt"
        if old_txt.exists():
            import shutil
            shutil.copy(old_txt, VOICES_DIR / f"{new_voice_id}.txt")
        
        return {
            "status": "success", 
            "message": f"New processed voice created: {new_voice_id}",
            "new_voice_id": new_voice_id
        }
    except Exception as e:
        print(f"Reprocess error: {str(e)}")
        raise HTTPException(status_code=500, detail=f"Failed to reprocess voice: {str(e)}")
