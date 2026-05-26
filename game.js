// ============================================================
// 焖鸡 (Men Ji) - Sichuan Poker Game
// ============================================================

// --- Constants ---
const SUITS = ['spade', 'heart', 'diamond', 'club'];
const SUIT_SYMBOL = { spade: '♠', heart: '♥', diamond: '♦', club: '♣' };
const SUIT_COLOR = { spade: 'black', heart: 'red', diamond: 'red', club: 'black' };
const RANK_NAME = { 2:'2',3:'3',4:'4',5:'5',6:'6',7:'7',8:'8',9:'9',10:'10',11:'J',12:'Q',13:'K',14:'A' };

const HAND_TYPE = {
  SAN_PAI: 0,    // 散牌 High card
  DUI_ZI: 1,     // 对子 Pair
  LIAN_ZI: 2,    // 连子 Straight
  QING: 3,       // 清 Flush
  LUN_CHUAN: 4,  // 轮船 Straight flush
  FEI_JI: 5,     // 飞机 Three of a kind
};

const HAND_NAME = ['散牌', '对子', '连子', '清', '轮船', '飞机'];

const CONFIG = {
  BASE_ANTE: 1,           // 底金
  INITIAL_CHIPS: 100,     // 初始筹码
  MAX_ROUNDS: 10,         // 最多轮数
  KNOCK_MIN_TURNS: 12,    // 至少12回合后才能敲 (4人×3圈)
  BLIND_MULT: 1,
  SEEN_MULT: 3,
  MIN_STAKE: 1,
  MAX_STAKE: 10,
  AI_NAMES: ['老张', '老李', '老王'],
  AI_THINK_MS: 1200,      // AI思考时间
};

// --- Game State ---
let game = null;

function createGame() {
  return {
    players: [
      { name: CONFIG.AI_NAMES[0], chips: CONFIG.INITIAL_CHIPS, cards: [], hasLooked: false,
        folded: false, eliminated: false, blindUnits: 0, isDealer: false, isHuman: false },
      { name: CONFIG.AI_NAMES[1], chips: CONFIG.INITIAL_CHIPS, cards: [], hasLooked: false,
        folded: false, eliminated: false, blindUnits: 0, isDealer: false, isHuman: false },
      { name: CONFIG.AI_NAMES[2], chips: CONFIG.INITIAL_CHIPS, cards: [], hasLooked: false,
        folded: false, eliminated: false, blindUnits: 0, isDealer: false, isHuman: false },
      { name: '你', chips: CONFIG.INITIAL_CHIPS, cards: [], hasLooked: false,
        folded: false, eliminated: false, blindUnits: 0, isDealer: false, isHuman: true },
    ],
    deck: [],
    pot: 0,
    stakeLevel: 0,          // Current stake in blind units
    currentPlayerIdx: 0,
    turnCount: 0,
    handNumber: 0,
    dealerIdx: 0,
    phase: 'idle',          // 'idle' | 'betting' | 'hand_over' | 'game_over'
    lastAction: '',
    selectingKnockTarget: false,
    pendingLook: false,     // Player just looked, needs to choose action
  };
}

// --- Deck ---
function createDeck() {
  const deck = [];
  for (const suit of SUITS) {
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

// --- Hand Evaluation ---
function evalHand(cards) {
  const ranks = cards.map(c => c.rank).sort((a, b) => b - a);
  const suits = cards.map(c => c.suit);

  const isFlush = suits[0] === suits[1] && suits[1] === suits[2];

  // Check straight (including A-2-3)
  let isStraight = false;
  let straightHigh = ranks[0];
  if (ranks[0] - ranks[1] === 1 && ranks[1] - ranks[2] === 1) {
    isStraight = true;
  } else if (ranks[0] === 14 && ranks[1] === 3 && ranks[2] === 2) {
    // A-2-3: A counts as 1, high card is 3
    isStraight = true;
    straightHigh = 3;
  }

  const isThree = ranks[0] === ranks[1] && ranks[1] === ranks[2];

  // Check pair
  let isPair = false, pairRank = 0, kicker = 0;
  if (ranks[0] === ranks[1]) {
    isPair = true; pairRank = ranks[0]; kicker = ranks[2];
  } else if (ranks[1] === ranks[2]) {
    isPair = true; pairRank = ranks[1]; kicker = ranks[0];
  }

  if (isThree)      return { type: HAND_TYPE.FEI_JI,     name: '飞机', compareKey: [5, ranks[0]] };
  if (isFlush && isStraight) {
    return { type: HAND_TYPE.LUN_CHUAN, name: '轮船', compareKey: [4, straightHigh] };
  }
  if (isFlush)      return { type: HAND_TYPE.QING,       name: '清',   compareKey: [3, ...ranks] };
  if (isStraight)   return { type: HAND_TYPE.LIAN_ZI,    name: '连子', compareKey: [2, straightHigh] };
  if (isPair)       return { type: HAND_TYPE.DUI_ZI,     name: '对子', compareKey: [1, pairRank, kicker] };
  return { type: HAND_TYPE.SAN_PAI, name: '散牌', compareKey: [0, ...ranks] };
}

// Returns: positive = a wins, negative = b wins, 0 = tie
function compareHands(a, b) {
  const ka = a.compareKey, kb = b.compareKey;
  for (let i = 0; i < Math.min(ka.length, kb.length); i++) {
    if (ka[i] !== kb[i]) return ka[i] - kb[i];
  }
  return 0;
}

function handStrength(hand) {
  // Returns 0-1 normalized strength for AI decision making
  const t = hand.type;
  const ranks = hand.compareKey.slice(1);
  let base = t / 5; // 0 to 1 by type
  // Adjust by high card
  if (ranks.length > 0) {
    base += (ranks[0] / 14) * 0.1;
  }
  return Math.min(base, 1);
}

// --- Game Flow ---
function startHand() {
  const g = game;
  g.handNumber++;
  g.phase = 'betting';
  g.pot = 0;
  g.stakeLevel = 0;
  g.turnCount = 0;
  g.lastAction = '';
  g.selectingKnockTarget = false;
  g.pendingLook = false;
  g._lastShowdown = null;

  // Rotate dealer
  g.dealerIdx = (g.dealerIdx + 1) % 4;

  // Reset players for new hand
  for (let i = 0; i < 4; i++) {
    const p = g.players[i];
    if (!p.eliminated) {
      p.cards = [];
      p.hasLooked = false;
      p.folded = false;
      p.blindUnits = 0;
      p.isDealer = false;
    }
  }
  g.players[g.dealerIdx].isDealer = true;

  // Ante
  for (let i = 0; i < 4; i++) {
    const p = g.players[i];
    if (!p.eliminated) {
      p.chips -= CONFIG.BASE_ANTE;
      g.pot += CONFIG.BASE_ANTE;
    }
  }

  // Deal
  g.deck = shuffle(createDeck());
  for (let i = 0; i < 4; i++) {
    if (!g.players[i].eliminated) {
      g.players[i].cards = [g.deck.pop(), g.deck.pop(), g.deck.pop()];
    }
  }

  // First player: after dealer, clockwise
  g.currentPlayerIdx = nextActivePlayer(g.dealerIdx);
  g.stakeLevel = 0;

  renderAll();
  setMessage('新一局开始！' + g.players[g.currentPlayerIdx].name + '先手（头家必闷）');
  scheduleTurn();
}

function nextActivePlayer(fromIdx) {
  for (let i = 1; i <= 4; i++) {
    const idx = (fromIdx + i) % 4;
    const p = game.players[idx];
    if (!p.eliminated && !p.folded) return idx;
  }
  return -1;
}

function countActivePlayers() {
  let count = 0;
  for (const p of game.players) {
    if (!p.eliminated && !p.folded) count++;
  }
  return count;
}

function getActivePlayers() {
  const result = [];
  for (let i = 0; i < 4; i++) {
    if (!game.players[i].eliminated && !game.players[i].folded) result.push(i);
  }
  return result;
}

function scheduleTurn() {
  const g = game;
  const active = countActivePlayers();

  if (active <= 1) {
    endHandWithSoleSurvivor();
    return;
  }

  // Check max rounds
  const activePlayers = getActivePlayers();
  const roundsCompleted = Math.floor(g.turnCount / activePlayers.length);
  if (roundsCompleted >= CONFIG.MAX_ROUNDS) {
    forceShowdown();
    return;
  }

  const p = g.players[g.currentPlayerIdx];

  // Skip folded/eliminated
  if (p.eliminated || p.folded) {
    g.currentPlayerIdx = nextActivePlayer(g.currentPlayerIdx);
    scheduleTurn();
    return;
  }

  renderAll();
  updateTurnHighlight();

  if (p.isHuman) {
    showHumanActions();
  } else {
    // AI turn - slight delay
    disableAllButtons();
    setTimeout(() => aiAct(), CONFIG.AI_THINK_MS);
  }
}

// --- Player Actions ---
function canKnock() {
  return game.turnCount >= CONFIG.KNOCK_MIN_TURNS;
}

function isFirstTurn() {
  // 头家必闷: first player of the hand must闷 or 丢
  return game.turnCount === 0;
}

function playerCall(playerIdx) {
  const g = game;
  const p = g.players[playerIdx];
  const deficit = g.stakeLevel - p.blindUnits;

  if (deficit <= 0) return; // Already matched

  const mult = p.hasLooked ? CONFIG.SEEN_MULT : CONFIG.BLIND_MULT;
  const cost = deficit * mult;

  if (cost > p.chips) {
    // All-in
    const actualDeficit = Math.floor(p.chips / mult);
    const actualCost = actualDeficit * mult;
    p.chips -= actualCost;
    g.pot += actualCost;
    p.blindUnits += actualDeficit;
    // stakeLevel drops to what they could match
    if (p.blindUnits < g.stakeLevel) {
      g.stakeLevel = p.blindUnits;
    }
  } else {
    p.chips -= cost;
    g.pot += cost;
    p.blindUnits = g.stakeLevel;
  }
}

function playerRaise(playerIdx, extraUnits) {
  const g = game;
  const p = g.players[playerIdx];

  // First call to current level
  playerCall(playerIdx);

  // Then raise
  const newLevel = Math.min(g.stakeLevel + extraUnits, CONFIG.MAX_STAKE);
  if (newLevel <= g.stakeLevel) return;

  const addedUnits = newLevel - p.blindUnits;
  const mult = p.hasLooked ? CONFIG.SEEN_MULT : CONFIG.BLIND_MULT;
  const cost = addedUnits * mult;

  if (cost > p.chips) {
    // Can't afford full raise, just raise what they can
    const affordable = Math.floor(p.chips / mult);
    if (affordable <= 0) return;
    const actualCost = affordable * mult;
    p.chips -= actualCost;
    g.pot += actualCost;
    p.blindUnits += affordable;
    g.stakeLevel = p.blindUnits;
  } else {
    p.chips -= cost;
    g.pot += cost;
    p.blindUnits = newLevel;
    g.stakeLevel = newLevel;
  }
}

function playerLook(playerIdx) {
  const p = game.players[playerIdx];
  p.hasLooked = true;
  game.pendingLook = true;
}

function playerFold(playerIdx) {
  const p = game.players[playerIdx];
  p.folded = true;
  game.lastAction = p.name + ' 弃牌';
}

function playerKnock(knockerIdx, targetIdx) {
  const g = game;
  const knocker = g.players[knockerIdx];
  const target = g.players[targetIdx];

  // Reveal both hands
  const kHand = evalHand(knocker.cards);
  const tHand = evalHand(target.cards);

  const result = compareHands(kHand, tHand);
  let loserIdx;

  if (result > 0) {
    loserIdx = targetIdx;
  } else if (result < 0) {
    loserIdx = knockerIdx;
  } else {
    // Tie: knocker loses (敲者负)
    loserIdx = knockerIdx;
  }

  g.players[loserIdx].folded = true;
  g.lastAction = knocker.name + ' 敲 ' + target.name + '！'
    + ' (' + kHand.name + ' vs ' + tHand.name + ')，'
    + g.players[loserIdx].name + ' 败退';

  // Store for UI
  g._lastShowdown = { knockerIdx, targetIdx, kHand, tHand, loserIdx, result };
  g.selectingKnockTarget = false;
}

function endHandWithSoleSurvivor() {
  const g = game;
  const active = getActivePlayers();
  if (active.length !== 1) return;

  const winnerIdx = active[0];
  const winner = g.players[winnerIdx];

  winner.chips += g.pot;
  g.phase = 'hand_over';
  g.lastAction = winner.name + ' 赢得池底 ' + g.pot + ' 筹码！';

  // Reveal winner's cards
  const hand = evalHand(winner.cards);
  g._lastShowdown = { winnerIdx, hand, pot: g.pot };

  renderAll();
  showHandOverUI();
}

function forceShowdown() {
  const g = game;
  const active = getActivePlayers();
  const hands = active.map(i => ({
    idx: i,
    hand: evalHand(g.players[i].cards),
  }));

  // Find best hand
  hands.sort((a, b) => compareHands(b.hand, a.hand));
  const winnerIdx = hands[0].idx;

  let msg = '十轮封顶，强制比牌！';
  for (const h of hands) {
    msg += ' ' + g.players[h.idx].name + ': ' + h.hand.name;
  }
  msg += ' → ' + g.players[winnerIdx].name + ' 胜！';

  g.players[winnerIdx].chips += g.pot;
  g.phase = 'hand_over';
  g.lastAction = msg;
  g._lastShowdown = { winnerIdx, hands, pot: g.pot, force: true };

  // Fold all losers
  for (const h of hands) {
    if (h.idx !== winnerIdx) g.players[h.idx].folded = true;
  }

  renderAll();
  showHandOverUI();
}

function advanceTurn() {
  const g = game;
  g.turnCount++;
  g.pendingLook = false;
  g.currentPlayerIdx = nextActivePlayer(g.currentPlayerIdx);

  if (g.currentPlayerIdx === -1 || countActivePlayers() <= 1) {
    endHandWithSoleSurvivor();
    return;
  }

  renderAll();
  scheduleTurn();
}

// --- Human Actions ---
function showHumanActions() {
  const g = game;
  const p = g.players[3];
  const container = document.getElementById('actions');
  container.innerHTML = '';

  if (p.eliminated) {
    container.innerHTML = '<span style="color:#888">你已被淘汰</span>';
    return;
  }

  if (p.folded) {
    container.innerHTML = '<span style="color:#888">你已弃牌，等待本局结束</span>';
    return;
  }

  const isFirst = isFirstTurn();
  const knockOk = canKnock() && !isFirst && !g.pendingLook;

  if (!p.hasLooked) {
    // Blind state
    const deficit = g.stakeLevel - p.blindUnits;
    const callCost = deficit * CONFIG.BLIND_MULT;
    const raiseCost1 = callCost + CONFIG.BLIND_MULT;
    const raiseCost2 = callCost + 2 * CONFIG.BLIND_MULT;
    const raiseCost3 = callCost + 3 * CONFIG.BLIND_MULT;

    // Only show 闷跟 if there's actually something to call
    if (deficit > 0) {
      addButton(container, '闷跟 (' + callCost + '注)', 'btn-blind-call', callCost <= p.chips, () => {
        playerCall(3);
        advanceTurn();
      });
    }

    if (g.stakeLevel < CONFIG.MAX_STAKE) {
      addButton(container, '闷加1 (' + raiseCost1 + '注)', 'btn-blind-raise', raiseCost1 <= p.chips, () => {
        playerRaise(3, 1);
        advanceTurn();
      });
      addButton(container, '闷加2 (' + raiseCost2 + '注)', 'btn-blind-raise', raiseCost2 <= p.chips, () => {
        playerRaise(3, 2);
        advanceTurn();
      });
      addButton(container, '闷加3 (' + raiseCost3 + '注)', 'btn-blind-raise', raiseCost3 <= p.chips, () => {
        playerRaise(3, 3);
        advanceTurn();
      });
    }

    if (!isFirst) {
      addButton(container, '看牌', 'btn-look', true, () => {
        playerLook(3);
        renderAll();
        showHumanActions(); // Show post-look actions
      });
    }

    addButton(container, '丢牌', 'btn-fold', !isFirst, () => {
      playerFold(3);
      advanceTurn();
    });
  } else if (g.pendingLook) {
    // Just looked, must choose: 跟 / 加 / 丢 (no 敲 on same turn)
    const deficit = g.stakeLevel - p.blindUnits;
    const callCost = deficit * CONFIG.SEEN_MULT;
    const raiseCost1 = callCost + 1 * CONFIG.SEEN_MULT;
    const raiseCost2 = callCost + 2 * CONFIG.SEEN_MULT;
    const raiseCost3 = callCost + 3 * CONFIG.SEEN_MULT;

    addButton(container, '跟注 (' + callCost + '注)', 'btn-call', callCost <= p.chips, () => {
      playerCall(3);
      advanceTurn();
    });

    if (g.stakeLevel < CONFIG.MAX_STAKE) {
      addButton(container, '加1注 (' + raiseCost1 + '注)', 'btn-raise', raiseCost1 <= p.chips, () => {
        playerRaise(3, 1);
        advanceTurn();
      });
      addButton(container, '加2注 (' + raiseCost2 + '注)', 'btn-raise', raiseCost2 <= p.chips, () => {
        playerRaise(3, 2);
        advanceTurn();
      });
      addButton(container, '加3注 (' + raiseCost3 + '注)', 'btn-raise', raiseCost3 <= p.chips, () => {
        playerRaise(3, 3);
        advanceTurn();
      });
    }

    addButton(container, '丢牌', 'btn-fold', true, () => {
      playerFold(3);
      advanceTurn();
    });
  } else {
    // Has looked previously (seen state)
    const deficit = g.stakeLevel - p.blindUnits;
    const callCost = deficit * CONFIG.SEEN_MULT;
    const raiseCost1 = callCost + 1 * CONFIG.SEEN_MULT;
    const raiseCost2 = callCost + 2 * CONFIG.SEEN_MULT;
    const raiseCost3 = callCost + 3 * CONFIG.SEEN_MULT;

    addButton(container, '跟注 (' + callCost + '注)', 'btn-call', callCost <= p.chips, () => {
      playerCall(3);
      advanceTurn();
    });

    if (g.stakeLevel < CONFIG.MAX_STAKE) {
      addButton(container, '加1注 (' + raiseCost1 + '注)', 'btn-raise', raiseCost1 <= p.chips, () => {
        playerRaise(3, 1);
        advanceTurn();
      });
      addButton(container, '加2注 (' + raiseCost2 + '注)', 'btn-raise', raiseCost2 <= p.chips, () => {
        playerRaise(3, 2);
        advanceTurn();
      });
      addButton(container, '加3注 (' + raiseCost3 + '注)', 'btn-raise', raiseCost3 <= p.chips, () => {
        playerRaise(3, 3);
        advanceTurn();
      });
    }

    if (knockOk) {
      addButton(container, '敲牌', 'btn-knock', true, () => {
        startKnockSelection();
      });
    }

    addButton(container, '丢牌', 'btn-fold', true, () => {
      playerFold(3);
      advanceTurn();
    });
  }
}

function startKnockSelection() {
  game.selectingKnockTarget = true;
  const container = document.getElementById('actions');
  container.innerHTML = '<span style="color:#ffd700">选择要敲的对手：</span>';

  for (let i = 0; i < 3; i++) {
    const p = game.players[i];
    if (!p.eliminated && !p.folded) {
      addButton(container, '敲 ' + p.name, 'btn-knock', true, () => {
        playerKnock(3, i);
        renderAll();
        if (countActivePlayers() <= 1) {
          endHandWithSoleSurvivor();
        } else {
          advanceTurn();
        }
      });
    }
  }

  addButton(container, '取消', 'btn-fold', true, () => {
    game.selectingKnockTarget = false;
    showHumanActions();
  });
}

function addButton(container, text, cls, enabled, onClick) {
  const btn = document.createElement('button');
  btn.textContent = text;
  btn.className = cls;
  btn.disabled = !enabled;
  btn.addEventListener('click', onClick);
  container.appendChild(btn);
}

function disableAllButtons() {
  const container = document.getElementById('actions');
  container.innerHTML = '<span style="color:#888">等待中...</span>';
}

// --- AI ---
function aiAct() {
  const g = game;
  const idx = g.currentPlayerIdx;
  const p = g.players[idx];
  const isFirst = isFirstTurn();
  const knockOk = canKnock() && !isFirst && !g.pendingLook;

  const deficit = g.stakeLevel - p.blindUnits;
  const mult = p.hasLooked ? CONFIG.SEEN_MULT : CONFIG.BLIND_MULT;
  const callCost = deficit * mult;

  if (!p.hasLooked) {
    // Blind AI
    // First turn: must闷 or fold (but AI rarely folds first turn)
    if (isFirst) {
      if (Math.random() < 0.05) {
        playerFold(idx);
        g.lastAction = p.name + ' 丢牌';
      } else {
        playerRaise(idx, 1); // 闷1
        g.lastAction = p.name + ' 闷1注';
      }
      advanceTurn();
      return;
    }

    const r = Math.random();
    const costRatio = callCost / Math.max(p.chips, 1);

    if (costRatio > 0.5 && r < 0.5) {
      // Expensive, might fold
      playerFold(idx);
      g.lastAction = p.name + ' 丢牌';
    } else if (r < 0.35 && g.stakeLevel < CONFIG.MAX_STAKE) {
      // Raise blind
      const extra = Math.floor(Math.random() * 2) + 1;
      playerRaise(idx, extra);
      g.lastAction = p.name + ' 闷加' + extra + '注';
    } else if (r < 0.6) {
      // Look
      playerLook(idx);
      g.lastAction = p.name + ' 看牌';
      renderAll();
      // Continue with seen action immediately
      setTimeout(() => aiActSeen(idx, knockOk), 600);
      return;
    } else {
      // Call blind
      playerCall(idx);
      g.lastAction = p.name + ' 闷跟';
    }
    advanceTurn();
  } else if (g.pendingLook) {
    // Just looked this turn
    aiActSeen(idx, false);
  } else {
    // Seen state
    aiActSeen(idx, knockOk);
  }
}

function aiActSeen(idx, knockOk) {
  const g = game;
  const p = g.players[idx];
  const hand = evalHand(p.cards);
  const strength = handStrength(hand);
  const deficit = g.stakeLevel - p.blindUnits;
  const callCost = deficit * CONFIG.SEEN_MULT;
  const costRatio = callCost / Math.max(p.chips, 1);

  const r = Math.random();

  if (strength > 0.75) {
    // Strong hand
    if (knockOk && r < 0.5) {
      // Knock a random active player
      const targets = getActivePlayers().filter(i => i !== idx);
      if (targets.length > 0) {
        const target = targets[Math.floor(Math.random() * targets.length)];
        playerKnock(idx, target);
        advanceTurn();
        return;
      }
    }
    if (r < 0.7 && g.stakeLevel < CONFIG.MAX_STAKE) {
      const extra = Math.floor(Math.random() * 3) + 1;
      playerRaise(idx, extra);
      g.lastAction = p.name + ' 加' + extra + '注';
    } else {
      playerCall(idx);
      g.lastAction = p.name + ' 跟注';
    }
  } else if (strength > 0.45) {
    // Medium hand
    if (knockOk && r < 0.2) {
      const targets = getActivePlayers().filter(i => i !== idx);
      if (targets.length > 0) {
        const target = targets[Math.floor(Math.random() * targets.length)];
        playerKnock(idx, target);
        advanceTurn();
        return;
      }
    }
    if (costRatio > 0.4 && r < 0.5) {
      playerFold(idx);
      g.lastAction = p.name + ' 丢牌';
    } else if (r < 0.3 && g.stakeLevel < CONFIG.MAX_STAKE) {
      playerRaise(idx, 1);
      g.lastAction = p.name + ' 加1注';
    } else {
      playerCall(idx);
      g.lastAction = p.name + ' 跟注';
    }
  } else {
    // Weak hand
    if (costRatio > 0.25 && r < 0.55) {
      playerFold(idx);
      g.lastAction = p.name + ' 丢牌';
    } else if (r < 0.2 && g.stakeLevel < CONFIG.MAX_STAKE) {
      // Bluff raise
      playerRaise(idx, 2);
      g.lastAction = p.name + ' 加注（偷鸡！）';
    } else if (knockOk && r < 0.08) {
      // Bluff knock
      const targets = getActivePlayers().filter(i => i !== idx);
      if (targets.length > 0) {
        const target = targets[Math.floor(Math.random() * targets.length)];
        playerKnock(idx, target);
        advanceTurn();
        return;
      }
      playerCall(idx);
      g.lastAction = p.name + ' 跟注';
    } else {
      playerCall(idx);
      g.lastAction = p.name + ' 跟注';
    }
  }

  advanceTurn();
}

// --- Show Hand Over ---
function showHandOverUI() {
  const container = document.getElementById('actions');
  container.innerHTML = '';

  // Check if human is eliminated
  const human = game.players[3];
  if (human.eliminated || human.chips <= 0) {
    human.eliminated = true;
    game.phase = 'game_over';
    setMessage('你被淘汰了！游戏结束');
    document.getElementById('new-game-btn').style.display = 'block';
    return;
  }

  // Check if all AI eliminated
  const aiAlive = [0,1,2].filter(i => !game.players[i].eliminated);
  if (aiAlive.length === 0 || game.players[0].chips <= 0 && game.players[1].chips <= 0 && game.players[2].chips <= 0) {
    game.phase = 'game_over';
    setMessage('你赢了！所有电脑玩家被淘汰！');
    document.getElementById('new-game-btn').style.display = 'block';
    return;
  }

  // Mark players with 0 chips as eliminated
  for (let i = 0; i < 4; i++) {
    if (game.players[i].chips <= 0 && !game.players[i].eliminated) {
      game.players[i].eliminated = true;
    }
  }

  addButton(container, '下一局', 'btn-next', true, () => {
    startHand();
  });
}

// --- UI Rendering ---
function isInShowdown(idx) {
  const sd = game._lastShowdown;
  if (!sd) return false;
  if (sd.knockerIdx === idx || sd.targetIdx === idx || sd.winnerIdx === idx) return true;
  if (sd.hands && sd.hands.some(h => h.idx === idx)) return true;
  return false;
}

function renderAll() {
  const g = game;
  if (!g) return;

  for (let i = 0; i < 4; i++) {
    renderPlayer(i);
  }

  document.querySelector('.pot-amount').textContent = '池底: ' + g.pot;
  document.getElementById('round-info').textContent = '第 ' + g.handNumber + ' 局';
  const activeCount = countActivePlayers();
  const roundsCompleted = activeCount > 0 ? Math.floor(g.turnCount / activeCount) : 0;
  document.getElementById('turn-info').textContent = '第 ' + roundsCompleted + ' 轮';
  document.getElementById('stake-info').textContent = '桌面注: ' + g.stakeLevel;

  if (g.lastAction) {
    setMessage(g.lastAction);
  }

  document.getElementById('new-game-btn').style.display =
    g.phase === 'game_over' ? 'block' : 'none';

  updateTurnHighlight();
}

function renderPlayer(i) {
  const g = game;
  const p = g.players[i];
  const el = document.getElementById('player-' + i);
  if (!el) return;

  el.querySelector('.player-name').textContent = p.name;
  el.querySelector('.player-chips').textContent = '💰 ' + p.chips;

  const statusEl = el.querySelector('.player-status');
  statusEl.className = 'player-status';
  if (p.eliminated) {
    statusEl.textContent = '出局';
    statusEl.classList.add('status-out');
  } else if (p.folded) {
    statusEl.textContent = '弃牌';
    statusEl.classList.add('status-folded');
  } else if (p.hasLooked) {
    statusEl.textContent = '看';
    statusEl.classList.add('status-seen');
  } else {
    statusEl.textContent = '闷';
    statusEl.classList.add('status-blind');
  }

  if (p.isDealer && !p.eliminated) {
    el.classList.add('is-dealer');
  } else {
    el.classList.remove('is-dealer');
  }

  if (p.eliminated) {
    el.classList.add('eliminated');
    el.classList.remove('folded', 'active');
  } else if (p.folded) {
    el.classList.add('folded');
    el.classList.remove('eliminated', 'active');
  } else {
    el.classList.remove('folded', 'eliminated');
  }

  const cardsEl = el.querySelector('.cards');
  const isHuman = p.isHuman;
  const showCards = (isHuman && p.hasLooked) || g.phase === 'hand_over' || isInShowdown(i);

  cardsEl.innerHTML = '';
  if (p.cards.length === 0) {
    for (let j = 0; j < 3; j++) {
      const card = document.createElement('div');
      card.className = 'card card-back';
      cardsEl.appendChild(card);
    }
  } else {
    for (const c of p.cards) {
      const card = document.createElement('div');
      if (showCards) {
        card.className = 'card card-front';
        if (SUIT_COLOR[c.suit] === 'red') card.classList.add('red');
        card.innerHTML = '<span class="card-rank">' + RANK_NAME[c.rank] + '</span>'
          + '<span class="card-suit">' + SUIT_SYMBOL[c.suit] + '</span>';
      } else {
        card.className = 'card card-back';
      }
      cardsEl.appendChild(card);
    }
  }

  const betEl = el.querySelector('.player-bet');
  if (p.blindUnits > 0 && !p.eliminated && !p.folded) {
    betEl.textContent = '下注: ' + p.blindUnits + '注';
  } else {
    betEl.textContent = '';
  }
}

function updateTurnHighlight() {
  const g = game;
  for (let i = 0; i < 4; i++) {
    const el = document.getElementById('player-' + i);
    if (!el) continue;
    if (i === g.currentPlayerIdx && g.phase === 'betting' && !g.selectingKnockTarget) {
      el.classList.add('active');
    } else {
      el.classList.remove('active');
    }
  }
}

function setMessage(msg) {
  document.getElementById('message').textContent = msg;
}

// --- Init ---
function init() {
  game = createGame();
  document.getElementById('new-game-btn').addEventListener('click', () => {
    game = createGame();
    document.getElementById('new-game-btn').style.display = 'none';
    // Clear showdown data
    game._lastShowdown = null;
    startHand();
  });
  startHand();
}

document.addEventListener('DOMContentLoaded', init);
