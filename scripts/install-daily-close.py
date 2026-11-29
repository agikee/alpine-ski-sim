"""Install the once-daily ski-day close for the current macOS login."""
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys

if sys.platform != "darwin":
    sys.exit("This installer requires macOS.")

label = "com.snow-on-the-slopes.daily-close"
target = f"gui/{os.getuid()}/{label}"
repo = Path(__file__).resolve().parents[1]
node = shutil.which("node")
if not node:
    sys.exit("Node must be on PATH during installation.")
agent = Path.home() / "Library" / "LaunchAgents" / (label + ".plist")
logs = Path.home() / ".alpine-ski-sim" / "validation"
logs.mkdir(parents=True, exist_ok=True, mode=0o700)
agent.parent.mkdir(parents=True, exist_ok=True)
config = plistlib.dumps({
    "Label": label,
    "WorkingDirectory": str(repo),
    "ProgramArguments": [node, "--env-file-if-exists=server/.env", "scripts/feedback.mjs", "pipeline", "--summary"],
    "StartCalendarInterval": {"Hour": 0, "Minute": 15},
    "RunAtLoad": True,
    "KeepAlive": {"SuccessfulExit": False},
    "ThrottleInterval": 900,
    "StandardOutPath": str(logs / "daily-close.log"),
    "StandardErrorPath": str(logs / "daily-close.err"),
})
loaded = subprocess.run(["launchctl", "print", target], capture_output=True).returncode == 0
if not agent.exists() or agent.read_bytes() != config:
    if loaded:
        subprocess.run(["launchctl", "bootout", target], check=True)
        loaded = False
    tmp = agent.with_suffix(".plist.tmp")
    tmp.write_bytes(config)
    tmp.chmod(0o600)
    tmp.replace(agent)
if not loaded:
    subprocess.run(["launchctl", "bootstrap", f"gui/{os.getuid()}", str(agent)], check=True)
print(f"Installed {target}. Daily at 00:15 in the Mac’s time zone, with catch-up at login or wake.")
