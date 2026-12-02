const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const { createGame, addPlayer, act, botStep, publicState } = require('./game.js');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const SAVE = path.join(__dirname, 'data', 'games.json');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const STALE_MS = 3 * 24 * 3600 * 1000;

// ---------- games (kept in memory, saved to disk when possible) ----------
let games = new Map();
try {
  const raw = JSON.parse(fs.readFileSync(SAVE, 'utf8'));
  for (const g of raw) if (Date.now() - g.updated < STALE_MS) games.set(g.code, g);
  console.log(`Loaded ${games.size} saved game(s).`);
} catch { /* first run */ }

let saveTimer = null;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.mkdirSync(path.dirname(SAVE), { recursive: true });
      fs.writeFileSync(SAVE, JSON.stringify([...games.values()]));
    } catch (e) { console.warn('Could not save games:', e.message); }
  }, 1500);
}
function newCode() {
  for (;;) {
    let c = '';
    for (let i = 0; i < 4; i++) c += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
    if (!games.has(c)) return c;
  }
}
setInterval(() => {
  for (const [code, g] of games) if (Date.now() - g.updated > STALE_MS) games.delete(code);
}, 3600 * 1000);

// ---------- http ----------
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/healthz') { res.writeHead(200); return res.end('ok'); }
  let file = url.pathname === '/' ? '/index.html' : url.pathname;
  file = path.normalize(path.join(PUBLIC, file));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) {
      // unknown paths fall back to the app so /ABCD style links still work
      return fs.readFile(path.join(PUBLIC, 'index.html'), (e2, html) => {
        res.writeHead(e2 ? 404 : 200, { 'Content-Type': TYPES['.html'] });
        res.end(e2 ? 'Not found' : html);
      });
    }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
});

// ---------- websocket ----------
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024 });
const send = (ws, msg) => { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); };

function broadcast(g) {
  g.updated = Date.now();
  const state = publicState(g);
  const online = new Set();
  for (const ws of wss.clients) if (ws.code === g.code && ws.playerId) online.add(ws.playerId);
  state.players.forEach((p) => { p.online = p.bot || online.has(p.id); });
  for (const ws of wss.clients) if (ws.code === g.code) send(ws, { type: 'state', state, you: ws.playerId || null });
  scheduleSave();
  scheduleBots(g, online.size > 0);
}

// ---------- computer players ----------
// One computer move at a time, with a pause so people can follow along
// (longer after a roll, so the token can finish walking). Bots wait while nobody is connected.
const botTimers = new Map(), botLast = new Map();
function scheduleBots(g, anyoneHere) {
  if (g.status !== 'playing' || !anyoneHere || botTimers.has(g.code)) return;
  if (!g.players.some((p) => p.bot && !p.bankrupt)) return;
  const wait = botLast.get(g.code) === 'roll' ? 2800 : 1100;
  botTimers.set(g.code, setTimeout(() => {
    botTimers.delete(g.code);
    if (games.get(g.code) !== g) return;
    let r = null;
    try { r = botStep(g); } catch (e) { console.error('Computer player error:', e); }
    botLast.set(g.code, r);
    if (r) broadcast(g);
  }, wait));
}

const cleanName = (n) => String(n || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 16);
const cleanToken = (t) => String(t || '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 40);

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    const token = cleanToken(m.token);
    if (token.length < 8) return send(ws, { type: 'error', message: 'Please reload the page.' });

    if (m.type === 'create') {
      const name = cleanName(m.name);
      if (!name) return send(ws, { type: 'error', message: 'Type your name first.' });
      const g = createGame(newCode());
      games.set(g.code, g);
      const { player } = addPlayer(g, token, name);
      ws.code = g.code; ws.playerId = player.id;
      return broadcast(g);
    }

    if (m.type === 'join' || m.type === 'rejoin') {
      const code = String(m.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      const g = games.get(code);
      if (!g) return send(ws, { type: 'error', message: `No game with code ${code || '(blank)'}. Check the code and try again.`, fatal: m.type === 'rejoin' });
      const known = g.players.find((p) => p.token === token);
      if (m.type === 'rejoin' && !known) {
        // not a player: watch only if the game is running, otherwise send them to the join form
        if (g.status === 'lobby') return send(ws, { type: 'error', message: '', fatal: true, code });
        ws.code = code; ws.playerId = null;
        return broadcast(g);
      }
      const name = cleanName(m.name);
      if (!known && !name) return send(ws, { type: 'error', message: 'Type your name first.' });
      const r = addPlayer(g, token, name);
      if (r.error) {
        if (g.status !== 'lobby') { ws.code = code; ws.playerId = null; send(ws, { type: 'error', message: r.error + ' You can watch.' }); return broadcast(g); }
        return send(ws, { type: 'error', message: r.error });
      }
      ws.code = code; ws.playerId = r.player.id;
      return broadcast(g);
    }

    if (m.type === 'act') {
      const g = games.get(ws.code);
      if (!g || !ws.playerId) return send(ws, { type: 'error', message: 'You are not in a game.' });
      const err = act(g, ws.playerId, m);
      if (err) return send(ws, { type: 'error', message: err });
      if (m.action === 'leave' && g.status === 'lobby') {
        ws.code = null; ws.playerId = null;
        send(ws, { type: 'left' });
        if (!g.players.length) { games.delete(g.code); scheduleSave(); return; }
      }
      return broadcast(g);
    }
  });
  ws.on('close', () => {
    const g = ws.code && games.get(ws.code);
    if (g) setTimeout(() => broadcast(g), 200);
  });
});

// keep connections alive (and drop dead ones) every 25 seconds
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 25000);

server.listen(PORT, () => console.log(`Boomtown running on http://localhost:${PORT}`));
