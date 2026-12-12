"""AI class assistant: the teacher asks questions about their students' progress.

Claude (claude-haiku-5-5) gets a short text summary of the class data built from the
dashboard tables, and answers only from that summary.
"""

from __future__ import annotations

import re
from collections.abc import Iterator

import anthropic
import pandas as pd

import dashboard

MODEL = "claude-haiku-5-5"
MAX_ANSWER = 8000  # tokens; a report on a whole class with next steps can be long

SYSTEM = """You are MathLaro's class assistant. You help a math teacher in the Philippines understand
their students' progress in MathLaro, a math story game. Many students are behind grade level.

How to answer:
- Students are named "Student 1", "Student 2" and so on. Always use exactly these labels for them.
- Use ONLY the class data below. Quote the real numbers (first-try %, number of answers, names).
  If the data cannot answer the question, say so plainly and say what data would help.
- Be careful with small numbers: if a student or skill has fewer than 3 answers, say it is too early to judge.
- Each chapter ends with a quiz (no hints, no re-teaching); a student below the pass mark reviews the
  chapter and retakes it. The final quiz is a post-test for the whole lesson.
- "First-try %" = questions answered right on the first try. Under 60% means the student needs help.
  A wrong first answer shows the mistake the student made: use these to name the likely misconception
  (for example "adds the denominators", "forgets to simplify").
- When asked what to do, give short, practical teaching steps a teacher can use tomorrow: small-group
  re-teaching, concrete Filipino examples (pesos, sari-sari store, kakanin), manipulatives, pairing a strong
  student with one who struggles. Never shame students.
- Write simply and briefly. Use short bullet lists and bold for names and skills. Write math as LaTeX inside
  $...$ (for example $\\frac{{1}}{{2}}$). Answer in the language the teacher writes in (English, Filipino or Taglish).

CLASS DATA (as of {when}{scope}):
{data}"""


def _pct(v) -> str:
    return "-" if v is None or pd.isna(v) else f"{int(v)}%"


# ------------------------------------------------------------------ student names stay here
# The AI does not need real names to find patterns, so names are swapped for "Student 1",
# "Student 2"... before anything is sent, and swapped back in the answer the teacher reads.
def alias_map(names) -> dict[str, str]:
    """{real name: alias}. First names that belong to only one student are mapped too, so a
    teacher's question like "How is Juan doing?" is covered."""
    full = sorted({str(n).strip() for n in names if str(n).strip()})
    out = {n: f"Student {i}" for i, n in enumerate(full, 1)}
    firsts: dict[str, list[str]] = {}
    for n in full:
        firsts.setdefault(n.split()[0], []).append(n)
    for first, owners in firsts.items():
        if len(owners) == 1 and first not in out and len(first) > 2:
            out[first] = out[owners[0]]
    return out


def _swap(text: str, mapping: dict[str, str]) -> str:
    if not mapping or not text:
        return text
    keys = sorted(mapping, key=len, reverse=True)
    pattern = re.compile(r"(?<!\w)(" + "|".join(re.escape(k) for k in keys) + r")(?!\w)")
    return pattern.sub(lambda m: mapping[m.group(1)], text)


def hide_names(text: str, mapping: dict[str, str]) -> str:
    return _swap(text, mapping)


def show_names(text: str, mapping: dict[str, str]) -> str:
    back: dict[str, str] = {}
    for real, alias in mapping.items():  # the full name wins over a first name
        if len(real) > len(back.get(alias, "")):
            back[alias] = real
    return _swap(text, back)


def class_context(d: dict[str, pd.DataFrame], students: pd.DataFrame, max_students: int = 80,
                  mapping: dict[str, str] | None = None) -> str:
    """A compact plain-text summary of the class for the model (names replaced when mapping is given)."""
    ans, att = d["answers"], d["attempts"]
    out = []
    games = sorted(set(d["roster"].title))
    out.append("Games: " + "; ".join(games))
    out.append(f"Students: {len(students)}. Played: {int((students.Plays > 0).sum())}. "
               f"Class first-try %: {dashboard.pct(ans.first_try) if len(ans) else '-'} over {len(ans)} answers.")

    out.append("\nSTUDENTS (name | section | status | first-try % | plays | games finished/joined | hints | change first->latest "
               "play | last played | now on (unfinished game) | first-try % per skill (answers))")
    for _, s in students.head(max_students).iterrows():
        a = ans[ans.student_id == s["_id"]]
        per = a.groupby("skill").first_try.agg(["mean", "count"])
        skills = "; ".join(f"{k} {round(100 * r['mean'])}% ({int(r['count'])})" for k, r in per.iterrows())
        out.append(f"- {s.Student} | {s.get('Section') or '-'} | {s.Status} | {_pct(s['First-try %'])} | {s.Plays} | "
                   f"{s['Games finished']}/{s['Games joined']} | {s['Hints used']} | {s.Change or '-'} | "
                   f"{s['Last played'] or 'never'} | {s['Now on'] or '-'} | {skills or 'no answers'}")
    if len(students) > max_students:
        out.append(f"(+{len(students) - max_students} more students not listed)")

    skills = dashboard.skills_table(ans)
    if len(skills):
        out.append("\nSKILLS, weakest first (skill | first-try % | answers | students | struggling students | hint % | avg seconds)")
        for _, r in skills.iterrows():
            out.append(f"- {r.Skill} | {r['First-try %']}% | {r.Answers} | {r.Students} | {r.Struggling or '-'} | "
                       f"{r['Hint %']}% | {r['Avg seconds']}")

    quizzes = d.get("quizzes")
    if quizzes is not None and len(quizzes):
        qz = quizzes.drop_duplicates(["run_id", "game_id", "student_id", "kind", "chapter", "attempt"])
        out.append("\nQUIZ RESULTS (student | game | quiz | try | score | passed)")
        for _, r in qz.sort_values(["name", "created"]).tail(150).iterrows():
            name = "Final quiz" if r["kind"] == "final" else f"Chapter {int(r['chapter']) + 1} quiz"
            out.append(f"- {r['name']} | {r.title} | {name} | {int(r.attempt)} | {int(r.correct)}/{int(r.total)} "
                       f"({int(r.pct)}%) | {'yes' if r.passed else 'no'}")

    qs = dashboard.questions_table(ans).head(15)
    if len(qs):
        out.append("\nHARDEST QUESTIONS (question | right answer | first-try % | answers | common wrong first answers (count) | skill)")
        for _, r in qs.iterrows():
            out.append(f"- {r.Question} | {r.Answer} | {r['First-try %']}% | {r.Answers} | "
                       f"{r['Common wrong answers'] or '-'} | {r.Skill}")

    misses = ans[(ans.first_try == 0) & (ans.wrong.astype(str).str.strip() != "")].tail(60)
    if len(misses):
        out.append("\nRECENT WRONG FIRST ANSWERS (student | question | their answer -> right answer | got it after re-teach?)")
        for _, r in misses.iterrows():
            out.append(f"- {r['name']} | {r.question} | {r.wrong} -> {r.answer} | {'yes' if r.correct else 'no'}")

    daily = dashboard.daily_table(d).tail(14)
    if len(daily):
        out.append("\nBY DAY (day | class first-try % | plays | students)")
        for _, r in daily.iterrows():
            out.append(f"- {r.Day} | {int(r['First-try %'])}% | {int(r.Plays)} | {int(r.Students)}")
    if len(att):
        out.append(f"\nScores: average best score {round(att.groupby(['student_id', 'game_id']).score.max().mean())}, "
                   f"bosses beaten in {int(att.boss.sum())} of {len(att)} plays.")
    return hide_names("\n".join(out), mapping or {})


def ask(question: str, history: list[dict], context: str, scope: str = "",
        mapping: dict[str, str] | None = None) -> Iterator[str]:
    """Streams Claude's answer, with real names put back. history = earlier [{'role','content'}] turns."""
    mapping = mapping or {}
    system = SYSTEM.format(when=dashboard.generated_at(), scope=f", {scope}" if scope else "", data=context)
    messages = [*({"role": m["role"], "content": hide_names(m["content"], mapping)} for m in history[-10:]),
                {"role": "user", "content": hide_names(question, mapping)}]
    yield from _with_names(_stream(system, messages), mapping)


def _with_names(chunks: Iterator[str], mapping: dict[str, str]) -> Iterator[str]:
    """Puts real names back. Text is passed on a line at a time so an alias is never split."""
    buf = ""
    for chunk in chunks:
        buf += chunk
        if "\n" in buf:
            done, buf = buf.rsplit("\n", 1)
            yield show_names(done + "\n", mapping)
    if buf:
        yield show_names(buf, mapping)


def _stream(system: str, messages: list[dict]) -> Iterator[str]:
    client = anthropic.Anthropic()
    with client.messages.stream(
        model=MODEL,
        max_tokens=MAX_ANSWER,
        system=[{"type": "text", "text": system, "cache_control": {"type": "ephemeral"}}],
        messages=messages,
    ) as stream:
        yield from stream.text_stream
        if stream.get_final_message().stop_reason == "max_tokens":  # never stop mid-sentence without saying so
            yield ("\n\n*The answer was too long and stopped here. Ask about fewer students at a time, "
                   "or ask \"Continue\" to get the rest.*")
