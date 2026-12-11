# Lesson Game Maker

Turn any math lesson into an interactive story game that teaches. The teacher answers a few
questions, Claude researches the topic on the web, and the app writes a story where the
student is the hero and a guide character teaches them one idea at a time.

- **Real math notation**: formulas, fractions and equations are drawn as real math (KaTeX),
  never written out in words.
- **Teach, then check**: each lesson shows the rule or formula, a real-life example and a
  worked example in steps. A wrong answer makes the guide re-teach it, and the student tries
  again for half points.
- **Math game types** (one per chapter, picked by the teacher):
  - *Story quest*: story questions with typed number answers (12, 0.5 and 1/2 all count) and
    number lines where students place a point.
  - *Platform run*: run and jump through a level, collect coins, hop over blobs, then jump up
    and hit the block with the right answer.
  - *Meteor blaster*: answers fall as meteors; zap the right one before it hits the city.
- **Progress percentage** while the game is being made, so nobody is left staring at a spinner.
- A field journal review, a boss battle, the story's ending and the big ideas with formulas.
- **Offline play**: "Download for offline play" saves the whole game as one HTML file (story,
  arcade games, formulas and photos included). Share it by USB, Bluetooth, Messenger or SHAREit;
  students open it in a browser and play with no internet. Scores are kept on each device.

- **Real photos** from Wikipedia / Wikimedia Commons (free licenses, credited on screen)
- **Narrator voice** that reads the story, lessons, questions and feedback using the most
  natural voice on the device. For the most human sound on a Mac, download a Premium or
  Enhanced voice in System Settings > Accessibility > Spoken Content > System Voice.
- **Scoring**: points, speed bonus, streak combos, perfect-level bonus, matching time bonus,
  double-point boss battle, ranks, badges and a Hall of Fame (top 10 per game)

## What the app asks the teacher
1. **The lesson** – topic*, subject, learning objectives, key vocabulary, lesson notes/textbook text, curriculum code
2. **The students** – grade level/age*, prior knowledge & common struggles, difficulty, language
3. **The game** – play mode (individual / teams / whole class), number of teams, theme, levels,
   questions per level, class time, and whether to research the web

Games are written by **Claude Haiku 5.5** (`claude-haiku-5-5`), Anthropic's fast, low-cost model,
using web search for research.

## Run it (Streamlit)
```bash
pip install -r requirements.txt
export ANTHROPIC_API_KEY=sk-ant-...      # from console.anthropic.com
streamlit run streamlit_app.py
```
A sample game (Photosynthesis) is included and plays without a key.

## Deploy on Streamlit Community Cloud
1. Go to https://share.streamlit.io and sign in with GitHub.
2. Create app > pick this repo, branch `main`, main file `streamlit_app.py`.
3. Under Advanced settings > Secrets, add:
   ```toml
   ANTHROPIC_API_KEY = "sk-ant-..."
   ```
4. Deploy. Note: games made on the hosted app are kept only until the app restarts,
   and Hall of Fame scores are saved in each player's browser.

## Run the Flask version (optional)
`python app.py`, then open http://127.0.0.1:5050. It saves games and a shared Hall of Fame on disk.
