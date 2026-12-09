"""Default read-only package locations in the installed macOS game client."""
from pathlib import Path

CLIENT_ROOT = Path("/Applications/League of Legends.app/Contents/LoL")
WAD_ROOT = CLIENT_ROOT / "Game/DATA/FINAL"
