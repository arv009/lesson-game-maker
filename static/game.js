// Lesson Game Maker - game player
const G = JSON.parse(document.getElementById('game-data').textContent);
const GAME_ID = window.GAME_ID || location.pathname.split('/').pop();
const LOCAL_SCORES = !!window.LOCAL_SCORES; // Streamlit: keep the Hall of Fame in this browser
const stage = document.getElementById('stage');
const TEAM_MODE = (G.play_mode || '').startsWith('Teams');
const QUESTION_TIME = 30; // seconds; answering faster earns a speed bonus

const state = {
  teams: [], turn: 0, streak: 0, bestStreak: 0,
  correct: 0, answered: 0, hintsUsed: 0, levelPerfect: [],
  matchDone: false, bossBeaten: false, step: 0, totalSteps: 0, sound: true,
};

// ---------- helpers ----------
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const shuffle = a => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const norm = s => String(s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
function lev(a, b) {
  const d = Array.from({length: a.length + 1}, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    d[i][j] = Math.min(d[i-1][j] + 1, d[i][j-1] + 1, d[i-1][j-1] + (a[i-1] === b[j-1] ? 0 : 1));
  return d[a.length][b.length];
}
function blankMatches(given, answer) {
  const g = norm(given), a = norm(answer);
  if (!g) return false;
  if (g === a) return true;
  return a.length > 4 && lev(g, a) <= 1; // forgive one typo
}
const team = () => state.teams[state.turn];

// ---------- narrator (most human-sounding voice on this device) ----------
const Narrator = {
  on: true, voice: null,
  langCode() {
    const l = (G.language || 'English').toLowerCase();
    const map = {filipino: 'fil', tagalog: 'fil', spanish: 'es', french: 'fr', german: 'de', japanese: 'ja',
      chinese: 'zh', korean: 'ko', indonesian: 'id', malay: 'ms', portuguese: 'pt', italian: 'it', arabic: 'ar', hindi: 'hi'};
    for (const k in map) if (l.includes(k)) return map[k];
    return 'en';
  },
  pick() {
    if (!('speechSynthesis' in window)) return;
    const voices = speechSynthesis.getVoices();
    if (!voices.length) return;
    const code = this.langCode();
    const langOk = v => v.lang.toLowerCase().startsWith(code) || (code === 'fil' && v.lang.toLowerCase().startsWith('tl'));
    const robotic = /(albert|bad news|bahh|bells|boing|bubbles|cellos|good news|jester|organ|superstar|trinoids|whisper|wobble|zarvox|fred|ralph|junior|kathy|grandma|grandpa|eddy|flo|reed|rocko|sandy|shelley|compact)/i;
    const natural = /(natural|neural|premium|enhanced|siri|online)/i;
    const human = /(samantha|ava|allison|susan|zoe|evan|nathan|tom|karen|daniel|moira|tessa|aria|jenny|guy|michelle|libby|sonia|emma|brian|andrew|serena|google)/i;
    const score = v => (langOk(v) ? 100 : -100) + (robotic.test(v.name) ? -80 : 0) + (natural.test(v.name) ? 30 : 0)
      + (human.test(v.name) ? 15 : 0) + (v.lang.toLowerCase() === 'en-us' ? 3 : 0) + (v.localService ? 0 : 5);
    this.voice = [...voices].sort((a, b) => score(b) - score(a))[0];
  },
  say(text, {pitch = 1.0, rate = 0.97} = {}) {
    if (!this.on || !('speechSynthesis' in window) || !text) return;
    speechSynthesis.cancel();
    if (!this.voice) this.pick();
    // Speak sentence by sentence: more natural pauses, and avoids long-utterance cut-offs.
    const parts = String(text).replace(/_{3,}/g, ' blank ').match(/[^.!?]+[.!?]*/g) || [text];
    parts.forEach(p => {
      const u = new SpeechSynthesisUtterance(p.trim());
      if (this.voice) { u.voice = this.voice; u.lang = this.voice.lang; }
      u.rate = rate; u.pitch = pitch;
      speechSynthesis.speak(u);
    });
  },
  stop() { if ('speechSynthesis' in window) speechSynthesis.cancel(); },
};
if ('speechSynthesis' in window) { Narrator.pick(); speechSynthesis.onvoiceschanged = () => Narrator.pick(); }
let lastLine = {text: '', opts: {}};
function narrate(text, opts = {}) { lastLine = {text, opts}; Narrator.say(text, opts); }

// ---------- sound effects ----------
let actx;
function tone(freqs, dur = 0.12, type = 'triangle', vol = 0.15) {
  if (!state.sound) return;
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    freqs.forEach((f, i) => {
      const o = actx.createOscillator(), g = actx.createGain();
      o.frequency.value = f; o.type = type;
      g.gain.setValueAtTime(vol, actx.currentTime + i * dur);
      g.gain.exponentialRampToValueAtTime(0.001, actx.currentTime + (i + 1) * dur);
      o.connect(g).connect(actx.destination);
      o.start(actx.currentTime + i * dur); o.stop(actx.currentTime + (i + 1) * dur);
    });
  } catch (_) {}
}
const sfx = {
  right: () => tone([660, 880, 1320], 0.09), wrong: () => tone([220, 150], 0.2, 'sawtooth', 0.08),
  win: () => tone([523, 659, 784, 1046, 1318], 0.13), click: () => tone([520], 0.05),
  tick: () => tone([880], 0.06, 'square', 0.06), go: () => tone([1046, 1568], 0.15, 'square', 0.08),
  hit: () => tone([140, 90], 0.12, 'square', 0.2), combo: () => tone([784, 988, 1175, 1568], 0.07),
};

function toggle(btn, on, label) { btn.classList.toggle('on', on); btn.textContent = `${label}: ${on ? 'On' : 'Off'}`; }
document.getElementById('mute').onclick = e => { state.sound = !state.sound; toggle(e.target, state.sound, 'Sound'); };
document.getElementById('voice').onclick = e => {
  Narrator.on = !Narrator.on; toggle(e.target, Narrator.on, 'Voice');
  if (!Narrator.on) Narrator.stop();
};

// ---------- icons (simple SVG, no emoji) ----------
const ICON = {
  star: '<svg viewBox="0 0 24 24"><path d="M12 2l3 6.9 7.5.7-5.7 5 1.7 7.4L12 18.3 5.5 22l1.7-7.4-5.7-5 7.5-.7z"/></svg>',
  flame: '<svg viewBox="0 0 24 24"><path d="M12 2s5 5 5 10a5 5 0 01-10 0c0-2 1-3.5 1-3.5S9 11 10.5 11C10.5 7 12 2 12 2z"/></svg>',
  crown: '<svg viewBox="0 0 24 24"><path d="M3 7l4.5 4L12 4l4.5 7L21 7l-2 11H5z"/></svg>',
  bolt: '<svg viewBox="0 0 24 24"><path d="M13 2L4 14h6l-1 8 9-12h-6z"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="M9 16.2l-4.2-4.2L3.4 13.4 9 19 21 7l-1.4-1.4z"/></svg>',
  link: '<svg viewBox="0 0 24 24"><path d="M4 6h7v2H6v10h10v-5h2v7H4zM14 4h6v6h-2V7.4l-7.3 7.3-1.4-1.4L16.6 6H14z"/></svg>',
  speaker: '<svg viewBox="0 0 24 24"><path d="M3 9v6h4l5 5V4L7 9zm13.5 3A4.5 4.5 0 0014 8v8a4.5 4.5 0 002.5-4z"/></svg>',
};

// ---------- images ----------
function photo(img, cls = '') {
  if (!img || !img.url) return '';
  return `<figure class="photo ${cls}"><img src="${esc(img.url)}" alt="${esc(img.alt)}" loading="eager"
      onerror="this.closest('figure').remove()">
    <figcaption>Photo: <a href="${esc(img.page)}" target="_blank" rel="noopener">${esc(img.credit)}</a></figcaption></figure>`;
}

// ---------- HUD + score effects ----------
function renderScores() {
  const el = document.getElementById('scores');
  el.innerHTML = state.teams.map((t, i) =>
    `<span class="pill ${TEAM_MODE && i === state.turn ? 'turn' : ''}">${esc(t.name)} <b data-team="${i}">${t.shown ?? t.score}</b></span>`
  ).join('') + (state.streak >= 2 ? `<span class="pill streak">${ICON.flame} Streak ${state.streak}</span>` : '');
}
function addPoints(teamIdx, pts, label = '') {
  const t = state.teams[teamIdx];
  const from = t.score; t.score += pts;
  const start = performance.now();
  (function roll(now) {
    const k = Math.min(1, (now - start) / 700);
    t.shown = Math.round(from + (t.score - from) * k);
    const b = document.querySelector(`[data-team="${teamIdx}"]`);
    if (b) b.textContent = t.shown;
    if (k < 1) requestAnimationFrame(roll); else { t.shown = undefined; renderScores(); }
  })(start);
  const pop = document.createElement('div');
  pop.className = 'score-pop';
  pop.innerHTML = `+${pts}${label ? `<small>${label}</small>` : ''}`;
  document.body.appendChild(pop);
  setTimeout(() => pop.remove(), 1300);
}
function banner(text, cls = '') {
  const b = document.createElement('div');
  b.className = `banner ${cls}`; b.textContent = text;
  document.body.appendChild(b);
  setTimeout(() => b.remove(), 1400);
}
function advance() {
  state.step++;
  document.getElementById('progress').style.width = Math.min(100, 100 * state.step / state.totalSteps) + '%';
}
function screen(html, cls = '') {
  stage.innerHTML = `<div class="panel pop ${cls}">${html}
    <button class="replay" title="Hear it again">${ICON.speaker}<span>Read aloud</span></button></div>`;
  stage.querySelector('.replay').onclick = () => Narrator.on && Narrator.say(lastLine.text, lastLine.opts);
  renderScores();
  window.scrollTo(0, 0);
}
async function countdown() {
  const o = document.createElement('div');
  o.className = 'countdown';
  document.body.appendChild(o);
  for (const n of ['3', '2', '1']) { o.textContent = n; o.classList.remove('beat'); void o.offsetWidth; o.classList.add('beat'); sfx.tick(); await sleep(600); }
  o.textContent = 'GO!'; o.classList.remove('beat'); void o.offsetWidth; o.classList.add('beat'); sfx.go();
  await sleep(500); o.remove();
}

// ---------- flow ----------
function start() {
  const levelQs = G.levels.reduce((n, l) => n + l.challenges.length, 0);
  state.totalSteps = levelQs + G.levels.length + 1 + G.boss.challenges.length;
  const teamInputs = TEAM_MODE
    ? `<div class="teams-setup"><h3>Name your teams</h3>${Array.from({length: G.num_teams || 2}, (_, i) =>
        `<input class="team-name" value="Team ${i + 1}" maxlength="20">`).join('')}</div>`
    : `<div class="teams-setup"><h3>Enter your name, hero</h3><input class="team-name" value="" placeholder="Your name" maxlength="20"></div>`;
  screen(`
    <div class="hero">${photo(G.image, 'cover')}
      <div class="hero-text"><div class="kicker">A ${esc(G.subject)} adventure for ${esc(G.grade_level)}</div>
      <h1>${esc(G.title)}</h1><p class="tagline">${esc(G.tagline)}</p></div></div>
    <div class="story">${esc(G.story_intro)}</div>
    <div class="objectives"><h3>Your mission: by the end you will be able to</h3>
      <ul>${G.learning_objectives.map(o => `<li>${esc(o)}</li>`).join('')}</ul></div>
    <div class="rules"><span>${ICON.star} 100 points per right answer</span><span>${ICON.bolt} Speed bonus</span>
      <span>${ICON.flame} Streak combos</span><span>${ICON.crown} Boss questions pay double</span></div>
    ${teamInputs}
    <div id="hof-preview"></div>
    <button class="btn primary big" id="go">Start the adventure</button>`, 'title-screen');
  loadHallOfFame().then(list => {
    if (list.length) document.getElementById('hof-preview').innerHTML =
      `<p class="muted">Score to beat: <b>${list[0].score}</b> by ${esc(list[0].name)}</p>`;
  });
  lastLine = {text: `${G.title}. ${G.story_intro}`, opts: {}};
  document.getElementById('go').onclick = () => {
    state.teams = [...document.querySelectorAll('.team-name')].map((i, n) =>
      ({name: i.value.trim() || (TEAM_MODE ? `Team ${n + 1}` : 'Player'), score: 0}));
    sfx.click();
    showLevel(0);
  };
}

function showLevel(li) {
  if (li >= G.levels.length) return showMatching();
  const L = G.levels[li], c = L.lesson_card;
  state.levelPerfect[li] = true;
  screen(`
    <div class="level-tag">Level ${li + 1} of ${G.levels.length}</div>
    <h2 class="level-name">${esc(L.name)}</h2>
    <p class="muted">Goal: ${esc(L.objective)}</p>
    <div class="lesson-card ${c.image ? 'with-photo' : ''}">
      ${photo(c.image)}
      <div><h3>${esc(c.heading)}</h3>
      <ul>${c.key_points.map(p => `<li>${esc(p)}</li>`).join('')}</ul>
      <div class="fun-fact"><b>Did you know?</b> ${esc(c.fun_fact)}</div></div>
    </div>
    <button class="btn primary big" id="ready">I'm ready for the challenge</button>`);
  const intro = `Level ${li + 1}. ${L.name}. ${c.heading}. ${c.key_points.join(' ')} Did you know? ${c.fun_fact}`;
  narrate(li === 0 ? `${G.story_intro} ${intro}` : intro);
  document.getElementById('ready').onclick = async () => {
    sfx.click(); Narrator.stop(); advance();
    await countdown();
    askQuestions(L.challenges, 0, () => levelComplete(li), {label: `Level ${li + 1}`, levelIndex: li});
  };
}

function levelComplete(li) {
  const perfect = state.levelPerfect[li];
  if (perfect) { sfx.win(); TEAM_MODE ? state.teams.forEach((_, i) => addPoints(i, 200, 'Perfect level')) : addPoints(0, 200, 'Perfect level'); }
  screen(`
    <div class="medal ${perfect ? 'gold' : ''}">${perfect ? ICON.star : ICON.check}</div>
    <h2>Level ${li + 1} complete!</h2>
    <p class="big-line">${perfect ? 'Perfect level! Every answer right. Bonus 200 points!' : 'Nice work! Keep going.'}</p>
    <button class="btn primary big" id="nxt">${li + 1 < G.levels.length ? 'Next level' : 'To the Matching Round'}</button>`);
  narrate(perfect ? `Perfect level! You earned a 200 point bonus.` : `Level ${li + 1} complete. Nice work!`);
  document.getElementById('nxt').onclick = () => showLevel(li + 1);
}

// ---------- questions ----------
let timerId;
function askQuestions(list, qi, done, opts) {
  if (qi >= list.length) return done();
  const q = list[qi];
  const t0 = Date.now();
  let hintUsed = false, locked = false;
  const letters = 'ABCD';
  const shown = q.type === 'true_false' ? q.choices : shuffle(q.choices);

  const answerUI = q.type === 'fill_blank'
    ? `<form id="fill" class="fill"><input id="blank" placeholder="Type your answer" autocomplete="off"><button class="btn primary">Check</button></form>`
    : `<div class="choices ${q.type === 'true_false' ? 'tf' : ''}">${
        shown.map((c, i) => `<button class="choice" data-c="${esc(c)}">${q.type === 'true_false' ? '' : `<span class="key">${letters[i]}</span>`}${esc(c)}</button>`).join('')
      }</div>`;

  screen(`
    ${opts.boss ? bossHeader() : ''}
    <div class="q-top">
      <span class="level-tag">${esc(opts.label)}: question ${qi + 1} of ${list.length}${q.retry ? ' (rematch)' : ''}</span>
      ${TEAM_MODE ? `<span class="turn-tag">${esc(team().name)}'s turn</span>` : ''}
    </div>
    <div class="timebar"><div id="timebar"></div></div>
    <h2 class="question">${esc(q.question).replace(/_{3,}/g, '<span class="blank">______</span>')}</h2>
    ${answerUI}
    <div class="q-actions"><button class="btn ghost small" id="hint">Hint (half points)</button></div>
    <div id="feedback"></div>`, opts.boss ? 'boss-fight' : '');

  const spokenChoices = q.type === 'multiple_choice' ? ' ' + shown.map((c, i) => `${letters[i]}. ${c}.`).join(' ') : q.type === 'true_false' ? ' True or false?' : '';
  narrate((TEAM_MODE ? `${team().name}, this one is yours. ` : '') + q.question + spokenChoices, opts.boss ? {rate: 0.95} : {});

  const bar = document.getElementById('timebar');
  clearInterval(timerId);
  let lastSec = QUESTION_TIME;
  timerId = setInterval(() => {
    const left = Math.max(0, QUESTION_TIME - (Date.now() - t0) / 1000);
    bar.style.width = (100 * left / QUESTION_TIME) + '%';
    bar.classList.toggle('low', left <= 5);
    if (left <= 5 && Math.ceil(left) < lastSec) { lastSec = Math.ceil(left); if (left > 0) sfx.tick(); }
    if (!left) clearInterval(timerId);
  }, 100);

  document.getElementById('hint').onclick = e => {
    hintUsed = true; state.hintsUsed++;
    e.target.outerHTML = `<div class="hint"><b>Hint:</b> ${esc(q.hint)}</div>`;
    narrate(`Hint. ${q.hint}`);
  };

  function finish(isRight, picked) {
    if (locked) return; locked = true;
    clearInterval(timerId);
    const secs = (Date.now() - t0) / 1000;
    const who = state.turn;
    state.answered++;
    let gained = 0, speed = 0;
    if (isRight) {
      state.correct++; state.streak++; state.bestStreak = Math.max(state.bestStreak, state.streak);
      speed = Math.max(0, Math.round(50 * (1 - secs / QUESTION_TIME)));
      const streakBonus = Math.min(100, 25 * (state.streak - 1));
      gained = 100 + speed + streakBonus;
      if (hintUsed) gained = Math.round(gained / 2);
      if (opts.boss) gained *= 2;
      addPoints(who, gained, speed >= 25 ? 'Speed bonus!' : state.streak >= 3 ? `Streak x${state.streak}` : '');
      sfx.right();
      if (state.streak >= 3) setTimeout(() => { sfx.combo(); banner(state.streak >= 5 ? `UNSTOPPABLE! ${state.streak} IN A ROW` : `COMBO x${state.streak}`, 'combo'); }, 250);
    } else {
      if (state.streak >= 3) banner('Streak broken!', 'broken');
      state.streak = 0; sfx.wrong();
      if (opts.levelIndex !== undefined) state.levelPerfect[opts.levelIndex] = false;
      document.querySelector('.panel').classList.add('shake');
      // Missed boss questions come back once, so students get a rematch.
      if (opts.boss && !q.retry) list.push({...q, retry: true});
    }
    if (opts.onResult) opts.onResult(isRight);

    document.getElementById('hint')?.remove();
    document.querySelectorAll('.choice').forEach(b => {
      b.disabled = true;
      if (b.dataset.c === q.answer) b.classList.add('right');
      else if (b.dataset.c === picked) b.classList.add('wrong');
    });
    const blank = document.getElementById('blank');
    if (blank) { blank.disabled = true; blank.classList.add(isRight ? 'right' : 'wrong'); }

    const fb = document.getElementById('feedback');
    fb.innerHTML = `
      <div class="feedback ${isRight ? 'good' : 'bad'} pop">
        <h3>${isRight ? `Correct! +${gained} points` : `Not quite. The answer is: <b>${esc(q.answer)}</b>`}</h3>
        <p>${esc(q.explanation)}</p>
        ${!isRight && opts.boss && !q.retry ? '<p class="muted">This question will come back for a rematch.</p>' : ''}
        <button class="btn primary" id="next">Next</button>
      </div>`;
    narrate((isRight ? ['Correct!', 'Yes! Great job.', 'That is right!', 'Excellent!'][state.correct % 4] : `Not quite. The answer is ${q.answer}.`) + ' ' + q.explanation);
    if (opts.boss) {
      document.querySelector('.boss-header').outerHTML = bossHeader(isRight ? 'hit' : 'laugh');
      if (isRight) sfx.hit();
    }
    if (TEAM_MODE) state.turn = (state.turn + 1) % state.teams.length;
    renderScores(); if (!q.retry) advance();
    const nextBtn = document.getElementById('next');
    nextBtn.focus();
    nextBtn.onclick = () => { nextBtn.disabled = true; Narrator.stop(); askQuestions(list, qi + 1, done, opts); };
  }

  document.querySelectorAll('.choice').forEach(b =>
    b.onclick = () => finish(b.dataset.c === q.answer, b.dataset.c));
  const fill = document.getElementById('fill');
  if (fill) {
    document.getElementById('blank').focus();
    fill.onsubmit = e => {
      e.preventDefault();
      const v = document.getElementById('blank').value;
      if (v.trim()) finish(blankMatches(v, q.answer), v);
    };
  }
}

// ---------- matching round ----------
function showMatching() {
  const pairs = G.matching_round;
  if (!pairs || !pairs.length) { advance(); return showBossIntro(); }
  let selected = null, matched = 0, mistakes = 0;
  const t0 = Date.now();
  const terms = shuffle(pairs.map((p, i) => ({i, text: p.term})));
  const defs = shuffle(pairs.map((p, i) => ({i, text: p.definition})));
  screen(`
    <div class="level-tag">Bonus round</div>
    <h2>Matching Round</h2>
    <p class="muted">Click a word, then click its meaning. 50 points per match${TEAM_MODE ? ', shared by every team' : ''}. Finish fast for a time bonus!</p>
    <div class="match">
      <div class="col">${terms.map(t => `<button class="tile term" data-i="${t.i}">${esc(t.text)}</button>`).join('')}</div>
      <div class="col">${defs.map(d => `<button class="tile def" data-i="${d.i}">${esc(d.text)}</button>`).join('')}</div>
    </div>
    <div id="match-done"></div>`);
  narrate('Bonus round! Match each word to its meaning. The faster you finish, the bigger your bonus.');
  const award = (pts, label) => state.teams.forEach((_, i) => addPoints(i, pts, label));
  stage.querySelectorAll('.term').forEach(b => b.onclick = () => {
    if (b.classList.contains('done')) return;
    stage.querySelectorAll('.term').forEach(x => x.classList.remove('sel'));
    b.classList.add('sel'); selected = b; sfx.click();
  });
  stage.querySelectorAll('.def').forEach(b => b.onclick = () => {
    if (!selected || b.classList.contains('done')) return;
    if (b.dataset.i === selected.dataset.i) {
      [b, selected].forEach(x => { x.classList.remove('sel'); x.classList.add('done'); });
      matched++; sfx.right(); award(50);
      selected = null;
      if (matched === pairs.length) {
        state.matchDone = mistakes === 0;
        const secs = Math.round((Date.now() - t0) / 1000);
        const timeBonus = Math.max(0, 300 - secs * 5);
        if (timeBonus) setTimeout(() => award(timeBonus, `Time bonus (${secs}s)`), 400);
        advance();
        document.getElementById('match-done').innerHTML = `
          <div class="feedback good pop"><h3>All matched in ${secs} seconds${mistakes ? '' : ' with no mistakes'}!</h3>
          ${timeBonus ? `<p>Time bonus: +${timeBonus}</p>` : ''}
          <button class="btn primary big danger-btn" id="boss">Face the final boss</button></div>`;
        narrate(`All matched in ${secs} seconds! Now get ready. The final boss is waiting.`);
        document.getElementById('boss').onclick = showBossIntro;
      }
    } else {
      mistakes++; sfx.wrong();
      b.classList.add('shake'); setTimeout(() => b.classList.remove('shake'), 400);
    }
  });
}

// ---------- boss battle ----------
const boss = {hp: 0, max: 0};
function bossHeader(mood = '') {
  const pct = boss.max ? 100 * boss.hp / boss.max : 100;
  const img = G.boss.image && G.boss.image.url
    ? `<img src="${esc(G.boss.image.url)}" alt="${esc(G.boss.name)}">` : '<div class="boss-blank"></div>';
  return `<div class="boss-header ${mood}">
    <div class="boss-face">${img}</div>
    <div><b>${esc(G.boss.name)}</b> ${mood === 'hit' ? '<span class="dmg">HIT!</span>' : mood === 'laugh' ? '<span class="dmg laugh">Ha ha ha!</span>' : ''}
    <div class="hp"><div style="width:${pct}%"></div></div>
    <small>Boss HP ${boss.hp} / ${boss.max}</small></div></div>`;
}
function showBossIntro() {
  boss.max = boss.hp = G.boss.challenges.length;
  document.body.classList.add('boss-mode');
  screen(`
    <div class="level-tag danger">Final boss</div>
    ${photo(G.boss.image, 'boss-photo')}
    <h2 class="boss-name">${esc(G.boss.name)}</h2>
    <div class="story taunt">"${esc(G.boss.taunt)}"</div>
    <p>Every correct answer hits the boss. Boss questions pay <b>double points</b>. Miss one and it comes back for a rematch!</p>
    <button class="btn primary big danger-btn" id="fight">Fight!</button>`, 'boss-fight');
  narrate(`${G.boss.name} appears! ${G.boss.taunt}`, {pitch: 0.7, rate: 0.9});
  document.getElementById('fight').onclick = async () => {
    Narrator.stop(); await countdown();
    askQuestions([...G.boss.challenges], 0, finale, {
      label: 'Boss battle', boss: true,
      onResult: ok => { if (ok) boss.hp = Math.max(0, boss.hp - 1); },
    });
  };
}

// ---------- finale + Hall of Fame ----------
const HOF_KEY = `lgm-scores-${GAME_ID}`;
function localHof() { try { return JSON.parse(localStorage.getItem(HOF_KEY)) || []; } catch (_) { return []; } }
async function loadHallOfFame() {
  if (LOCAL_SCORES) return localHof();
  try { return await (await fetch(`/api/scores/${GAME_ID}`)).json(); } catch (_) { return []; }
}
async function saveScores(entries) {
  if (LOCAL_SCORES) {
    const when = new Date().toLocaleDateString('en-US', {month: 'short', day: '2-digit'});
    const all = [...localHof(), ...entries.map(e => ({...e, when}))].sort((a, b) => b.score - a.score).slice(0, 10);
    try { localStorage.setItem(HOF_KEY, JSON.stringify(all)); } catch (_) {}
    return all;
  }
  try {
    return await (await fetch(`/api/scores/${GAME_ID}`, {method: 'POST',
      headers: {'Content-Type': 'application/json'}, body: JSON.stringify({entries})})).json();
  } catch (_) { return []; }
}

async function finale() {
  if (state.finished) return;
  state.finished = true;
  document.body.classList.remove('boss-mode');
  state.bossBeaten = boss.hp === 0;
  if (state.bossBeaten) state.teams.forEach((_, i) => addPoints(i, 500, 'Boss defeated!'));
  await sleep(state.bossBeaten ? 800 : 0);
  const pct = state.answered ? state.correct / state.answered : 0;
  const stars = pct >= 0.9 ? 3 : pct >= 0.7 ? 2 : pct >= 0.4 ? 1 : 0;
  const rank = pct >= 0.9 ? 'Legend' : pct >= 0.75 ? 'Champion' : pct >= 0.5 ? 'Hero' : 'Rookie';
  const badges = [];
  if (state.bossBeaten) badges.push([ICON.crown, 'Boss Slayer', 'Defeated the final boss']);
  if (state.bestStreak >= 5) badges.push([ICON.flame, 'On Fire', `${state.bestStreak} right in a row`]);
  if (state.levelPerfect.some(Boolean)) badges.push([ICON.star, 'Perfectionist', 'A level with no mistakes']);
  if (state.matchDone) badges.push([ICON.check, 'Master Matcher', 'Matching with no mistakes']);
  if (state.hintsUsed === 0) badges.push([ICON.bolt, 'No Hints Needed', 'Never used a hint']);

  const accuracy = Math.round(pct * 100);
  const entries = state.teams.map(t => ({name: t.name, score: t.score, accuracy}));
  const hof = await saveScores(entries);
  const top = Math.max(...state.teams.map(t => t.score));
  const isRecord = top > 0 && hof.length > 0 && hof[0].score === top;

  const ranking = [...state.teams].sort((a, b) => b.score - a.score);
  sfx.win(); confetti();
  screen(`
    <div class="medal gold big">${state.bossBeaten ? ICON.crown : ICON.star}</div>
    <h1>${state.bossBeaten ? 'Victory!' : 'The boss escaped... this time!'}</h1>
    ${isRecord ? '<div class="record">NEW HIGH SCORE!</div>' : ''}
    <div class="stars">${[0, 1, 2].map(i => `<span class="${i < stars ? 'lit' : ''}">${ICON.star}</span>`).join('')}</div>
    <div class="rank">Rank: <b>${rank}</b></div>
    <p>${state.correct} of ${state.answered} answers correct (${accuracy}%). Best streak: ${state.bestStreak}</p>
    ${TEAM_MODE ? `<div class="leaderboard"><h3>Team standings</h3><ol>${ranking.map(t =>
        `<li><span>${esc(t.name)}</span><b>${t.score}</b></li>`).join('')}</ol></div>`
      : `<div class="final-score">Final score <b id="final">0</b></div>`}
    ${badges.length ? `<div class="badges">${badges.map(([ic, n, d]) =>
        `<div class="badge"><div class="b-icon">${ic}</div><b>${n}</b><small>${d}</small></div>`).join('')}</div>` : ''}
    <div class="leaderboard hof"><h3>Hall of Fame</h3><ol>${hof.map(h =>
        `<li class="${entries.some(e => e.name === h.name && e.score === h.score) ? 'me' : ''}"><span>${esc(h.name)} <small>${h.accuracy}% | ${esc(h.when)}</small></span><b>${h.score}</b></li>`).join('')}</ol></div>
    <div class="lesson-card"><h3>Let's talk about it</h3>
      <ol>${G.reflection_questions.map(q => `<li>${esc(q)}</li>`).join('')}</ol></div>
    ${G.sources && G.sources.length ? `<details class="sources"><summary>Sources used</summary><ul>${
      G.sources.map(s => `<li><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.title)}</a></li>`).join('')}</ul></details>` : ''}
    <button class="btn primary big" onclick="location.reload()">Play again</button>`);
  document.getElementById('progress').style.width = '100%';
  const fin = document.getElementById('final');
  if (fin) { const s = performance.now(); (function r(n) { const k = Math.min(1, (n - s) / 1500);
    fin.textContent = Math.round(state.teams[0].score * k); if (k < 1) requestAnimationFrame(r); })(s); }
  const winner = TEAM_MODE ? `${ranking[0].name} wins with ${ranking[0].score} points!` : `Your final score is ${state.teams[0].score} points.`;
  narrate(`${state.bossBeaten ? 'Victory! You defeated ' + G.boss.name + '!' : 'The boss escaped this time.'} ${winner} Your rank is ${rank}. ${isRecord ? 'That is a new high score!' : ''}`);
}

// ---------- confetti ----------
function confetti() {
  const c = document.getElementById('confetti'), x = c.getContext('2d');
  c.width = innerWidth; c.height = innerHeight;
  const bits = Array.from({length: 180}, () => ({
    x: Math.random() * c.width, y: -20 - Math.random() * c.height / 2,
    r: 4 + Math.random() * 6, vy: 2 + Math.random() * 4, vx: -2 + Math.random() * 4,
    col: `hsl(${Math.random() * 360},90%,60%)`, a: Math.random() * 6,
  }));
  let frames = 0;
  (function tick() {
    x.clearRect(0, 0, c.width, c.height);
    bits.forEach(b => { b.x += b.vx; b.y += b.vy; b.a += 0.1;
      x.fillStyle = b.col; x.fillRect(b.x, b.y, b.r, b.r * Math.abs(Math.sin(b.a)) + 2); });
    if (++frames < 260) requestAnimationFrame(tick); else x.clearRect(0, 0, c.width, c.height);
  })();
}

// Keyboard: A-D / 1-4 pick choices
document.addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT') return;
  const k = e.key.toLowerCase();
  const idx = 'abcd'.includes(k) && k.length === 1 ? 'abcd'.indexOf(k) : '1234'.indexOf(e.key);
  const btns = document.querySelectorAll('.choice:not(:disabled)');
  if (idx >= 0 && btns[idx]) btns[idx].click();
});

start();
