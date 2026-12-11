"""Lesson Game Maker - Streamlit version.

Run locally:  streamlit run streamlit_app.py
On Streamlit Community Cloud, add ANTHROPIC_API_KEY under App settings > Secrets.
"""

import html
import json
import os
import re
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import anthropic
import streamlit as st
import streamlit.components.v1 as components

BASE = Path(__file__).parent
GAMES_DIR = BASE / "games"
GAMES_DIR.mkdir(exist_ok=True)

st.set_page_config(page_title="Lesson Game Maker", layout="wide")

# Use the key from Streamlit secrets when deployed, or the environment when local.
try:
    if "ANTHROPIC_API_KEY" in st.secrets:
        os.environ["ANTHROPIC_API_KEY"] = st.secrets["ANTHROPIC_API_KEY"]
except Exception:
    pass  # no secrets file locally

from game_builder import build_game  # noqa: E402  (after the key is set)


# ---------------------------------------------------------------- helpers
def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:40] or "lesson"


def list_games() -> list[tuple[str, dict]]:
    games = []
    paths = [p for p in GAMES_DIR.glob("*.json") if not p.name.endswith(".scores.json")]
    for path in sorted(paths, key=lambda p: p.stat().st_mtime, reverse=True):
        try:
            games.append((path.stem, json.loads(path.read_text())))
        except (json.JSONDecodeError, OSError):
            continue
    return games


def game_page(game_id: str, game: dict) -> str:
    """Self-contained HTML page for the game, for embedding in Streamlit."""
    css = (BASE / "static" / "style.css").read_text()
    js = (BASE / "static" / "game.js").read_text()
    data = json.dumps(game, ensure_ascii=False).replace("</", "<\\/")
    title = html.escape(game.get("title", "Lesson game"))
    return f"""<!DOCTYPE html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css">
<script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.js"></script>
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
<script>window.GAME_ID = {json.dumps(game_id)}; window.LOCAL_SCORES = true;</script>
<script>{js}</script>
</body></html>"""


def tex(text) -> str:
    """Turn \\( x \\) math into $x$, which Streamlit markdown draws as a formula."""
    return re.sub(r"\\\((.+?)\\\)", lambda m: "$" + m.group(1).strip() + "$", str(text))


def answer_key_md(g: dict) -> str:
    return tex(_answer_key_md(g))


def _answer_key_md(g: dict) -> str:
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
        parts += [f"#### Chapter {n}: {ch['title']}", f"*{ch['objective']}*" + (f" | Game: {ch['game_type'].replace('_', ' ')}" if ch.get("game_type") else "") + f"  \n**Taught:** {taught}",
                  qs([b for b in ch["beats"] if b["kind"] == "question"]), "**Recap:** " + " ".join(ch["recap"])]
    for n, lvl in enumerate(g.get("levels", []), 1):  # games made before the story format
        parts += [f"#### Level {n}: {lvl['name']}", qs(lvl["challenges"])]
    parts += ["#### Matching round", "\n".join(f"- **{p['term']}**: {p['definition']}" for p in g["matching_round"]),
              f"#### Boss battle: {g['boss']['name']}", qs(g["boss"]["challenges"]),
              "#### Key takeaways", "\n".join(f"- {t}" for t in g.get("key_takeaways", [])),
              "#### Reflection questions", "\n".join(f"- {q}" for q in g["reflection_questions"])]
    if g.get("sources"):
        parts += ["#### Sources", "\n".join(f"- [{s['title']}]({s['url']})" for s in g["sources"])]
    return "\n\n".join(parts)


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


# ---------------------------------------------------------------- page
st.markdown("""<style>
.block-container { padding-top: 2rem; max-width: 1100px; }
.lgm-hero { background: linear-gradient(135deg, #6d28d9, #db2777); color: #fff; padding: 1.4rem 1.8rem; border-radius: 16px; margin-bottom: 1rem; }
.lgm-hero h1 { color: #fff; margin: 0; font-size: 2rem; } .lgm-hero p { margin: .3rem 0 0; opacity: .9; }
div[role="radiogroup"] { gap: .5rem; }
div[role="radiogroup"] label { background: #f3f4f6; border-radius: 999px; padding: .45rem 1.2rem !important; font-weight: 700; cursor: pointer; }
div[role="radiogroup"] label:has(input:checked) { background: linear-gradient(135deg, #6d28d9, #8b5cf6); color: #fff; }
div[role="radiogroup"] label:has(input:checked) p { color: #fff !important; }
div[role="radiogroup"] label > div:first-child { display: none; }
</style><div class="lgm-hero"><h1>Lesson Game Maker</h1>
<p>Tell me about your math lesson. I'll research it and turn it into a game.</p></div>""", unsafe_allow_html=True)

if "made" not in st.session_state:
    st.session_state.made = {}  # games made in this browser session (backup if the disk is reset)

games = list_games()
on_disk = {gid for gid, _ in games}
games = [(gid, g) for gid, g in st.session_state.made.items() if gid not in on_disk][::-1] + games

if "view" not in st.session_state:
    st.session_state.view = "make"
ids = [gid for gid, _ in games]
if st.session_state.get("chosen") not in ids:
    st.session_state.chosen = ids[0] if ids else None


def open_game(game_id: str) -> None:
    """Button callback: jump to the Play view with this game selected."""
    st.session_state.view = "play"
    st.session_state.chosen = game_id
    st.session_state.new_game = None


st.radio(
    "View", ["make", "play"], key="view", horizontal=True, label_visibility="collapsed",
    format_func=lambda v: "Make a game" if v == "make" else f"Play a game ({len(games)})",
)

new = st.session_state.get("new_game")
if st.session_state.view == "make" and new and new["id"] in ids:
    with st.container(border=True):
        msg, btn = st.columns([3, 1], vertical_alignment="center")
        msg.markdown(f"**Your new game is ready:** {new['title']}")
        btn.button("Play it now", type="primary", use_container_width=True,
                   on_click=open_game, args=(new["id"],))

if st.session_state.view == "make":
    with st.form("intake"):
        st.subheader("1. The lesson")
        topic = st.text_input("What math lesson is it? *", placeholder="e.g. Adding fractions with unlike denominators, Area of rectangles, Integers")
        objectives = st.text_area("What should students be able to do after the lesson?",
                                  placeholder="e.g. Add and subtract fractions with unlike denominators; solve word problems with fractions")
        key_terms = st.text_input("Key formulas, rules or words that must be in the game",
                                  placeholder="e.g. least common denominator, A = l x w, equivalent fractions")
        lesson_notes = st.text_area("Your lesson notes or textbook text (optional, but makes the game match your class)", height=140)
        curriculum = st.text_input("Curriculum or standard (optional)", placeholder="e.g. DepEd MELC S6LT-IIa-b")

        st.subheader("2. Your students")
        c1, c2 = st.columns(2)
        grade_level = c1.text_input("What grade level or age are your students? *", placeholder="e.g. Grade 6 (11-12 years old)")
        difficulty = c2.selectbox("How hard should the game be?", ["Mixed (easy to hard)", "Easy", "Medium", "Hard"])
        prior_knowledge = st.text_area("What do they already know, and where do they usually struggle?",
                                       placeholder="e.g. They can add fractions with the same denominator. Many add the denominators too.")
        language = st.text_input("Language of the game", value="English")

        st.subheader("3. The game")
        c1, c2 = st.columns(2)
        play_mode = c1.selectbox("How will students play?", ["Individual (each student on a device)",
                                                              "Teams (projected on the board)", "Whole class together (projected)"])
        num_teams = c2.number_input("How many teams? (Teams mode only)", 2, 6, 2)
        game_styles = st.multiselect(
            "Game types to use (one per chapter, mixed)",
            ["Story quest", "Platform run", "Meteor blaster"],
            default=["Story quest", "Platform run", "Meteor blaster"],
            help="Story quest: story questions, typed answers and number lines. "
                 "Platform run: run and jump into the door with the right answer. "
                 "Meteor blaster: zap the falling meteor with the right answer.")
        theme = st.selectbox("Game theme / story setting", ["Space mission", "Jungle expedition", "Pirate treasure hunt",
                                                            "Superhero academy", "Fantasy kingdom quest", "Detective mystery", "Let the AI choose"])
        c1, c2, c3 = st.columns(3)
        num_levels = c1.number_input("Number of chapters", 2, 6, 3)
        questions_per_level = c2.number_input("Questions per chapter", 2, 6, 3)
        duration = c3.number_input("Class time (minutes)", 10, 120, 30)
        do_research = st.checkbox("Research the topic on the web for accurate facts and sources", value=True)
        submitted = st.form_submit_button("Make my game", type="primary", use_container_width=True)

    if submitted:
        if not topic.strip() or not grade_level.strip():
            st.error("Please give the lesson topic and grade level.")
        else:
            styles = {"Story quest": "story_quest", "Platform run": "platform_run", "Meteor blaster": "meteor_blaster"}
            info = dict(topic=topic, subject="Mathematics", objectives=objectives,
                        game_styles=", ".join(styles[x] for x in game_styles) or "story_quest, platform_run, meteor_blaster", key_terms=key_terms,
                        lesson_notes=lesson_notes, curriculum=curriculum, grade_level=grade_level,
                        difficulty=difficulty, prior_knowledge=prior_knowledge, language=language,
                        play_mode=play_mode, num_teams=int(num_teams),
                        theme="" if theme == "Let the AI choose" else theme,
                        num_levels=int(num_levels), questions_per_level=int(questions_per_level),
                        duration=int(duration), do_research=do_research)
            try:
                game = build_with_progress(info)
            except anthropic.AuthenticationError:
                st.error("The Claude API key is missing or invalid. Add ANTHROPIC_API_KEY to the app's secrets.")
            except anthropic.RateLimitError:
                st.error("Too many requests right now. Wait a minute and try again.")
            except anthropic.APIConnectionError:
                st.error("Could not reach the Claude API. Check the internet connection.")
            except anthropic.APIStatusError as e:
                st.error(f"Claude API error: {e.message}")
            except Exception as e:
                msg = str(e)
                if "api_key" in msg.lower() or "credentials" in msg.lower() or "auth" in msg.lower():
                    st.error("No Claude API key found. Add ANTHROPIC_API_KEY to the app's secrets (or your environment).")
                else:
                    st.error(f"Something went wrong: {msg}")
            else:
                game["teacher_input"] = info
                game_id = f"{slug(topic)}-{int(time.time())}"
                try:
                    (GAMES_DIR / f"{game_id}.json").write_text(json.dumps(game, indent=2, ensure_ascii=False))
                except OSError:
                    pass  # still playable from this session
                st.session_state.made[game_id] = game
                st.session_state.new_game = {"id": game_id, "title": game["title"]}
                st.session_state.chosen = game_id
                st.rerun()  # reload so the new game is listed and the Play button shows

else:
    if not games:
        st.info("No games yet. Make one in the first tab.")
    else:
        titles = {gid: f"{g.get('title', gid)}  ({g.get('grade_level', '')})" for gid, g in games}
        chosen = st.selectbox("Choose a game", ids, key="chosen", format_func=titles.get)
        game = dict(games)[chosen]
        components.html(game_page(chosen, game), height=1050, scrolling=True)
        with st.expander("Teacher's answer key"):
            st.markdown(answer_key_md(game))
        st.caption("Games made on the hosted app are kept only until the app restarts. "
                   "Hall of Fame scores are saved in each player's browser.")
