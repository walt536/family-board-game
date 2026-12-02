// Boomtown game engine. All rules live here; clients only send intents.
const { GROUPS, SPACES, LUCKY, NOTICE, TOKEN_COLORS, START_CASH, PASS_START, JAIL_FEE } = require('./public/board.js');

const MAX_PLAYERS = 6;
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
  g.doubles = 0; g.canRollAgain = false;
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
      if (g.hostId === pid) g.hostId = g.players[0] ? g.players[0].id : null;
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

function publicState(g) {
  return {
    code: g.code, status: g.status, hostId: g.hostId, turn: g.turn, phase: g.phase,
    dice: g.dice, rollSeq: g.rollSeq, pending: g.pending, debts: g.debts, trade: g.trade,
    props: g.props, log: g.log.slice(-40), lastCard: g.lastCard, winner: g.winner, standings: g.standings,
    players: g.players.map(({ token, ...rest }) => ({ ...rest, worth: netWorth(g, rest) })),
  };
}

module.exports = { createGame, addPlayer, act, publicState, MAX_PLAYERS };
