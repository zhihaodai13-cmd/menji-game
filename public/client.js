// ============================================================
// 焖鸡 Client - Socket.IO Multiplayer
// ============================================================

const socket = io();
let myName = '';
let myIdx = -1;
let isHost = false;
let myCards = [];
let iHaveLooked = false;

// DOM elements
const $lobby = document.getElementById('lobby');
const $roomScreen = document.getElementById('room-screen');
const $gameScreen = document.getElementById('game-screen');
const $actions = document.getElementById('actions');
const $message = document.getElementById('message');
const $myHandType = document.getElementById('my-hand-type');
const $nameInput = document.getElementById('name-input');
const $roomInput = document.getElementById('room-input');
const $lobbyError = document.getElementById('lobby-error');
const $playerList = document.getElementById('player-list');
const $roomCode = document.getElementById('room-code-display');
const $startBtn = document.getElementById('start-btn');
const $playersContainer = document.getElementById('players-container');

// --- Lobby ---
document.getElementById('create-btn').addEventListener('click', () => {
  const name = $nameInput.value.trim();
  if (!name) { $lobbyError.textContent = '请输入名字'; return; }
  myName = name;
  socket.emit('create_room', { name });
});

document.getElementById('join-btn').addEventListener('click', () => {
  const name = $nameInput.value.trim();
  const code = $roomInput.value.trim();
  if (!name) { $lobbyError.textContent = '请输入名字'; return; }
  if (!code) { $lobbyError.textContent = '请输入房间号'; return; }
  myName = name;
  socket.emit('join_room', { name, roomId: code });
});

document.getElementById('leave-btn').addEventListener('click', () => {
  socket.emit('leave_room');
  showLobby();
});

document.getElementById('start-btn').addEventListener('click', () => {
  socket.emit('start_game');
});

document.getElementById('show-rules').addEventListener('click', () => {
  document.getElementById('rules-modal').style.display = 'flex';
});
document.getElementById('close-rules').addEventListener('click', () => {
  document.getElementById('rules-modal').style.display = 'none';
});

// Enter key support
$roomInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') document.getElementById('join-btn').click();
});
$nameInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') document.getElementById('create-btn').click();
});

function showLobby() {
  $lobby.style.display = 'block';
  $roomScreen.style.display = 'none';
  $gameScreen.style.display = 'none';
  $lobbyError.textContent = '';
}

function showRoom() {
  $lobby.style.display = 'none';
  $roomScreen.style.display = 'block';
  $gameScreen.style.display = 'none';
}

function showGame() {
  $lobby.style.display = 'none';
  $roomScreen.style.display = 'none';
  $gameScreen.style.display = 'block';
}

// --- Socket Events ---
socket.on('error_msg', (data) => {
  $lobbyError.textContent = data;
});

socket.on('room_joined', (data) => {
  myIdx = data.playerIdx;
  isHost = data.isHost;
  $roomCode.textContent = data.roomId;
  showRoom();
});

socket.on('room_state', (data) => {
  renderRoomState(data);
});

socket.on('your_cards', (data) => {
  myCards = data.cards;
  iHaveLooked = data.hasLooked;
  if (iHaveLooked) {
    showMyHandType();
  }
  renderTable();
});

socket.on('game_state', (data) => {
  renderGameState(data);
});

socket.on('your_turn', (data) => {
  showActions(data);
});

socket.on('reveal_cards', (data) => {
  // Cards revealed during showdown - re-render
  renderTable();
});

socket.on('game_over', (data) => {
  const w = data.winner;
  $message.textContent = w ? (w + ' 赢得比赛！') : '游戏结束';
  $actions.innerHTML = isHost
    ? '<button class="btn-primary" onclick="socket.emit(\'play_again\')">再来一局</button>'
    : '<span style="color:#888">等待房主开始新一局...</span>';
});

// --- Room Rendering ---
function renderRoomState(data) {
  const html = data.players.map((p, i) => {
    let tag = '';
    if (p.isHost) tag = '<span class="pl-tag tag-host">房主</span>';
    if (i === myIdx) tag += '<span class="pl-tag tag-you">你</span>';
    return '<div class="player-list-item">'
      + '<div class="pl-name">' + esc(p.name) + '</div>'
      + tag
      + '</div>';
  }).join('');
  $playerList.innerHTML = html;

  // Show start button only to host when enough players
  $startBtn.style.display = (isHost && data.players.length >= 2) ? 'inline-block' : 'none';

  if (data.phase === 'betting' || data.phase === 'hand_over') {
    showGame();
  } else if (data.phase === 'waiting') {
    showRoom();
  }

  // Update hand number if in game
  if (data.handNumber) {
    document.getElementById('round-info').textContent = '第 ' + data.handNumber + ' 局';
  }
}

// --- Game Rendering ---
let lastGameState = null;

function renderGameState(state) {
  lastGameState = state;
  showGame();

  // Update info bar
  document.getElementById('round-info').textContent = '第 ' + state.handNumber + ' 局';
  document.getElementById('stake-info').textContent = '桌面注: ' + state.stakeLevel;
  const activeCount = state.players.filter(p => p.status !== 'out' && p.status !== 'folded').length;
  const rounds = activeCount > 0 ? Math.floor(state.turnCount / activeCount) : 0;
  document.getElementById('turn-info').textContent = '轮: ' + rounds;

  // Update pot
  document.querySelector('.pot-amount').textContent = '池底: ' + state.pot;

  // Update message
  if (state.lastAction) {
    $message.textContent = state.lastAction;
  }

  // Render players
  renderPlayerSpots(state);

  // Handle showdown reveals
  if (state.showdown) {
    handleShowdown(state.showdown);
  }

  // Clear revealed cards when starting a new hand
  if (state.turnCount === 0 && state.phase === 'betting') {
    window._revealedCards = {};
  }

  // Handle hand_over / game_over UI
  if (state.phase === 'hand_over') {
    $actions.innerHTML = isHost
      ? '<button class="btn-primary" style="margin:0 6px" onclick="socket.emit(\'play_again\')">下一局</button>'
      : '<span style="color:#888">等待房主开始下一局...</span>';
    $myHandType.textContent = '';
  }

  // Hide my hand type if I haven't looked
  if (!iHaveLooked && state.phase === 'betting') {
    $myHandType.textContent = '';
  }
}

function getRevealedCards(idx) {
  return window._revealedCards && window._revealedCards[idx];
}

function renderPlayerSpots(state) {
  const n = state.players.length;
  const positions = calcPositions(n, myIdx);
  let html = '';

  for (let i = 0; i < n; i++) {
    const p = state.players[i];
    const pos = positions[i];
    const isMe = i === myIdx;
    const isActive = i === state.currentPlayerIdx && state.phase === 'betting';
    const revealed = getRevealedCards(i);

    // Determine card display
    let cardsHtml = '';
    if (isMe && iHaveLooked && myCards.length > 0) {
      // Show my own cards if I've looked
      cardsHtml = myCards.map(c => renderCard(c, true)).join('');
    } else if (revealed) {
      // Cards revealed via showdown
      cardsHtml = revealed.map(c => renderCard(c, true)).join('');
    } else {
      // Face down
      cardsHtml = '<div class="card card-back"></div>'
        + '<div class="card card-back"></div>'
        + '<div class="card card-back"></div>';
    }

    let statusClass = 'st-blind';
    let statusText = '闷';
    if (p.status === 'out') { statusClass = 'st-out'; statusText = '出局'; }
    else if (p.status === 'folded') { statusClass = 'st-folded'; statusText = '弃牌'; }
    else if (p.status === 'seen') { statusClass = 'st-seen'; statusText = '看'; }

    let extraClass = '';
    if (isMe) extraClass += ' you';
    if (isActive) extraClass += ' active';
    if (p.status === 'folded') extraClass += ' folded';
    if (p.status === 'out') extraClass += ' eliminated';
    if (p.isDealer) extraClass += ' is-dealer';

    const betText = p.blindUnits > 0 && p.status !== 'out' && p.status !== 'folded'
      ? '下注: ' + p.blindUnits + '注' : '';

    html += '<div class="player-spot' + extraClass + '" style="left:' + pos.x + '%;top:' + pos.y + '%;transform:translate(-50%,-50%)">'
      + '<div class="spot-dealer">庄</div>'
      + '<div class="spot-name">' + esc(p.name) + (isMe ? ' (你)' : '') + (p.isHost ? ' ★' : '') + '</div>'
      + '<div class="spot-chips">💰 ' + p.chips + '</div>'
      + '<div class="spot-status ' + statusClass + '">' + statusText + '</div>'
      + '<div class="spot-cards">' + cardsHtml + '</div>'
      + '<div class="spot-bet">' + betText + '</div>'
      + '</div>';
  }

  $playersContainer.innerHTML = html;
}

function updateSpotCards(idx, cards) {
  const spots = $playersContainer.querySelectorAll('.player-spot');
  if (idx < spots.length) {
    const cardsEl = spots[idx].querySelector('.spot-cards');
    if (cardsEl) {
      cardsEl.innerHTML = cards.map(c => renderCard(c, true)).join('');
    }
  }
}

function renderCard(c, faceUp) {
  if (!faceUp) return '<div class="card card-back"></div>';
  const red = (c.suit === 'heart' || c.suit === 'diamond') ? ' red' : '';
  const suitSym = { spade: '♠', heart: '♥', diamond: '♦', club: '♣' }[c.suit];
  const rank = { 2:'2',3:'3',4:'4',5:'5',6:'6',7:'7',8:'8',9:'9',10:'10',11:'J',12:'Q',13:'K',14:'A' }[c.rank];
  return '<div class="card card-front' + red + '">'
    + '<span class="card-rank">' + rank + '</span>'
    + '<span class="card-suit">' + suitSym + '</span>'
    + '</div>';
}

function handleShowdown(sd) {
  // Showdown data from game state - card data may come later via reveal_cards event
  // Force showdown includes hands data with card info directly
  if (sd && sd.hands) {
    for (const h of sd.hands) {
      if (h.cards && !window._revealedCards[h.idx]) {
        window._revealedCards[h.idx] = h.cards;
      }
    }
  }
}

function renderTable() {
  if (lastGameState) {
    renderPlayerSpots(lastGameState);
  }
}

socket.on('reveal_cards', (data) => {
  window._revealedCards = window._revealedCards || {};
  for (const p of data.players) {
    window._revealedCards[p.idx] = p.cards;
    // Update the spot cards directly to avoid flicker
    const spots = $playersContainer.querySelectorAll('.player-spot');
    if (p.idx < spots.length) {
      const cardsEl = spots[p.idx].querySelector('.spot-cards');
      if (cardsEl) {
        cardsEl.innerHTML = p.cards.map(c => renderCard(c, true)).join('');
      }
    }
  }
});

// --- Position Calculation ---
function calcPositions(n, humanIdx) {
  // Default positions for each player count (%, from top)
  const layouts = {
    2: [{x:50,y:12}, {x:50,y:88}],
    3: [{x:50,y:12}, {x:12,y:82}, {x:88,y:82}],
    4: [{x:50,y:10}, {x:12,y:35}, {x:88,y:35}, {x:50,y:88}],
    5: [{x:50,y:10}, {x:10,y:32}, {x:25,y:82}, {x:75,y:82}, {x:90,y:32}],
    6: [{x:50,y:10}, {x:8,y:28}, {x:14,y:80}, {x:50,y:90}, {x:86,y:80}, {x:92,y:28}],
  };
  const template = layouts[n] || layouts[6];

  // Rotate positions so human (index humanIdx) gets the bottom-most slot (last in template)
  const bottomIdx = n - 1;
  const offset = (bottomIdx - humanIdx + n) % n;
  return template.map((_, i) => template[(i + offset) % n]);
}

// --- Actions ---
function showActions(data) {
  if (!data) {
    $actions.innerHTML = '<span class="btn-waiting">等待中...</span>';
    return;
  }

  const { isFirst, canKnock, pendingLook, hasLooked, stakeLevel, myBlindUnits, myChips } = data;
  $actions.innerHTML = '';

  const deficit = stakeLevel - myBlindUnits;

  if (!hasLooked && !pendingLook) {
    // Blind state
    const callCost = deficit * 1;
    const raise1 = callCost + 1;
    const raise2 = callCost + 2;
    const raise3 = callCost + 3;

    if (deficit > 0) {
      addBtn('闷跟 (' + callCost + '注)', 'btn-blind-call', callCost <= myChips, () => act('blind_call'));
    }

    if (stakeLevel < 10) {
      addBtn('闷加1 (' + raise1 + '注)', 'btn-blind-raise', raise1 <= myChips, () => act('blind_raise', { amount: 1 }));
      addBtn('闷加2 (' + raise2 + '注)', 'btn-blind-raise', raise2 <= myChips, () => act('blind_raise', { amount: 2 }));
      addBtn('闷加3 (' + raise3 + '注)', 'btn-blind-raise', raise3 <= myChips, () => act('blind_raise', { amount: 3 }));
    }

    if (!isFirst) {
      addBtn('看牌', 'btn-look', true, () => act('look'));
    }

    addBtn(isFirst ? '头家必闷' : '丢牌', 'btn-fold', !isFirst, () => act(isFirst ? 'blind_raise' : 'blind_fold', { amount: 1 }));
  } else if (pendingLook) {
    // Just looked - must choose action
    const callCost = deficit * 3;
    const raise1 = callCost + 3;
    const raise2 = callCost + 6;
    const raise3 = callCost + 9;

    addBtn('跟注 (' + callCost + '注)', 'btn-call', callCost <= myChips, () => act('seen_call'));
    if (stakeLevel < 10) {
      addBtn('加1注 (' + raise1 + '注)', 'btn-raise', raise1 <= myChips, () => act('seen_raise', { amount: 1 }));
      addBtn('加2注 (' + raise2 + '注)', 'btn-raise', raise2 <= myChips, () => act('seen_raise', { amount: 2 }));
      addBtn('加3注 (' + raise3 + '注)', 'btn-raise', raise3 <= myChips, () => act('seen_raise', { amount: 3 }));
    }
    addBtn('丢牌', 'btn-fold', true, () => act('seen_fold'));
  } else {
    // Seen state (already looked previously)
    const callCost = deficit * 3;
    const raise1 = callCost + 3;
    const raise2 = callCost + 6;
    const raise3 = callCost + 9;

    addBtn('跟注 (' + callCost + '注)', 'btn-call', callCost <= myChips, () => act('call'));
    if (stakeLevel < 10) {
      addBtn('加1注 (' + raise1 + '注)', 'btn-raise', raise1 <= myChips, () => act('raise', { amount: 1 }));
      addBtn('加2注 (' + raise2 + '注)', 'btn-raise', raise2 <= myChips, () => act('raise', { amount: 2 }));
      addBtn('加3注 (' + raise3 + '注)', 'btn-raise', raise3 <= myChips, () => act('raise', { amount: 3 }));
    }
    if (canKnock) {
      addBtn('敲牌', 'btn-knock', true, () => showKnockTargets());
    }
    addBtn('丢牌', 'btn-fold', true, () => act('fold'));
  }
}

function showKnockTargets() {
  if (!lastGameState) return;
  $actions.innerHTML = '<span style="color:#ffd700">选择要敲的对手：</span>';

  lastGameState.players.forEach((p, i) => {
    if (i !== myIdx && p.status !== 'out' && p.status !== 'folded') {
      addBtn('敲 ' + esc(p.name), 'btn-knock', true, () => act('knock', { target: i }));
    }
  });
  addBtn('取消', 'btn-fold', true, () => {
    // Re-show actions based on last server data
    socket.emit('action', { type: 'dummy' }); // Will be rejected but trigger re-send
  });
}

function addBtn(text, cls, enabled, onClick) {
  const btn = document.createElement('button');
  btn.textContent = text;
  btn.className = cls;
  btn.disabled = !enabled;
  btn.addEventListener('click', onClick);
  $actions.appendChild(btn);
}

function act(type, extra = {}) {
  socket.emit('action', { type, ...extra });
  $actions.innerHTML = '<span class="btn-waiting">等待中...</span>';
}

function showMyHandType() {
  if (myCards.length < 3) return;
  // Simple hand evaluation (duplicated from server for client display)
  const ranks = myCards.map(c => c.rank).sort((a, b) => b - a);
  const suits = myCards.map(c => c.suit);

  const isFlush = suits[0] === suits[1] && suits[1] === suits[2];
  let isStraight = false;
  if (ranks[0] - ranks[1] === 1 && ranks[1] - ranks[2] === 1) isStraight = true;
  else if (ranks[0] === 14 && ranks[1] === 3 && ranks[2] === 2) isStraight = true;

  const isThree = ranks[0] === ranks[1] && ranks[1] === ranks[2];
  let isPair = ranks[0] === ranks[1] || ranks[1] === ranks[2];

  let handName = '散牌';
  if (isThree) handName = '飞机 (豹子)';
  else if (isFlush && isStraight) handName = '轮船 (同花顺)';
  else if (isFlush) handName = '清 (同花)';
  else if (isStraight) handName = '连子 (顺子)';
  else if (isPair) handName = '对子';

  $myHandType.textContent = '你的手牌: ' + handName;
}

// --- Helpers ---
function esc(s) {
  const div = document.createElement('div');
  div.textContent = s;
  return div.innerHTML;
}

// --- Init ---
showLobby();
$actions.innerHTML = '';
