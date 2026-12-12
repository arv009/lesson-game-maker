"""MathLaro - turn any math lesson into a classroom game (the older Flask version).

Run:  python app.py   then open http://127.0.0.1:5050

LOCAL USE ONLY. This version has no log-in: anyone who can reach it can make games (which costs
API credits) and delete them. Do not put it on the internet; use the Streamlit app (streamlit_app.py)
for real classes. It listens only on this computer (127.0.0.1) and never in debug mode.
"""

import json
import re
import threading
import time
import uuid
from pathlib import Path

import anthropic
from flask import Flask, Response, abort, jsonify, render_template, request

from game_builder import build_game
from offline import game_page, offline_file_name

BASE = Path(__file__).parent
GAMES_DIR = BASE / "games"
GAMES_DIR.mkdir(exist_ok=True)

app = Flask(__name__)


def _slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:40] or "lesson"


def _list_games():
    games = []
    for path in sorted((p for p in GAMES_DIR.glob("*.json") if not p.name.endswith(".scores.json")), key=lambda p: p.stat().st_mtime, reverse=True):
        try:
            data = json.loads(path.read_text())
            games.append({"id": path.stem, "title": data.get("title", path.stem),
                          "grade": data.get("grade_level", ""),
                          "thumb": (data.get("image") or {}).get("url", "")})
        except (json.JSONDecodeError, OSError):
            continue
    return games


@app.route("/")
def index():
    return render_template("index.html", games=_list_games())


JOBS: dict[str, dict] = {}  # game-making jobs running in the background


def _friendly_error(e: Exception) -> str:
    if isinstance(e, anthropic.AuthenticationError):
        return "No valid Claude API key. Set ANTHROPIC_API_KEY and restart the app."
    if isinstance(e, anthropic.RateLimitError):
        return "Too many requests right now. Wait a minute and try again."
    if isinstance(e, anthropic.APIConnectionError):
        return "Could not reach the Claude API. Check your internet connection."
    if isinstance(e, anthropic.APIStatusError):
        return f"Claude API error: {e.message}"
    if "api_key" in str(e).lower() or "credentials" in str(e).lower():
        return "No Claude API key found. Set ANTHROPIC_API_KEY and restart the app."
    return str(e)


def _run_job(job_id: str, info: dict) -> None:
    job = JOBS[job_id]

    def report(pct, msg, aim=None):
        job.update(pct=float(pct), msg=msg, aim=float(aim if aim is not None else pct), at=time.time())

    try:
        game = build_game(info, report)
        game["teacher_input"] = info
        game_id = f"{_slug(info['topic'])}-{int(time.time())}"
        (GAMES_DIR / f"{game_id}.json").write_text(json.dumps(game, indent=2, ensure_ascii=False))
        job.update(done=True, id=game_id, pct=100, msg="Your game is ready")
    except Exception as e:  # noqa: BLE001 - shown to the teacher
        job.update(done=True, error=_friendly_error(e))


@app.post("/api/generate")
def generate():
    info = request.get_json(force=True) or {}
    if not info.get("topic", "").strip() or not info.get("grade_level", "").strip():
        return jsonify(error="Please give the lesson topic and grade level."), 400
    job_id = uuid.uuid4().hex
    JOBS[job_id] = {"pct": 0, "msg": "Getting started", "aim": 5, "at": time.time(), "done": False}
    threading.Thread(target=_run_job, args=(job_id, info), daemon=True).start()
    return jsonify(job=job_id)


@app.get("/api/progress/<job_id>")
def progress(job_id: str):
    job = JOBS.get(job_id)
    if not job:
        return jsonify(error="That job was not found. Please try again."), 404
    return jsonify(job)


def _load(game_id: str) -> dict:
    if not re.fullmatch(r"[a-z0-9-]+", game_id):
        abort(404)
    path = GAMES_DIR / f"{game_id}.json"
    if not path.exists():
        abort(404)
    return json.loads(path.read_text())


@app.route("/download/<game_id>")
def download(game_id: str):
    """One self-contained file for playing without internet."""
    game = _load(game_id)
    return Response(game_page(game_id, game, offline=True), mimetype="text/html",
                    headers={"Content-Disposition": f'attachment; filename="{offline_file_name(game)}"'})


@app.route("/play/<game_id>")
def play(game_id):
    return render_template("game.html", game=_load(game_id))


@app.route("/answer-key/<game_id>")
def answer_key(game_id):
    return render_template("answer_key.html", game=_load(game_id))


@app.post("/delete/<game_id>")
def delete(game_id):
    if re.fullmatch(r"[a-z0-9-]+", game_id):
        (GAMES_DIR / f"{game_id}.json").unlink(missing_ok=True)
        (GAMES_DIR / f"{game_id}.scores.json").unlink(missing_ok=True)
    return jsonify(ok=True)


# ---------- Hall of Fame (high scores per game) ----------
def _scores_path(game_id: str) -> Path:
    _load(game_id)  # 404s for unknown games
    return GAMES_DIR / f"{game_id}.scores.json"


def _top(scores: list) -> list:
    return sorted(scores, key=lambda s: s["score"], reverse=True)[:10]


@app.get("/api/scores/<game_id>")
def get_scores(game_id):
    path = _scores_path(game_id)
    return jsonify(_top(json.loads(path.read_text())) if path.exists() else [])


@app.post("/api/scores/<game_id>")
def add_scores(game_id):
    path = _scores_path(game_id)
    scores = json.loads(path.read_text()) if path.exists() else []
    for entry in (request.get_json(force=True) or {}).get("entries", [])[:6]:
        scores.append({
            "name": str(entry.get("name", "Player"))[:24],
            "score": max(0, int(entry.get("score", 0))),
            "accuracy": max(0, min(100, int(entry.get("accuracy", 0)))),
            "when": time.strftime("%b %d"),
        })
    scores = _top(scores)
    path.write_text(json.dumps(scores, indent=2))
    return jsonify(scores)


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5050, debug=False)
