"""Builds a game page, either for the web or as ONE self-contained file for offline play.

The offline file has everything inside it: the game data, styles, game code, the KaTeX
formula library with its fonts, and the photos. Students can copy it to a phone or laptop
(USB, Bluetooth, Messenger, SHAREit) and open it in a browser with no internet.
"""

from __future__ import annotations

import base64
import html
import json
import re
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

BASE = Path(__file__).parent
KATEX = "https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/"
UA = {"User-Agent": "LessonGameMaker/1.0 (classroom education app)"}
CACHE = BASE / ".cache"
_katex_inline: dict | None = None


def _fetch(url: str, timeout: int = 20) -> bytes:
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def _data_uri(data: bytes, mime: str) -> str:
    return f"data:{mime};base64,{base64.b64encode(data).decode()}"


def katex_inline() -> dict:
    """KaTeX's CSS (with fonts as data URIs) and JS, downloaded once and cached on disk."""
    global _katex_inline
    if _katex_inline:
        return _katex_inline
    cache_file = CACHE / "katex-0.16.11.json"
    if cache_file.exists():
        _katex_inline = json.loads(cache_file.read_text())
        return _katex_inline
    css = _fetch(KATEX + "katex.min.css").decode()
    js = _fetch(KATEX + "katex.min.js").decode()
    fonts = sorted(set(re.findall(r"url\((fonts/[^)]+?\.woff2)\)", css)))

    def font(name):
        return name, _data_uri(_fetch(KATEX + name), "font/woff2")

    with ThreadPoolExecutor(max_workers=6) as pool:
        uris = dict(pool.map(font, fonts))
    # Keep only the woff2 source of each font, embedded.
    css = re.sub(r"src:url\((fonts/[^)]+?\.woff2)\) format\(\"woff2\"\)[^;}]*",
                 lambda m: f'src:url({uris[m.group(1)]}) format("woff2")', css)
    _katex_inline = {"css": css, "js": js}
    try:
        CACHE.mkdir(exist_ok=True)
        cache_file.write_text(json.dumps(_katex_inline))
    except OSError:
        pass
    return _katex_inline


def _embed_images(game: dict) -> dict:
    """Returns a copy of the game whose photos are stored inside it as data URIs."""
    game = json.loads(json.dumps(game))
    holders = [game, game.get("boss", {})] + game.get("chapters", []) + game.get("levels", [])
    holders += [lvl.get("lesson_card", {}) for lvl in game.get("levels", [])]
    targets = [h for h in holders if isinstance(h, dict) and (h.get("image") or {}).get("url", "").startswith("http")]

    def embed(holder):
        url = holder["image"]["url"]
        try:
            data = _fetch(url)
            mime = "image/png" if url.lower().split("?")[0].endswith(".png") else "image/jpeg"
            holder["image"]["url"] = _data_uri(data, mime)
        except Exception:  # noqa: BLE001 - a missing photo must not stop the download
            holder["image"] = None

    with ThreadPoolExecutor(max_workers=3) as pool:
        list(pool.map(embed, targets))
    return game


def game_page(game_id: str, game: dict, offline: bool = False, player: str = "") -> str:
    """The full HTML page for a game. offline=True makes a single file that needs no internet.
    player: the signed-in student's name, so the game uses it instead of asking for one."""
    css = (BASE / "static" / "style.css").read_text()
    js = (BASE / "static" / "game.js").read_text()
    if offline:
        game = _embed_images(game)
        try:
            k = katex_inline()
            katex_js = k["js"].replace("</script", "<\\/script")
            math_head = f"<style>{k['css']}</style>\n<script>{katex_js}</script>"
        except Exception:  # noqa: BLE001 - formulas then show as plain symbols
            math_head = ""
    else:
        math_head = (f'<link rel="stylesheet" href="{KATEX}katex.min.css">\n'
                     f'<script defer src="{KATEX}katex.min.js"></script>')
    data = json.dumps(game, ensure_ascii=False).replace("</", "<\\/")
    title = html.escape(game.get("title", "Lesson game"))
    return f"""<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title>
{math_head}
<style>{css} body.game {{ min-height: 100%; }}</style></head>
<body class="game">
<header class="hud">
  <div class="hud-title">{title}</div>
  <div class="progress"><div class="bar" id="progress"></div></div>
  <div id="scores" class="scores"></div>
  <button id="mute" class="toggle on">Sound: On</button>
</header>
<main id="stage" class="stage"></main>
<canvas id="confetti"></canvas>
<script id="game-data" type="application/json">{data}</script>
<script>window.GAME_ID = {json.dumps(game_id)}; window.LOCAL_SCORES = true; window.OFFLINE_FILE = {json.dumps(offline)};{f" window.PLAYER_NAME = {json.dumps(player).replace('<', chr(92) + 'u003c')};" if player else ""}</script>
<script>{js}</script>
</body></html>"""


def offline_file_name(game: dict) -> str:
    name = re.sub(r"[^a-z0-9]+", "-", game.get("title", "math-game").lower()).strip("-") or "math-game"
    return f"{name[:50]}-offline.html"
