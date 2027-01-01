"""
Local transcription of voice references with TinyASR.

The upstream WebAssembly build runs inside wasmtime: the engine has no access to
files, network or processes, and only exchanges audio and text with this module.
Nothing is downloaded here; see `install_transcriber`, called by the downloader.
"""
import ctypes
import gzip
import hashlib
import io
import json
import threading
import time
import urllib.request
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import soundfile as sf

from core.config import MODELS_DIR

SAMPLE_RATE = 16000
MAX_AUDIO_SEC = 300
TRANSCRIBER_DIR = MODELS_DIR / "TinyASR"

_HF = "https://huggingface.co/TelegramMessenger/TinyASR/resolve/e536ec4abc61625b162a37275b9bdb6b23c1cc5d/models/"
_GITHUB = "https://raw.githubusercontent.com/dkaraush/tinyasr/82df8aaa266baacd80f54f80459028dd24e55b31/web/"


@dataclass(frozen=True)
class AsrFile:
    """A pinned file of the transcriber."""
    name: str
    url: str
    sha256: str
    size: int


ENGINE = AsrFile("tinyasr.wasm", _GITHUB + "tinyasr.wasm",
                 "feaf674f85b66ff80243397f3c10f103d5eef92ffae277490601ea45af2eb0e7", 885977)
VAD = AsrFile("silero_vad.onnx.gz", _HF + "silero_vad.onnx.gz",
              "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13", 1936861)
_ENGLISH = AsrFile("en-ru-uk.tzf.gz", _HF + "en-ru-uk.tzf.gz",
                   "5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53", 33400935)
_ROMANCE = AsrFile("en-es-it-pt.tzf.gz", _HF + "en-es-it-pt.tzf.gz",
                   "7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20", 32201841)
FILES = (ENGINE, VAD, _ENGLISH, _ROMANCE)

# Voice prefix -> (engine language, model). In voice names "uk" means British
# English; for the engine the same code would be Ukrainian.
LANGUAGES = {
    "en": ("en", _ENGLISH),
    "uk": ("en", _ENGLISH),
    "us": ("en", _ENGLISH),
    "it": ("it", _ROMANCE),
    "es": ("es", _ROMANCE),
    "pt": ("pt", _ROMANCE),
}


class TranscriberError(Exception):
    """Transcription failed."""


class TranscriberNotInstalledError(TranscriberError):
    """The engine or its models are not installed."""


class UnsupportedLanguageError(TranscriberError):
    """No installed model covers the language."""


def is_transcriber_installed() -> bool:
    """True when every file is on disk with the expected size, and the runtime is available."""
    from importlib.util import find_spec
    return find_spec("wasmtime") is not None and all(
        (path := TRANSCRIBER_DIR / f.name).is_file() and path.stat().st_size == f.size for f in FILES
    )


def install_transcriber() -> None:
    """Downloads the missing files, verifying each one. Only for explicit installation."""
    TRANSCRIBER_DIR.mkdir(parents=True, exist_ok=True)
    for f in FILES:
        target = TRANSCRIBER_DIR / f.name
        if target.is_file() and hashlib.sha256(target.read_bytes()).hexdigest() == f.sha256:
            print(f"[OK] {f.name} already installed")
            continue
        print(f"[+] Downloading {f.name} ({f.size / 1e6:.1f} MB)...")
        with urllib.request.urlopen(f.url, timeout=120) as response:
            data = response.read()
        if hashlib.sha256(data).hexdigest() != f.sha256:
            raise TranscriberError(f"{f.name} does not match the expected checksum; it was not installed.")
        partial = target.with_suffix(target.suffix + ".part")
        partial.write_bytes(data)
        partial.replace(target)
        print(f"[OK] {f.name}")


def _load_audio(path: Path) -> np.ndarray:
    """Reads a WAV as 16 kHz mono float samples."""
    samples, rate = sf.read(str(path), dtype="float32", always_2d=True)
    if len(samples) / rate > MAX_AUDIO_SEC:
        raise TranscriberError(f"The recording is longer than {MAX_AUDIO_SEC // 60} minutes.")
    mono = samples.mean(axis=1)
    if rate != SAMPLE_RATE:
        from math import gcd
        from scipy.signal import resample_poly
        divisor = gcd(rate, SAMPLE_RATE)
        mono = resample_poly(mono, SAMPLE_RATE // divisor, rate // divisor)
    return np.clip(mono, -1.0, 1.0).astype("<f4")


class _Engine:
    """One instance of the WebAssembly module, used for a single transcription."""

    def __init__(self, module, engine):
        import wasmtime
        self._store = wasmtime.Store(engine)
        linker = wasmtime.Linker(engine)
        linker.define_func("env", "now", wasmtime.FuncType([], [wasmtime.ValType.f64()]), time.perf_counter)
        self._exports = linker.instantiate(self._store, module).exports(self._store)
        self._memory = self._exports["memory"]

    def call(self, name: str, *args):
        return self._exports[name](self._store, *args)

    def put(self, data: bytes) -> tuple[int, int]:
        """Copies bytes into the module; returns (pointer, size)."""
        pointer = self.call("tinyasr_alloc", len(data)) & 0xFFFFFFFF
        self._memory.write(self._store, data, pointer)
        return pointer, len(data)

    def text(self, pointer: int) -> str:
        """Reads a NUL-terminated UTF-8 string."""
        pointer &= 0xFFFFFFFF
        base = ctypes.addressof(self._memory.data_ptr(self._store).contents)
        return ctypes.string_at(base + pointer).decode("utf-8", errors="replace")


_lock = threading.Lock()
_compiled = None


def _compile():
    """Compiles the module once per process."""
    global _compiled
    if _compiled is None:
        import wasmtime
        config = wasmtime.Config()
        config.wasm_simd = True
        engine = wasmtime.Engine(config)
        _compiled = (wasmtime.Module.from_file(engine, str(TRANSCRIBER_DIR / ENGINE.name)), engine)
    return _compiled


def transcribe(wav_path: Path, voice_language: str) -> str:
    """
    Transcribes a recording in the language of its voice.

    Args:
        wav_path (Path): The recording.
        voice_language (str): Language prefix of the voice, e.g. 'en', 'uk', 'it'.

    Returns:
        str: The text, to be checked by the user. Empty when no speech is found.
    """
    if voice_language.lower() not in LANGUAGES:
        raise UnsupportedLanguageError(
            f"Transcription is not available for '{voice_language}'. Supported: {', '.join(LANGUAGES)}."
        )
    if not is_transcriber_installed():
        raise TranscriberNotInstalledError(
            "The transcriber is not installed. Run the installer, or backend/scripts/download_model.py."
        )
    language, model_file = LANGUAGES[voice_language.lower()]
    audio = _load_audio(wav_path)
    model = gzip.decompress((TRANSCRIBER_DIR / model_file.name).read_bytes())
    vad = gzip.decompress((TRANSCRIBER_DIR / VAD.name).read_bytes())

    with _lock:
        # A new instance each time: its memory (about 120 MB) is released at the end.
        engine = _Engine(*_compile())
        error, error_size = engine.put(bytes(512))
        loaded = engine.call("tinyasr_load", *engine.put(model), *engine.put(vad), error, error_size)
        if not loaded:
            raise TranscriberError(f"Could not load the model: {engine.text(error)}")
        job = engine.call("tinyasr_file_new", loaded, engine.put(language.encode() + b"\0")[0], 0, error, error_size)
        if not job:
            raise TranscriberError(f"Could not start the transcription: {engine.text(error)}")

        pointer, _ = engine.put(audio.tobytes())
        engine.call("tinyasr_file_push", job, pointer, len(audio))
        engine.call("tinyasr_file_finish", job)
        words = []
        while result := engine.call("tinyasr_file_next", job):
            words.extend(_words(json.loads(engine.text(result))))
    return " ".join(" ".join(words).split())


def _words(items: list[dict]) -> list[str]:
    """Joins pieces marked as continuing the previous word."""
    words: list[str] = []
    for item in items:
        if item.get("join") and words:
            words[-1] += item["text"]
        else:
            words.append(item["text"])
    return words
