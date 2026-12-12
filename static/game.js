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
/* ---------- Worked example pictures ----------
   Each lesson's worked example gets the picture that fits it (chosen by the AI in beat.visual,
   or guessed from the steps for older games). Every picture is shown one stage at a time. */
const WV_ITEMS = {
  pandesal: '<ellipse cx="14" cy="15" rx="11" ry="8" fill="#d9a35b" stroke="#a8742f"/><path d="M8 13q6-4 12 0" stroke="#a8742f" fill="none"/>',
  mango: '<ellipse cx="14" cy="16" rx="10" ry="8" fill="#f2b632" stroke="#c98a12"/><path d="M16 8q4-5 8-3" stroke="#3B6D11" stroke-width="2" fill="none"/>',
  egg: '<ellipse cx="14" cy="14" rx="8" ry="11" fill="#f6ead4" stroke="#b99a6a"/>',
  coin: '<circle cx="14" cy="14" r="11" fill="#f2c94c" stroke="#b8860b"/><text x="14" y="18.5" text-anchor="middle" font-size="12" font-weight="700" fill="#7a5a00">₱</text>',
  candy: '<path d="M7 14l-6-5v10zM21 14l6-5v10z" fill="#F9423A"/><circle cx="14" cy="14" r="7" fill="#F9423A" stroke="#b42318"/>',
  calamansi: '<circle cx="14" cy="15" r="9" fill="#6aa84f" stroke="#3B6D11"/><circle cx="11" cy="12" r="2" fill="#a9d18e"/>',
  dot: '<circle cx="14" cy="14" r="10" fill="#0038A8"/>',
};
const wvNum = x => { const n = Math.round(x * 100) / 100; return n < 0 ? '−' + Math.abs(n) : String(n); };
const wvWhole = (x, lo, hi) => Number.isInteger(x) && x >= lo && x <= hi;
function wvOk(v) {
  const {a = 0, b = 0, c = 0, parts = []} = v;
  return {groups: wvWhole(a, 1, 10) && wvWhole(b, 1, 10), area: wvWhole(a, 1, 12) && wvWhole(b, 1, 12),
    number_line: b !== 0 && wvWhole(c, 1, 10) && Math.abs(a) <= 10000 && Math.abs(a + b * c) <= 10000,
    bar: Array.isArray(parts) && parts.length >= 2 && parts.length <= 6 && parts.every(p => p > 0),
    fraction: wvWhole(b, 1, 12) && wvWhole(a, 0, b),
    share: wvWhole(a, 1, 100) && wvWhole(b, 2, 10) && a / b <= 10,
    place_value: wvWhole(a, 1, 9999),
    balance: wvWhole(a, 1, 5) && wvWhole(b, 0, 50) && (a > 1 || b > 0) && Number.isInteger((c - b) / a) && (c - b) / a >= 0 && (c - b) / a <= 50,
    perimeter: Array.isArray(parts) && parts.length ? parts.length >= 3 && parts.length <= 8 && parts.every(p => p > 0) : a > 0 && b > 0,
    angle: a > 0 && b >= 0 && a + b <= 360,
    money: Array.isArray(parts) && parts.length >= 1 && parts.length <= 10 && parts.every(p => [0.25, 1, 5, 10, 20, 50, 100, 200, 500, 1000].includes(p)),
    percent: wvWhole(a, 0, 100),
    compare: Array.isArray(parts) && parts.length === 2 && parts.every(p => p > 0),
    steps: true}[v.kind] || false;
}
// Older games have no picture: guess one from the words and numbers in the lesson.
function wvGuess(b) {
  const all = [b.key_term, b.text, b.formula, b.example, ...(b.steps || [])].join(' '), low = all.toLowerCase();
  const item = Object.keys(WV_ITEMS).find(k => low.includes(k)) || (/peso/.test(low) ? 'coin' : 'dot');
  let m = all.match(/(\d+)\s*(?:×|\\times|\*)\s*(\d+)/);
  if (/number line|\bjump|\bhop/.test(low)) {  // a number-line lesson gets a number line, even when it uses ×
    const words = {one: 1, once: 1, two: 2, twice: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10};
    const start = +((low.match(/(?:start|begin)\w*\s+(?:at|from|on)\s+(-?\d+(?:\.\d+)?)/) || [])[1] || 0);
    const size = (low.match(/(?:jump|hop)s?\s+(?:(?:back|backward|forward|ahead|left|right)\s+)?(?:of\s+|by\s+)?(\d+(?:\.\d+)?)/) || [])[1];
    const times = (low.match(/(\d+|one|two|three|four|five|six|seven|eight|nine|ten|once|twice)\s+(?:times|jumps|hops)/) || [])[1];
    let v = null;
    if (size || m) {
      const b = size ? +size : +m[2], c = times ? (words[times] || +times) : m ? (+m[2] === b ? +m[1] : +m[2]) : 1;
      v = {kind: 'number_line', a: start, b: /back|left|subtract|minus|take away/.test(low) ? -b : b, c, parts: [], item: ''};
    } else {
      const add = all.match(/(-?\d+)\s*([+\u2212-])\s*(\d+)\s*=/);
      if (add) v = {kind: 'number_line', a: +add[1], b: add[2] === '+' ? +add[3] : -add[3], c: 1, parts: [], item: ''};
    }
    if (v && wvOk(v)) return v;
  }
  if (m && /multipl|times|group|beses|×|\\times/.test(low)) {
    const v = {kind: /\barea\b|square unit/.test(low) ? 'area' : 'groups', a: +m[1], b: +m[2], c: 0, parts: [], item};
    if (wvOk(v)) return v;
  }
  m = all.match(/(\d+)\s*(?:\u00f7|\\div)\s*(\d+)/);
  if (m) { const v = {kind: 'share', a: +m[1], b: +m[2], c: 0, parts: [], item}; if (wvOk(v)) return v; }
  m = all.match(/(\d+)\s*(?:%|\\%)/);
  if (m && /percent|bahagdan/.test(low)) { const v = {kind: 'percent', a: +m[1], b: 0, c: 0, parts: [], item: ''}; if (wvOk(v)) return v; }
  m = all.match(/\\frac\{(\d+)\}\{(\d+)\}/) || all.match(/\b(\d+)\s*\/\s*(\d+)\b/);
  if (m && /fraction|numerator|denominator/.test(low)) {
    const v = {kind: 'fraction', a: +m[1], b: +m[2], c: 0, parts: [], item: ''};
    if (wvOk(v)) return v;
  }
  return {kind: 'steps'};
}
const wvPlaces = n => [[1000, 'thousands', 'pv-k'], [100, 'hundreds', 'pv-h'], [10, 'tens', 'pv-t'], [1, 'ones', 'pv-o']]
  .map(([p, name, cls]) => [p, name, cls, Math.floor(n / p) % 10]).filter(([p]) => p <= n);
const wvSides = v => (v.parts || []).length ? v.parts : [v.a, v.b, v.a, v.b];
const wvSpecs = [];
function workedBox(b) {
  if (!b.steps || !b.steps.length) return '';
  const v = b.visual && b.visual.kind && b.visual.kind !== 'none' && wvOk(b.visual) ? b.visual : wvGuess(b);
  wvSpecs.push(v);
  const pic = v.kind !== 'steps';
  return `<div class="worked wvk-${v.kind}" data-wv="${wvSpecs.length - 1}"><b>Worked example</b>
    ${pic ? '<div class="wv-pic"></div>' : ''}
    <div class="wv-say" aria-live="polite"></div>
    <div class="wv-ctl"><button type="button" class="btn primary small wv-next">${pic ? 'Next' : 'Next step'}</button>
      <button type="button" class="btn ghost small wv-again">Start over</button></div>
    <ol>${b.steps.map(x => `<li>${esc(x)}</li>`).join('')}</ol></div>`;
}
// Groups (and area squares) build up one at a time with a running total, then students tap to count.
function wvCount(v, s, pic, area) {
  const n = v.a * v.b, it = WV_ITEMS[v.item] ? v.item : 'dot';
  const thing = i => area ? `<button type="button" class="wv-it wv-sq" aria-label="Square ${i + 1}"></button>`
    : `<button type="button" class="wv-it" aria-label="${esc(it)} ${i + 1}"><svg viewBox="0 0 28 28">${WV_ITEMS[it]}</svg></button>`;
  let k = 0;
  pic.innerHTML = area
    ? `<div class="wv-grid" style="grid-template-columns:repeat(${v.b},1fr)">${Array.from({length: v.a}, (_, r) =>
        Array.from({length: v.b}, () => `<span class="${r >= s ? 'wv-wait' : ''}">${thing(k++)}</span>`).join('')).join('')}</div>`
    : `<div class="wv-groups">${Array.from({length: v.a}, (_, g) => `<div class="wv-grp ${g >= s ? 'wv-wait' : ''} ${g === s - 1 ? 'wv-new' : ''}"
        style="grid-template-columns:repeat(${Math.min(v.b, 5)},auto)">${Array.from({length: v.b}, () => thing(k++)).join('')}</div>`).join('')}</div>`;
  const unit = area ? 'square units' : 'in all';
  const sum = Array(s).fill(v.b).join(' + ');
  if (s < v.a) return `${area ? `Row ${s}` : `Group ${s}`}: ${sum}${s > 1 ? ` = <b>${s * v.b}</b>` : ''}`;
  let tapped = 0;
  pic.querySelectorAll('.wv-it').forEach(el => el.onclick = () => {
    if (el.classList.contains('wv-done')) return;
    el.classList.add('wv-done'); el.insertAdjacentHTML('beforeend', `<span class="wv-n">${++tapped}</span>`); sfx.click();
    if (tapped === n) pic.parentElement.querySelector('.wv-say').innerHTML =
      `You counted <b>${n}</b>! ${v.a} × ${v.b} = <b>${n}</b> ${area ? 'square units' : ''}`;
  });
  return `${sum} = <b>${n}</b> ${unit}. So ${v.a} × ${v.b} = <b>${n}</b>.<br><span class="muted">Tap each one to count and check.</span>`;
}
const WV_DRAW = {
  share: {stages: v => Math.floor(v.a / v.b) + 1 + (v.a % v.b ? 1 : 0), draw: (v, s, pic) => {
    const rounds = Math.floor(v.a / v.b), rem = v.a % v.b, last = s === Math.floor(v.a / v.b) + 1 + (rem ? 1 : 0);
    const each = Math.min(s - 1, rounds), left = v.a - each * v.b;
    const ic = `<svg viewBox="0 0 28 28" class="wv-ic">${WV_ITEMS[WV_ITEMS[v.item] ? v.item : 'dot']}</svg>`;
    pic.innerHTML = `<div class="wv-pile">${left ? ic.repeat(left) : '<span class="muted">Nothing left</span>'}</div>
      <div class="wv-groups">${Array.from({length: v.b}, (_, i) => `<div class="wv-plate ${s > 1 && s - 1 <= rounds ? 'wv-new' : ''}"><small>Group ${i + 1}</small><div>${ic.repeat(each)}</div></div>`).join('')}</div>`;
    if (s === 1) return `Share <b>${v.a}</b> equally into <b>${v.b}</b> groups.`;
    if (!last) return `Round ${s - 1}: give 1 to each group. Each group has <b>${each}</b>. ${left} left.`;
    return `${v.a} ÷ ${v.b} = <b>${rounds}</b>${rem ? ` remainder <b>${rem}</b> (too few to give 1 more to every group)` : ''}. Each group gets ${rounds}.`;
  }},
  place_value: {stages: v => wvPlaces(v.a).length + 1, draw: (v, s, pic) => {
    const pl = wvPlaces(v.a);
    pic.innerHTML = `<div class="wv-pv">${pl.map(([p, name, cls, d], i) => `<div class="wv-pvcol ${i >= s ? 'wv-wait' : ''} ${i === s - 1 ? 'wv-new' : ''}">
      <div class="wv-pvblocks">${`<span class="${cls}"></span>`.repeat(d)}</div><small>${d} ${name}</small></div>`).join('')}</div>`;
    if (s <= pl.length) { const [p, name, , d] = pl[s - 1]; return `${d} ${name} = <b>${d * p}</b>`; }
    return `${pl.filter(x => x[3]).map(x => x[3] * x[0]).join(' + ')} = <b>${v.a}</b>`;
  }},
  balance: {stages: v => 2 + (v.b ? 1 : 0) - (v.a === 1 ? 1 : 0), draw: (v, s, pic) => {
    const X = /^[a-z]$/i.test(v.item) ? v.item : 'x', x = (v.c - v.b) / v.a;
    const steps = ['start', ...(v.b ? ['take'] : []), ...(v.a > 1 ? ['split'] : [])], st = steps[s - 1];
    const tok = (t, cls = '') => `<span class="wv-tok ${cls}">${t}</span>`;
    let L = '', R = '';
    if (st === 'start') { L = tok(X, 'x').repeat(v.a) + (v.b ? tok(v.b) : ''); R = tok(v.c); }
    if (st === 'take') { L = tok(X, 'x').repeat(v.a) + tok(v.b, 'gone'); R = tok(v.c - v.b) + tok(v.b, 'gone'); }
    if (st === 'split') { L = tok(X, 'x') + tok(X, 'x gone').repeat(v.a - 1); R = Array.from({length: v.a}, (_, i) => tok(x, i ? 'gone' : '')).join(''); }
    pic.innerHTML = `<div class="wv-scale"><div class="wv-pan">${L}</div><div class="wv-pan">${R}</div></div><div class="wv-beam"></div><div class="wv-fulcrum"></div>`;
    const lhs = `${v.a > 1 ? v.a : ''}${X}`;
    if (st === 'start') return `${lhs}${v.b ? ' + ' + v.b : ''} = ${v.c}. Both sides weigh the same.`;
    if (st === 'take') return `Take away ${v.b} from both sides: <b>${lhs} = ${v.c - v.b}</b>`;
    return `Split both sides into ${v.a} equal groups: <b>${X} = ${x}</b>`;
  }},
  perimeter: {stages: v => wvSides(v).length + 1, draw: (v, s, pic) => {
    const sides = wvSides(v), n = sides.length;
    let pts;
    if (n === 4 && !(v.parts || []).length) {
      const k = Math.min(260 / v.a, 130 / v.b); const w = v.a * k, h = v.b * k, x0 = 170 - w / 2, y0 = 95 - h / 2;
      pts = [[x0, y0 + h], [x0 + w, y0 + h], [x0 + w, y0], [x0, y0]];
    } else pts = sides.map((_, i) => { const t = Math.PI / 2 + Math.PI / n + i * 2 * Math.PI / n; return [170 + 75 * Math.cos(t), 98 + 70 * Math.sin(t)]; });
    let t = `<polygon points="${pts.map(p => p.join(',')).join(' ')}" fill="#eff6ff" stroke="#94a3b8" stroke-width="3"/>`;
    const cx = pts.reduce((a, p) => a + p[0], 0) / n, cy = pts.reduce((a, p) => a + p[1], 0) / n;
    sides.forEach((len, i) => {
      const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % n], mx = (x1 + x2) / 2, my = (y1 + y2) / 2, d = Math.hypot(mx - cx, my - cy) || 1;
      if (i < s) t += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${i === s - 1 && s <= n ? '#F9423A' : '#0038A8'}" stroke-width="5" stroke-linecap="round" ${i === s - 1 ? 'class="wv-draw"' : ''}/>`;
      t += `<text x="${mx + (mx - cx) / d * 16}" y="${my + (my - cy) / d * 16 + 5}" text-anchor="middle" font-size="14" font-weight="700" fill="${i < s ? '#0038A8' : '#94a3b8'}">${wvNum(len)}</text>`;
    });
    pic.innerHTML = `<svg viewBox="0 0 340 196" class="wv-svg" style="max-width:420px" role="img" aria-label="Shape">${t}</svg>`;
    const u = v.item ? ' ' + esc(v.item) : '', done = sides.slice(0, Math.min(s, n)), sum = done.reduce((a, b) => a + b, 0);
    if (s > n) return `Perimeter = ${sides.map(wvNum).join(' + ')} = <b>${wvNum(sum)}</b>${u}`;
    return `Side ${s}: ${done.map(wvNum).join(' + ')}${s > 1 ? ` = <b>${wvNum(sum)}</b>` : ''}`;
  }},
  angle: {stages: v => v.b ? 3 : 2, draw: (v, s, pic) => {
    const big = v.a + v.b > 180, H = big ? 270 : 150, cx = 170, cy = big ? 135 : 130, P = (deg, r) => [cx + r * Math.cos(deg * Math.PI / 180), cy - r * Math.sin(deg * Math.PI / 180)];
    const arc = (from, to, r, col) => { const [x1, y1] = P(from, r), [x2, y2] = P(to, r);
      return `<path d="M${x1} ${y1} A${r} ${r} 0 ${to - from > 180 ? 1 : 0} 0 ${x2} ${y2}" fill="none" stroke="${col}" stroke-width="3" class="wv-draw"/>`; };
    const ray = (deg, col) => { const [x, y] = P(deg, 125); return `<line x1="${cx}" y1="${cy}" x2="${x}" y2="${y}" stroke="${col}" stroke-width="4" stroke-linecap="round"/>`; };
    const lab = (deg, txt, col, r = 58) => { const [x, y] = P(deg, r); return `<text x="${x}" y="${y + 5}" text-anchor="middle" font-size="14" font-weight="700" fill="${col}">${txt}</text>`; };
    let t = ray(0, '#475569');
    if (s >= 2) t += arc(0, v.a, 38, '#0038A8') + ray(v.a, '#0038A8') + lab(v.a / 2, v.a + '°', '#0038A8');
    if (s >= 3) t += arc(v.a, v.a + v.b, 46, '#F9423A') + ray(v.a + v.b, '#F9423A') + lab(v.a + v.b / 2, v.b + '°', '#F9423A', 70);
    t += `<circle cx="${cx}" cy="${cy}" r="5" fill="#475569"/>`;
    pic.innerHTML = `<svg viewBox="0 0 340 ${H}" class="wv-svg" style="max-width:420px" role="img" aria-label="Angle">${t}</svg>`;
    const kind = d => d < 90 ? 'an acute angle (less than 90°)' : d === 90 ? 'a right angle' : d < 180 ? 'an obtuse angle (between 90° and 180°)' : d === 180 ? 'a straight angle' : d === 360 ? 'a full turn' : 'a reflex angle (more than 180°)';
    if (s === 1) return 'Start on the line. This is 0°.';
    if (s === 2) return `Turn <b>${v.a}°</b>. That is ${kind(v.a)}.`;
    return `${v.a}° + ${v.b}° = <b>${v.a + v.b}°</b>. That is ${kind(v.a + v.b)}.`;
  }},
  money: {stages: v => v.parts.length, draw: (v, s, pic) => {
    pic.innerHTML = `<div class="wv-money">${v.parts.map((p, i) => `<span class="${p >= 50 ? 'wv-bill' : 'wv-coin'} ${i >= s ? 'wv-wait' : ''} ${i === s - 1 ? 'wv-new' : ''}">₱${wvNum(p)}</span>`).join('')}</div>`;
    const sum = v.parts.slice(0, s).reduce((a, b) => a + b, 0), m = x => '₱' + (Number.isInteger(x) ? x : x.toFixed(2));
    return `${v.parts.slice(0, s).map(m).join(' + ')}${s > 1 ? ` = <b>${m(sum)}</b>` : ''}${s === v.parts.length ? ' in all' : ''}`;
  }},
  percent: {stages: () => 2, draw: (v, s, pic) => {
    pic.innerHTML = `<div class="wv-hundred">${Array.from({length: 100}, (_, i) => `<span class="${s === 2 && i < v.a ? 'on' : ''}"></span>`).join('')}</div>`;
    if (s === 1) return 'This grid has <b>100</b> small squares. All of them make 1 whole.';
    return `${v.a} out of 100 squares = <b>${v.a}%</b> = ${v.a}/100 = <b>${wvNum(v.a / 100)}</b>`;
  }},
  compare: {stages: () => 3, draw: (v, s, pic) => {
    const [p, q] = v.parts, mx = Math.max(p, q), lo = Math.min(p, q), u = v.item ? ' ' + esc(v.item) : '';
    const row = (val, i) => `<div class="wv-cmp ${i >= s ? 'wv-wait' : ''}"><div class="wv-part ${i === s - 1 ? 'wv-new' : ''}" style="width:${val / mx * 100}%">${wvNum(val)}</div>
      ${s === 3 && val === lo && p !== q ? `<div class="wv-diff" style="width:${(mx - lo) / mx * 100}%">${wvNum(mx - lo)}</div>` : ''}</div>`;
    pic.innerHTML = row(p, 0) + row(q, 1);
    if (s === 1) return `First amount: <b>${wvNum(p)}</b>${u}`;
    if (s === 2) return `Second amount: <b>${wvNum(q)}</b>${u}`;
    return `The difference is the extra part: ${wvNum(mx)} − ${wvNum(lo)} = <b>${wvNum(mx - lo)}</b>${u}`;
  }},
  steps: {stages: (v, box) => box.querySelectorAll('ol li').length, draw: (v, s, pic, box) => {
    const lis = box.querySelectorAll('ol li');
    lis.forEach((li, i) => { li.hidden = i >= s; li.classList.toggle('wv-now', i === s - 1); });
    return lis.length > 1 ? `Step ${s} of ${lis.length}` : '';
  }},
  groups: {stages: v => v.a, draw: (v, s, pic) => wvCount(v, s, pic, false)},
  area: {stages: v => v.a, draw: (v, s, pic) => wvCount(v, s, pic, true)},
  number_line: {stages: v => v.c + 1, draw: (v, s, pic) => {
    const pts = Array.from({length: v.c + 1}, (_, i) => v.a + v.b * i);
    let lo = Math.min(...pts), hi = Math.max(...pts);
    if (lo > 0 && lo <= Math.abs(v.b) * 2) lo = 0;
    const pad = (hi - lo) * 0.06 || 1, W = 600, X = x => 20 + (x - lo + pad) / (hi - lo + 2 * pad) * (W - 40);
    const unit = hi - lo <= 24 && Number.isInteger(v.a) && Number.isInteger(v.b);
    let t = `<line x1="10" y1="90" x2="${W - 10}" y2="90" stroke="#475569" stroke-width="2"/>`;
    if (unit) for (let x = Math.ceil(lo); x <= hi; x++) t += `<line x1="${X(x)}" y1="84" x2="${X(x)}" y2="96" stroke="#94a3b8"/>`
      + (pts.includes(x) || x === 0 ? '' : `<text x="${X(x)}" y="114" text-anchor="middle" font-size="13" fill="#94a3b8">${wvNum(x)}</text>`);
    if (lo <= 0 && hi >= 0 && !pts.includes(0)) t += `<text x="${X(0)}" y="114" text-anchor="middle" font-size="13" fill="#475569">0</text>`;
    pts.forEach((p, i) => { if (i < s) t += `<line x1="${X(p)}" y1="80" x2="${X(p)}" y2="100" stroke="#0038A8" stroke-width="2"/>`
      + `<text x="${X(p)}" y="116" text-anchor="middle" font-size="16" font-weight="700" fill="${i === s - 1 && i ? '#F9423A' : '#0038A8'}">${wvNum(p)}</text>`; });
    for (let i = 1; i < s; i++) {
      const x1 = X(pts[i - 1]), x2 = X(pts[i]), last = i === s - 1, col = last ? '#F9423A' : '#0038A8';
      const h = Math.min(60, 18 + Math.abs(x2 - x1) * 0.35);
      t += `<path d="M${x1} 86 Q${(x1 + x2) / 2} ${86 - h * 2} ${x2} 86" fill="none" stroke="${col}" stroke-width="3" ${last ? 'class="wv-draw"' : ''}/>`
        + `<text x="${(x1 + x2) / 2}" y="${82 - h}" text-anchor="middle" font-size="13" fill="${col}">${v.b > 0 ? '+' : ''}${wvNum(v.b)}</text>`;
    }
    pic.innerHTML = `<svg viewBox="0 0 ${W} 124" class="wv-svg" role="img" aria-label="Number line">${t}</svg>`;
    if (s === 1) return `Start at <b>${wvNum(v.a)}</b>.`;
    const ops = pts.slice(1, s).map(() => (v.b > 0 ? ' + ' : ' − ') + wvNum(Math.abs(v.b))).join('');
    return `${wvNum(v.a)}${ops} = <b>${wvNum(pts[s - 1])}</b>`;
  }},
  bar: {stages: v => v.parts.length + 1, draw: (v, s, pic) => {
    const tot = v.parts.reduce((x, y) => x + y, 0), u = v.item ? ' ' + esc(v.item) : '';
    pic.innerHTML = `<div class="wv-bar">${v.parts.map((p, i) => `<div class="wv-part ${i >= s ? 'wv-wait' : ''} ${i === s - 1 ? 'wv-new' : ''}"
        style="flex:${Math.max(p, tot * 0.08)}">${wvNum(p)}</div>`).join('')}</div>
      <div class="wv-brace ${s > v.parts.length ? '' : 'wv-wait'}"><span>Total: ${s > v.parts.length ? wvNum(tot) + u : '?'}</span></div>`;
    if (s > v.parts.length) return `${v.parts.map(wvNum).join(' + ')} = <b>${wvNum(tot)}</b>${u}`;
    return `Part ${s}: <b>${wvNum(v.parts[s - 1])}</b>${u}`;
  }},
  fraction: {stages: () => 3, draw: (v, s, pic) => {
    if (v.item === 'circle') {
      let t = `<circle cx="80" cy="80" r="70" fill="#f6ead4" stroke="#0038A8" stroke-width="3"/>`;
      for (let i = 0; i < v.b && s > 1; i++) {
        const A = d => [80 + 70 * Math.sin(d), 80 - 70 * Math.cos(d)], a1 = i * 2 * Math.PI / v.b, a2 = (i + 1) * 2 * Math.PI / v.b, [x1, y1] = A(a1), [x2, y2] = A(a2);
        if (s === 3 && i < v.a) t += v.b === 1 ? `<circle cx="80" cy="80" r="70" fill="#F9423A"/>` : `<path d="M80 80L${x1} ${y1}A70 70 0 ${a2 - a1 > Math.PI ? 1 : 0} 1 ${x2} ${y2}Z" fill="#F9423A" class="wv-new"/>`;
        if (v.b > 1) t += `<line x1="80" y1="80" x2="${x1}" y2="${y1}" stroke="#0038A8" stroke-width="2.5"/>`;
      }
      pic.innerHTML = `<svg viewBox="0 0 160 160" class="wv-svg" style="max-width:180px" role="img" aria-label="Fraction circle">${t}</svg>`;
    } else {
    const cells = s === 1 ? 1 : v.b;
    pic.innerHTML = `<div class="wv-frac">${Array.from({length: cells}, (_, i) =>
      `<span class="${s === 3 && i < v.a ? 'on' : ''}">${s > 1 ? `<small>1/${v.b}</small>` : ''}</span>`).join('')}</div>`;
    }
    if (s === 1) return 'This bar is <b>1 whole</b>.';
    if (s === 2) return `Cut it into <b>${v.b}</b> equal parts. Each part is <b>1/${v.b}</b>.`;
    return `Shade <b>${v.a}</b> of the ${v.b} parts. That is <b>${v.a}/${v.b}</b>.`;
  }},
};
const WV_HINT = {groups: 'to add the next group', area: 'to add the next row', number_line: 'to make the next jump',
  bar: 'to add the next part', share: 'to share one more round', place_value: 'to add the next place', balance: 'for the next step',
  perimeter: 'to add the next side', angle: 'to turn', money: 'to add the next coin or bill', percent: 'to shade the squares',
  compare: 'to add the next bar', fraction: 'for the next step', steps: 'to see the next step'};
function wireWorked(root) {
  root.querySelectorAll('.worked[data-wv]').forEach(box => {
    const v = wvSpecs[+box.dataset.wv], R = v && WV_DRAW[v.kind];
    if (!R) return;
    const pic = box.querySelector('.wv-pic'), say = box.querySelector('.wv-say'),
      next = box.querySelector('.wv-next'), again = box.querySelector('.wv-again'), total = R.stages(v, box);
    let s = 1;
    const draw = () => {
      say.innerHTML = R.draw(v, s, pic, box) + (s < total ? `<div class="wv-hint">Press <b>${next.textContent}</b> ${WV_HINT[v.kind] || 'to see the next step'}.</div>` : '');
      next.hidden = s >= total; again.hidden = s === 1;
    };
    next.onclick = () => { s++; draw(); sfx.click(); };
    again.onclick = () => { s = 1; draw(); };
    draw();
  });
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
    if (!on && typeof Lockdown !== 'undefined') Lockdown.trip('fullscreen');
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
// ---------- lockdown: stay in the game ----------
// While a chapter (or the final journal, boss and quiz) is being played, leaving the tab or app,
// or leaving full screen, restarts that part from where it began. A web page cannot block
// screenshots, so this only makes copying harder: no selecting, copying, right-click or printing,
// and the questions blur while the window is not in focus. Off when one screen is projected for a
// whole class or for teams, since the teacher drives it.
// The teacher picks the mode per game: "off"; "warn" (leaving is counted and the student is asked to
// come back); "strict" (the default: lessons and practice only warn, but in a chapter quiz or the
// final quiz the 3rd time the student leaves restarts that quiz). Students the teacher exempts get "off".
const LOCK_MODE = ['off', 'warn', 'strict'].includes(G.lockdown) ? G.lockdown : 'strict';
const Lockdown = {
  enabled: LOCK_MODE !== 'off' && (!!window.PLAYER_NAME || !TEAM_MODE && !/^whole/i.test(G.play_mode || '')),
  part: null, // {chapter: index or 'final', quiz: try number while in a quiz, warnings, saved}
  tripping: false,
  guard(chapter) {
    if (!this.enabled) return;
    this.part = {chapter, quiz: 0, warnings: 0, saved: null};
    document.documentElement.classList.add('lockdown');
  },
  // A quiz starts: remember the game as it is, so a restart puts the quiz back to its start.
  quiz(ci, attempt) {
    if (!this.enabled) return;
    const chapter = ci === null ? 'final' : ci;
    this.part = {chapter, quiz: attempt, warnings: 0,
                 saved: JSON.parse(JSON.stringify(snapshot(ci === null ? CHAPTERS.length : ci)))};
    document.documentElement.classList.add('lockdown');
  },
  quizDone() { if (this.part) { this.part.quiz = 0; this.part.saved = null; } },
  release() { this.part = null; document.documentElement.classList.remove('lockdown', 'privacy-blur'); },
  trip(reason) {
    if (!this.part || this.tripping) return;
    this.tripping = true;
    setTimeout(() => { this.tripping = false; }, 300);
    state.left = (state.left || 0) + 1;
    const how = reason === 'fullscreen' ? 'You left full screen' : reason === 'keys' ? 'Screenshots are not allowed' : 'You left the game';
    const strictQuiz = LOCK_MODE === 'strict' && this.part.quiz && this.part.saved;
    if (!strictQuiz || ++this.part.warnings < 3) return this.warn(how, strictQuiz ? 3 - this.part.warnings : 0);
    const {chapter, quiz, saved} = this.part;
    const left = state.left;
    this.part = null;
    if (typeof stopActiveGame === 'function') stopActiveGame();
    clearInterval(clockId); Narrator.stop();
    restore(saved);
    state.left = left;
    const which = chapter === 'final' ? 'The final quiz' : `The Chapter ${chapter + 1} quiz`;
    screen(`<div class="lockdown-note"><div class="medal">${ICON.bolt}</div><h2>${how}.</h2><p class="big-line">${which} starts again.</p>
      <p>You left the quiz 3 times, so it starts over to keep it fair. Your points go back to what you had
      when the quiz began. Your teacher can see how many times you left.</p>
      <button class="btn primary big" id="relock">Go back to full screen and restart the quiz</button></div>`, 'lockdown-screen');
    document.documentElement.classList.remove('lockdown', 'privacy-blur');
    sfx.wrong();
    byId('relock').onclick = () => { sfx.click(); Focus.enter(); quizIntro(chapter === 'final' ? null : chapter, quiz); };
  },
  // A gentle notice over the game: nothing is lost.
  warn(how, chancesLeft) {
    document.querySelector('.lockdown-warn')?.remove();
    const box = document.createElement('div');
    box.className = 'lockdown-warn';
    box.setAttribute('role', 'alertdialog');
    box.innerHTML = `<div class="lockdown-note"><h2>${how}. Stay in the game, please.</h2>
      <p>${chancesLeft ? `If you leave the quiz ${chancesLeft === 1 ? 'one more time' : `${chancesLeft} more times`}, it starts over.`
        : 'Your teacher can see how many times you left.'}</p>
      <button class="btn primary big">Keep playing</button></div>`;
    document.body.appendChild(box);
    box.querySelector('button').onclick = () => { sfx.click(); Focus.enter(); box.remove(); };
    box.querySelector('button').focus();
  },
};
document.addEventListener('visibilitychange', () => { if (document.hidden) Lockdown.trip('away'); });
window.addEventListener('blur', () => { if (Lockdown.part) document.documentElement.classList.add('privacy-blur'); });
window.addEventListener('focus', () => document.documentElement.classList.remove('privacy-blur'));
['copy', 'cut', 'contextmenu', 'dragstart'].forEach(ev => document.addEventListener(ev, e => {
  if (Lockdown.part && !(ev === 'contextmenu' && /^(INPUT|TEXTAREA)$/.test(e.target.tagName))) e.preventDefault();
}));
document.addEventListener('keydown', e => {
  if (!Lockdown.part) return;
  const k = (e.key || '').toLowerCase();
  if (k === 'printscreen' || (e.metaKey && e.shiftKey && ['3', '4', '5', 's'].includes(k))) { e.preventDefault(); return Lockdown.trip('keys'); }
  if ((e.ctrlKey || e.metaKey) && ['c', 'x', 'p', 's', 'u', 'a'].includes(k) && !/^(INPUT|TEXTAREA)$/.test(e.target.tagName)) e.preventDefault();
}, true);
document.addEventListener('keyup', e => { if (Lockdown.part && (e.key || '').toLowerCase() === 'printscreen') Lockdown.trip('keys'); });
window.addEventListener('beforeprint', () => { if (Lockdown.part) Lockdown.trip('keys'); });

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
  maze_chase: ['Habulan sa Barangay', 'Learn first, then guide the carabao through the maze, dodge the chickens and eat the right answer.'],
  jeepney_rush: ['Jeepney Rush', 'Learn first, then steer the jeepney into the lane with the right answer.'],
  tindahan: ['Tindahan', 'Learn first, then help at the sari-sari store: pay and give change with real pesos.'],
  manipulatives: ['Manipulatives', 'Learn first, then build each answer with walis tingting or by cutting a bibingka.'],
  anggulo: ['Anggulo', 'Learn first, then turn the arm on the protractor to make each angle.'],
  number_jump: ['Lukso sa Number Line', 'Learn first, then show the frog where to jump on the number line.'],
  geoboard: ['Bakod (geoboard)', 'Learn first, then stretch a band around the pegs to build each shape.'],
  bayong: ['Ulan ng Barya', 'Learn first, then catch the falling coins and bills to fill your bayong with the exact amount.'],
  abakus: ['Abakus at Tsokolate', 'Learn first, then slide abacus beads or break chocolate bars to build each answer.'],
  pamaypay: ['Pamaypay', 'Learn first, then open the folding fan section by section to make each angle.'],
  niyog: ['Akyat sa Niyog', 'Learn first, then climb the coconut tree to the right number.'],
  baldosa: ['Baldosa', 'Learn first, then lay floor tiles to build each floor.'],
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
    log: state.log, quizzes: state.quizzes, journal: [...journal], left: state.left || 0};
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
    log: d.log || [], quizzes: d.quizzes || [], left: d.left || 0});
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
    : window.PLAYER_NAME  // signed-in students play under their account name, so the leaderboards show who they are
      ? `<div class="teams-setup player-hello"><h3>Ready, <b>${esc(window.PLAYER_NAME)}</b>?</h3></div>`
      : `<div class="teams-setup"><h3>Enter your name, hero</h3><input class="team-name" placeholder="Your name" maxlength="20"></div>`;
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
    ${saved ? `<div class="resume-box"><h3>Welcome back${window.PLAYER_NAME ? ', ' + esc(window.PLAYER_NAME) : saved.teams?.[0] && !TEAM_MODE ? ', ' + esc(saved.teams[0].name) : ''}!</h3>
      <p>You finished Chapter ${saved.chapter} of ${CHAPTERS.length}${saved.teams?.[0] ? ` with <b>${saved.teams[0].score}</b> points` : ''}.
      Your progress is saved.</p>
      <button class="btn primary big" id="resume">${saved.chapter < CHAPTERS.length ? `Continue from Chapter ${saved.chapter + 1}` : 'Continue to the field journal'}</button>
      <button class="btn ghost small" id="restart">Start over from the beginning</button></div>` : teamInputs}
    <div id="hof-preview"></div>
    ${saved ? '' : '<button class="btn primary big" id="go">Begin the story</button>'}
    ${Lockdown.enabled ? `<p class="muted fs-note"><b>Stay in the game:</b> your teacher can see when you switch tabs or apps, leave full screen or take screenshots.${LOCK_MODE === 'strict' ? ' Leaving a quiz 3 times starts that quiz over.' : ''}</p>` : ''}
    <p class="muted fs-note">The game opens in full screen so nothing distracts you. Press <b>Esc</b> or <b>Exit full screen</b> (top right) to leave.</p>`, 'title-screen');
  loadHallOfFame().then(list => {
    if (list.length) document.getElementById('hof-preview').innerHTML =
      `<p class="muted">Score to beat: <b>${list[0].score}</b> by ${esc(list[0].name)}</p>`;
  });
  lastLine = {text: `${G.title}. ${G.story_intro} ${G.guide ? GUIDE.name + ' says: ' + GUIDE.greeting : ''}`, opts: {}};
  if (saved) {
    document.getElementById('resume').onclick = () => {
      sfx.click(); Focus.enter(); restore(saved);
      if (window.PLAYER_NAME && state.teams?.[0]) { state.teams[0].name = window.PLAYER_NAME; renderScores(); }
      showChapter(saved.chapter);
    };
    document.getElementById('restart').onclick = () => { saveProgress(null); start(); };
    return;
  }
  document.getElementById('go').onclick = () => {
    Focus.enter();
    state.teams = window.PLAYER_NAME ? [{name: window.PLAYER_NAME, score: 0}]
      : [...document.querySelectorAll('.team-name')].map((i, n) =>
        ({name: i.value.trim() || (TEAM_MODE ? `Team ${n + 1}` : 'Hero'), score: 0}));
    sfx.click();
    showChapter(0);
  };
}

function showChapter(ci) {
  Lockdown.release();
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
  document.getElementById('read').onclick = () => { sfx.click(); Narrator.stop(); Focus.enter(); Lockdown.guard(ci); playBeat(ci, 0); };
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
    if (C.game_type === 'jeepney_rush' && hasChoices) return jeepneyQuestion(q, o, next);
    if (C.game_type === 'maze_chase' && hasChoices) return mazeQuestion(q, o, next);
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
        ${workedBox(b)}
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
  wireWorked(stage);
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

// Typing a word or definition is slow for many students, so a quiz never asks for one:
// a typed-word question becomes multiple choice, with wrong options taken from the lesson's own math words.
function wordChoices(q, ci) {
  if (q.type !== 'fill_blank' || !/[A-Za-z]/.test(q.answer || '')) return q;
  const norm = t => String(t || '').trim().toLowerCase();
  const words = list => list.map(t => String(t || '').trim()).filter(t => t && t.length <= 40 && /[A-Za-z]/.test(t) && !/[\d\\=]/.test(t) && norm(t) !== norm(q.answer));
  const chapterWords = C => [...C.beats.map(b => b.key_term), ...C.beats.filter(b => b.question_type === 'fill_blank').map(b => b.answer),
    ...(C.quiz || []).filter(x => x.type === 'fill_blank').map(x => x.answer)];
  const near = ci === null || ci === undefined ? [] : words(chapterWords(CHAPTERS[ci]));
  const far = words([...CHAPTERS.flatMap(chapterWords), ...(G.final_quiz || []).filter(x => x.type === 'fill_blank').map(x => x.answer),
    ...(G.matching_round || []).map(m => m.left || m.term || '').filter(t => /^[A-Za-z][A-Za-z\s-]*$/.test(t))]);
  const pick = [];
  for (const t of [...shuffle(near), ...shuffle(far)]) if (pick.length < 3 && !pick.some(p => norm(p) === norm(t))) pick.push(t);
  if (pick.length < 2) return q;  // not enough math words in this game to make fair options
  const lower = /^[a-z]/.test(q.answer.trim());  // same capital letters as the answer, so case never gives it away
  pick.forEach((t, i) => { pick[i] = (lower ? t[0].toLowerCase() : t[0].toUpperCase()) + t.slice(1); });
  return {...q, type: 'multiple_choice', choices: shuffle([q.answer.trim(), ...pick]), answer: q.answer.trim()};
}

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
    const qs = (attempt > 1 ? shuffle(list) : list).map(q => ({...wordChoices(q, final ? null : ci),
      skill: q.skill || (final ? 'Final quiz' : chTitle(C))}));
    const run = {correct: 0};
    Lockdown.quiz(ci, attempt);
    const ask = i => {
      if (i >= qs.length) { Lockdown.quizDone(); return quizResult(ci, attempt, run.correct, qs.length); }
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
        ${workedBox(b)}
      </div>`).join('')}
    <div class="recap"><h3>Remember</h3><ul>${C.recap.map(r => `<li>${esc(r)}</li>`).join('')}</ul></div>
    <button class="btn primary big" id="retake">I'm ready: retake the quiz</button>`, 'lesson-screen');
  wireWorked(stage);
  stage.querySelectorAll('.simpler-btn').forEach(b => b.onclick = () => { byId('simpler-' + b.dataset.i).hidden = false; b.remove(); });
  byId('retake').onclick = () => quizIntro(ci, attempt);
}

function afterJournal() {
  if (G.final_quiz && G.final_quiz.length) return quizIntro(null, 1);
  showBossIntro();
}

function chapterComplete(ci) {
  Lockdown.release();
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
  q = fitManip(q);
  MANIP_GAME = themeClass(opts).replace(' theme-', '');
  const t0 = Date.now();
  let hintUsed = false, tries = 0, locked = false, firstWrong = '', timedOut = false;
  const limit = timeFor(q);
  const letters = 'ABCD';
  const shown = q.type === 'true_false' ? q.choices : shuffle(q.choices);

  const answerUI = usesManip(q) ? manipUI(q)
    : q.type === 'number_line' ? numberLineUI(q)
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
    <div id="feedback"></div>`, opts.boss ? 'boss-fight' : 'question-screen' + themeClass(opts));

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
      byId('manip')?.classList.add('tried');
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
    logAnswer(q, opts, isRight, tries, secs, hintUsed, firstWrong, (t => MANIP_GAMES.includes(t) ? t : 'quest')(themeClass(opts).replace(' theme-', '')));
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
    if (usesManip(q)) {
      byId('manip').classList.add('locked'); byId('mcheck').disabled = true;
      byId('manip').querySelectorAll('button').forEach(b => { b.disabled = true; });
      if (!isRight && manipReveal) manipReveal();
    }
    if (q.type === 'number_line' && !usesManip(q)) {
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
  if (usesManip(q)) wireManip(q, (ok, given) => finish(ok, given));
  else if (q.type === 'number_line')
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
    const was = idx;
    idx = Math.round(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * L.n);
    mark.style.left = 100 * idx / L.n + '%';
    if (was !== idx) { mark.classList.remove('hop'); void mark.offsetWidth; mark.classList.add('hop'); }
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

// ---------- hands-on answers: money, walis tingting, bibingka, angles, geoboard ----------
// Each kind draws its own tools inside #manip and calls onCheck(isRight, whatTheStudentMade).
// askOne treats them like any other question (hints, re-teach, half points, the dashboard).
const MANIP_TYPES = ['money', 'build', 'angle', 'area_shape', 'perimeter_shape'];
const MANIP_GAMES = ['tindahan', 'manipulatives', 'anggulo', 'number_jump', 'geoboard',
                     'bayong', 'abakus', 'pamaypay', 'niyog', 'baldosa'];
let MANIP_GAME = ''; // the chapter's game type while a question is shown (picks the tools)
const usesManip = q => MANIP_TYPES.includes(q.type) || (q.type === 'number_line' && MANIP_GAME === 'niyog');
let manipReveal = null; // shows the right answer after the last try

// A question whose answer does not suit its tools is asked as a typed number instead.
function fitManip(q) {
  if (!MANIP_TYPES.includes(q.type)) return q;
  const a = toNum(q.answer), frac = String(q.answer).replace(/\s/g, '').match(/^(\d+)\/(\d+)$/);
  const ok = q.type === 'money' ? Number.isInteger(a) && a >= 1 && a <= 5000
    : q.type === 'build' ? (Number.isInteger(a) && a >= 0 && a <= 999) || (frac && +frac[2] >= 2 && +frac[2] <= 12 && +frac[1] <= 3 * +frac[2])
    : q.type === 'angle' ? a >= 1 && a <= 360
    : a > 0 && a <= 80 && Number.isInteger(a * 2);
  return ok ? q : {...q, type: 'number'};
}
const mWrap = (kind, inner, note) => `<div class="manip manip-${kind}" id="manip">${inner}
  ${note ? `<p class="m-note" id="mnote">${note}</p>` : '<p class="m-note" id="mnote"></p>'}
  <div class="m-actions"><button class="btn ghost small" id="mclear" type="button">Start over</button>
  <button class="btn primary" id="mcheck" type="button" disabled>Check</button></div></div>`;
const baldosaFits = q => MANIP_GAME === 'baldosa' && !/triangle|trapezoid|parallelogram|rhombus|kite/i.test(q.question);
function manipUI(q) {
  const g = MANIP_GAME;
  if (q.type === 'number_line') return niyogUI(q);
  if (q.type === 'money') return g === 'bayong' ? bayongUI(q) : moneyUI(q);
  if (q.type === 'build') return /\//.test(q.answer) ? (g === 'abakus' ? tsokolateUI(q) : bibingkaUI(q)) : (g === 'abakus' ? abakusUI(q) : tingtingUI(q));
  if (q.type === 'angle') return g === 'pamaypay' ? pamaypayUI(q) : angleUI(q);
  return baldosaFits(q) ? baldosaUI(q) : geoUI(q);
}
function wireManip(q, onCheck) {
  manipReveal = null;
  const locked = () => byId('manip').classList.contains('locked');
  const g = MANIP_GAME;
  if (q.type === 'number_line') return wireNiyog(q, onCheck, locked);
  if (q.type === 'money') return g === 'bayong' ? wireBayong(q, onCheck, locked) : wireMoney(q, onCheck, locked);
  if (q.type === 'build') return /\//.test(q.answer) ? (g === 'abakus' ? wireTsokolate(q, onCheck, locked) : wireBibingka(q, onCheck, locked))
    : (g === 'abakus' ? wireAbakus(q, onCheck, locked) : wireTingting(q, onCheck, locked));
  if (q.type === 'angle') return g === 'pamaypay' ? wirePamaypay(q, onCheck, locked) : wireAngle(q, onCheck, locked);
  return baldosaFits(q) ? wireBaldosa(q, onCheck, locked) : wireGeo(q, onCheck, locked);
}
function mNote(text, bad) { const n = byId('mnote'); if (n) { n.textContent = text; n.classList.toggle('bad', !!bad); } }

// --- Tindahan: pay with Philippine coins and bills ---
const PESO = [1, 5, 10, 20, 50, 100, 200, 500, 1000];
const pesoHTML = v => `<span class="peso ${v <= 20 ? 'coin' : 'bill'} p${v}"><b>${v}</b><small>${v === 1 ? 'piso' : 'piso'}</small></span>`;
function moneyUI(q) {
  const a = toNum(q.answer), set = PESO.filter(v => v <= Math.max(100, a));
  return mWrap('money', `<div class="m-store"><div class="awning"></div><b>Tindahan</b></div>
    <p class="muted">Tap the money to put it on the counter. Tap money on the counter to take it back.</p>
    <div class="m-tray">${set.map(v => `<button type="button" class="m-pick" data-v="${v}" aria-label="${v} pesos">${pesoHTML(v)}</button>`).join('')}</div>
    <div class="m-counter" id="mcounter"></div>
    <div class="m-total">On the counter: <b id="mtotal">0</b> pesos</div>`);
}
function wireMoney(q, onCheck, locked) {
  let pile = [];
  const draw = () => {
    const total = pile.reduce((s, v) => s + v, 0);
    byId('mcounter').innerHTML = pile.length ? [...pile].sort((x, y) => y - x).map(v =>
      `<button type="button" class="m-on" data-v="${v}">${pesoHTML(v)}</button>`).join('') : '<span class="m-empty">The counter is empty</span>';
    byId('mtotal').textContent = total;
    byId('mcheck').disabled = !pile.length || locked();
    byId('mcounter').querySelectorAll('.m-on').forEach(b => b.onclick = () => {
      if (locked()) return;
      pile.splice(pile.indexOf(+b.dataset.v), 1); sfx.click(); draw();
    });
  };
  byId('manip').querySelectorAll('.m-pick').forEach(b => b.onclick = () => {
    if (locked() || pile.length >= 40) return;
    pile.push(+b.dataset.v); tone([1500, 1900], 0.05, 'triangle', 0.08); draw();
  });
  byId('mclear').onclick = () => { if (!locked()) { pile = []; draw(); } };
  byId('mcheck').onclick = () => {
    const total = pile.reduce((s, v) => s + v, 0);
    onCheck(numMatches(String(total), q.answer), `${total} pesos`);
  };
  manipReveal = () => {
    let left = Math.round(toNum(q.answer)); const parts = [];
    for (const v of [...PESO].reverse()) while (left >= v) { parts.push(v); left -= v; }
    mNote(`One way to pay ${q.answer} pesos: ${parts.join(' + ')}.`);
  };
  draw();
}

// --- Manipulatives: walis tingting sticks, bundles of ten and rafts of a hundred ---
const TT = {
  1: '<svg viewBox="0 0 8 60" class="tt tt1"><rect x="2" y="1" width="4" height="58" rx="2" fill="#d6ad6b" stroke="#7c5a2a" stroke-width="1"/></svg>',
  10: `<svg viewBox="0 0 40 60" class="tt tt10">${Array.from({length: 10}, (_, i) =>
        `<rect x="${1.5 + i * 3.7}" y="1" width="3" height="58" rx="1.5" fill="#d6ad6b" stroke="#7c5a2a" stroke-width=".8"/>`).join('')}
        <rect x="0" y="26" width="40" height="7" rx="2" fill="#dc2626" stroke="#7f1d1d" stroke-width="1"/></svg>`,
  100: `<svg viewBox="0 0 64 64" class="tt tt100"><rect x="1" y="1" width="62" height="62" rx="4" fill="#e8c88f" stroke="#7c5a2a" stroke-width="1.5"/>
        ${Array.from({length: 9}, (_, i) => `<line x1="${7.2 + i * 6.2}" y1="3" x2="${7.2 + i * 6.2}" y2="61" stroke="#a0773e" stroke-width="1"/>`).join('')}
        <rect x="1" y="14" width="62" height="6" fill="#2563eb"/><rect x="1" y="44" width="62" height="6" fill="#2563eb"/></svg>`,
};
const TT_NAME = {100: ['raft', 'rafts', 'Hundreds'], 10: ['bundle', 'bundles', 'Tens'], 1: ['stick', 'sticks', 'Ones']};
function tingtingUI(q) {
  return mWrap('tingting', `<p class="muted">Build the number with walis tingting. Tap a picture to add it. Tap a piece on the mat to take it away.</p>
    <div class="tt-src">${[100, 10, 1].map(v => `<button type="button" class="tt-add" data-v="${v}">${TT[v]}<span>+ ${v === 1 ? '1 stick' : v === 10 ? '1 bundle (10)' : '1 raft (100)'}</span></button>`).join('')}</div>
    <div class="tt-mat">${[100, 10, 1].map(v => `<div class="tt-col"><div class="tt-head">${TT_NAME[v][2]}</div>
      <div class="tt-pile" id="tt${v}"></div><div class="tt-count" id="ttc${v}">0</div></div>`).join('')}</div>
    <div class="tt-trade">
      <button type="button" class="btn small" id="tie10">Tie 10 sticks into a bundle</button>
      <button type="button" class="btn small" id="untie10">Open a bundle into 10 sticks</button>
      <button type="button" class="btn small" id="tie100">Tie 10 bundles into a raft</button>
      <button type="button" class="btn small" id="untie100">Open a raft into 10 bundles</button></div>`);
}
function wireTingting(q, onCheck, locked) {
  const n = {100: 0, 10: 0, 1: 0};
  const value = () => 100 * n[100] + 10 * n[10] + n[1];
  const draw = () => {
    for (const v of [100, 10, 1]) {
      byId('tt' + v).innerHTML = Array.from({length: n[v]}, () => `<button type="button" class="tt-piece" data-v="${v}">${TT[v]}</button>`).join('');
      byId('ttc' + v).textContent = `${n[v]} ${n[v] === 1 ? TT_NAME[v][0] : TT_NAME[v][1]}`;
      byId('tt' + v).querySelectorAll('.tt-piece').forEach(b => b.onclick = () => { if (!locked()) { n[v]--; sfx.click(); draw(); } });
    }
    byId('tie10').hidden = n[1] < 10; byId('untie10').hidden = n[10] < 1 || n[1] >= 10;
    byId('tie100').hidden = n[10] < 10; byId('untie100').hidden = n[100] < 1 || n[10] >= 10;
    byId('mcheck').disabled = value() === 0 && toNum(q.answer) !== 0 || locked();
  };
  byId('tie10').onclick = () => { if (!locked() && n[1] >= 10) { n[1] -= 10; n[10]++; sfx.click(); draw(); } };
  byId('untie10').onclick = () => { if (!locked() && n[10] >= 1) { n[10]--; n[1] += 10; sfx.click(); draw(); } };
  byId('tie100').onclick = () => { if (!locked() && n[10] >= 10) { n[10] -= 10; n[100]++; sfx.click(); draw(); } };
  byId('untie100').onclick = () => { if (!locked() && n[100] >= 1) { n[100]--; n[10] += 10; sfx.click(); draw(); } };
  byId('manip').querySelectorAll('.tt-add').forEach(b => b.onclick = () => {
    const v = +b.dataset.v;
    if (locked() || n[v] >= 19) return;
    n[v]++; tone([700], 0.05, 'triangle', 0.08); draw();
  });
  byId('mclear').onclick = () => { if (!locked()) { n[100] = n[10] = n[1] = 0; draw(); } };
  byId('mcheck').onclick = () => onCheck(value() === Math.round(toNum(q.answer)),
    `${value()} (${n[100]} hundreds, ${n[10]} tens, ${n[1]} ones)`);
  manipReveal = () => {
    const a = Math.round(toNum(q.answer));
    mNote(`${a} = ${Math.floor(a / 100)} raft${Math.floor(a / 100) === 1 ? '' : 's'} (hundreds), ${Math.floor(a / 10) % 10} bundle${Math.floor(a / 10) % 10 === 1 ? '' : 's'} (tens) and ${a % 10} stick${a % 10 === 1 ? '' : 's'} (ones).`);
  };
  draw();
}

// --- Manipulatives: cut and color a bibingka to show a fraction ---
function bibingkaUI(q) {
  return mWrap('bibingka', `<p class="muted">Choose how many equal parts to cut, then tap the parts to color them.</p>
    <div class="bb-cut"><button type="button" class="btn small" id="bbless">Fewer parts</button>
      <span>Cut into <b id="bbn">1</b> equal part<span id="bbs"></span></span>
      <button type="button" class="btn small" id="bbmore">More parts</button></div>
    <div class="bb-row" id="bbrow"></div>`);
}
function wireBibingka(q, onCheck, locked) {
  const target = toNum(q.answer), wholes = Math.max(1, Math.ceil(target - 1e-9));
  let parts = 1, shaded = new Set();
  const wedge = (k, n) => {
    if (n === 1) return '<circle cx="60" cy="60" r="52"/>';
    const a0 = -Math.PI / 2 + 2 * Math.PI * k / n, a1 = a0 + 2 * Math.PI / n;
    const p = a => `${(60 + 52 * Math.cos(a)).toFixed(2)} ${(60 + 52 * Math.sin(a)).toFixed(2)}`;
    return `<path d="M60 60 L${p(a0)} A52 52 0 ${n === 2 ? 0 : 0} 1 ${p(a1)} Z"/>`;
  };
  const draw = () => {
    byId('bbn').textContent = parts; byId('bbs').textContent = parts === 1 ? '' : 's';
    byId('bbrow').innerHTML = Array.from({length: wholes}, (_, w) => `<svg viewBox="0 0 120 120" class="bb">
      <circle cx="60" cy="60" r="56" fill="#7c2d12"/>${Array.from({length: parts}, (_, k) => {
        const id = w * parts + k, on = shaded.has(id);
        return `<g class="bb-part ${on ? 'on' : ''}" data-id="${id}" fill="${on ? '#f59e0b' : '#fde7b0'}" stroke="#7c2d12" stroke-width="2">${wedge(k, parts)}</g>`;
      }).join('')}<circle cx="60" cy="60" r="3" fill="#7c2d12"/></svg>`).join('');
    byId('bbrow').querySelectorAll('.bb-part').forEach(g => g.onclick = () => {
      if (locked()) return;
      const id = +g.dataset.id; shaded.has(id) ? shaded.delete(id) : shaded.add(id); sfx.click(); draw();
    });
    byId('mcheck').disabled = locked() || parts < 2;
    mNote(parts < 2 ? 'First cut the bibingka into equal parts.' : `Colored: ${shaded.size} of ${parts} parts${wholes > 1 ? ' in each bibingka' : ''}.`);
  };
  const setParts = k => { if (locked()) return; parts = Math.max(1, Math.min(12, k)); shaded = new Set(); sfx.click(); draw(); };
  byId('bbless').onclick = () => setParts(parts - 1);
  byId('bbmore').onclick = () => setParts(parts + 1);
  byId('mclear').onclick = () => { if (!locked()) { shaded = new Set(); draw(); } };
  byId('mcheck').onclick = () => onCheck(parts >= 2 && Math.abs(shaded.size / parts - target) < 1e-9, `${shaded.size}/${parts}`);
  manipReveal = () => {
    const [a, b] = String(q.answer).replace(/\s/g, '').split('/');
    mNote(`To show ${a}/${b}: cut each bibingka into ${b} equal parts and color ${a} of them.`);
  };
  draw();
}

// --- Anggulo: turn a ray on a protractor ---
function angleUI(q) {
  const full = toNum(q.answer) > 180;
  return mWrap('angle', `<p class="muted">Drag the blue arm (or use the buttons) to make the angle, then check.</p>
    <svg viewBox="${full ? '0 0 320 320' : '0 0 320 196'}" class="ang ${full ? 'full' : ''}" id="ang"></svg>
    <div class="ang-nudge"><button type="button" class="btn small" data-d="-5">-5</button><button type="button" class="btn small" data-d="-1">-1</button>
      <button type="button" class="btn small" data-d="1">+1</button><button type="button" class="btn small" data-d="5">+5</button></div>`);
}
function wireAngle(q, onCheck, locked) {
  const svg = byId('ang'), full = svg.classList.contains('full');
  const cx = 160, cy = full ? 160 : 180, R = full ? 140 : 150;
  let deg = 0, moved = false, reveal = null;
  const pt = (d, r) => [cx + r * Math.cos(-d * Math.PI / 180), cy + r * Math.sin(-d * Math.PI / 180)];
  const draw = () => {
    let t = '';
    if (full) t += `<circle cx="${cx}" cy="${cy}" r="${R}" fill="#eef4ff" stroke="#93c5fd" stroke-width="2"/>`;
    else t += `<path d="M${cx - R} ${cy} A${R} ${R} 0 0 1 ${cx + R} ${cy} Z" fill="#eef4ff" stroke="#93c5fd" stroke-width="2"/>`;
    for (let d = 0; d <= (full ? 355 : 180); d += 5) {
      const big = d % 10 === 0, [x1, y1] = pt(d, R), [x2, y2] = pt(d, R - (big ? 12 : 6));
      t += `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="#64748b" stroke-width="${big ? 1.6 : 1}"/>`;
      if (d % (full ? 30 : 20) === 0) { const [lx, ly] = pt(d, R - 24); t += `<text x="${lx.toFixed(1)}" y="${(ly + 4).toFixed(1)}" text-anchor="middle" class="ang-lbl">${d}</text>`; }
    }
    if (deg > 0) {
      const [ax, ay] = pt(deg, 46), large = deg > 180 ? 1 : 0;
      t += `<path d="M${cx} ${cy} L${cx + 46} ${cy} A46 46 0 ${large} 0 ${ax.toFixed(1)} ${ay.toFixed(1)} Z" fill="#facc15" opacity=".55"/>`;
    }
    if (reveal != null) { const [rx, ry] = pt(reveal, R - 4); t += `<line x1="${cx}" y1="${cy}" x2="${rx.toFixed(1)}" y2="${ry.toFixed(1)}" stroke="#16a34a" stroke-width="5" stroke-dasharray="8 6" stroke-linecap="round"/>`; }
    const [bx, by] = pt(0, R - 4), [hx, hy] = pt(deg, R - 4);
    t += `<line x1="${cx}" y1="${cy}" x2="${bx}" y2="${by}" stroke="#1e1b4b" stroke-width="6" stroke-linecap="round"/>`;
    t += `<line x1="${cx}" y1="${cy}" x2="${hx.toFixed(1)}" y2="${hy.toFixed(1)}" stroke="#0038A8" stroke-width="6" stroke-linecap="round"/>`;
    t += `<circle cx="${hx.toFixed(1)}" cy="${hy.toFixed(1)}" r="13" fill="#F9423A" stroke="#fff" stroke-width="3" class="ang-handle"/>`;
    t += `<circle cx="${cx}" cy="${cy}" r="6" fill="#1e1b4b"/>`;
    if (locked()) t += `<text x="${cx}" y="${cy - 56}" text-anchor="middle" class="ang-read">${deg}°</text>`;
    svg.innerHTML = t;
    byId('mcheck').disabled = !moved || locked();
  };
  const setDeg = d => { if (locked()) return; deg = ((Math.round(d) % 360) + 360) % 360; if (!full) deg = Math.min(180, deg > 270 ? 0 : deg); moved = true; draw(); };
  let drag = false;
  const fromEvent = e => {
    const r = svg.getBoundingClientRect(), vb = svg.viewBox.baseVal;
    const x = (e.clientX - r.left) * vb.width / r.width, y = (e.clientY - r.top) * vb.height / r.height;
    setDeg(Math.atan2(cy - y, x - cx) * 180 / Math.PI);
  };
  svg.onpointerdown = e => { if (locked()) return; drag = true; svg.setPointerCapture(e.pointerId); fromEvent(e); };
  svg.onpointermove = e => { if (drag) fromEvent(e); };
  svg.onpointerup = () => { drag = false; };
  byId('manip').querySelectorAll('.ang-nudge button').forEach(b => b.onclick = () => setDeg(deg + +b.dataset.d));
  byId('mclear').onclick = () => { if (!locked()) { deg = 0; moved = false; draw(); } };
  byId('mcheck').onclick = () => onCheck(Math.min(Math.abs(deg - toNum(q.answer)), Math.abs(deg + 360 - toNum(q.answer))) <= 2, `${deg} degrees`);
  manipReveal = () => { reveal = toNum(q.answer); draw(); mNote(`You made ${deg}°. The green dashed arm shows ${q.answer}°.`); };
  draw();
}

// --- Geoboard / Bakod: stretch a band around pegs ---
function geoSize(q) {
  const a = toNum(q.answer);
  return Math.max(6, Math.min(10, (q.type === 'area_shape' ? Math.ceil(Math.sqrt(a)) : Math.ceil(a / 4)) + 3));
}
function geoUI(q) {
  const n = geoSize(q), size = (n - 1) * 40 + 40;
  return mWrap('geo', `<p class="muted">Tap pegs one by one to stretch the band. Tap the first peg again to close the shape. Pegs are 1 unit apart.</p>
    <svg viewBox="0 0 ${size} ${size}" class="geo" id="geo"></svg>
    <div class="ang-nudge"><button type="button" class="btn small" id="gundo">Undo</button></div>`);
}
function wireGeo(q, onCheck, locked) {
  const n = geoSize(q), svg = byId('geo'), P = i => 20 + i * 40;
  let path = [], closed = false, example = null;
  const key = ([x, y]) => x + ',' + y;
  const area = pts => Math.abs(pts.reduce((s, [x, y], i) => { const [x2, y2] = pts[(i + 1) % pts.length]; return s + x * y2 - x2 * y; }, 0)) / 2;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const segsCross = (a, b, c, d) => { const d1 = cross(c, d, a), d2 = cross(c, d, b), d3 = cross(a, b, c), d4 = cross(a, b, d);
    return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0)); };
  const simple = pts => { const m = pts.length;
    for (let i = 0; i < m; i++) for (let j = i + 1; j < m; j++) {
      if (j === i + 1 || (i === 0 && j === m - 1)) continue;
      if (segsCross(pts[i], pts[(i + 1) % m], pts[j], pts[(j + 1) % m])) return false;
    } return true; };
  const corners = pts => pts.filter((p, i) => cross(pts[(i + pts.length - 1) % pts.length], p, pts[(i + 1) % pts.length]) !== 0);
  const draw = () => {
    let t = `<rect x="2" y="2" width="${(n - 1) * 40 + 36}" height="${(n - 1) * 40 + 36}" rx="12" fill="#c08a4a" stroke="#7c4a1a" stroke-width="3"/>`;
    if (example) t += `<polygon points="${example.map(([x, y]) => `${P(x)},${P(y)}`).join(' ')}" fill="#16a34a" opacity=".25" stroke="#16a34a" stroke-width="4" stroke-dasharray="8 6"/>`;
    if (path.length) {
      const pts = path.map(([x, y]) => `${P(x)},${P(y)}`).join(' ');
      t += closed ? `<polygon points="${pts}" fill="#F9423A" fill-opacity=".28" stroke="#F9423A" stroke-width="5" stroke-linejoin="round"/>`
                  : `<polyline points="${pts}" fill="none" stroke="#F9423A" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"/>`;
    }
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const first = path.length && !closed && key(path[0]) === key([x, y]);
      t += `<circle cx="${P(x)}" cy="${P(y)}" r="${first ? 9 : 6}" class="peg ${first ? 'first' : ''}" data-x="${x}" data-y="${y}"/>`;
      t += `<circle cx="${P(x)}" cy="${P(y)}" r="18" fill="transparent" class="peg-hit" data-x="${x}" data-y="${y}"/>`;
    }
    svg.innerHTML = t;
    byId('mcheck').disabled = !closed || locked();
    svg.querySelectorAll('.peg-hit').forEach(c => c.onclick = () => tap([+c.dataset.x, +c.dataset.y]));
  };
  const tap = p => {
    if (locked() || closed) return;
    if (path.length >= 3 && key(p) === key(path[0])) { closed = true; sfx.right(); mNote('Shape closed. Check it, or press Undo to change it.'); return draw(); }
    if (path.some(o => key(o) === key(p))) return mNote('The band already goes around that peg.', true);
    path.push(p); tone([600 + path.length * 40], 0.05, 'triangle', 0.08); mNote(''); draw();
  };
  byId('gundo').onclick = () => { if (locked()) return; if (closed) closed = false; else path.pop(); mNote(''); draw(); };
  byId('mclear').onclick = () => { if (!locked()) { path = []; closed = false; mNote(''); draw(); } };
  byId('mcheck').onclick = () => {
    if (!simple(path)) return mNote('The band crosses itself. Make a shape whose sides do not cross.', true);
    const c = corners(path);
    if (c.length < 3) return mNote('That is a straight line, not a shape. Add more pegs.', true);
    const qt = q.question.toLowerCase(), sides = c.map((p, i) => [p, c[(i + 1) % c.length]]);
    const len = ([a, b]) => Math.hypot(b[0] - a[0], b[1] - a[1]);
    let value, given;
    if (q.type === 'perimeter_shape') {
      if (sides.some(([a, b]) => a[0] !== b[0] && a[1] !== b[1]))
        return mNote('For perimeter, use only sides that go straight across or straight up and down.', true);
      value = sides.reduce((s, sd) => s + len(sd), 0); given = `perimeter ${value}`;
    } else { value = area(path); given = `area ${value}`; }
    let isRight = Math.abs(value - toNum(q.answer)) < 1e-9;
    const rightAngles = c.length === 4 && c.every((p, i) => { const a = c[(i + 3) % 4], b = c[(i + 1) % 4];
      return (a[0] - p[0]) * (b[0] - p[0]) + (a[1] - p[1]) * (b[1] - p[1]) === 0; });
    if (/\bsquare\b(?! units?)/.test(qt.replace(/square units?/g, '')) && !(rightAngles && len(sides[0]) === len(sides[1]))) { isRight = false; given += ' (not a square)'; }
    else if (/rectangle/.test(qt) && !rightAngles) { isRight = false; given += ' (not a rectangle)'; }
    else if (/triangle/.test(qt) && c.length !== 3) { isRight = false; given += ' (not a triangle)'; }
    onCheck(isRight, given);
  };
  manipReveal = () => {
    const a = toNum(q.answer);
    let w = 0, h = 0;
    for (let i = 1; i < n; i++) for (let j = 1; j < n; j++)
      if ((q.type === 'area_shape' ? i * j === a : 2 * (i + j) === a) && !w && (!/\bsquare\b/.test(q.question.toLowerCase().replace(/square units?/g, '')) || i === j)) { w = i; h = j; }
    if (w) { example = [[0, 0], [w, 0], [w, h], [0, h]]; draw(); mNote(`One shape that works: the green ${w} by ${h} rectangle.`); }
  };
  draw();
}

// ================= five more hands-on games =================
// Each is a second way to answer one kind of question, picked by the chapter's game type:
// bayong (money), abakus (build), pamaypay (angle), niyog (number_line), baldosa (area/perimeter).

// --- Ulan ng Barya: coins and bills rain down; tap them to catch the exact amount in the bayong ---
function bayongUI(q) {
  return mWrap('bayong', `<p class="muted">Coins and bills are falling! Tap them to catch them in your bayong.
    Tap money in the bayong to throw it back.</p>
    <div class="by-sky" id="bysky" aria-label="Falling money"></div>
    <div class="by-bag"><div class="by-handle"></div><div class="by-in" id="byin"></div></div>
    <div class="m-total">In the bayong: <b id="mtotal">0</b> pesos</div>`);
}
function wireBayong(q, onCheck, locked) {
  const a = Math.round(toNum(q.answer));
  const kinds = PESO.filter(v => v <= Math.max(20, a) && v <= 500).slice(-5);
  let bag = [], falling = [], tick = 0, idn = 0;
  const sky = byId('bysky');
  const draw = () => {
    const total = bag.reduce((s, v) => s + v, 0);
    byId('byin').innerHTML = bag.length ? [...bag].sort((x, y) => y - x).map(v => `<button type="button" class="m-on" data-v="${v}" aria-label="Throw back ${v} pesos">${pesoHTML(v)}</button>`).join('')
      : '<span class="m-empty">Your bayong is empty</span>';
    byId('mtotal').textContent = total;
    byId('mcheck').disabled = !bag.length || locked();
    byId('byin').querySelectorAll('.m-on').forEach(b => b.onclick = () => {
      if (locked()) return; bag.splice(bag.indexOf(+b.dataset.v), 1); sfx.click(); draw();
    });
  };
  const spawn = () => {
    const v = kinds[Math.floor(Math.random() * kinds.length)];
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'by-drop'; b.innerHTML = pesoHTML(v);
    b.setAttribute('aria-label', `Catch ${v} pesos`);
    const lane = idn++ % 5;
    b.style.left = `calc(${(lane * 0.24 + Math.random() * 0.04).toFixed(3)} * (100% - 64px))`;  // stays inside on small phones
    const item = {b, v, y: -50};
    b.onclick = () => {
      if (locked() || bag.length >= 40) return;
      bag.push(v); tone([1500, 1900], 0.05, 'triangle', 0.08); b.remove();
      falling = falling.filter(f => f !== item); draw();
    };
    sky.appendChild(b); falling.push(item);
  };
  const timer = setInterval(() => {
    if (!document.body.contains(sky) || locked()) { clearInterval(timer); return; }
    if (tick++ % 14 === 0) spawn();
    const h = sky.clientHeight || 220;
    falling.forEach(f => { f.y += 2.2; f.b.style.top = f.y + 'px'; if (f.y > h) f.b.remove(); });
    falling = falling.filter(f => f.y <= h);
  }, 50);
  for (let i = 0; i < 5; i++) { spawn(); falling[i].y = 150 - i * 38; }
  byId('mclear').onclick = () => { if (!locked()) { bag = []; draw(); } };
  byId('mcheck').onclick = () => {
    const total = bag.reduce((s, v) => s + v, 0);
    onCheck(numMatches(String(total), q.answer), `${total} pesos`);
  };
  manipReveal = () => {
    let left = a; const parts = [];
    for (const v of [...kinds].reverse()) while (left >= v) { parts.push(v); left -= v; }
    mNote(`One way to make ${q.answer} pesos: ${parts.join(' + ')}.`);
  };
  draw();
}

// --- Abakus: slide beads on the hundreds, tens and ones rods ---
function abakusUI(q) {
  return mWrap('abakus', `<p class="muted">Tap + or - on a rod to slide its beads. Each rod holds 0 to 9 beads.</p>
    <div class="ab-frame" id="abframe"></div>`);
}
function wireAbakus(q, onCheck, locked) {
  const n = {100: 0, 10: 0, 1: 0}, names = {100: 'Hundreds', 10: 'Tens', 1: 'Ones'};
  const value = () => 100 * n[100] + 10 * n[10] + n[1];
  let reveal = null;
  const draw = () => {
    byId('abframe').innerHTML = [100, 10, 1].map(v => `<div class="ab-rod">
      <div class="ab-head">${names[v]}</div>
      <button type="button" class="btn small ab-btn" data-v="${v}" data-d="1" aria-label="Add one ${names[v].toLowerCase()} bead">+</button>
      <div class="ab-wire">${Array.from({length: 9}, (_, i) =>
        `<span class="ab-bead ${i < n[v] ? 'up' : ''} ${reveal && i < reveal[v] ? 'show' : ''} b${v}"></span>`).join('')}</div>
      <button type="button" class="btn small ab-btn" data-v="${v}" data-d="-1" aria-label="Take away one ${names[v].toLowerCase()} bead">-</button>
      <div class="ab-count">${n[v]}</div></div>`).join('');
    byId('abframe').querySelectorAll('.ab-btn').forEach(b => b.onclick = () => {
      if (locked()) return;
      const v = +b.dataset.v; n[v] = Math.max(0, Math.min(9, n[v] + +b.dataset.d));
      tone([500 + v * 3], 0.05, 'triangle', 0.08); draw();
    });
    byId('mcheck').disabled = locked() || (value() === 0 && toNum(q.answer) !== 0);
    if (!reveal) mNote(`Your number: ${value()}`);
  };
  byId('mclear').onclick = () => { if (!locked()) { n[100] = n[10] = n[1] = 0; draw(); } };
  byId('mcheck').onclick = () => onCheck(value() === Math.round(toNum(q.answer)), `${value()} (${n[100]} hundreds, ${n[10]} tens, ${n[1]} ones)`);
  manipReveal = () => {
    const a = Math.round(toNum(q.answer));
    reveal = {100: Math.floor(a / 100), 10: Math.floor(a / 10) % 10, 1: a % 10}; draw();
    mNote(`${a} = ${reveal[100]} hundreds, ${reveal[10]} tens and ${reveal[1]} ones (the gold beads).`);
  };
  draw();
}

// --- Tsokolate: break chocolate bars into equal pieces and color some (fraction strips) ---
function tsokolateUI(q) {
  return mWrap('tsoko', `<p class="muted">Break each chocolate bar into equal pieces, then tap the pieces to take them.</p>
    <div class="bb-cut"><button type="button" class="btn small" id="tsless">Fewer pieces</button>
      <span>Each bar: <b id="tsn">1</b> equal piece<span id="tss"></span></span>
      <button type="button" class="btn small" id="tsmore">More pieces</button></div>
    <div id="tsbars"></div>`);
}
function wireTsokolate(q, onCheck, locked) {
  const target = toNum(q.answer), bars = Math.max(1, Math.ceil(target - 1e-9));
  let parts = 1, taken = new Set();
  const draw = () => {
    byId('tsn').textContent = parts; byId('tss').textContent = parts === 1 ? '' : 's';
    byId('tsbars').innerHTML = Array.from({length: bars}, (_, w) => `<div class="ts-bar">${Array.from({length: parts}, (_, k) => {
      const id = w * parts + k;
      return `<button type="button" class="ts-piece ${taken.has(id) ? 'on' : ''}" data-id="${id}" aria-label="Piece ${k + 1}"></button>`;
    }).join('')}</div>`).join('');
    byId('tsbars').querySelectorAll('.ts-piece').forEach(b => b.onclick = () => {
      if (locked()) return; const id = +b.dataset.id; taken.has(id) ? taken.delete(id) : taken.add(id); sfx.click(); draw();
    });
    byId('mcheck').disabled = locked() || parts < 2;
    mNote(parts < 2 ? 'First break the bar into equal pieces.' : `Taken: ${taken.size} of ${parts} pieces${bars > 1 ? ' in each bar' : ''}.`);
  };
  const setParts = k => { if (locked()) return; parts = Math.max(1, Math.min(12, k)); taken = new Set(); sfx.click(); draw(); };
  byId('tsless').onclick = () => setParts(parts - 1);
  byId('tsmore').onclick = () => setParts(parts + 1);
  byId('mclear').onclick = () => { if (!locked()) { taken = new Set(); draw(); } };
  byId('mcheck').onclick = () => onCheck(parts >= 2 && Math.abs(taken.size / parts - target) < 1e-9, `${taken.size}/${parts}`);
  manipReveal = () => {
    const [x, y] = String(q.answer).replace(/\s/g, '').split('/');
    mNote(`To show ${x}/${y}: break each bar into ${y} equal pieces and take ${x} of them.`);
  };
  draw();
}

// --- Pamaypay: open a folding fan by adding sections of 90, 45, 30, 10, 5 and 1 degrees ---
function pamaypayUI(q) {
  const full = toNum(q.answer) > 180;
  return mWrap('fan', `<p class="muted">Open the fan by adding sections. Undo takes off the last one.</p>
    <svg viewBox="${full ? '0 0 320 320' : '0 0 320 190'}" class="fan ${full ? 'full' : ''}" id="fan"></svg>
    <p class="fan-sum" id="fansum">0°</p>
    <div class="ang-nudge">${[90, 45, 30, 10, 5, 1].map(d => `<button type="button" class="btn small" data-d="${d}">+ ${d}°</button>`).join('')}
      <button type="button" class="btn small ghost" id="fanundo">Undo</button></div>`);
}
function wirePamaypay(q, onCheck, locked) {
  const svg = byId('fan'), full = svg.classList.contains('full');
  const cx = 160, cy = full ? 160 : 176, R = full ? 140 : 158;
  let parts = [], reveal = null;
  const total = () => parts.reduce((s, d) => s + d, 0);
  const pt = (d, r) => [cx + r * Math.cos(-d * Math.PI / 180), cy + r * Math.sin(-d * Math.PI / 180)];
  const sector = (a0, a1, r, fill, extra = '') => {
    const [x0, y0] = pt(a0, r), [x1, y1] = pt(a1, r), large = a1 - a0 > 180 ? 1 : 0;
    return `<path d="M${cx} ${cy} L${x0.toFixed(1)} ${y0.toFixed(1)} A${r} ${r} 0 ${large} 0 ${x1.toFixed(1)} ${y1.toFixed(1)} Z" fill="${fill}" ${extra}/>`;
  };
  const colors = ['#F9423A', '#0038A8', '#facc15', '#16a34a', '#a855f7', '#f97316'];
  const draw = () => {
    let t = `<line x1="${cx}" y1="${cy}" x2="${cx + R}" y2="${cy}" stroke="#1e1b4b" stroke-width="5" stroke-linecap="round"/>`;
    let at = 0;
    parts.forEach((d, i) => { if (at < 360) t += sector(at, Math.min(360, at + d) - 0.01, R - 6, colors[i % colors.length], 'stroke="#fff" stroke-width="2" opacity=".85"'); at += d; });
    if (reveal != null) { const [rx, ry] = pt(reveal, R); t += `<line x1="${cx}" y1="${cy}" x2="${rx.toFixed(1)}" y2="${ry.toFixed(1)}" stroke="#16a34a" stroke-width="5" stroke-dasharray="8 6" stroke-linecap="round"/>`; }
    t += `<circle cx="${cx}" cy="${cy}" r="9" fill="#7c4a1a"/>`;
    svg.innerHTML = t;
    byId('fansum').textContent = parts.length ? `${parts.join(' + ')} = ${total()}°` : '0°';
    byId('mcheck').disabled = !parts.length || locked();
  };
  byId('manip').querySelectorAll('.ang-nudge [data-d]').forEach(b => b.onclick = () => {
    if (locked() || total() + +b.dataset.d > 360) return mNote('A fan cannot open more than 360°.', true);
    parts.push(+b.dataset.d); mNote(''); tone([520 + parts.length * 30], 0.05, 'triangle', 0.08); draw();
  });
  byId('fanundo').onclick = () => { if (!locked()) { parts.pop(); draw(); } };
  byId('mclear').onclick = () => { if (!locked()) { parts = []; draw(); } };
  byId('mcheck').onclick = () => onCheck(Math.abs(total() - toNum(q.answer)) <= 0.5, `${total()} degrees`);
  manipReveal = () => { reveal = toNum(q.answer); draw(); mNote(`Your fan opened to ${total()}°. The green line shows ${q.answer}°.`); };
  draw();
}

// --- Akyat sa Niyog: climb up or down a coconut tree that is a standing number line ---
function niyogUI(q) {
  const L = lineSpec(q);
  const ticks = Array.from({length: L.n + 1}, (_, i) => {
    const v = L.min + i * L.step, major = i === 0 || i === L.n || Number.isInteger(+v.toFixed(6));
    return `<div class="ny-tick ${major ? 'major' : ''}" style="bottom:${100 * i / L.n}%"><span>${major ? fmtNum(v) : ''}</span></div>`;
  }).join('');
  return mWrap('niyog', `<p class="muted">Climb up or down the coconut tree to the right number, then check.</p>
    <div class="ny-wrap"><div class="ny-leaves"></div><div class="ny-trunk" id="nytrunk">${ticks}
      <div class="ny-climber" id="nyme"></div><div class="ny-ans" id="nyans" hidden></div></div>
    <div class="ny-btns">
      <button type="button" class="btn small" data-s="5" aria-label="Up 5 steps">Up 5</button>
      <button type="button" class="btn small" data-s="1" aria-label="Up 1 step">Up 1</button>
      <b class="ny-now" id="nynow"></b>
      <button type="button" class="btn small" data-s="-1" aria-label="Down 1 step">Down 1</button>
      <button type="button" class="btn small" data-s="-5" aria-label="Down 5 steps">Down 5</button></div></div>`);
}
function wireNiyog(q, onCheck, locked) {
  const L = lineSpec(q);
  const zero = Math.round(-L.min / L.step);
  const start = zero >= 0 && zero <= L.n ? zero : 0;
  let idx = start;
  const val = i => +(L.min + i * L.step).toFixed(6);
  const draw = () => {
    byId('nyme').style.bottom = `calc(${100 * idx / L.n}% - 17px)`;
    byId('nynow').textContent = fmtNum(val(idx));
    byId('mcheck').disabled = locked() || idx === start && val(start) !== toNum(q.answer) && !draw.moved;
  };
  byId('manip').querySelectorAll('.ny-btns [data-s]').forEach(b => b.onclick = () => {
    if (locked()) return;
    idx = Math.max(0, Math.min(L.n, idx + +b.dataset.s)); draw.moved = true;
    tone([400 + idx * 12], 0.05, 'triangle', 0.08); draw();
  });
  byId('nytrunk').onclick = e => {
    if (locked()) return;
    const r = byId('nytrunk').getBoundingClientRect();
    idx = Math.round(Math.min(1, Math.max(0, (r.bottom - e.clientY) / r.height)) * L.n); draw.moved = true; draw();
  };
  byId('mclear').onclick = () => { if (!locked()) { idx = start; draw.moved = false; draw(); } };
  byId('mcheck').onclick = () => onCheck(Math.abs(val(idx) - toNum(q.answer)) < L.step / 2 * 0.999, String(val(idx)));
  manipReveal = () => {
    const el = byId('nyans'); el.style.bottom = `${100 * (toNum(q.answer) - L.min) / (L.max - L.min)}%`; el.hidden = false;
    mNote(`You climbed to ${fmtNum(val(idx))}. The coconut marks ${q.answer}.`);
  };
  draw();
}

// --- Baldosa: lay floor tiles on a grid (tap again for a half tile when finding area) ---
function baldosaUI(q) {
  const n = geoSize(q);
  return mWrap('baldosa', `<p class="muted">Tap squares to lay tiles. Each tile is 1 square unit with sides of 1 unit.
    ${q.type === 'area_shape' ? 'Tap a tile again to make it a half tile; tap once more to remove it.' : 'Tap a tile again to remove it.'}</p>
    <div class="bd-grid" id="bdgrid" style="grid-template-columns:repeat(${n},1fr)"></div>`);
}
function wireBaldosa(q, onCheck, locked) {
  const n = geoSize(q), area = q.type === 'area_shape';
  let cell = Array(n * n).fill(0), example = null; // 0 empty, 1 tile, 2 half tile
  const full = i => cell[i] === 1;
  const stats = () => {
    const a = cell.reduce((s, c) => s + (c === 1 ? 1 : c === 2 ? 0.5 : 0), 0);
    let p = 0;
    cell.forEach((c, i) => { if (c !== 1) return; const x = i % n, y = Math.floor(i / n);
      [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(([dx, dy]) => {
        const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= n || Y >= n || !full(Y * n + X)) p++; }); });
    return {a, p};
  };
  const connected = () => {
    const on = cell.map((c, i) => c ? i : -1).filter(i => i >= 0); if (!on.length) return false;
    const seen = new Set([on[0]]), todo = [on[0]];
    while (todo.length) { const i = todo.pop(), x = i % n, y = Math.floor(i / n);
      [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(([dx, dy]) => { const X = x + dx, Y = y + dy, j = Y * n + X;
        if (X >= 0 && Y >= 0 && X < n && Y < n && cell[j] && !seen.has(j)) { seen.add(j); todo.push(j); } }); }
    return seen.size === on.length;
  };
  const draw = () => {
    byId('bdgrid').innerHTML = cell.map((c, i) => `<button type="button" class="bd-cell ${c === 1 ? 'on' : c === 2 ? 'half' : ''} ${example && example.has(i) ? 'ex' : ''}" data-i="${i}" aria-label="Square ${i + 1}"></button>`).join('');
    byId('bdgrid').querySelectorAll('.bd-cell').forEach(b => b.onclick = () => {
      if (locked()) return; const i = +b.dataset.i;
      cell[i] = area ? (cell[i] + 1) % 3 : (cell[i] ? 0 : 1); tone([640], 0.05, 'triangle', 0.08); draw();
    });
    const {a, p} = stats();
    if (!example) mNote(area ? `Tiles: ${a} square units` : `Tiles laid: ${a}`);
    byId('mcheck').disabled = locked() || !cell.some(c => c);
  };
  byId('mclear').onclick = () => { if (!locked()) { cell.fill(0); draw(); } };
  byId('mcheck').onclick = () => {
    if (!connected()) return mNote('Your tiles must touch each other side to side to make one floor.', true);
    const {a, p} = stats(), qt = q.question.toLowerCase().replace(/square units?/g, '');
    let value = area ? a : p, given = area ? `area ${a}` : `perimeter ${p}`;
    let isRight = Math.abs(value - toNum(q.answer)) < 1e-9;
    const on = cell.map((c, i) => c ? i : -1).filter(i => i >= 0);
    const xs = on.map(i => i % n), ys = on.map(i => Math.floor(i / n));
    const w = Math.max(...xs) - Math.min(...xs) + 1, h = Math.max(...ys) - Math.min(...ys) + 1;
    const rect = on.length === w * h && on.every(full);
    if (/\bsquare\b/.test(qt) && !(rect && w === h)) { isRight = false; given += ' (not a square)'; }
    else if (/rectangle/.test(qt) && !rect) { isRight = false; given += ' (not a rectangle)'; }
    onCheck(isRight, given);
  };
  manipReveal = () => {
    const t = toNum(q.answer); let w = 0, h = 0;
    for (let i = 1; i <= n && !w; i++) for (let j = 1; j <= n && !w; j++)
      if ((area ? i * j === t : 2 * (i + j) === t) && (!/\bsquare\b/.test(q.question.toLowerCase().replace(/square units?/g, '')) || i === j)) { w = i; h = j; }
    if (w) { example = new Set(); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) example.add(y * n + x);
      draw(); mNote(`One floor that works: the green ${w} by ${h} rectangle.`); }
  };
  draw();
}

// ---------- shared scoring for the arcade games ----------
let activeGame = null; // the running arcade game, stopped whenever the screen changes
// Chapter look: a store for Tindahan, a pond for Lukso sa Number Line, and so on (not in quizzes or the boss).
function themeClass(opts) {
  const t = !opts.quiz && !opts.boss && opts.levelIndex != null ? (CHAPTERS[opts.levelIndex] || {}).game_type : '';
  return t ? ` theme-${t}` : '';
}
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

// Shared by the choice games below: a first miss re-teaches, a second ends the question.
function choiceGame(q, opts, onDone, mode, hooks) {
  const t0 = Date.now();
  const g = {tries: 0, hintUsed: false, locked: false, calm: false};
  g.pick = (choice, onWrongFirst) => {
    if (g.locked) return;
    g.tries++;
    const isRight = choice === q.answer, fb = byId('feedback');
    if (!isRight && g.tries === 1) {
      opts.firstWrong = choice;
      stopClock('No rush now'); firstMiss(opts.levelIndex);
      if (!g.hintUsed && byId('hint')) byId('hint').click();
      fb.innerHTML = teachHTML(q); g.calm = true;
      if (onWrongFirst) onWrongFirst();
      return false;
    }
    g.locked = true; stopClock();
    logAnswer(q, opts, isRight, g.tries, (Date.now() - t0) / 1000, g.hintUsed, opts.firstWrong, mode);
    const gained = award(isRight, g.tries, (Date.now() - t0) / 1000, timeFor(q), g.hintUsed, opts.levelIndex);
    byId('hint')?.remove();
    if (hooks.done) hooks.done(isRight);
    fb.innerHTML = resultHTML(q, isRight, gained, g.tries);
    const nb = byId('next');
    nb.scrollIntoView({block: 'center', behavior: 'smooth'});
    nb.onclick = () => { nb.disabled = true; stopActiveGame(); onDone(isRight); };
    return isRight;
  };
  arcadeHint(q, () => { g.hintUsed = true; });
  startClock(timeFor(q), () => {
    if (g.locked || g.tries > 0) return;
    g.tries = 1; opts.firstWrong = '(time ran out)'; g.calm = true;
    firstMiss(opts.levelIndex);
    if (!g.hintUsed && byId('hint')) byId('hint').click();
    byId('feedback').innerHTML = teachHTML(q, true);
    stopClock('No rush now');
  });
  return g;
}

// ---------- arcade game: Jeepney Rush ----------
// Steer the jeepney into the lane with the right answer, then drive through its sign.
const JEEP_SVG = `<svg viewBox="0 0 80 96" class="jeep-art"><rect x="8" y="10" width="64" height="12" rx="4" fill="#facc15" stroke="#1e1b4b" stroke-width="2.5"/>
  <text x="40" y="20" text-anchor="middle" font-size="8" font-weight="800" fill="#b91c1c" font-family="Arial">MATHLARO</text>
  <rect x="6" y="22" width="68" height="56" rx="8" fill="#e2e8f0" stroke="#1e1b4b" stroke-width="2.5"/>
  <rect x="13" y="27" width="54" height="20" rx="4" fill="#7dd3fc" stroke="#1e1b4b" stroke-width="2"/>
  <rect x="6" y="52" width="68" height="6" fill="#F9423A"/><rect x="6" y="58" width="68" height="4" fill="#0038A8"/>
  <circle cx="18" cy="68" r="6" fill="#fde047" stroke="#1e1b4b" stroke-width="2"/><circle cx="62" cy="68" r="6" fill="#fde047" stroke="#1e1b4b" stroke-width="2"/>
  <rect x="30" y="64" width="20" height="9" rx="2" fill="#94a3b8" stroke="#1e1b4b" stroke-width="1.6"/>
  <path d="M40 2 L46 10 L34 10 Z" fill="#cbd5e1" stroke="#1e1b4b" stroke-width="1.6"/>
  <rect x="4" y="78" width="16" height="14" rx="4" fill="#1e1b4b"/><rect x="60" y="78" width="16" height="14" rx="4" fill="#1e1b4b"/></svg>`;
function jeepneyQuestion(q, opts, onDone) {
  const choices = q.type === 'true_false' ? [...q.choices] : shuffle(q.choices), n = choices.length;
  screen(arcadeTop(q, opts, 'Jeepney Rush',
      'Left and Right arrows (or tap a lane) to steer. Press Up, Space or <b>Go!</b> to drive through the sign with the right answer.') + `
    <div class="road" id="road" style="--lanes:${n};--spd:${Math.max(0.16, 0.5 - 0.07 * state.streak).toFixed(2)}s">
      ${choices.map((c, i) => `<div class="lane" data-i="${i}"><div class="sign" id="sign${i}"><span class="mk">${i + 1}</span><span class="mv">${esc(c)}</span></div></div>`).join('')}
      <div class="jeep" id="jeep">${JEEP_SVG}</div>
    </div>
    <div class="pad"><button class="btn" data-k="left">Left</button><button class="btn primary" data-k="go">Go!</button><button class="btn" data-k="right">Right</button></div>
    <div class="q-actions"><button class="btn ghost small" id="hint">Hint (half points)</button></div>
    <div id="feedback"></div>`, 'question-screen jeep-screen');
  const jeep = byId('jeep'), road = byId('road'), blocked = new Set();
  let lane = Math.floor((n - 1) / 2), driving = false;
  const g = choiceGame(q, opts, onDone, 'jeepney', {done: () => road.classList.add('stopped')});
  const place = () => { jeep.style.left = `${100 * (lane + 0.5) / n}%`; };
  const steer = d => { if (driving || g.locked) return; lane = Math.max(0, Math.min(n - 1, lane + d)); sfx.click(); place(); };
  const go = () => {
    if (driving || g.locked) return;
    if (blocked.has(lane)) { jeep.classList.remove('bump'); void jeep.offsetWidth; jeep.classList.add('bump'); return; }
    driving = true; tone([300, 420, 560], 0.08, 'square', 0.06);
    jeep.classList.add('drive');
    setTimeout(() => {
      const i = lane, sign = byId('sign' + i), right = choices[i] === q.answer;
      sign.classList.add(right ? 'pass' : 'crash');
      if (!right) blocked.add(i);
      const res = g.pick(choices[i]);
      if (!right && !g.locked) {
        setTimeout(() => { jeep.classList.remove('drive'); driving = false; }, 450);
      } else if (!res) choices.forEach((c, k) => { if (c === q.answer) byId('sign' + k).classList.add('reveal'); });
    }, 650);
  };
  road.querySelectorAll('.lane').forEach(el => el.onclick = () => {
    const i = +el.dataset.i;
    if (i === lane) go(); else { if (driving || g.locked) return; lane = i; sfx.click(); place(); }
  });
  document.querySelectorAll('.pad [data-k]').forEach(b => b.onclick = () => (b.dataset.k === 'go' ? go() : steer(b.dataset.k === 'left' ? -1 : 1)));
  const key = e => {
    if (e.target.tagName === 'INPUT') return;
    const k = e.key;
    if (['ArrowLeft', 'a', 'A'].includes(k)) steer(-1);
    else if (['ArrowRight', 'd', 'D'].includes(k)) steer(1);
    else if (['ArrowUp', ' ', 'w', 'W', 'Enter'].includes(k)) go();
    else if ('1234'.includes(k) && +k <= n) { lane = +k - 1; place(); setTimeout(go, 150); }
    else return;
    e.preventDefault(); e.stopImmediatePropagation();
  };
  window.addEventListener('keydown', key, true);
  place();
  activeGame = {stop() { window.removeEventListener('keydown', key, true); }};
}

// ---------- arcade game: Habulan sa Barangay (maze chase) ----------
// Guide the carabao through the barangay maze, dodge the chickens, and eat the tile with the right answer.
// A kalamansi makes the chickens run away for a few seconds.
const MAZE = [
  '###############',
  '#A.....#.....B#',
  '#.###.###.###.#',
  '#.............#',
  '#.##.##.##.##.#',
  '#K...#HHH#...K#',
  '#.##.#...#.##.#',
  '#.............#',
  '#.###.###.###.#',
  '#C.....#.....D#',
  '###############',
];
function mazeQuestion(q, opts, onDone) {
  const choices = q.type === 'true_false' ? [...q.choices] : shuffle(q.choices);
  screen(arcadeTop(q, opts, 'Habulan sa Barangay',
      'Arrow keys, WASD, swipe or the buttons to move the carabao. Eat the tile with the <b>right answer</b>. ' +
      'Watch out for the chickens! A green kalamansi makes them run away.') + `
    <div class="maze" id="maze"><canvas id="mz" width="600" height="440" tabindex="0"></canvas><div id="mzlabels"></div>
      <div class="coins" id="grains">Palay 0</div></div>
    <div class="pad pad4"><button class="btn" data-k="up">Up</button><button class="btn" data-k="left">Left</button>
      <button class="btn" data-k="down">Down</button><button class="btn" data-k="right">Right</button></div>
    <div class="q-actions"><button class="btn ghost small" id="hint">Hint (half points)</button></div>
    <div id="feedback"></div>`, 'question-screen maze-screen');
  const cv = byId('mz'), ctx = cv.getContext('2d'), W = MAZE[0].length, H = MAZE.length, S = 40;
  const wall = (x, y) => (MAZE[y] || '')[x] === '#' || (MAZE[y] || '')[x] === undefined;
  const tiles = [], grains = new Set(), limes = [];
  MAZE.forEach((row, y) => [...row].forEach((ch, x) => {
    const i = 'ABCD'.indexOf(ch);
    if (i >= 0 && i < choices.length) tiles.push({x, y, c: choices[i], alive: true});
    else if (ch === 'K') limes.push({x, y, alive: true});
    else if (ch === '.') grains.add(x + ',' + y);
  }));
  byId('mzlabels').innerHTML = tiles.map((t, i) =>
    `<div class="mz-tile" id="mzt${i}" style="left:${100 * (t.x + 0.5) / W}%;top:${100 * (t.y + 0.5) / H}%">${esc(t.c)}</div>`).join('');
  const DIRS = {up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0]};
  const START = {x: 7, y: 7};
  const me = {x: START.x, y: START.y, dir: null, want: null, safe: 0};
  const hens = [{x: 6, y: 5, dir: 'down', home: [6, 5]}, {x: 8, y: 5, dir: 'up', home: [8, 5]}];
  let power = 0, eaten = 0, raf, last = performance.now(), started = performance.now();
  const g = choiceGame(q, opts, onDone, 'maze', {done: () => cancelAnimationFrame(raf)});
  const atCenter = o => Math.abs(o.x - Math.round(o.x)) < 0.06 && Math.abs(o.y - Math.round(o.y)) < 0.06;
  const open = (o, d) => d && !wall(Math.round(o.x) + DIRS[d][0], Math.round(o.y) + DIRS[d][1]) &&
    !(o === me && MAZE[Math.round(o.y) + DIRS[d][1]][Math.round(o.x) + DIRS[d][0]] === 'H');
  const move = (o, speed, dt) => {
    if (!o.dir) return;
    let step = speed * dt;
    while (step > 0) {
      const tx = Math.round(o.x) + (atCenter(o) ? DIRS[o.dir][0] : 0), ty = Math.round(o.y) + (atCenter(o) ? DIRS[o.dir][1] : 0);
      const gx = atCenter(o) ? tx : (DIRS[o.dir][0] > 0 ? Math.ceil(o.x) : DIRS[o.dir][0] < 0 ? Math.floor(o.x) : Math.round(o.x));
      const gy = atCenter(o) ? ty : (DIRS[o.dir][1] > 0 ? Math.ceil(o.y) : DIRS[o.dir][1] < 0 ? Math.floor(o.y) : Math.round(o.y));
      const dist = Math.abs(gx - o.x) + Math.abs(gy - o.y), d = Math.min(step, dist || step);
      if (atCenter(o) && !open(o, o.dir)) { o.x = Math.round(o.x); o.y = Math.round(o.y); return; }
      o.x += DIRS[o.dir][0] * d; o.y += DIRS[o.dir][1] * d; step -= d;
      if (atCenter(o)) { o.x = Math.round(o.x); o.y = Math.round(o.y); if (o.onCell) o.onCell(); if (step > 0 && !open(o, o.dir)) return; }
    }
  };
  me.onCell = () => {
    if (me.want && open(me, me.want)) me.dir = me.want;
    const k = me.x + ',' + me.y;
    if (grains.delete(k)) { eaten++; byId('grains').textContent = `Palay ${eaten}`; if (eaten % 3 === 0) tone([1300], 0.03, 'triangle', 0.05); }
    limes.forEach(l => { if (l.alive && l.x === me.x && l.y === me.y) { l.alive = false; power = 6; sfx.combo(); banner('Kalamansi! The chickens run away', 'combo'); } });
    tiles.forEach((t, i) => {
      if (!t.alive || t.x !== me.x || t.y !== me.y || g.locked) return;
      t.alive = false;
      const el = byId('mzt' + i), right = t.c === q.answer;
      el.classList.add(right ? 'eaten' : 'wrong');
      const res = g.pick(t.c);
      if (g.locked && !res) tiles.forEach((o, j) => { if (o.c === q.answer) byId('mzt' + j).classList.add('reveal'); });
    });
  };
  const back = () => { me.x = START.x; me.y = START.y; me.dir = null; me.want = null; me.safe = 1.6; };
  hens.forEach(h => { h.onCell = () => {
    const opts2 = Object.keys(DIRS).filter(d => open(h, d) && !(DIRS[d][0] === -DIRS[h.dir][0] && DIRS[d][1] === -DIRS[h.dir][1]));
    const choicesD = opts2.length ? opts2 : Object.keys(DIRS).filter(d => open(h, d));
    if (!choicesD.length) return;
    const score = d => Math.hypot(h.x + DIRS[d][0] - me.x, h.y + DIRS[d][1] - me.y) * (power > 0 ? -1 : 1);
    h.dir = Math.random() < 0.3 ? choicesD[Math.floor(Math.random() * choicesD.length)] : choicesD.sort((a, b) => score(a) - score(b))[0];
  }; });
  const want = d => { if (g.locked) return; me.want = d; if (!me.dir || atCenter(me) && open(me, d)) me.dir = d;
    else if (DIRS[d][0] === -DIRS[me.dir][0] && DIRS[d][1] === -DIRS[me.dir][1]) me.dir = d; };
  function drawHen(h) {
    const x = (h.x + 0.5) * S, y = (h.y + 0.5) * S, scared = power > 0;
    ctx.fillStyle = scared ? '#93c5fd' : '#fff'; ctx.strokeStyle = '#1e1b4b'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.ellipse(x, y + 2, 13, 11, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#dc2626'; ctx.beginPath(); ctx.arc(x - 3, y - 10, 4, 0, Math.PI * 2); ctx.arc(x + 3, y - 11, 4, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#f59e0b'; ctx.beginPath(); ctx.moveTo(x + 11, y); ctx.lineTo(x + 18, y + 3); ctx.lineTo(x + 11, y + 6); ctx.fill();
    ctx.fillStyle = '#1e1b4b'; ctx.beginPath(); ctx.arc(x + 5, y - 2, 2, 0, Math.PI * 2); ctx.fill();
  }
  function drawMe() {
    const x = (me.x + 0.5) * S, y = (me.y + 0.5) * S;
    if (me.safe > 0 && Math.floor(me.safe * 8) % 2) return;
    ctx.strokeStyle = '#1e1b4b'; ctx.lineWidth = 2;
    ctx.fillStyle = '#e5e7eb'; ctx.beginPath(); ctx.moveTo(x - 10, y - 8); ctx.quadraticCurveTo(x - 20, y - 18, x - 18, y - 6);
    ctx.moveTo(x + 10, y - 8); ctx.quadraticCurveTo(x + 20, y - 18, x + 18, y - 6); ctx.stroke();
    ctx.fillStyle = '#64748b'; ctx.beginPath(); ctx.ellipse(x, y + 1, 14, 13, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#cbd5e1'; ctx.beginPath(); ctx.ellipse(x, y + 7, 8, 5, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#1e1b4b'; ctx.beginPath(); ctx.arc(x - 5, y - 2, 2, 0, Math.PI * 2); ctx.arc(x + 5, y - 2, 2, 0, Math.PI * 2); ctx.fill();
  }
  function draw() {
    ctx.fillStyle = '#f5e6c4'; ctx.fillRect(0, 0, cv.width, cv.height);
    MAZE.forEach((row, y) => [...row].forEach((ch, x) => {
      if (ch === '#') { ctx.fillStyle = '#15803d'; ctx.beginPath(); ctx.roundRect(x * S + 2, y * S + 2, S - 4, S - 4, 9); ctx.fill();
        ctx.fillStyle = '#22c55e'; ctx.beginPath(); ctx.arc(x * S + 14, y * S + 14, 6, 0, Math.PI * 2); ctx.fill(); }
      if (ch === 'H') { ctx.fillStyle = '#fde68a'; ctx.fillRect(x * S, y * S, S, S); }
    }));
    ctx.fillStyle = '#ca8a04';
    grains.forEach(k => { const [x, y] = k.split(',').map(Number); ctx.beginPath(); ctx.ellipse((x + 0.5) * S, (y + 0.5) * S, 3, 4.5, 0.5, 0, Math.PI * 2); ctx.fill(); });
    limes.forEach(l => { if (!l.alive) return; ctx.fillStyle = '#65a30d'; ctx.strokeStyle = '#1e1b4b'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc((l.x + 0.5) * S, (l.y + 0.5) * S, 9, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); });
    tiles.forEach(t => { if (!t.alive) return; ctx.fillStyle = '#fff'; ctx.strokeStyle = '#0038A8'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.roundRect(t.x * S + 3, t.y * S + 3, S - 6, S - 6, 8); ctx.fill(); ctx.stroke(); });
    hens.forEach(drawHen); drawMe();
    if (g.calm && !g.locked) { ctx.fillStyle = 'rgba(15,23,42,.08)'; ctx.fillRect(0, 0, cv.width, cv.height); }
  }
  function loop(now) {
    const dt = Math.min(3, (now - last) / 16.67); last = now;
    if (!g.locked) {
      move(me, 0.085, dt);
      const calmHens = g.calm || now - started < 1500;
      if (!calmHens) hens.forEach(h => { if (atCenter(h) && !open(h, h.dir)) h.onCell(); move(h, power > 0 ? 0.035 : 0.05, dt); });
      if (power > 0) power -= dt / 60;
      if (me.safe > 0) me.safe -= dt / 60;
      hens.forEach(h => {
        if (Math.hypot(h.x - me.x, h.y - me.y) > 0.6) return;
        if (power > 0) { h.x = h.home[0]; h.y = h.home[1]; h.dir = 'up'; tone([500, 900], 0.06); }
        else if (me.safe <= 0 && !calmHens) { tone([200, 120], 0.15, 'square', 0.1); banner('The chickens caught you! Back to the start.', 'broken'); back(); }
      });
    }
    draw();
    raf = requestAnimationFrame(loop);
  }
  const key = e => {
    if (e.target.tagName === 'INPUT') return;
    const d = {ArrowUp: 'up', w: 'up', W: 'up', ArrowDown: 'down', s: 'down', S: 'down', ArrowLeft: 'left', a: 'left', A: 'left', ArrowRight: 'right', d: 'right', D: 'right'}[e.key];
    if (!d) return;
    e.preventDefault(); e.stopImmediatePropagation(); want(d);
  };
  window.addEventListener('keydown', key, true);
  document.querySelectorAll('.pad4 [data-k]').forEach(b => b.onclick = () => want(b.dataset.k));
  let sx = 0, sy = 0;
  cv.addEventListener('pointerdown', e => { sx = e.clientX; sy = e.clientY; });
  cv.addEventListener('pointerup', e => {
    const dx = e.clientX - sx, dy = e.clientY - sy;
    if (Math.max(Math.abs(dx), Math.abs(dy)) < 18) return;
    want(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up'));
  });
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
  Lockdown.guard('final');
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
  Lockdown.release();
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
    answers: state.log, quizzes: state.quizzes, left: state.left || 0};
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
      G.sources.filter(s => /^https?:\/\//i.test(s.url || '')).map(s => `<li><a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.title)}</a></li>`).join('')}</ul></details>` : ''}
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
