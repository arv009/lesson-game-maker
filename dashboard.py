"""Teacher dashboard: class progress, scores and where students struggle.

All numbers come from db.teacher_roster / teacher_attempts / teacher_answers.
"Mastery" means the share of questions answered right on the FIRST try (no retry).
"""

from __future__ import annotations

import json
from collections import Counter
from datetime import datetime

import altair as alt
import pandas as pd
import streamlit as st

import db

HELP_BELOW = 60   # first-try % under this = needs help
GREAT_FROM = 85   # first-try % from this = doing great
MIN_ANSWERS = 3   # fewer answers than this = not enough data to judge a skill


# ---------------------------------------------------------------- data
def load(teacher_id: str, game_id: str | None = None) -> dict[str, pd.DataFrame]:
    roster = pd.DataFrame(db.teacher_roster(teacher_id),
                          columns=["student_id", "name", "username", "game_id", "title", "joined"])
    attempts = pd.DataFrame(db.teacher_attempts(teacher_id),
                            columns=["run_id", "game_id", "title", "student_id", "name", "score", "correct",
                                     "answered", "best_streak", "stars", "boss", "hints", "created"])
    answers = pd.DataFrame(db.teacher_answers(teacher_id),
                           columns=["run_id", "game_id", "title", "student_id", "name", "chapter", "boss", "retry",
                                    "skill", "question", "answer", "qtype", "mode", "first_try", "correct", "tries",
                                    "hint", "secs", "wrong", "created"])
    progress = pd.DataFrame(db.teacher_progress(teacher_id), columns=["student_id", "game_id", "data", "updated"])
    if game_id:
        roster, attempts, answers, progress = (d[d.game_id == game_id] for d in (roster, attempts, answers, progress))
    for d in (attempts, answers):
        d["when"] = pd.to_datetime(d["created"], unit="s", utc=True).dt.tz_convert("Asia/Manila")
    answers = answers[answers.retry == 0]  # boss rematches repeat a question already counted
    answers.loc[answers.boss == 1, "skill"] = answers.loc[answers.boss == 1, "skill"].replace("", "Boss battle")
    answers.loc[answers.skill == "", "skill"] = "Other"
    return {"roster": roster, "attempts": attempts, "answers": answers, "progress": progress}


def pct(s: pd.Series) -> float:
    return round(100 * s.mean()) if len(s) else 0


def status_of(mastery: float | None, played: bool) -> str:
    if not played:
        return "Not started"
    if mastery is None:
        return "Playing"
    if mastery < HELP_BELOW:
        return "Needs help"
    if mastery >= GREAT_FROM:
        return "Doing great"
    return "On track"


def students_table(d: dict[str, pd.DataFrame]) -> pd.DataFrame:
    roster, attempts, answers = d["roster"], d["attempts"], d["answers"]
    people = roster.groupby("student_id").agg(name=("name", "first"), joined=("game_id", "nunique"))
    rows = []
    for sid, p in people.iterrows():
        a = attempts[attempts.student_id == sid].sort_values("created")
        ans = answers[answers.student_id == sid]
        mastery = pct(ans.first_try) if len(ans) else None
        # trend: first-try % in the latest play vs the first play
        trend = ""
        runs = ans.groupby("run_id").agg(m=("first_try", "mean"), t=("created", "min")).sort_values("t")
        if len(runs) >= 2:
            diff = round(100 * (runs.m.iloc[-1] - runs.m.iloc[0]))
            trend = f"+{diff}" if diff > 0 else str(diff)
        weak = ""
        by_skill = ans.groupby("skill").first_try.agg(["mean", "count"])
        by_skill = by_skill[by_skill["count"] >= 2]
        if len(by_skill) and by_skill["mean"].min() < 0.75:
            weak = by_skill["mean"].idxmin()
        best = a.groupby("game_id").score.max().sum() if len(a) else 0
        now_on = []
        for _, pr in d["progress"][d["progress"].student_id == sid].iterrows():
            try:
                info = json.loads(pr["data"])
                title = roster[roster.game_id == pr["game_id"]].title.iloc[0]
                done = info.get("chapter", 0) >= info.get("chapters", 99)
                now_on.append(f"{title}: " + ("review and boss" if done else f"chapter {info['chapter'] + 1} of {info['chapters']}"))
            except (ValueError, KeyError, IndexError):
                pass
        rows.append({
            "Student": p["name"],
            "Status": status_of(mastery, len(a) > 0 or len(ans) > 0),
            "First-try %": mastery,
            "Games joined": int(p["joined"]),
            "Games finished": int(a.game_id.nunique()) if len(a) else 0,
            "Plays": len(a),
            "Best scores (XP)": int(best),
            "Hints used": int(a.hints.sum()) if len(a) else 0,
            "Change": trend,
            "Weakest skill": weak,
            "Now on": "; ".join(now_on),
            "Last played": a["when"].iloc[-1].strftime("%b %d, %I:%M %p") if len(a) else "",
            "_id": sid,
        })
    out = pd.DataFrame(rows, columns=["Student", "Status", "First-try %", "Games joined", "Games finished", "Plays",
                                      "Best scores (XP)", "Hints used", "Change", "Weakest skill", "Now on", "Last played", "_id"])
    order = {"Needs help": 0, "Not started": 1, "Playing": 2, "On track": 3, "Doing great": 4}
    return out.sort_values(["Status", "First-try %"], key=lambda c: c.map(order) if c.name == "Status" else c,
                           na_position="last").reset_index(drop=True)


def skills_table(answers: pd.DataFrame) -> pd.DataFrame:
    if answers.empty:
        return pd.DataFrame(columns=["Skill", "First-try %", "Answers", "Students", "Struggling", "Hint %", "Avg seconds"])
    rows = []
    for skill, g in answers.groupby("skill"):
        per_student = g.groupby("student_id").first_try.agg(["mean", "count"])
        struggling = per_student[(per_student["count"] >= 2) & (per_student["mean"] < HELP_BELOW / 100)]
        rows.append({"Skill": skill, "First-try %": pct(g.first_try), "Answers": len(g),
                     "Students": g.student_id.nunique(),
                     "Struggling": ", ".join(g[g.student_id.isin(struggling.index)].name.unique()),
                     "Hint %": pct(g.hint), "Avg seconds": round(g.secs.mean())})
    return pd.DataFrame(rows).sort_values("First-try %").reset_index(drop=True)


def questions_table(answers: pd.DataFrame) -> pd.DataFrame:
    if answers.empty:
        return pd.DataFrame(columns=["Question", "Answer", "First-try %", "Answers", "Common wrong answers", "Skill",
                                     "Game", "Hint %"])
    rows = []
    for (gid, q), g in answers.groupby(["game_id", "question"]):
        wrong = Counter(w.strip() for w in g.wrong if str(w).strip())
        rows.append({"Question": q, "Answer": g.answer.iloc[0], "First-try %": pct(g.first_try), "Answers": len(g),
                     "Common wrong answers": ", ".join(f"{w} ({n})" for w, n in wrong.most_common(3)),
                     "Skill": g.skill.iloc[0], "Game": g.title.iloc[0], "Hint %": pct(g.hint)})
    return pd.DataFrame(rows).sort_values(["First-try %", "Answers"], ascending=[True, False]).reset_index(drop=True)


def daily_table(d: dict[str, pd.DataFrame]) -> pd.DataFrame:
    ans, att = d["answers"], d["attempts"]
    if ans.empty and att.empty:
        return pd.DataFrame(columns=["Day", "First-try %", "Plays", "Students"])
    a = ans.assign(Day=ans["when"].dt.date).groupby("Day").first_try.mean().mul(100).round().rename("First-try %")
    p = att.assign(Day=att["when"].dt.date).groupby("Day").agg(Plays=("run_id", "count"), Students=("student_id", "nunique"))
    return pd.concat([a, p], axis=1).fillna(0).reset_index().rename(columns={"index": "Day"})


# ---------------------------------------------------------------- view
STATUS_COLORS = {"Needs help": "#F9423A", "Not started": "#9ca3af", "Playing": "#2563c9",
                 "On track": "#f59e0b", "Doing great": "#0038A8"}


def bar_chart(df: pd.DataFrame, label: str, value: str = "First-try %"):
    df = df.assign(Level=pd.cut(df[value].astype(float), [-1, HELP_BELOW - 0.5, GREAT_FROM - 0.5, 101],
                                labels=["Needs work", "Getting there", "Strong"]))
    return (alt.Chart(df).mark_bar(cornerRadiusEnd=4)
            .encode(x=alt.X(f"{value}:Q", scale=alt.Scale(domain=[0, 100]), title="Right on the first try (%)"),
                    y=alt.Y(f"{label}:N", sort=None, title=None, axis=alt.Axis(labelLimit=320)),
                    color=alt.Color("Level:N", scale=alt.Scale(domain=["Needs work", "Getting there", "Strong"],
                                                               range=["#F9423A", "#f59e0b", "#0038A8"]),
                                    legend=alt.Legend(orient="bottom", title=None)),
                    tooltip=[c for c in df.columns[:6] if c != "Level"])
            .properties(height=alt.Step(30)))


def render(teacher_id: str, games: list[dict]) -> dict[str, pd.DataFrame] | None:
    """Draws the dashboard. Returns the data (for the AI assistant), or None when there is nothing yet."""
    if not games:
        st.info("Make a game and share its code. Your class's progress will show up here.")
        return None
    names = {g["id"]: g["title"] for g in games}
    choice = st.selectbox("Show", ["all"] + list(names), key="dash_game",
                          format_func=lambda i: "All my games" if i == "all" else names[i])
    d = load(teacher_id, None if choice == "all" else choice)
    students = students_table(d)
    if students.empty:
        st.info("No students have joined yet. Give them the game code from **My games**.")
        return d

    ans = d["answers"]
    week_ago = pd.Timestamp.now(tz="Asia/Manila") - pd.Timedelta(days=7)
    k = st.columns(5)
    k[0].metric("Students", len(students))
    k[1].metric("Have played", int((students["Plays"] > 0).sum()))
    k[2].metric("Class first-try %", f"{pct(ans.first_try)}%" if len(ans) else "-")
    k[3].metric("Plays this week", int((d["attempts"]["when"] >= week_ago).sum()))
    k[4].metric("Need help", int((students.Status == "Needs help").sum()))

    need = students[students.Status == "Needs help"]
    idle = students[students.Status == "Not started"]
    skills = skills_table(ans)
    weak_skills = skills[(skills["First-try %"] < HELP_BELOW) & (skills["Answers"] >= MIN_ANSWERS)]
    notes = []
    if len(need):
        notes.append(f"**Need help:** {', '.join(need.Student)}")
    if len(idle):
        notes.append(f"**Joined but not played yet:** {', '.join(idle.Student)}")
    if len(weak_skills):
        notes.append("**Class-wide weak spots:** " + ", ".join(f"{r.Skill} ({r['First-try %']}%)" for _, r in weak_skills.iterrows()))
    if notes:
        st.warning("  \n".join(notes))

    tabs = st.tabs(["Students", "Skills", "Hardest questions", "Progress over time", "One student", "Download data"])
    with tabs[0]:
        st.caption(f"First-try % = questions answered right on the first try. Under {HELP_BELOW}% = needs help, "
                   f"{GREAT_FROM}% or more = doing great. Change = first play vs latest play.")
        show = students.drop(columns="_id")
        st.dataframe(show.style.map(lambda v: f"color: {STATUS_COLORS.get(v, 'inherit')}; font-weight: 700",
                                    subset=["Status"]),
                     hide_index=True, width="stretch",
                     column_config={"First-try %": st.column_config.ProgressColumn(format="%d%%", min_value=0, max_value=100)})
    with tabs[1]:
        if skills.empty:
            st.info("No answers yet.")
        else:
            st.caption("Each skill is a math idea taught in the games. Red bars are the skills to re-teach.")
            st.altair_chart(bar_chart(skills, "Skill"), width="stretch")
            st.dataframe(skills, hide_index=True, width="stretch")
    with tabs[2]:
        qs = questions_table(ans)
        if qs.empty:
            st.info("No answers yet.")
        else:
            st.caption("Questions sorted from hardest to easiest. The common wrong answers show the mistakes students make.")
            st.dataframe(qs, hide_index=True, width="stretch",
                         column_config={"First-try %": st.column_config.ProgressColumn(format="%d%%", min_value=0, max_value=100),
                                        "Question": st.column_config.TextColumn(width="large")})
    with tabs[3]:
        daily = daily_table(d)
        if daily.empty:
            st.info("No plays yet.")
        else:
            base = alt.Chart(daily).encode(x=alt.X("Day:T", title=None))
            st.markdown("**Class first-try % by day**")
            st.altair_chart(base.mark_line(point=True, color="#0038A8").encode(
                y=alt.Y("First-try %:Q", scale=alt.Scale(domain=[0, 100])), tooltip=["Day:T", "First-try %", "Students"]),
                width="stretch")
            st.markdown("**Plays by day**")
            st.altair_chart(base.mark_bar(color="#F9423A").encode(y="Plays:Q", tooltip=["Day:T", "Plays", "Students"]),
                            width="stretch")
    with tabs[4]:
        pick = st.selectbox("Student", students["_id"], format_func=lambda i: students.set_index("_id").Student[i],
                            key="dash_student")
        one(d, pick, students.set_index("_id").loc[pick])
    with tabs[5]:
        st.caption("Open these in Excel or Google Sheets.")
        c1, c2, c3 = st.columns(3)
        c1.download_button("Students (CSV)", students.drop(columns="_id").to_csv(index=False), "mathlaro-students.csv", "text/csv")
        c2.download_button("Every answer (CSV)", ans.drop(columns=["run_id", "game_id", "student_id", "created", "when", "retry"],
                                                          errors="ignore").to_csv(index=False), "mathlaro-answers.csv", "text/csv")
        c3.download_button("Every play (CSV)", d["attempts"].drop(columns=["run_id", "game_id", "student_id", "created", "when"])
                           .to_csv(index=False), "mathlaro-plays.csv", "text/csv")
    return d


def one(d: dict[str, pd.DataFrame], sid: str, row: pd.Series) -> None:
    ans = d["answers"][d["answers"].student_id == sid]
    att = d["attempts"][d["attempts"].student_id == sid].sort_values("created")
    c = st.columns(4)
    c[0].metric("Status", row.Status)
    c[1].metric("First-try %", f"{row['First-try %']}%" if pd.notna(row["First-try %"]) else "-")
    c[2].metric("Plays", int(row.Plays))
    c[3].metric("Hints used", int(row["Hints used"]))
    if ans.empty:
        st.info("This student has not answered any questions yet.")
        return
    sk = ans.groupby("skill").agg(**{"First-try %": ("first_try", lambda s: pct(s)), "Answers": ("first_try", "count")}) \
        .reset_index().rename(columns={"skill": "Skill"}).sort_values("First-try %")
    st.markdown("**Skills**")
    st.altair_chart(bar_chart(sk, "Skill"), width="stretch")
    if len(att) >= 2:
        runs = ans.groupby("run_id").agg(m=("first_try", "mean"), t=("when", "min")).sort_values("t").reset_index(drop=True)
        runs["Play"] = runs.index + 1
        runs["First-try %"] = (runs.m * 100).round()
        st.markdown("**First-try % in each play**")
        st.altair_chart(alt.Chart(runs).mark_line(point=True, color="#0038A8").encode(
            x=alt.X("Play:O"), y=alt.Y("First-try %:Q", scale=alt.Scale(domain=[0, 100]))), width="stretch")
    missed = ans[ans.first_try == 0][["title", "skill", "question", "answer", "wrong", "correct", "hint"]].rename(columns={
        "title": "Game", "skill": "Skill", "question": "Question", "answer": "Right answer", "wrong": "Their first answer",
        "correct": "Got it after re-teach", "hint": "Used hint"})
    st.markdown(f"**Questions missed on the first try ({len(missed)})**")
    if missed.empty:
        st.success("No misses. Every question was right on the first try!")
    else:
        missed["Got it after re-teach"] = missed["Got it after re-teach"].map({1: "Yes", 0: "No"})
        missed["Used hint"] = missed["Used hint"].map({1: "Yes", 0: "No"})
        st.dataframe(missed, hide_index=True, width="stretch")


def generated_at() -> str:
    return datetime.now(db.PH).strftime("%B %d, %Y %I:%M %p")
