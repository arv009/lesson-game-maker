# Lesson Game Maker

Turn any lesson into a classroom game. The teacher answers a few questions,
Claude researches the topic on the web, and the app builds a story-driven game:
lesson cards, level challenges, a matching round, a boss battle, badges and reflection.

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
