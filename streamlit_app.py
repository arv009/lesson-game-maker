"""MathLaro - Streamlit version with teacher and student accounts.

Run locally:  streamlit run streamlit_app.py
On Streamlit Community Cloud, add these under App settings > Secrets:
  ANTHROPIC_API_KEY    = "..."   (needed to make games)
  DATABASE_URL         = "..."   (recommended: a free Postgres database, so accounts and scores
                                  are kept when the app restarts)
  TEACHER_SIGNUP_CODE  = "..."   (required for teacher sign-up: without it no one can make a teacher account)
"""

import hmac
import json
import logging
import os
import re
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from html import escape
from pathlib import Path

import anthropic
import pandas as pd
import streamlit as st
import streamlit.components.v1 as components

BASE = Path(__file__).parent
st.set_page_config(page_title="MathLaro", layout="wide", initial_sidebar_state="auto")

# Settings come from Streamlit secrets when deployed, or the environment when local.
for name in ("ANTHROPIC_API_KEY", "DATABASE_URL", "TEACHER_SIGNUP_CODE"):
    try:
        if name in st.secrets:
            os.environ[name] = str(st.secrets[name])
    except Exception:
        pass  # no secrets file locally

import db  # noqa: E402  (after DATABASE_URL is set)
import avatars  # noqa: E402
import places  # noqa: E402
import class_ai  # noqa: E402
import dashboard  # noqa: E402
import lesson_sources  # noqa: E402
from game_builder import build_game  # noqa: E402  (after the key is set)
from offline import game_page, offline_file_name  # noqa: E402

log = logging.getLogger("mathlaro")

game_component = components.declare_component("lgm_game", path=str(BASE / "component"))
SAMPLE_ID = "sample-fractions"
THEMES = [*places.SETTINGS, "Anywhere in the Philippines (let the AI choose)", "Island-hopping adventure in Palawan", "Barangay fiesta preparations",
          "Sari-sari store business",
          "Jeepney ride across the city", "Fishing village by the sea", "Mango and coconut farm",
          "Saving the coral reef in Tubbataha", "Mystery in old Intramuros"]


# ---------------------------------------------------------------- helpers
def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:40] or "lesson"


@st.cache_resource
def seed_sample() -> bool:
    """Puts the built-in sample game in the database (code SAMPLE) once."""
    path = BASE / "games" / f"{SAMPLE_ID}.json"
    if path.exists():
        db.ensure_sample(SAMPLE_ID, json.loads(path.read_text()))
    return True


TEACHER_ONLY = ("teacher_input", "research_notes", "teacher_notes", "lockdown_exempt")
LOCKDOWN_MODES = {"strict": "Strict on quizzes (recommended): leaving a quiz 3 times restarts it; lessons only warn",
                  "warn": "Warn only: count it and ask the student to come back",
                  "off": "Off: no stay-in-the-game rules"}


def student_copy(data: dict, student_id: str | None = None) -> dict:
    """The game without the teacher's notes, uploaded materials and research (never sent to students).
    A student the teacher exempted from the stay-in-the-game rules gets them turned off."""
    out = {k: v for k, v in data.items() if k not in TEACHER_ONLY}
    if student_id and student_id in (data.get("lockdown_exempt") or []):
        out["lockdown"] = "off"
    return out


@st.cache_data(show_spinner="Preparing the offline file (photos and formulas included)...", max_entries=20)
def offline_file(game_id: str, game_json: str, player: str = "") -> bytes:
    return game_page(game_id, student_copy(json.loads(game_json)), offline=True, player=player).encode("utf-8")


def tex(text) -> str:
    """Turn \\( x \\) math into $x$, which Streamlit markdown draws as a formula."""
    return re.sub(r"\\\((.+?)\\\)", lambda m: "$" + m.group(1).strip() + "$", str(text))


def answer_key_md(g: dict) -> str:
    def qs(items):
        return "\n".join(f"{i}. **{c['question']}**  \n   Answer: `{c['answer']}`. {c['explanation']}"
                         for i, c in enumerate(items, 1))
    parts = [f"**Grade:** {g['grade_level']} | **Subject:** {g['subject']}",
             "#### How to run it", g["teacher_notes"]]
    if g.get("guide"):
        parts.append(f"**Guide character:** {g['guide']['name']}, {g['guide']['role']}")
    for n, ch in enumerate(g.get("chapters", []), 1):
        taught = "; ".join((b["key_term"] or b["text"]) + (f" (\\( {b['formula']} \\))" if b.get("formula") else "")
                           for b in ch["beats"] if b["kind"] == "lesson")
        kind = f" | Game: {ch['game_type'].replace('_', ' ')}" if ch.get("game_type") else ""
        parts += [f"#### Chapter {n}: {ch['title']}", f"*{ch['objective']}*{kind}  \n**Taught:** {taught}",
                  qs([b for b in ch["beats"] if b["kind"] == "question"]), "**Recap:** " + " ".join(ch["recap"])]
        if ch.get("quiz"):
            parts += [f"**Chapter {n} quiz ({len(ch['quiz'])} questions)**", qs(ch["quiz"])]
    for n, lvl in enumerate(g.get("levels", []), 1):  # games made before the story format
        parts += [f"#### Level {n}: {lvl['name']}", qs(lvl["challenges"])]
    parts += ["#### Field journal", "\n".join(f"- **{p['term']}**: {p['definition']}" for p in g["matching_round"]),
              *([f"#### Final quiz ({len(g['final_quiz'])} questions)", qs(g["final_quiz"])] if g.get("final_quiz") else []),
              f"#### Boss battle: {g['boss']['name']}", qs(g["boss"]["challenges"]),
              "#### Key takeaways", "\n".join(f"- {t}" for t in g.get("key_takeaways", [])),
              "#### Reflection questions", "\n".join(f"- {q}" for q in g["reflection_questions"])]
    if g.get("sources"):
        parts += ["#### Sources", "\n".join(f"- [{s['title']}]({s['url']})" for s in g["sources"]
                                            if re.match(r"https?://", str(s.get("url", "")), re.I))]
    return tex("\n\n".join(parts))


def build_with_progress(info: dict) -> dict:
    """Builds the game in the background while a percentage bar keeps moving."""
    live = {"pct": 0.0, "msg": "Getting started", "aim": 5.0}

    def report(pct, msg, aim=None):
        live.update(pct=float(pct), msg=msg, aim=float(aim if aim is not None else pct))

    bar = st.progress(0, text="0% - Getting started")
    st.caption("This usually takes 1 to 3 minutes. Keep this tab open.")
    shown = 0.0
    with ThreadPoolExecutor(max_workers=1) as pool:
        job = pool.submit(build_game, info, report)
        while not job.done():
            shown = max(shown, live["pct"])
            if shown < live["aim"]:
                shown += (live["aim"] - shown) * 0.03  # keep creeping toward the step's goal
            bar.progress(min(99, int(shown)), text=f"{min(99, int(shown))}% - {live['msg']}")
            time.sleep(0.4)
        game = job.result()  # re-raises any error from the build
    bar.progress(100, text="100% - Your game is ready")
    return game


def visible_board(rows: list[dict], game_id: str, me: str | None) -> list[dict]:
    """The practice game (SAMPLE) is shared by every school, so a student sees only their own row there."""
    return [r for r in rows if r.get("student_id") == me] if game_id == SAMPLE_ID else rows


def game_board_for_player(game_id: str, me: str | None = None) -> list[dict]:
    """Top scores in the format the game's in-game leaderboard uses."""
    return [{"name": r["name"], "score": r["score"],
             "accuracy": round(100 * r["correct"] / r["answered"]) if r["answered"] else 0,
             "when": datetime.fromtimestamp(r["created"], db.PH).strftime("%b %d")}
            for r in visible_board(db.game_leaderboard(game_id, 10), game_id, me)]


def play(game: dict, player: str, report: bool, key: str, resume: dict | None = None):
    """Shows a playable game. Returns what the game last sent: a chapter save or the finished run."""
    return game_component(
        game=json.dumps(student_copy(game["data"], st.session_state.get("user", {}).get("id")), ensure_ascii=False),
        game_id=game["id"], title=game["title"],
        css=(BASE / "static" / "style.css").read_text(), js=(BASE / "static" / "game.js").read_text(),
        player=player, leaderboard=game_board_for_player(game["id"], st.session_state.get("user", {}).get("id")), report=report, resume=resume, height=1050,
        key=key, default=None)


MEDALS = {1: "gold", 2: "silver", 3: "bronze"}


def board_html(rows: list[dict], me: str | None, value: str, label: str, sub=None, year: dict | None = None) -> str:
    """A leaderboard. Ring colors and badges show each student's level in `year` (default this school year)."""
    if not rows:
        return '<div class="lb-empty">No scores yet. Be the first on the board!</div>'
    out = []
    xp = db.total_points((r.get("student_id") for r in rows), db.year_window(year) if year else None)
    for i, r in enumerate(rows, 1):
        mine = " me" if r.get("student_id") == me else ""
        tier = db.level_info(xp[r["student_id"]])["tier"] if r.get("student_id") in xp else None
        medal = f'<span class="lb-medal {MEDALS[i]}">{i}</span>' if i in MEDALS else f'<span class="lb-rank">{i}</span>'
        extra = f'<small>{escape(sub(r))}</small>' if sub else ""
        out.append(f'<div class="lb-row{mine}">{medal}{ring(avatars.user_img(r, 38, "lb-av"), tier)}<span class="lb-name">{escape(r["name"])}'
                   f'{" (you)" if mine else ""}{extra}</span><b>{r[value]:,}</b><span class="lb-unit">{label}</span></div>')
    return f'<div class="lb">{"".join(out)}</div>'


def rank_message(rows: list[dict], me: str, value: str, unit: str = "points") -> str:
    pos = next((i for i, r in enumerate(rows) if r["student_id"] == me), None)
    if pos is None:
        return "Finish a game to get on the leaderboard!"
    if pos == 0:
        lead = rows[0][value] - rows[1][value] if len(rows) > 1 else 0
        return f"You are number 1 of {len(rows)}!" + (f" You lead by {lead:,} {unit}. Keep it up!" if lead else "")
    ahead = rows[pos - 1]
    gap = ahead[value] - rows[pos][value] + 1
    return f"You are number {pos + 1} of {len(rows)}. Get {gap:,} more {unit} to pass {ahead['name']}!"


def logout() -> None:
    for k in list(st.session_state.keys()):
        del st.session_state[k]


# Level titles are Arnis ranks (the national martial art): colored belts, then black-belt Lakan ranks and the
# honored titles Guro, Punong Guro and Datu. Each has a belt badge and a frame color.
# (belt color, stripe, knot) for each title's belt badge
TIER_BELTS = [("#f8fafc", None, None), ("#facc15", None, None), ("#22c55e", None, None), ("#0038A8", None, None),
              ("#92400e", None, None), ("#111827", None, None), ("#111827", "#F9423A", None),
              ("#111827", "#facc15", None), ("#F9423A", "#111827", None), ("#facc15", "#F9423A", "#F9423A")]
# frame color, glow color and text color on a tag of that color
TIER_COLORS = ["#cbd5e1", "#facc15", "#22c55e", "#0038A8", "#92400e", "#111827", "#111827", "#111827", "#F9423A", "#facc15"]
TIER_GLOW = ["#cbd5e1", "#facc15", "#22c55e", "#3b82f6", "#b45309", "#94a3b8", "#F9423A", "#facc15", "#F9423A", "#facc15"]
TIER_INK = ["#1e293b", "#422006", "#fff", "#fff", "#fff", "#fff", "#fff", "#fff", "#fff", "#7c2d12"]


def belt_svg(tier: int) -> str:
    c, stripe, knot = TIER_BELTS[tier]
    line = 'stroke="#334155" stroke-width="1.2"'
    return (f'<svg viewBox="0 0 56 56" aria-hidden="true"><rect x="3" y="20" width="50" height="11" rx="2" fill="{c}" {line}/>'
            + (f'<rect x="39" y="20" width="7" height="11" fill="{stripe}"/>' if stripe else "")
            + f'<path d="M24 31l-6.5 16h6.5l4.5-10.5 4.5 10.5h6.5L33 31z" fill="{c}" {line}/>'
            f'<rect x="21.5" y="16.5" width="13" height="17" rx="3" fill="{knot or c}" {line}/></svg>')


def tier_icon(tier: int, cls: str = "tier-ic") -> str:
    return f'<span class="{cls} t{tier}" style="--ring:{TIER_COLORS[tier]};--glow:{TIER_GLOW[tier]}">{belt_svg(tier)}</span>'


def ring(img: str, tier: int | None) -> str:
    """A student's photo inside the color ring of their level title, with the title's badge icon at the lower right."""
    if tier is None:
        return img
    return (f'<span class="ring t{tier}" style="--ring:{TIER_COLORS[tier]};--glow:{TIER_GLOW[tier]}" title="{db.LEVEL_TITLES[tier]}">'
            f'{img}{tier_icon(tier)}</span>')


def title_tag(lvl: dict) -> str:
    t = lvl["tier"]
    return (f'<span class="tier-tag t{t}" style="--ring:{TIER_COLORS[t]};--glow:{TIER_GLOW[t]};--ink:{TIER_INK[t]}">'
            f'Level {lvl["level"]} {escape(lvl["title"])}</span>')


def level_text(xp: int) -> str:
    info = db.level_info(xp)
    return f"Level {info['level']} {info['title']}"


def play_text(r: dict) -> str:
    """Under a name on a game leaderboard: still playing (points after the last chapter) or plays so far."""
    if r.get("playing"):
        return "playing now" + (f", {r['plays']} play(s) before" if r.get("plays") else "")
    return f"{r['plays']} play(s)"


def short_date(ts: int) -> str:
    return datetime.fromtimestamp(ts, db.PH).strftime("%b %d")


def period_window(choice, year: dict) -> tuple[tuple[int, int], dict]:
    """(window, school year it belongs to) for a period choice: "year", 1, 2, 3 (a trimester) or "last"."""
    if choice == "last":
        last = db.calendar(year.get("teacher_id"), year["start"] - 86400)
        return db.year_window(last), last
    if choice in (1, 2, 3):
        t = db.terms(year)[choice - 1]
        return (t["start"], t["end"]), year
    return db.year_window(year), year


def period_pick(key: str, year: dict):
    """Picker for the leaderboard period: the current trimester first. Returns (choice, window, its school year)."""
    now = db.current_term(year)["n"]
    tl = {t["n"]: t for t in db.terms(year)}
    opts = [now] + [n for n in (1, 2, 3) if n != now] + ["year", "last"]
    names = {**{n: f"Trimester {n} ({short_date(tl[n]['start'])} to {short_date(tl[n]['end'] - 86400)})"
                + (" - now" if n == now else "") for n in (1, 2, 3)},
             "year": f"Whole {year['name'].lower()}", "last": "Last school year"}
    choice = st.selectbox("Period", opts, format_func=names.get, key=key)
    window, y = period_window(choice, year)
    return choice, window, y


def section_pick(key: str, sections: list[dict], mine: str | None = None) -> str | None:
    """Radio to show the whole class or one section. Returns the section id, or None for all sections.
    For a student, `mine` is their own section, which comes first."""
    if not sections:
        return None
    if mine:
        own = next((x for x in sections if x["id"] == mine), None)
        if not own:
            return None
        opts, names = [mine, None], {mine: f"My section ({own['name']})", None: "All sections"}
    else:
        opts = [None] + [x["id"] for x in sections]
        names = {None: "All sections", **{x["id"]: x["name"] for x in sections}}
    return st.radio("Show", opts, format_func=names.get, horizontal=True, key=key, label_visibility="collapsed")


# ---------------------------------------------------------------- style
st.markdown("""<style>
.block-container { padding-top: 4.5rem; max-width: 1100px; }  /* clear of the top bar (and the phone Menu button) */
.lgm-hero { background: linear-gradient(135deg, #0038A8, #F9423A); color: #fff; padding: 1.3rem 1.8rem; border-radius: 16px; margin-bottom: 1rem; }
.lgm-hero h1 { color: #fff; margin: 0; font-size: 2rem; } .lgm-hero p { margin: .3rem 0 0; opacity: .92; }
div[role="radiogroup"] { gap: .5rem; flex-wrap: wrap; }
div[role="radiogroup"] label { background: #f3f4f6; border-radius: 999px; padding: .45rem 1.2rem !important; font-weight: 700; cursor: pointer; }
div[role="radiogroup"] label:has(input:checked) { background: linear-gradient(135deg, #0038A8, #2563c9); color: #fff; }
div[role="radiogroup"] label:has(input:checked) p { color: #fff !important; }
div[role="radiogroup"] label > div:first-child { display: none; }
[data-testid="stSidebar"] { background: linear-gradient(180deg, #0b1f4d, #002a80); }
[data-testid="stSidebar"] div[role="radiogroup"] { flex-direction: column; gap: .4rem; }
[data-testid="stSidebar"] div[role="radiogroup"] label { width: 100%; background: rgba(255,255,255,.1); color: #fff; border-radius: 12px; }
[data-testid="stSidebar"] div[role="radiogroup"] label p { color: #fff !important; font-size: 1rem; }
[data-testid="stSidebar"] div[role="radiogroup"] label:has(input:checked) { background: linear-gradient(135deg, #F9423A, #f97316); }
.side-brand { color: #fff; font-size: 1.6rem; font-weight: 900; margin: 0 0 .8rem .3rem; letter-spacing: .02em; }
/* Phones: the side menu is a drawer that opens from a "Menu" button with the usual three-line (hamburger) icon */
@media (max-width: 767px) {
  [data-testid="stExpandSidebarButton"] { display: inline-flex; align-items: center; gap: .45rem; width: auto; height: auto;
    padding: .45rem .85rem .45rem .7rem; border-radius: 999px; background: #0038A8; color: #fff; font-weight: 800;
    box-shadow: 0 2px 8px rgba(0,56,168,.35); }
  [data-testid="stExpandSidebarButton"] [data-testid="stIconMaterial"] { display: none; }
  [data-testid="stExpandSidebarButton"]::before { content: ""; width: 18px; height: 14px;
    background: linear-gradient(#fff 0 0) top / 100% 2.5px no-repeat, linear-gradient(#fff 0 0) center / 100% 2.5px no-repeat,
                linear-gradient(#fff 0 0) bottom / 100% 2.5px no-repeat; }
  [data-testid="stExpandSidebarButton"]::after { content: "Menu"; font-size: .95rem; }
  [data-testid="stSidebar"] { box-shadow: 8px 0 30px rgba(0,0,0,.35); }
}
.st-key-mobile_nav_js { display: none; }
.code-card { background: #111827; color: #fff; border-radius: 16px; padding: 1.2rem 1.6rem; text-align: center; }
.code-card .code { font-size: 3.4rem; font-weight: 900; letter-spacing: .25em; color: #fde68a; font-family: ui-monospace, monospace; }
.code-card p { margin: .2rem 0; opacity: .85; }
.lb { display: flex; flex-direction: column; gap: .35rem; margin-bottom: 1rem; }
.lb-row { display: flex; align-items: center; gap: .8rem; background: #f8fafc; border-radius: 12px; padding: .55rem .9rem; }
.lb-row.me { background: #e6edfa; outline: 2px solid #2563c9; }
.lb-row b { font-size: 1.15rem; } .lb-unit { color: #6b7280; font-size: .85rem; width: 2.4rem; }
.lb-name { flex: 1; font-weight: 700; } .lb-name small { display: block; font-weight: 400; color: #6b7280; }
.lb-medal, .lb-rank { width: 2rem; height: 2rem; border-radius: 50%; display: grid; place-items: center; font-weight: 900; flex-shrink: 0; }
.lb-medal.gold { background: linear-gradient(135deg, #fde047, #ca8a04); color: #422006; box-shadow: 0 0 10px #facc15; }
.lb-medal.silver { background: linear-gradient(135deg, #f1f5f9, #94a3b8); color: #1e293b; }
.lb-medal.bronze { background: linear-gradient(135deg, #fdba74, #c2410c); color: #431407; }
.lb-rank { background: #e5e7eb; color: #374151; }
.lb-empty { background: #f8fafc; border-radius: 12px; padding: 1rem; text-align: center; color: #6b7280; margin-bottom: 1rem; }
.player-card { margin-bottom: .6rem; background: linear-gradient(135deg, #0b1f4d, #002a80); color: #fff; border-radius: 16px; padding: 1rem 1.4rem; display: flex; gap: 1.4rem; align-items: center; flex-wrap: wrap; }
.player-card .lvl { width: 4.2rem; height: 4.2rem; border-radius: 50%; background: linear-gradient(135deg, #facc15, #f97316); color: #431407; display: grid; place-items: center; font-size: 1.7rem; font-weight: 900; box-shadow: 0 0 18px rgba(250,204,21,.6); }
.player-card .sec { display: inline-block; background: rgba(255,255,255,.16); border-radius: 999px; padding: .05rem .6rem; margin: .2rem .3rem .2rem 0; font-size: .8rem; font-weight: 700; }
.player-card .who { flex: 1; min-width: 180px; } .player-card .who b { font-size: 1.3rem; } .player-card .who div { opacity: .9; }
.xpbar { height: 12px; background: rgba(255,255,255,.2); border-radius: 999px; overflow: hidden; margin-top: .4rem; }
.xpbar div { height: 100%; background: linear-gradient(90deg, #facc15, #f97316); border-radius: 999px; }
.st-key-pcard { background: linear-gradient(135deg, #0b1f4d, #002a80); border-radius: 16px; padding: 1rem 1.2rem; margin-bottom: .6rem; }
.st-key-pcard .player-card { background: none; padding: 0; margin: 0; border-radius: 0; }
.st-key-pcard [data-testid="stMarkdownContainer"] { margin-bottom: 0; }  /* keeps the photo centered top to bottom */
.st-key-pcard .player-card .who b { font-size: 1.8rem; line-height: 1.15; }
.st-key-pcard [data-testid="stColumn"]:last-child { padding-left: 1rem; }  /* room between the counts and the buttons */
@media (max-width: 640px) {  /* phone: the buttons stack under the counts */
  /* photo and name side by side, centered; the counts get their own centered row */
  .st-key-pcard .player-card { display: grid; grid-template-columns: 6rem minmax(0, 13.5rem); justify-content: center; align-items: center; gap: .9rem 1rem; }
  .st-key-pcard .player-card .who { min-width: 0; }
  .st-key-pcard .player-card .who b { font-size: 1.5rem; }
  .st-key-pcard .stats { grid-column: 1 / -1; justify-content: center; }
  .st-key-pcard [data-testid="stColumn"]:last-child { padding-left: 0; padding-top: 1.6rem; }
}
.st-key-pcard .stButton button { background: rgba(255,255,255,.12); color: #fff; border: 1px solid rgba(255,255,255,.45); white-space: nowrap; }
.st-key-pcard .stButton button:hover { background: rgba(255,255,255,.24); color: #fff; border-color: #fff; }
.st-key-pcard .stButton button[kind="primary"] { background: #F9423A; border-color: #F9423A; }
.stats { display: flex; flex-wrap: nowrap; gap: 1.4rem; align-items: center; }
.stat { text-align: center; min-width: 4.5rem; } .stat b { display: block; font-size: 1.5rem; } .stat span { font-size: .8rem; opacity: .8; }
.badges { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: .6rem; margin-bottom: 1rem; }
.bdg { border-radius: 14px; padding: .8rem; text-align: center; background: #fef3c7; border: 2px solid #f59e0b; }
.bdg.locked { background: #f3f4f6; border-color: #e5e7eb; color: #9ca3af; }
.bdg b { display: block; } .bdg small { display: block; margin-top: .2rem; }
.bdg .ic { width: 2.2rem; height: 2.2rem; margin: 0 auto .3rem; border-radius: 50%; background: linear-gradient(135deg, #facc15, #f97316); }
.bdg.locked .ic { background: #d1d5db; }
.lb-av { border-radius: 50%; flex-shrink: 0; }
.player-card .hero-pic { width: 5.2rem; height: 5.2rem; flex-shrink: 0; }
.player-card .lvl { background: var(--ring, #facc15); color: var(--ink, #fff); box-shadow: 0 0 0 2px rgba(255,255,255,.75), 0 0 16px var(--glow, #facc15); }
.ring { position: relative; display: inline-grid; place-items: center; flex-shrink: 0; border-radius: 50%; padding: 3px;
  background: var(--ring); box-shadow: 0 0 0 1px rgba(255,255,255,.8); }
.ring img { position: relative; display: block; border: 2px solid #fff; border-radius: 50%; }
.ring.t0 { background: #cbd5e1; }
.ring.t3, .ring.t4 { box-shadow: 0 0 0 1px rgba(255,255,255,.8), 0 0 7px var(--glow); }
.ring.t5, .ring.t6, .ring.t7, .ring.t8 { padding: 4px; box-shadow: 0 0 0 1.5px rgba(255,255,255,.85), 0 0 12px var(--glow); }
.ring.t9 { padding: 4px; background: none; box-shadow: 0 0 16px #facc15, 0 0 30px rgba(249,66,58,.45); }
.ring.t9::before { content: ""; position: absolute; inset: 0; border-radius: 50%;
  background: conic-gradient(#facc15, #F9423A, #facc15, #b45309, #facc15); animation: ringspin 3s linear infinite; }
@keyframes ringspin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .ring.t9::before { animation: none; } }
.tier-tag { display: inline-block; border-radius: 999px; padding: .1rem .7rem; margin-top: .25rem; font-size: .85rem; font-weight: 800;
  color: var(--ink, #fff); background: var(--ring); box-shadow: 0 0 0 1px rgba(255,255,255,.6); }
.tier-tag.t9 { background: linear-gradient(90deg, #facc15, #fb923c, #facc15); }
.tier-ladder { display: grid; grid-template-columns: repeat(auto-fill, minmax(120px, 1fr)); gap: .5rem; margin: .4rem 0 1rem; }
.tier-step { display: flex; flex-direction: column; align-items: center; text-align: center; padding: .5rem; border-radius: 12px; background: #f8fafc; border: 2px solid transparent; }
.tier-ic { position: absolute; right: -10%; bottom: -10%; width: 48%; height: 48%; min-width: 21px; min-height: 21px;
  display: grid; place-items: center; border-radius: 50%; background: #f1f5f9; border: 2px solid var(--glow);
  box-shadow: 0 1px 4px rgba(0,0,0,.35); box-sizing: border-box; }
.tier-ic svg { width: 92%; height: 92%; display: block; }
.tier-ic.big { position: static; width: 3rem; height: 3rem; margin-bottom: .3rem; }
.tier-step small { color: #6b7280; } .tier-step.now { border-color: var(--glow); background: #fff; box-shadow: 0 0 10px var(--glow); }
.tier-step.ahead { opacity: .45; }
.me-box { display: flex; flex-direction: column; align-items: center; text-align: center; gap: .3rem; margin-bottom: .5rem; }
.me-box > b { font-size: 1.15rem; line-height: 1.2; } .me-box > span:last-child:not(.tier-tag) { color: #6b7280; font-size: .9rem; }
.me-box .tier-tag { margin-top: 0; }
.player-card > img.hero-pic { border: 3px solid #fff; box-shadow: 0 0 14px rgba(255,255,255,.35); }
.teacher-tag { display: inline-block; border-radius: 999px; padding: .1rem .7rem; margin-top: .25rem; font-size: .85rem; font-weight: 800; background: #F9423A; color: #fff; }
.hero-show { display: flex; gap: 1.2rem; align-items: center; background: linear-gradient(135deg, #0b1f4d, #002a80); color: #fff; border-radius: 16px; padding: 1rem 1.4rem; margin-bottom: .8rem; }
.hero-show b { font-size: 1.4rem; } .hero-show .tag { display: inline-block; border-radius: 999px; padding: .1rem .7rem; font-size: .8rem; font-weight: 800; color: #fff; margin-top: .3rem; }
</style>""", unsafe_allow_html=True)

# Phones: picking a page in the menu, or tapping outside it, closes the drawer like a website's menu.
with st.container(key="mobile_nav_js"):
    components.html("""<script>
const P = window.parent, D = P.document;
if (!P.__mathlaroNav) {
  P.__mathlaroNav = true;
  const open = () => D.querySelector('[data-testid="stSidebar"]')?.getAttribute('aria-expanded') === 'true';
  let waiting = false;  // one tap fires two clicks (the label and its radio button): close only once
  const close = (ms = 0) => {
    if (waiting) return;
    waiting = true;
    setTimeout(() => { waiting = false; const b = D.querySelector('[data-testid="stSidebarCollapseButton"] button');
                       if (b && open()) b.click(); }, ms);
  };
  D.addEventListener('click', e => {
    if (P.innerWidth >= 768 || !open()) return;
    if (e.target.closest('[data-testid="stSidebar"] [role="radiogroup"] label')) close(250);
    else if (!e.target.closest('[data-testid="stSidebar"], [data-testid="stExpandSidebarButton"]')) close();
  }, true);
}
</script>""", height=0)


AI_PICKS = "Let the AI choose the best games (recommended)"
AI_PICKS_NOTE = ("AI's choice: pick, for each chapter, the game type that best fits its skill, the grade and "
                 "the kind of answer (for example tindahan or bayong for money, anggulo or pamaypay for angles, "
                 "number_jump or niyog for a number line, geoboard or baldosa for area and perimeter, "
                 "manipulatives or abakus for place value or fractions, an arcade game for quick multiple-choice practice, story_quest for "
                 "word problems and typed answers). Use at least two different types. Any of: ")
GAME_STYLES = {  # shown name: (game_type, what it is and which lessons it fits)
    "Story quest": ("story_quest", "story questions with typed answers and number lines. Any lesson."),
    "Platform run": ("platform_run", "run and jump into the block with the right answer. Any lesson."),
    "Meteor blaster": ("meteor_blaster", "zap the falling meteor with the right answer. Any lesson."),
    "Habulan sa Barangay (maze)": ("maze_chase", "move a carabao through a maze, dodge the chickens and eat the right answer. Any lesson."),
    "Jeepney Rush": ("jeepney_rush", "steer the jeepney into the lane with the right answer. Any lesson."),
    "Tindahan (sari-sari store)": ("tindahan", "pay and give change with peso coins and bills. Grades 1 to 4: money, adding and subtracting."),
    "Manipulatives": ("manipulatives", "build answers with walis tingting bundles or cut a bibingka. Place value, regrouping, fractions."),
    "Anggulo (angles)": ("anggulo", "turn a ray on a protractor to make the angle. Angles, triangles, circles and arcs."),
    "Lukso sa Number Line": ("number_jump", "tap where the frog should jump on the number line. Fractions, decimals, integers."),
    "Geoboard / Bakod": ("geoboard", "stretch a band around pegs to build a shape. Area and perimeter."),
    "Ulan ng Barya (coin catch)": ("bayong", "catch falling coins and bills to fill a bayong with the exact amount. Money, adding and subtracting."),
    "Abakus at Tsokolate": ("abakus", "slide abacus beads, or break chocolate bars into equal pieces. Place value, regrouping, fractions."),
    "Pamaypay (fan angles)": ("pamaypay", "open a folding fan section by section to make the angle. Angles and angle pairs."),
    "Akyat sa Niyog": ("niyog", "climb a coconut tree that is a standing number line. Integers, decimals, fractions, temperatures."),
    "Baldosa (floor tiles)": ("baldosa", "lay square tiles to build a floor. Area and perimeter of rectangles and squares."),
}


def hero(subtitle: str) -> None:
    st.markdown(f'<div class="lgm-hero"><h1>MathLaro</h1><p>{escape(subtitle)}</p></div>', unsafe_allow_html=True)


def recovery_code_box(code: str, used: bool = False) -> None:
    """Shows a teacher's recovery code once."""
    st.warning(("Your old recovery code no longer works. Here is your new one. " if used else
                "If you forget your password, this code lets you set a new one. ") +
               "Write it down or keep it somewhere safe. **It is shown only once.**")
    st.code(code, language=None)


def password_box(user: dict) -> None:
    """Change my password (everyone), and the recovery code (teachers)."""
    with st.expander("Change my password"):
        with st.form("change_pw", clear_on_submit=True):
            old = st.text_input("Current password", type="password")
            n1 = st.text_input("New password", type="password")
            n2 = st.text_input("New password again", type="password")
            if st.form_submit_button("Change password"):
                try:
                    if not db.login(user["username"], old):
                        st.error("Your current password is not right.")
                    elif n1 != n2:
                        st.error("The two new passwords are not the same.")
                    else:
                        user["session_ver"] = db.change_password(user["id"], n1)
                        st.success("Password changed. Other devices signed in to your account are logged out.")
                except ValueError as e:
                    st.error(str(e))
    if user["role"] == "teacher":
        with st.expander("Recovery code (if you forget your password)"):
            st.caption("You have a recovery code." if db.has_recovery_code(user["id"]) else
                       "You have no recovery code yet. Make one so you can get back in if you forget your password.")
            if st.button("Make a new recovery code"):
                st.session_state.new_recovery = db.new_recovery_code(user["id"])
                st.rerun()


def profile_page(user: dict, level: dict | None = None) -> None:
    """Everyone's profile: a display name and their own photo (their initials until they upload one).
    level: the student's level_info, shown under their name (None for teachers)."""
    teacher = user["role"] == "teacher"
    who = "Teacher" if teacher else title_tag(level) if level else "Student"
    pic = avatars.user_img(user, 110)
    st.markdown(f'''<div class="hero-show">{ring(pic, level["tier"]) if level else pic}<div><div>Your profile</div>
        <b>{escape(user["name"])}</b><div>{who}</div></div></div>''', unsafe_allow_html=True)
    if level:  # every title and its color; the ones still ahead are faded
        steps = "".join(f'<div class="tier-step{" now" if i == level["tier"] else " ahead" if i > level["tier"] else ""}" '
                        f'style="--ring:{c};--glow:{TIER_GLOW[i]}">{tier_icon(i, "tier-ic big")}<b>{t}</b><small>Levels {2 * i + 1}-{2 * i + 2}</small></div>'
                        for i, (t, c) in enumerate(zip(db.LEVEL_TITLES, TIER_COLORS)))
        st.markdown(f'<div class="tier-ladder">{steps}</div>', unsafe_allow_html=True)
    with st.form("profile_name"):
        a, b = st.columns([4, 1], vertical_alignment="bottom")
        new_name = a.text_input("Name students see" if teacher else "Name shown on leaderboards",
                                value=user["name"], max_chars=40)
        if b.form_submit_button("Save name", width="stretch"):
            try:
                db.update_profile(user["id"], new_name, user.get("avatar") or "")
                user["name"] = new_name.strip()[:40]
                st.toast("Name saved")
                st.rerun()
            except ValueError as e:
                st.error(str(e))
    st.subheader("Profile photo")
    st.caption("Upload a photo of yourself (JPG or PNG). It is cut into a square and made small. "
               "Until you upload one, your initials are shown." +
               ("" if teacher else " Your classmates see it on the leaderboards, so use a photo you are happy to share."))
    up = st.file_uploader("Photo", type=["jpg", "jpeg", "png"], key="t_photo", label_visibility="collapsed")
    a, b = st.columns(2)
    if up is not None and a.button("Use this photo", type="primary", width="stretch"):
        try:
            photo = avatars.photo_from_upload(up.getvalue())
            db.update_photo(user["id"], photo)
            user["photo"] = photo
            st.session_state.pop("t_photo", None)
            st.toast("Photo saved")
            st.rerun()
        except ValueError as e:
            st.error(str(e))
    if user.get("photo") and b.button("Remove my photo", width="stretch"):
        db.update_photo(user["id"], "")
        user["photo"] = ""
        st.rerun()


def my_section_box(user: dict) -> None:
    """Student: see their section, and join one with the code from the teacher."""
    st.subheader("My section")
    mine = db.student_sections(user["id"])
    if mine:
        st.markdown("You are in: " + "; ".join(f"**{escape(s['name'])}** ({escape(s['teacher'])})" for s in mine))
    else:
        st.markdown("You are not in a section yet.")
    with st.form("my_section", clear_on_submit=True):
        a, b = st.columns([4, 1], vertical_alignment="bottom")
        code = a.text_input("Section code from your teacher", max_chars=12, placeholder="e.g. K7Q2PX")
        if b.form_submit_button("Join", width="stretch") and code.strip():
            try:
                joined = db.join_by_code(user["id"], code)
                st.toast(f"You joined {joined['section']}" if "section" in joined else f"You joined {joined['title']}")
                st.rerun()
            except ValueError as e:
                st.error(str(e))
    st.caption("You have one section for each teacher. A new code from the same teacher moves you there.")


def school_year_box(teacher_id: str) -> None:
    """Where a teacher sets the start of the school year and of trimesters 2 and 3."""
    year = db.calendar(teacher_id)
    now = db.current_term(year)
    st.subheader("School year and trimesters")
    st.markdown(f"**{year['name']}**, now in **{now['name']}**. Each trimester has its own leaderboard, and "
                "points and levels start over at 0 when a new school year begins (older scores are kept but no "
                "longer count). " + ("" if year["custom"] else "These are the usual DepEd dates; change them to "
                                     "match your school."))
    if st.session_state.pop("sy_saved", None):
        st.success("School year dates saved.")
    day = lambda ts: datetime.fromtimestamp(ts, db.PH).date()
    with st.form("school_year"):
        a, b, c = st.columns(3)
        start = a.date_input("School year starts (Trimester 1)", day(year["start"]))
        t2 = b.date_input("Trimester 2 starts", day(year["t2"]))
        t3 = c.date_input("Trimester 3 starts", day(year["t3"]))
        st.caption(f"Trimester 3 runs until the next school year starts (about {short_date(year['end'])}).")
        if st.form_submit_button("Save dates"):
            ts = lambda d: db._ts(d.year, d.month, d.day)
            try:
                db.save_calendar(teacher_id, ts(start), ts(t2), ts(t3))
                st.session_state.sy_saved = True
                st.rerun()
            except ValueError as e:
                st.error(str(e))


def start_over_box(teacher_id: str) -> None:
    """Puts every student back to 0 points on this teacher's games (after a typed confirmation)."""
    if st.session_state.pop("reset_done", None):
        st.success("Done. Every student starts at 0 points and from Chapter 1 on your games.")
    with st.expander("Start everyone over (0 points, from Chapter 1)"):
        st.warning("This deletes, for good, every student's points, answers, quiz results and saved chapters on "
                   "all your games. Leaderboards and your dashboard start empty. Student accounts, photos, sections "
                   "and joined games stay. This cannot be undone.")
        with st.form("start_over", clear_on_submit=True):
            word = st.text_input("Type START OVER to confirm")
            if st.form_submit_button("Start everyone over", type="primary"):
                if word.strip().upper() == "START OVER":
                    db.reset_scores(teacher_id)
                    st.session_state.reset_done = True
                    st.rerun()
                else:
                    st.error("Type START OVER exactly to confirm.")


def sections_page(teacher_id: str) -> None:
    """Make sections (class groups) and put students in them."""
    st.markdown("Make one section for each class you handle, e.g. **Grade 5 - Sampaguita**. Give each section "
                "its code: students type it in **Join a game** to put themselves in that section. You can also "
                "put students in a section yourself below.")
    with st.form("new_section", clear_on_submit=True):
        a, b = st.columns([4, 1], vertical_alignment="bottom")
        name = a.text_input("New section name", max_chars=40, placeholder="e.g. Grade 5 - Sampaguita")
        if b.form_submit_button("Add section", type="primary", width="stretch"):
            try:
                db.create_section(teacher_id, name)
                st.toast("Section added")
            except ValueError as e:
                st.error(str(e))
    sections = db.teacher_sections(teacher_id)
    if not sections:
        st.info("No sections yet. Add your first one above.")
    for sec in sections:
        with st.container(border=True):
            a, b, c = st.columns([3, 2, 1], vertical_alignment="center")
            a.markdown(f"**{escape(sec['name'])}**  \n{sec['students']} student{'s' if sec['students'] != 1 else ''}")
            b.markdown(f"Section code: **{sec['code']}**")
            with c.popover("Edit", width="stretch"):
                new = st.text_input("Rename", value=sec["name"], key=f"ren-{sec['id']}", max_chars=40)
                if st.button("Save name", key=f"rens-{sec['id']}"):
                    try:
                        db.rename_section(teacher_id, sec["id"], new)
                        st.rerun()
                    except ValueError as e:
                        st.error(str(e))
                st.caption("Deleting a section keeps its students and all their scores. They just have no section.")
                if st.button("Delete section", key=f"del-{sec['id']}"):
                    db.delete_section(teacher_id, sec["id"])
                    st.rerun()

    students = db.teacher_students(teacher_id)
    st.subheader("Students")
    if not students:
        st.info("No students yet. Students show here after they join one of your games or sections.")
        return
    none = "No section"
    by_name = {s["name"]: s["id"] for s in sections}
    table = pd.DataFrame([{"Student": r["name"], "Username": r["username"], "Section": r["section"] or none,
                           "Dropped": r["dropped"]} for r in students])
    if not sections:
        table = table.drop(columns="Section")
    st.caption(("Change a student's section in the Section column (one section each). " if sections else
                "Add a section above to sort students into classes. ") +
               "Tick **Dropped** for a student who left your class: they are hidden from your dashboard and data. "
               "Nothing is deleted, so you can untick it later. Then click Save.")
    edited = st.data_editor(table, hide_index=True, width="stretch", key="sec_editor", disabled=["Student", "Username"],
                            column_config={"Section": st.column_config.SelectboxColumn(options=[*by_name, none], required=True),
                                           "Dropped": st.column_config.CheckboxColumn(width="small")})
    moved = [(r, new) for r, new in zip(students, edited["Section"]) if new != (r["section"] or none)] \
        if sections else []
    drops = [(r, bool(v)) for r, v in zip(students, edited["Dropped"]) if bool(v) != r["dropped"]]
    n = len(moved) + len(drops)
    if st.button(f"Save ({n} change{'s' if n != 1 else ''})", type="primary", disabled=not n):
        for r, new in moved:
            db.set_section(teacher_id, r["student_id"], by_name.get(new))
        for r, v in drops:
            db.set_dropped(teacher_id, r["student_id"], v)
        st.session_state.pop("sec_editor", None)
        st.toast("Saved")
        st.rerun()
    gone = [r["name"] for r in students if r["dropped"]]
    if gone:
        st.caption(f"Dropped ({len(gone)}): " + ", ".join(gone))

    st.subheader("Forgot password")
    in_sections = [r for r in students if r["section_id"]]
    st.caption("A student in one of your sections who forgot their password: choose them and click Reset. Give "
               "them the temporary password in person. It works for 24 hours, and they must choose a new password "
               "when they log in with it. Their old password stops working, and they see that you reset it.")
    with st.form("reset_pw"):
        a, b = st.columns([4, 1], vertical_alignment="bottom")
        who = a.selectbox("Student", [r["student_id"] for r in in_sections], index=None,
                          placeholder="Choose a student in your sections",
                          format_func={r["student_id"]: f"{r['name']} ({r['username']})" for r in in_sections}.get)
        if b.form_submit_button("Reset", width="stretch") and who:
            try:
                temp = db.reset_student_password(teacher_id, who)
                name = next(r["name"] for r in students if r["student_id"] == who)
                st.success(f"Temporary password for **{escape(name)}**:")
                st.code(temp, language=None)
            except ValueError as e:
                st.error(str(e))


def delete_account_box(user: dict) -> None:
    """Delete my account, with safeguards: a warning, the username typed, the password, and a tick box."""
    st.divider()
    with st.expander("Delete my account"):
        if user["role"] == "teacher":
            games = db.teacher_games(user["id"])
            st.error(f"This deletes your account **and your {len(games)} game{'s' if len(games) != 1 else ''}**, "
                     "their codes, every student score in them, and your sections. Your students keep their own "
                     "accounts. **This cannot be undone.** Download your data from the Class dashboard first "
                     "if you want to keep it.")
        else:
            st.error("This deletes your account, your photo, XP, trophies, scores and saved progress. "
                     "**This cannot be undone.**")
        with st.form("delete_account", clear_on_submit=True):
            typed = st.text_input(f"Type your username ({user['username']}) to confirm")
            pw = st.text_input("Your password", type="password")
            sure = st.checkbox("I understand that my account will be deleted forever.")
            if st.form_submit_button("Delete my account forever"):
                if typed.strip().lower() != user["username"]:
                    st.error("The username does not match. Your account was not deleted.")
                elif not sure:
                    st.error("Tick the box to confirm. Your account was not deleted.")
                elif not db.login(user["username"], pw):
                    st.error("Wrong password. Your account was not deleted.")
                else:
                    db.delete_account(user["id"])
                    logout()
                    st.session_state.account_deleted = True
                    st.rerun()


SUGGESTED = ["Who needs help the most, and with what?",
             "Which skills should I re-teach this week?",
             "What mistakes are students making on the hardest questions?",
             "Make a plan for small-group re-teaching.",
             "Who improved the most?"]


def class_assistant(data: dict) -> None:
    """Chat where the teacher asks Claude about the class data shown in the dashboard."""
    st.divider()
    st.subheader("Ask MathLaro AI about your class")
    st.caption("Ask anything about progress, weak skills or mistakes, in English or Filipino. The AI reads the "
               "dashboard data above (scores and answers) and answers from it. Student names are replaced with "
               "\"Student 1, Student 2...\" before anything is sent to the AI, and put back in the answer you see. "
               f"Check important decisions against the dashboard. You can ask {db.ai_left(user['id'], 'question')} "
               "more question(s) today.")
    game_pick, sec_pick = st.session_state.get("dash_game", "all"), st.session_state.get("dash_section", "all")
    scope = "all games" if game_pick == "all" or data["roster"].empty else f"game: {data['roster'].title.iloc[0]}"
    if sec_pick != "all":
        scope += ", students with no section" if sec_pick == dashboard.NO_SECTION else \
            f", section: {next((s['name'] for s in db.teacher_sections(user['id']) if s['id'] == sec_pick), '')}"
    chat_key = f"ai_chat_{game_pick}_{sec_pick}"
    chat = st.session_state.setdefault(chat_key, [])
    for m in chat:
        with st.chat_message(m["role"]):
            st.markdown(m["content"])
    picked = None
    if not chat:
        cols = st.columns(len(SUGGESTED))
        for i, (c, q) in enumerate(zip(cols, SUGGESTED)):
            if c.button(q, key=f"sugg-{i}", width="stretch"):
                picked = q
    with st.container():  # inside a container the chat box stays in place (no jump to the page bottom)
        typed = st.chat_input("Ask about your students, e.g. Sino ang nahihirapan sa fractions?")
    question = typed or picked
    if chat and st.button("Clear chat", key="ai_clear"):
        st.session_state[chat_key] = []
        st.rerun()
    if not question:
        return
    try:
        db.use_ai(user["id"], "question")
    except ValueError as e:
        st.warning(str(e))
        return
    with st.chat_message("user"):
        st.markdown(question)
    students = dashboard.students_table(data)
    names = class_ai.alias_map(students.Student)  # real names never leave the app
    context = class_ai.class_context(data, students, mapping=names)
    with st.chat_message("assistant"):
        try:
            answer = st.write_stream(class_ai.ask(question, chat, context, scope, mapping=names))
        except anthropic.AuthenticationError:
            st.error("The Claude API key is missing or invalid. Add ANTHROPIC_API_KEY to the app's secrets.")
            return
        except anthropic.RateLimitError:
            st.error("Too many requests right now. Wait a minute and try again.")
            return
        except anthropic.APIConnectionError:
            st.error("Could not reach the Claude API. Check the internet connection.")
            return
        except Exception as e:  # noqa: BLE001 - details go to the log, not the screen
            log.exception("class assistant failed")
            st.error("No Claude API key found. Add ANTHROPIC_API_KEY to the app's secrets." if "api_key" in str(e).lower()
                     else "The AI could not answer right now. Try again in a minute.")
            return
    chat += [{"role": "user", "content": question}, {"role": "assistant", "content": answer}]


seed_sample()
user = st.session_state.get("user")

# ================================================================ sign in
if not user:
    hero("Learn math through Filipino story games. Teachers make games, students play and climb the leaderboard.")
    if st.session_state.pop("account_deleted", False):
        st.success("Your account has been deleted.")
    if st.session_state.pop("signed_out_note", False):
        st.info("You were logged out because your password was changed. Log in again.")
    who = st.radio("I am a", ["Student", "Teacher"], horizontal=True, key="who")
    role = who.lower()
    left, right = st.columns(2)
    with left, st.form("login"):
        st.subheader(f"{who} log in")
        u = st.text_input("Username")
        p = st.text_input("Password", type="password")
        if st.form_submit_button("Log in", type="primary", width="stretch"):
            wait = db.login_wait(u)
            found = None if wait else db.login(u, p)
            if wait or (not found and db.login_wait(u)):
                wait = wait or db.login_wait(u)
                st.error(f"Too many wrong tries. Wait {max(1, round(wait / 60))} minute"
                         f"{'s' if round(wait / 60) > 1 else ''} and try again.")
            elif not found and db.temp_expired(u):
                st.error("That temporary password is more than a day old. Ask your teacher for a new one.")
            elif not found:
                st.error("Wrong username or password.")
            elif found["role"] != role:
                st.error(f"This is a {found['role']} account. Choose \"{found['role'].title()}\" above.")
            else:
                st.session_state.user = found
                st.rerun()
    with left, st.expander("Forgot your password?"):
        if role == "student":
            st.markdown("Ask your teacher. In **My sections**, your teacher can give you a temporary password. "
                        "Log in with it, then choose a new password.")
        else:
            st.markdown("Use the **recovery code** you saved when you made your account.")
            with st.form("recover", clear_on_submit=True):
                ru = st.text_input("Username", key="rec_user")
                rc = st.text_input("Recovery code", placeholder="XXXX-XXXX-XXXX", key="rec_code")
                rp = st.text_input("New password", type="password", key="rec_pw")
                rp2 = st.text_input("New password again", type="password", key="rec_pw2")
                if st.form_submit_button("Set my new password", width="stretch"):
                    try:
                        if rp != rp2:
                            st.error("The two passwords are not the same.")
                        elif (fresh := db.reset_with_recovery(ru, rc, rp)) is None:
                            st.error("That username and recovery code do not match.")
                        else:
                            st.success("Your password is changed. You can log in now.")
                            recovery_code_box(fresh, used=True)
                    except ValueError as e:
                        st.error(str(e))
            st.caption("Lost the code too? Ask the person who runs this app.")
    with right, st.form("signup"):
        st.subheader(f"New {role}? Create an account")
        n = st.text_input("Your name" if role == "student" else "Your name (students will see it)",
                          placeholder="e.g. Juan Dela Cruz" if role == "student" else "e.g. Ms. Reyes")
        u2 = st.text_input("Choose a username", placeholder="letters and numbers, no spaces")
        p2 = st.text_input("Choose a password", type="password", help=f"At least {db.MIN_PASSWORD} characters. Write it down!")
        sec_code = st.text_input("Section code (optional)", max_chars=12, placeholder="e.g. K7Q2PX",
                                 help="Your teacher gives your class a code. You can also add it later.") \
            if role == "student" else ""
        signup_code = os.environ.get("TEACHER_SIGNUP_CODE", "").strip()
        tcode = st.text_input("Teacher sign-up code", type="password",
                              help="Ask the person who runs this app.") if role == "teacher" and signup_code else ""
        if role == "teacher" and not signup_code:
            st.caption("Teacher sign-up is turned off. Ask the person who runs this app to set it up.")
        if st.form_submit_button("Create account", width="stretch", disabled=role == "teacher" and not signup_code):
            if role == "teacher" and not hmac.compare_digest(tcode.strip().encode(), signup_code.encode()):
                st.error("That teacher sign-up code is not right.")
            else:
                try:
                    if sec_code.strip() and not db.find_section(sec_code):
                        raise ValueError("No section has that code. Check it with your teacher, or leave it empty.")
                    new_user = db.create_user(u2, n, p2, role)
                    new_user["session_ver"] = 0
                    st.session_state.user = new_user
                    if role == "teacher":
                        st.session_state.new_recovery = db.new_recovery_code(new_user["id"])
                    if sec_code.strip():
                        db.join_by_code(new_user["id"], sec_code)
                    st.rerun()
                except ValueError as e:
                    st.error(str(e))
    if not db.using_shared_database():
        st.caption("Note for the app owner: accounts are stored on this server only. On Streamlit Cloud they are "
                   "lost when the app restarts. Add a DATABASE_URL secret to keep them (see the README).")
    st.stop()

# ================================================================ signed in
if not db.session_valid(user):
    logout()
    st.session_state.signed_out_note = True
    st.rerun()
if user.get("must_change"):
    hero("Choose a new password")
    by = user.get("reset_by")
    st.info((f"Your teacher {by[0]} reset your password on "
             f"{datetime.fromtimestamp(by[1], db.PH).strftime('%b %d at %I:%M %p')}. " if by else "") +
            "You logged in with a temporary password. Choose your own new password now.")
    with st.form("must_change"):
        np1 = st.text_input("New password", type="password", help=f"At least {db.MIN_PASSWORD} characters. Write it down!")
        np2 = st.text_input("New password again", type="password")
        if st.form_submit_button("Save my new password", type="primary"):
            try:
                if np1 != np2:
                    st.error("The two passwords are not the same.")
                else:
                    user["session_ver"] = db.change_password(user["id"], np1)
                    user["must_change"] = False
                    st.rerun()
            except ValueError as e:
                st.error(str(e))
    st.button("Log out", on_click=logout)
    st.stop()
if st.session_state.get("new_recovery"):
    hero("Save your recovery code")
    recovery_code_box(st.session_state.new_recovery)
    if st.button("I saved my recovery code", type="primary"):
        del st.session_state["new_recovery"]
        st.rerun()
    st.stop()

def open_profile() -> None:
    """Shows My profile. No menu item stays picked, so tapping any of them (even the last one) leaves the profile."""
    st.session_state.profile_open = True
    for k in ("t_view", "s_view"):
        if k in st.session_state:
            st.session_state[k] = None


def close_profile() -> None:
    st.session_state.pop("profile_open", None)


for _k in ("t_view", "s_view"):  # "My profile" is no longer in the menu (it is the button under the photo)
    if st.session_state.get(_k) == "profile":
        del st.session_state[_k]
        st.session_state.profile_open = True

with st.container(key="pcard"):  # the blue banner: player card on the left, My profile and Log out inside it
    top_l, top_r = st.columns([4, 1], vertical_alignment="center")
top_r.button("My profile", on_click=open_profile, width="stretch", icon=":material/person:",
             type="primary" if st.session_state.get("profile_open") else "secondary")
top_r.button("Log out", on_click=logout, width="stretch", icon=":material/logout:")

def cached_card(user: dict, build, extra=(), fresh: bool = False) -> str:
    """The banner is the same on every page, so it is built once and reused for a minute when switching pages.
    It is built again when the name, photo or `extra` changes, after a minute, or when `fresh` is set."""
    key = (user["id"], user.get("name"), hash(user.get("photo") or ""), extra)
    c = st.session_state.get("card_cache")
    if not fresh and c and c[0] == key and time.time() - c[1] < 60:
        return c[2]
    html = build()
    st.session_state.card_cache = (key, time.time(), html)
    return html


def student_card(user: dict, joined_games: list[dict]) -> str:
    """The student's banner: photo, name, level, points and counts."""
    me = user["id"]
    xp = db.xp_of(me)
    lvl = db.level_info(xp)
    card_html = f"""<div class="player-card">{ring(avatars.user_img(user, 84, "hero-pic"), lvl["tier"])}
        <div class="who"><b>{escape(user['name'])}</b><div>{title_tag(lvl)}</div>
          {"".join(f'<div class="sec">{escape(s["name"])}</div>' for s in db.student_sections(me))}
          <div class="xpbar"><div style="width:{100 * lvl['into'] / lvl['need']:.0f}%"></div></div>
          <div style="font-size:.8rem">{xp:,} total points. {"Top level reached!" if lvl["max"] else f"{lvl['next_at'] - xp:,} more points to level {lvl['level'] + 1} of {db.MAX_LEVEL}"}</div></div>
        <div class="stats"><div class="stat"><b>{db.day_streak(me)}</b><span>day streak</span></div>
        <div class="stat"><b>{len(joined_games)}</b><span>games</span></div>
        <div class="stat"><b>{sum(1 for b in db.badges(me) if b[2])}</b><span>badges</span></div></div></div>"""
    return " ".join(line.strip() for line in card_html.splitlines())


# ---------------------------------------------------------------- teacher
if user["role"] == "teacher":
    mine = db.teacher_games(user["id"])
    def teacher_card() -> str:
        t_card = f"""<div class="player-card">{ring(avatars.user_img(user, 84, "hero-pic"), None)}
            <div class="who"><b>{escape(user['name'])}</b><div><span class="teacher-tag">Teacher</span></div></div>
            <div class="stats"><div class="stat"><b>{len(db.teacher_sections(user["id"]))}</b><span>sections</span></div>
            <div class="stat"><b>{len(db.teacher_students(user["id"]))}</b><span>students</span></div>
            <div class="stat"><b>{len(mine)}</b><span>games</span></div></div></div>"""
        return " ".join(line.strip() for line in t_card.splitlines())
    # on My sections the counts can change, so the banner is built fresh there
    top_l.markdown(cached_card(user, teacher_card, extra=len(mine),
                               fresh=st.session_state.get("t_view") == "sections"), unsafe_allow_html=True)
    if st.session_state.get("t_view") is None and not st.session_state.get("profile_open"):
        st.session_state.t_view = "dash" if mine else "make"

    def open_teacher_game(game_id: str) -> None:
        st.session_state.t_view = "games"
        close_profile()
        st.session_state.t_game = game_id
        st.session_state.t_new = None

    st.sidebar.markdown('<div class="side-brand">MathLaro</div>', unsafe_allow_html=True)
    st.sidebar.radio("View", ["dash", "games", "sections", "make"], key="t_view", on_change=close_profile,
             label_visibility="collapsed",
             format_func={"dash": "Class dashboard", "games": f"My games ({len(mine)})", "sections": "My sections",
                          "make": "Make a game"}.get)
    t_view = "profile" if st.session_state.get("profile_open") else st.session_state.t_view

    new = st.session_state.get("t_new")
    if new and t_view == "make":
        with st.container(border=True):
            a, b = st.columns([3, 1], vertical_alignment="center")
            a.markdown(f"**Your new game is ready:** {new['title']}  \nGame code for students: **{new['code']}**")
            b.button("Open it", type="primary", width="stretch", on_click=open_teacher_game, args=(new["id"],))

    if t_view == "make":
        with st.form("intake"):
            st.subheader("1. The lesson")
            topic = st.text_input("What math lesson is it? *",
                                  placeholder="e.g. Adding fractions with unlike denominators, Area of rectangles, Integers")
            objectives = st.text_area("What should students be able to do after the lesson? (optional)",
                                      placeholder="e.g. Add and subtract fractions with unlike denominators; solve word problems")
            key_terms = st.text_input("Key formulas, rules or words that must be in the game (optional)",
                                      placeholder="e.g. least common denominator, A = l x w, equivalent fractions")
            lesson_notes = st.text_area("Your lesson notes or textbook text (optional, but makes the game match your class)", height=110)
            files = st.file_uploader("Or upload your lesson files (optional): PowerPoint, Word, PDF or text",
                                     type=lesson_sources.FILE_TYPES, accept_multiple_files=True,
                                     help="Your slides, lesson plan, module or worksheet. The game follows what is in them.")
            links = st.text_area("Links to online resources you use (optional, one per line)", height=80,
                                 placeholder="e.g. https://www.mathsisfun.com/fractions_addition.html\n"
                                             "or a Google Docs / Slides link shared as \"Anyone with the link\"")
            curriculum = st.text_input("Curriculum or standard (optional)", placeholder="e.g. DepEd MELC M5NS-Ig-1")

            st.subheader("2. Your students")
            c1, c2 = st.columns(2)
            grade_level = c1.text_input("What grade level are your students? *", placeholder="e.g. Grade 5")
            student_level = c2.selectbox("Where are most of your students right now?", [
                "Many are behind grade level (teach very simply)", "Mixed: some are behind",
                "Most are on grade level", "Most are advanced"])
            prior_knowledge = st.text_area("What do they already know, and where do they usually struggle? (optional)",
                                           placeholder="e.g. They can add fractions with the same denominator. Many add the denominators too.")
            c1, c2 = st.columns(2)
            language = c1.selectbox("Language of the game", ["English", "English with Filipino support (Taglish)", "Filipino"])
            difficulty = c2.selectbox("How hard should the questions be?", ["Mixed (easy to hard)", "Easy", "Medium", "Hard"])

            st.subheader("3. The game")
            c1, c2 = st.columns(2)
            play_mode = c1.selectbox("How will students play?", ["Individual (each student on a device)",
                                                                  "Teams (projected on the board)", "Whole class together (projected)"])
            num_teams = c2.number_input("How many teams? (Teams mode only)", 2, 6, 2)
            game_styles = st.multiselect(
                "Game types to use (one per chapter, mixed)", [AI_PICKS, *GAME_STYLES],
                default=[AI_PICKS],
                help="Keep \"Let the AI choose\" and the AI picks the game type that best fits each chapter's "
                     "lesson and exercises. Or remove it and pick the types yourself; the AI uses a type "
                     "only when it fits the lesson.  \n" +
                     "  \n".join(f"**{k}**: {v[1]}" for k, v in GAME_STYLES.items()))
            with st.expander("Which lessons and grades each game type fits"):
                st.markdown("\n".join(f"- **{k}**: {v[1]}" for k, v in GAME_STYLES.items()))
            theme = st.selectbox("Story setting", THEMES, help="Moncada settings use researched facts about the town: its barangays, Luis Morales Park, the public market, the Kamote Festival and more.")
            c1, c2 = st.columns(2)
            num_levels = c1.number_input("Number of chapters", 2, 6, 3)
            questions_per_level = c2.number_input("Questions per chapter", 2, 6, 3)
            st.caption("Games are self-paced: students read and learn at their own speed. Only questions are "
                       "timed, from 30 seconds to 6 minutes depending on how hard each question is.")

            st.subheader("4. Quizzes (learning module)")
            st.caption("Each chapter: lessons and practice questions (with re-teaching), then a chapter quiz "
                       "(no hints, no re-teaching). At the end: a final quiz over the whole lesson, then the boss battle.")
            c1, c2 = st.columns(2)
            chapter_quiz = c1.selectbox("Questions in each chapter quiz", [5, 7, 10, 0], index=0,
                                        format_func=lambda n: "No chapter quizzes" if n == 0 else f"{n} questions")
            final_quiz = c2.selectbox("Questions in the final quiz", [10, 15, 20, 0], index=0,
                                      format_func=lambda n: "No final quiz" if n == 0 else f"{n} questions")
            c1, c2 = st.columns(2)
            pass_mark = c1.select_slider("Passing score", [50, 60, 70, 75, 80, 90], value=75,
                                         format_func=lambda n: f"{n}%")
            must_pass = c2.checkbox("Students must pass a chapter quiz to unlock the next chapter", value=True,
                                    help="If a student does not pass, they review the chapter's lessons and retake "
                                         "the quiz. Unchecked: they may also continue anyway.")
            do_research = st.checkbox("Research the topic on the web for accurate facts and sources", value=True)
            submitted = st.form_submit_button("Make my game", type="primary", width="stretch")
        st.caption(f"You can make {db.ai_left(user['id'], 'game')} more game(s) today.")

        if submitted:
            materials, problems = [], []
            url_list = [u.strip() for u in links.splitlines() if u.strip()][:8]
            if files or url_list:
                with st.spinner("Reading your files and links..."):
                    for f in files or []:
                        try:
                            materials.append((f"file: {f.name}", lesson_sources.read_file(f.name, f.getvalue())))
                        except ValueError as e:
                            problems.append(str(e))
                    for u in url_list:
                        try:
                            title, text = lesson_sources.read_link(u)
                            materials.append((f"link: {title} ({u})", text))
                        except ValueError as e:
                            problems.append(str(e))
                if materials:
                    st.success("Read: " + "; ".join(label.split(": ", 1)[1] for label, _ in materials))
                if problems:
                    st.warning("Skipped:  \n" + "  \n".join(problems))
            lesson_notes = lesson_sources.combine(lesson_notes, materials)
            if not topic.strip() or not grade_level.strip():
                st.error("Please give the lesson topic and grade level.")
            else:
                styles = {k: v[0] for k, v in GAME_STYLES.items()}
                picked = [x for x in game_styles if x in styles]
                style_text = (AI_PICKS_NOTE + ", ".join(styles.values())) if AI_PICKS in game_styles or not picked \
                    else ", ".join(styles[x] for x in picked)
                info = dict(topic=topic, subject="Mathematics", objectives=objectives, key_terms=key_terms,
                            game_styles=style_text,
                            lesson_notes=lesson_notes, curriculum=curriculum, grade_level=grade_level,
                            student_level=student_level, difficulty=difficulty, prior_knowledge=prior_knowledge,
                            language="English with Filipino support" if language.startswith("English with") else language,
                            play_mode=play_mode, num_teams=int(num_teams),
                            theme="A place in the Philippines that fits the lesson" if theme.startswith("Anywhere") else theme,
                            place_notes=places.notes_for(theme),
                            num_levels=int(num_levels), questions_per_level=int(questions_per_level),
                            chapter_quiz=int(chapter_quiz), final_quiz=int(final_quiz),
                            pass_mark=int(pass_mark), must_pass=bool(must_pass), do_research=do_research)
                try:
                    db.use_ai(user["id"], "game")
                    game = build_with_progress(info)
                except anthropic.AuthenticationError:
                    st.error("The Claude API key is missing or invalid. Add ANTHROPIC_API_KEY to the app's secrets.")
                except anthropic.RateLimitError:
                    st.error("Too many requests right now. Wait a minute and try again.")
                except anthropic.APIConnectionError:
                    st.error("Could not reach the Claude API. Check the internet connection.")
                except anthropic.APIStatusError:
                    log.exception("game build: API error")
                    st.error("The Claude API had a problem making this game. Try again in a few minutes.")
                except ValueError as e:  # our own checks: daily limit, a bad reply from the AI
                    st.error(str(e))
                except Exception as e:  # noqa: BLE001 - details go to the log, not the screen
                    log.exception("game build failed")
                    msg = str(e).lower()
                    if "api_key" in msg or "credentials" in msg or "auth" in msg:
                        st.error("No Claude API key found. Add ANTHROPIC_API_KEY to the app's secrets (or your environment).")
                    else:
                        st.error("Something went wrong while making the game. Try again, or change the lesson a little.")
                else:
                    game["teacher_input"] = info
                    game_id = f"{slug(topic)}-{int(time.time())}"
                    code = db.save_game(game_id, user["id"], game)
                    st.session_state.t_new = {"id": game_id, "code": code, "title": game["title"]}
                    st.rerun()

    elif t_view == "profile":
        profile_page(user)
        password_box(user)
        delete_account_box(user)

    elif t_view == "sections":
        sections_page(user["id"])
        school_year_box(user["id"])
        start_over_box(user["id"])

    elif t_view == "dash":
        data = dashboard.render(user["id"], mine)
        if data is not None and not dashboard.students_table(data).empty:
            class_assistant(data)

    elif not mine:
        st.info("You have no games yet. Make one in Make a game.")

    else:  # My games
        ids = [g["id"] for g in mine]
        if st.session_state.get("t_game") not in ids:
            st.session_state.t_game = ids[0]
        by_id = {g["id"]: g for g in mine}
        gid = st.selectbox("Choose a game", ids, key="t_game",
                           format_func=lambda i: f"{by_id[i]['title']}   (code {by_id[i]['code']})")
        g = by_id[gid]
        results, joined = db.game_results(gid)

        left, right = st.columns([3, 2])
        with left:
            st.markdown(f"""<div class="code-card"><p>Game code for students</p><div class="code">{g['code']}</div>
                <p>Students log in, click <b>Join a game</b>, and type this code.</p></div>""", unsafe_allow_html=True)
        with right:
            is_open = st.toggle("Game is open (students can join and play)", value=g["is_open"], key=f"open-{gid}")
            if is_open != g["is_open"]:
                db.set_open(gid, is_open)
                st.rerun()
            m1, m2, m3 = st.columns(3)
            m1.metric("Joined", joined)
            m2.metric("Finished", len(results))
            m3.metric("Plays", sum(r["Plays"] for r in results))

        tabs = st.tabs(["Leaderboard", "Student results", "Class ranking", "Preview the game",
                        "Answer key", "Offline file", "Stay-in-game rules", "Delete"])
        with tabs[0]:
            st.caption("Points count after every chapter, so students who are still playing are on the board too. "
                       "Each trimester has its own board; points start over at 0 every school year.")
            _, win, yr = period_pick(f"lb-per-{gid}", db.calendar(user["id"]))
            sec = section_pick(f"lb-sec-{gid}", db.teacher_sections(user["id"]))
            st.markdown(board_html(db.game_leaderboard(gid, section_id=sec, window=win), None, "score", "pts",
                                   sub=lambda r: f"{play_text(r)}, "
                                                 f"{round(100 * r['correct'] / r['answered']) if r['answered'] else 0}% correct",
                                   year=yr),
                        unsafe_allow_html=True)
        with tabs[1]:
            if results:
                st.dataframe(results, width="stretch", hide_index=True)
            else:
                st.info("No one has finished this game yet.")
        with tabs[2]:
            st.caption("Total points: each student's points from all of your games added together.")
            per, win, yr = period_pick(f"rank-per-{gid}", db.calendar(user["id"]))
            sec = section_pick(f"rank-sec-{gid}", db.teacher_sections(user["id"]))
            st.markdown(board_html(db.class_ranking(user["id"], sec, window=win), None, "xp", "pts",
                                   sub=lambda r: (f"{level_text(r['xp'])}, " if per in ("year", "last") else "")
                                                 + f"{r['games']} game(s)", year=yr), unsafe_allow_html=True)
        with tabs[3]:
            st.caption("Try your game. Your scores here are not saved.")
            play(g, user["name"], report=False, key=f"preview-{gid}")
        with tabs[4]:
            st.markdown(answer_key_md(g["data"]))
        with tabs[5]:
            st.markdown("Download this game as one file that plays **without internet**. Share it by USB, Bluetooth, "
                        "Messenger or SHAREit. At the end, students click **Save my results file**; when they are back "
                        "online they upload it in **Join a game**, and the score is added to the leaderboard.")
            st.download_button("Download for offline play", data=offline_file(gid, json.dumps(g["data"], sort_keys=True)),
                               file_name=offline_file_name(g["data"]), mime="text/html", type="primary")
        with tabs[6]:
            st.caption("What happens when a student switches tabs or apps, leaves full screen or presses a "
                       "screenshot key while playing. Every time is counted in \"Left the game\" on your dashboard. "
                       "Projected Teams and Whole class games never use these rules.")
            members = {r["student_id"]: f"{r['name']} ({r['username']})" for r in db.teacher_members(user["id"])}
            with st.form(f"lock-{gid}"):
                mode = st.radio("Rules", list(LOCKDOWN_MODES), format_func=LOCKDOWN_MODES.get,
                                index=list(LOCKDOWN_MODES).index(g["data"].get("lockdown", "strict")))
                exempt = st.multiselect("Students with no rules (for accommodations, e.g. screen reader or "
                                        "translation app users)", list(members), format_func=members.get,
                                        default=[s for s in g["data"].get("lockdown_exempt", []) if s in members])
                if st.form_submit_button("Save rules"):
                    db.set_lockdown(gid, mode, exempt)
                    st.toast("Rules saved.")
                    st.rerun()
        with tabs[7]:
            st.warning("Deleting removes the game, its code and all of its scores. This cannot be undone.")
            sure = st.checkbox("Yes, delete this game", key=f"sure-{gid}")
            if st.button("Delete game", disabled=not sure, key=f"del-{gid}"):
                db.delete_game(gid)
                st.session_state.pop("t_game", None)
                st.rerun()

# ---------------------------------------------------------------- student
else:
    me = user["id"]
    joined_games = db.student_games(me)
    card_slot = top_l.empty()  # drawn first so it shows at once; drawn again at the end if a score is saved
    card_slot.markdown(cached_card(user, lambda: student_card(user, joined_games), extra=len(joined_games)),
                       unsafe_allow_html=True)

    if st.session_state.get("s_view") is None and not st.session_state.get("profile_open"):
        st.session_state.s_view = "play" if joined_games else "join"
    if st.session_state.get("s_jump"):
        st.session_state.s_view = st.session_state.pop("s_jump")
        close_profile()
    st.sidebar.markdown('<div class="side-brand">MathLaro</div>', unsafe_allow_html=True)
    st.sidebar.radio("View", ["play", "join", "boards", "trophies"], key="s_view", on_change=close_profile,
             label_visibility="collapsed",
             format_func={"play": "Play", "join": "Join a game", "boards": "Leaderboards", "trophies": "My trophies"}.get)

    view = "profile" if st.session_state.get("profile_open") else st.session_state.s_view
    if view == "join":
        with st.form("join"):
            st.subheader("Join a game")
            code = st.text_input("Type the game code or section code from your teacher", max_chars=8,
                                 placeholder="e.g. K7M2QX")
            if st.form_submit_button("Join", type="primary"):
                try:
                    game = db.join_by_code(me, code)
                    if "section" in game:
                        st.session_state.s_joined_section = game["section"]
                        st.rerun()
                    st.session_state.s_game = game["id"]
                    st.session_state.s_jump = "play"  # switch views on the next run
                    st.rerun()
                except ValueError as e:
                    st.error(str(e))
        with st.container(border=True):
            st.markdown("**Played the offline file?** Upload your results file to add your score to the leaderboard.")
            st.caption("At the end of the offline game, click Save my results file. The file is in your Downloads "
                       "and its name starts with mathlaro-results.")
            up = st.file_uploader("Results file", type=["json"], accept_multiple_files=True, key="offline_up",
                                  label_visibility="collapsed")
            if up and st.button("Add my results", type="primary"):
                for f in up:
                    try:
                        g = db.upload_offline(me, json.loads(f.getvalue().decode("utf8", "ignore")))
                        st.success(f"Added: {g['title']}")
                    except (ValueError, UnicodeError) as e:
                        st.error(f"{f.name}: {e if not isinstance(e, json.JSONDecodeError) else 'This is not a MathLaro results file.'}")
        if st.session_state.get("s_joined_section"):
            st.success(f"You are now in section {st.session_state.pop('s_joined_section')}. "
                       "Ask your teacher for the game code to start playing.")
        mine_sec = db.student_sections(me)
        if mine_sec:
            st.caption("My section: " + "; ".join(f"{s['name']} ({s['teacher']})" for s in mine_sec))
        st.caption("No code yet? Try the practice game with the code SAMPLE.")

    elif view == "profile":
        my_section_box(user)
        st.divider()
        profile_page(user, db.level_info(db.xp_of(me)))
        password_box(user)
        delete_account_box(user)
    elif not joined_games:
        st.info("You have no games yet. Click Join a game and type the code from your teacher.")

    elif view == "play":
        ids = [g["id"] for g in joined_games]
        by_id = {g["id"]: g for g in joined_games}
        if st.session_state.get("s_game") not in ids:
            st.session_state.s_game = ids[0]
        gid = st.selectbox("Choose a game", ids, key="s_game", format_func=lambda i: by_id[i]["title"])
        g = by_id[gid]
        if not g["is_open"]:
            st.warning("Your teacher has closed this game for now.")
        else:
            st.caption("Your progress is saved after every chapter. You can stop and continue later, even on another device.")
            result = play(g, user["name"], report=True, key=f"play-{gid}", resume=db.get_progress(gid, me))
            if isinstance(result, dict) and result.get("type") == "progress":
                db.save_progress(gid, me, result.get("data"))
                st.session_state.card_stale = True
            elif isinstance(result, dict) and result.get("run") and db.record_attempt(gid, me, result):
                db.save_progress(gid, me, None)
                st.session_state.card_stale = True
                st.toast(f"Score saved: {int(result.get('score', 0)):,} points!")
            st.subheader("Leaderboard" if gid != SAMPLE_ID else "Your best score (practice game)")
            my_sec = next((x for x in db.student_sections(me) if x["teacher_id"] == g["teacher_id"]), None)
            sec = section_pick(f"s-lb-{gid}", [my_sec], my_sec["id"]) if my_sec and gid != SAMPLE_ID else None
            board = visible_board(db.game_leaderboard(gid, section_id=sec), gid, me)
            st.markdown(f"**{rank_message(board, me, 'score')}**")
            st.markdown(board_html(board, me, "score", "pts", sub=play_text), unsafe_allow_html=True)
            with st.expander("Play without internet"):
                st.markdown("Download this game to play it offline (for example at home). It uses your name. "
                            "At the end, click **Save my results file**, then upload it in **Join a game** "
                            "when you are back online to add your score.")
                st.download_button("Download for offline play", data=offline_file(gid, json.dumps(g["data"], sort_keys=True), user["name"]),
                                   file_name=offline_file_name(g["data"]), mime="text/html")

    elif view == "boards":
        teachers = []
        for g in joined_games:
            if g["teacher_id"] not in teachers:
                teachers.append(g["teacher_id"])
        my_year = db.student_calendar(me)
        st.metric(f"My points this {my_year['name'].lower()}", f"{db.xp_of(me):,}",
                  help="Your points from every game added together (your best in each game, counted after every "
                       "chapter). Points and levels start over at 0 every school year.")
        per, _, _ = period_pick("s-period", my_year)
        year_board = per in ("year", "last")
        sub_total = (lambda r: level_text(r["xp"])) if year_board else (lambda r: f"{r['games']} game(s)")
        my_secs = {x["teacher_id"]: x for x in db.student_sections(me)}
        for t in teachers:
            win, yr = period_window(per, db.calendar(t))  # each teacher's own school year dates
            if not t:  # the practice game is shared by every school: only your own points
                ranking = [r for r in db.class_ranking(None, window=win) if r["student_id"] == me]
                st.subheader("Your practice game points")
                st.markdown(board_html(ranking, me, "xp", "pts", year=yr), unsafe_allow_html=True)
                continue
            sec = my_secs.get(t)
            if sec:
                st.subheader(f"Total points: {sec['name']}")
                ranking = db.class_ranking(t, sec["id"], window=win)
                st.markdown(f"**{rank_message(ranking, me, 'xp', 'points')}**")
                st.markdown(board_html(ranking, me, "xp", "pts", sub=sub_total, year=yr), unsafe_allow_html=True)
            ranking = db.class_ranking(t, window=win)
            st.subheader("Total points: all sections" if sec else "Total points: class ranking")
            st.markdown(f"**{rank_message(ranking, me, 'xp', 'points')}**")
            st.markdown(board_html(ranking, me, "xp", "pts", sub=sub_total, year=yr), unsafe_allow_html=True)
        st.subheader("Game leaderboards")
        for g in joined_games:
            with st.expander(g["title"]):
                win, yr = period_window(per, db.calendar(g["teacher_id"]))
                sec = my_secs.get(g["teacher_id"]) if g["id"] != SAMPLE_ID else None
                pick = section_pick(f"b-lb-{g['id']}", [sec], sec["id"]) if sec else None
                st.markdown(board_html(visible_board(db.game_leaderboard(g["id"], section_id=pick, window=win), g["id"], me), me,
                                       "score", "pts", sub=play_text, year=yr), unsafe_allow_html=True)


    else:  # trophies
        st.subheader("Trophy case")
        cards = "".join(f'<div class="bdg{"" if got else " locked"}"><div class="ic"></div><b>{escape(n)}</b><small>{escape(d)}</small></div>'
                        for n, d, got in db.badges(me))
        st.markdown(f'<div class="badges">{cards}</div>', unsafe_allow_html=True)
        st.subheader("My games played")
        history = db.student_attempts(me)
        if history:
            st.dataframe([{"Game": a["title"], "Score": a["score"], "Correct": f"{a['correct']} of {a['answered']}",
                           "Stars": a["stars"], "Played": datetime.fromtimestamp(a["created"], db.PH).strftime("%b %d, %I:%M %p")}
                          for a in history], width="stretch", hide_index=True)
        else:
            st.info("Play a game to start filling your trophy case.")

    if st.session_state.pop("card_stale", None):  # a score was saved below: show the new points
        card_slot.markdown(cached_card(user, lambda: student_card(user, joined_games), extra=len(joined_games),
                                       fresh=True), unsafe_allow_html=True)
