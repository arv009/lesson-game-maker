"""Lesson Game Maker - turn any lesson into a classroom game.

Run:  python app.py   then open http://127.0.0.1:5050
"""

import json
import re
import time
from pathlib import Path

import anthropic
from flask import Flask, abort, jsonify, render_template, request

from game_builder import build_game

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


@app.post("/api/generate")
def generate():
    info = request.get_json(force=True) or {}
    if not info.get("topic", "").strip() or not info.get("grade_level", "").strip():
        return jsonify(error="Please give the lesson topic and grade level."), 400
    try:
        game = build_game(info)
    except anthropic.AuthenticationError:
        return jsonify(error="No valid Claude API key. Set ANTHROPIC_API_KEY and restart the app."), 401
    except anthropic.RateLimitError:
        return jsonify(error="Too many requests right now. Wait a minute and try again."), 429
    except anthropic.APIConnectionError:
        return jsonify(error="Could not reach the Claude API. Check your internet connection."), 502
    except anthropic.APIStatusError as e:
        return jsonify(error=f"Claude API error: {e.message}"), 502
    except Exception as e:  # validation errors, refusals, etc.
        if "api_key" in str(e).lower() or "credentials" in str(e).lower():
            return jsonify(error="No Claude API key found. Set ANTHROPIC_API_KEY and restart the app."), 401
        return jsonify(error=str(e)), 500

    game["teacher_input"] = info
    game_id = f"{_slug(info['topic'])}-{int(time.time())}"
    (GAMES_DIR / f"{game_id}.json").write_text(json.dumps(game, indent=2, ensure_ascii=False))
    return jsonify(id=game_id)


def _load(game_id: str) -> dict:
    if not re.fullmatch(r"[a-z0-9-]+", game_id):
        abort(404)
    path = GAMES_DIR / f"{game_id}.json"
    if not path.exists():
        abort(404)
    return json.loads(path.read_text())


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
    app.run(debug=True, port=5050)
