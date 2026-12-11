// MathLaro - game player
const G = JSON.parse(document.getElementById('game-data').textContent);
const GAME_ID = window.GAME_ID || location.pathname.split('/').pop();
const LOCAL_SCORES = !!window.LOCAL_SCORES; // Streamlit: keep the Hall of Fame in this browser
const stage = document.getElementById('stage');
const TEAM_MODE = !window.PLAYER_NAME && (G.play_mode || '').startsWith('Teams'); // logged-in students always play solo
let RUN_ID = Math.random().toString(36).slice(2) + Date.now().toString(36); // one play-through
// Self-paced: story, lessons and review have no clock. Each question has its own time limit
// (30 to 360 seconds, set by difficulty). Running out of time counts as a first miss: the guide
// re-teaches and the student tries again with no clock.
const MIN_TIME = 30, MAX_TIME = 360;

const state = {
  teams: [], turn: 0, streak: 0, bestStreak: 0,
  correct: 0, answered: 0, hintsUsed: 0, levelPerfect: [],
  matchDone: false, bossBeaten: false, step: 0, totalSteps: 0, sound: true,
  log: [],  // every answered question, for the teacher's dashboard
};
function logAnswer(q, opts, isRight, tries, secs, hintUsed, firstWrong, game) {
  const cut = (v, n) => String(v ?? '').slice(0, n);
  state.log.push({chapter: opts.levelIndex ?? null, boss: !!opts.boss, retry: !!q.retry, skill: cut(q.skill, 120),
    question: cut(q.question, 300), answer: cut(q.answer, 120), type: q.type || '', game: game || 'quest',
    first_try: !!isRight && tries === 1, correct: !!isRight, tries, hint: !!hintUsed, secs: Math.round(secs),
    wrong: cut(firstWrong, 120), quiz: opts.quiz || '', quiz_try: opts.quizTry || 0});
}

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
// Numbers: accept 0.75, 3/4, 1 1/2, -2, 1,000, 25% for the same value.
function toNum(v) {
  let s = String(v ?? '').replace(/\\\(|\\\)/g, '').replace(/\\d?frac\{([^}]*)\}\{([^}]*)\}/g, '$1/$2')
    .replace(/[\u2212\u2013]/g, '-').replace(/,/g, '').replace(/\s+/g, ' ').trim().replace(/%$/, '').trim();
  let m = s.match(/^(-?)(\d+) (\d+)\/(\d+)$/);
  if (m) return (m[1] ? -1 : 1) * (+m[2] + m[3] / m[4]);
  s = s.replace(/ /g, '');
  m = s.match(/^(-?\d*\.?\d+)\/(-?\d*\.?\d+)$/);
  if (m) return +m[2] === 0 ? NaN : m[1] / m[2];
  return /^-?(\d+\.?\d*|\.\d+)$/.test(s) ? +s : NaN;
}
function numMatches(given, answer) {
  const g = toNum(given), a = toNum(answer);
  if (Number.isNaN(g) || Number.isNaN(a)) return blankMatches(given, answer);
  return Math.abs(g - a) <= (Number.isInteger(a) ? 1e-9 : Math.max(0.005, Math.abs(a) * 1e-6));
}
const team = () => state.teams[state.turn];

// ---------- math display: \( ... \) and \[ ... \] become real formulas (KaTeX) ----------
const MATH_RE = /\\\(([\s\S]+?)\\\)|\\\[([\s\S]+?)\\\]/g;
function plainMath(t) { // used only if the formula library could not load
  return t.replace(/\\d?frac\{([^}]*)\}\{([^}]*)\}/g, '($1)/($2)').replace(/\\times/g, '\u00d7').replace(/\\div/g, '\u00f7')
    .replace(/\\cdot/g, '\u00b7').replace(/\\sqrt\{([^}]*)\}/g, '\u221a($1)').replace(/\\leq?/g, '\u2264').replace(/\\geq?/g, '\u2265')
    .replace(/\\neq/g, '\u2260').replace(/\\pi/g, '\u03c0').replace(/\^2/g, '\u00b2').replace(/\^3/g, '\u00b3')
    .replace(/\\%/g, '%').replace(/\\[a-z]+/gi, '').replace(/[{}]/g, '');
}
// Words inside a formula: KaTeX drops the spaces and slants the letters ("Multiplyeveryterm..."),
// so runs of real words become \text{...} with their spaces kept.
function fixWords(tex) {
  if (/\\(text|mathrm|operatorname|textbf)\b/.test(tex)) return tex;
  return tex.replace(/(?<![\\A-Za-z])[A-Za-z]{3,}(?:\s+[A-Za-z]+)*(?![A-Za-z])/g, w => `\\text{${w}}`);
}
// A "formula" that is only words is shown as normal text, not as math.
const isWordsOnly = f => !/[\\=+\-*\/^_<>\u00d7\u00f7\d]/.test(f) && /[A-Za-z]{3,}\s+[A-Za-z]/.test(f);
function formulaBox(f) {
  if (!f) return '';
  return isWordsOnly(f) ? `<div class="formula formula-text">${esc(f)}</div>` : `<div class="formula">${esc('\\[' + f + '\\]')}</div>`;
}
// Chapter titles sometimes repeat "Chapter 1:"; the game adds the number itself.
const chTitle = C => String(C.title || '').replace(/^\s*chapter\s*\d+\s*[:.\-\u2013]\s*/i, '');
function mathify(root) {
  if (!root) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {acceptNode: n =>
    /\\[(\[]/.test(n.nodeValue) && !n.parentElement.closest('.katex, script, style, textarea')
      ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT});
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const n of nodes) {
    const t = n.nodeValue, frag = document.createDocumentFragment();
    let last = 0;
    t.replace(MATH_RE, (m, inline, display, i) => {
      frag.append(t.slice(last, i));
      const span = document.createElement('span');
      const tex = fixWords(inline ?? display);
      if (window.katex) {
        try { katex.render(display != null ? tex : '\\displaystyle ' + tex, span, {throwOnError: false, displayMode: display != null}); }
        catch (_) { span.textContent = plainMath(tex); }
      } else span.textContent = plainMath(tex);
      frag.append(span);
      last = i + m.length;
    });
    frag.append(t.slice(last));
    n.replaceWith(frag);
  }
}
let mathQueued = false;
new MutationObserver(() => {
  if (mathQueued || !(window.katex || mathGaveUp)) return;
  mathQueued = true;
  requestAnimationFrame(() => { mathQueued = false; mathify(document.body); });
}).observe(document.body, {childList: true, subtree: true, characterData: true});
let mathGaveUp = false;
function mathReady() { mathGaveUp = !window.katex; mathify(document.body); }
if (document.readyState === 'complete') setTimeout(mathReady, 300); else window.addEventListener('load', mathReady);

// ---------- narrator (most human-sounding voice on this device) ----------
const Narrator = {
  on: false, voice: null, // voice removed: the game is silent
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

// ---------- focus mode: full screen while playing ----------
// Starts when the student begins (or continues) the game. Esc or "Exit full screen" leaves it.
// If the browser will not go full screen (some phones, some embeds), the page may offer a
// fallback (window.FOCUS_FALLBACK) that fills the browser window instead.
const Focus = {
  on: false, native: false,
  enter() {
    if (this.on) return;
    const el = document.documentElement;
    const req = el.requestFullscreen || el.webkitRequestFullscreen;
    const fallback = () => { if (window.FOCUS_FALLBACK && window.FOCUS_FALLBACK(true)) this.set(true, false); };
    if (!req) return fallback();
    try {
      let settled = false;
      const ok = () => { if (!settled) { settled = true; this.set(true, true); } };
      const no = () => { if (!settled) { settled = true; fallback(); } };
      const p = req.call(el, {navigationUI: 'hide'});
      if (p && p.then) p.then(ok, no);
      // some browsers never answer: if full screen has not started soon, use the fallback
      setTimeout(() => (document.fullscreenElement || document.webkitFullscreenElement) ? ok() : no(), 900);
    } catch (e) { fallback(); }
  },
  exit() {
    if (!this.on) return;
    if (this.native) {
      const ex = document.exitFullscreen || document.webkitExitFullscreen;
      if (document.fullscreenElement || document.webkitFullscreenElement) { try { ex.call(document); } catch (e) { /* already out */ } }
    } else if (window.FOCUS_FALLBACK) window.FOCUS_FALLBACK(false);
    this.set(false, false);
  },
  set(on, native) {
    this.on = on; this.native = native;
    document.documentElement.classList.toggle('focus-mode', on);
    if (window.FOCUS_HOOK) window.FOCUS_HOOK(on, native);
    const b = byId('fsbtn');
    if (b) { b.textContent = on ? 'Exit full screen' : 'Full screen'; b.classList.toggle('on', on); }
  },
};
['fullscreenchange', 'webkitfullscreenchange'].forEach(ev => document.addEventListener(ev, () => {
  if (Focus.on && Focus.native && !(document.fullscreenElement || document.webkitFullscreenElement)) Focus.set(false, false);  // Esc
}));
document.addEventListener('keydown', e => { if (e.key === 'Escape' && Focus.on && !Focus.native) Focus.exit(); });
(() => {
  const b = Object.assign(document.createElement('button'), {id: 'fsbtn', className: 'toggle fs-toggle', textContent: 'Full screen',
    title: 'Full screen hides everything else. Press Esc to leave.'});
  b.onclick = () => (Focus.on ? Focus.exit() : Focus.enter());
  document.getElementById('mute').before(b);
})();
(document.getElementById('voice') || {}).onclick = e => {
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
  ).join('') + (typeof journal !== 'undefined' && journal.length ? `<span class="pill">Journal ${journal.length}</span>` : '')
    + (state.streak >= 2 ? `<span class="pill streak">${ICON.flame} Streak ${state.streak}</span>` : '');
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
  document.querySelectorAll(`.banner.${cls || 'plain'}`).forEach(x => x.remove());
  const b = document.createElement('div');
  b.className = `banner ${cls || 'plain'}`; b.textContent = text;
  document.body.appendChild(b);
  setTimeout(() => b.remove(), cls === 'journal' ? 2000 : 1400);
}
function advance() {
  state.step++;
  document.getElementById('progress').style.width = Math.min(100, 100 * state.step / state.totalSteps) + '%';
}
function screen(html, cls = '') {
  if (typeof stopActiveGame === 'function') stopActiveGame();
  clearInterval(clockId);
  stage.innerHTML = `<div class="panel pop ${cls}">${html}
</div>`;
  (stage.querySelector('.replay') || {}).onclick = () => Narrator.on && Narrator.say(lastLine.text, lastLine.opts);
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

// ---------- story data ----------
// Older saved games used "levels" (lesson card + questions). Turn them into story chapters.
function toChapters(game) {
  if (game.chapters) return game.chapters;
  return (game.levels || []).map(l => ({
    title: l.name, objective: l.objective, image: l.lesson_card.image,
    beats: [
      ...l.lesson_card.key_points.map((p, i) => ({kind: 'lesson', speaker: 'Guide', text: p,
        key_term: i === 0 ? l.lesson_card.heading : '', example: i === l.lesson_card.key_points.length - 1 ? l.lesson_card.fun_fact : ''})),
      ...l.challenges.map(c => ({kind: 'question', speaker: 'Narrator', text: '', question_type: c.type, ...c, success_text: ''})),
    ],
    recap: l.lesson_card.key_points.slice(0, 3),
  }));
}
const CHAPTERS = toChapters(G);
const GAME_TYPES = {
  story_quest: ['Story quest', 'Learn from your guide, then solve problems to move the story forward.'],
  platform_run: ['Platform run', 'Learn first, then run, jump and hit the block with the right answer.'],
  meteor_blaster: ['Meteor blaster', 'Learn first, then zap the falling meteor with the right answer.'],
};
const GUIDE = G.guide || {name: 'Your guide', role: 'a friendly teacher', greeting: ''};
const journal = []; // key terms the hero has learned

// ---------- save and continue (after each chapter) ----------
// In the class app the save goes to the student's account (window.SAVE_PROGRESS / window.RESUME);
// elsewhere (offline file, local version) it is kept on this device.
const SAVE_KEY = `mathlaro:${window.GAME_ID || G.title}:${window.PLAYER_NAME || ''}`;
function snapshot(nextChapter) {
  return {v: 1, chapter: nextChapter, chapters: CHAPTERS.length, run: RUN_ID, saved: Date.now(),
    teams: state.teams, streak: state.streak, bestStreak: state.bestStreak, correct: state.correct,
    answered: state.answered, hintsUsed: state.hintsUsed, levelPerfect: state.levelPerfect, step: state.step,
    log: state.log, quizzes: state.quizzes, journal: [...journal]};
}
function saveProgress(data) {
  if (window.SAVE_PROGRESS) return window.SAVE_PROGRESS(data);
  try { data ? localStorage.setItem(SAVE_KEY, JSON.stringify(data)) : localStorage.removeItem(SAVE_KEY); } catch (e) { /* storage blocked */ }
}
function loadProgress() {
  let d = window.SAVE_PROGRESS ? window.RESUME : null;
  if (!window.SAVE_PROGRESS) { try { d = JSON.parse(localStorage.getItem(SAVE_KEY) || 'null'); } catch (e) { d = null; } }
  return d && d.v === 1 && d.chapters === CHAPTERS.length && d.chapter > 0 && d.chapter <= CHAPTERS.length ? d : null;
}
function restore(d) {
  RUN_ID = d.run || RUN_ID;
  Object.assign(state, {teams: d.teams, streak: d.streak || 0, bestStreak: d.bestStreak || 0, correct: d.correct || 0,
    answered: d.answered || 0, hintsUsed: d.hintsUsed || 0, levelPerfect: d.levelPerfect || [], step: d.step || 0,
    log: d.log || [], quizzes: d.quizzes || []});
  journal.splice(0, journal.length, ...(d.journal || []));
  renderScores();
}

const voiceFor = speaker => speaker === GUIDE.name ? {pitch: 1.12, rate: 0.98} : {pitch: 1.0, rate: 0.94};
function avatar(speaker) {
  const isGuide = speaker === GUIDE.name;
  const initials = String(speaker || 'N').split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
  return `<div class="speaker ${isGuide ? 'guide' : 'narrator'}"><span class="avatar">${esc(initials)}</span>
    <span><b>${esc(speaker || 'Narrator')}</b>${isGuide ? `<small>${esc(GUIDE.role)}</small>` : ''}</span></div>`;
}
function toQuestion(b) {
  return {type: b.question_type || b.type, question: b.question, choices: b.choices || [], answer: b.answer,
    hint: b.hint, explanation: b.explanation, success_text: b.success_text || '', setup: b.text, speaker: b.speaker,
    line_min: b.line_min, line_max: b.line_max, line_step: b.line_step, time_limit: b.time_limit};
}

// ---------- flow ----------
function start() {
  const saved = loadProgress();
  const beats = CHAPTERS.reduce((n, c) => n + c.beats.length, 0);
  const quizQs = CHAPTERS.reduce((n, c) => n + (c.quiz || []).length, 0) + (G.final_quiz || []).length;
  state.totalSteps = beats + CHAPTERS.length + 1 + G.boss.challenges.length + quizQs;
  const teamInputs = TEAM_MODE
    ? `<div class="teams-setup"><h3>Name your teams</h3>${Array.from({length: G.num_teams || 2}, (_, i) =>
        `<input class="team-name" value="Team ${i + 1}" maxlength="20">`).join('')}</div>`
    : `<div class="teams-setup"><h3>Enter your name, hero</h3><input class="team-name" value="${esc(window.PLAYER_NAME || '')}" placeholder="Your name" maxlength="20" ${window.PLAYER_NAME ? 'readonly' : ''}></div>`;
  screen(`
    <div class="hero">${photo(G.image, 'cover')}
      <div class="hero-text"><div class="kicker">A ${esc(G.subject)} story for ${esc(G.grade_level)}</div>
      <h1>${esc(G.title)}</h1><p class="tagline">${esc(G.tagline)}</p></div></div>
    <div class="storybook"><p>${esc(G.story_intro)}</p></div>
    ${G.guide ? `<div class="meet-guide">${avatar(GUIDE.name)}<p>"${esc(GUIDE.greeting)}"</p></div>` : ''}
    <div class="objectives"><h3>On this adventure you will learn to</h3>
      <ul>${G.learning_objectives.map(o => `<li>${esc(o)}</li>`).join('')}</ul></div>
    <div class="rules"><span>${ICON.star} Learn, then prove it</span><span>${ICON.bolt} Fast answers earn bonus points</span>
      <span>${ICON.flame} Streak combos</span><span>${ICON.check} Missed it? Your guide re-teaches and you try again</span></div>
    ${saved ? `<div class="resume-box"><h3>Welcome back${saved.teams?.[0] && !TEAM_MODE ? ', ' + esc(saved.teams[0].name) : ''}!</h3>
      <p>You finished Chapter ${saved.chapter} of ${CHAPTERS.length}${saved.teams?.[0] ? ` with <b>${saved.teams[0].score}</b> points` : ''}.
      Your progress is saved.</p>
      <button class="btn primary big" id="resume">${saved.chapter < CHAPTERS.length ? `Continue from Chapter ${saved.chapter + 1}` : 'Continue to the field journal'}</button>
      <button class="btn ghost small" id="restart">Start over from the beginning</button></div>` : teamInputs}
    <div id="hof-preview"></div>
    ${saved ? '' : '<button class="btn primary big" id="go">Begin the story</button>'}
    <p class="muted fs-note">The game opens in full screen so nothing distracts you. Press <b>Esc</b> or <b>Exit full screen</b> (top right) to leave.</p>`, 'title-screen');
  loadHallOfFame().then(list => {
    if (list.length) document.getElementById('hof-preview').innerHTML =
      `<p class="muted">Score to beat: <b>${list[0].score}</b> by ${esc(list[0].name)}</p>`;
  });
  lastLine = {text: `${G.title}. ${G.story_intro} ${G.guide ? GUIDE.name + ' says: ' + GUIDE.greeting : ''}`, opts: {}};
  if (saved) {
    document.getElementById('resume').onclick = () => { sfx.click(); Focus.enter(); restore(saved); showChapter(saved.chapter); };
    document.getElementById('restart').onclick = () => { saveProgress(null); start(); };
    return;
  }
  document.getElementById('go').onclick = () => {
    Focus.enter();
    state.teams = [...document.querySelectorAll('.team-name')].map((i, n) =>
      ({name: i.value.trim() || (TEAM_MODE ? `Team ${n + 1}` : 'Hero'), score: 0}));
    sfx.click();
    showChapter(0);
  };
}

function showChapter(ci) {
  if (ci >= CHAPTERS.length) return showMatching();
  const C = CHAPTERS[ci];
  state.levelPerfect[ci] = true;
  screen(`
    <div class="chapter-card">
      ${photo(C.image, 'chapter-photo')}
      <div class="level-tag">Chapter ${ci + 1} of ${CHAPTERS.length}</div>
      <h2 class="level-name">${esc(chTitle(C))}</h2>
      <p class="muted">In this chapter: ${esc(C.objective)}</p>
      ${GAME_TYPES[C.game_type] ? `<div class="game-type"><b>${GAME_TYPES[C.game_type][0]}</b> ${GAME_TYPES[C.game_type][1]}</div>` : ''}
    </div>
    <button class="btn primary big" id="read">Start the chapter</button>`);
  narrate(`${ci === 0 ? G.story_intro + ' ' : ''}Chapter ${ci + 1}. ${chTitle(C)}.`);
  document.getElementById('read').onclick = () => { sfx.click(); Narrator.stop(); playBeat(ci, 0); };
}

function playBeat(ci, bi) {
  const C = CHAPTERS[ci];
  if (bi >= C.beats.length) return (C.quiz && C.quiz.length) ? quizIntro(ci, 1) : chapterComplete(ci);
  const b = C.beats[bi];
  const next = () => { Narrator.stop(); playBeat(ci, bi + 1); };
  const header = `<div class="beat-top"><span class="level-tag">Chapter ${ci + 1}: ${esc(chTitle(C))}</span>
    <span class="beat-dots">${C.beats.map((_, i) => `<i class="${i < bi ? 'done' : i === bi ? 'now' : ''}"></i>`).join('')}</span></div>`;

  if (b.kind === 'question') {
    advance();
    const q = toQuestion(b), o = {label: `Chapter ${ci + 1}`, levelIndex: ci, teach: true, header, seed: ci * 31 + bi + 3};
    const taught = C.beats.slice(0, bi).filter(x => x.kind === 'lesson' && x.key_term);
    q.skill = taught.length ? taught[taught.length - 1].key_term : chTitle(C);
    const hasChoices = ['multiple_choice', 'true_false'].includes(q.type) && q.choices.length >= 2;
    if (C.game_type === 'platform_run' && hasChoices) return platformQuestion(q, o, next);
    if (C.game_type === 'meteor_blaster' && hasChoices) return meteorQuestion(q, o, next);
    return askOne(q, o, next);
  }
  advance();
  if (b.kind === 'lesson') {
    const isNew = b.key_term && !journal.some(j => j.term === b.key_term);
    if (isNew) journal.push({term: b.key_term, text: b.text});
    screen(`${header}
      ${avatar(b.speaker || GUIDE.name)}
      <div class="lesson-beat pop">
        ${b.key_term ? `<div class="new-idea">New idea: <b>${esc(b.key_term)}</b></div>` : ''}
        <p class="beat-text">${esc(b.text)}</p>
        ${formulaBox(b.formula)}
        ${b.example ? `<div class="example"><b>In real life:</b> ${esc(b.example)}</div>` : ''}
        ${b.simpler ? `<button class="btn ghost small" id="simpler">Explain it more simply</button><div class="simpler" id="simpler-text" hidden>${esc(b.simpler)}</div>` : ''}
        ${b.steps && b.steps.length ? `<div class="worked"><b>Worked example</b><ol>${b.steps.map(x => `<li>${esc(x)}</li>`).join('')}</ol></div>` : ''}
      </div>
      <button class="btn primary big" id="cont">Got it</button>`, 'lesson-screen');
    if (isNew) renderScores();
    narrate(`${b.key_term ? b.key_term + '. ' : ''}${b.text} ${b.example ? 'For example, ' + b.example : ''}`, voiceFor(b.speaker || GUIDE.name));
  } else {
    screen(`${header}
      ${avatar(b.speaker || 'Narrator')}
      <div class="storybook pop"><p>${esc(b.text)}</p></div>
      <button class="btn primary big" id="cont">Continue</button>`, 'story-screen');
    narrate(b.text, voiceFor(b.speaker || 'Narrator'));
  }
  const simp = document.getElementById('simpler');
  if (simp) simp.onclick = () => { document.getElementById('simpler-text').hidden = false; simp.remove(); sfx.click(); };
  const btn = document.getElementById('cont');
  btn.focus();
  btn.onclick = () => { sfx.click(); next(); };
}


// ---------- quizzes (learning module) ----------
// Chapter quiz after the lessons and a final quiz before the boss. No hints, no re-teaching.
// Below the pass mark: review the chapter's lessons, then retake (questions and choices reshuffled).
const MODULE = Object.assign({pass_mark: 75, must_pass: true}, G.module || {});
state.quizzes = [];  // {kind, chapter, attempt, correct, total, pct, passed}

function quizIntro(ci, attempt) {
  const final = ci === null, C = final ? null : CHAPTERS[ci];
  const list = final ? G.final_quiz : C.quiz;
  const mins = Math.round(list.reduce((n, q) => n + timeFor(q), 0) / 60);
  screen(`
    <div class="quiz-card">
      <div class="level-tag">${final ? 'Final quiz' : `Chapter ${ci + 1} quiz`}${attempt > 1 ? ` (try ${attempt})` : ''}</div>
      <h2>${final ? 'Show what you learned in the whole lesson' : `Quiz: ${esc(chTitle(C))}`}</h2>
      <ul class="quiz-rules">
        <li><b>${list.length} questions</b>${final ? ' from every chapter' : ' about this chapter'}</li>
        <li>Passing score: <b>${MODULE.pass_mark}%</b> (${Math.ceil(list.length * MODULE.pass_mark / 100)} of ${list.length} right)</li>
        <li>No hints and no re-teaching during the quiz. Each question has its own clock.</li>
        <li>You will see the right answer after each question.</li>
      </ul>
      <p class="muted">About ${Math.max(1, mins)} minute${mins === 1 ? '' : 's'} if you use all the time. Take a breath. You can do this!</p>
    </div>
    <button class="btn primary big" id="startquiz">Start the quiz</button>`, 'quiz-screen');
  narrate(`${final ? 'Final quiz.' : `Chapter ${ci + 1} quiz.`} ${list.length} questions. You need ${MODULE.pass_mark} percent to pass.`);
  byId('startquiz').onclick = () => {
    sfx.click();
    const qs = (attempt > 1 ? shuffle(list) : list).map(q => ({...q,
      skill: q.skill || (final ? 'Final quiz' : chTitle(C))}));
    const run = {correct: 0};
    const ask = i => {
      if (i >= qs.length) return quizResult(ci, attempt, run.correct, qs.length);
      if (attempt === 1) advance();
      askOne(qs[i], {label: final ? 'Final quiz' : `Chapter ${ci + 1} quiz`, quiz: final ? 'final' : 'chapter',
                     quizTry: attempt, levelIndex: final ? undefined : ci, num: i + 1, of: qs.length},
             ok => { if (ok) run.correct++; ask(i + 1); });
    };
    ask(0);
  };
}

function quizResult(ci, attempt, correct, total) {
  const final = ci === null;
  const pct = Math.round(100 * correct / total), passed = pct >= MODULE.pass_mark;
  state.quizzes.push({kind: final ? 'final' : 'chapter', chapter: final ? null : ci, attempt, correct, total, pct, passed});
  if (passed) { sfx.win(); state.teams.forEach((_, i) => addPoints(i, pct === 100 ? 300 : 150, pct === 100 ? 'Perfect quiz!' : 'Quiz passed')); }
  const canSkip = final || !MODULE.must_pass;
  screen(`
    <div class="medal ${passed ? 'gold' : ''}">${passed ? ICON.star : ICON.check}</div>
    <h2>${final ? 'Final quiz' : `Chapter ${ci + 1} quiz`}: ${correct} of ${total} (${pct}%)</h2>
    <div class="quiz-meter"><div style="width:${pct}%"></div><span style="left:${MODULE.pass_mark}%"></span></div>
    ${passed
      ? `<p class="big-line">You passed! ${pct === 100 ? 'A perfect score!' : 'Great work.'}</p>`
      : `<div class="feedback teach">${avatar(GUIDE.name)}<p><b>Almost there!</b> You need ${MODULE.pass_mark}% to pass.
          ${final ? 'Look back at the lessons you found hard. Your teacher can help too.' : "Let's look at the lessons again, then try the quiz one more time."}</p></div>`}
    <div class="quiz-actions">
      ${passed ? `<button class="btn primary big" id="qnext">${final ? 'Face the final boss' : 'Continue'}</button>`
        : `${final ? '' : '<button class="btn primary big" id="qreview">Review the lessons and try again</button>'}
           ${canSkip ? `<button class="btn ${final ? 'primary big' : 'ghost'}" id="qnext">${final ? 'Face the final boss' : 'Continue anyway'}</button>` : ''}`}
    </div>`, 'quiz-screen');
  narrate(passed ? `You passed with ${pct} percent!` : `You got ${pct} percent. You need ${MODULE.pass_mark} percent. Let's review and try again.`);
  const go = () => { Narrator.stop(); final ? showBossIntro() : chapterComplete(ci); };
  if (byId('qnext')) byId('qnext').onclick = go;
  if (byId('qreview')) byId('qreview').onclick = () => reviewChapter(ci, attempt + 1);
}

// All of a chapter's lessons on one page, then the quiz again.
function reviewChapter(ci, attempt) {
  const C = CHAPTERS[ci];
  const lessons = C.beats.filter(b => b.kind === 'lesson');
  const missed = state.log.filter(a => a.quiz === 'chapter' && a.chapter === ci && a.quiz_try === attempt - 1 && !a.correct)
    .map(a => a.skill);
  screen(`
    <div class="level-tag">Chapter ${ci + 1} review</div>
    <h2>Let's look at the lessons again</h2>
    ${avatar(GUIDE.name)}<p class="muted">Read each idea slowly. Open "Explain it more simply" if it helps.
      ${missed.length ? `Pay extra attention to: <b>${esc([...new Set(missed)].join(', '))}</b>.` : ''}</p>
    ${lessons.map((b, i) => `<div class="lesson-beat review-card ${missed.includes(b.key_term) ? 'focus' : ''}">
        ${b.key_term ? `<div class="new-idea"><b>${esc(b.key_term)}</b></div>` : ''}
        <p class="beat-text">${esc(b.text)}</p>
        ${formulaBox(b.formula)}
        ${b.example ? `<div class="example"><b>In real life:</b> ${esc(b.example)}</div>` : ''}
        ${b.simpler ? `<button class="btn ghost small simpler-btn" data-i="${i}">Explain it more simply</button><div class="simpler" id="simpler-${i}" hidden>${esc(b.simpler)}</div>` : ''}
        ${b.steps && b.steps.length ? `<div class="worked"><b>Worked example</b><ol>${b.steps.map(x => `<li>${esc(x)}</li>`).join('')}</ol></div>` : ''}
      </div>`).join('')}
    <div class="recap"><h3>Remember</h3><ul>${C.recap.map(r => `<li>${esc(r)}</li>`).join('')}</ul></div>
    <button class="btn primary big" id="retake">I'm ready: retake the quiz</button>`, 'lesson-screen');
  stage.querySelectorAll('.simpler-btn').forEach(b => b.onclick = () => { byId('simpler-' + b.dataset.i).hidden = false; b.remove(); });
  byId('retake').onclick = () => quizIntro(ci, attempt);
}

function afterJournal() {
  if (G.final_quiz && G.final_quiz.length) return quizIntro(null, 1);
  showBossIntro();
}

function chapterComplete(ci) {
  const C = CHAPTERS[ci];
  const perfect = state.levelPerfect[ci];
  if (perfect) { sfx.win(); state.teams.forEach((_, i) => addPoints(i, 200, 'Perfect chapter')); }
  saveProgress(snapshot(ci + 1));
  screen(`
    <div class="medal ${perfect ? 'gold' : ''}">${perfect ? ICON.star : ICON.check}</div>
    <h2>Chapter ${ci + 1} complete!</h2>
    ${perfect ? '<p class="big-line">Every answer right on the first try. Bonus 200 points!</p>' : ''}
    <div class="recap"><h3>What you learned</h3><ul>${C.recap.map(r => `<li>${esc(r)}</li>`).join('')}</ul></div>
    <p class="muted saved-note">${ICON.check} Progress saved. You can stop here and continue later.</p>
    <button class="btn primary big" id="nxt">${ci + 1 < CHAPTERS.length ? 'Next chapter' : 'Open your field journal'}</button>`);
  narrate(`Chapter ${ci + 1} complete! ${perfect ? 'Perfect chapter, 200 bonus points. ' : ''}Here is what you learned. ${C.recap.join(' ')}`);
  document.getElementById('nxt').onclick = () => { Narrator.stop(); showChapter(ci + 1); };
}

// ---------- question clock ----------
function timeFor(q) {
  const set = Number(q.time_limit);
  if (set >= MIN_TIME && set <= MAX_TIME) return Math.round(set);
  // Older games have no time_limit: estimate from the kind of question and how much there is to read.
  const base = {true_false: 30, multiple_choice: 45, number_line: 60, fill_blank: 60, number: 90}[q.type] || 60;
  const words = String((q.setup || '') + ' ' + q.question).replace(/\\\(.*?\\\)/g, ' x ').split(/\s+/).filter(Boolean).length;
  const steps = (String(q.question).match(/\\frac|[+\-×÷*/=]/g) || []).length;
  const est = base + Math.max(0, words - 15) * 2 + steps * 8;
  return Math.max(MIN_TIME, Math.min(MAX_TIME, Math.round(est / 15) * 15));
}
const clockHTML = limit => `<div class="timewrap" id="timewrap"><div class="timebar"><div id="timebar"></div></div>
  <span class="timeleft" id="timeleft" title="Time for this question">${fmtTime(limit)}</span></div>`;
function fmtTime(s) { s = Math.ceil(s); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }
let clockId;
function startClock(limit, onTimeUp) {
  clearInterval(clockId);
  const t0 = Date.now();
  let lastSec = limit;
  clockId = setInterval(() => {
    const left = Math.max(0, limit - (Date.now() - t0) / 1000);
    const bar = byId('timebar'), txt = byId('timeleft');
    if (!bar) return clearInterval(clockId);
    bar.style.width = (100 * left / limit) + '%';
    bar.classList.toggle('low', left <= Math.max(5, limit * 0.15));
    txt.textContent = fmtTime(left);
    if (left <= 5 && Math.ceil(left) < lastSec) { lastSec = Math.ceil(left); if (left > 0) sfx.tick(); }
    if (!left) { clearInterval(clockId); onTimeUp(); }
  }, 200);
}
function stopClock(note) {
  clearInterval(clockId);
  const w = byId('timewrap');
  if (w) { w.classList.add('stopped'); if (note) byId('timeleft').textContent = note; }
}

// ---------- one question (chapters teach and retry; the boss uses rematches) ----------
function askOne(q, opts, onDone) {
  const t0 = Date.now();
  let hintUsed = false, tries = 0, locked = false, firstWrong = '', timedOut = false;
  const limit = timeFor(q);
  const letters = 'ABCD';
  const shown = q.type === 'true_false' ? q.choices : shuffle(q.choices);

  const answerUI = q.type === 'number_line' ? numberLineUI(q)
    : q.type === 'number'
    ? `<form id="fill" class="fill"><input id="blank" inputmode="decimal" placeholder="Type a number, like 12, 0.5 or 3/4" autocomplete="off"><button class="btn primary">Check</button></form>`
    : q.type === 'fill_blank'
    ? `<form id="fill" class="fill"><input id="blank" placeholder="Type your answer" autocomplete="off"><button class="btn primary">Check</button></form>`
    : `<div class="choices ${q.type === 'true_false' ? 'tf' : ''}">${
        shown.map((c, i) => `<button class="choice" data-c="${esc(c)}">${q.type === 'true_false' ? '' : `<span class="key">${letters[i]}</span>`}${esc(c)}</button>`).join('')
      }</div>`;

  screen(`
    ${opts.boss ? bossHeader() : opts.header || ''}
    ${q.setup ? `${avatar(q.speaker || 'Narrator')}<div class="storybook small"><p>${esc(q.setup)}</p></div>` : ''}
    <div class="q-top">
      <span class="level-tag">${esc(opts.label)}${opts.boss || opts.quiz ? `: question ${opts.num} of ${opts.of}` : ': check your understanding'}${q.retry ? ' (rematch)' : ''}</span>
      ${TEAM_MODE ? `<span class="turn-tag">${esc(team().name)}'s turn</span>` : ''}
    </div>
    ${clockHTML(limit)}
    <h2 class="question">${esc(q.question).replace(/_{3,}/g, '<span class="blank">______</span>')}</h2>
    ${answerUI}
    ${opts.quiz ? '' : '<div class="q-actions"><button class="btn ghost small" id="hint">Hint (half points)</button></div>'}
    <div id="feedback"></div>`, opts.boss ? 'boss-fight' : 'question-screen');

  const spokenChoices = q.type === 'multiple_choice' ? ' ' + shown.map((c, i) => `${letters[i]}. ${c}.`).join(' ') : q.type === 'true_false' ? ' True or false?' : '';
  narrate((q.setup ? q.setup + ' ' : '') + (TEAM_MODE ? `${team().name}, this one is yours. ` : '') + q.question + spokenChoices, opts.boss ? {rate: 0.95} : {});

  startClock(limit, () => { if (!locked && tries === 0) { timedOut = true; finish(false, ''); } });

  const hintBtn = document.getElementById('hint');
  function showHint() {
    hintUsed = true; state.hintsUsed++;
    document.getElementById('hint')?.replaceWith(Object.assign(document.createElement('div'),
      {className: 'hint', innerHTML: `<b>Hint:</b> ${esc(q.hint)}`}));
  }
  if (hintBtn) hintBtn.onclick = () => { showHint(); narrate(`Hint. ${q.hint}`); };

  function finish(isRight, picked) {
    if (locked) return;
    tries++;
    const who = state.turn;
    const canRetry = opts.teach && !isRight && tries === 1;
    if (!isRight && tries === 1) firstWrong = timedOut ? '(time ran out)' : (picked ?? document.getElementById('blank')?.value ?? '');
    stopClock(canRetry ? 'No rush now' : '');
    const fb = document.getElementById('feedback');

    if (canRetry) {
      // The guide re-teaches, then the student tries again for half points.
      state.streak = 0; sfx.wrong();
      if (opts.levelIndex !== undefined) state.levelPerfect[opts.levelIndex] = false;
      document.querySelector('.panel').classList.add('shake');
      setTimeout(() => document.querySelector('.panel')?.classList.remove('shake'), 400);
      document.querySelectorAll('.choice').forEach(b => { if (b.dataset.c === picked) { b.classList.add('wrong'); b.disabled = true; } });
      const blank = document.getElementById('blank');
      if (blank) { blank.classList.add('wrong'); blank.select(); }
      document.getElementById('nlmark')?.classList.add('wrong');
      if (!hintUsed) showHint();
      fb.innerHTML = `<div class="feedback teach pop">${avatar(GUIDE.name)}
        <p><b>${timedOut ? "Time's up! Let's figure it out together." : "Not quite, but let's figure it out together."}</b> ${esc(q.explanation)}</p>
        <p class="muted">Try again for half points. Take your time: there is no clock now.</p></div>`;
      narrate(`Not quite, but let's figure it out together. ${q.explanation} Try again.`, voiceFor(GUIDE.name));
      return;
    }

    locked = true;
    stopClock();
    const secs = (Date.now() - t0) / 1000;
    logAnswer(q, opts, isRight, tries, secs, hintUsed, firstWrong, 'quest');
    state.answered++;
    let gained = 0;
    if (isRight) {
      state.correct++;
      if (tries === 1) {
        state.streak++; state.bestStreak = Math.max(state.bestStreak, state.streak);
        const speed = Math.max(0, Math.round(50 * (1 - secs / limit)));
        gained = 100 + speed + Math.min(100, 25 * (state.streak - 1));
        if (hintUsed) gained = Math.round(gained / 2);
        if (opts.boss) gained *= 2;
        addPoints(who, gained, speed >= 25 ? 'Speed bonus!' : state.streak >= 3 ? `Streak x${state.streak}` : '');
        if (state.streak >= 3) setTimeout(() => { sfx.combo(); banner(state.streak >= 5 ? `UNSTOPPABLE! ${state.streak} IN A ROW` : `COMBO x${state.streak}`, 'combo'); }, 250);
      } else {
        gained = 50;
        addPoints(who, gained, 'You learned it!');
      }
      sfx.right();
    } else {
      if (state.streak >= 3) banner('Streak broken!', 'broken');
      state.streak = 0; sfx.wrong();
      if (opts.levelIndex !== undefined) state.levelPerfect[opts.levelIndex] = false;
      document.querySelector('.panel').classList.add('shake');
    }
    if (opts.onResult) opts.onResult(isRight);

    document.getElementById('hint')?.remove();
    document.querySelectorAll('.choice').forEach(b => {
      b.disabled = true;
      if (b.dataset.c === q.answer) b.classList.add('right');
      else if (b.dataset.c === picked) b.classList.add('wrong');
    });
    const blank = document.getElementById('blank');
    if (blank) { blank.disabled = true; blank.classList.remove('wrong'); blank.classList.add(isRight ? 'right' : 'wrong'); }
    if (q.type === 'number_line') {
      document.getElementById('nl').classList.add('locked');
      document.getElementById('nlcheck').disabled = true;
      document.getElementById('nlmark').classList.toggle('right', isRight);
      if (!isRight) showLineAnswer(q);
    }

    const story = isRight && q.success_text ? `<p class="story-next">${esc(q.success_text)}</p>` : '';
    fb.innerHTML = `
      <div class="feedback ${isRight ? 'good' : 'bad'} pop">
        <h3>${isRight ? `${tries === 1 ? 'Correct!' : 'You got it!'} +${gained} points` : `${timedOut && tries === 1 ? "Time's up! " : ''}The answer is: <b>${esc(q.answer)}</b>`}</h3>
        <p>${esc(q.explanation)}</p>
        ${story}
        ${!isRight && opts.boss && !q.retry ? '<p class="muted">This question will come back for a rematch.</p>' : ''}
        <button class="btn primary" id="next">Continue</button>
      </div>`;
    const praise = ['Correct!', 'Yes! Great job.', 'That is right!', 'Excellent!'][state.correct % 4];
    narrate(isRight ? `${tries === 1 ? praise : 'You got it!'} ${q.success_text || q.explanation}`
                    : `The answer is ${q.answer}. ${q.explanation}`);
    if (opts.boss) {
      document.querySelector('.boss-header').outerHTML = bossHeader(isRight ? 'hit' : 'laugh');
      if (isRight) sfx.hit();
    }
    if (TEAM_MODE) state.turn = (state.turn + 1) % state.teams.length;
    renderScores();
    const nextBtn = document.getElementById('next');
    nextBtn.focus();
    nextBtn.onclick = () => { nextBtn.disabled = true; Narrator.stop(); onDone(isRight); };
  }

  document.querySelectorAll('.choice').forEach(b =>
    b.onclick = () => finish(b.dataset.c === q.answer, b.dataset.c));
  if (q.type === 'number_line')
    wireNumberLine(q, v => finish(Math.abs(v - toNum(q.answer)) < lineSpec(q).step / 2 * 0.999, String(v)));
  const fill = document.getElementById('fill');
  if (fill) {
    document.getElementById('blank').focus();
    fill.onsubmit = e => {
      e.preventDefault();
      const v = document.getElementById('blank').value;
      if (v.trim()) finish(q.type === 'number' ? numMatches(v, q.answer) : blankMatches(v, q.answer), v);
    };
  }
}

// ---------- number line questions ----------
const byId = id => document.getElementById(id);
const fmtNum = v => String(+(+v).toFixed(4));
function lineSpec(q) {
  let min = +q.line_min, max = +q.line_max, step = +q.line_step;
  if (!(max > min)) { const a = toNum(q.answer) || 0; min = Math.floor(a) - 1; max = Math.floor(a) + 2; }
  if (!(step > 0) || (max - min) / step > 40) step = (max - min) / 10;
  return {min, max, step, n: Math.round((max - min) / step)};
}
function numberLineUI(q) {
  const L = lineSpec(q);
  const ticks = Array.from({length: L.n + 1}, (_, i) => {
    const v = L.min + i * L.step;
    const major = i === 0 || i === L.n || Number.isInteger(+v.toFixed(6));
    return `<div class="nl-tick ${major ? 'major' : ''}" style="left:${100 * i / L.n}%"><span>${major ? fmtNum(v) : ''}</span></div>`;
  }).join('');
  return `<div class="numline" id="nl">
      <div class="nl-track" id="nltrack">${ticks}<div class="nl-marker" id="nlmark" hidden></div><div class="nl-answer" id="nlans" hidden></div></div>
      <p class="muted">Click or drag on the line to place your point, then check.</p>
      <button class="btn primary" id="nlcheck" disabled>Check</button></div>`;
}
function wireNumberLine(q, onCheck) {
  const L = lineSpec(q), track = byId('nltrack'), mark = byId('nlmark'), btn = byId('nlcheck');
  let idx = null, drag = false;
  const place = e => {
    if (byId('nl').classList.contains('locked')) return;
    const r = track.getBoundingClientRect();
    idx = Math.round(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * L.n);
    mark.style.left = 100 * idx / L.n + '%';
    mark.hidden = false; mark.classList.remove('wrong'); btn.disabled = false;
  };
  track.onpointerdown = e => { drag = true; track.setPointerCapture(e.pointerId); place(e); };
  track.onpointermove = e => { if (drag) place(e); };
  track.onpointerup = () => { drag = false; };
  btn.onclick = () => { if (idx !== null) onCheck(+(L.min + idx * L.step).toFixed(6)); };
}
function showLineAnswer(q) {
  const L = lineSpec(q), a = toNum(q.answer), el = byId('nlans');
  if (!el || Number.isNaN(a)) return;
  el.style.left = 100 * (a - L.min) / (L.max - L.min) + '%';
  el.hidden = false;
}

// ---------- shared scoring for the arcade games ----------
let activeGame = null; // the running arcade game, stopped whenever the screen changes
function stopActiveGame() { if (activeGame) { activeGame.stop(); activeGame = null; } }

function firstMiss(levelIndex) {
  if (state.streak >= 3) banner('Streak broken!', 'broken');
  state.streak = 0; sfx.wrong();
  if (levelIndex !== undefined) state.levelPerfect[levelIndex] = false;
}
function award(isRight, tries, secs, limit, hintUsed, levelIndex) {
  const who = state.turn;
  state.answered++;
  let gained = 0;
  if (isRight) {
    state.correct++;
    if (tries === 1) {
      state.streak++; state.bestStreak = Math.max(state.bestStreak, state.streak);
      const speed = Math.max(0, Math.round(50 * (1 - secs / limit)));
      gained = 100 + speed + Math.min(100, 25 * (state.streak - 1));
      if (hintUsed) gained = Math.round(gained / 2);
      addPoints(who, gained, speed >= 25 ? 'Speed bonus!' : state.streak >= 3 ? `Streak x${state.streak}` : '');
      if (state.streak >= 3) setTimeout(() => { sfx.combo(); banner(state.streak >= 5 ? `UNSTOPPABLE! ${state.streak} IN A ROW` : `COMBO x${state.streak}`, 'combo'); }, 250);
    } else { gained = 50; addPoints(who, gained, 'You learned it!'); }
    sfx.right();
  } else firstMiss(levelIndex);
  if (TEAM_MODE) state.turn = (state.turn + 1) % state.teams.length;
  renderScores();
  return gained;
}
function teachHTML(q, timeUp) {
  return `<div class="feedback teach pop">${avatar(GUIDE.name)}
    <p><b>${timeUp ? "Time's up! Let's figure it out together." : "Not quite, but let's figure it out together."}</b> ${esc(q.explanation)}</p>
    <p class="muted">Try again for half points. Take your time: there is no clock now.</p></div>`;
}
function resultHTML(q, isRight, gained, tries) {
  return `<div class="feedback ${isRight ? 'good' : 'bad'} pop">
    <h3>${isRight ? `${tries === 1 ? 'Correct!' : 'You got it!'} +${gained} points` : `The answer is: <b>${esc(q.answer)}</b>`}</h3>
    <p>${esc(q.explanation)}</p>
    ${isRight && q.success_text ? `<p class="story-next">${esc(q.success_text)}</p>` : ''}
    <button class="btn primary" id="next">Continue</button></div>`;
}
function arcadeTop(q, opts, kind, how) {
  return `${opts.header || ''}
    ${q.setup ? `${avatar(q.speaker || 'Narrator')}<div class="storybook small"><p>${esc(q.setup)}</p></div>` : ''}
    <div class="q-top"><span class="level-tag">${esc(opts.label)}: ${kind}</span>
      ${TEAM_MODE ? `<span class="turn-tag">${esc(team().name)}'s turn</span>` : ''}</div>
    ${clockHTML(timeFor(q))}
    <h2 class="question">${esc(q.question)}</h2>
    <p class="muted how">${how}</p>`;
}
function arcadeHint(q, onUse) {
  byId('hint').onclick = () => {
    onUse(); state.hintsUsed++;
    byId('hint').replaceWith(Object.assign(document.createElement('div'), {className: 'hint', innerHTML: `<b>Hint:</b> ${esc(q.hint)}`}));
  };
}
function seeded(seed) { let x = (seed * 9301 + 49297) % 233280 || 1; return () => (x = (x * 9301 + 49297) % 233280) / 233280; }

// ---------- arcade game: platform run ----------
// Run, jump over gaps and blobs, then jump up and hit the block with the right answer.
function platformQuestion(q, opts, onDone) {
  const choices = q.type === 'true_false' ? [...q.choices] : shuffle(q.choices);
  screen(arcadeTop(q, opts, 'platform run',
      'Arrow keys or the buttons to run, Space or Up to jump. Grab coins, hop over the blobs, then jump up and <b>hit the block with the right answer</b>.') + `
    <div class="runner" id="runner"><canvas id="world" width="800" height="400" tabindex="0"></canvas>
      <div id="labels"></div><div class="coins" id="coinbox">Coins 0</div></div>
    <div class="pad"><button class="btn" data-k="left">Left</button><button class="btn primary" data-k="jump">Jump</button><button class="btn" data-k="right">Right</button></div>
    <div class="q-actions"><button class="btn ghost small" id="hint">Hint (half points)</button></div>
    <div id="feedback"></div>`, 'question-screen run-screen');

  const W = 800, H = 400, GY = 330, rnd = seeded(opts.seed || 7);
  const solids = [], coins = [], blobs = [];
  const coinRow = (x0, y, n) => { for (let i = 0; i < n; i++) coins.push({x: x0 + i * 34, y, got: false}); };
  solids.push({x: 0, y: GY, w: 460, h: H - GY});
  coinRow(220, GY - 60, 4);
  let x = 460;
  const runEnd = 1500 + rnd() * 400;
  while (x < runEnd) {
    const r = rnd();
    if (r < 0.4) { // a gap to jump
      const gap = 70 + rnd() * 45, len = 240 + rnd() * 180;
      coinRow(x + gap / 2 - 34, GY - 110, 3);
      solids.push({x: x + gap, y: GY, w: len, h: H - GY});
      x += gap + len;
    } else if (r < 0.7) { // a floating ledge with coins
      const len = 340 + rnd() * 160;
      solids.push({x, y: GY, w: len, h: H - GY});
      solids.push({x: x + 90, y: GY - 105, w: 130, h: 22, ledge: true});
      coinRow(x + 104, GY - 140, 3);
      x += len;
    } else { // a blob to hop over or stomp
      const len = 380 + rnd() * 160;
      solids.push({x, y: GY, w: len, h: H - GY});
      blobs.push({x: x + len / 2, y: GY - 26, w: 34, h: 26, vx: -1.1, min: x + 20, max: x + len - 54, alive: true, squash: 0});
      x += len;
    }
  }
  const zoneX = x + 60, worldW = zoneX + W;
  solids.push({x, y: GY, w: worldW - x, h: H - GY});
  const bw = choices.length > 3 ? 120 : 140, gapW = W / choices.length;
  const blocks = choices.map((c, i) => ({x: zoneX + gapW * (i + 0.5) - bw / 2, y: GY - 172, w: bw, h: 60, c, state: 'idle', bump: 0, block: true}));
  const all = solids.concat(blocks);

  const labels = byId('labels');
  labels.innerHTML = blocks.map((b, i) => `<div class="blk-label" data-i="${i}">${esc(b.c)}</div>`).join('');
  const labelEls = [...labels.children];

  const P = {x: 60, y: GY - 38, w: 26, h: 38, vx: 0, vy: 0, ground: false, face: 1, inv: 0};
  let check = {x: 60}, camX = 0, coinsGot = 0, tries = 0, hintUsed = false, locked = false, t = 0, raf, last = performance.now();
  const keys = {left: false, right: false, jump: false};
  const t0 = Date.now();
  const hit = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

  function respawn() { Object.assign(P, {x: check.x, y: GY - 120, vx: 0, vy: 0, inv: 60}); }
  function bumpBlock(b) {
    if (locked || b.state !== 'idle') return;
    b.bump = 10; tries++;
    const isRight = b.c === q.answer;
    if (!isRight && tries === 1) opts.firstWrong = b.c;
    const fb = byId('feedback');
    if (!isRight && tries === 1) {
      stopClock('No rush now');
      b.state = 'wrong'; firstMiss(opts.levelIndex);
      if (!hintUsed && byId('hint')) byId('hint').click();
      fb.innerHTML = teachHTML(q);
      return;
    }
    locked = true; stopClock();
    b.state = isRight ? 'right' : 'wrong';
    if (!isRight) blocks.forEach(o => { if (o.c === q.answer) o.state = 'reveal'; });
    logAnswer(q, opts, isRight, tries, (Date.now() - t0) / 1000, hintUsed, opts.firstWrong, 'platform');
    const gained = award(isRight, tries, (Date.now() - t0) / 1000, timeFor(q), hintUsed, opts.levelIndex);
    if (coinsGot) setTimeout(() => addPoints(state.turn, coinsGot * 10, `${coinsGot} coins`), 700);
    byId('hint')?.remove();
    fb.innerHTML = resultHTML(q, isRight, gained, tries);
    const nb = byId('next');
    nb.scrollIntoView({block: 'center', behavior: 'smooth'});
    nb.onclick = () => { nb.disabled = true; stopActiveGame(); onDone(isRight); };
  }

  function physics(dt) {
    if (!locked) {
      if (keys.left) { P.vx -= 0.65 * dt; P.face = -1; } else if (keys.right) { P.vx += 0.65 * dt; P.face = 1; } else P.vx *= Math.pow(0.78, dt);
      if (keys.jump && P.ground) { P.vy = -11.8; P.ground = false; tone([520, 780], 0.06, 'square', 0.05); }
    } else P.vx *= Math.pow(0.8, dt);
    P.vx = Math.max(-4.6, Math.min(4.6, P.vx));
    P.vy = Math.min(P.vy + 0.55 * dt, 13);
    P.x = Math.max(0, Math.min(worldW - P.w, P.x + P.vx * dt));
    for (const s of all) if (hit(P, s)) { if (P.vx > 0) P.x = s.x - P.w; else if (P.vx < 0) P.x = s.x + s.w; P.vx = 0; }
    P.y += P.vy * dt; P.ground = false;
    for (const s of all) if (hit(P, s)) {
      if (P.vy > 0) { P.y = s.y - P.h; P.vy = 0; P.ground = true; }
      else if (P.vy < 0) { P.y = s.y + s.h; P.vy = 1; if (s.block) bumpBlock(s); }
    }
    if (P.y > H + 60) { sfx.wrong(); respawn(); }
    if (P.x > zoneX - 80) check = {x: zoneX - 40};
    for (const c of coins) if (!c.got && hit(P, {x: c.x - 10, y: c.y - 10, w: 20, h: 20})) { c.got = true; coinsGot++; tone([988, 1319], 0.05, 'square', 0.05); byId('coinbox').textContent = `Coins ${coinsGot}`; }
    for (const e of blobs) {
      if (!e.alive) continue;
      e.x += e.vx * dt; if (e.x < e.min || e.x > e.max) e.vx *= -1;
      if (hit(P, e)) {
        if (P.vy > 0 && P.y + P.h - e.y < 16) { e.alive = false; e.squash = 30; P.vy = -8; coinsGot += 2; byId('coinbox').textContent = `Coins ${coinsGot}`; sfx.hit(); }
        else if (!P.inv) { P.vx = (P.x < e.x ? -1 : 1) * 7; P.vy = -6; P.inv = 70; sfx.wrong(); }
      }
    }
    if (P.inv) P.inv = Math.max(0, P.inv - dt);
    blocks.forEach(b => { if (b.bump) b.bump = Math.max(0, b.bump - dt); });
  }

  const cv = byId('world'), g = cv.getContext('2d');
  function rr(x, y, w, h, r) { g.beginPath(); g.roundRect(x, y, w, h, r); g.fill(); }
  function draw() {
    camX = Math.max(0, Math.min(worldW - W, P.x - W * 0.4));
    const sky = g.createLinearGradient(0, 0, 0, H); sky.addColorStop(0, '#7dd3fc'); sky.addColorStop(1, '#e0f2fe');
    g.fillStyle = sky; g.fillRect(0, 0, W, H);
    g.fillStyle = '#bae6fd';
    for (let i = -1; i < 6; i++) { const hx = i * 260 - (camX * 0.3) % 260; g.beginPath(); g.arc(hx, GY + 40, 150, Math.PI, 0); g.fill(); }
    g.fillStyle = '#fff';
    for (let i = -1; i < 5; i++) { const cx = i * 320 - (camX * 0.15) % 320 + 60; rr(cx, 50 + (i % 2) * 30, 90, 26, 13); }
    g.save(); g.translate(-camX, 0);
    for (const s of solids) {
      if (s.ledge) { g.fillStyle = '#64748b'; rr(s.x, s.y, s.w, s.h, 6); g.fillStyle = '#94a3b8'; g.fillRect(s.x + 4, s.y + 3, s.w - 8, 5); continue; }
      g.fillStyle = '#92400e'; g.fillRect(s.x, s.y, s.w, s.h);
      g.fillStyle = '#22c55e'; g.fillRect(s.x, s.y, s.w, 12);
      g.fillStyle = '#78350f'; for (let k = s.x + 18; k < s.x + s.w - 6; k += 46) g.fillRect(k, s.y + 30 + (k % 3) * 8, 8, 6);
    }
    g.fillStyle = '#334155'; g.fillRect(zoneX - 46, GY - 70, 6, 70);
    g.fillStyle = '#fef3c7'; rr(zoneX - 110, GY - 96, 134, 30, 6);
    g.fillStyle = '#92400e'; g.font = 'bold 15px system-ui'; g.textAlign = 'center'; g.fillText('ANSWER ZONE', zoneX - 43, GY - 76);
    for (const c of coins) if (!c.got) { const k = Math.abs(Math.cos(t / 12 + c.x)); g.fillStyle = '#facc15'; g.beginPath(); g.ellipse(c.x, c.y, 9 * k + 1, 10, 0, 0, 7); g.fill(); g.fillStyle = '#fde68a'; g.fillRect(c.x - 1, c.y - 6, 2 * k, 8); }
    for (const e of blobs) {
      if (!e.alive && !e.squash) continue;
      if (!e.alive) { e.squash--; g.fillStyle = '#2563c9'; rr(e.x, e.y + 18, e.w, 8, 4); continue; }
      g.fillStyle = '#2563c9'; g.beginPath(); g.ellipse(e.x + 17, e.y + 16, 17, 14 + Math.sin(t / 6) * 2, 0, Math.PI, 0); g.fill(); g.fillRect(e.x, e.y + 16, e.w, 10);
      g.fillStyle = '#fff'; g.fillRect(e.x + 8, e.y + 8, 6, 7); g.fillRect(e.x + 20, e.y + 8, 6, 7);
      g.fillStyle = '#111'; g.fillRect(e.x + (e.vx < 0 ? 8 : 11), e.y + 10, 3, 4); g.fillRect(e.x + (e.vx < 0 ? 20 : 23), e.y + 10, 3, 4);
    }
    for (const b of blocks) {
      const y = b.y - (b.bump ? Math.sin(b.bump / 10 * Math.PI) * 10 : 0);
      g.fillStyle = {idle: '#0038A8', wrong: '#9f1239', right: '#f59e0b', reveal: '#16a34a'}[b.state];
      if (b.state === 'reveal' && Math.floor(t / 15) % 2) g.fillStyle = '#4ade80';
      rr(b.x, y, b.w, b.h, 8);
      g.strokeStyle = 'rgba(255,255,255,.6)'; g.lineWidth = 3; g.strokeRect(b.x + 4, y + 4, b.w - 8, b.h - 8);
    }
    if (!(P.inv && Math.floor(t / 4) % 2)) { // the hero: an explorer with a scarf
      const px = P.x, py = P.y, f = P.face;
      g.fillStyle = '#F9423A'; g.beginPath(); g.moveTo(px + 13 - f * 6, py + 16); g.lineTo(px + 13 - f * (20 + Math.abs(P.vx) * 2), py + 20 + Math.sin(t / 4) * 3); g.lineTo(px + 13 - f * 6, py + 24); g.fill();
      g.fillStyle = '#0ea5e9'; rr(px + 2, py + 14, 22, 18, 6);
      g.fillStyle = '#1e293b'; const step = P.ground && Math.abs(P.vx) > 0.5 ? Math.sin(t / 3) * 4 : 0;
      g.fillRect(px + 5 + step, py + 30, 6, 8); g.fillRect(px + 15 - step, py + 30, 6, 8);
      g.fillStyle = '#fcd9b6'; g.beginPath(); g.arc(px + 13, py + 9, 10, 0, 7); g.fill();
      g.fillStyle = '#7c2d12'; g.fillRect(px + 3, py - 2, 20, 6);
      g.fillStyle = '#111'; g.fillRect(px + 13 + f * 3, py + 7, 3, 4);
    }
    g.restore();
    const sc = cv.clientWidth / W;
    blocks.forEach((b, i) => {
      const el = labelEls[i], sx = (b.x - camX) * sc;
      el.style.display = sx + b.w * sc < 0 || sx > cv.clientWidth ? 'none' : '';
      el.style.left = sx + 'px'; el.style.width = b.w * sc + 'px';
      el.style.top = (b.y - (b.bump ? Math.sin(b.bump / 10 * Math.PI) * 10 : 0)) * sc + 'px'; el.style.height = b.h * sc + 'px';
      el.style.fontSize = Math.max(12, 19 * sc) + 'px';
      el.className = `blk-label ${b.state}`;
    });
  }
  function loop(now) {
    const dt = Math.min(2, (now - last) / 16.67); last = now; t += dt;
    physics(dt / 2); physics(dt / 2);
    draw();
    raf = requestAnimationFrame(loop);
  }
  const map = {ArrowLeft: 'left', a: 'left', A: 'left', ArrowRight: 'right', d: 'right', D: 'right', ArrowUp: 'jump', w: 'jump', W: 'jump', ' ': 'jump'};
  const down = e => { if (e.target.tagName === 'INPUT') return; const k = map[e.key]; if (k) { keys[k] = true; e.preventDefault(); e.stopImmediatePropagation(); } };
  const up = e => { const k = map[e.key]; if (k) keys[k] = false; };
  window.addEventListener('keydown', down, true); window.addEventListener('keyup', up, true);
  document.querySelectorAll('.pad [data-k]').forEach(b => {
    const k = b.dataset.k;
    b.onpointerdown = e => { e.preventDefault(); keys[k] = true; };
    b.onpointerup = b.onpointerleave = b.onpointercancel = () => { keys[k] = false; };
  });
  arcadeHint(q, () => { hintUsed = true; });
  startClock(timeFor(q), () => {  // time's up = first miss: re-teach, then try again with no clock
    if (locked || tries > 0) return;
    tries = 1; opts.firstWrong = '(time ran out)';
    firstMiss(opts.levelIndex);
    if (!hintUsed && byId('hint')) byId('hint').click();
    byId('feedback').innerHTML = teachHTML(q, true);
    stopClock('No rush now');
  });
  cv.focus({preventScroll: true});
  raf = requestAnimationFrame(loop);
  activeGame = {stop() { cancelAnimationFrame(raf); window.removeEventListener('keydown', down, true); window.removeEventListener('keyup', up, true); }};
}

// ---------- arcade game: meteor blaster ----------
// Answers fall as meteors. Zap the right one before it lands.
function meteorQuestion(q, opts, onDone) {
  const choices = q.type === 'true_false' ? [...q.choices] : shuffle(q.choices);
  screen(arcadeTop(q, opts, 'meteor blaster',
      'Click the meteor with the right answer (or press 1 to 4). Faster zaps earn more points.') + `
    <div class="sky" id="sky"><div class="stars"></div><div class="city"></div><div class="cannon" id="cannon"></div>
      ${choices.map((c, i) => `<button class="meteor" data-i="${i}"><span class="mk">${i + 1}</span><span class="mv">${esc(c)}</span></button>`).join('')}
    </div>
    <div class="q-actions"><button class="btn ghost small" id="hint">Hint (half points)</button></div>
    <div id="feedback"></div>`, 'question-screen meteor-screen');

  const sky = byId('sky'), els = [...sky.querySelectorAll('.meteor')];
  const speed = 0.45 + Math.min(0.5, (opts.seed || 0) % 7 * 0.06);
  const rocks = els.map((el, i) => ({el, i, c: choices[i], y: -40 - Math.random() * 110, alive: true}));
  let tries = 0, hintUsed = false, locked = false, raf, last = performance.now();
  const t0 = Date.now();

  function place() {
    const w = sky.clientWidth, lane = w / rocks.length;
    rocks.forEach(r => {
      const size = Math.min(130, lane - 12);
      r.el.style.width = size + 'px'; r.el.style.minHeight = size * 0.72 + 'px';
      r.el.style.transform = `translate(${lane * (r.i + 0.5) - size / 2}px, ${r.y}px)`;
    });
  }
  function laser(el) {
    const s = sky.getBoundingClientRect(), a = byId('cannon').getBoundingClientRect(), b = el.getBoundingClientRect();
    const x1 = a.left + a.width / 2 - s.left, y1 = a.top - s.top, x2 = b.left + b.width / 2 - s.left, y2 = b.top + b.height / 2 - s.top;
    const beam = document.createElement('div');
    beam.className = 'laser';
    beam.style.cssText = `left:${x1}px;top:${y1}px;width:${Math.hypot(x2 - x1, y2 - y1)}px;transform:rotate(${Math.atan2(y2 - y1, x2 - x1)}rad)`;
    sky.appendChild(beam); setTimeout(() => beam.remove(), 250);
    tone([1200, 600], 0.07, 'sawtooth', 0.06);
  }
  function zap(r) {
    if (locked || !r.alive) return;
    laser(r.el); tries++;
    const isRight = r.c === q.answer, fb = byId('feedback');
    if (!isRight && tries === 1) opts.firstWrong = r.c;
    r.alive = false; r.el.disabled = true; r.el.classList.add(isRight ? 'boom' : 'dud');
    if (!isRight && tries === 1) {
      stopClock('No rush now');
      firstMiss(opts.levelIndex);
      if (!hintUsed && byId('hint')) byId('hint').click();
      fb.innerHTML = teachHTML(q);
      return;
    }
    locked = true; stopClock();
    rocks.forEach(o => { o.el.disabled = true; if (!isRight && o.c === q.answer) o.el.classList.add('reveal'); });
    logAnswer(q, opts, isRight, tries, (Date.now() - t0) / 1000, hintUsed, opts.firstWrong, 'meteor');
    const gained = award(isRight, tries, (Date.now() - t0) / 1000, timeFor(q), hintUsed, opts.levelIndex);
    byId('hint')?.remove();
    fb.innerHTML = resultHTML(q, isRight, gained, tries);
    const nb = byId('next');
    nb.scrollIntoView({block: 'center', behavior: 'smooth'});
    nb.onclick = () => { nb.disabled = true; stopActiveGame(); onDone(isRight); };
  }
  function loop(now) {
    const dt = Math.min(3, (now - last) / 16.67); last = now;
    const floor = sky.clientHeight - 70;
    rocks.forEach(r => {
      if (!r.alive || locked) return;
      r.y += speed * dt * (1 + r.i * 0.08);
      if (r.y > floor - r.el.offsetHeight) { // it hit the city: shake and send it back up
        r.y = -90 - Math.random() * 120;
        sky.classList.remove('quake'); void sky.offsetWidth; sky.classList.add('quake');
        tone([90, 60], 0.15, 'square', 0.12);
      }
    });
    place();
    raf = requestAnimationFrame(loop);
  }
  rocks.forEach(r => { r.el.onclick = () => zap(r); });
  const key = e => { if (e.target.tagName === 'INPUT') return; const i = '1234'.indexOf(e.key); if (i >= 0 && rocks[i]) { e.stopImmediatePropagation(); zap(rocks[i]); } };
  window.addEventListener('keydown', key, true);
  arcadeHint(q, () => { hintUsed = true; });
  startClock(timeFor(q), () => {  // time's up = first miss: re-teach, then try again with no clock
    if (locked || tries > 0) return;
    tries = 1; opts.firstWrong = '(time ran out)';
    firstMiss(opts.levelIndex);
    if (!hintUsed && byId('hint')) byId('hint').click();
    byId('feedback').innerHTML = teachHTML(q, true);
    stopClock('No rush now');
  });
  place();
  raf = requestAnimationFrame(loop);
  activeGame = {stop() { cancelAnimationFrame(raf); window.removeEventListener('keydown', key, true); }};
}

// Boss battle: a list of questions; misses come back once as a rematch.
function askQuestions(list, qi, done, opts) {
  if (qi >= list.length) return done();
  const q = list[qi];
  askOne(q, {...opts, num: qi + 1, of: list.length}, isRight => {
    if (!isRight && !q.retry) list.push({...q, retry: true});
    if (!q.retry) advance();
    askQuestions(list, qi + 1, done, opts);
  });
}

// ---------- matching round ----------
function showMatching() {
  const pairs = G.matching_round;
  if (!pairs || !pairs.length) { advance(); return afterJournal(); }
  let selected = null, matched = 0, mistakes = 0;
  const t0 = Date.now();
  const terms = shuffle(pairs.map((p, i) => ({i, text: p.term})));
  const defs = shuffle(pairs.map((p, i) => ({i, text: p.definition})));
  screen(`
    <div class="level-tag">Field journal</div>
    <h2>Fill in your field journal</h2>
    <p class="muted">Before the final battle, review what you learned. Click a word, then click its meaning. 50 points per match${TEAM_MODE ? ', shared by every team' : ''}. Take your time: no mistakes earns a bonus!</p>
    <div class="match">
      <div class="col">${terms.map(t => `<button class="tile term" data-i="${t.i}">${esc(t.text)}</button>`).join('')}</div>
      <div class="col">${defs.map(d => `<button class="tile def" data-i="${d.i}">${esc(d.text)}</button>`).join('')}</div>
    </div>
    <div id="match-done"></div>`);
  narrate(`${GUIDE.name}: Before we face the final challenge, let's review. Match each word to its meaning.`, voiceFor(GUIDE.name));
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
        const bonus = mistakes === 0 ? 150 : 0;  // self-paced: reward care, not speed
        if (bonus) setTimeout(() => award(bonus, 'No mistakes!'), 400);
        advance();
        document.getElementById('match-done').innerHTML = `
          <div class="feedback good pop"><h3>Journal complete${mistakes ? '' : ' with no mistakes'}!</h3>
          ${bonus ? `<p>No-mistakes bonus: +${bonus}</p>` : ''}
          <button class="btn primary big ${G.final_quiz && G.final_quiz.length ? '' : 'danger-btn'}" id="boss">${G.final_quiz && G.final_quiz.length ? 'Take the final quiz' : 'Face the final boss'}</button></div>`;
        narrate(`Journal complete! Now get ready. The final challenge is waiting.`);
        document.getElementById('boss').onclick = afterJournal;
      }
    } else {
      mistakes++; sfx.wrong();
      b.classList.add('shake'); setTimeout(() => b.classList.remove('shake'), 400);
    }
  });
}

// ---------- folklore bosses (original cartoon drawings, no image files) ----------
const BOSS_ART = (() => {
  const K = '#120a1f';
  const o = (w = 3) => `stroke="${K}" stroke-width="${w}" stroke-linejoin="round" stroke-linecap="round"`;
  const eyes = (x1, x2, y, r = 7, c = '#F9423A') =>
    [x1, x2].map(x => `<circle cx="${x}" cy="${y}" r="${r + 5}" fill="${c}" opacity=".25"/>` +
      `<ellipse cx="${x}" cy="${y}" rx="${r}" ry="${r * .8}" fill="${c}" ${o(2)}/><circle cx="${x}" cy="${y}" r="${r * .32}" fill="#fff8e1"/>`).join('');
  const fangs = (x, y, w) => `<path d="M${x} ${y} Q${x + w / 2} ${y + 16} ${x + w} ${y}" fill="#3b0a14" ${o(2.5)}/>` +
    `<path d="M${x + 6} ${y + 1} L${x + 10} ${y + 10} L${x + 14} ${y + 2} Z M${x + w - 14} ${y + 2} L${x + w - 10} ${y + 10} L${x + w - 6} ${y + 1} Z" fill="#fff" ${o(1.5)}/>`;
  const sky = (id, top, bottom) => `<defs><linearGradient id="sk${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${top}"/>` +
    `<stop offset="1" stop-color="${bottom}"/></linearGradient></defs><rect width="200" height="200" fill="url(#sk${id})"/>` +
    [[20, 22], [48, 40], [170, 30], [150, 60], [30, 70], [120, 18]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="1.4" fill="#fff" opacity=".8"/>`).join('');
  const moon = (x = 160, y = 38, r = 18) => `<circle cx="${x}" cy="${y}" r="${r + 10}" fill="#fde68a" opacity=".15"/><circle cx="${x}" cy="${y}" r="${r}" fill="#fef3c7"/>`;
  const art = {
    aswang: {name: 'Aswang', svg: sky('a', '#1e1b4b', '#4c1d95') + moon(155, 40) +
      `<path d="M30 200 Q40 170 70 165 L130 165 Q160 170 170 200 Z" fill="#14532d" opacity=".6"/>` +
      `<path d="M58 200 Q52 128 100 108 Q148 128 142 200 Z" fill="#3b2a4a" ${o()}/>` +
      `<path d="M62 150 Q36 150 30 176 M30 176 L22 170 M30 176 L24 182 M30 176 L34 186" fill="none" ${o(5)} stroke="#3b2a4a"/>` +
      `<path d="M62 150 Q36 150 30 176 M30 176 L22 170 M30 176 L24 182 M30 176 L34 186" fill="none" ${o(2)}/>` +
      `<path d="M138 150 Q164 150 170 176 M170 176 L178 170 M170 176 L176 182 M170 176 L166 186" fill="none" ${o(5)} stroke="#3b2a4a"/>` +
      `<path d="M138 150 Q164 150 170 176 M170 176 L178 170 M170 176 L176 182 M170 176 L166 186" fill="none" ${o(2)}/>` +
      `<path d="M58 96 L44 70 L66 78 L62 48 L82 66 L92 36 L104 62 L118 38 L122 66 L142 50 L136 78 L158 72 L142 98 L150 124 L56 124 Z" fill="#1a1023" ${o()}/>` +
      `<ellipse cx="100" cy="94" rx="32" ry="30" fill="#7c6a8a" ${o()}/>` + eyes(87, 113, 88, 7) +
      `<path d="M78 76 L94 82 M122 76 L106 82" ${o(3.5)}/>` + fangs(84, 104, 32)},
    manananggal: {name: 'Manananggal', svg: sky('m', '#0f172a', '#581c87') + moon(100, 34, 16) +
      `<path d="M96 112 Q60 70 10 84 Q22 96 18 108 Q34 104 38 118 Q52 110 60 124 Q74 114 92 128 Z" fill="#2a1636" ${o()}/>` +
      `<path d="M104 112 Q140 70 190 84 Q178 96 182 108 Q166 104 162 118 Q148 110 140 124 Q126 114 108 128 Z" fill="#2a1636" ${o()}/>` +
      `<path d="M92 112 L38 118 M92 112 L60 124 M108 112 L162 118 M108 112 L140 124" ${o(1.5)} stroke="#6b21a8"/>` +
      `<path d="M78 98 Q72 150 70 168 L130 168 Q128 150 122 98 Z" fill="#1a1023" ${o()}/>` +
      `<path d="M84 118 Q84 104 100 102 Q116 104 116 118 L114 150 Q100 158 86 150 Z" fill="#b4c7a8" ${o()}/>` +
      `<path d="M88 152 Q86 170 92 186 M100 156 Q102 176 98 196 M112 152 Q116 168 110 184" fill="none" stroke="#be123c" stroke-width="4" stroke-linecap="round" opacity=".75"/>` +
      `<ellipse cx="100" cy="82" rx="22" ry="24" fill="#b4c7a8" ${o()}/>` +
      `<path d="M78 84 Q76 56 100 56 Q124 56 122 84 Q112 66 100 68 Q88 66 78 84 Z" fill="#1a1023" ${o(2)}/>` + eyes(91, 109, 84, 5) + fangs(89, 95, 22)},
    tikbalang: {name: 'Tikbalang', svg: sky('t', '#172554', '#3f6212') + moon(40, 36, 15) +
      `<path d="M0 200 L0 170 Q40 160 60 175 Q100 160 140 172 Q170 160 200 168 L200 200 Z" fill="#14532d" ${o(2)}/>` +
      `<path d="M84 200 L88 150 M116 200 L112 150" ${o(10)} stroke="#5b3a29"/><path d="M84 200 L88 150 M116 200 L112 150" fill="none" ${o(2)}/>` +
      `<path d="M78 156 Q76 112 100 104 Q124 112 122 156 Z" fill="#5b3a29" ${o()}/>` +
      `<path d="M80 118 Q50 132 42 162 M120 118 Q150 132 158 162" fill="none" ${o(9)} stroke="#5b3a29"/><path d="M80 118 Q50 132 42 162 M120 118 Q150 132 158 162" fill="none" ${o(2)}/>` +
      `<path d="M90 30 L82 6 L98 22 Z M110 30 L118 6 L102 22 Z" fill="#5b3a29" ${o(2)}/>` +
      `<path d="M98 22 Q126 26 130 52 Q138 72 128 96 Q122 74 116 60 Z" fill="#111" ${o(2)}/>` +
      `<path d="M84 34 Q100 18 116 34 L122 84 Q120 106 100 108 Q80 106 78 84 Z" fill="#7a4e36" ${o()}/>` +
      `<ellipse cx="100" cy="94" rx="18" ry="13" fill="#a47148" ${o(2)}/><circle cx="93" cy="96" r="2.5" fill="${K}"/><circle cx="107" cy="96" r="2.5" fill="${K}"/>` +
      eyes(89, 111, 52, 5, '#facc15') +
      `<path d="M90 102 Q100 108 110 102" fill="none" ${o(2)}/>`},
    kapre: {name: 'Kapre', svg: sky('k', '#022c22', '#052e16') + moon(165, 32, 14) +
      `<path d="M20 200 Q30 120 18 40 Q40 30 60 44 Q56 120 70 200 Z" fill="#3f2e1e" ${o()}/>` +
      `<path d="M10 44 Q30 4 70 20 Q110 0 140 26 Q118 30 96 22 Q70 40 10 44 Z" fill="#14532d" ${o(2)}/>` +
      `<path d="M30 200 Q28 180 14 196 M60 200 Q66 180 80 196" fill="none" ${o(3)} stroke="#3f2e1e"/>` +
      `<ellipse cx="122" cy="150" rx="52" ry="50" fill="#4a3222" ${o()}/>` +
      `<path d="M86 130 l6 8 M100 160 l6 8 M140 128 l6 8 M150 160 l-6 8 M120 178 l4 8" ${o(2)} stroke="#2b1d13"/>` +
      `<ellipse cx="122" cy="86" rx="30" ry="30" fill="#6b4630" ${o()}/>` +
      `<path d="M92 92 Q96 140 122 144 Q148 140 152 92 Q140 104 122 104 Q104 104 92 92 Z" fill="#1c130d" ${o(2.5)}/>` +
      `<path d="M94 70 Q100 52 122 52 Q144 52 150 70 Q136 62 122 64 Q108 62 94 70 Z" fill="#1c130d" ${o(2)}/>` + eyes(111, 133, 82, 6, '#facc15') +
      `<path d="M112 112 Q122 118 132 112" fill="none" stroke="#fef3c7" stroke-width="2.5" stroke-linecap="round"/>`},
    bakunawa: {name: 'Bakunawa', svg: sky('b', '#0c1445', '#0e7490') +
      `<circle cx="150" cy="44" r="30" fill="#fde68a" opacity=".18"/><circle cx="150" cy="44" r="22" fill="#fef3c7"/>` +
      `<path d="M10 190 Q40 150 70 170 Q100 190 110 150 Q118 110 92 104 Q70 100 76 76 Q84 52 118 52" fill="none" stroke="${K}" stroke-width="30" stroke-linecap="round"/>` +
      `<path d="M10 190 Q40 150 70 170 Q100 190 110 150 Q118 110 92 104 Q70 100 76 76 Q84 52 118 52" fill="none" stroke="#0f766e" stroke-width="24" stroke-linecap="round"/>` +
      `<path d="M10 190 Q40 150 70 170 Q100 190 110 150 Q118 110 92 104 Q70 100 76 76 Q84 52 118 52" fill="none" stroke="#5eead4" stroke-width="4" stroke-dasharray="3 9" stroke-linecap="round"/>` +
      `<path d="M112 38 Q130 28 146 38 L150 46 L132 50 L150 56 L144 66 Q126 72 112 64 Z" fill="#0f766e" ${o()}/>` +
      `<path d="M134 50 L148 46 M134 52 L148 58" ${o(2)}/>` +
      `<path d="M120 36 L114 20 L126 32 Z M130 32 L130 16 L136 32 Z" fill="#facc15" ${o(2)}/>` + eyes(124, 124, 44, 5) +
      `<path d="M0 186 Q20 176 40 186 T80 186 T120 186 T160 186 T200 186 L200 200 L0 200 Z" fill="#1e3a8a" ${o(2)}/>`},
    sigbin: {name: 'Sigbin', svg: sky('s', '#1c1917', '#44403c') + moon(40, 40, 14) +
      `<path d="M0 200 L0 176 Q100 164 200 176 L200 200 Z" fill="#292524" ${o(2)}/>` +
      `<path d="M150 140 Q190 120 186 80 Q182 60 170 70 Q178 100 146 124" fill="none" ${o(6)} stroke="#57534e"/><path d="M150 140 Q190 120 186 80 Q182 60 170 70 Q178 100 146 124" fill="none" ${o(2)}/>` +
      `<path d="M60 178 L66 150 M140 178 L134 150 M76 178 L82 152 M124 178 L120 152" ${o(7)} stroke="#57534e"/>` +
      `<ellipse cx="100" cy="140" rx="48" ry="26" fill="#57534e" ${o()}/>` +
      `<path d="M58 122 L36 70 L60 100 Z M84 114 L96 62 L98 106 Z" fill="#78716c" ${o(2.5)}/>` +
      `<ellipse cx="68" cy="124" rx="26" ry="22" fill="#78716c" ${o()}/>` + eyes(60, 78, 120, 5.5, '#a3e635') + fangs(56, 134, 24)},
    nuno: {name: 'Nuno sa Punso', svg: sky('n', '#14532d', '#365314') + moon(160, 34, 12) +
      `<path d="M20 200 Q40 120 100 116 Q160 120 180 200 Z" fill="#92400e" ${o()}/>` +
      `<path d="M50 170 l6 -4 M90 150 l6 -4 M130 160 l6 -4 M150 186 l6 -4 M70 190 l6 -4" ${o(2)} stroke="#78350f"/>` +
      `<path d="M84 120 Q84 96 100 94 Q116 96 116 120 Z" fill="#b91c1c" ${o()}/>` +
      `<path d="M124 120 L126 70" ${o(4)} stroke="#78350f"/><path d="M124 120 L126 70" fill="none" ${o(1.5)}/>` +
      `<path d="M86 104 Q70 92 60 98" fill="none" ${o(6)} stroke="#d6a77a"/><path d="M60 98 L50 94" ${o(4)} stroke="#d6a77a"/><path d="M86 104 Q70 92 60 98 L50 94" fill="none" ${o(1.5)}/>` +
      `<ellipse cx="100" cy="76" rx="18" ry="19" fill="#d6a77a" ${o()}/>` +
      `<path d="M86 82 Q88 116 100 120 Q112 116 114 82 Q108 90 100 90 Q92 90 86 82 Z" fill="#f5f5f4" ${o(2)}/>` +
      `<path d="M86 66 L96 70 M114 66 L104 70" ${o(3)} stroke="#f5f5f4"/>` + eyes(93, 107, 74, 3.5, '#F9423A')},
  };
  return art;
})();
function bossArt(cls = 'boss-art') {
  const a = G.boss && BOSS_ART[G.boss.creature];
  return a ? `<div class="${cls}"><svg viewBox="0 0 200 200" role="img" aria-label="${esc(a.name)}">${a.svg}</svg></div>` : '';
}

// ---------- boss battle ----------
const boss = {hp: 0, max: 0};
function bossHeader(mood = '') {
  const pct = boss.max ? 100 * boss.hp / boss.max : 100;
  const img = BOSS_ART[G.boss.creature] ? bossArt('boss-mini') : G.boss.image && G.boss.image.url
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
    ${bossArt() || photo(G.boss.image, 'boss-photo')}
    ${BOSS_ART[G.boss.creature] ? `<div class="boss-kind">A creature from Philippine folklore: the ${esc(BOSS_ART[G.boss.creature].name)}</div>` : ''}
    <h2 class="boss-name">${esc(G.boss.name)}</h2>
    <div class="story taunt">"${esc(G.boss.taunt)}"</div>
    <p>Use everything you learned. Every correct answer hits the boss, and boss questions pay <b>double points</b>. Miss one and it comes back for a rematch!</p>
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
  if (window.LEADERBOARD) return window.LEADERBOARD; // class leaderboard sent by the app
  if (LOCAL_SCORES) return localHof();
  try { return await (await fetch(`/api/scores/${GAME_ID}`)).json(); } catch (_) { return []; }
}
async function saveScores(entries) {
  if (window.LEADERBOARD) { // the app saves the score; show where it lands (best score per player)
    const when = new Date().toLocaleDateString('en-US', {month: 'short', day: '2-digit'});
    const best = new Map(window.LEADERBOARD.map(h => [h.name, h]));
    entries.forEach(e => { if (!best.has(e.name) || best.get(e.name).score < e.score) best.set(e.name, {...e, when}); });
    return [...best.values()].sort((a, b) => b.score - a.score).slice(0, 10);
  }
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
  if (!window.SAVE_PROGRESS) saveProgress(null);  // the class app clears it when the score is saved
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
  const result = {run: RUN_ID, score: state.teams[0].score, correct: state.correct,
    answered: state.answered, best_streak: state.bestStreak, stars, boss: state.bossBeaten, hints: state.hintsUsed,
    answers: state.log, quizzes: state.quizzes};
  if (window.REPORT_SCORE) window.REPORT_SCORE(result);
  const canUpload = window.OFFLINE_FILE && !window.REPORT_SCORE && !TEAM_MODE;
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
    ${canUpload ? `<div class="results-file"><h3>Get your score on the class leaderboard</h3>
      <p>Save your results file now. When you are back online, log in to MathLaro, open <b>Join a game</b>
      and upload this file. Your score and answers are added for your teacher.</p>
      <button class="btn primary" id="save-results">Save my results file</button></div>` : ''}
    ${badges.length ? `<div class="badges">${badges.map(([ic, n, d]) =>
        `<div class="badge"><div class="b-icon">${ic}</div><b>${n}</b><small>${d}</small></div>`).join('')}</div>` : ''}
    <div class="leaderboard hof"><h3>${window.LEADERBOARD ? 'Class leaderboard' : 'Hall of Fame'}</h3><ol>${hof.map(h =>
        `<li class="${entries.some(e => e.name === h.name && e.score === h.score) ? 'me' : ''}"><span>${esc(h.name)} <small>${h.accuracy}% | ${esc(h.when)}</small></span><b>${h.score}</b></li>`).join('')}</ol></div>
    ${state.bossBeaten && G.boss.defeat_text ? `<div class="storybook"><p>${esc(G.boss.defeat_text)}</p></div>` : ''}
    ${G.story_ending ? `<div class="storybook"><p>${esc(G.story_ending)}</p></div>` : ''}
    ${G.key_takeaways ? `<div class="recap"><h3>The big ideas you learned</h3><ul>${G.key_takeaways.map(t => `<li>${esc(t)}</li>`).join('')}</ul></div>` : ''}
    ${journal.length ? `<details class="journal-list"><summary>Your field journal (${journal.length} words)</summary><dl>${
      journal.map(j => `<dt>${esc(j.term)}</dt><dd>${esc(j.text)}</dd>`).join('')}</dl></details>` : ''}
    <div class="lesson-card"><h3>Let's talk about it</h3>
      <ol>${G.reflection_questions.map(q => `<li>${esc(q)}</li>`).join('')}</ol></div>
    ${G.sources && G.sources.length ? `<details class="sources"><summary>Sources used</summary><ul>${
      G.sources.map(s => `<li><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.title)}</a></li>`).join('')}</ul></details>` : ''}
    <button class="btn primary big" onclick="location.reload()">Play again</button>`);
  if (canUpload) document.getElementById('save-results').onclick = () => saveResultsFile(result);
  document.getElementById('progress').style.width = '100%';
  const fin = document.getElementById('final');
  if (fin) { const s = performance.now(); (function r(n) { const k = Math.min(1, (n - s) / 1500);
    fin.textContent = Math.round(state.teams[0].score * k); if (k < 1) requestAnimationFrame(r); })(s); }
  const winner = TEAM_MODE ? `${ranking[0].name} wins with ${ranking[0].score} points!` : `Your final score is ${state.teams[0].score} points.`;
  narrate(`${state.bossBeaten ? 'Victory! ' + (G.boss.defeat_text || 'You defeated ' + G.boss.name + '!') : 'The boss escaped this time.'} ${G.story_ending || ''} ${winner} Your rank is ${rank}. ${isRecord ? 'That is a new high score!' : ''}`);
}

// ---------- offline file: results to upload later ----------
function saveResultsFile(result) {
  const data = {kind: 'mathlaro-results', v: 1, game_id: GAME_ID, title: G.title, player: state.teams[0].name,
    finished: new Date().toISOString(), result};
  const slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30);
  const name = `mathlaro-results-${slug(G.title) || 'game'}-${slug(state.teams[0].name) || 'player'}.json`;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], {type: 'application/json'}));
  a.download = name;
  document.body.append(a); a.click(); a.remove();
  const btn = document.getElementById('save-results');
  btn.textContent = 'Saved! Look for it in your Downloads';
  btn.insertAdjacentHTML('afterend', `<p class="muted">File name: ${esc(name)}</p>`);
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
