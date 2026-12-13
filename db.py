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
        if "temp_expires" not in user_cols:  # when a teacher's temporary password stops working
            c.execute(text("ALTER TABLE users ADD COLUMN temp_expires BIGINT NOT NULL DEFAULT 0"))
        if "session_ver" not in user_cols:  # +1 on a password change: other signed-in devices are signed out
            c.execute(text("ALTER TABLE users ADD COLUMN session_ver INTEGER NOT NULL DEFAULT 0"))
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
        c.execute(text("""CREATE TABLE IF NOT EXISTS login_fails (
            username TEXT PRIMARY KEY, fails INTEGER NOT NULL, until BIGINT NOT NULL)"""))
        c.execute(text("""CREATE TABLE IF NOT EXISTS password_resets (
            id TEXT PRIMARY KEY, teacher_id TEXT NOT NULL, student_id TEXT NOT NULL, created BIGINT NOT NULL)"""))
        c.execute(text("""CREATE TABLE IF NOT EXISTS ai_usage (
            teacher_id TEXT NOT NULL, day TEXT NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL,
            PRIMARY KEY (teacher_id, day, kind))"""))
        c.execute(text("""CREATE TABLE IF NOT EXISTS chapter_points (
            student_id TEXT NOT NULL, game_id TEXT NOT NULL, score INTEGER NOT NULL, correct INTEGER NOT NULL,
            answered INTEGER NOT NULL, updated BIGINT NOT NULL, PRIMARY KEY (student_id, game_id))"""))
        c.execute(text("""CREATE TABLE IF NOT EXISTS progress (
            student_id TEXT NOT NULL, game_id TEXT NOT NULL, data TEXT NOT NULL, updated BIGINT NOT NULL,
            PRIMARY KEY (student_id, game_id))"""))
        # Chapter points, one row per trimester (period = the trimester's start), so each trimester has its own board.
        c.execute(text("""CREATE TABLE IF NOT EXISTS term_points (
            student_id TEXT NOT NULL, game_id TEXT NOT NULL, period BIGINT NOT NULL, score INTEGER NOT NULL,
            correct INTEGER NOT NULL, answered INTEGER NOT NULL, updated BIGINT NOT NULL,
            PRIMARY KEY (student_id, game_id, period))"""))
        c.execute(text("""CREATE TABLE IF NOT EXISTS school_years (
            teacher_id TEXT NOT NULL, start BIGINT NOT NULL, t2 BIGINT NOT NULL, t3 BIGINT NOT NULL,
            PRIMARY KEY (teacher_id, start))"""))
        if not c.execute(text("SELECT 1 FROM term_points LIMIT 1")).first():  # chapter points saved before terms
            c.execute(text("""INSERT INTO term_points (student_id, game_id, period, score, correct, answered, updated)
                SELECT student_id, game_id, 0, score, correct, answered, updated FROM chapter_points"""))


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
    for table in ("progress", "chapter_points", "term_points", "quiz_results", "answers", "attempts", "joins", "section_members", "dropped"):
        _run(f"DELETE FROM {table} WHERE student_id = :id", id=user_id)
    _run("DELETE FROM users WHERE id = :id", id=user_id)


MIN_PASSWORD = 6


def login_wait(username: str) -> int:
    """Seconds this username must wait before trying again (after too many wrong passwords)."""
    rows = _rows("SELECT until FROM login_fails WHERE username = :u", u=username.strip().lower())
    return max(0, int(rows[0]["until"]) - int(time.time())) if rows else 0


def _failed_login(username: str) -> None:
    """5 wrong tries: wait 1 minute. 10 or more: wait 15 minutes."""
    rows = _rows("SELECT fails FROM login_fails WHERE username = :u", u=username)
    fails = (int(rows[0]["fails"]) if rows else 0) + 1
    wait = 900 if fails >= 10 else 60 if fails % 5 == 0 else 0
    _run("DELETE FROM login_fails WHERE username = :u", u=username)
    _run("INSERT INTO login_fails (username, fails, until) VALUES (:u, :f, :t)",
         u=username, f=fails, t=int(time.time()) + wait)


def login(username: str, password: str) -> dict | None:
    """The user, or None for a wrong password, a username that is waiting (login_wait) or an
    expired temporary password (temp_expired tells which)."""
    username = username.strip().lower()
    if login_wait(username):
        return None
    rows = _rows("SELECT * FROM users WHERE username = :u", u=username)
    if not rows:
        _failed_login(username)
        return None
    salt = rows[0]["pw_hash"].split("$", 1)[0]
    if not hmac.compare_digest(_hash(password, salt), rows[0]["pw_hash"]):
        _failed_login(username)
        return None
    _run("DELETE FROM login_fails WHERE username = :u", u=username)
    if rows[0].get("must_change") and int(rows[0].get("temp_expires") or 0) < time.time():
        return None  # a teacher's temporary password older than 24 hours
    user = {k: rows[0].get(k) or "" for k in ("id", "username", "name", "role", "avatar", "photo")}
    user["must_change"] = bool(rows[0].get("must_change"))
    user["session_ver"] = int(rows[0].get("session_ver") or 0)
    if user["must_change"]:
        last = _rows("SELECT r.created, u.name FROM password_resets r JOIN users u ON u.id = r.teacher_id "
                     "WHERE r.student_id = :s ORDER BY r.created DESC", s=user["id"])
        user["reset_by"] = (last[0]["name"], int(last[0]["created"])) if last else None
    return user


def temp_expired(username: str) -> bool:
    rows = _rows("SELECT must_change, temp_expires FROM users WHERE username = :u", u=username.strip().lower())
    return bool(rows and rows[0]["must_change"] and int(rows[0]["temp_expires"] or 0) < time.time())


def session_valid(user: dict) -> bool:
    """False once the account is deleted or its password changed on another device."""
    rows = _rows("SELECT session_ver FROM users WHERE id = :id", id=user.get("id", ""))
    return bool(rows) and int(rows[0]["session_ver"] or 0) == int(user.get("session_ver") or 0)


# ------------------------------------------------------------------ forgotten passwords
# Students have no email, so a student who forgets asks their teacher, who makes a temporary
# password; the student must choose a new one when they sign in with it. Teachers keep a
# one-time recovery code they saved at sign-up.
TEMP_WORDS = ["mangga", "saging", "bayabas", "kalamansi", "niyog", "papaya", "langka", "atis", "duhat", "santol"]


def _check_password(password: str) -> None:
    if len(password) < MIN_PASSWORD:
        raise ValueError(f"Password must be at least {MIN_PASSWORD} characters.")


def change_password(user_id: str, new_password: str) -> int:
    """Sets a new password and signs the account out everywhere else. Returns the new session version."""
    _check_password(new_password)
    _run("UPDATE users SET pw_hash = :p, must_change = 0, temp_expires = 0, session_ver = session_ver + 1 "
         "WHERE id = :id", p=_hash(new_password), id=user_id)
    rows = _rows("SELECT session_ver FROM users WHERE id = :id", id=user_id)
    return int(rows[0]["session_ver"]) if rows else 0


def reset_student_password(teacher_id: str, student_id: str) -> str:
    """A teacher gives a student in one of their sections a temporary password (good for 24 hours).
    Every reset is recorded, and the student is told who reset it and when."""
    if student_id not in {r["student_id"] for r in teacher_members(teacher_id)}:
        raise ValueError("You can only reset the password of a student in one of your sections.")
    temp = f"{secrets.choice(TEMP_WORDS)}-{secrets.choice(TEMP_WORDS)}-{secrets.randbelow(9000) + 1000}"
    now = int(time.time())
    _run("UPDATE users SET pw_hash = :p, must_change = 1, temp_expires = :e, session_ver = session_ver + 1 "
         "WHERE id = :id AND role = 'student'", p=_hash(temp), e=now + 86400, id=student_id)
    _run("INSERT INTO password_resets (id, teacher_id, student_id, created) VALUES (:id, :t, :s, :c)",
         id=uuid.uuid4().hex, t=teacher_id, s=student_id, c=now)
    _run("DELETE FROM login_fails WHERE username = (SELECT username FROM users WHERE id = :id)", id=student_id)
    return temp


# ------------------------------------------------------------------ daily AI limits
AI_LIMITS = {"game": int(os.environ.get("AI_GAMES_PER_DAY", "5") or 5),
             "question": int(os.environ.get("AI_QUESTIONS_PER_DAY", "50") or 50)}


def _today() -> str:
    from datetime import datetime as _dt
    return _dt.now(PH).strftime("%Y-%m-%d")


def ai_left(teacher_id: str, kind: str) -> int:
    rows = _rows("SELECT n FROM ai_usage WHERE teacher_id = :t AND day = :d AND kind = :k",
                 t=teacher_id, d=_today(), k=kind)
    return max(0, AI_LIMITS[kind] - (int(rows[0]["n"]) if rows else 0))


def use_ai(teacher_id: str, kind: str) -> None:
    """Counts one AI use. Raises ValueError when today's limit is used up."""
    if ai_left(teacher_id, kind) <= 0:
        what = "games" if kind == "game" else "AI questions"
        raise ValueError(f"You have used today's {AI_LIMITS[kind]} {what}. You can make more tomorrow.")
    day = _today()
    with engine().begin() as c:
        n = c.execute(text("SELECT n FROM ai_usage WHERE teacher_id = :t AND day = :d AND kind = :k"),
                      {"t": teacher_id, "d": day, "k": kind}).scalar()
        if n is None:
            c.execute(text("INSERT INTO ai_usage (teacher_id, day, kind, n) VALUES (:t, :d, :k, 1)"),
                      {"t": teacher_id, "d": day, "k": kind})
        else:
            c.execute(text("UPDATE ai_usage SET n = n + 1 WHERE teacher_id = :t AND day = :d AND kind = :k"),
                      {"t": teacher_id, "d": day, "k": kind})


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
    username = username.strip().lower()
    if login_wait(username):
        return None
    rows = _rows("SELECT id, recovery FROM users WHERE username = :u AND role = 'teacher'", u=username)
    raw = code.upper().replace("-", "").replace(" ", "")
    if not rows or not rows[0]["recovery"] or not raw:
        _failed_login(username)
        return None
    salt = rows[0]["recovery"].split("$", 1)[0]
    if not hmac.compare_digest(_hash(raw, salt), rows[0]["recovery"]):
        _failed_login(username)
        return None
    change_password(rows[0]["id"], new_password)
    _run("DELETE FROM login_fails WHERE username = :u", u=username.strip().lower())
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


def set_lockdown(game_id: str, mode: str, exempt: list[str]) -> None:
    """Stay-in-the-game rules for one game: off, warn or strict, and students who are exempt."""
    game = get_game(game_id)
    if not game or mode not in ("off", "warn", "strict"):
        return
    data = {**game["data"], "lockdown": mode, "lockdown_exempt": [str(s) for s in exempt][:500]}
    _run("UPDATE games SET data = :d WHERE id = :id", d=json.dumps(data, ensure_ascii=False), id=game_id)


def delete_game(game_id: str) -> None:
    for table, col in (("progress", "game_id"), ("chapter_points", "game_id"), ("term_points", "game_id"), ("quiz_results", "game_id"), ("answers", "game_id"), ("attempts", "game_id"), ("joins", "game_id"), ("games", "id")):
        _run(f"DELETE FROM {table} WHERE {col} = :id", id=game_id)


def reset_scores(teacher_id: str) -> int:
    """Starts every student over on this teacher's games: their points, answers, quiz results and saved
    chapters on these games are deleted for good. Accounts, photos, sections and joined games stay.
    Returns how many games were reset."""
    games = [g["id"] for g in _rows("SELECT id FROM games WHERE teacher_id = :t", t=teacher_id)]
    for gid in games:
        for table in ("progress", "chapter_points", "term_points", "quiz_results", "answers", "attempts"):
            _run(f"DELETE FROM {table} WHERE game_id = :g", g=gid)
    return len(games)


# ------------------------------------------------------------------ students
def find_section(code: str) -> dict | None:
    rows = _rows("SELECT * FROM sections WHERE code = :c", c=code.strip().upper().replace(" ", ""))
    return rows[0] if rows else None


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


def _num(v, default: int = 0) -> int:
    try:
        return int(v)
    except (TypeError, ValueError):
        return default


def check_result(game_data: dict, r: dict) -> dict:
    """The game is graded in the student's browser, so a result could be edited before it is sent.
    This keeps only answers to questions that are really in the game, recounts right answers from
    them, and caps the score at the most points those answers could earn. Returns a cleaned copy."""
    known = _questions_in(game_data or {}, set())
    answers = [a for a in (r.get("answers") if isinstance(r.get("answers"), list) else [])[:2000]
               if isinstance(a, dict) and str(a.get("question", ""))[:300].strip() in known]
    right = [a for a in answers if a.get("correct")]
    answered = min(max(0, _num(r.get("answered"))), len(answers))
    correct = min(max(0, _num(r.get("correct"))), len(right), answered)
    # A right first answer earns at most 250 (100 + 50 speed + 100 streak), more in the boss and with
    # arcade coins; a later try 50. The ceiling is set well above that so honest scores are never cut.
    # Bonuses: 200 per perfect chapter, 300 per perfect quiz, 500 for the boss, the matching round.
    most = sum((900 if a.get("boss") else 600) if a.get("first_try") else 200 for a in right)  # generous ceiling
    boss = bool(r.get("boss")) and any(a.get("boss") for a in right)
    # bonuses only for chapters and quizzes the student really answered right
    chapters = {a.get("chapter") for a in right if not a.get("quiz") and a.get("chapter") is not None}
    quizzes = {(a.get("quiz"), a.get("chapter")) for a in right if a.get("quiz")}
    most += 200 * len(chapters) + 300 * len(quizzes) + (500 if boss else 0) + (600 if right else 0)
    score = max(0, min(_num(r.get("score")), most, 100_000))
    return {**r, "answers": answers, "answered": answered, "correct": correct, "score": score, "boss": boss,
            "stars": max(0, min(_num(r.get("stars")), 3)),
            "best_streak": max(0, min(_num(r.get("best_streak")), correct)),
            "hints": max(0, min(_num(r.get("hints")), answered))}


def record_attempt(game_id: str, student_id: str, r: dict, offline: bool = False, when: int | None = None) -> bool:
    """Saves one finished play-through. Returns False if it was already saved."""
    run_id = str(r.get("run", ""))[:60]
    if not run_id or _rows("SELECT id FROM attempts WHERE run_id = :r", r=run_id):
        return False
    game = get_game(game_id)
    r = check_result(game["data"] if game else {}, r)
    _run("INSERT INTO attempts (id, run_id, game_id, student_id, score, correct, answered, best_streak, "
         "stars, boss, hints, created, offline, left_game) "
         "VALUES (:id, :run, :g, :s, :score, :c, :a, :bs, :st, :b, :h, :t, :off, :left)",
         id=uuid.uuid4().hex, run=run_id, g=game_id, s=student_id,
         score=r["score"], c=r["correct"], a=r["answered"], bs=r["best_streak"], st=r["stars"],
         b=int(r["boss"]), h=r["hints"], t=when or int(time.time()), off=int(offline),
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


# ------------------------------------------------------------------ save and continue
def save_progress(game_id: str, student_id: str, data: dict | None) -> None:
    """Where a student stopped in a game (after a chapter). None clears it.
    The points earned so far also count on the leaderboards right away (see save_chapter_points)."""
    if data:
        save_chapter_points(game_id, student_id, data)
    _run("DELETE FROM progress WHERE student_id = :s AND game_id = :g", s=student_id, g=game_id)
    if data:
        raw = json.dumps(data, ensure_ascii=False)
        if len(raw) < 400_000:
            _run("INSERT INTO progress (student_id, game_id, data, updated) VALUES (:s, :g, :d, :t)",
                 s=student_id, g=game_id, d=raw, t=int(time.time()))


def save_chapter_points(game_id: str, student_id: str, data: dict) -> int:
    """Keeps a student's points after each chapter, so they show on the leaderboards before the game is
    finished. The score is checked like a finished result, and only a higher one replaces the saved one."""
    if not isinstance(data, dict):
        return 0
    teams = data.get("teams") if isinstance(data.get("teams"), list) else []
    game = get_game(game_id)
    r = check_result(game["data"] if game else {}, {"score": (teams[0] or {}).get("score", 0) if teams else 0,
                                                     "answers": data.get("log"), "answered": data.get("answered"),
                                                     "correct": data.get("correct")})
    period = current_term(student_calendar(student_id))["start"]
    old = _rows("SELECT score FROM term_points WHERE student_id = :s AND game_id = :g AND period = :p",
                s=student_id, g=game_id, p=period)
    if r["score"] <= 0 or (old and old[0]["score"] >= r["score"]):
        return old[0]["score"] if old else 0
    _run("DELETE FROM term_points WHERE student_id = :s AND game_id = :g AND period = :p", s=student_id, g=game_id, p=period)
    _run("INSERT INTO term_points (student_id, game_id, period, score, correct, answered, updated) "
         "VALUES (:s, :g, :p, :sc, :c, :a, :t)", s=student_id, g=game_id, p=period, sc=r["score"], c=r["correct"],
         a=r["answered"], t=int(time.time()))
    return r["score"]


def get_progress(game_id: str, student_id: str) -> dict | None:
    """Where the student stopped. A game saved before this school year began starts over from Chapter 1."""
    rows = _rows("SELECT data, updated FROM progress WHERE student_id = :s AND game_id = :g", s=student_id, g=game_id)
    if not rows or rows[0]["updated"] < student_calendar(student_id)["start"]:
        return None
    return json.loads(rows[0]["data"])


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


# ------------------------------------------------------------------ school year and trimesters
# Each teacher sets the start of their school year and of trimesters 2 and 3 (in My sections). Without that,
# DepEd-like dates are used. Points, levels and saved chapters start over at 0 when a new school year begins;
# older scores stay in the database but no longer count.
DEFAULT_DATES = ((6, 15), (9, 21), (1, 5))  # (month, day): school year start, trimester 2, trimester 3
YEAR_SECONDS = 365 * 86400


def _ts(year: int, month: int, day: int) -> int:
    return int(datetime(year, month, day, tzinfo=PH).timestamp())


def _default_calendar(at: int) -> dict:
    """The DepEd-like school year that `at` falls in."""
    d = datetime.fromtimestamp(at, PH)
    (sm, sd), (m2, d2), (m3, d3) = DEFAULT_DATES
    y = d.year if (d.month, d.day) >= (sm, sd) else d.year - 1
    return {"start": _ts(y, sm, sd), "t2": _ts(y, m2, d2), "t3": _ts(y + 1, m3, d3), "custom": False}


_CAL_CACHE: dict = {}  # (teacher, at) or ("student", id) -> (saved at, value): school year dates for 60 s


def _cached(key, make):
    hit = _CAL_CACHE.get(key)
    if hit and time.time() - hit[0] < 60:
        return dict(hit[1])
    value = make()
    if len(_CAL_CACHE) > 2000:
        _CAL_CACHE.clear()
    _CAL_CACHE[key] = (time.time(), value)
    return dict(value)


def calendar(teacher_id: str | None, at: int | None = None) -> dict:
    """The school year (start, t2, t3, end) that `at` (default now) falls in for this teacher.
    The year lasts until the next one starts. Remembered for a minute (it rarely changes)."""
    if at is None:
        return _cached(("teacher", teacher_id), lambda: _calendar(teacher_id, int(time.time())))
    return _calendar(teacher_id, at)


def _calendar(teacher_id: str | None, at: int) -> dict:
    saved = _rows("SELECT start, t2, t3 FROM school_years WHERE teacher_id = :t AND start <= :at "
                  "ORDER BY start DESC LIMIT 1", t=teacher_id or "", at=at) if teacher_id else []
    if saved and at - saved[0]["start"] < 330 * 86400:
        year = {**saved[0], "custom": True}
    else:
        year = _default_calendar(at)
    nxt = _rows("SELECT MIN(start) AS s FROM school_years WHERE teacher_id = :t AND start > :s",
                t=teacher_id or "", s=year["start"]) if teacher_id else []
    default_next = _default_calendar(year["start"] + YEAR_SECONDS + 10 * 86400)["start"]
    nxt_start = nxt[0]["s"] if nxt else None
    year["end"] = nxt_start if nxt_start and nxt_start < year["start"] + 400 * 86400 else default_next
    y = datetime.fromtimestamp(year["start"], PH).year
    year["name"] = f"School year {y}-{y + 1}"
    year["teacher_id"] = teacher_id
    return year


def terms(year: dict) -> list[dict]:
    """The 3 trimesters of a school year: name, start, end (end = the next one's start)."""
    bounds = [year["start"], year["t2"], year["t3"], year["end"]]
    return [{"name": f"Trimester {i + 1}", "n": i + 1, "start": bounds[i], "end": bounds[i + 1]} for i in range(3)]


def current_term(year: dict, at: int | None = None) -> dict:
    at = int(time.time()) if at is None else at
    for t in terms(year):
        if t["start"] <= at < t["end"]:
            return t
    return terms(year)[0]


def year_window(year: dict) -> tuple[int, int]:
    return year["start"], year["end"]


def save_calendar(teacher_id: str, start: int, t2: int, t3: int) -> None:
    """Saves a teacher's school year dates (start < trimester 2 < trimester 3, within a year)."""
    if not start < t2 < t3 < start + YEAR_SECONDS:
        raise ValueError("The dates must be in order (school year start, then trimester 2, then trimester 3) "
                         "and within one year.")
    _run("DELETE FROM school_years WHERE teacher_id = :t AND start > :a AND start < :b",
         t=teacher_id, a=start - 300 * 86400, b=start + 300 * 86400)  # replaces the same school year's dates
    _run("INSERT INTO school_years (teacher_id, start, t2, t3) VALUES (:t, :s, :a, :b)",
         t=teacher_id, s=start, a=t2, b=t3)
    _CAL_CACHE.clear()


def student_calendar(student_id: str) -> dict:
    """A student's school year: the one of the teacher of their section, else of their latest joined game."""
    return _cached(("student", student_id), lambda: _student_calendar(student_id))


def _student_calendar(student_id: str) -> dict:
    rows = _rows("SELECT teacher_id FROM section_members WHERE student_id = :s ORDER BY added LIMIT 1", s=student_id)
    if not rows:
        rows = _rows("""SELECT g.teacher_id FROM joins j JOIN games g ON g.id = j.game_id
                WHERE j.student_id = :s AND g.teacher_id IS NOT NULL ORDER BY j.joined DESC LIMIT 1""", s=student_id)
    return calendar(rows[0]["teacher_id"] if rows else None)


# ------------------------------------------------------------------ leaderboards and progress
def section_ids(section_id: str | None) -> set[str] | None:
    """The students in a section (None = no filter)."""
    if not section_id:
        return None
    return {r["student_id"] for r in _rows("SELECT student_id FROM section_members WHERE section_id = :s", s=section_id)}


def game_leaderboard(game_id: str, limit: int = 50, section_id: str | None = None,
                     window: tuple[int, int] | None = None) -> list[dict]:
    """Points of each student in one game, highest first: the best finished score, or the points after the
    last chapter they finished if they have not finished the game yet (or that is higher).
    Only points earned in `window` (since, until) count; by default this school year of the game's teacher."""
    if window is None:
        game = get_game(game_id)
        window = year_window(calendar(game["teacher_id"] if game else None))
    since, until = window
    rows = _rows("""SELECT u.id AS student_id, u.name, u.photo, a.score, a.correct, a.answered, a.stars, a.created,
                (SELECT COUNT(*) FROM attempts x WHERE x.game_id = a.game_id AND x.student_id = a.student_id
                    AND x.created >= :since AND x.created < :until) AS plays
            FROM attempts a JOIN users u ON u.id = a.student_id
            WHERE a.game_id = :g AND a.created >= :since AND a.created < :until
              AND a.score = (SELECT MAX(score) FROM attempts b WHERE b.game_id = a.game_id
                             AND b.student_id = a.student_id AND b.created >= :since AND b.created < :until)
            ORDER BY a.score DESC, a.created ASC""", g=game_id, since=since, until=until)
    best: dict[str, dict] = {}
    for r in rows:  # ties on the same best score: keep the first
        if r["student_id"] not in best:
            best[r["student_id"]] = {**r, "playing": False}
    for r in _rows("""SELECT u.id AS student_id, u.name, u.photo, p.score, p.correct, p.answered, p.updated
            FROM term_points p JOIN users u ON u.id = p.student_id
            WHERE p.game_id = :g AND p.updated >= :since AND p.updated < :until""", g=game_id, since=since, until=until):
        had = best.get(r["student_id"])
        if not had or r["score"] > had["score"]:
            best[r["student_id"]] = {"student_id": r["student_id"], "name": r["name"], "photo": r["photo"],
                                     "score": r["score"], "correct": r["correct"], "answered": r["answered"],
                                     "stars": 0, "created": r["updated"], "plays": had["plays"] if had else 0,
                                     "playing": True}
    keep = section_ids(section_id)
    out = [r for r in best.values() if keep is None or r["student_id"] in keep]
    return sorted(out, key=lambda r: (-r["score"], r["created"]))[:limit]


def _best_points(where: str, window: tuple[int, int], **params) -> dict[tuple[str, str], int]:
    """(student, game) -> points in that game: the best finished score, or the chapter points if higher,
    counting only points earned in `window` (since, until). `where` filters with a (the score row) and g (its game)."""
    best: dict[tuple[str, str], int] = {}
    for table, when in (("attempts", "created"), ("term_points", "updated")):
        for r in _rows(f"""SELECT a.student_id, a.game_id, MAX(a.score) AS best FROM {table} a
                JOIN games g ON g.id = a.game_id WHERE {where} AND a.{when} >= :since AND a.{when} < :until
                GROUP BY a.student_id, a.game_id""", since=window[0], until=window[1], **params):
            k = (r["student_id"], r["game_id"])
            best[k] = max(best.get(k, 0), int(r["best"]))
    return best


def xp_of(student_id: str, teacher_id: str | None = None, window: tuple[int, int] | None = None) -> int:
    """XP (total points) = the sum of a student's points in each game (optionally only one teacher's games),
    this school year by default: points and levels start over at 0 every school year."""
    where = "a.student_id = :s" + ("" if teacher_id is None else " AND g.teacher_id = :t")
    return sum(_best_points(where, window or year_window(student_calendar(student_id)), s=student_id, t=teacher_id).values())


def class_ranking(teacher_id: str | None, section_id: str | None = None,
                  window: tuple[int, int] | None = None) -> list[dict]:
    """Every student who played this teacher's games, ranked by total points from those games
    (this school year by default, or another window such as one trimester).
    With section_id, only the students in that section."""
    best = _best_points("g.teacher_id IS NULL" if teacher_id is None else "g.teacher_id = :t",
                        window or year_window(calendar(teacher_id)), t=teacher_id)
    keep = section_ids(section_id)
    totals: dict[str, dict] = {}
    for (sid, _), pts in best.items():
        if keep is not None and sid not in keep:
            continue
        t = totals.setdefault(sid, {"student_id": sid, "name": "", "photo": "", "xp": 0, "games": 0})
        t["xp"] += pts
        t["games"] += 1
    if totals:  # names and photos looked up once per student, not once per game
        with engine().connect() as c:
            q = text("SELECT id, name, photo FROM users WHERE id IN :ids").bindparams(bindparam("ids", expanding=True))
            for r in c.execute(q, {"ids": list(totals)}):
                totals[r.id]["name"], totals[r.id]["photo"] = r.name, r.photo or ""
    return sorted((t for t in totals.values() if t["name"]), key=lambda t: -t["xp"])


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
# A new title every 2 levels: the ranks of Arnis, the national martial art and sport (Republic Act 9850).
# Colored belts first, then the black-belt Lakan ranks and the honored titles Guro (teacher),
# Punong Guro (head teacher) and Datu (leader).
LEVEL_TITLES = ["White Belt", "Yellow Belt", "Green Belt", "Blue Belt", "Brown Belt", "Lakan Isa", "Lakan Tatlo",
                "Guro", "Punong Guro", "Datu"]


def level_start(level: int) -> int:
    """Total points needed to reach a level: 0, 6,000, 17,000, 31,000, 48,000 ... about 497,000 for level 20.
    A chapter gives about 3,000 points and a whole game about 15,000-20,000, so level 2 comes after about
    2 chapters, level 3 after about one game, level 10 after about 9 games and level 20 after about
    28 games (a school year of games). Each level takes a little longer than the one before."""
    if level <= 1:
        return 0
    return int(round(6000 * (level - 1) ** 1.5 / 500)) * 500


def level_info(xp: int) -> dict:
    """Levels 1 to 20 from a student's total points (see level_start)."""
    level = 1
    while level < MAX_LEVEL and level_start(level + 1) <= xp:
        level += 1
    tier = min(len(LEVEL_TITLES) - 1, (level - 1) // 2)
    title = LEVEL_TITLES[tier]
    if level == MAX_LEVEL:
        return {"level": level, "tier": tier, "title": title, "into": 1, "need": 1, "next_at": None, "max": True}
    start, nxt = level_start(level), level_start(level + 1)
    return {"level": level, "tier": tier, "title": title, "into": xp - start, "need": nxt - start,
            "next_at": nxt, "max": False}


def total_points(student_ids, window: tuple[int, int] | None = None) -> dict[str, int]:
    """Total points (XP) of many students at once (this school year by default), for the level colors on leaderboards."""
    ids = list({i for i in student_ids if i})
    if not ids:
        return {}
    since, until = window or year_window(calendar(None))
    best: dict[tuple[str, str], int] = {}
    with engine().connect() as c:
        for table, when in (("attempts", "created"), ("term_points", "updated")):
            q = text(f"SELECT student_id, game_id, MAX(score) AS best FROM {table} WHERE student_id IN :ids "
                     f"AND {when} >= :since AND {when} < :until "
                     "GROUP BY student_id, game_id").bindparams(bindparam("ids", expanding=True))
            for r in c.execute(q, {"ids": ids, "since": since, "until": until}):
                k = (r.student_id, r.game_id)
                best[k] = max(best.get(k, 0), int(r.best))
    out = dict.fromkeys(ids, 0)
    for (sid, _), pts in best.items():
        out[sid] += pts
    return out


def badges(student_id: str) -> list[tuple[str, str, bool]]:
    """(name, how to earn it, earned?) for the trophy case."""
    att = student_attempts(student_id)
    games_played = len({a["game_id"] for a in att})
    tops = [[r["student_id"] for r in game_leaderboard(g, 3)] for g in {a["game_id"] for a in att}]
    top3 = any(student_id in t for t in tops)
    first_place = any(t and t[0] == student_id for t in tops)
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
