// Skull King en ligne : serveur autoritaire (règles, plis, scores) + Socket.IO
const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.use(express.static(__dirname));

const rooms = new Map();
const SUITS = ['jaune', 'vert', 'violet', 'noir'];
const SUITNAME = { jaune: 'Jaune', vert: 'Vert', violet: 'Violet', noir: 'Atout' };

function buildDeck(ext) {
  const d = [];
  for (const s of SUITS) for (let v = 1; v <= 14; v++) d.push({ t: 'num', s, v });
  for (let i = 0; i < 5; i++) d.push({ t: 'pirate' });
  for (let i = 0; i < 2; i++) d.push({ t: 'mermaid' });
  d.push({ t: 'sk' });
  d.push({ t: 'tigress' });
  if (ext) { d.push({ t: 'kraken' }); d.push({ t: 'whale' }); d.push({ t: 'loot' }); d.push({ t: 'loot' }); }
  for (let i = 0; i < 5; i++) d.push({ t: 'escape' });
  return d;
}
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function lab(c) {
  if (c.t === 'num') return String(c.v);
  if (c.t === 'tigress') return 'Tigresse' + (c.as ? ' (' + (c.as === 'pirate' ? 'Pirate' : 'Fuite') + ')' : '');
  return { pirate: 'Pirate', mermaid: 'Sirène', sk: 'Skull King', escape: 'Fuite', kraken: 'Kraken', whale: 'Baleine blanche', loot: 'Butin' }[c.t];
}
function rank(c) {
  if (c.t === 'num') return c.v + (c.s === 'noir' ? 20 : 0);
  return { pirate: 30, sk: 40, mermaid: 25, tigress: 28, escape: 0, kraken: 35, whale: 5, loot: 0 }[c.t];
}
function effType(e) {
  if (e.c.t === 'tigress') return e.c.as === 'pirate' ? 'pirate' : 'escape';
  return e.c.t;
}
function winnerOf(tr) {
  if (tr.some(e => e.c.t === 'whale')) tr = tr.filter(e => e.c.t !== 'num');
  const spec = [];
  tr.forEach(e => { const t = effType(e); if (t === 'sk' || t === 'mermaid' || t === 'pirate') spec.push({ p: e.p, t }); });
  if (spec.length) {
    const ts = new Set(spec.map(s => s.t));
    let w;
    if (ts.size === 3) w = spec[0];
    else if (ts.has('sk') && ts.has('mermaid')) w = spec.find(s => s.t === 'mermaid');
    else if (ts.has('sk') && ts.has('pirate')) w = spec.find(s => s.t === 'sk');
    else if (ts.has('pirate') && ts.has('mermaid')) w = spec.find(s => s.t === 'pirate');
    else w = spec[0];
    return w.p;
  }
  const nums = tr.filter(e => e.c.t === 'num');
  if (!nums.length) return tr[0].p;
  const lead = nums[0].c.s;
  const blacks = nums.filter(e => e.c.s === 'noir');
  const pool = blacks.length ? blacks : nums.filter(e => e.c.s === lead);
  return pool.reduce((b, e) => (e.c.v > b.c.v ? e : b)).p;
}
function bonusFor(tr, w) {
  const e = tr.find(x => x.p === w);
  if (!e) return 0;
  const hasSK = tr.some(x => effType(x) === 'sk');
  const pirates = tr.filter(x => effType(x) === 'pirate').length;
  const we = effType(e);
  let b = 0;
  if (we === 'mermaid' && hasSK) b += 40;
  if (we === 'pirate' && hasSK) b += 30;
  if (we === 'sk') b += 30 * pirates;
  // Chaque 14 capturé dans le pli : +10 (couleur) ou +20 (Atout) pour celui qui remporte le pli
  tr.forEach(x => { if (x.c.t === 'num' && x.c.v === 14) b += x.c.s === 'noir' ? 20 : 10; });
  return b;
}
function legalIdx(g, i) {
  const h = g.hands[i];
  const all = h.map((_, k) => k);
  const first = g.trick.find(e => e.c.t === 'num');
  if (!first) return all;
  const suit = first.c.s;
  if (!all.some(k => h[k].t === 'num' && h[k].s === suit)) return all;
  return all.filter(k => h[k].t !== 'num' || h[k].s === suit);
}
function forbidden(g, i) {
  if (g.bidK !== g.bidOrder.length - 1) return -1;
  let s = 0;
  g.bids.forEach((b, k) => { if (k !== i && b !== null) s += b; });
  const f = g.round - s;
  return f >= 0 && f <= g.round ? f : -1;
}

// ---- Bots (jouent côté serveur) ----
function botBid(room, i) {
  const g = room.game;
  let s = 0;
  g.hands[i].forEach(c => {
    if (c.t === 'sk') s += 1;
    else if (c.t === 'pirate') s += 0.8;
    else if (c.t === 'mermaid') s += 0.5;
    else if (c.t === 'tigress') s += 0.4;
    else if (c.t === 'num') { if (c.s === 'noir' && c.v >= 9) s += 0.7; else if (c.v >= 12) s += 0.5; }
  });
  let b = Math.max(0, Math.min(g.round, Math.round(s)));
  if (b === forbidden(g, i)) b = b + 1 <= g.round ? b + 1 : b - 1;
  return b;
}
function botPick(room, i) {
  const g = room.game, h = g.hands[i], L = legalIdx(g, i);
  const need = g.bids[i] - g.won[i];
  const wins = L.filter(k => h[k].t !== 'kraken' && winnerOf(g.trick.concat([{ c: h[k], p: i }])) === i);
  const loses = L.filter(k => !wins.includes(k));
  const low = a => a.reduce((b, k) => (rank(h[k]) < rank(h[b]) ? k : b), a[0]);
  if (need > 0 && wins.length) return low(wins);
  if (need <= 0 && loses.length) return low(loses);
  if (need <= 0) return low(wins);
  return low(L);
}
function maybeBot(room) {
  if (room.botTimer || !room.game) return;
  const g = room.game;
  let actor = -1, delay = 0;
  if (g.phase === 'bid' && room.players[g.bidOrder[g.bidK]].bot) { actor = g.bidOrder[g.bidK]; delay = 600; }
  else if (g.phase === 'play' && room.players[g.turn].bot) { actor = g.turn; delay = 800; }
  if (actor < 0) return;
  room.botTimer = setTimeout(() => {
    room.botTimer = null;
    const g2 = room.game;
    if (!g2) return;
    if (g2.phase === 'bid' && g2.bidOrder[g2.bidK] === actor) {
      placeBid(room, actor, botBid(room, actor));
      broadcast(room);
    } else if (g2.phase === 'play' && g2.turn === actor) {
      playCard(room, actor, botPick(room, actor), 'escape');
      if (room.game.phase === 'play') broadcast(room);
    }
  }, delay);
}

function makeCode() {
  let c;
  do { c = Math.random().toString(36).slice(2, 6).toUpperCase(); } while (rooms.has(c));
  return c;
}
function clean(name) { return String(name || '').trim().slice(0, 16) || 'Joueur'; }
function idxOf(room, sid) { return room.players.findIndex(p => p.sid === sid); }

function newGame(room) {
  const n = room.players.length;
  room.game = {
    n, phase: 'bid', round: 0,
    maxRounds: Math.min(10, Math.floor((room.ext ? 74 : 70) / n)),
    dealer: 0, leader: 0, turn: 0, bidOrder: [], bidK: 0, hands: [],
    bids: Array(n).fill(null), won: Array(n).fill(0), bonus: Array(n).fill(0),
    delta: Array(n).fill(0), score: Array(n).fill(0),
    trick: [], log: [], roundTricks: [], lastWinner: null,
  };
  startRound(room);
}
function startRound(room) {
  const g = room.game, n = g.n;
  g.round++;
  if (g.round > g.maxRounds) { g.phase = 'over'; return; }
  const deck = shuffle(buildDeck(room.ext));
  g.dealer = (g.round - 1) % n;
  g.leader = (g.dealer + 1) % n;
  g.turn = g.leader;
  g.hands = [];
  for (let i = 0; i < n; i++) g.hands.push(deck.splice(0, g.round).sort((a, b) => rank(b) - rank(a)));
  g.bids = Array(n).fill(null);
  g.won = Array(n).fill(0);
  g.bonus = Array(n).fill(0);
  g.delta = Array(n).fill(0);
  g.trick = []; g.roundTricks = []; g.alliances = []; g.bidK = 0; g.phase = 'bid';
  g.bidOrder = Array.from({ length: n }, (_, k) => (g.leader + k) % n);
}
function placeBid(room, i, v) {
  const g = room.game;
  if (g.phase !== 'bid' || g.bidOrder[g.bidK] !== i) return "Ce n'est pas votre tour d'annoncer.";
  if (!Number.isInteger(v) || v < 0 || v > g.round || v === forbidden(g, i)) return 'Annonce interdite.';
  g.bids[i] = v;
  g.bidK++;
  if (g.bidK >= g.bidOrder.length) { g.phase = 'play'; g.turn = g.leader; }
  return null;
}
function playCard(room, i, idx, as) {
  const g = room.game;
  if (g.phase !== 'play' || g.turn !== i) return "Ce n'est pas votre tour.";
  if (!legalIdx(g, i).includes(idx)) return 'Carte interdite : suivez la couleur si vous pouvez.';
  const c = g.hands[i].splice(idx, 1)[0];
  if (c.t === 'tigress') c.as = as === 'pirate' ? 'pirate' : 'escape';
  g.trick.push({ c, p: i });
  if (g.trick.length === g.n) { finishTrick(room); return null; }
  g.turn = (g.turn + 1) % g.n;
  return null;
}
function finishTrick(room) {
  const g = room.game;
  const annule = g.trick.some(e => e.c.t === 'kraken');
  let w;
  if (annule) {
    w = winnerOf(g.trick.filter(e => e.c.t !== 'kraken'));
  } else {
    w = winnerOf(g.trick);
    g.won[w]++;
    g.bonus[w] += bonusFor(g.trick, w);
    // Butin : celui qui le joue et celui qui le capture forment une alliance
    g.trick.forEach(e => { if (e.c.t === 'loot' && e.p !== w) g.alliances.push([e.p, w]); });
  }
  g.roundTricks.push({
    gagnant: room.players[w].name, annule,
    cartes: g.trick.map(e => ({ joueur: room.players[e.p].name, carte: lab(e.c) + (e.c.t === 'num' ? ' ' + SUITNAME[e.c.s] : '') })),
    mains: g.hands.map((h, k) => room.players[k].name + ' ' + h.length).join(', '),
  });
  g.phase = 'resolve';
  g.lastWinner = w;
  broadcast(room);
  setTimeout(() => {
    g.trick = []; g.leader = w; g.turn = w;
    if (g.hands[0].length === 0) scoreRound(room);
    else g.phase = 'play';
    broadcast(room);
  }, 1400);
}
function scoreRound(room) {
  const g = room.game;
  for (let i = 0; i < g.n; i++) {
    const b = g.bids[i], w = g.won[i];
    if (b === w) g.delta[i] = b === 0 ? 10 * g.round : 20 * b + g.bonus[i];
    else g.delta[i] = b === 0 ? -10 * g.round : -10 * Math.abs(b - w);
  }
  // Alliance Butin : +20 à chacun si les deux ont réussi leur annonce
  g.alliances.forEach(([a, b]) => {
    if (g.bids[a] === g.won[a] && g.bids[b] === g.won[b]) { g.delta[a] += 20; g.delta[b] += 20; }
  });
  for (let i = 0; i < g.n; i++) g.score[i] += g.delta[i];
  g.log.push({
    manche: g.round, plis: g.roundTricks,
    joueurs: room.players.map((p, i) => ({ nom: p.name, annonce: g.bids[i], plis: g.won[i], gain: g.delta[i], score: g.score[i] })),
  });
  g.phase = 'roundEnd';
}

function view(room, me) {
  const base = {
    code: room.code, ext: room.ext, me, isHost: me === 0,
    players: room.players.map(p => ({ name: p.name, connected: p.connected, bot: !!p.bot })),
    started: !!room.game,
  };
  const g = room.game;
  if (!g) return base;
  return {
    ...base,
    phase: g.phase, round: g.round, maxRounds: g.maxRounds, turn: g.turn, dealer: g.dealer,
    bidTurn: g.phase === 'bid' ? g.bidOrder[g.bidK] : -1,
    forbidden: forbidden(g, me),
    bids: g.bids, won: g.won, score: g.score, delta: g.delta,
    hand: g.hands[me] || [],
    legal: g.phase === 'play' && g.turn === me ? legalIdx(g, me) : [],
    trick: g.trick.map(e => ({ c: e.c, p: e.p })),
    log: g.log, lastWinner: g.lastWinner,
  };
}
function broadcast(room) {
  room.players.forEach((p, i) => { if (p.connected && !p.bot) io.to(p.sid).emit('state', view(room, i)); });
  maybeBot(room);
}

io.on('connection', sock => {
  sock.on('create', ({ name, ext } = {}, cb = () => {}) => {
    const code = makeCode();
    const room = { code, ext: !!ext, players: [{ sid: sock.id, name: clean(name), connected: true }], game: null };
    room.botTimer = null;
    rooms.set(code, room);
    sock.join(code);
    cb({ ok: true, code });
    broadcast(room);
  });

  sock.on('join', ({ code, name } = {}, cb = () => {}) => {
    const room = rooms.get(String(code || '').toUpperCase());
    if (!room) return cb({ error: 'Salle introuvable.' });
    const nm = clean(name);
    // Reconnexion : même pseudo, siège libre
    const ex = room.players.find(p => p.name === nm && !p.connected);
    if (ex) { ex.sid = sock.id; ex.connected = true; }
    else {
      if (room.game) return cb({ error: 'La partie a déjà commencé.' });
      if (room.players.length >= 5) return cb({ error: 'Salle pleine (5 joueurs max).' });
      if (room.players.some(p => p.name === nm)) return cb({ error: 'Ce pseudo est déjà pris.' });
      room.players.push({ sid: sock.id, name: nm, connected: true });
    }
    sock.join(room.code);
    cb({ ok: true, code: room.code });
    broadcast(room);
  });

  sock.on('addBot', ({ code } = {}, cb = () => {}) => {
    const room = rooms.get(code);
    if (!room) return cb({ error: 'Salle introuvable.' });
    if (room.players[0].sid !== sock.id) return cb({ error: 'Seul le créateur peut ajouter des bots.' });
    if (room.game) return cb({ error: 'Partie déjà lancée.' });
    if (room.players.length >= 5) return cb({ error: 'Salle pleine (5 joueurs max).' });
    const k = room.players.filter(p => p.bot).length + 1;
    room.players.push({ sid: null, name: 'Bot ' + k, connected: true, bot: true });
    cb({ ok: true });
    broadcast(room);
  });

  sock.on('removeBot', ({ code } = {}, cb = () => {}) => {
    const room = rooms.get(code);
    if (!room) return cb({ error: 'Salle introuvable.' });
    if (room.players[0].sid !== sock.id) return cb({ error: 'Seul le créateur peut retirer des bots.' });
    if (room.game) return cb({ error: 'Partie déjà lancée.' });
    const idx = room.players.map(p => p.bot).lastIndexOf(true);
    if (idx < 0) return cb({ error: 'Aucun bot à retirer.' });
    room.players.splice(idx, 1);
    cb({ ok: true });
    broadcast(room);
  });

  sock.on('start', ({ code } = {}, cb = () => {}) => {
    const room = rooms.get(code);
    if (!room) return cb({ error: 'Salle introuvable.' });
    if (room.players[0].sid !== sock.id) return cb({ error: 'Seul le créateur peut lancer la partie.' });
    if (room.players.length < 2) return cb({ error: 'Il faut au moins 2 joueurs (humains ou bots).' });
    if (room.game) return cb({ error: 'Partie déjà lancée.' });
    newGame(room);
    cb({ ok: true });
    broadcast(room);
  });

  sock.on('bid', ({ code, v } = {}, cb = () => {}) => {
    const room = rooms.get(code);
    if (!room || !room.game) return cb({ error: 'Pas de partie en cours.' });
    const err = placeBid(room, idxOf(room, sock.id), Number(v));
    if (err) return cb({ error: err });
    cb({ ok: true });
    broadcast(room);
  });

  sock.on('play', ({ code, idx, as } = {}, cb = () => {}) => {
    const room = rooms.get(code);
    if (!room || !room.game) return cb({ error: 'Pas de partie en cours.' });
    const err = playCard(room, idxOf(room, sock.id), Number(idx), as);
    if (err) return cb({ error: err });
    cb({ ok: true });
    if (room.game.phase === 'play') broadcast(room);
  });

  sock.on('next', ({ code } = {}, cb = () => {}) => {
    const room = rooms.get(code);
    if (!room || !room.game || room.game.phase !== 'roundEnd') return cb({ error: 'Manche pas encore terminée.' });
    startRound(room);
    cb({ ok: true });
    broadcast(room);
  });

  sock.on('disconnect', () => {
    for (const room of rooms.values()) {
      const p = room.players.find(p => p.sid === sock.id);
      if (p) { p.connected = false; broadcast(room); }
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log('SKULL3 en ligne sur le port ' + PORT));
