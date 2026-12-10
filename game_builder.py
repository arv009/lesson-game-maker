"""Turns a teacher's lesson details into a playable game using Claude.

Step 1 - research: Claude searches the web for accurate, grade-appropriate
         facts, examples and common misconceptions about the lesson.
Step 2 - design:   Claude turns the teacher's input + research notes into a
         game (levels, challenges, matching round, boss battle) as JSON that
         matches the Pydantic schema below.
"""

from __future__ import annotations

import json
from typing import List, Literal

import anthropic
from pydantic import BaseModel, ConfigDict

from images import add_images

MODEL = "claude-haiku-5-5"  # fast, low-cost model


# --------------------------------------------------------------------------
# Game schema (what Claude must return)
# --------------------------------------------------------------------------
class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Challenge(Strict):
    type: Literal["multiple_choice", "true_false", "fill_blank"]
    question: str
    choices: List[str]  # 4 options for multiple_choice, ["True","False"] for true_false, [] for fill_blank
    answer: str  # must exactly match one of the choices (or the word/phrase for fill_blank)
    hint: str
    explanation: str


class LessonCard(Strict):
    heading: str
    key_points: List[str]
    fun_fact: str
    image_query: str  # 2-4 word search for a real photo, e.g. "leaf chloroplast microscope"


class Level(Strict):
    name: str
    objective: str
    lesson_card: LessonCard
    challenges: List[Challenge]


class Pair(Strict):
    term: str
    definition: str


class Boss(Strict):
    name: str
    taunt: str
    image_query: str
    challenges: List[Challenge]


class Source(Strict):
    title: str
    url: str


class Game(Strict):
    title: str
    tagline: str
    image_query: str  # cover photo search
    story_intro: str
    subject: str
    grade_level: str
    learning_objectives: List[str]
    levels: List[Level]
    matching_round: List[Pair]
    boss: Boss
    reflection_questions: List[str]
    teacher_notes: str
    sources: List[Source]


# --------------------------------------------------------------------------
# Helpers
# --------------------------------------------------------------------------
def _client() -> anthropic.Anthropic:
    return anthropic.Anthropic()


def _text_of(message) -> str:
    return "".join(b.text for b in message.content if b.type == "text").strip()


def _check_refusal(message) -> None:
    if message.stop_reason == "refusal":
        why = getattr(message.stop_details, "explanation", None) if message.stop_details else None
        raise RuntimeError(f"Claude declined to create this lesson game. {why or ''}".strip())


def describe_request(info: dict) -> str:
    """Formats the teacher's answers as a readable brief."""
    labels = [
        ("topic", "Lesson topic"),
        ("subject", "Subject"),
        ("grade_level", "Grade level / age of students"),
        ("objectives", "Learning objectives (what students should be able to do)"),
        ("key_terms", "Key concepts / vocabulary that must be included"),
        ("lesson_notes", "Teacher's lesson notes or textbook content"),
        ("prior_knowledge", "What students already know / common difficulties"),
        ("curriculum", "Curriculum or standard"),
        ("theme", "Game theme / setting"),
        ("difficulty", "Difficulty"),
        ("num_levels", "Number of levels"),
        ("questions_per_level", "Questions per level"),
        ("play_mode", "Play mode"),
        ("duration", "Class time available (minutes)"),
        ("language", "Language of the game"),
    ]
    lines = []
    for key, label in labels:
        value = str(info.get(key, "")).strip()
        if value:
            lines.append(f"- {label}: {value}")
    return "\n".join(lines)


# --------------------------------------------------------------------------
# Step 1: research
# --------------------------------------------------------------------------
def research_lesson(info: dict) -> tuple[str, list[dict]]:
    """Returns (research_notes, sources) found with web search."""
    client = _client()
    prompt = (
        "A teacher is turning a lesson into a classroom game. Research the lesson "
        "so the game is accurate and pitched at the right level.\n\n"
        f"Teacher's brief:\n{describe_request(info)}\n\n"
        "Search the web, then write concise research notes (plain text, under 700 words) covering:\n"
        "1. The core facts and concepts, explained at this grade level.\n"
        "2. Correct definitions for the key vocabulary.\n"
        "3. Relatable real-world examples for these students.\n"
        "4. Common misconceptions students have about this topic.\n"
        "5. One or two surprising fun facts.\n"
        "If the teacher supplied lesson notes, treat them as the main source and use "
        "research only to confirm and enrich them. Flag anything in the notes that "
        "looks factually wrong."
    )
    messages = [{"role": "user", "content": prompt}]
    tools = [{"type": "web_search_20250305", "name": "web_search", "max_uses": 6}]

    message = None
    for _ in range(4):  # resume up to 3 times on pause_turn
        with client.messages.stream(
            model=MODEL,
            max_tokens=32000,
            output_config={"effort": "medium"},
            tools=tools,
            messages=messages,
        ) as stream:
            message = stream.get_final_message()
        if message.stop_reason != "pause_turn":
            break
        messages = [messages[0], {"role": "assistant", "content": message.content}]

    _check_refusal(message)

    # Collect source links from every search result block in the conversation.
    sources: dict[str, str] = {}
    blocks = list(message.content)
    for m in messages[1:]:
        blocks = list(m["content"]) + blocks
    for block in blocks:
        if getattr(block, "type", "") == "web_search_tool_result" and isinstance(block.content, list):
            for result in block.content:
                url = getattr(result, "url", None)
                if url and url not in sources:
                    sources[url] = getattr(result, "title", url) or url

    source_list = [{"title": t, "url": u} for u, t in list(sources.items())[:8]]
    return _text_of(message), source_list


# --------------------------------------------------------------------------
# Step 2: design the game
# --------------------------------------------------------------------------
GAME_DESIGNER_SYSTEM = """You are an expert teacher and educational game designer.
You turn lessons into fun, accurate games that a teacher can run in class.

Rules for the game you design:
- Every fact must be correct and match the research notes and the teacher's notes.
- Write for the stated grade level: short sentences, familiar words, friendly tone.
- Wrap the lesson in a story that fits the requested theme. Each level is a stage of the story.
- Each level teaches first (lesson_card with 3-5 key points) and then tests with challenges.
- Mix challenge types: mostly multiple_choice, plus some true_false and fill_blank.
- multiple_choice: exactly 4 choices; the answer is copied exactly from the choices.
- true_false: choices are exactly ["True", "False"]; the answer is "True" or "False".
- fill_blank: the question contains "____"; choices is []; the answer is one short word or phrase.
- Wrong choices should reflect real misconceptions, not silly jokes.
- Hints nudge without giving the answer. Explanations say WHY the answer is right in 1-2 sentences.
- Build later levels on earlier ones and raise difficulty gradually.
- matching_round: 5-6 key term/definition pairs.
- boss: a themed villain whose challenges are the hardest, mixed-review questions (4-5 of them).
- reflection_questions: 2-3 open questions for class discussion after the game.
- teacher_notes: how to run the game in the given class time and play mode, and what to discuss after.
- Write all student-facing text in the requested language.
- Never use emoji anywhere in the game. Plain words only.
- image_query fields are short searches (2-4 plain words) for a REAL photograph on Wikipedia
  that shows the actual thing being taught (e.g. "leaf stomata microscope", "Andres Bonifacio",
  "fraction pizza slices"). The cover shows the topic itself. The boss image_query should be
  a real-world thing that fits the villain (e.g. "smog city", "volcano eruption", "storm clouds").
- Write the story, lesson cards and questions so they sound natural when read aloud by a narrator:
  short sentences, no symbols, no abbreviations.
- Make it feel exciting: high stakes in the story, energetic level names, a dramatic boss."""


def design_game(info: dict, research_notes: str, sources: list[dict]) -> dict:
    client = _client()
    prompt = (
        f"Teacher's brief:\n{describe_request(info)}\n\n"
        f"Research notes:\n{research_notes or '(no web research - rely on the teacher notes and your own knowledge)'}\n\n"
        f"Sources found (copy the relevant ones into `sources`):\n{json.dumps(sources, ensure_ascii=False)}\n\n"
        "Design the game now."
    )
    with client.messages.stream(
        model=MODEL,
        max_tokens=48000,
        system=GAME_DESIGNER_SYSTEM,
        output_config={
            "effort": "medium",
            "format": {"type": "json_schema", "schema": Game.model_json_schema()},
        },
        messages=[{"role": "user", "content": prompt}],
    ) as stream:
        message = stream.get_final_message()

    _check_refusal(message)
    if message.stop_reason == "max_tokens":
        raise RuntimeError("The game was too long to finish. Try fewer levels or questions.")

    game = Game.model_validate_json(_text_of(message)).model_dump()
    if not game["sources"]:
        game["sources"] = sources
    return game


def build_game(info: dict) -> dict:
    """Full pipeline: research (optional) then design."""
    notes, sources = ("", [])
    if info.get("do_research", True):
        notes, sources = research_lesson(info)
    game = design_game(info, notes, sources)
    add_images(game)
    game["language"] = info.get("language") or "English"
    game["play_mode"] = info.get("play_mode", "Individual")
    game["num_teams"] = int(info.get("num_teams") or 2)
    game["research_notes"] = notes
    return game
