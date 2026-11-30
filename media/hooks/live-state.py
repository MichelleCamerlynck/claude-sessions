"""Claude Code hook that writes a Claude Sessions live-state file.

Usage: python3 live-state.py <working|stop|blocked|idle|subagent_stop>, with the hook JSON on stdin.
Writes ~/.claude/vscode-sessions/live/<CLAUDE_SESSIONS_ID>.json with state, title, updatedAt and
transcriptPath. Sessions without CLAUDE_SESSIONS_ID are ignored.

On "stop" the turn_duration line (source of pendingBackgroundAgentCount) is only written after the
Stop hooks finish, so the hook answers from the previous entry and spawns a detached "settle" re-run
that waits for this turn's entry and rewrites the file, unless a newer hook has written it since.
"""
import json
import os
import subprocess
import sys
import time
from datetime import datetime

managed_id = os.environ.get("CLAUDE_SESSIONS_ID")
if not managed_id:
    sys.exit(0)

state = sys.argv[1] if len(sys.argv) > 1 else "idle"
raw = os.environ.get("CLAUDE_HOOK_JSON", "") if state == "settle" else sys.stdin.read()
try:
    data = json.loads(raw or "{}")
except Exception:
    data = {}

cwd = data.get("cwd") or os.getcwd()
transcript = data.get("transcript_path") or ""
live_dir = os.path.expanduser("~/.claude/vscode-sessions/live")
live_path = os.path.join(live_dir, managed_id + ".json")
# One line per finished subagent; background agents that finish after the last turn_duration
# lower its pendingBackgroundAgentCount, since no turn end re-counts them.
agents_path = os.path.join(live_dir, managed_id + ".agents")


def parse_ts(ts):
    try:
        return datetime.strptime(ts.replace("Z", "+0000"), "%Y-%m-%dT%H:%M:%S.%f%z").timestamp()
    except Exception:
        return None


def scan(path):
    custom_title = ai_title = last_prompt = ""
    pending_agents = 0
    last_td_ts = None
    try:
        with open(path) as fh:
            for line in fh:
                if not any(key in line for key in ('"customTitle"', '"aiTitle"', '"lastPrompt"', '"turn_duration"')):
                    continue
                try:
                    o = json.loads(line)
                except Exception:
                    continue
                kind = o.get("type")
                if kind == "custom-title" and o.get("customTitle"):
                    custom_title = o["customTitle"]
                elif kind == "ai-title" and o.get("aiTitle"):
                    ai_title = o["aiTitle"]
                elif kind == "last-prompt" and o.get("lastPrompt"):
                    last_prompt = o["lastPrompt"]
                elif kind == "system" and o.get("subtype") == "turn_duration":
                    pending_agents = o.get("pendingBackgroundAgentCount", 0) or 0
                    last_td_ts = parse_ts(o.get("timestamp") or "")
    except Exception:
        pass
    return custom_title, ai_title, last_prompt, pending_agents, last_td_ts


def describe(custom_title, ai_title, last_prompt):
    descriptor = custom_title or ai_title or last_prompt or os.path.basename(cwd.rstrip("/")) or "claude"
    descriptor = " ".join(descriptor.split())
    return descriptor[:59].rstrip() + "…" if len(descriptor) > 60 else descriptor


def live_state():
    try:
        with open(live_path) as fh:
            return json.load(fh).get("state")
    except Exception:
        return None


def finished_agents_since(since):
    os.makedirs(live_dir, exist_ok=True)
    try:
        with open(agents_path) as fh:
            stamps = [float(line) for line in fh if line.strip()]
    except Exception:
        stamps = []
    stamps = [ts for ts in stamps if since is None or ts > since] + [time.time()]
    with open(agents_path, "w") as fh:
        fh.write("".join("%r\n" % ts for ts in stamps))
    return len(stamps)


def write_live(resolved, descriptor):
    os.makedirs(live_dir, exist_ok=True)
    updated_at = datetime.now().astimezone().isoformat()
    live = {
        "state": "background" if resolved == "subagent" else resolved,
        "title": descriptor,
        "updatedAt": updated_at,
        "transcriptPath": transcript,
    }
    tmp = live_path + ".tmp"
    with open(tmp, "w") as fh:
        json.dump(live, fh)
    os.replace(tmp, live_path)
    return updated_at


if state == "settle":
    hook_start, written_at = float(sys.argv[2]), sys.argv[3]
    deadline = time.time() + 15
    while True:
        custom_title, ai_title, last_prompt, pending_agents, last_td_ts = scan(transcript)
        if last_td_ts is not None and last_td_ts >= hook_start - 0.5:
            break
        if time.time() >= deadline:
            sys.exit(0)
        time.sleep(0.2)
    try:
        with open(live_path) as fh:
            if json.load(fh).get("updatedAt") != written_at:
                sys.exit(0)
        write_live("subagent" if pending_agents > 0 else "done", describe(custom_title, ai_title, last_prompt))
    except Exception:
        pass
    sys.exit(0)

hook_start = time.time()
custom_title = ai_title = last_prompt = ""
pending_agents = 0
last_td_ts = None
if transcript and os.path.exists(transcript):
    custom_title, ai_title, last_prompt, pending_agents, last_td_ts = scan(transcript)

if state == "subagent_stop":
    finished = finished_agents_since(last_td_ts)
    if live_state() != "background":
        sys.exit(0)
    resolved = "subagent" if pending_agents - finished > 0 else "done"
elif state == "stop":
    resolved = "subagent" if pending_agents > 0 else "done"
else:
    resolved = state

try:
    written_at = write_live(resolved, describe(custom_title, ai_title, last_prompt))
    if state == "stop" and transcript and os.path.exists(transcript):
        subprocess.Popen(
            [sys.executable, os.path.abspath(__file__), "settle", repr(hook_start), written_at],
            env={**os.environ, "CLAUDE_HOOK_JSON": raw},
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
except Exception:
    pass
