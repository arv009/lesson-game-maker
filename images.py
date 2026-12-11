"""Finds real, freely licensed photos for a game using Wikipedia / Wikimedia Commons.

No API key needed. Each image comes back with its credit line and license so the
game can show proper attribution.
"""

from __future__ import annotations

import html
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor

UA = {"User-Agent": "LessonGameMaker/1.0 (classroom education app)"}
WIKI_API = "https://en.wikipedia.org/w/api.php"
COMMONS_API = "https://commons.wikimedia.org/w/api.php"


def _get(api: str, params: dict) -> dict:
    url = api + "?" + urllib.parse.urlencode({**params, "format": "json", "maxlag": 5})
    req = urllib.request.Request(url, headers=UA)
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=12) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            if e.code not in (429, 503) or attempt == 3:
                raise
            wait = e.headers.get("Retry-After", "")
            time.sleep(min(8, int(wait)) if wait.isdigit() else 1.5 * (attempt + 1))
    return {}


def _strip_html(text: str) -> str:
    return html.unescape(re.sub(r"<[^>]+>", "", text or "")).strip()


def _credit(file_name: str) -> dict:
    """License + author for a Commons file."""
    try:
        data = _get(COMMONS_API, {"action": "query", "titles": f"File:{file_name}",
                                  "prop": "imageinfo", "iiprop": "extmetadata|url"})
        page = next(iter(data["query"]["pages"].values()))
        info = page["imageinfo"][0]
        meta = info.get("extmetadata", {})
        author = " ".join(_strip_html(meta.get("Artist", {}).get("value", "")).split()) or "Wikimedia Commons"
        if len(author) > 60:
            author = author[:57].rsplit(" ", 1)[0] + "..."
        license_ = meta.get("LicenseShortName", {}).get("value", "")
        return {"credit": f"{author}{' / ' + license_ if license_ else ''}",
                "page": info.get("descriptionurl", "")}
    except Exception:
        return {"credit": "Wikimedia Commons", "page": f"https://commons.wikimedia.org/wiki/File:{file_name}"}


def _from_wikipedia(query: str) -> list[dict]:
    data = _get(WIKI_API, {"action": "query", "generator": "search", "gsrsearch": query,
                           "gsrlimit": 6, "prop": "pageimages", "piprop": "thumbnail|name",
                           "pithumbsize": 1000})
    pages = sorted(data.get("query", {}).get("pages", {}).values(), key=lambda p: p.get("index", 99))
    found = []
    for p in pages:
        thumb = p.get("thumbnail", {}).get("source", "")
        name = p.get("pageimage", "")
        # Only freely licensed Commons files; skip local fair-use images and logos/diagrams.
        if not thumb or "/wikipedia/commons/" not in thumb or name.lower().endswith(".svg"):
            continue
        found.append((0 if name.lower().endswith((".jpg", ".jpeg")) else 1, p["index"],
                      {"url": thumb, "alt": p["title"], "file": name}))
    return [c for *_, c in sorted(found, key=lambda t: t[:2])]


def _from_commons(query: str) -> list[dict]:
    data = _get(COMMONS_API, {"action": "query", "generator": "search",
                              "gsrsearch": f"{query} filetype:bitmap", "gsrnamespace": 6,
                              "gsrlimit": 6, "prop": "imageinfo", "iiprop": "url|mime",
                              "iiurlwidth": 1000})
    pages = sorted(data.get("query", {}).get("pages", {}).values(), key=lambda p: p.get("index", 99))
    found = []
    for p in pages:
        info = (p.get("imageinfo") or [{}])[0]
        if info.get("mime") == "image/jpeg" and info.get("thumburl"):
            found.append({"url": info["thumburl"], "alt": query, "file": p["title"].removeprefix("File:")})
    return found


def _from_file(file_name: str, alt: str) -> list[dict]:
    """One exact Commons file."""
    data = _get(COMMONS_API, {"action": "query", "titles": f"File:{file_name}", "prop": "imageinfo",
                              "iiprop": "url|mime", "iiurlwidth": 1000})
    page = next(iter(data.get("query", {}).get("pages", {}).values()), {})
    info = (page.get("imageinfo") or [{}])[0]
    return [{"url": info["thumburl"], "alt": alt, "file": file_name}] if info.get("thumburl") else []


def _candidates(query: str) -> list[dict]:
    if not query or not query.strip():
        return []
    from places import PHOTOS  # researched photos of real local places
    exact = PHOTOS.get(" ".join(query.lower().split()))
    if exact:
        try:
            found = _from_file(exact, query.strip().title())
            if found:
                return found + _from_wikipedia(query)
        except Exception:
            pass
    try:
        return _from_wikipedia(query) + _from_commons(query)
    except Exception:
        return []


def find_image(query: str, exclude: set | None = None) -> dict | None:
    """Returns {url, alt, credit, page} for a real photo matching `query`, or None."""
    for c in _candidates(query):
        if c["file"] not in (exclude or set()):
            c = dict(c)
            c.update(_credit(c.pop("file")))
            return c
    return None


def add_images(game: dict) -> dict:
    """Resolves every `image_query` in the game into a real photo, never repeating one."""
    targets = [game]  # cover
    targets += game.get("chapters", [])
    targets.append(game.get("boss", {}))
    with ThreadPoolExecutor(max_workers=3) as pool:
        options = list(pool.map(lambda t: _candidates(t.get("image_query", "")), targets))
    used, picks = set(), []
    for opts in options:
        pick = next((c for c in opts if c["file"] not in used), None)
        if pick:
            used.add(pick["file"])
        picks.append(pick)
    with ThreadPoolExecutor(max_workers=3) as pool:
        credits = list(pool.map(lambda c: _credit(c["file"]) if c else None, picks))
    for target, pick, credit in zip(targets, picks, credits):
        target["image"] = {"url": pick["url"], "alt": pick["alt"], **credit} if pick else None
    return game
