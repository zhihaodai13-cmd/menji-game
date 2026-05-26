// ============================================================
// 焖鸡 (Men Ji) - Multiplayer Server
// ============================================================
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

// --- Constants ---
const CONFIG = {
  BASE_ANTE: 1,
  INITIAL_CHIPS: 100,
  MAX_ROUNDS: 10,
  MIN_PLAYERS: 2,
  MAX_PLAYERS: 6,
  BLIND_MULT: 1,
  SEEN_MULT: 3,
  MAX_STAKE: 10,
  PORT: 3000,
};

const SUIT_SYMBOL = { spade: '♠', heart: '♥', diamond: '♦', club: '♣' };
const SUIT_COLOR = { spade: 'black', heart: 'red', diamond: 'red', club: 'black' };
const RANK_NAME = { 2:'2',3:'3',4:'4',5:'5',6:'6',7:'7',8:'8',9:'9',10:'10',11:'J',12:'Q',13:'K',14:'A' };

// --- Rooms ---
const rooms = new Map();

function genRoomCode() {
  let code;
  do { code = String(Math.floor(1000 + Math.random() * 9000)); }
  while (rooms.has(code));
  return code;
}

function createRoom() {
  const code = genRoomCode();
  rooms.set(code, {
    id: code,
    players: [],
    host: null,
    phase: 'waiting', // waiting | betting | hand_over
    pot: 0,
    stakeLevel: 0,
    currentPlayerIdx: -1,
    turnCount: 0,
    handNumber: 0,
    dealerIdx: 0,
    lastAction: '',
    _lastShowdown: null,
    pendingLook: false,
    deck: [],
  });
  return rooms.get(code);
}

// --- Deck & Hand Evaluation ---
function createDeck() {
  const suits = ['spade', 'heart', 'diamond', 'club'];
  const deck = [];
  for (const suit of suits) {
    for (let rank = 2; rank <= 14; rank++) {
      deck.push({ suit, rank });
    }
  }
  return deck;
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function evalHand(cards) {
  const ranks = cards.map(c => c.rank).sort((a, b) => b - a);
  const suits = cards.map(c => c.suit);

  const isFlush = suits[0] === suits[1] && suits[1] === suits[2];

  let isStraight = false, straightHigh = ranks[0];
  if (ranks[0] - ranks[1] === 1 && ranks[1] - ranks[2] === 1) {
    isStraight = true;
  } else if (ranks[0] === 14 && ranks[1] === 3 && ranks[2] === 2) {
    isStraight = true;
    straightHigh = 3;
  }

  const isThree = ranks[0] === ranks[1] && ranks[1] === ranks[2];

  let isPair = false, pairRank = 0, kicker = 0;
  if (ranks[0] === ranks[1]) {
    isPair = true; pairRank = ranks[0]; kicker = ranks[2];
  } else if (ranks[1] === ranks[2]) {
    isPair = true; pairRank = ranks[1]; kicker = ranks[0];
  }

  if (isThree)           return { type: 5, name: '飞机', compareKey: [5, ranks[0]] };
  if (isFlush && isStraight) return { type: 4, name: '轮船', compareKey: [4, straightHigh] };
  if (isFlush)           return { type: 3, name: '清',   compareKey: [3, ...ranks] };
  if (isStraight)        return { type: 2, name: '连子', compareKey: [2, straightHigh] };
  if (isPair)            return { type: 1, name: '对子', compareKey: [1, pairRank, kicker] };
  return { type: 0, name: '散牌', compareKey: [0, ...ranks] };
}

function compareHands(a, b) {
  for (let i = 0; i < Math.min(a.compareKey.length, b.compareKey.length); i++) {
    if (a.compareKey[i] !== b.compareKey[i]) return a.compareKey[i] - b.compareKey[i];
  }
  return 0;
}

// --- Game Engine ---
function getActivePlayers(room) {
  return room.players
    .map((p, i) => ({ ...p, idx: i }))
    .filter(p => !p.eliminated && !p.folded);
}

function countActive(room) {
  return room.players.filter(p => !p.eliminated && !p.folded).length;
}

function nextActivePlayer(room, fromIdx) {
  const n = room.players.length;
  for (let i = 1; i <= n; i++) {
    const idx = (fromIdx + i) % n;
    const p = room.players[idx];
    if (p && !p.eliminated && !p.folded) return idx;
  }
  return -1;
}

function buildPublicState(room) {
  return {
    phase: room.phase,
    players: room.players.map(p => ({
      name: p.name,
      chips: p.chips,
      status: p.eliminated ? 'out' : (p.folded ? 'folded' : (p.hasLooked ? 'seen' : 'blind')),
      blindUnits: p.blindUnits,
      isDealer: p.isDealer,
      isHost: p.id === room.host,
    })),
    pot: room.pot,
    stakeLevel: room.stakeLevel,
    currentPlayerIdx: room.currentPlayerIdx,
    turnCount: room.turnCount,
    handNumber: room.handNumber,
    dealerIdx: room.dealerIdx,
    lastAction: room.lastAction,
    showdown: room._lastShowdown ? buildShowdownInfo(room) : null,
  };
}

function buildShowdownInfo(room) {
  const sd = room._lastShowdown;
  if (!sd) return null;
  const info = {};
  if (sd.knockerIdx !== undefined) {
    info.knocker = sd.knockerIdx;
    info.target = sd.targetIdx;
    info.kHand = sd.kHand;
    info.tHand = sd.tHand;
    info.loser = sd.loserIdx;
  } else if (sd.winnerIdx !== undefined) {
    info.winner = sd.winnerIdx;
    if (sd.hands) {
      info.hands = sd.hands.map(h => ({ idx: h.idx, hand: h.hand }));
    }
  }
  return info;
}

function startGame(room) {
  room.handNumber = 0;
  room.players.forEach(p => {
    p.chips = CONFIG.INITIAL_CHIPS;
    p.eliminated = false;
  });
  startHand(room);
}

function startHand(room) {
  room.handNumber++;
  room.phase = 'betting';
  room.pot = 0;
  room.stakeLevel = 0;
  room.turnCount = 0;
  room.lastAction = '';
  room.pendingLook = false;
  room._lastShowdown = null;

  // Rotate dealer
  room.dealerIdx = ((room.dealerIdx + 1) % room.players.length + room.players.length) % room.players.length;

  // Reset players
  room.players.forEach(p => {
    if (!p.eliminated) {
      p.cards = [];
      p.hasLooked = false;
      p.folded = false;
      p.blindUnits = 0;
      p.isDealer = false;
    }
  });
  room.players[room.dealerIdx].isDealer = true;

  // Ante
  room.players.forEach(p => {
    if (!p.eliminated) {
      p.chips -= CONFIG.BASE_ANTE;
      room.pot += CONFIG.BASE_ANTE;
    }
  });

  // Deal
  room.deck = shuffle(createDeck());
  room.players.forEach(p => {
    if (!p.eliminated) {
      p.cards = [room.deck.pop(), room.deck.pop(), room.deck.pop()];
    }
  });

  // First player after dealer
  room.currentPlayerIdx = nextActivePlayer(room, room.dealerIdx);

  // Send cards privately to each player
  room.players.forEach((p, i) => {
    if (!p.eliminated && p.socket) {
      p.socket.emit('your_cards', {
        cards: p.cards,
        hasLooked: false,
      });
    }
  });

  broadcastState(room);
  scheduleTurn(room);
}

function scheduleTurn(room) {
  const active = countActive(room);
  if (active <= 1) {
    endHand(room);
    return;
  }

  const activeList = getActivePlayers(room);
  const roundsCompleted = Math.floor(room.turnCount / activeList.length);
  if (roundsCompleted >= CONFIG.MAX_ROUNDS) {
    forceShowdown(room);
    return;
  }

  const p = room.players[room.currentPlayerIdx];
  if (!p || p.eliminated || p.folded) {
    room.currentPlayerIdx = nextActivePlayer(room, room.currentPlayerIdx);
    scheduleTurn(room);
    return;
  }

  broadcastState(room);

  // Tell current player it's their turn
  if (p.socket) {
    const isFirst = room.turnCount === 0;
    const canKnock = room.turnCount >= activeList.length * 3;
    p.socket.emit('your_turn', {
      isFirst,
      canKnock: canKnock && !isFirst && !room.pendingLook,
      pendingLook: room.pendingLook,
      hasLooked: p.hasLooked,
      stakeLevel: room.stakeLevel,
      myBlindUnits: p.blindUnits,
      myChips: p.chips,
    });
  }
}

function broadcastState(room) {
  room.players.forEach((p) => {
    if (p.socket) {
      p.socket.emit('game_state', buildPublicState(room));
    }
  });
}

// --- Player Actions ---
function playerCall(room, playerIdx) {
  const p = room.players[playerIdx];
  const deficit = room.stakeLevel - p.blindUnits;
  if (deficit <= 0) return true;

  const mult = p.hasLooked ? CONFIG.SEEN_MULT : CONFIG.BLIND_MULT;
  const cost = deficit * mult;

  if (cost > p.chips) {
    const actualDeficit = Math.floor(p.chips / mult);
    const actualCost = actualDeficit * mult;
    if (actualCost <= 0) return false;
    p.chips -= actualCost;
    room.pot += actualCost;
    p.blindUnits += actualDeficit;
    if (p.blindUnits < room.stakeLevel) room.stakeLevel = p.blindUnits;
  } else {
    p.chips -= cost;
    room.pot += cost;
    p.blindUnits = room.stakeLevel;
  }
  return true;
}

function playerRaise(room, playerIdx, extraUnits) {
  const p = room.players[playerIdx];
  playerCall(room, playerIdx);

  const newLevel = Math.min(room.stakeLevel + extraUnits, CONFIG.MAX_STAKE);
  if (newLevel <= room.stakeLevel) return;

  const addedUnits = newLevel - p.blindUnits;
  const mult = p.hasLooked ? CONFIG.SEEN_MULT : CONFIG.BLIND_MULT;
  const cost = addedUnits * mult;

  if (cost > p.chips) {
    const affordable = Math.floor(p.chips / mult);
    if (affordable <= 0) return;
    p.chips -= affordable * mult;
    room.pot += affordable * mult;
    p.blindUnits += affordable;
    room.stakeLevel = p.blindUnits;
  } else {
    p.chips -= cost;
    room.pot += cost;
    p.blindUnits = newLevel;
    room.stakeLevel = newLevel;
  }
}

function playerFold(room, playerIdx) {
  room.players[playerIdx].folded = true;
}

function playerLook(room, playerIdx) {
  room.players[playerIdx].hasLooked = true;
  room.pendingLook = true;
}

function playerKnock(room, knockerIdx, targetIdx) {
  const knocker = room.players[knockerIdx];
  const target = room.players[targetIdx];
  const kHand = evalHand(knocker.cards);
  const tHand = evalHand(target.cards);
  const result = compareHands(kHand, tHand);

  let loserIdx;
  if (result > 0) loserIdx = targetIdx;
  else if (result < 0) loserIdx = knockerIdx;
  else loserIdx = knockerIdx; // Tie: knocker loses

  room.players[loserIdx].folded = true;
  room.lastAction = knocker.name + ' 敲 ' + target.name + '！(' + kHand.name + ' vs ' + tHand.name + ')，' + room.players[loserIdx].name + ' 败退';
  room._lastShowdown = { knockerIdx, targetIdx, kHand, tHand, loserIdx, result };
  room.pendingLook = false;

  // Send cards of both players to everyone
  room.players.forEach(p => {
    if (p.socket) {
      p.socket.emit('reveal_cards', {
        players: [
          { idx: knockerIdx, cards: knocker.cards, hand: kHand },
          { idx: targetIdx, cards: target.cards, hand: tHand },
        ],
      });
    }
  });
}

function advanceTurn(room) {
  room.turnCount++;
  room.pendingLook = false;
  room.currentPlayerIdx = nextActivePlayer(room, room.currentPlayerIdx);

  if (room.currentPlayerIdx === -1 || countActive(room) <= 1) {
    endHand(room);
    return;
  }

  broadcastState(room);
  scheduleTurn(room);
}

function endHand(room) {
  const active = getActivePlayers(room);
  const winnerIdx = active.length === 1 ? active[0].idx : -1;

  if (winnerIdx >= 0) {
    const winner = room.players[winnerIdx];
    winner.chips += room.pot;
    room.lastAction = winner.name + ' 赢得池底 ' + room.pot + ' 筹码！';
    const hand = evalHand(winner.cards);
    room._lastShowdown = { winnerIdx, hand, pot: room.pot };
  }

  room.phase = 'hand_over';

  // Reveal all remaining players' cards
  const remainingPlayers = getActivePlayers(room);
  const revealList = remainingPlayers.map(a => {
    const hand = evalHand(room.players[a.idx].cards);
    return { idx: a.idx, cards: room.players[a.idx].cards, hand };
  });

  room.players.forEach(p => {
    if (p.socket) {
      p.socket.emit('reveal_cards', { players: revealList });
    }
  });

  // Check for eliminated players
  room.players.forEach(p => {
    if (p.chips <= 0 && !p.eliminated) p.eliminated = true;
  });

  broadcastState(room);

  // Check if game is over (only 1 or 0 players with chips)
  const aliveCount = room.players.filter(p => !p.eliminated).length;
  if (aliveCount <= 1) {
    const winnerName = aliveCount === 1 ? room.players.find(pl => !pl.eliminated).name : null;
    room.players.forEach(p => {
      if (p.socket) p.socket.emit('game_over', { winner: winnerName });
    });
    // Reset everyone so they can play again
    room.players.forEach(p => {
      p.chips = CONFIG.INITIAL_CHIPS;
      p.eliminated = false;
      p.folded = false;
      p.hasLooked = false;
      p.blindUnits = 0;
    });
    room.phase = 'waiting';
    broadcastState(room);
  }
}

function forceShowdown(room) {
  const active = getActivePlayers(room);
  const hands = active.map(a => ({
    idx: a.idx,
    hand: evalHand(room.players[a.idx].cards),
  }));
  hands.sort((a, b) => compareHands(b.hand, a.hand));
  const winnerIdx = hands[0].idx;

  let msg = '十轮封顶，强制比牌！';
  hands.forEach(h => { msg += ' ' + room.players[h.idx].name + ': ' + h.hand.name; });
  msg += ' → ' + room.players[winnerIdx].name + ' 胜！';

  room.players[winnerIdx].chips += room.pot;
  room.phase = 'hand_over';
  room.lastAction = msg;
  room._lastShowdown = { winnerIdx, hands, pot: room.pot, force: true };

  hands.forEach(h => {
    if (h.idx !== winnerIdx) room.players[h.idx].folded = true;
  });

  // Reveal all cards
  room.players.forEach(p => {
    if (p.socket) {
      p.socket.emit('reveal_cards', {
        players: hands.map(h => ({
          idx: h.idx,
          cards: room.players[h.idx].cards,
          hand: h.hand,
        })),
      });
    }
  });

  // Small delay so players can see the result, then end hand
  setTimeout(() => endHand(room), 2500);
}

// --- Socket.IO Events ---
io.on('connection', (socket) => {
  let currentRoom = null;
  let playerIdx = -1;

  socket.on('create_room', (data) => {
    const name = (data.name || '玩家').trim().slice(0, 8) || '玩家';
    const room = createRoom();
    const player = {
      id: socket.id,
      name,
      socket,
      chips: CONFIG.INITIAL_CHIPS,
      cards: [],
      hasLooked: false,
      folded: false,
      eliminated: false,
      blindUnits: 0,
      isDealer: false,
    };
    room.players.push(player);
    room.host = socket.id;
    currentRoom = room.id;
    playerIdx = 0;
    socket.join(room.id);
    socket.emit('room_joined', { roomId: room.id, playerIdx: 0, isHost: true });
    broadcastRoomState(room);
  });

  socket.on('join_room', (data) => {
    const name = (data.name || '玩家').trim().slice(0, 8) || '玩家';
    const roomId = data.roomId;
    const room = rooms.get(roomId);

    if (!room) {
      socket.emit('error_msg', '房间不存在');
      return;
    }
    if (room.phase !== 'waiting') {
      socket.emit('error_msg', '游戏进行中，无法加入');
      return;
    }
    if (room.players.length >= CONFIG.MAX_PLAYERS) {
      socket.emit('error_msg', '房间已满');
      return;
    }
    if (room.players.some(p => p.name === name)) {
      socket.emit('error_msg', '名字已被使用');
      return;
    }

    const player = {
      id: socket.id,
      name,
      socket,
      chips: CONFIG.INITIAL_CHIPS,
      cards: [],
      hasLooked: false,
      folded: false,
      eliminated: false,
      blindUnits: 0,
      isDealer: false,
    };
    room.players.push(player);
    currentRoom = room.id;
    playerIdx = room.players.length - 1;
    socket.join(room.id);
    socket.emit('room_joined', { roomId: room.id, playerIdx, isHost: false });
    broadcastRoomState(room);
  });

  socket.on('start_game', () => {
    const room = rooms.get(currentRoom);
    if (!room || room.host !== socket.id) return;
    if (room.players.length < CONFIG.MIN_PLAYERS) {
      socket.emit('error_msg', '至少需要' + CONFIG.MIN_PLAYERS + '名玩家');
      return;
    }

    room.players.forEach(p => {
      p.chips = CONFIG.INITIAL_CHIPS;
      p.eliminated = false;
      p.folded = false;
    });
    room.dealerIdx = Math.floor(Math.random() * room.players.length);
    startHand(room);
  });

  socket.on('action', (data) => {
    const room = rooms.get(currentRoom);
    if (!room || room.phase !== 'betting') return;
    if (room.currentPlayerIdx !== playerIdx) {
      socket.emit('error_msg', '还没轮到你');
      return;
    }

    const p = room.players[playerIdx];
    const isFirst = room.turnCount === 0;
    const activeList = getActivePlayers(room);
    const canKnock = room.turnCount >= activeList.length * 3;

    switch (data.type) {
      case 'blind_call': {
        if (room.pendingLook) return;
        if (!playerCall(room, playerIdx)) return;
        room.lastAction = p.name + ' 闷跟';
        advanceTurn(room);
        break;
      }
      case 'blind_raise': {
        if (isFirst && room.stakeLevel === 0) {
          // First action: must raise to at least 1
        }
        if (room.pendingLook) return;
        const extra = data.amount || 1;
        playerRaise(room, playerIdx, extra);
        room.lastAction = p.name + ' 闷加' + extra + '注';
        advanceTurn(room);
        break;
      }
      case 'look': {
        if (isFirst) { socket.emit('error_msg', '头家必闷'); return; }
        playerLook(room, playerIdx);
        room.lastAction = p.name + ' 看牌';
        // Send cards to this player
        socket.emit('your_cards', { cards: p.cards, hasLooked: true });
        broadcastState(room);
        // Re-emit your_turn with pendingLook
        socket.emit('your_turn', {
          isFirst: false,
          canKnock: false,
          pendingLook: true,
          hasLooked: true,
          stakeLevel: room.stakeLevel,
          myBlindUnits: p.blindUnits,
          myChips: p.chips,
        });
        break;
      }
      case 'seen_call': {
        if (!p.hasLooked || !room.pendingLook) return;
        if (!playerCall(room, playerIdx)) return;
        room.lastAction = p.name + ' 跟注';
        advanceTurn(room);
        break;
      }
      case 'seen_raise': {
        if (!p.hasLooked || !room.pendingLook) return;
        const extra = data.amount || 1;
        playerRaise(room, playerIdx, extra);
        room.lastAction = p.name + ' 加' + extra + '注';
        advanceTurn(room);
        break;
      }
      case 'seen_fold': {
        if (!p.hasLooked || !room.pendingLook) return;
        playerFold(room, playerIdx);
        room.lastAction = p.name + ' 丢牌';
        advanceTurn(room);
        break;
      }
      case 'call': {
        if (!p.hasLooked || room.pendingLook) return;
        if (!playerCall(room, playerIdx)) return;
        room.lastAction = p.name + ' 跟注';
        advanceTurn(room);
        break;
      }
      case 'raise': {
        if (!p.hasLooked || room.pendingLook) return;
        const extra = data.amount || 1;
        playerRaise(room, playerIdx, extra);
        room.lastAction = p.name + ' 加' + extra + '注';
        advanceTurn(room);
        break;
      }
      case 'knock': {
        if (!p.hasLooked || room.pendingLook) return;
        if (!canKnock) { socket.emit('error_msg', '还不能敲牌'); return; }
        const targetIdx = data.target;
        if (targetIdx === undefined || targetIdx === playerIdx) return;
        const target = room.players[targetIdx];
        if (!target || target.eliminated || target.folded) return;
        playerKnock(room, playerIdx, targetIdx);
        broadcastState(room);
        if (countActive(room) <= 1) {
          endHand(room);
        } else {
          advanceTurn(room);
        }
        break;
      }
      case 'fold': {
        if (isFirst) { socket.emit('error_msg', '头家必闷，不能丢牌'); return; }
        playerFold(room, playerIdx);
        room.lastAction = p.name + ' 丢牌';
        advanceTurn(room);
        break;
      }
      case 'blind_fold': {
        if (isFirst) return;
        playerFold(room, playerIdx);
        room.lastAction = p.name + ' 丢牌';
        advanceTurn(room);
        break;
      }
    }
  });

  socket.on('play_again', () => {
    const room = rooms.get(currentRoom);
    if (!room || room.host !== socket.id) return;
    if (room.phase !== 'hand_over' && room.phase !== 'waiting') return;
    const activePlayers = room.players.filter(p => !p.eliminated);
    if (activePlayers.length < CONFIG.MIN_PLAYERS) {
      socket.emit('error_msg', '至少需要' + CONFIG.MIN_PLAYERS + '名玩家');
      return;
    }
    // Reset all active players
    room.players.forEach(p => {
      if (!p.eliminated) {
        p.chips = CONFIG.INITIAL_CHIPS;
        p.folded = false;
        p.hasLooked = false;
        p.blindUnits = 0;
      }
    });
    room.dealerIdx = (room.dealerIdx + 1) % room.players.length;
    startHand(room);
  });

  socket.on('disconnect', () => {
    const room = rooms.get(currentRoom);
    if (!room) return;

    // If in game, auto-fold the player
    if (room.phase === 'betting' && playerIdx >= 0) {
      const p = room.players[playerIdx];
      if (p && !p.eliminated && !p.folded) {
        p.folded = true;
        room.lastAction = p.name + ' 断线离开';
        broadcastState(room);
        if (countActive(room) <= 1) {
          endHand(room);
        } else if (room.currentPlayerIdx === playerIdx) {
          advanceTurn(room);
        }
      }
    }

    // Remove player from room
    room.players = room.players.filter(p => p.id !== socket.id);
    if (room.players.length === 0) {
      rooms.delete(currentRoom);
    } else {
      if (room.host === socket.id) {
        room.host = room.players[0].id;
      }
      broadcastRoomState(room);
    }
  });

  function broadcastRoomState(room) {
    io.to(room.id).emit('room_state', {
      roomId: room.id,
      phase: room.phase,
      players: room.players.map(p => ({
        name: p.name,
        chips: p.chips,
        status: p.eliminated ? 'out' : (p.folded ? 'folded' : (p.hasLooked ? 'seen' : 'blind')),
        isHost: p.id === room.host,
        isDealer: p.isDealer,
      })),
      handNumber: room.handNumber,
    });
  }
});

// --- Start Server ---
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log('焖鸡游戏服务器已启动');
  console.log('本地访问: http://localhost:' + PORT);
  const os = require('os');
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const iface of ifaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        console.log('局域网访问: http://' + iface.address + ':' + PORT);
      }
    }
  }
});
