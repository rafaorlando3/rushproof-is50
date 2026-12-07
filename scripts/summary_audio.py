"""Render optional reviewer speech using an installed synthesizer."""
from pathlib import Path
from shutil import which
import subprocess
import sys
from tempfile import TemporaryDirectory


MAX_SUMMARY_CHARACTERS = 900
VOICES = {
    "en": ("Fred", "en-us"),
    "pt-BR": ("Luciana", "pt-br"),
    "es": ("Mónica", "es"),
    "zh-Hans": ("Tingting", "cmn"),
}


def synthesize_summary(language, text):
    """Render a short UTF-8 passage without placing the passage in command arguments."""
    mac_voice, linux_voice = VOICES[language]
    with TemporaryDirectory(prefix="is50-summary-") as directory:
        folder = Path(directory)
        source = folder / "summary.txt"
        target = folder / "summary.wav"
        source.write_text(text, encoding="utf-8")
        options = {"check": True, "timeout": 7, "stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL}
        if sys.platform == "darwin":
            raw = folder / "summary.aiff"
            subprocess.run(["/usr/bin/say", "-v", mac_voice, "-f", str(source), "-o", str(raw)], **options)
            subprocess.run(["/usr/bin/afconvert", "-f", "WAVE", "-d", "LEI16", str(raw), str(target)], **options)
        else:
            engine = which("espeak-ng")
            if engine is None:
                raise FileNotFoundError("No installed voice synthesizer")
            subprocess.run([engine, "-v", linux_voice, "-f", str(source), "-w", str(target)], **options)
        if not 44 < target.stat().st_size <= 6 * 1024 * 1024:
            raise ValueError("Unexpected summary size")
        wave = target.read_bytes()
        if wave[:4] != b"RIFF" or wave[8:12] != b"WAVE":
            raise ValueError("Unexpected summary format")
        return wave
