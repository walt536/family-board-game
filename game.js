// Boomtown game engine. All rules live here; clients only send intents.
const { GROUPS, SPACES, LUCKY, NOTICE, TOKEN_COLORS, START_CASH, PASS_START, JAIL_FEE } = require('./public/board.js');

const MAX_PLAYERS = 6;
const BOT_NAMES = ['Robo Rita', 'Chip', 'Bolt', 'Gizmo', 'Pixel'];
const rid = () => Math.random().toString(36).slice(2, 10);
const shuffle = (n) => {
  const a = [...Array(n).keys()];
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};
const die = () => 1 + Math.floor(Math.random() * 6);
const isOwnable = (i) => !!SPACES[i] && !!SPACES[i].price;
const groupIdx = (group) => SPACES.map((s, i) => (s.group === group ? i : -1)).filter((i) => i >= 0);
const money = (n) => '$' + n;

function createGame(code) {
  const g = {
    code, status: 'lobby', hostId: null, players: [], props: {}, turn: 0,
    phase: 'roll', rolled: false, dice: null, rollSeq: 0, doubles: 0, canRollAgain: false,
    pending: null, debts: [], trade: null, log: [], logSeq: 0, lastCard: null,
    decks: { lucky: shuffle(LUCKY.length), notice: shuffle(NOTICE.length) },
    winner: null, standings: null, created: Date.now(), updated: Date.now(),
  };
  SPACES.forEach((s, i) => { if (s.price) g.props[i] = { owner: null, houses: 0, mortgaged: false }; });
  return g;
}

const P = (g, id) => g.players.find((p) => p.id === id);
const cur = (g) => g.players[g.turn];
const alive = (g) => g.players.filter((p) => !p.bankrupt);
function log(g, text) {
  g.log.push({ k: ++g.logSeq, t: text });
  if (g.log.length > 80) g.log.splice(0, g.log.length - 80);
}

// ---------- lobby ----------
function addPlayer(g, token, name) {
  const existing = g.players.find((p) => p.token === token);
  if (existing) { if (name && g.status === 'lobby') existing.name = name; return { player: existing }; }
  if (g.status !== 'lobby') return { error: 'That game has already started.' };
  if (g.players.length >= MAX_PLAYERS) return { error: 'That game is full (6 players).' };
  const used = new Set(g.players.map((p) => p.color));
  const p = {
    id: rid(), token, name, color: TOKEN_COLORS.find((c) => !used.has(c)) || TOKEN_COLORS[0],
    cash: START_CASH, pos: 0, jail: false, jailTurns: 0, jailCards: 0, bankrupt: false,
  };
  g.players.push(p);
  if (!g.hostId) g.hostId = p.id;
  log(g, `${name} joined.`);
  return { player: p };
}

// ---------- property helpers ----------
const ownsGroup = (g, pid, group) => groupIdx(group).every((i) => g.props[i].owner === pid);
const groupHasHouses = (g, group) => groupIdx(group).some((i) => g.props[i].houses > 0);
function countOwned(g, pid, type) {
  return SPACES.reduce((n, s, i) => n + (s.type === type && g.props[i].owner === pid ? 1 : 0), 0);
}
function rentFor(g, i, diceTotal, special) {
  const s = SPACES[i], pr = g.props[i];
  if (s.type === 'prop') {
    if (pr.houses > 0) return s.rent[pr.houses];
    return ownsGroup(g, pr.owner, s.group) ? s.rent[0] * 2 : s.rent[0];
  }
  if (s.type === 'station') {
    const r = 25 * 2 ** (countOwned(g, pr.owner, 'station') - 1);
    return special === 'double' ? r * 2 : r;
  }
  if (s.type === 'utility') {
    const mult = special === 'ten' ? 10 : countOwned(g, pr.owner, 'utility') === 2 ? 10 : 4;
    return mult * diceTotal;
  }
  return 0;
}
function netWorth(g, p) {
  let w = p.cash;
  SPACES.forEach((s, i) => {
    const pr = g.props[i];
    if (!pr || pr.owner !== p.id) return;
    w += pr.mortgaged ? s.price / 2 : s.price;
    if (s.type === 'prop') w += pr.houses * GROUPS[s.group].house;
  });
  return w;
}

// ---------- money ----------
function pay(g, from, to, amount, reason) {
  if (amount <= 0) return;
  const toP = to === 'bank' ? null : P(g, to);
  if (from.cash >= amount) {
    from.cash -= amount;
    if (toP) toP.cash += amount;
  } else {
    g.debts.push({ from: from.id, to, amount, reason });
    log(g, `${from.name} owes ${money(amount)} ${toP ? 'to ' + toP.name : 'to the bank'} but is short. Sell or mortgage to pay, or go bankrupt.`);
  }
}

// ---------- movement ----------
function moveTo(g, p, dest, special) {
  if (dest < p.pos) { p.cash += PASS_START; log(g, `${p.name} passed Start and collected ${money(PASS_START)}.`); }
  p.pos = dest;
  land(g, p, special);
}
function moveBy(g, p, n) {
  const raw = p.pos + n;
  if (raw >= 40) { p.cash += PASS_START; log(g, `${p.name} passed Start and collected ${money(PASS_START)}.`); }
  p.pos = ((raw % 40) + 40) % 40;
  land(g, p);
}
function sendToJail(g, p) {
  p.pos = 10; p.jail = true; p.jailTurns = 0;
  g.canRollAgain = false; g.doubles = 0;
  log(g, `${p.name} went to Lockup.`);
}

function land(g, p, special) {
  const i = p.pos, s = SPACES[i];
  if (isOwnable(i)) {
    const pr = g.props[i];
    if (!pr.owner) {
      g.pending = { type: 'buy', idx: i, player: p.id };
    } else if (pr.owner !== p.id) {
      const owner = P(g, pr.owner);
      if (pr.mortgaged) log(g, `${p.name} landed on ${s.name}. It is mortgaged, so no rent.`);
      else {
        const total = g.dice ? g.dice[0] + g.dice[1] : 7;
        const rent = rentFor(g, i, total, special);
        log(g, `${p.name} landed on ${s.name} and pays ${owner.name} ${money(rent)} rent.`);
        pay(g, p, owner.id, rent, `rent on ${s.name}`);
      }
    } else log(g, `${p.name} landed on their own ${s.name}.`);
  } else if (s.type === 'tax') {
    log(g, `${p.name} paid ${s.name} of ${money(s.amount)}.`);
    pay(g, p, 'bank', s.amount, s.name);
  } else if (s.type === 'gotojail') {
    sendToJail(g, p);
  } else if (s.type === 'card') {
    drawCard(g, p, s.deck);
  }
}

function drawCard(g, p, deck) {
  const list = deck === 'lucky' ? LUCKY : NOTICE;
  const ci = g.decks[deck].shift();
  g.decks[deck].push(ci);
  const c = list[ci];
  g.lastCard = { deck, text: c.text, player: p.id, k: g.logSeq + 1 };
  log(g, `${p.name} drew ${deck === 'lucky' ? 'Lucky Break' : 'Town Notice'}: “${c.text}”`);
  switch (c.t) {
    case 'move': moveTo(g, p, c.to); break;
    case 'back': p.pos = (p.pos + 37) % 40; land(g, p); break;
    case 'jail': sendToJail(g, p); break;
    case 'jailcard': p.jailCards++; break;
    case 'cash': if (c.amt > 0) p.cash += c.amt; else pay(g, p, 'bank', -c.amt, 'a card'); break;
    case 'each':
      alive(g).filter((o) => o.id !== p.id).forEach((o) => {
        if (c.amt > 0) pay(g, o, p.id, c.amt, 'a card'); else pay(g, p, o.id, -c.amt, 'a card');
      });
      break;
    case 'repairs': {
      let cost = 0;
      SPACES.forEach((s, i) => {
        const pr = g.props[i];
        if (pr && pr.owner === p.id && pr.houses) cost += pr.houses === 5 ? c.hotel : pr.houses * c.house;
      });
      if (cost) pay(g, p, 'bank', cost, 'repairs'); else log(g, `${p.name} has no buildings, so pays nothing.`);
      break;
    }
    case 'nearest': {
      let d = p.pos;
      do { d = (d + 1) % 40; } while (SPACES[d].type !== c.kind);
      moveTo(g, p, d, c.kind === 'station' ? 'double' : 'ten');
      break;
    }
  }
}

// ---------- turn flow ----------
function settle(g) {
  if (g.status !== 'playing') return;
  if (g.pending || g.debts.length) { g.phase = 'wait'; return; }
  const p = cur(g);
  g.phase = !g.rolled || (g.canRollAgain && !p.jail && !p.bankrupt) ? 'roll' : 'end';
}
function nextTurn(g) {
  g.doubles = 0; g.canRollAgain = false; g.turnNo = (g.turnNo || 0) + 1;
  if (g.status !== 'playing') return;
  let n = g.turn;
  for (let k = 0; k < g.players.length; k++) {
    n = (n + 1) % g.players.length;
    if (!g.players[n].bankrupt) break;
  }
  g.turn = n; g.rolled = false;
  settle(g);
}

function goBankrupt(g, p, creditorId) {
  const c = creditorId && creditorId !== 'bank' ? P(g, creditorId) : null;
  SPACES.forEach((s, i) => {
    const pr = g.props[i];
    if (!pr || pr.owner !== p.id) return;
    if (pr.houses) { p.cash += (pr.houses * GROUPS[s.group].house) / 2; pr.houses = 0; }
    if (c && !c.bankrupt) pr.owner = c.id;
    else { pr.owner = null; pr.mortgaged = false; }
  });
  if (c && !c.bankrupt) { c.cash += p.cash; c.jailCards += p.jailCards; }
  p.cash = 0; p.jailCards = 0; p.bankrupt = true; p.jail = false;
  g.debts = g.debts.filter((d) => d.from !== p.id && d.to !== p.id);
  if (g.trade && (g.trade.from === p.id || g.trade.to === p.id)) g.trade = null;
  log(g, `${p.name} is bankrupt${c ? ' and hands everything to ' + c.name : ''}.`);
  const a = g.pending;
  if (a && a.type === 'buy' && a.player === p.id) g.pending = null;
  if (a && a.type === 'auction') {
    a.active = a.active.filter((id) => id !== p.id);
    if (a.bidder === p.id) { a.bidder = null; a.bid = 0; }
    checkAuction(g);
  }
  const left = alive(g);
  if (left.length <= 1) { finish(g, left[0] || null); return; }
  if (!left.some((o) => !o.bot)) { log(g, 'Only computer players are left.'); finish(g, null); return; }
  if (cur(g).id === p.id) nextTurn(g);
  else settle(g);
}

function finish(g, winner) {
  g.status = 'over';
  g.standings = g.players
    .map((p) => ({ id: p.id, worth: p.bankrupt ? 0 : netWorth(g, p) }))
    .sort((a, b) => b.worth - a.worth);
  g.winner = winner ? winner.id : g.standings[0].id;
  g.pending = null; g.trade = null; g.debts = [];
  log(g, `Game over! ${P(g, g.winner).name} wins.`);
}

function checkAuction(g) {
  const a = g.pending;
  if (!a || a.type !== 'auction') return;
  const s = SPACES[a.idx];
  if (a.bidder && a.active.length === 1 && a.active[0] === a.bidder) {
    const w = P(g, a.bidder);
    w.cash -= a.bid; g.props[a.idx].owner = w.id;
    log(g, `${w.name} won the auction for ${s.name} at ${money(a.bid)}.`);
    g.pending = null; settle(g);
  } else if (!a.active.length) {
    log(g, `Nobody bid on ${s.name}. It stays with the bank.`);
    g.pending = null; settle(g);
  }
}

function validTrade(g, t) {
  const from = P(g, t.from), to = P(g, t.to);
  if (!from || !to || from.bankrupt || to.bankrupt || from.id === to.id) return 'Pick another player to trade with.';
  if (!t.give.length && !t.get.length && !t.giveCash && !t.getCash) return 'The trade is empty.';
  for (const i of t.give) if (!isOwnable(i) || g.props[i].owner !== from.id) return 'You no longer own one of those properties.';
  for (const i of t.get) if (!isOwnable(i) || g.props[i].owner !== to.id) return `${to.name} no longer owns one of those properties.`;
  for (const i of [...t.give, ...t.get]) {
    const s = SPACES[i];
    if (s.type === 'prop' && groupHasHouses(g, s.group)) return `Sell the buildings on the ${GROUPS[s.group].name} group before trading ${s.name}.`;
  }
  if (from.cash < t.giveCash) return `${from.name} doesn't have ${money(t.giveCash)}.`;
  if (to.cash < t.getCash) return `${to.name} doesn't have ${money(t.getCash)}.`;
  return null;
}

const int = (v) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n >= 0 ? n : 0; };

// ---------- actions ----------
function act(g, pid, m) {
  const p = P(g, pid);
  if (!p) return 'You are not in this game.';
  const isHost = g.hostId === pid;
  const a = m.action;

  if (g.status === 'lobby') {
    if (a === 'color') {
      if (!TOKEN_COLORS.includes(m.color)) return 'Unknown color.';
      if (g.players.some((o) => o.color === m.color && o.id !== pid)) return 'Someone already has that color.';
      p.color = m.color; return null;
    }
    if (a === 'leave') {
      g.players = g.players.filter((o) => o.id !== pid);
      log(g, `${p.name} left.`);
      if (g.hostId === pid) { const h = g.players.find((o) => !o.bot); g.hostId = h ? h.id : null; }
      if (!g.players.some((o) => !o.bot)) g.players = [];
      return null;
    }
    if (a === 'addBot') {
      if (!isHost) return 'Only the host can add computer players.';
      if (g.players.length >= MAX_PLAYERS) return 'The game is full (6 players).';
      const used = new Set(g.players.map((o) => o.name));
      const name = BOT_NAMES.find((n) => !used.has(n)) || 'Robot ' + g.players.length;
      const { player } = addPlayer(g, 'bot' + rid() + rid(), name);
      player.bot = true;
      return null;
    }
    if (a === 'removeBot') {
      if (!isHost) return 'Only the host can remove computer players.';
      const o = P(g, m.target);
      if (!o || !o.bot) return 'That is not a computer player.';
      g.players = g.players.filter((x) => x.id !== o.id);
      log(g, `${o.name} left.`);
      return null;
    }
    if (a === 'start') {
      if (!isHost) return 'Only the host can start the game.';
      if (g.players.length < 2) return 'You need at least 2 players.';
      const order = shuffle(g.players.length);
      g.players = order.map((k) => g.players[k]);
      g.status = 'playing'; g.turn = 0; g.phase = 'roll';
      log(g, `Game started! ${g.players[0].name} goes first.`);
      return null;
    }
    return 'The game has not started yet.';
  }
  if (g.status !== 'playing') return 'The game is over.';
  if (a === 'kick') {
    if (!isHost) return 'Only the host can do that.';
    const o = P(g, m.target);
    if (!o || o.bankrupt || o.id === pid) return 'Pick another player.';
    log(g, `The host removed ${o.name} from the game.`);
    goBankrupt(g, o, 'bank'); return null;
  }
  if (a === 'endGame') {
    if (!isHost) return 'Only the host can end the game.';
    log(g, 'The host ended the game. Richest player wins.');
    finish(g, null); return null;
  }
  if (p.bankrupt) return 'You are out of this game, but you can keep watching.';
  const mine = cur(g).id === pid;
  const auction = g.pending && g.pending.type === 'auction' ? g.pending : null;

  switch (a) {
    case 'roll': {
      if (!mine) return "It's not your turn.";
      if (g.phase !== 'roll') return 'You cannot roll right now.';
      const d1 = die(), d2 = die(), dbl = d1 === d2, total = d1 + d2;
      g.dice = [d1, d2]; g.rollSeq++; g.rolled = true;
      log(g, `${p.name} rolled ${d1} + ${d2}${dbl ? ' (doubles!)' : ''}.`);
      if (p.jail) {
        g.canRollAgain = false;
        if (dbl) { p.jail = false; p.jailTurns = 0; log(g, `${p.name} rolled doubles and walks out of Lockup.`); moveBy(g, p, total); }
        else {
          p.jailTurns++;
          if (p.jailTurns >= 3) {
            p.jail = false; p.jailTurns = 0;
            log(g, `${p.name} must pay ${money(JAIL_FEE)} after three tries.`);
            pay(g, p, 'bank', JAIL_FEE, 'Lockup fee');
            moveBy(g, p, total);
          } else log(g, `${p.name} stays in Lockup.`);
        }
      } else if (dbl && ++g.doubles === 3) {
        log(g, `Three doubles in a row! Speeding ticket.`);
        sendToJail(g, p);
      } else {
        g.canRollAgain = dbl;
        moveBy(g, p, total);
      }
      settle(g); return null;
    }
    case 'payJail': case 'useCard': {
      if (!mine || g.phase !== 'roll' || !p.jail) return 'You are not in Lockup.';
      if (a === 'useCard') { if (!p.jailCards) return 'You have no Free Pass.'; p.jailCards--; log(g, `${p.name} used a Free Pass.`); }
      else { if (p.cash < JAIL_FEE) return `You need ${money(JAIL_FEE)}.`; p.cash -= JAIL_FEE; log(g, `${p.name} paid ${money(JAIL_FEE)} to leave Lockup.`); }
      p.jail = false; p.jailTurns = 0; return null;
    }
    case 'buy': {
      const b = g.pending;
      if (!b || b.type !== 'buy' || b.player !== pid) return 'Nothing to buy right now.';
      const s = SPACES[b.idx];
      if (p.cash < s.price) return `You need ${money(s.price)}. Mortgage something or auction it.`;
      p.cash -= s.price; g.props[b.idx].owner = pid; g.pending = null;
      log(g, `${p.name} bought ${s.name} for ${money(s.price)}.`);
      settle(g); return null;
    }
    case 'auction': {
      const b = g.pending;
      if (!b || b.type !== 'buy' || b.player !== pid) return 'Nothing to auction right now.';
      g.pending = { type: 'auction', idx: b.idx, bid: 0, bidder: null, active: alive(g).map((o) => o.id) };
      log(g, `${SPACES[b.idx].name} is up for auction! Everyone can bid.`);
      return null;
    }
    case 'bid': {
      if (!auction || !auction.active.includes(pid)) return 'You are not in this auction.';
      const amt = int(m.amount);
      if (amt <= auction.bid) return `Bid more than ${money(auction.bid)}.`;
      if (amt > p.cash) return `You only have ${money(p.cash)}.`;
      auction.bid = amt; auction.bidder = pid;
      log(g, `${p.name} bids ${money(amt)}.`);
      checkAuction(g); return null;
    }
    case 'pass': {
      if (!auction || !auction.active.includes(pid)) return 'You are not in this auction.';
      if (auction.bidder === pid) return 'You are the top bidder.';
      auction.active = auction.active.filter((id) => id !== pid);
      log(g, `${p.name} drops out of the auction.`);
      checkAuction(g); return null;
    }
    case 'build': case 'sell': case 'mortgage': case 'unmortgage': {
      const i = int(m.idx), s = SPACES[i], pr = g.props[i];
      if (!pr || pr.owner !== pid) return "That isn't yours.";
      if (a === 'build' || a === 'sell') {
        if (s.type !== 'prop') return 'You can only build on streets.';
        const grp = groupIdx(s.group), hs = grp.map((k) => g.props[k].houses), cost = GROUPS[s.group].house;
        if (a === 'build') {
          if (!ownsGroup(g, pid, s.group)) return `Own every ${GROUPS[s.group].name} street first.`;
          if (grp.some((k) => g.props[k].mortgaged)) return 'Pay off the mortgages in this group first.';
          if (pr.houses >= 5) return 'It already has a hotel.';
          if (pr.houses > Math.min(...hs)) return 'Build evenly: add to the other streets in this group first.';
          if (p.cash < cost) return `A building costs ${money(cost)}.`;
          p.cash -= cost; pr.houses++;
          log(g, `${p.name} built ${pr.houses === 5 ? 'a hotel' : 'a house'} on ${s.name}.`);
        } else {
          if (!pr.houses) return 'There is nothing to sell there.';
          if (pr.houses < Math.max(...hs)) return 'Sell evenly: sell from the other streets in this group first.';
          pr.houses--; p.cash += cost / 2;
          log(g, `${p.name} sold a building on ${s.name} for ${money(cost / 2)}.`);
        }
      } else if (a === 'mortgage') {
        if (pr.mortgaged) return 'Already mortgaged.';
        if (s.type === 'prop' && groupHasHouses(g, s.group)) return 'Sell the buildings in this group first.';
        pr.mortgaged = true; p.cash += s.price / 2;
        log(g, `${p.name} mortgaged ${s.name} for ${money(s.price / 2)}.`);
      } else {
        if (!pr.mortgaged) return 'It is not mortgaged.';
        const cost = Math.ceil((s.price / 2) * 1.1);
        if (p.cash < cost) return `Paying it off costs ${money(cost)}.`;
        p.cash -= cost; pr.mortgaged = false;
        log(g, `${p.name} paid off the mortgage on ${s.name}.`);
      }
      return null;
    }
    case 'payDebt': {
      const d = g.debts.find((x) => x.from === pid);
      if (!d) return 'You do not owe anything.';
      if (p.cash < d.amount) return `You need ${money(d.amount - p.cash)} more. Sell buildings or mortgage properties.`;
      p.cash -= d.amount;
      const to = d.to === 'bank' ? null : P(g, d.to);
      if (to) to.cash += d.amount;
      g.debts.splice(g.debts.indexOf(d), 1);
      log(g, `${p.name} paid ${money(d.amount)} ${to ? 'to ' + to.name : 'to the bank'}.`);
      settle(g); return null;
    }
    case 'bankrupt': {
      const d = g.debts.find((x) => x.from === pid);
      goBankrupt(g, p, d ? d.to : 'bank');
      return null;
    }
    case 'endTurn': {
      if (!mine) return "It's not your turn.";
      if (g.phase !== 'end') return g.phase === 'roll' ? 'Roll first.' : 'Finish what is happening first.';
      nextTurn(g); return null;
    }
    case 'propose': {
      if (g.trade) return 'Another trade is already waiting. Wait for it to finish.';
      const t = {
        from: pid, to: String(m.to || ''),
        give: [...new Set((m.give || []).map(int))].slice(0, 28),
        get: [...new Set((m.get || []).map(int))].slice(0, 28),
        giveCash: int(m.giveCash), getCash: int(m.getCash),
      };
      const err = validTrade(g, t);
      if (err) return err;
      g.trade = t;
      log(g, `${p.name} offered a trade to ${P(g, t.to).name}.`);
      return null;
    }
    case 'acceptTrade': case 'rejectTrade': case 'cancelTrade': {
      const t = g.trade;
      if (!t) return 'That trade is gone.';
      if (a === 'cancelTrade') { if (t.from !== pid) return 'Not your offer.'; g.trade = null; log(g, `${p.name} withdrew their offer.`); return null; }
      if (t.to !== pid) return 'That offer is not for you.';
      if (a === 'rejectTrade') { g.trade = null; log(g, `${p.name} turned down the trade.`); return null; }
      const err = validTrade(g, t);
      if (err) { g.trade = null; return err; }
      const from = P(g, t.from);
      t.give.forEach((i) => { g.props[i].owner = p.id; });
      t.get.forEach((i) => { g.props[i].owner = from.id; });
      from.cash += t.getCash - t.giveCash; p.cash += t.giveCash - t.getCash;
      g.trade = null;
      log(g, `${p.name} accepted ${from.name}'s trade.`);
      return null;
    }
  }
  return 'Unknown action.';
}


// ---------- computer players ----------
// Each call makes one bot decision (so people can follow along) and returns
// a short label, or null when no computer player has anything to do.
const groupCount = (g, pid, group) => groupIdx(group).filter((i) => g.props[i].owner === pid).length;
function valueTo(g, bot, i) {
  // how much a bot is willing to pay for a space
  const s = SPACES[i];
  let v = s.price;
  if (s.type === 'prop') {
    const grp = groupIdx(s.group), mine = groupCount(g, bot.id, s.group);
    if (mine === grp.length - 1) v *= 1.6; // completes my set
    else if (mine > 0) v *= 1.2;
    const others = g.players.filter((o) => o.id !== bot.id && !o.bankrupt);
    if (others.some((o) => groupCount(g, o.id, s.group) === grp.length - 1)) v *= 1.4; // blocks someone else's set
  } else if (s.type === 'station') v *= 1 + 0.2 * countOwned(g, bot.id, 'station');
  return Math.floor(v);
}
function raiseCash(g, bot, need) {
  // sell a building or mortgage one property; returns true if it did something
  const mine = SPACES.map((s, i) => i).filter((i) => g.props[i] && g.props[i].owner === bot.id);
  const built = mine.filter((i) => g.props[i].houses > 0).sort((a, b) => g.props[b].houses - g.props[a].houses);
  for (const i of built) if (!act(g, bot.id, { action: 'sell', idx: i })) return true;
  const plain = mine.filter((i) => !g.props[i].mortgaged && !(SPACES[i].type === 'prop' && groupHasHouses(g, SPACES[i].group)))
    .sort((a, b) => {
      const inSet = (i) => (SPACES[i].type === 'prop' && ownsGroup(g, bot.id, SPACES[i].group) ? 1 : 0);
      return inSet(a) - inSet(b) || SPACES[a].price - SPACES[b].price;
    });
  for (const i of plain) if (!act(g, bot.id, { action: 'mortgage', idx: i })) return true;
  return false;
}

// A computer player looks for the one street that would complete a color group:
// a swap that completes a group for both sides, or else a generous cash offer.
function botTradeIdea(g, b) {
  g.botAsked = g.botAsked || {};
  const turn = g.turnNo || 0;
  const tradeable = (i) => SPACES[i].type !== 'prop' || !groupHasHouses(g, SPACES[i].group);
  for (const group of Object.keys(GROUPS)) {
    const grp = groupIdx(group);
    const missing = grp.filter((i) => g.props[i].owner !== b.id);
    if (missing.length !== 1) continue;
    const i = missing[0], o = g.props[i].owner && P(g, g.props[i].owner);
    if (!o || o.bankrupt || !tradeable(i)) continue;
    const key = b.id + '>' + i;
    if (turn - (g.botAsked[key] ?? -99) < 12) continue;
    // something of mine that completes one of their groups?
    const j = SPACES.map((s, k) => k).find((k) => {
      const s = SPACES[k];
      return s.type === 'prop' && s.group !== group && g.props[k].owner === b.id && tradeable(k) &&
        groupIdx(s.group).filter((x) => g.props[x].owner === o.id).length === groupIdx(s.group).length - 1;
    });
    let offer = null;
    if (j != null) {
      const diff = SPACES[i].price - SPACES[j].price;
      offer = { to: o.id, give: [j], get: [i], giveCash: Math.max(0, diff), getCash: Math.max(0, -diff) };
      if (offer.giveCash > b.cash || offer.getCash > o.cash) offer = null;
    }
    if (!offer) {
      const cash = Math.round((SPACES[i].price * 2.4) / 10) * 10;
      if (b.cash >= cash + 250) offer = { to: o.id, give: [], get: [i], giveCash: cash, getCash: 0 };
    }
    if (!offer) continue;
    g.botAsked[key] = turn;
    if (!act(g, b.id, { action: 'propose', ...offer })) return true;
  }
  return false;
}

function botStep(g) {
  if (g.status !== 'playing') return null;
  const bots = g.players.filter((p) => p.bot && !p.bankrupt);
  if (!bots.length) return null;

  // 1. pay debts
  for (const d of g.debts) {
    const b = bots.find((x) => x.id === d.from);
    if (!b) continue;
    if (b.cash >= d.amount) { act(g, b.id, { action: 'payDebt' }); return 'pay'; }
    if (raiseCash(g, b, d.amount)) return 'raise';
    act(g, b.id, { action: 'bankrupt' }); return 'bankrupt';
  }
  // 2. auctions
  const au = g.pending && g.pending.type === 'auction' ? g.pending : null;
  if (au) {
    for (const b of bots) {
      if (!au.active.includes(b.id) || au.bidder === b.id) continue;
      const max = Math.min(valueTo(g, b, au.idx), b.cash - 60);
      const next = au.bid + (au.bid < 100 ? 10 : 20);
      if (next <= max) act(g, b.id, { action: 'bid', amount: next });
      else act(g, b.id, { action: 'pass' });
      return 'auction';
    }
  }
  // 3. trade offers sent to a bot
  const t = g.trade;
  if (t) {
    const b = bots.find((x) => x.id === t.to);
    if (b) {
      const worth = (list) => list.reduce((n, i) => n + valueTo(g, b, i) * (g.props[i].mortgaged ? 0.5 : 1), 0);
      const get = worth(t.give) + t.giveCash;
      const completesMine = t.give.some((i) => SPACES[i].type === 'prop' && groupCount(g, b.id, SPACES[i].group) === groupIdx(SPACES[i].group).length - 1);
      const give = t.get.reduce((n, i) => {
        const s = SPACES[i];
        let v = s.price * (g.props[i].mortgaged ? 0.5 : 1);
        // giving away the last piece of someone's set is expensive
        if (s.type === 'prop' && groupCount(g, t.from, s.group) === groupIdx(s.group).length - 1) v *= completesMine ? 1.2 : 2;
        if (s.type === 'prop' && ownsGroup(g, b.id, s.group)) v *= 2;
        return n + v;
      }, 0) + t.getCash;
      act(g, b.id, { action: get >= give * 1.15 && b.cash - t.getCash >= 0 ? 'acceptTrade' : 'rejectTrade' });
      return 'trade';
    }
  }
  // 4. the bot's own turn
  const c = cur(g);
  if (!c || !c.bot || c.bankrupt) return null;
  if (g.trade && g.trade.from === c.id && g.phase === 'roll' && !g.rolled) { act(g, c.id, { action: 'cancelTrade' }); return 'withdraw'; }
  if (g.pending && g.pending.type === 'buy' && g.pending.player === c.id) {
    const s = SPACES[g.pending.idx];
    const keen = valueTo(g, c, g.pending.idx) > s.price;
    const ok = c.cash >= s.price && (c.cash - s.price >= 120 || (keen && c.cash - s.price >= 0));
    act(g, c.id, { action: ok ? 'buy' : 'auction' });
    return ok ? 'buy' : 'auction';
  }
  if (g.phase === 'roll') {
    if (c.jail) {
      const unowned = SPACES.filter((s, i) => g.props[i] && !g.props[i].owner).length;
      if (unowned > 8) {
        if (c.jailCards) { act(g, c.id, { action: 'useCard' }); return 'jail'; }
        if (c.cash > 300) { act(g, c.id, { action: 'payJail' }); return 'jail'; }
      }
    }
    act(g, c.id, { action: 'roll' });
    return 'roll';
  }
  if (g.phase === 'end') {
    // build one house at a time while there is a comfortable cushion
    const mine = SPACES.map((s, i) => i).filter((i) => g.props[i] && g.props[i].owner === c.id);
    const mort = mine.find((i) => g.props[i].mortgaged && c.cash > Math.ceil(SPACES[i].price * 0.55) + 400);
    if (mort != null && !act(g, c.id, { action: 'unmortgage', idx: mort })) return 'unmortgage';
    const spots = mine.filter((i) => {
      const s = SPACES[i];
      if (s.type !== 'prop' || g.props[i].houses >= 5 || !ownsGroup(g, c.id, s.group)) return false;
      const hs = groupIdx(s.group).map((k) => g.props[k].houses);
      return g.props[i].houses === Math.min(...hs) && c.cash - GROUPS[s.group].house >= 250;
    }).sort((a, b) => SPACES[b].price - SPACES[a].price);
    for (const i of spots) if (!act(g, c.id, { action: 'build', idx: i })) return 'build';
    if (!g.trade && botTradeIdea(g, c)) return 'offer';
    act(g, c.id, { action: 'endTurn' });
    return 'end';
  }
  return null;
}

function publicState(g) {
  return {
    code: g.code, status: g.status, hostId: g.hostId, turn: g.turn, phase: g.phase,
    dice: g.dice, rollSeq: g.rollSeq, pending: g.pending, debts: g.debts, trade: g.trade,
    props: g.props, log: g.log.slice(-40), lastCard: g.lastCard, winner: g.winner, standings: g.standings,
    players: g.players.map(({ token, ...rest }) => ({ ...rest, worth: netWorth(g, rest) })),
  };
}

module.exports = { createGame, addPlayer, act, botStep, publicState, MAX_PLAYERS };
