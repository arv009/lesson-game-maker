"""Accounts, games, game codes, joins and scores.

Uses DATABASE_URL when it is set (for example a free Supabase Postgres database, which keeps
data when the hosted app restarts). Otherwise uses a local SQLite file, data/lesson_games.db.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import secrets
import time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

from sqlalchemy import bindparam, create_engine, text

BASE = Path(__file__).parent
CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # no 0/O or 1/I, easy to read aloud
PH = timezone(timedelta(hours=8))  # Philippine time, for daily streaks

_engine = None


def engine():
    global _engine
    if _engine is None:
        url = os.environ.get("DATABASE_URL", "").strip()
        # Use the psycopg (version 3) driver for Postgres links, whatever form they come in.
        for prefix in ("postgres://", "postgresql://", "postgresql+psycopg2://"):
            if url.startswith(prefix):
                url = "postgresql+psycopg://" + url[len(prefix):]
                break
        if not url:
            (BASE / "data").mkdir(exist_ok=True)
            url = f"sqlite:///{BASE / 'data' / 'lesson_games.db'}"
        _engine = create_engine(url, pool_pre_ping=True)
        _create_tables()
        _add_missing_columns()
    return _engine


def using_shared_database() -> bool:
    return bool(os.environ.get("DATABASE_URL", "").strip())


def _add_missing_columns() -> None:
    """Columns added after a table was first created (existing databases need them added)."""
    from sqlalchemy import inspect
    have = {c["name"] for c in inspect(_engine).get_columns("answers")}
    user_cols = {c["name"] for c in inspect(_engine).get_columns("users")}
    with _engine.begin() as c:
        if "photo" not in user_cols:
            c.execute(text("ALTER TABLE users ADD COLUMN photo TEXT NOT NULL DEFAULT ''"))
        if "avatar" not in user_cols:
            c.execute(text("ALTER TABLE users ADD COLUMN avatar TEXT NOT NULL DEFAULT ''"))
        if "must_change" not in user_cols:  # 1 = signed in with a temporary password from the teacher
            c.execute(text("ALTER TABLE users ADD COLUMN must_change INTEGER NOT NULL DEFAULT 0"))
        if "recovery" not in user_cols:  # hash of a teacher's one-time recovery code
            c.execute(text("ALTER TABLE users ADD COLUMN recovery TEXT NOT NULL DEFAULT ''"))
        att_cols = {c["name"] for c in inspect(_engine).get_columns("attempts")}
        if "offline" not in att_cols:
            c.execute(text("ALTER TABLE attempts ADD COLUMN offline INTEGER NOT NULL DEFAULT 0"))
        if "left_game" not in att_cols:  # times the student left the tab or full screen mid-chapter
            c.execute(text("ALTER TABLE attempts ADD COLUMN left_game INTEGER NOT NULL DEFAULT 0"))
        if "quiz" not in have:
            c.execute(text("ALTER TABLE answers ADD COLUMN quiz TEXT NOT NULL DEFAULT ''"))
        if "quiz_try" not in have:
            c.execute(text("ALTER TABLE answers ADD COLUMN quiz_try INTEGER NOT NULL DEFAULT 0"))


def _create_tables() -> None:
    with _engine.begin() as c:
        c.execute(text("""CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
            role TEXT NOT NULL, pw_hash TEXT NOT NULL, created BIGINT NOT NULL, avatar TEXT NOT NULL DEFAULT '',
            photo TEXT NOT NULL DEFAULT '')"""))
        c.execute(text("""CREATE TABLE IF NOT EXISTS games (
            id TEXT PRIMARY KEY, teacher_id TEXT, code TEXT UNIQUE NOT NULL, title TEXT NOT NULL,
            data TEXT NOT NULL, is_open INTEGER NOT NULL DEFAULT 1, created BIGINT NOT NULL)"""))
        c.execute(text("""CREATE TABLE IF NOT EXISTS joins (
            student_id TEXT NOT NULL, game_id TEXT NOT NULL, joined BIGINT NOT NULL,
            PRIMARY KEY (student_id, game_id))"""))
        c.execute(text("""CREATE TABLE IF NOT EXISTS attempts (
            id TEXT PRIMARY KEY, run_id TEXT UNIQUE NOT NULL, game_id TEXT NOT NULL, student_id TEXT NOT NULL,
            score INTEGER NOT NULL, correct INTEGER NOT NULL, answered INTEGER NOT NULL,
            best_streak INTEGER NOT NULL, stars INTEGER NOT NULL, boss INTEGER NOT NULL,
            hints INTEGER NOT NULL, created BIGINT NOT NULL, offline INTEGER NOT NULL DEFAULT 0,
            left_game INTEGER NOT NULL DEFAULT 0)"""))
        c.execute(text("""CREATE TABLE IF NOT EXISTS answers (
            id TEXT PRIMARY KEY, run_id TEXT NOT NULL, game_id TEXT NOT NULL, student_id TEXT NOT NULL,
            chapter INTEGER, boss INTEGER NOT NULL, retry INTEGER NOT NULL, skill TEXT NOT NULL,
            question TEXT NOT NULL, answer TEXT NOT NULL, qtype TEXT NOT NULL, mode TEXT NOT NULL,
            first_try INTEGER NOT NULL, correct INTEGER NOT NULL, tries INTEGER NOT NULL, hint INTEGER NOT NULL,
            secs INTEGER NOT NULL, wrong TEXT NOT NULL, created BIGINT NOT NULL)"""))
        c.execute(text("CREATE INDEX IF NOT EXISTS answers_game ON answers (game_id)"))
        c.execute(text("""CREATE TABLE IF NOT EXISTS quiz_results (
            id TEXT PRIMARY KEY, run_id TEXT NOT NULL, game_id TEXT NOT NULL, student_id TEXT NOT NULL,
            kind TEXT NOT NULL, chapter INTEGER, attempt INTEGER NOT NULL, correct INTEGER NOT NULL,
            total INTEGER NOT NULL, pct INTEGER NOT NULL, passed INTEGER NOT NULL, created BIGINT NOT NULL)"""))
        c.execute(text("""CREATE TABLE IF NOT EXISTS sections (
            id TEXT PRIMARY KEY, teacher_id TEXT NOT NULL, name TEXT NOT NULL, code TEXT UNIQUE NOT NULL,
            created BIGINT NOT NULL)"""))
        c.execute(text("""CREATE TABLE IF NOT EXISTS section_members (
            teacher_id TEXT NOT NULL, student_id TEXT NOT NULL, section_id TEXT NOT NULL, added BIGINT NOT NULL,
            PRIMARY KEY (teacher_id, student_id))"""))
        c.execute(text("""CREATE TABLE IF NOT EXISTS dropped (
            teacher_id TEXT NOT NULL, student_id TEXT NOT NULL, dropped BIGINT NOT NULL,
            PRIMARY KEY (teacher_id, student_id))"""))
        c.execute(text("""CREATE TABLE IF NOT EXISTS progress (
            student_id TEXT NOT NULL, game_id TEXT NOT NULL, data TEXT NOT NULL, updated BIGINT NOT NULL,
            PRIMARY KEY (student_id, game_id))"""))


def _rows(sql: str, **params) -> list[dict]:
    with engine().connect() as c:
        return [dict(r._mapping) for r in c.execute(text(sql), params)]


def _run(sql: str, **params) -> None:
    with engine().begin() as c:
        c.execute(text(sql), params)


# ------------------------------------------------------------------ accounts
def _hash(password: str, salt: str | None = None) -> str:
    salt = salt or secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), 200_000).hex()
    return f"{salt}${digest}"


def create_user(username: str, name: str, password: str, role: str) -> dict:
    username = username.strip().lower()
    if not username.replace("_", "").replace(".", "").isalnum() or not 3 <= len(username) <= 30:
        raise ValueError("Username must be 3 to 30 letters or numbers (no spaces).")
    _check_password(password)
    if not name.strip():
        raise ValueError("Please enter your name.")
    if _rows("SELECT id FROM users WHERE username = :u", u=username):
        raise ValueError("That username is taken. Try another one.")
    user = {"id": uuid.uuid4().hex, "username": username, "name": name.strip()[:40], "role": role, "avatar": ""}
    _run("INSERT INTO users (id, username, name, role, pw_hash, created) VALUES (:id, :u, :n, :r, :p, :t)",
         id=user["id"], u=username, n=user["name"], r=role, p=_hash(password), t=int(time.time()))
    return user


def delete_account(user_id: str) -> None:
    """Deletes a user for good. A teacher's games (with every score in them) and sections go too;
    a student's scores, answers and progress go too."""
    rows = _rows("SELECT role FROM users WHERE id = :id", id=user_id)
    if not rows:
        return
    if rows[0]["role"] == "teacher":
        for g in _rows("SELECT id FROM games WHERE teacher_id = :t", t=user_id):
            delete_game(g["id"])
        for table in ("section_members", "sections", "dropped"):
            _run(f"DELETE FROM {table} WHERE teacher_id = :id", id=user_id)
    for table in ("progress", "quiz_results", "answers", "attempts", "joins", "section_members", "dropped"):
        _run(f"DELETE FROM {table} WHERE student_id = :id", id=user_id)
    _run("DELETE FROM users WHERE id = :id", id=user_id)


def login(username: str, password: str) -> dict | None:
    rows = _rows("SELECT * FROM users WHERE username = :u", u=username.strip().lower())
    if not rows:
        return None
    salt = rows[0]["pw_hash"].split("$", 1)[0]
    if not hmac.compare_digest(_hash(password, salt), rows[0]["pw_hash"]):
        return None
    user = {k: rows[0].get(k) or "" for k in ("id", "username", "name", "role", "avatar", "photo")}
    user["must_change"] = bool(rows[0].get("must_change"))
    return user


# ------------------------------------------------------------------ forgotten passwords
# Students have no email, so a student who forgets asks their teacher, who makes a temporary
# password; the student must choose a new one when they sign in with it. Teachers keep a
# one-time recovery code they saved at sign-up.
TEMP_WORDS = ["mangga", "saging", "bayabas", "kalamansi", "niyog", "papaya", "langka", "atis", "duhat", "santol"]


def _check_password(password: str) -> None:
    if len(password) < 4:
        raise ValueError("Password must be at least 4 characters.")


def change_password(user_id: str, new_password: str) -> None:
    _check_password(new_password)
    _run("UPDATE users SET pw_hash = :p, must_change = 0 WHERE id = :id", p=_hash(new_password), id=user_id)


def reset_student_password(teacher_id: str, student_id: str) -> str:
    """A teacher gives one of their students a temporary password. Returns it."""
    if student_id not in {r["student_id"] for r in teacher_students(teacher_id)}:
        raise ValueError("You can only reset the password of a student in your games or sections.")
    temp = f"{secrets.choice(TEMP_WORDS)}{secrets.randbelow(9000) + 1000}"
    _run("UPDATE users SET pw_hash = :p, must_change = 1 WHERE id = :id AND role = 'student'",
         p=_hash(temp), id=student_id)
    return temp


def new_recovery_code(user_id: str) -> str:
    """Makes a teacher's recovery code (shown once; only its hash is kept). Any older code stops working."""
    raw = "".join(secrets.choice("ABCDEFGHJKMNPQRSTUVWXYZ23456789") for _ in range(12))
    _run("UPDATE users SET recovery = :r WHERE id = :id", r=_hash(raw), id=user_id)
    return "-".join(raw[i:i + 4] for i in range(0, 12, 4))


def has_recovery_code(user_id: str) -> bool:
    rows = _rows("SELECT recovery FROM users WHERE id = :id", id=user_id)
    return bool(rows and rows[0]["recovery"])


def reset_with_recovery(username: str, code: str, new_password: str) -> str | None:
    """A teacher who forgot their password: the recovery code sets a new password.
    Returns a fresh recovery code (the used one stops working), or None if the code is wrong."""
    _check_password(new_password)
    rows = _rows("SELECT id, recovery FROM users WHERE username = :u AND role = 'teacher'", u=username.strip().lower())
    raw = code.upper().replace("-", "").replace(" ", "")
    if not rows or not rows[0]["recovery"] or not raw:
        return None
    salt = rows[0]["recovery"].split("$", 1)[0]
    if not hmac.compare_digest(_hash(raw, salt), rows[0]["recovery"]):
        return None
    change_password(rows[0]["id"], new_password)
    return new_recovery_code(rows[0]["id"])


# ------------------------------------------------------------------ games
def update_profile(user_id: str, name: str, avatar: str) -> None:
    if not name.strip():
        raise ValueError("Please enter your name.")
    _run("UPDATE users SET name = :n, avatar = :a WHERE id = :id", n=name.strip()[:40], a=avatar[:30], id=user_id)


def update_photo(user_id: str, photo: str) -> None:
    """A small profile photo as a data URI ("" removes it)."""
    if photo and (not photo.startswith("data:image/jpeg;base64,") or len(photo) > 200_000):
        raise ValueError("That photo could not be saved.")
    _run("UPDATE users SET photo = :p WHERE id = :id", p=photo, id=user_id)


def _new_code() -> str:
    while True:
        code = "".join(secrets.choice(CODE_ALPHABET) for _ in range(6))
        if not _rows("SELECT id FROM games WHERE code = :c", c=code) and \
                not _rows("SELECT id FROM sections WHERE code = :c", c=code):
            return code


def save_game(game_id: str, teacher_id: str | None, game: dict, code: str | None = None) -> str:
    code = code or _new_code()
    _run("INSERT INTO games (id, teacher_id, code, title, data, is_open, created) "
         "VALUES (:id, :t, :c, :title, :d, 1, :now)",
         id=game_id, t=teacher_id, c=code, title=game.get("title", "Math game"),
         d=json.dumps(game, ensure_ascii=False), now=int(time.time()))
    return code


def ensure_sample(game_id: str, game: dict, code: str = "SAMPLE") -> None:
    """The built-in demo game anyone can join with the code SAMPLE."""
    rows = _rows("SELECT data FROM games WHERE id = :id", id=game_id)
    if not rows:
        save_game(game_id, None, game, code)
    elif json.loads(rows[0]["data"]) != game:  # the sample file was updated: refresh it, keep its code and scores
        _run("UPDATE games SET data = :d, title = :t WHERE id = :id",
             d=json.dumps(game, ensure_ascii=False), t=game.get("title", "Sample"), id=game_id)


def get_game(game_id: str) -> dict | None:
    rows = _rows("SELECT * FROM games WHERE id = :id", id=game_id)
    return _game_row(rows[0]) if rows else None


def _game_row(r: dict) -> dict:
    return {"id": r["id"], "teacher_id": r["teacher_id"], "code": r["code"], "title": r["title"],
            "is_open": bool(r["is_open"]), "created": r["created"], "data": json.loads(r["data"])}


def teacher_games(teacher_id: str) -> list[dict]:
    rows = _rows("SELECT * FROM games WHERE teacher_id = :t ORDER BY created DESC", t=teacher_id)
    return [_game_row(r) for r in rows]


def set_open(game_id: str, is_open: bool) -> None:
    _run("UPDATE games SET is_open = :o WHERE id = :id", o=int(is_open), id=game_id)


def delete_game(game_id: str) -> None:
    for table, col in (("progress", "game_id"), ("quiz_results", "game_id"), ("answers", "game_id"), ("attempts", "game_id"), ("joins", "game_id"), ("games", "id")):
        _run(f"DELETE FROM {table} WHERE {col} = :id", id=game_id)


# ------------------------------------------------------------------ students
def join_by_code(student_id: str, code: str) -> dict:
    """Joins a game, or a section when the code is a section code (then returns {"section": name})."""
    code = code.strip().upper().replace(" ", "")
    rows = _rows("SELECT * FROM games WHERE code = :c", c=code)
    if not rows:
        sec = _rows("SELECT * FROM sections WHERE code = :c", c=code)
        if sec:
            set_section(sec[0]["teacher_id"], student_id, sec[0]["id"])
            return {"section": sec[0]["name"]}
        raise ValueError("No game has that code. Check the code with your teacher.")
    game = _game_row(rows[0])
    if not game["is_open"]:
        raise ValueError("Your teacher has closed this game for now.")
    _run("INSERT INTO joins (student_id, game_id, joined) VALUES (:s, :g, :t) ON CONFLICT DO NOTHING",
         s=student_id, g=game["id"], t=int(time.time()))
    return game


def student_games(student_id: str) -> list[dict]:
    rows = _rows("SELECT g.* FROM games g JOIN joins j ON j.game_id = g.id "
                 "WHERE j.student_id = :s ORDER BY j.joined DESC", s=student_id)
    return [_game_row(r) for r in rows]


def record_attempt(game_id: str, student_id: str, r: dict, offline: bool = False, when: int | None = None) -> bool:
    """Saves one finished play-through. Returns False if it was already saved."""
    run_id = str(r.get("run", ""))[:60]
    if not run_id or _rows("SELECT id FROM attempts WHERE run_id = :r", r=run_id):
        return False
    _run("INSERT INTO attempts (id, run_id, game_id, student_id, score, correct, answered, best_streak, "
         "stars, boss, hints, created, offline, left_game) "
         "VALUES (:id, :run, :g, :s, :score, :c, :a, :bs, :st, :b, :h, :t, :off, :left)",
         id=uuid.uuid4().hex, run=run_id, g=game_id, s=student_id,
         score=max(0, min(int(r.get("score", 0)), 100_000)), c=int(r.get("correct", 0)),
         a=int(r.get("answered", 0)), bs=int(r.get("best_streak", 0)), st=int(r.get("stars", 0)),
         b=int(bool(r.get("boss"))), h=int(r.get("hints", 0)), t=when or int(time.time()), off=int(offline),
         left=max(0, min(int(r.get("left", 0) or 0), 999)))
    _save_answers(run_id, game_id, student_id, r.get("answers"))
    _save_quizzes(run_id, game_id, student_id, r.get("quizzes"))
    return True


def _questions_in(node, out: set) -> set:
    """Every question text in a game (chapters, quizzes, boss), to check an uploaded results file."""
    if isinstance(node, dict):
        for k, v in node.items():
            if k == "question" and isinstance(v, str):
                out.add(v[:300].strip())  # the game logs the first 300 characters
            else:
                _questions_in(v, out)
    elif isinstance(node, list):
        for v in node:
            _questions_in(v, out)
    return out


def upload_offline(student_id: str, data) -> dict:
    """Adds a results file saved by the offline game. Returns the game. Raises ValueError for the student."""
    if not isinstance(data, dict) or data.get("kind") != "mathlaro-results" or not isinstance(data.get("result"), dict):
        raise ValueError("This is not a MathLaro results file.")
    game = get_game(str(data.get("game_id", "")))
    if not game:
        raise ValueError("The game in this file is not in MathLaro anymore. Ask your teacher.")
    r = data["result"]
    answers = r.get("answers") if isinstance(r.get("answers"), list) else []
    known = _questions_in(game["data"], set())
    try:
        answered, correct = int(r.get("answered", 0)), int(r.get("correct", 0))
    except (TypeError, ValueError):
        raise ValueError("This results file is damaged.") from None
    if not answers or any(not isinstance(a, dict) or str(a.get("question", ""))[:300].strip() not in known for a in answers) \
            or not 0 <= correct <= answered <= len(answers) + 5:
        raise ValueError("This results file does not match the game. It may have been changed.")
    when = None
    try:  # keep the day it was played (for streaks and progress charts), never a future time
        from datetime import datetime as _dt
        t = int(_dt.fromisoformat(str(data.get("finished", "")).replace("Z", "+00:00")).timestamp())
        when = t if 0 < t <= time.time() + 300 else None
    except ValueError:
        pass
    _run("INSERT INTO joins (student_id, game_id, joined) VALUES (:s, :g, :t) ON CONFLICT DO NOTHING",
         s=student_id, g=game["id"], t=int(time.time()))
    if not record_attempt(game["id"], student_id, r, offline=True, when=when):
        raise ValueError(f"These results for {game['title']} were already added.")
    return game


def _save_quizzes(run_id: str, game_id: str, student_id: str, quizzes) -> None:
    if not isinstance(quizzes, list):
        return
    now, rows = int(time.time()), []
    for q in quizzes[:100]:
        if not isinstance(q, dict) or not q.get("total"):
            continue
        ch = q.get("chapter")
        total = max(1, min(int(q["total"]), 100))
        correct = max(0, min(int(q.get("correct") or 0), total))
        rows.append(dict(id=uuid.uuid4().hex, run=run_id, g=game_id, s=student_id,
                         kind="final" if q.get("kind") == "final" else "chapter",
                         ch=int(ch) if isinstance(ch, (int, float)) else None,
                         att=max(1, min(int(q.get("attempt") or 1), 50)), c=correct, tot=total,
                         pct=round(100 * correct / total), ok=int(bool(q.get("passed"))), t=now))
    if rows:
        with engine().begin() as c:
            c.execute(text("INSERT INTO quiz_results (id, run_id, game_id, student_id, kind, chapter, attempt, "
                           "correct, total, pct, passed, created) VALUES (:id, :run, :g, :s, :kind, :ch, :att, "
                           ":c, :tot, :pct, :ok, :t)"), rows)


def _save_answers(run_id: str, game_id: str, student_id: str, answers) -> None:
    """Every question of one play-through, so the teacher can see where students struggle."""
    if not isinstance(answers, list):
        return
    now, rows = int(time.time()), []
    for a in answers[:200]:
        if not isinstance(a, dict):
            continue
        ch = a.get("chapter")
        rows.append(dict(id=uuid.uuid4().hex, run=run_id, g=game_id, s=student_id,
                         ch=int(ch) if isinstance(ch, (int, float)) else None,
                         boss=int(bool(a.get("boss"))), retry=int(bool(a.get("retry"))),
                         skill=str(a.get("skill", ""))[:120], q=str(a.get("question", ""))[:300],
                         ans=str(a.get("answer", ""))[:120], qt=str(a.get("type", ""))[:20],
                         mode=str(a.get("game", ""))[:20], ft=int(bool(a.get("first_try"))),
                         ok=int(bool(a.get("correct"))), tries=max(0, min(int(a.get("tries") or 0), 20)),
                         hint=int(bool(a.get("hint"))), secs=max(0, min(int(a.get("secs") or 0), 3600)),
                         wrong=str(a.get("wrong", ""))[:120], quiz=str(a.get("quiz", ""))[:10],
                         qtry=max(0, min(int(a.get("quiz_try") or 0), 50)), t=now))
    if rows:
        with engine().begin() as c:
            c.execute(text("INSERT INTO answers (id, run_id, game_id, student_id, chapter, boss, retry, skill, "
                           "question, answer, qtype, mode, first_try, correct, tries, hint, secs, wrong, quiz, quiz_try, created) "
                           "VALUES (:id, :run, :g, :s, :ch, :boss, :retry, :skill, :q, :ans, :qt, :mode, :ft, "
                           ":ok, :tries, :hint, :secs, :wrong, :quiz, :qtry, :t)"), rows)


def teacher_quizzes(teacher_id: str) -> list[dict]:
    """Quiz results from finished play-throughs of this teacher's games."""
    return _rows("""SELECT q.run_id, q.game_id, g.title, q.student_id, u.name, q.kind, q.chapter, q.attempt,
                q.correct, q.total, q.pct, q.passed, q.created
            FROM quiz_results q JOIN users u ON u.id = q.student_id JOIN games g ON g.id = q.game_id
            WHERE g.teacher_id = :t ORDER BY q.created""", t=teacher_id)


# ------------------------------------------------------------------ sections (class groups)
def create_section(teacher_id: str, name: str) -> dict:
    name = " ".join(name.split())[:40]
    if not name:
        raise ValueError("Please type a name for the section.")
    if any(s["name"].lower() == name.lower() for s in teacher_sections(teacher_id)):
        raise ValueError("You already have a section with that name.")
    sec = {"id": uuid.uuid4().hex, "name": name, "code": _new_code()}
    _run("INSERT INTO sections (id, teacher_id, name, code, created) VALUES (:id, :t, :n, :c, :now)",
         id=sec["id"], t=teacher_id, n=name, c=sec["code"], now=int(time.time()))
    return sec


def teacher_sections(teacher_id: str) -> list[dict]:
    """This teacher's sections, with how many students are in each."""
    return _rows("""SELECT s.id, s.name, s.code, s.created,
                (SELECT COUNT(*) FROM section_members m WHERE m.section_id = s.id) AS students
            FROM sections s WHERE s.teacher_id = :t ORDER BY s.name""", t=teacher_id)


def rename_section(teacher_id: str, section_id: str, name: str) -> None:
    name = " ".join(name.split())[:40]
    if not name:
        raise ValueError("Please type a name for the section.")
    if any(s["name"].lower() == name.lower() and s["id"] != section_id for s in teacher_sections(teacher_id)):
        raise ValueError("You already have a section with that name.")
    _run("UPDATE sections SET name = :n WHERE id = :id AND teacher_id = :t", n=name, id=section_id, t=teacher_id)


def delete_section(teacher_id: str, section_id: str) -> None:
    """Removes the section. Its students stay (with no section); no scores are deleted."""
    _run("DELETE FROM section_members WHERE section_id = :id AND teacher_id = :t", id=section_id, t=teacher_id)
    _run("DELETE FROM sections WHERE id = :id AND teacher_id = :t", id=section_id, t=teacher_id)


def set_section(teacher_id: str, student_id: str, section_id: str | None) -> None:
    """Puts a student in one of this teacher's sections (None = no section). One section per teacher."""
    _run("DELETE FROM section_members WHERE teacher_id = :t AND student_id = :s", t=teacher_id, s=student_id)
    if section_id:
        _run("INSERT INTO section_members (teacher_id, student_id, section_id, added) VALUES (:t, :s, :sec, :now)",
             t=teacher_id, s=student_id, sec=section_id, now=int(time.time()))


def teacher_members(teacher_id: str) -> list[dict]:
    """Every student in one of this teacher's sections."""
    return _rows("""SELECT m.student_id, u.name, u.photo, u.username, m.section_id, s.name AS section
            FROM section_members m JOIN users u ON u.id = m.student_id JOIN sections s ON s.id = m.section_id
            WHERE m.teacher_id = :t ORDER BY s.name, u.name""", t=teacher_id)


def teacher_students(teacher_id: str) -> list[dict]:
    """Every student of this teacher (joined a game or is in a section), with their section."""
    rows = _rows("""SELECT DISTINCT u.id AS student_id, u.name, u.username FROM users u
            WHERE u.id IN (SELECT j.student_id FROM joins j JOIN games g ON g.id = j.game_id WHERE g.teacher_id = :t)
               OR u.id IN (SELECT student_id FROM section_members WHERE teacher_id = :t)
            ORDER BY u.name""", t=teacher_id)
    sec = {m["student_id"]: m for m in teacher_members(teacher_id)}
    gone = dropped_ids(teacher_id)
    for r in rows:
        r["dropped"] = r["student_id"] in gone
        r["section_id"] = sec.get(r["student_id"], {}).get("section_id")
        r["section"] = sec.get(r["student_id"], {}).get("section", "")
    return rows


# ------------------------------------------------------------------ dropped students
def set_dropped(teacher_id: str, student_id: str, dropped: bool) -> None:
    """Dropped students are hidden from this teacher's dashboard. Nothing is deleted; it can be undone."""
    _run("DELETE FROM dropped WHERE teacher_id = :t AND student_id = :s", t=teacher_id, s=student_id)
    if dropped:
        _run("INSERT INTO dropped (teacher_id, student_id, dropped) VALUES (:t, :s, :now)",
             t=teacher_id, s=student_id, now=int(time.time()))


def dropped_ids(teacher_id: str) -> set[str]:
    return {r["student_id"] for r in _rows("SELECT student_id FROM dropped WHERE teacher_id = :t", t=teacher_id)}


def student_sections(student_id: str) -> list[dict]:
    """The sections a student is in (one per teacher)."""
    return _rows("""SELECT s.id, s.name, s.teacher_id, u.name AS teacher FROM section_members m
            JOIN sections s ON s.id = m.section_id JOIN users u ON u.id = m.teacher_id
            WHERE m.student_id = :s ORDER BY s.name""", s=student_id)


def all_sections() -> list[dict]:
    """Every section of every teacher, for students to pick from."""
    return _rows("""SELECT s.id, s.name, s.teacher_id, u.name AS teacher FROM sections s
            JOIN users u ON u.id = s.teacher_id ORDER BY s.name, u.name""")


def join_section(student_id: str, section_id: str) -> None:
    rows = _rows("SELECT teacher_id FROM sections WHERE id = :id", id=section_id)
    if rows:
        set_section(rows[0]["teacher_id"], student_id, section_id)


# ------------------------------------------------------------------ save and continue
def save_progress(game_id: str, student_id: str, data: dict | None) -> None:
    """Where a student stopped in a game (after a chapter). None clears it."""
    _run("DELETE FROM progress WHERE student_id = :s AND game_id = :g", s=student_id, g=game_id)
    if data:
        raw = json.dumps(data, ensure_ascii=False)
        if len(raw) < 400_000:
            _run("INSERT INTO progress (student_id, game_id, data, updated) VALUES (:s, :g, :d, :t)",
                 s=student_id, g=game_id, d=raw, t=int(time.time()))


def get_progress(game_id: str, student_id: str) -> dict | None:
    rows = _rows("SELECT data FROM progress WHERE student_id = :s AND game_id = :g", s=student_id, g=game_id)
    return json.loads(rows[0]["data"]) if rows else None


def teacher_progress(teacher_id: str) -> list[dict]:
    """Unfinished games: which chapter each student has reached."""
    return _rows("""SELECT p.student_id, p.game_id, p.data, p.updated FROM progress p
            JOIN games g ON g.id = p.game_id WHERE g.teacher_id = :t""", t=teacher_id)


# ------------------------------------------------------------------ teacher dashboard data
def teacher_roster(teacher_id: str) -> list[dict]:
    """Every (student, game) pair where a student joined one of this teacher's games."""
    return _rows("""SELECT u.id AS student_id, u.name, u.photo, u.username, g.id AS game_id, g.title, j.joined
            FROM joins j JOIN users u ON u.id = j.student_id JOIN games g ON g.id = j.game_id
            WHERE g.teacher_id = :t ORDER BY u.name""", t=teacher_id)


def teacher_attempts(teacher_id: str) -> list[dict]:
    """Every finished play-through of this teacher's games."""
    return _rows("""SELECT a.run_id, a.game_id, g.title, a.student_id, u.name, a.score, a.correct, a.answered,
                a.best_streak, a.stars, a.boss, a.hints, a.created, a.offline, a.left_game
            FROM attempts a JOIN users u ON u.id = a.student_id JOIN games g ON g.id = a.game_id
            WHERE g.teacher_id = :t ORDER BY a.created""", t=teacher_id)


def teacher_answers(teacher_id: str) -> list[dict]:
    """Every answered question in this teacher's games."""
    return _rows("""SELECT a.run_id, a.game_id, g.title, a.student_id, u.name, a.chapter, a.boss, a.retry,
                a.skill, a.question, a.answer, a.qtype, a.mode, a.first_try, a.correct, a.tries, a.hint,
                a.secs, a.wrong, a.quiz, a.quiz_try, a.created
            FROM answers a JOIN users u ON u.id = a.student_id JOIN games g ON g.id = a.game_id
            WHERE g.teacher_id = :t ORDER BY a.created""", t=teacher_id)


# ------------------------------------------------------------------ leaderboards and progress
def game_leaderboard(game_id: str, limit: int = 50) -> list[dict]:
    """Best score of each student in one game, highest first."""
    rows = _rows("""SELECT u.id AS student_id, u.name, u.photo, a.score, a.correct, a.answered, a.stars, a.created,
                (SELECT COUNT(*) FROM attempts x WHERE x.game_id = a.game_id AND x.student_id = a.student_id) AS plays
            FROM attempts a JOIN users u ON u.id = a.student_id
            WHERE a.game_id = :g AND a.score = (SELECT MAX(score) FROM attempts b
                                                 WHERE b.game_id = a.game_id AND b.student_id = a.student_id)
            ORDER BY a.score DESC, a.created ASC""", g=game_id)
    seen, out = set(), []
    for r in rows:  # ties on the same best score: keep the first
        if r["student_id"] not in seen:
            seen.add(r["student_id"])
            out.append(r)
    return out[:limit]


def xp_of(student_id: str, teacher_id: str | None = None) -> int:
    """XP = the sum of a student's best score in each game (optionally only one teacher's games)."""
    rows = _rows("""SELECT a.game_id, MAX(a.score) AS best FROM attempts a JOIN games g ON g.id = a.game_id
            WHERE a.student_id = :s GROUP BY a.game_id""" if teacher_id is None else
                 """SELECT a.game_id, MAX(a.score) AS best FROM attempts a JOIN games g ON g.id = a.game_id
            WHERE a.student_id = :s AND g.teacher_id = :t GROUP BY a.game_id""", s=student_id, t=teacher_id)
    return sum(int(r["best"]) for r in rows)


def class_ranking(teacher_id: str | None) -> list[dict]:
    """Every student who played this teacher's games, ranked by XP from those games."""
    rows = _rows("""SELECT a.student_id, u.name, a.game_id, MAX(a.score) AS best FROM attempts a
            JOIN games g ON g.id = a.game_id JOIN users u ON u.id = a.student_id
            WHERE """ + ("g.teacher_id IS NULL" if teacher_id is None else "g.teacher_id = :t") +
                 " GROUP BY a.student_id, u.name, a.game_id", t=teacher_id)
    totals: dict[str, dict] = {}
    for r in rows:
        t = totals.setdefault(r["student_id"], {"student_id": r["student_id"], "name": r["name"],
                                                     "photo": "", "xp": 0, "games": 0})
        t["xp"] += int(r["best"])
        t["games"] += 1
    if totals:  # photos looked up once per student, not once per game
        with engine().connect() as c:
            q = text("SELECT id, photo FROM users WHERE id IN :ids").bindparams(bindparam("ids", expanding=True))
            for r in c.execute(q, {"ids": list(totals)}):
                totals[r.id]["photo"] = r.photo or ""
    return sorted(totals.values(), key=lambda t: -t["xp"])


def student_attempts(student_id: str) -> list[dict]:
    return _rows("SELECT a.*, g.title FROM attempts a JOIN games g ON g.id = a.game_id "
                 "WHERE a.student_id = :s ORDER BY a.created DESC", s=student_id)


def game_results(game_id: str) -> list[dict]:
    """Per-student summary for the teacher: plays, best score, average accuracy."""
    rows = _rows("SELECT a.*, u.name, u.username FROM attempts a JOIN users u ON u.id = a.student_id "
                 "WHERE a.game_id = :g AND a.student_id NOT IN (SELECT d.student_id FROM dropped d "
                 "JOIN games g ON g.teacher_id = d.teacher_id WHERE g.id = :g) ORDER BY a.created", g=game_id)
    by: dict[str, dict] = {}
    for r in rows:
        s = by.setdefault(r["student_id"], {"Student": r["name"], "Username": r["username"], "Plays": 0,
                                            "Best score": 0, "Correct": 0, "Answered": 0, "Last played": 0})
        s["Plays"] += 1
        s["Best score"] = max(s["Best score"], r["score"])
        s["Correct"] += r["correct"]
        s["Answered"] += r["answered"]
        s["Last played"] = r["created"]
    out = []
    for s in by.values():
        s["Accuracy"] = f"{round(100 * s['Correct'] / s['Answered'])}%" if s["Answered"] else "-"
        s["Last played"] = datetime.fromtimestamp(s["Last played"], PH).strftime("%b %d, %I:%M %p")
        del s["Correct"], s["Answered"]
        out.append(s)
    joined = _rows("SELECT COUNT(*) AS n FROM joins WHERE game_id = :g AND student_id NOT IN (SELECT d.student_id "
                   "FROM dropped d JOIN games g ON g.teacher_id = d.teacher_id WHERE g.id = :g)", g=game_id)[0]["n"]
    return sorted(out, key=lambda s: -s["Best score"]), int(joined)


def day_streak(student_id: str) -> int:
    """How many days in a row (Philippine time) the student has finished a game, up to today."""
    days = {datetime.fromtimestamp(r["created"], PH).date() for r in
            _rows("SELECT created FROM attempts WHERE student_id = :s", s=student_id)}
    today = datetime.now(PH).date()
    day = today if today in days else today - timedelta(days=1)
    streak = 0
    while day in days:
        streak += 1
        day -= timedelta(days=1)
    return streak


MAX_LEVEL = 20
LEVEL_TITLES = ["Rookie", "Explorer", "Problem Solver", "Number Ninja", "Pattern Finder", "Math Champion",
                "Puzzle Master", "Math Legend", "Grandmaster", "Math Master"]  # a new title every 2 levels


def level_start(level: int) -> int:
    """XP needed to reach a level: 0, 300, 900, 1800, 3000 ... 57,000 for level 20."""
    return 150 * level * (level - 1)


def level_info(xp: int) -> dict:
    """Levels 1 to 20. One game usually gives 1,500 to 4,000 XP, so level 20 takes about 20 games."""
    level = 1
    while level < MAX_LEVEL and level_start(level + 1) <= xp:
        level += 1
    title = LEVEL_TITLES[min(len(LEVEL_TITLES) - 1, (level - 1) // 2)]
    if level == MAX_LEVEL:
        return {"level": level, "title": title, "into": 1, "need": 1, "next_at": None, "max": True}
    start, nxt = level_start(level), level_start(level + 1)
    return {"level": level, "title": title, "into": xp - start, "need": nxt - start, "next_at": nxt, "max": False}


def badges(student_id: str) -> list[tuple[str, str, bool]]:
    """(name, how to earn it, earned?) for the trophy case."""
    att = student_attempts(student_id)
    games_played = len({a["game_id"] for a in att})
    top3 = any(any(r["student_id"] == student_id for r in game_leaderboard(g, 3)) for g in {a["game_id"] for a in att})
    first_place = any((lb := game_leaderboard(g, 1)) and lb[0]["student_id"] == student_id for g in {a["game_id"] for a in att})
    streak = day_streak(student_id)
    return [
        ("First Victory", "Finish your first game", bool(att)),
        ("Boss Slayer", "Defeat a final boss", any(a["boss"] for a in att)),
        ("Three Stars", "Get 3 stars in a game", any(a["stars"] >= 3 for a in att)),
        ("Perfect Run", "Answer every question right", any(a["answered"] and a["correct"] == a["answered"] for a in att)),
        ("On Fire", "Get 5 right in a row", any(a["best_streak"] >= 5 for a in att)),
        ("No Hints Needed", "Finish a game without hints", any(a["hints"] == 0 for a in att)),
        ("Explorer", "Play 3 different games", games_played >= 3),
        ("Never Give Up", "Play the same game 3 times", any(sum(b["game_id"] == a["game_id"] for b in att) >= 3 for a in att)),
        ("Podium", "Reach the top 3 of a leaderboard", top3),
        ("Number One", "Reach first place on a leaderboard", first_place),
        ("3-Day Streak", "Play 3 days in a row", streak >= 3),
        ("Week Warrior", "Play 7 days in a row", streak >= 7),
    ]
