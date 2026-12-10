"""Turns a teacher's lesson details into a playable game using Claude.

Step 1 - research: Claude searches the web for accurate, grade-appropriate
         facts, examples and common misconceptions about the lesson.
Step 2 - design:   Claude turns the teacher's input + research notes into a
         story game (chapters that teach then check, matching round, boss) as JSON that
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


class Beat(Strict):
    """One step of a chapter. Story and lesson beats teach; question beats check understanding.

    Fields that do not apply to a beat's kind are "" (or [] for choices).
    """
    kind: Literal["story", "lesson", "question"]
    speaker: str  # "Narrator", or the guide's name for lesson beats and question set-ups
    text: str  # story: what happens next; lesson: the guide teaches one idea; question: the story moment that leads to the question
    key_term: str  # lesson: the term being taught (else "")
    example: str  # lesson: a concrete, relatable example (else "")
    question_type: Literal["multiple_choice", "true_false", "fill_blank", "none"]
    question: str
    choices: List[str]
    answer: str
    hint: str
    explanation: str  # why the answer is right - the guide re-teaches with this if the student misses
    success_text: str  # question: how the story moves on when the student answers correctly


class Chapter(Strict):
    title: str
    objective: str
    image_query: str  # 2-4 word search for a real photo of what this chapter teaches
    beats: List[Beat]
    recap: List[str]  # "What you learned" - 2-4 short sentences


class Guide(Strict):
    name: str
    role: str  # e.g. "a retired astronaut", "a wise old mango tree"
    greeting: str  # first words to the student


class Pair(Strict):
    term: str
    definition: str


class Boss(Strict):
    name: str
    taunt: str
    image_query: str
    challenges: List[Challenge]
    defeat_text: str  # what happens in the story when the boss is beaten


class Source(Strict):
    title: str
    url: str


class Game(Strict):
    title: str
    tagline: str
    image_query: str  # cover photo search
    story_intro: str
    guide: Guide
    subject: str
    grade_level: str
    learning_objectives: List[str]
    chapters: List[Chapter]
    matching_round: List[Pair]
    boss: Boss
    story_ending: str
    key_takeaways: List[str]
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
        ("num_levels", "Number of chapters"),
        ("questions_per_level", "Question beats per chapter"),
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
GAME_DESIGNER_SYSTEM = """You are an expert teacher, storyteller and educational game designer.
You turn lessons into story games that TEACH students as the story unfolds, then check
that they understood. It should feel like an interactive storybook, not a quiz.

The student is the hero. A friendly guide character travels with them and teaches them.

How every chapter works (one chapter per requested level):
- Beat 1 is a "story" beat: the narrator sets the scene and the problem the hero must solve.
- Then "lesson" beats: the guide teaches ONE idea per beat inside the story. Explain it simply,
  give the key_term and a concrete example the students can picture from daily life.
  The story gives the reason to learn it (to open the gate, fix the ship, save the village).
- Then a "question" beat about what was JUST taught: text is the story moment that needs the
  knowledge ("The door will only open for someone who knows..."), then the question.
  success_text continues the story when they get it right.
- Keep alternating: story, lesson, lesson, question, story, lesson, question...
- Never ask about anything that was not taught earlier in the game.
- Use exactly the requested number of question beats per chapter, with 1-2 lesson beats
  before each question and a story beat every few beats to move the plot along.
- recap: 2-4 short sentences of what the chapter taught.

Rules:
- Every fact must be correct and match the research notes and the teacher's notes.
- Write for the stated grade level: short sentences, familiar words, warm and exciting tone.
  Each beat's text is 1-4 sentences. Use the guide's name as speaker on lesson beats.
- Beats that are not questions use question_type "none", question "", choices [], answer "",
  hint "", explanation "", success_text "". Story beats also use key_term "" and example "".
- Question beats: key_term "" and example "".
- multiple_choice: exactly 4 choices and the answer is copied exactly from the choices.
- true_false: choices are exactly ["True", "False"]; the answer is "True" or "False".
- fill_blank: the question contains "____"; choices is []; the answer is one short word or phrase.
- Wrong choices reflect real misconceptions. Hints nudge without giving the answer.
- explanation: the guide re-teaches the idea in 1-2 sentences, so a student who missed it learns it.
- matching_round: 5-6 key term/definition pairs from the lessons (the hero's field journal).
- boss: the villain of the story, faced at the climax. 4-5 mixed-review challenges on what was
  taught (type multiple_choice, true_false or fill_blank). defeat_text tells how the hero wins.
- story_ending: 2-4 sentences that wrap up the story and celebrate what the hero learned.
- key_takeaways: 3-5 one-sentence big ideas from the whole lesson.
- reflection_questions: 2-3 open questions for class discussion.
- teacher_notes: how to run the game in the given class time and play mode, and what to discuss after.
- Write all student-facing text in the requested language.
- Never use emoji anywhere. Plain words only. Write so it sounds natural read aloud:
  no symbols or abbreviations.
- image_query fields are short searches (2-4 plain words) for a REAL photograph on Wikipedia of
  the actual thing being taught (e.g. "leaf stomata microscope", "Andres Bonifacio",
  "fraction pizza slices"). The cover shows the topic. The boss image_query is a real-world
  thing that fits the villain (e.g. "smog city", "volcano eruption", "storm clouds")."""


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
