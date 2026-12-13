# MathLaro

*Learn math through Filipino story games.*

Turn any math lesson into an interactive story game that teaches. The teacher answers a few
questions, Claude researches the topic on the web, and the app writes a story set in the
Philippines where the student is the hero and a guide character teaches them one idea at a time.

- **Teacher and student accounts**: teachers make games and get a 6-letter code for each one.
  Students log in, type the code to join, and only see their games (no answer keys, no game maker).
- **Built to compete**: a leaderboard for every game, a class ranking, XP and Arnis ranks (White Belt to
  Datu), a trophy case of badges, and a daily play streak. Teachers see every student's
  plays, best score and accuracy, and can open or close a game.
- **Points count after every chapter**: a student's points are added to the leaderboards each time they
  finish a chapter, not only at the end of the game (shown as "playing now"). The points are checked
  like a finished score, and a lower score never replaces a higher one. Leaderboards:
  - **Per game**: all sections together, or one section (many sections can play the same game).
  - **Per section**: total points from all of the teacher's games, for one section or all sections.
  - **All my points**: each student's total from every game they played.
- **A learning module, self-paced**: each chapter teaches with story, lessons and practice questions
  (a wrong answer makes the guide re-teach), then ends with a **chapter quiz** (5, 7 or 10 questions, no
  hints, no re-teaching). Below the passing score (the teacher picks it, e.g. 75%), the student reviews the
  chapter's lessons and retakes the quiz; the teacher decides whether passing is needed to unlock the next
  chapter. A **final quiz** (10, 15 or 20 questions) covers the whole lesson before the boss battle.
  Quizzes never ask students to type a word or definition: those questions are multiple choice, with
  the wrong options taken from the lesson's own math words (older games are changed when played).
  Number answers are still typed.
  Only questions are timed: 30 seconds to 6 minutes each, by difficulty.
- **Set in Moncada, Tarlac**: the default story settings use researched facts about the town (its 37
  barangays, Luis Morales Park, the public market, the Kamote Festival, Puto Moncada, palay and kamote
  farming) and real Wikimedia photos of the church, town hall, plaza and market, so students see their
  own town. The facts and their sources are in `places.py`. Other Philippine settings are still available.
- **More local settings**: Tarlac province (Belenismo sa Tarlac, Kanlahi Festival, the Mount Pinatubo
  trek from Capas, Monasterio de Tarlac, Capas National Shrine), Central Luzon / Region 3 (Giant Lantern
  Festival, Barasoain Church, Mount Samat, Baler, Nueva Ecija rice, Zambales mangoes) and top vacation
  spots (Boracay, Chocolate Hills, Puerto Princesa Underground River, Banaue, Vigan, Mayon, Siargao,
  Taal), each with researched facts and real photos.
- **Trimesters and school years**: each trimester has its own leaderboard (the game's Leaderboard and
  Class ranking tabs, and the student Leaderboards page, have a period picker: each trimester, the whole
  school year, or last school year). When a new school year starts, points, levels and saved chapters start
  over at 0; older scores stay in the database but no longer count. Teachers set the start of the school
  year and of trimesters 2 and 3 in **My sections** (DepEd-like dates until they do: June 15, September 21,
  January 5). A student follows the school year of their section's teacher.
- **Start everyone over**: in **My sections**, a teacher can put every student back to 0 points and
  Chapter 1 on their games (type START OVER to confirm). Accounts, photos, sections and joined games stay.
- **Folklore bosses**: each game ends with a creature from Philippine folklore (Aswang, Manananggal,
  Tikbalang, Kapre, Bakunawa, Sigbin, Nuno sa Punso), drawn in the game and written to be spooky but kid-friendly.
- **Profile photos and levels**: students and teachers upload their own photo (their initials show
  until they do), shown on leaderboards, the player card and the dashboard. Students earn total points
  (XP) from their best score in each game and climb from Level 1 to Level 20, with a new title every two
  levels. Each level takes a little longer: level 2 at 6,000 points (about 2 chapters), level 3 at
  17,000 (about one game), level 10 at 162,000 (about 9 games) and level 20 at 497,000 (about 28 games).
  The level titles are the ranks of Arnis, the national martial art and sport (Republic Act 9850):
  White, Yellow, Green, Blue and Brown Belt, then the black-belt ranks Lakan Isa and Lakan Tatlo, and the
  honored titles Guro (teacher), Punong Guro (head teacher) and Datu (leader). Each rank has its belt as a
  badge at the lower right of the student's photo and a frame in the belt's color (Datu's gold frame turns),
  on the player card, profile, top bar and every leaderboard. The profile page shows every rank, with the
  ones still ahead faded.
- **Phone-friendly menu**: on a phone the side menu is hidden behind a **Menu** button (the usual
  three-line icon) at the top left; it slides out, and closes again after picking a page or tapping
  outside it. **My profile** and **Log out** sit inside the player card banner (at its bottom on a phone). A
  teacher's card shows their photo, name and how many sections, students and games they have.
- **Forgot password**: students have no email, so a student who forgets asks their teacher. In
  **My sections**, the teacher picks the student (only students in their own sections) and clicks Reset
  to get a temporary password. It works for 24 hours; the student must choose a new one when they log in
  with it and is told which teacher reset it and when. Every reset is recorded. Teachers get a one-time recovery code when they sign up
  (or make one in **My profile**) and use it under "Forgot your password?" on the log-in page.
  Everyone can change their password in **My profile**.
- **Menu on the left**: students and teachers move between pages from the sidebar (on phones it folds
  into the menu button at the top).
- **Full screen while playing**: the game fills the screen when a student begins, so nothing distracts them.
  Press Esc or "Exit full screen" to leave.
- **Continue later**: progress is saved after every chapter (to the student's account, or on the device in
  the offline file), so students pick up where they stopped.
- **Teacher dashboard**: every answer is recorded, so teachers see each student's status (needs help,
  on track, doing great, not started), first-try accuracy, plays, hints, where they stopped and progress over time; chapter and final quiz results (pass rates, tries, who has not passed); which skills
  the class finds hardest; the hardest questions with the most common wrong answers; a page for each student;
  and CSV downloads for Excel or Google Sheets.
- **Offline scores count too**: at the end of the offline file, students click **Save my results file**.
  Back online, they upload it in **Join a game** and the score and answers are added to the leaderboard
  and the teacher's dashboard (shown as offline plays). Files for another game are refused, each play can
  be added only once, and the score is checked like every other score (see "Security and privacy").
- **Dropped students**: in **My sections**, teachers tick Dropped for a student who left the class. The
  student is hidden from the dashboard, game results and downloads. Nothing is deleted, so it can be undone.
- **Delete my account**: teachers and students can delete their own account from their profile page. To
  prevent accidents they must type their username, enter their password and tick a confirmation box.
  Deleting a teacher account also deletes that teacher's games, their scores and sections.
- **Lesson files and links**: in Make a game, teachers can type notes, upload their slides, lesson plan,
  module or worksheet (PowerPoint .pptx, Word .docx, PDF or text), and paste links to web pages or shared
  Google Docs / Slides. The game is built from what is in them. Old .ppt/.doc files must be saved as
  .pptx/.docx first, and scanned pages (pictures of text) can't be read.
- **Sections**: teachers who handle more than one class make a section for each (e.g. Grade 5 - Sampaguita)
  in **My sections**. Each section has a code: students type it when they create their account, in
  **Join a game** or in **My profile**, or the teacher picks each student's section. Students cannot see
  or pick other teachers' sections. The dashboard then shows one section at a time (all its
  numbers, quizzes, skills and downloads) or compares the sections side by side.
- **Ask MathLaro AI**: teachers ask questions about their class in English or Filipino ("Who needs help
  with fractions?", "Make a re-teaching plan") and Claude answers from the dashboard data. Student names,
  scores and answers are sent to Claude to answer.
- **Made for learning gaps**: very simple sentences, every math word explained, small steps,
  an easy first question in every chapter, an "Explain it more simply" button on every lesson,
  and an option for English with Filipino support.
- **Philippine stories**: Filipino names, places (barangays, Bohol, Banaue, the palengke) and
  everyday problems with pesos, jeepney fares, rice and kakanin.

- **Real math notation**: formulas, fractions and equations are drawn as real math (KaTeX),
  never written out in words.
- **Teach, then check**: each lesson shows the rule or formula, a real-life example and a
  worked example in steps. A wrong answer makes the guide re-teach it, and the student tries
  again for half points.
- **Worked examples with pictures**: every worked example has a picture that fits the lesson,
  shown one stage at a time with a Next button. The AI picks the best one for each example:
  equal groups of pandesal or mangoes for multiplication (the total grows, then students tap each
  one to count), unit squares for area, a number line for adding, integers and skip counting,
  a bar model for word problems, fraction bars or a round bibingka, sharing into groups for
  division, place-value blocks, a balance scale for equations, walking around the sides for
  perimeter, a turning angle, peso coins and bills, a 100-square grid for percent, comparing
  bars for "how many more", and one step at a time for everything else. Games made before this
  get a picture guessed from their steps (multiplication, division, fractions, percent).
- **Math game types** (one per chapter). By default **the AI chooses** the type that best fits each
  chapter's skill and exercises (and uses at least two types); teachers can instead pick the types themselves:
  - *Story quest*: story questions with typed number answers (12, 0.5 and 1/2 all count) and
    number lines where students place a point.
  - *Platform run*: run and jump through a level, collect coins, hop over blobs, then jump up
    and hit the block with the right answer.
  - *Meteor blaster*: answers fall as meteors; zap the right one before it hits the city.
  - *Habulan sa Barangay* (maze): move a carabao through barangay streets, dodge the chickens
    and eat the tile with the right answer. A kalamansi makes the chickens run away.
  - *Jeepney Rush*: steer the jeepney into the lane with the right answer. The road speeds up
    with the streak.
  - *Tindahan* (Grades 1 to 4): pay and give change at a sari-sari store by tapping peso coins
    and bills.
  - *Manipulatives*: build numbers with walis tingting (sticks, bundles of ten, rafts of a
    hundred, with tying and untying for regrouping), or cut and color a bibingka for fractions.
  - *Anggulo*: turn the arm on a protractor to make an angle (up to 360 degrees).
  - *Lukso sa Number Line*: tap where the frog should jump on the number line.
  - *Geoboard / Bakod*: stretch a band around pegs to build a shape with a given area or
    perimeter. Perimeter shapes use only straight across and up-and-down sides.
  - *Ulan ng Barya* (coin catch): coins and bills rain down; tap them to fill a bayong with the
    exact amount. A second money game next to Tindahan.
  - *Abakus at Tsokolate*: slide beads on an abacus (hundreds, tens, ones) for whole numbers, or
    break chocolate bars into equal pieces for fractions.
  - *Pamaypay*: open a folding fan section by section (90, 45, 30, 10, 5 and 1 degrees) to make
    an angle; the fan shows the sum.
  - *Akyat sa Niyog*: climb up or down a coconut tree that is a standing number line, great for
    negative numbers and temperatures.
  - *Baldosa*: lay square floor tiles on a grid to build a floor with a given area (half tiles
    allowed) or perimeter.
  Every kind of hands-on exercise has at least two games: money (Tindahan, Ulan ng Barya), building
  numbers and fractions (Manipulatives, Abakus at Tsokolate), angles (Anggulo, Pamaypay), number lines
  (Lukso, Akyat sa Niyog) and area and perimeter (Bakod, Baldosa). Multiple choice has five.
  The form shows which lessons and grades each type fits, and the AI uses a special type only
  when it fits the lesson. Every type records answers for the dashboard and works offline.
- **Progress percentage** while the game is being made, so nobody is left staring at a spinner.
- A field journal review, a boss battle, the story's ending and the big ideas with formulas.
- **Stay-in-the-game rules (lockdown)**: each game has a setting in **My games > Stay-in-game rules**:
  - **Strict on quizzes** (the default): during lessons and practice, switching tabs or apps, leaving
    full screen or pressing a screenshot key only shows "Stay in the game, please". In a chapter quiz
    or the final quiz the student is warned twice; the 3rd time, that quiz starts over with points put
    back to where they were when it began.
  - **Warn only**: every time is counted and the student is asked to come back.
  - **Off**.
  Teachers can also exempt individual students (accommodations). While the rules are on, selecting,
  copying, right-click and printing are turned off and the questions blur while the game window is not
  in focus. The dashboard's "Left the game" column shows how many times each student left.
  A web page cannot fully block screenshots: phones take them at the system level and a second
  phone can photograph the screen, so this makes cheating harder, not impossible. The rules are off
  in Teams and Whole class modes, where the teacher drives one projected screen. iPhones do not
  allow full screen for web pages, so there only the tab and app rule applies.
- **Offline play**: "Download for offline play" saves the whole game as one HTML file (story,
  arcade games, formulas and photos included). Share it by USB, Bluetooth, Messenger or SHAREit;
  students open it in a browser and play with no internet. Scores are kept on each device until
  the student uploads their results file (see "Offline scores count too").

- **Real photos** from Wikipedia / Wikimedia Commons (free licenses, credited on screen)
- **Scoring**: points, speed bonus, streak combos, perfect-level bonus, matching time bonus,
  double-point boss battle, ranks, badges and a Hall of Fame (top 10 per game)

## Security and privacy
- **Teacher accounts need the sign-up code.** Without `TEACHER_SIGNUP_CODE` in the app's secrets,
  no one can make a teacher account.
- **Passwords**: at least 6 characters, stored only as salted PBKDF2 hashes. After 5 wrong tries a
  username waits 1 minute, and from 10 wrong tries 15 minutes. Changing a password logs the account out
  on every other device.
- **Teacher material stays with the teacher**: the lesson notes, uploaded files, links and research are
  never sent to the students' browsers or put in the offline file.
- **Scores are checked**: the game runs in the student's browser, so the app re-counts every saved
  result against the game's real questions and caps the score at what those answers could earn.
- **The practice game (SAMPLE) is private**: it is shared by every school, so each student sees only
  their own score on it. Class rankings and game leaderboards show only the students of that teacher or game.
- **Student names stay in the app**: before the class assistant sends dashboard data to Claude,
  names are replaced with "Student 1, Student 2...", and the real names are put back in the answer.
- **Daily AI limits** per teacher, so costs stay predictable: 5 games and 50 class-assistant questions
  a day (change them with `AI_GAMES_PER_DAY` and `AI_QUESTIONS_PER_DAY` in the secrets).
- **Uploaded files**: parts of .pptx/.docx files that would unzip into more than 20 MB are refused, and
  text from files and links is passed to the AI as quoted lesson content, never as instructions.
  Only http and https source links are shown.
- **Errors** show a plain message; the details go to the app's log.
- Student photos and names are shown to their classmates and teacher, as before. Ask your school's Data
  Protection Officer to review the app before a whole school uses it (Philippine Data Privacy Act, RA 10173).

## What the app asks the teacher
Only the first two are required; everything else is optional.
1. **The lesson** – math topic*, learning objectives, key formulas or words, lesson notes/textbook text, curriculum code
2. **The students** – grade level*, where most students are (behind / mixed / on level / advanced),
   prior knowledge & common struggles, language, difficulty
3. **The game** – play mode, game types, Philippine story setting, chapters, questions per chapter,
   class time, and whether to research the web

Games are written by **Claude Haiku 5.5** (`claude-haiku-5-5`), Anthropic's fast, low-cost model,
using web search for research.

## Run it (Streamlit)
```bash
pip install -r requirements.txt
export ANTHROPIC_API_KEY=sk-ant-...      # from console.anthropic.com
streamlit run streamlit_app.py
```
A sample game (Fraction Fiesta in Moncada) is included; students can join it with the code `SAMPLE`.

## Deploy on Streamlit Community Cloud
1. Go to https://share.streamlit.io and sign in with GitHub.
2. Create app > pick this repo, branch `main`, main file `streamlit_app.py`.
3. Under Advanced settings > Secrets, add:
   ```toml
   ANTHROPIC_API_KEY   = "sk-ant-..."
   TEACHER_SIGNUP_CODE = "pick-a-secret-word"   # required: only people who know it can make teacher accounts
   DATABASE_URL        = "postgresql://..."     # see below
   ```
4. Deploy.

### Keep accounts, games and scores when the app restarts (free)
Streamlit Cloud wipes the app's own files whenever it restarts or goes to sleep. Without
`DATABASE_URL`, accounts and scores live in a local SQLite file and are lost at that point.
To keep them, use a free Postgres database, for example Supabase:
1. Create a free project at https://supabase.com (save the database password it asks for).
2. Click **Connect** at the top of the project, choose the **Session pooler** connection string
   (it works from Streamlit Cloud), and copy it.
3. Put your database password in place of `[YOUR-PASSWORD]` and paste the result as
   `DATABASE_URL` in the app's Secrets. The tables are created automatically.

## Run the Flask version (optional)
`python app.py`, then open http://127.0.0.1:5050. It is the simple local version without accounts:
it saves games and a shared Hall of Fame on disk. Keep it on your own computer: it has no log-in, so
never put it on the internet. It only listens on 127.0.0.1 and never runs in debug mode.
