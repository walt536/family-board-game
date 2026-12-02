{
const { GROUPS, SPACES, TOKEN_COLORS, JAIL_FEE } = window.BOARD;
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => '$' + Number(n).toLocaleString();
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} },
};

let token = store.get('bt_token');
if (!token) { token = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(''); store.set('bt_token', token); }

let S = null, you = null, ws = null, retry = 0, focusIdx = null, lastRollSeq = null, lastCardK = null, cardTimer = null, showCard = null, pendingRoll = false;
let trade = null; // draft {to, give:Set, get:Set}
const confirmArm = {};

// ---------- connection ----------
function connect() {
  ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
  ws.onopen = () => {
    retry = 0; $('#conn').hidden = true;
    const code = urlCode() || store.get('bt_code');
    if (code) send({ type: 'rejoin', code }); else render();
  };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'state') {
      const wasMyTurn = myTurn();
      const fresh = !S || S.code !== m.state.code || S.status !== 'playing';
      S = m.state; you = m.you;
      store.set('bt_code', S.code);
      if (urlCode() !== S.code) history.replaceState(null, '', '/?code=' + S.code);
      if (S.status !== 'lobby') planWalks(fresh);
      render();
      if (!wasMyTurn && myTurn() && S.phase === 'roll') { try { navigator.vibrate && navigator.vibrate(120); } catch {} }
    } else if (m.type === 'error') {
      if (m.fatal) {
        const code = m.code || '';
        S = null; you = null; store.set('bt_code', null); history.replaceState(null, '', code ? '/?code=' + code : '/');
        render(); if (code) $('#codeIn').value = code;
      }
      if (m.message) toast(m.message);
    } else if (m.type === 'left') {
      S = null; you = null; store.set('bt_code', null); history.replaceState(null, '', '/'); render();
    }
  };
  ws.onclose = () => {
    $('#conn').hidden = false;
    setTimeout(connect, Math.min(8000, 500 * 2 ** retry++));
  };
}
function send(m) {
  m.token = token;
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); else toast('Not connected yet. One moment…');
}
const act = (action, extra = {}) => send({ type: 'act', action, ...extra });
function urlCode() {
  const q = new URLSearchParams(location.search).get('code');
  return q ? q.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) : null;
}
let toastTimer;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 3800);
}

// ---------- helpers ----------
const me = () => S && S.players.find((p) => p.id === you);
const P = (id) => S.players.find((p) => p.id === id);
const current = () => S.players[S.turn];
const myTurn = () => !!(S && S.status === 'playing' && you && current() && current().id === you);
const groupIdx = (g) => SPACES.map((s, i) => (s.group === g ? i : -1)).filter((i) => i >= 0);
const ownsGroup = (pid, g) => groupIdx(g).every((i) => S.props[i].owner === pid);
const groupHasHouses = (g) => groupIdx(g).some((i) => S.props[i].houses > 0);
const nameOf = (id) => (id === 'bank' ? 'the bank' : id === you ? 'you' : (P(id) || {}).name || 'someone');
const tokenHTML = (p, cls = '') => `<span class="${cls}" style="background:${p.color}">${esc(p.name.slice(0, 1).toUpperCase())}</span>`;

function rentNow(i) {
  const s = SPACES[i], pr = S.props[i];
  if (!pr.owner) return null;
  if (s.type === 'prop') return pr.houses ? s.rent[pr.houses] : ownsGroup(pr.owner, s.group) ? s.rent[0] * 2 : s.rent[0];
  const n = SPACES.filter((x, k) => x.type === s.type && S.props[k].owner === pr.owner).length;
  if (s.type === 'station') return 25 * 2 ** (n - 1);
  return (n === 2 ? 10 : 4) + '× dice';
}

// ---------- glyphs ----------
const GLYPH = {
  station: '<svg class="glyph" viewBox="0 0 24 24"><rect x="5" y="3" width="14" height="14" rx="3" fill="#1d1f33"/><rect x="7.5" y="5.5" width="9" height="5" rx="1" fill="#fffdf7"/><circle cx="9" cy="14" r="1.3" fill="#ffd23f"/><circle cx="15" cy="14" r="1.3" fill="#ffd23f"/><path d="M7 21l2.5-4M17 21l-2.5-4" stroke="#1d1f33" stroke-width="2"/></svg>',
  power: '<svg class="glyph" viewBox="0 0 24 24"><path d="M12 13v9" stroke="#1d1f33" stroke-width="2.4"/><g fill="#ff5a3c" stroke="#1d1f33" stroke-width="1"><path d="M12 12L10 2l4 0z"/><path d="M12 12l9 4-2 3z"/><path d="M12 12l-9 4 2 3z"/></g><circle cx="12" cy="12" r="1.8" fill="#1d1f33"/></svg>',
  water: '<svg class="glyph" viewBox="0 0 24 24"><path d="M12 2C9 7 6 10.5 6 14.5a6 6 0 0012 0C18 10.5 15 7 12 2z" fill="#3fb6e0" stroke="#1d1f33" stroke-width="1.6"/><path d="M9.5 15a2.6 2.6 0 002.5 2.6" stroke="#fff" stroke-width="1.6" fill="none"/></svg>',
  lucky: '<svg class="glyph" viewBox="0 0 24 24"><path d="M12 2l2.9 6.3 6.9.7-5.2 4.6 1.5 6.8L12 16.9 5.9 20.4l1.5-6.8L2.2 9l6.9-.7z" fill="#ffd23f" stroke="#1d1f33" stroke-width="1.5" stroke-linejoin="round"/></svg>',
  notice: '<svg class="glyph" viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2" fill="#dff0ff" stroke="#1d1f33" stroke-width="1.6"/><path d="M3.5 6l8.5 7 8.5-7" fill="none" stroke="#1d1f33" stroke-width="1.6"/></svg>',
  tax: '<svg class="glyph" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="#ffd23f" stroke="#1d1f33" stroke-width="1.6"/><text x="12" y="16.5" text-anchor="middle" font-size="12" font-weight="800" fill="#1d1f33" font-family="Nunito,sans-serif">$</text></svg>',
};

// ---------- board ----------
function cell(i) {
  if (i === 0) return [11, 11];
  if (i < 10) return [11, 11 - i];
  if (i === 10) return [11, 1];
  if (i < 20) return [11 - (i - 10), 1];
  if (i === 20) return [1, 1];
  if (i < 30) return [1, 1 + (i - 20)];
  if (i === 30) return [1, 11];
  return [1 + (i - 30), 11];
}
const sideOf = (i) => (i < 10 ? 'b' : i < 20 ? 'l' : i < 30 ? 't' : 'r');
const CORNER = { 0: ['Start', 'Collect $200 as you pass'], 10: ['Lockup', 'Just visiting'], 20: ['Town Square', 'Free rest stop'], 30: ['Go to Lockup', 'Do not pass Start'] };

function renderBoard() {
  let h = '';
  SPACES.forEach((s, i) => {
    const [r, c] = cell(i);
    const pr = S.props[i];
    const cls = ['tile', i === focusIdx ? 'focus' : ''];
    let inner = '';
    if (CORNER[i]) {
      cls.push('corner', 'c' + i);
      inner = `<div class="cname">${CORNER[i][0]}</div><div class="csub">${CORNER[i][1]}</div>`;
    } else {
      cls.push('side-' + sideOf(i));
      if (pr && pr.mortgaged) cls.push('mort');
      let band = '';
      if (s.type === 'prop') {
        const hs = pr.houses === 5 ? '<i class="hotel"></i>' : '<i class="house"></i>'.repeat(pr.houses);
        band = `<div class="band" style="background:${GROUPS[s.group].color}">${hs}</div>`;
      }
      const glyph = s.type === 'station' ? GLYPH.station : s.type === 'utility' ? GLYPH[s.kind] : s.type === 'card' ? GLYPH[s.deck] : s.type === 'tax' ? GLYPH.tax : '';
      const price = s.price ? money(s.price) : s.type === 'tax' ? money(s.amount) : '';
      inner = `${band}${glyph}<div class="nm">${esc(s.name)}</div>${price ? `<div class="pr">${price}</div>` : ''}`;
      if (pr && pr.owner) { const o = P(pr.owner); if (o) inner += `<div class="own" style="--o:${o.color}"></div>`; }
    }
    h += `<div class="${cls.join(' ')}" style="grid-row:${r};grid-column:${c}" data-i="${i}" title="${esc(s.name)}">${inner}<div class="toks"></div></div>`;
  });
  h += `<div class="center">${renderCenter()}</div>`;
  $('#board').innerHTML = h;
  placeTokens();
}

// ---------- walking tokens ----------
const shown = {}, paths = {}, wasJailed = {};
let walkTimer = null, walking = new Set();
function placeTokens() {
  const at = {};
  S.players.forEach((p) => {
    if (p.bankrupt) return;
    const pos = shown[p.id] ?? p.pos;
    (at[pos] = at[pos] || []).push(p);
  });
  document.querySelectorAll('#board .tile').forEach((t) => {
    const list = at[t.dataset.i] || [];
    t.querySelector('.toks').classList.toggle('crowd', list.length >= 3);
    t.querySelector('.toks').innerHTML = list.map((p) => tokenHTML(p, 'tok' + (p.jail && !walking.has(p.id) ? ' jailed' : '') + (p.id === you ? ' me' : '') + (walking.has(p.id) ? ' hop' : ''))).join('');
  });
}
function planWalks(fresh) {
  S.players.forEach((p) => {
    const from = shown[p.id];
    if (fresh || from == null || p.bankrupt) { shown[p.id] = p.pos; paths[p.id] = []; wasJailed[p.id] = p.jail; return; }
    const target = p.pos, path = [];
    if (from !== target) {
      const fwd = (a, b) => { const out = []; let x = a; while (x !== b) { x = (x + 1) % 40; out.push(x); } return out; };
      if (p.jail && !wasJailed[p.id] && target === 10) {
        // walk to "Go to Lockup" first if that is where the dice sent them, then jump
        const roll = S.dice ? S.dice[0] + S.dice[1] : 0;
        if ((from + roll) % 40 === 30) path.push(...fwd(from, 30));
        path.push(10);
      } else if ((from - target + 40) % 40 <= 3) {
        for (let x = from; x !== target;) { x = (x + 39) % 40; path.push(x); }
      } else path.push(...fwd(from, target));
    }
    paths[p.id] = path;
    wasJailed[p.id] = p.jail;
  });
  if (!walkTimer) walkStep();
}
function walkStep() {
  walkTimer = null;
  walking = new Set();
  let longest = 0;
  S.players.forEach((p) => {
    const path = paths[p.id];
    if (path && path.length) { shown[p.id] = path.shift(); walking.add(p.id); longest = Math.max(longest, path.length + 1); }
  });
  if (!walking.size) { if (S.status !== 'lobby') placeTokens(); return; }
  placeTokens();
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  walkTimer = setTimeout(walkStep, reduce ? 20 : Math.max(90, Math.min(220, 2600 / longest)));
}

function dieHTML(n, roll) {
  const pips = { 1: [5], 2: [1, 9], 3: [1, 5, 9], 4: [1, 3, 7, 9], 5: [1, 3, 5, 7, 9], 6: [1, 3, 4, 6, 7, 9] }[n];
  let cells = '';
  for (let k = 1; k <= 9; k++) cells += pips.includes(k) ? '<i></i>' : '<b></b>';
  return `<div class="die${roll ? ' roll' : ''}">${cells}</div>`;
}

function deedHTML(i) {
  const s = SPACES[i], pr = S.props[i];
  if (!s.price) {
    const what = {
      start: `Collect ${money(200)} every time you pass.`, jail: 'Just visiting, unless you were sent here.', rest: 'Nothing happens here. Enjoy the view.',
      gotojail: 'Go straight to Lockup. No $200.', tax: `Pay ${money(s.amount)} to the bank.`, card: 'Draw a card and do what it says.',
    }[s.type];
    return `<div class="deed"><div class="dh" style="background:var(--table)">${esc(s.name)}</div><div class="db"><p style="margin:0">${what}</p></div></div>`;
  }
  const owner = pr.owner ? P(pr.owner) : null;
  let head = '', body = '';
  if (s.type === 'prop') {
    const g = GROUPS[s.group];
    head = `<div class="dh" style="background:${g.color}">${esc(s.name)}<small>${g.name} group</small></div>`;
    // which rent applies right now: 0 base, 1 full group, 2-5 houses, 6 hotel
    const cur = !owner ? -1 : pr.houses ? pr.houses + 1 : ownsGroup(pr.owner, s.group) ? 1 : 0;
    const v = (n, k) => `<b class="${k === cur ? 'now' : ''}">${money(n)}</b>`;
    body = `<div><span>Rent</span><span>${v(s.rent[0], 0)} · group ${v(s.rent[0] * 2, 1)}</span></div>` +
      `<div><span>Houses</span><span>${[1, 2, 3, 4].map((h) => v(s.rent[h], h + 1)).join(' ')}</span></div>` +
      `<div><span>Hotel</span><span>${v(s.rent[5], 6)} · build ${money(g.house)}</span></div>`;
  } else if (s.type === 'station') {
    head = `<div class="dh" style="background:var(--ink)">${esc(s.name)}<small>Station</small></div>`;
    body = `<div><span>Rent if you own</span></div><div><span>1 · 2 · 3 · 4</span><span>${[1, 2, 3, 4].map((n) => `<b>${money(25 * 2 ** (n - 1))}</b>`).join(' ')}</span></div>`;
  } else {
    head = `<div class="dh" style="background:${s.kind === 'water' ? '#2d8fb5' : '#c9432a'}">${esc(s.name)}<small>Utility</small></div>`;
    body = `<div><span>Own 1</span><b>4× dice</b></div><div><span>Own both</span><b>10× dice</b></div>`;
  }
  body += `<div><span>Price</span><span><b>${money(s.price)}</b> · mortgage ${money(s.price / 2)}</span></div>`;
  const foot = owner ? `Owned by ${esc(owner.id === you ? 'you' : owner.name)}${pr.mortgaged ? ' · mortgaged' : ''}` : 'For sale';
  return `<div class="deed">${head}<div class="db">${body}</div><div class="df">${foot}</div></div>`;
}

function renderCenter() {
  const roll = S.rollSeq !== lastRollSeq && lastRollSeq !== null;
  const dice = S.dice ? `<div class="dice">${dieHTML(S.dice[0], roll)}${dieHTML(S.dice[1], roll)}</div>` : '<div class="dice"></div>';
  let pop = '';
  if (showCard) {
    pop = `<div class="cardpop ${showCard.deck}" data-close="card"><h4>${showCard.deck === 'lucky' ? 'Lucky Break' : 'Town Notice'}</h4><p>${esc(showCard.text)}</p><span class="small muted">Tap to close</span></div>`;
  }
  return `<div class="logo">Boomtown</div>${dice}${focusIdx != null ? deedHTML(focusIdx) : ''}${pop}`;
}

// ---------- action panel ----------
function renderAction() {
  const box = $('#action'), m = me();
  box.classList.toggle('mine', myTurn());
  if (S.status === 'over') {
    const w = P(S.winner);
    box.innerHTML = `<h2>${esc(w.id === you ? 'You win!' : w.name + ' wins!')}</h2>
      <ol class="stand">${S.standings.map((r) => { const p = P(r.id); return `<li>${tokenHTML(p, 'dot')}<span class="pname">${esc(p.name)}</span><span class="pcash">${money(r.worth)}</span></li>`; }).join('')}</ol>
      <p class="muted small">Ranked by total worth: cash, properties and buildings.</p>
      <div class="btns"><button class="btn primary" data-a="newGame">Play again</button></div>`;
    return;
  }
  const cp = current();
  let h = '';
  const myDebt = m && S.debts.find((d) => d.from === you);
  const auction = S.pending && S.pending.type === 'auction' ? S.pending : null;

  const last = S.log.length ? S.log[S.log.length - 1].t : '';
  if (last) h += `<p class="latest">${esc(last)}</p>`;
  if (!m) h += `<p class="muted">You are watching this game.</p>`;
  else if (m.bankrupt) h += `<p class="muted">You are out, but you can keep watching.</p>`;

  if (myDebt) {
    const short = myDebt.amount - m.cash;
    h += `<h2>You owe ${money(myDebt.amount)}</h2><p>You need to pay ${esc(nameOf(myDebt.to))} for ${esc(myDebt.reason)}.${short > 0 ? ` You are ${money(short)} short: sell buildings or mortgage properties below.` : ''}</p>
      <div class="btns"><button class="btn primary" data-a="payDebt" ${short > 0 ? 'disabled' : ''}>Pay ${money(myDebt.amount)}</button>
      <button class="btn" data-confirm="bankrupt">${confirmArm.bankrupt ? 'Tap again to go bankrupt' : 'Go bankrupt'}</button></div>`;
  } else if (auction) {
    const s = SPACES[auction.idx], inIt = m && auction.active.includes(you);
    const top = auction.bidder ? `${nameOf(auction.bidder)} leads with ${money(auction.bid)}` : 'No bids yet';
    h += `<h2>Auction: ${esc(s.name)}</h2><p>${esc(top)}. Still bidding: ${auction.active.map((id) => esc(nameOf(id))).join(', ')}.</p>`;
    if (inIt) {
      const b = auction.bid;
      h += `<div class="bidrow">${[10, 50, 100].map((inc) => `<button class="btn go" data-a="bid" data-amt="${b + inc}" ${b + inc > m.cash ? 'disabled' : ''}>${money(b + inc)}</button>`).join('')}</div>
        <div class="bidcustom"><input id="bidIn" type="number" inputmode="numeric" min="${b + 1}" placeholder="Other amount" aria-label="Bid amount"><button class="btn" data-a="bidCustom">Bid</button></div>
        <div class="btns"><button class="btn" data-a="pass" ${auction.bidder === you ? 'disabled' : ''}>${auction.bidder === you ? "You're winning" : 'Drop out'}</button></div>`;
    }
  } else if (myTurn()) {
    const pend = S.pending && S.pending.type === 'buy' ? S.pending : null;
    if (pend) {
      const s = SPACES[pend.idx];
      h += `<h2>Buy ${esc(s.name)}?</h2><p>It costs ${money(s.price)}. You have ${money(m.cash)}. If you pass, everyone can bid on it.</p>
        <div class="btns"><button class="btn primary" data-a="buy" ${m.cash < s.price ? 'disabled' : ''}>Buy for ${money(s.price)}</button><button class="btn" data-a="auction">Auction it</button></div>`;
    } else if (S.phase === 'roll') {
      if (m.jail) {
        h += `<h2>You're in Lockup</h2><p>Roll doubles to get out, pay ${money(JAIL_FEE)}, or use a Free Pass. Try ${m.jailTurns + 1} of 3.</p>
          <div class="btns"><button class="btn primary" data-a="roll">Roll for doubles</button><button class="btn" data-a="payJail" ${m.cash < JAIL_FEE ? 'disabled' : ''}>Pay ${money(JAIL_FEE)}</button>${m.jailCards ? '<button class="btn" data-a="useCard">Use Free Pass</button>' : ''}</div>`;
      } else {
        h += `<h2>${S.dice && S.rollSeq && lastWasDouble() ? 'Doubles! Roll again' : 'Your turn!'}</h2><div class="btns"><button class="btn primary" data-a="roll">Roll dice</button></div>`;
      }
    } else if (S.phase === 'end') {
      h += `<h2>Your turn</h2><p>Build, mortgage or trade if you like, then end your turn.</p><div class="btns"><button class="btn primary" data-a="endTurn">End turn</button></div>`;
    } else {
      const d = S.debts[0];
      h += `<h2>Waiting…</h2><p>${d ? esc(nameOf(d.from)) + ' needs to pay ' + money(d.amount) + '.' : 'Something is being settled.'}</p>`;
    }
  } else if (cp) {
    const d = S.debts[0];
    const what = d ? `${nameOf(d.from)} is raising ${money(d.amount)}…` : S.pending && S.pending.type === 'buy' ? `${cp.name} is deciding whether to buy ${SPACES[S.pending.idx].name}.` : S.phase === 'roll' ? `${cp.name} is about to roll.` : `${cp.name} is finishing their turn.`;
    h += `<h2 style="display:flex;gap:10px;align-items:center">${tokenHTML(cp, 'dot')}${esc(cp.name)}'s turn</h2><p>${esc(what)}</p>`;
  }

  // trades
  const t = S.trade;
  if (t && m) {
    if (t.to === you) h += `<div class="offer"><b>${esc(P(t.from).name)} offers you a trade</b>${tradeSummary(t, true)}<div class="btns" style="margin-top:8px"><button class="btn primary sm" data-a="acceptTrade">Accept</button><button class="btn sm" data-a="rejectTrade">Decline</button></div></div>`;
    else if (t.from === you) h += `<div class="offer"><b>Waiting for ${esc(P(t.to).name)} to answer your offer</b>${tradeSummary(t, false)}<div class="btns" style="margin-top:8px"><button class="btn sm" data-a="cancelTrade">Withdraw offer</button></div></div>`;
    else h += `<p class="muted small">${esc(P(t.from).name)} offered ${esc(P(t.to).name)} a trade.</p>`;
  }
  if (m && !m.bankrupt && !t && alive().length > 1) h += `<div class="btns" style="margin-top:10px"><button class="btn sm" data-a="openTrade">Offer a trade</button></div>`;
  box.innerHTML = h;
}
const alive = () => S.players.filter((p) => !p.bankrupt);
function lastWasDouble() { return S.dice && S.dice[0] === S.dice[1] && S.log.slice(-6).some((l) => l.t.includes('(doubles!)')); }
function propInfo(i) {
  const s = SPACES[i];
  if (s.type === 'prop') return { color: GROUPS[s.group].color, kind: GROUPS[s.group].name + ' group' };
  if (s.type === 'station') return { color: '#1d1f33', kind: 'Station' };
  return { color: '#9aa0b5', kind: 'Utility' };
}
function propPill(i) {
  const { color, kind } = propInfo(i);
  const mort = S.props[i].mortgaged ? ' · mortgaged' : '';
  return `<span class="pill"><i style="background:${color}"></i><span><b>${esc(SPACES[i].name)}</b><small>${kind}${mort}</small></span></span>`;
}
function tradeSummary(t, forMe) {
  const list = (arr, cash) => {
    const items = arr.map(propPill);
    if (cash) items.push(`<span class="pill cashpill">${money(cash)} cash</span>`);
    return items.length ? items.join('') : '<span class="muted">nothing</span>';
  };
  const [a, b] = forMe ? [t.get, t.give] : [t.give, t.get];
  const [ac, bc] = forMe ? [t.getCash, t.giveCash] : [t.giveCash, t.getCash];
  return `<div class="tside"><span class="tlabel">You give</span><div class="pills">${list(a, ac)}</div></div>
    <div class="tside"><span class="tlabel">You get</span><div class="pills">${list(b, bc)}</div></div>`;
}

// ---------- players / mine / log ----------
function renderPlayers() {
  $('#players').innerHTML = S.players.map((p, k) => {
    const badges = [
      p.id === S.hostId ? '<span class="badge soft">host</span>' : '',
      p.bot ? '<span class="badge soft">computer</span>' : '',
      p.jail ? '<span class="badge warn">in Lockup</span>' : '',
      p.jailCards ? `<span class="badge soft">Free Pass ×${p.jailCards}</span>` : '',
      !p.online && !p.bankrupt ? '<span class="badge soft">away</span>' : '',
    ].join(' ');
    const cls = [k === S.turn && S.status === 'playing' ? 'turn' : '', p.bankrupt ? 'out' : ''].join(' ');
    return `<li class="${cls}">${tokenHTML(p, 'dot')}<span class="pname">${esc(p.name)}${p.id === you ? ' (you)' : ''}<span class="pmeta">${p.bankrupt ? 'Bankrupt' : esc(SPACES[p.pos].name)} ${badges}</span></span><span class="pcash">${money(p.cash)}</span></li>`;
  }).join('');
}

function renderMine() {
  const m = me();
  if (!m || m.bankrupt) { $('#mine').innerHTML = '<p class="muted small">Nothing here.</p>'; return; }
  const owned = SPACES.map((s, i) => i).filter((i) => S.props[i] && S.props[i].owner === you);
  if (!owned.length) { $('#mine').innerHTML = '<p class="muted small">You don\'t own anything yet. Land on a space that\'s for sale to buy it.</p>'; return; }
  $('#mine').innerHTML = owned.map((i) => {
    const s = SPACES[i], pr = S.props[i];
    const color = propInfo(i).color;
    const stat = pr.mortgaged ? 'Mortgaged' : `${s.type === 'prop' && pr.houses ? (pr.houses === 5 ? 'Hotel · ' : pr.houses + ' house' + (pr.houses > 1 ? 's' : '') + ' · ') : ''}Rent ${typeof rentNow(i) === 'number' ? money(rentNow(i)) : rentNow(i)}`;
    const b = [];
    if (s.type === 'prop' && ownsGroup(you, s.group) && !pr.mortgaged) {
      const cost = GROUPS[s.group].house;
      if (pr.houses < 5) b.push(`<button class="btn sm go" data-a="build" data-i="${i}" ${m.cash < cost ? 'disabled' : ''}>Build (${money(cost)})</button>`);
      if (pr.houses > 0) b.push(`<button class="btn sm" data-a="sell" data-i="${i}">Sell building (+${money(cost / 2)})</button>`);
    }
    if (!pr.mortgaged && !(s.type === 'prop' && groupHasHouses(s.group))) b.push(`<button class="btn sm" data-a="mortgage" data-i="${i}">Mortgage (+${money(s.price / 2)})</button>`);
    if (pr.mortgaged) { const c = Math.ceil(s.price / 2 * 1.1); b.push(`<button class="btn sm" data-a="unmortgage" data-i="${i}" ${m.cash < c ? 'disabled' : ''}>Pay off (${money(c)})</button>`); }
    return `<div class="mine-row"><span class="chip" style="background:${color}"></span><div><div class="mname">${esc(s.name)}</div><div class="mstat">${stat}</div></div><div class="mbtns">${b.join('')}</div></div>`;
  }).join('');
}

function renderLog() {
  $('#log').innerHTML = S.log.slice().reverse().map((l) => `<li>${esc(l.t)}</li>`).join('');
}

function renderHost() {
  const box = $('#hostTools');
  if (S.hostId !== you || S.status !== 'playing') { box.hidden = true; return; }
  box.hidden = false;
  const others = S.players.filter((p) => !p.bankrupt && p.id !== you);
  box.innerHTML = `<h2>Host tools</h2>
    <p class="muted small">If someone has to leave, remove them. Their properties go back to the bank.</p>
    <div class="btns row gap" style="margin-bottom:12px">${others.map((p) => `<button class="btn sm" data-confirm="kick:${p.id}">${confirmArm['kick:' + p.id] ? 'Tap again to remove ' + esc(p.name) : 'Remove ' + esc(p.name)}</button>`).join('')}</div>
    <button class="btn sm" data-confirm="endGame">${confirmArm.endGame ? 'Tap again: end now, richest wins' : 'End game now (richest wins)'}</button>`;
}

// ---------- lobby / home ----------
function renderLobby() {
  $('#lobbyCode').innerHTML = S.code.split('').map((c) => `<span>${esc(c)}</span>`).join('');
  $('#lobbyCount').textContent = `(${S.players.length} of 6)`;
  const host = S.hostId === you;
  $('#lobbyPlayers').innerHTML = S.players.map((p) => `<li>${tokenHTML(p, 'dot')}<span class="pname">${esc(p.name)}${p.id === you ? ' (you)' : ''}</span>${p.id === S.hostId ? '<span class="badge soft">host</span>' : ''}${p.bot ? '<span class="badge soft">computer</span>' : ''}${p.bot && host ? `<button class="btn sm" data-a="removeBot" data-target="${p.id}" aria-label="Remove ${esc(p.name)}">Remove</button>` : ''}</li>`).join('');
  $('#addBotBtn').hidden = !host || S.players.length >= 6;
  $('#botNote').hidden = !host || S.players.length >= 6;
  const m = me();
  $('#swatches').innerHTML = TOKEN_COLORS.map((c) => {
    const taken = S.players.some((p) => p.color === c && p.id !== you);
    return `<button style="background:${c}" data-color="${c}" aria-label="Color" aria-pressed="${m && m.color === c}" ${taken ? 'disabled' : ''}></button>`;
  }).join('');
  $('#startBtn').hidden = !host;
  $('#startBtn').disabled = S.players.length < 2;
  $('#lobbyHint').textContent = host ? (S.players.length < 2 ? 'Waiting for at least one more player. You can also add a computer player.' : 'Everyone in? Tap Start game.') : 'Waiting for the host to start the game.';
}

function drawSkyline() {
  const el = $('#skyline');
  if (el.firstChild) return;
  const cols = ['#ff5a3c', '#ffd23f', '#3fb6e0', '#27a35f', '#e2589c', '#fffdf7', '#f08a24'];
  let s = 7, x = 0, out = '';
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  while (x < 400) {
    const w = 24 + rnd() * 30, h = 40 + rnd() * 70, c = cols[Math.floor(rnd() * cols.length)];
    out += `<rect x="${x}" y="${120 - h}" width="${w}" height="${h}" fill="${c}" stroke="#1d1f33" stroke-width="2"/>`;
    if (rnd() > 0.5) out += `<path d="M${x} ${120 - h}l${w / 2} -14l${w / 2} 14z" fill="#1d1f33"/>`;
    for (let wy = 120 - h + 10; wy < 108; wy += 16) out += `<rect x="${x + w / 2 - 4}" y="${wy}" width="8" height="8" fill="#262f6e"/>`;
    x += w + 3;
  }
  el.innerHTML = `<svg viewBox="0 0 400 120" preserveAspectRatio="xMidYMax slice">${out}</svg>`;
}

// ---------- render ----------
function render() {
  const screen = !S ? 'home' : S.status === 'lobby' ? 'lobby' : 'game';
  ['home', 'lobby', 'game'].forEach((id) => ($('#' + id).hidden = id !== screen));
  if (screen === 'home') {
    drawSkyline();
    if (!$('#nameIn').value) $('#nameIn').value = store.get('bt_name') || '';
    const c = urlCode(); if (c && !$('#codeIn').value) $('#codeIn').value = c;
    // arriving from an invite link: joining is the main action
    const invited = !!c;
    $('#joinBtn').className = invited ? 'btn primary' : 'btn';
    $('#joinBtn').textContent = invited ? `Join game ${c}` : 'Join';
    $('#createBtn').className = invited ? 'btn wide' : 'btn primary wide';
    $('#homeForm').classList.toggle('invited', invited);
    $('#homeForm .or span').textContent = invited ? 'or start your own game' : 'or join with a code';
    document.title = 'Boomtown';
    return;
  }
  if (screen === 'lobby') { renderLobby(); document.title = `Boomtown · ${S.code}`; return; }

  // keep focus on whatever matters now
  if (S.rollSeq !== lastRollSeq) focusIdx = null;
  if (S.pending) focusIdx = S.pending.idx;
  if (focusIdx == null && current()) focusIdx = current().pos;
  if (S.lastCard && S.lastCard.k !== lastCardK) {
    if (lastCardK !== null) { showCard = S.lastCard; clearTimeout(cardTimer); cardTimer = setTimeout(() => { showCard = null; S && render(); }, 6000); }
    lastCardK = S.lastCard.k;
  }

  const active = document.activeElement, keepId = active && active.id, keepVal = active && active.value;
  $('#gameCode').textContent = S.code;
  const m = me();
  $('#topCash').textContent = m ? money(m.cash) : 'Watching';
  renderBoard(); renderAction(); renderPlayers(); renderMine(); renderLog(); renderHost();
  lastRollSeq = S.rollSeq;
  if (keepId && keepId === 'bidIn' && $('#bidIn')) { $('#bidIn').value = keepVal; $('#bidIn').focus(); }
  document.title = myTurn() ? '● Your turn · Boomtown' : `Boomtown · ${S.code}`;
}

// ---------- trade dialog ----------
function tradeable(pid) {
  return SPACES.map((s, i) => i).filter((i) => S.props[i] && S.props[i].owner === pid && !(SPACES[i].type === 'prop' && groupHasHouses(SPACES[i].group)));
}
function openTrade() {
  const others = alive().filter((p) => p.id !== you);
  trade = { to: others[0].id, give: new Set(), get: new Set() };
  $('#giveCash').value = 0; $('#getCash').value = 0;
  drawTrade(); $('#tradeBox').hidden = false;
}
function drawTrade() {
  const others = alive().filter((p) => p.id !== you);
  $('#tradeWho').innerHTML = others.map((p) => `<button data-to="${p.id}" aria-pressed="${trade.to === p.id}">${tokenHTML(p, 'dot')}${esc(p.name)}</button>`).join('');
  const list = (pid, set, side) => {
    const ids = tradeable(pid);
    return ids.length ? ids.map((i) => `<label><input type="checkbox" data-side="${side}" value="${i}" ${set.has(i) ? 'checked' : ''}><span class="chip" style="height:30px;width:12px;background:${propInfo(i).color}"></span><span><b>${esc(SPACES[i].name)}</b><small class="muted" style="display:block">${propInfo(i).kind}${S.props[i].mortgaged ? ' · mortgaged' : ''}</small></span></label>`).join('') : '<span class="none">No properties to trade</span>';
  };
  $('#tradeGive').innerHTML = list(you, trade.give, 'give');
  $('#tradeGet').innerHTML = list(trade.to, trade.get, 'get');
}

// ---------- events ----------
document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-a],[data-i],[data-color],[data-confirm],[data-to],[data-close]');
  if (!t) return;
  if (t.dataset.close === 'card') { showCard = null; render(); return; }
  if (t.dataset.color) return act('color', { color: t.dataset.color });
  if (t.dataset.to) { trade.to = t.dataset.to; trade.get.clear(); drawTrade(); return; }
  if (t.dataset.confirm) {
    const key = t.dataset.confirm;
    if (confirmArm[key]) {
      delete confirmArm[key];
      if (key.startsWith('kick:')) act('kick', { target: key.slice(5) }); else act(key);
    } else {
      confirmArm[key] = true; render();
      setTimeout(() => { if (confirmArm[key]) { delete confirmArm[key]; S && render(); } }, 4000);
    }
    return;
  }
  const a = t.dataset.a;
  if (!a && t.classList.contains('tile')) { focusIdx = Number(t.dataset.i); render(); return; }
  if (!a) return;
  if (a === 'bid') return act('bid', { amount: Number(t.dataset.amt) });
  if (a === 'removeBot') return act('removeBot', { target: t.dataset.target });
  if (a === 'bidCustom') { const v = Number($('#bidIn').value); if (!v) return toast('Type an amount first.'); return act('bid', { amount: v }); }
  if (['build', 'sell', 'mortgage', 'unmortgage'].includes(a)) return act(a, { idx: Number(t.dataset.i) });
  if (a === 'openTrade') return openTrade();
  if (a === 'newGame') { store.set('bt_code', null); S = null; you = null; history.replaceState(null, '', '/'); location.reload(); return; }
  act(a);
});
document.addEventListener('change', (e) => {
  const side = e.target.dataset && e.target.dataset.side;
  if (!side || !trade) return;
  const set = side === 'give' ? trade.give : trade.get, i = Number(e.target.value);
  e.target.checked ? set.add(i) : set.delete(i);
});
$('#tradeCancel').onclick = () => { $('#tradeBox').hidden = true; trade = null; };
$('#tradeBox').addEventListener('click', (e) => { if (e.target.id === 'tradeBox') { $('#tradeBox').hidden = true; trade = null; } });
$('#tradeSend').onclick = () => {
  act('propose', { to: trade.to, give: [...trade.give], get: [...trade.get], giveCash: Number($('#giveCash').value) || 0, getCash: Number($('#getCash').value) || 0 });
  $('#tradeBox').hidden = true; trade = null;
};

$('#createBtn').onclick = () => {
  const name = $('#nameIn').value.trim();
  if (!name) { $('#nameIn').focus(); return toast('Type your name first.'); }
  store.set('bt_name', name);
  send({ type: 'create', name });
};
// pressing Enter joins when a code is filled in, otherwise starts a game
$('#homeForm').addEventListener('submit', (e) => {
  e.preventDefault();
  ($('#codeIn').value.trim().length === 4 ? $('#joinBtn') : $('#createBtn')).click();
});
$('#joinBtn').onclick = () => {
  const name = $('#nameIn').value.trim(), code = $('#codeIn').value.trim().toUpperCase();
  if (!name) { $('#nameIn').focus(); return toast('Type your name first.'); }
  if (code.length !== 4) { $('#codeIn').focus(); return toast('Game codes have 4 letters.'); }
  store.set('bt_name', name);
  send({ type: 'join', code, name });
};
$('#codeIn').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#joinBtn').click(); } });
$('#nameIn').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#homeForm').requestSubmit(); } });
$('#startBtn').onclick = () => act('start');
$('#addBotBtn').onclick = () => act('addBot');
$('#leaveBtn').onclick = () => act('leave');
$('#shareBtn').onclick = async () => {
  const url = location.origin + '/?code=' + S.code;
  const text = `Join our Boomtown game! Code: ${S.code}`;
  try {
    if (navigator.share) { await navigator.share({ title: 'Boomtown', text, url }); return; }
  } catch (err) { if (err && err.name === 'AbortError') return; }
  try { await navigator.clipboard.writeText(`${text} ${url}`); toast('Invite link copied. Paste it in a text to your family.'); }
  catch { toast(`Send them this link: ${url}`); }
};

connect();
// a light ping while the page is open keeps free hosting from putting the server to sleep mid-game
setInterval(() => { if (S && S.status !== 'over') fetch('/healthz').catch(() => {}); }, 4 * 60 * 1000);
}
