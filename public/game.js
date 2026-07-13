// ==================== 游戏客户端（60fps 插值渲染） ====================
let CELL_SIZE, MAP_W, MAP_H;

// ==================== DOM 元素 ====================
const joinScreen = document.getElementById('joinScreen');
const gameScreen = document.getElementById('gameScreen');
const nameInput = document.getElementById('nameInput');
const joinBtn = document.getElementById('joinBtn');
const canvas = document.getElementById('gameCanvas');
const ctx = canvas.getContext('2d');
const scoreList = document.getElementById('scoreList');
const deathOverlay = document.getElementById('deathOverlay');
const deathScore = document.getElementById('deathScore');
const deathRank = document.getElementById('deathRank');
const respawnCountdown = document.getElementById('respawnCountdown');
const continueBtn = document.getElementById('continueBtn');
const returnBtn = document.getElementById('returnBtn');
const restartBtn = document.getElementById('restartBtn');
const winOverlay = document.getElementById('winOverlay');
const winScore = document.getElementById('winScore');
const restartWinBtn = document.getElementById('restartWinBtn');
const lbBody = document.getElementById('lbBody');
const lbMe = document.getElementById('lbMe');
const tabBtns = document.querySelectorAll('.lbTabBtn');

// ==================== 游戏状态 ====================
let ws = null;
let myPlayerId = null;
let myPlayerName = '';
const TICK_RATE = 15;               // 匹配服务端
const TICK_MS = 1000 / TICK_RATE;    // ~66.7ms

let gameState = null;
let prevGameState = null;       // 前一帧状态，用于插值
let baseRealTime = 0;           // 本地时钟基准点（tick 0 对应的实际时间）
let baseTick = 0;               // baseRealTime 对应的服务端 tick
let connected = false;
let connecting = false;        // 防重复连接
let returning = false;         // 主动返回大厅，不触发 reload
let keys = {};
let leaderboardData = [];
let leaderboardSortBy = 'live';   // 默认显示对局排名
let leaderboardMyRank = { totalScore: -1, highScore: -1, kills: -1 };
let myStats = {};               // 我的历史数据
let gameOverTriggered = false;
const FOOD_EMOJIS = ['🍎', '🍊', '🍇', '🍒', '🍓', '🥝', '🍌', '🫐', '🥭', '🍑', '🍋', '🥥'];

// ==================== WebSocket 连接 ====================
function connect(name) {
  if (connecting || connected) return;  // 防重复连接
  connecting = true;
  joinBtn.disabled = true;
  nameInput.disabled = true;
  joinBtn.textContent = '连接中...';

  myPlayerName = name;
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const url = `${protocol}//${location.host}`;
  ws = new WebSocket(url);

  ws.onopen = () => {
    connected = true;
    connecting = false;
    ws.send(JSON.stringify({ type: 'join', name }));
  };

  ws.onerror = () => {
    connecting = false;
    connected = false;
    joinBtn.disabled = false;
    nameInput.disabled = false;
    joinBtn.textContent = '加入战斗';
    alert('无法连接到服务器，请确认服务器是否在运行');
  };

  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    switch (msg.type) {
      case 'joined':
        myPlayerId = msg.playerId;
        if (msg.leaderboard) leaderboardData = msg.leaderboard;
        joinScreen.classList.add('hidden');
        gameScreen.classList.remove('hidden');
        updateLeaderboardUI();
        break;
      case 'gameState':
        // 保存前一帧
        if (gameState) prevGameState = gameState;
        else prevGameState = msg.data; // 初始化
        gameState = msg.data;
        // 初始化地图参数
        if (!MAP_W) {
          MAP_W = msg.data.mapWidth;
          MAP_H = msg.data.mapHeight;
          CELL_SIZE = Math.min(14, Math.floor(750 / MAP_W));
          canvas.width = MAP_W * CELL_SIZE;
          canvas.height = MAP_H * CELL_SIZE;
        }
        if (msg.leaderboard) leaderboardData = msg.leaderboard;
        // 用第一个 gameState 的 tick 校准本地时钟
        if (!baseRealTime) {
          baseRealTime = performance.now();
          baseTick = msg.data.tick || 0;
        }
        updateScoreboard();
        updateLeaderboardUI();
        checkGameOver();
        break;
      case 'leaderboard':
        leaderboardData = msg.data;
        leaderboardSortBy = msg.sortBy || 'totalScore';
        updateLeaderboardUI();
        break;
      case 'error':
        connecting = false;
        joinBtn.disabled = false;
        nameInput.disabled = false;
        joinBtn.textContent = '加入战斗';
        alert(msg.message);
        break;
    }
  };

  ws.onclose = () => {
    connecting = false;
    connected = false;
    if (returning) {
      returning = false;
      return;  // 主动返回，不做任何处理
    }
    if (gameState) {
      alert('与服务器断开连接');
    } else if (!joinBtn.disabled) {
      // 已经在 onerror 中处理过
    } else {
      joinBtn.disabled = false;
      nameInput.disabled = false;
      joinBtn.textContent = '加入战斗';
      alert('连接被关闭，请重试');
    }
    if (animFrameId) stopRenderLoop();
    location.reload();
  };
}

// ==================== 输入处理 ====================
document.addEventListener('keydown', (e) => {
  keys[e.key] = true;
  if (!connected || !myPlayerId) return;

  let dir = null;
  switch (e.key) {
    case 'ArrowUp': case 'w': case 'W': dir = { x: 0, y: -1 }; break;
    case 'ArrowDown': case 's': case 'S': dir = { x: 0, y: 1 }; break;
    case 'ArrowLeft': case 'a': case 'A': dir = { x: -1, y: 0 }; break;
    case 'ArrowRight': case 'd': case 'D': dir = { x: 1, y: 0 }; break;
  }
  if (dir) {
    e.preventDefault();
    ws.send(JSON.stringify({ type: 'direction', direction: dir }));
  }
  if (e.key === ' ' || e.code === 'Space') {
    e.preventDefault();
    ws.send(JSON.stringify({ type: 'boost', active: true }));
  }
});

document.addEventListener('keyup', (e) => {
  keys[e.key] = false;
  if (e.key === ' ' || e.code === 'Space') {
    if (ws && connected) ws.send(JSON.stringify({ type: 'boost', active: false }));
  }
});

// ==================== 触摸控制（移动端滑动改变方向） ====================
let touchStart = null;
const SWIPE_THRESHOLD = 20;  // 最小滑动距离（像素）

function sendDirection(dir) {
  if (!ws || !connected || !myPlayerId) return;
  ws.send(JSON.stringify({ type: 'direction', direction: dir }));
}

canvas.addEventListener('touchstart', (e) => {
  e.preventDefault();
  if (e.touches.length === 1) {
    touchStart = { x: e.touches[0].clientX, y: e.touches[0].clientY, time: Date.now() };
  }
}, { passive: false });

canvas.addEventListener('touchmove', (e) => {
  e.preventDefault();  // 阻止页面滚动/缩放
}, { passive: false });

canvas.addEventListener('touchend', (e) => {
  e.preventDefault();
  if (!touchStart) return;
  if (e.changedTouches.length === 0) { touchStart = null; return; }
  const t = e.changedTouches[0];
  const dx = t.clientX - touchStart.x;
  const dy = t.clientY - touchStart.y;
  touchStart = null;

  // 轻触不算滑动，不改变方向
  if (Math.abs(dx) < SWIPE_THRESHOLD && Math.abs(dy) < SWIPE_THRESHOLD) return;

  let dir;
  if (Math.abs(dx) > Math.abs(dy)) {
    dir = { x: dx > 0 ? 1 : -1, y: 0 };
  } else {
    dir = { x: 0, y: dy > 0 ? 1 : -1 };
  }
  sendDirection(dir);
}, { passive: false });

canvas.addEventListener('touchcancel', () => { touchStart = null; }, { passive: false });

// ==================== 加速按钮（移动端 + 桌面端均可） ====================
const boostBtn = document.getElementById('boostBtn');
function setBoost(active) {
  if (!ws || !connected) return;
  ws.send(JSON.stringify({ type: 'boost', active }));
  if (active) boostBtn.classList.add('active');
  else boostBtn.classList.remove('active');
}
// 触摸
boostBtn.addEventListener('touchstart', (e) => { e.preventDefault(); setBoost(true); }, { passive: false });
boostBtn.addEventListener('touchend', (e) => { e.preventDefault(); setBoost(false); }, { passive: false });
boostBtn.addEventListener('touchcancel', (e) => { e.preventDefault(); setBoost(false); }, { passive: false });
// 鼠标
boostBtn.addEventListener('mousedown', () => setBoost(true));
boostBtn.addEventListener('mouseup', () => setBoost(false));
boostBtn.addEventListener('mouseleave', () => setBoost(false));

// ==================== 排行榜标签页 ====================
tabBtns.forEach(btn => {
  btn.addEventListener('click', () => {
    tabBtns.forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    const sortBy = btn.dataset.sort;
    leaderboardSortBy = sortBy;
    if (sortBy === 'live') {
      updateLeaderboardUI();  // 直接刷新对局排名
    } else if (ws && connected) {
      ws.send(JSON.stringify({ type: 'getLeaderboard', sortBy }));
    }
  });
});

// ==================== 60fps 渲染循环（插值） ====================
let animFrameId = null;

function startRenderLoop() {
  function loop() {
    renderInterpolated();
    animFrameId = requestAnimationFrame(loop);
  }
  animFrameId = requestAnimationFrame(loop);
}

function stopRenderLoop() {
  if (animFrameId) cancelAnimationFrame(animFrameId);
}

// 插值渲染：用服务端 tick + 本地时钟计算插值因子，不依赖消息到达时机
function renderInterpolated() {
  if (!gameState || !MAP_W || !baseRealTime) return;

  const now = performance.now();
  // 将本地时间映射为浮点 tick 数
  const serverTickFloat = baseTick + (now - baseRealTime) / TICK_MS;

  const prevTick = prevGameState ? (prevGameState.tick || 0) : 0;
  const curTick = gameState.tick || 0;
  const tickSpan = curTick - prevTick || 1;

  // t: 在 prevGameState 和 gameState 之间的插值因子 (0~1)
  let t = (serverTickFloat - prevTick) / tickSpan;
  if (t < 0) t = 0;
  if (t > 1) t = 1;

  ctx.clearRect(0, 0, canvas.width, canvas.height);

  // 网格线（只画部分以提高性能）
  ctx.strokeStyle = '#1a1a35';
  ctx.lineWidth = 0.5;
  const step = 5;
  for (let x = 0; x <= MAP_W; x += step) {
    ctx.beginPath();
    ctx.moveTo(x * CELL_SIZE, 0);
    ctx.lineTo(x * CELL_SIZE, MAP_H * CELL_SIZE);
    ctx.stroke();
  }
  for (let y = 0; y <= MAP_H; y += step) {
    ctx.beginPath();
    ctx.moveTo(0, y * CELL_SIZE);
    ctx.lineTo(MAP_W * CELL_SIZE, y * CELL_SIZE);
    ctx.stroke();
  }

  // 食物
  const foods = gameState.foods || [];
  for (let i = 0; i < foods.length; i++) {
    const f = foods[i];
    const fx = f.x * CELL_SIZE + CELL_SIZE / 2;
    const fy = f.y * CELL_SIZE + CELL_SIZE / 2;
    ctx.font = `${CELL_SIZE - 2}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(FOOD_EMOJIS[i % FOOD_EMOJIS.length], fx, fy);
  }

  // 蛇 —— 插值绘制
  const prevPlayers = (prevGameState && prevGameState.players) || gameState.players;
  const curPlayers = gameState.players || {};

  // 分离死亡/存活
  const allIds = [...new Set([...Object.keys(prevPlayers), ...Object.keys(curPlayers)])];
  const deadIds = [];
  const aliveIds = [];
  for (const id of allIds) {
    const cur = curPlayers[id];
    if (cur && cur.alive) aliveIds.push(id);
    else deadIds.push(id);
  }

  // 先画死亡
  for (const id of deadIds) {
    const cur = curPlayers[id] || prevPlayers[id];
    if (cur) drawSnake(cur, true);
  }
  // 再画存活
  for (const id of aliveIds) {
    const prev = prevPlayers[id];
    const cur = curPlayers[id];
    if (!cur) continue;
    if (prev && prev.alive && prev.body && prev.body.length > 0) {
      drawSnakeInterpolated(prev, cur, t, false);
    } else {
      drawSnake(cur, false);
    }
  }
}

// 插值绘制蛇（身体段段平滑过渡）
function drawSnakeInterpolated(prev, cur, t, isDead) {
  const prevBody = prev.body || [];
  const curBody = cur.body || [];
  if (curBody.length === 0) return;
  const color = cur.color;
  const alpha = isDead ? 0.3 : 1;

  // 按索引对齐插值：以 curBody 长度为准
  for (let i = curBody.length - 1; i >= 0; i--) {
    const curSeg = curBody[i];
    let px = curSeg.x;
    let py = curSeg.y;

    // 查找 prevBody 中对应段
    if (prevBody.length > 0 && t < 1) {
      const pi = Math.min(i, prevBody.length - 1);
      const prevSeg = prevBody[pi];
      // 如果相邻位置跳跃太大（如吃到食物），直接使用最新位置
      const dx = Math.abs(curSeg.x - prevSeg.x);
      const dy = Math.abs(curSeg.y - prevSeg.y);
      if (dx <= 1 && dy <= 1) {
        px = prevSeg.x + (curSeg.x - prevSeg.x) * t;
        py = prevSeg.y + (curSeg.y - prevSeg.y) * t;
      }
    }

    const x = px * CELL_SIZE;
    const y = py * CELL_SIZE;

    if (i === 0) {
      // 头部
      ctx.globalAlpha = alpha;
      ctx.fillStyle = color;
      roundRect(x + 1, y + 1, CELL_SIZE - 2, CELL_SIZE - 2, 6);
      ctx.fillStyle = '#fff';
      ctx.beginPath();
      ctx.arc(x + CELL_SIZE * 0.35, y + CELL_SIZE * 0.35, 2.5, 0, Math.PI * 2);
      ctx.arc(x + CELL_SIZE * 0.65, y + CELL_SIZE * 0.35, 2.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#111';
      ctx.beginPath();
      ctx.arc(x + CELL_SIZE * 0.35, y + CELL_SIZE * 0.35, 1.2, 0, Math.PI * 2);
      ctx.arc(x + CELL_SIZE * 0.65, y + CELL_SIZE * 0.35, 1.2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.globalAlpha = alpha;
      const shade = 1 - (i / curBody.length) * 0.5;
      ctx.fillStyle = adjustBrightness(color, shade);
      roundRect(x + 2, y + 2, CELL_SIZE - 4, CELL_SIZE - 4, 4);
    }
    ctx.globalAlpha = 1;
  }

  // 名字标签
  if (curBody.length > 0) {
    const head = curBody[0];
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 10px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(cur.name, head.x * CELL_SIZE + CELL_SIZE / 2, head.y * CELL_SIZE - 4);
  }
}

function drawSnake(player, isDead) {
  const body = player.body || [];
  if (body.length === 0) return;
  const color = player.color;
  const alpha = isDead ? 0.3 : 1;

  for (let i = body.length - 1; i >= 0; i--) {
    const seg = body[i];
    const x = seg.x * CELL_SIZE;
    const y = seg.y * CELL_SIZE;

    if (i === 0) {
      ctx.globalAlpha = alpha;
      ctx.fillStyle = color;
      roundRect(x + 1, y + 1, CELL_SIZE - 2, CELL_SIZE - 2, 6);
      ctx.fillStyle = '#fff';
      ctx.beginPath();
      ctx.arc(x + CELL_SIZE * 0.35, y + CELL_SIZE * 0.35, 2.5, 0, Math.PI * 2);
      ctx.arc(x + CELL_SIZE * 0.65, y + CELL_SIZE * 0.35, 2.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#111';
      ctx.beginPath();
      ctx.arc(x + CELL_SIZE * 0.35, y + CELL_SIZE * 0.35, 1.2, 0, Math.PI * 2);
      ctx.arc(x + CELL_SIZE * 0.65, y + CELL_SIZE * 0.35, 1.2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.globalAlpha = alpha;
      const shade = 1 - (i / body.length) * 0.5;
      ctx.fillStyle = adjustBrightness(color, shade);
      roundRect(x + 2, y + 2, CELL_SIZE - 4, CELL_SIZE - 4, 4);
    }
    ctx.globalAlpha = 1;
  }

  if (body.length > 0) {
    const head = body[0];
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 10px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(player.name, head.x * CELL_SIZE + CELL_SIZE / 2, head.y * CELL_SIZE - 4);
  }
}

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
  ctx.fill();
}

function adjustBrightness(hex, factor) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const nr = Math.min(255, Math.round(r * factor));
  const ng = Math.min(255, Math.round(g * factor));
  const nb = Math.min(255, Math.round(b * factor));
  return `rgb(${nr},${ng},${nb})`;
}

// ==================== 计分板 ====================
function updateScoreboard() {
  if (!gameState) return;
  const players = Object.values(gameState.players || {});
  players.sort((a, b) => (b.score + b.kills * 50) - (a.score + a.kills * 50));

  scoreList.innerHTML = players.map((p) => {
    const isMe = p.id === myPlayerId;
    const totalScore = p.score + p.kills * 50;
    let cls = 'scoreItem';
    if (!p.alive) cls += ' dead';
    if (isMe) cls += ' you';
    return `
      <div class="${cls}" style="${isMe ? 'border: 1px solid ' + p.color : ''}">
        <span class="dot" style="background:${p.color}"></span>
        <span>${isMe ? '⭐' : ''} ${escapeHtml(p.name)}</span>
        <span style="color:#aaa">${totalScore}分</span>
        ${p.kills > 0 ? `<span style="color:#f44336">⚔${p.kills}</span>` : ''}
      </div>
    `;
  }).join('');
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

// ==================== 排行榜 ====================
function updateLeaderboardUI() {
  // === 模式1：对局实时排名 ===
  if (leaderboardSortBy === 'live') {
    if (!gameState || !gameState.players) return;
    const players = Object.values(gameState.players);
    // 按总分排序（分数 + 击杀奖励）
    players.sort((a, b) => (b.score + b.kills * 50) - (a.score + a.kills * 50));

    lbBody.innerHTML = players.map((p, i) => {
      const isMe = p.id === myPlayerId;
      const totalScore = p.score + p.kills * 50;
      let cls = 'lbRow';
      if (isMe) cls += ' lbMe';
      if (i < 3) cls += ` lbTop${i + 1}`;
      const rankIcon = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : (i + 1);
      return `
        <div class="${cls}">
          <span class="lbRank">${rankIcon}</span>
          <span class="lbDot" style="background:${p.color}"></span>
          <span class="lbName">${isMe ? '⭐' : ''} ${escapeHtml(p.name)}</span>
          ${!p.alive ? '<span class="lbDead">💀</span>' : ''}
          <span class="lbVal">${totalScore}分</span>
          ${p.kills > 0 ? `<span class="lbKills">⚔${p.kills}</span>` : ''}
        </div>
      `;
    }).join('') || '<div class="lbEmpty">暂无玩家</div>';

    // 我的信息
    const me = gameState.players[myPlayerId];
    if (me) {
      const myTotal = me.score + me.kills * 50;
      const myRank = players.findIndex(p => p.id === myPlayerId) + 1;
      lbMe.innerHTML = `
        <span>🏅 当前排名: <strong>第 ${myRank}/${players.length} 名</strong></span>
        <span>|</span>
        <span>🎯 得分: <strong>${myTotal}分</strong></span>
        <span>|</span>
        <span>⚔ 击杀: <strong>${me.kills}</strong></span>
        <span>|</span>
        <span>${me.alive ? '🟢 存活' : '💀 阵亡'}</span>
      `;
    }
    return;
  }

  // === 模式2：历史排行榜 ===
  if (!leaderboardData || leaderboardData.length === 0) return;

  const sorted = [...leaderboardData];
  if (leaderboardSortBy === 'highScore') sorted.sort((a, b) => b.highScore - a.highScore);
  else if (leaderboardSortBy === 'kills') sorted.sort((a, b) => b.kills - a.kills);
  else if (leaderboardSortBy === 'games') sorted.sort((a, b) => b.games - a.games);
  else sorted.sort((a, b) => b.totalScore - a.totalScore);

  const myIdx = sorted.findIndex(p => p.name === myPlayerName);
  if (myIdx >= 0) {
    myStats = sorted[myIdx];
    leaderboardMyRank[leaderboardSortBy] = myIdx + 1;
  }

  lbBody.innerHTML = sorted.slice(0, 20).map((p, i) => {
    const isMe = p.name === myPlayerName;
    let cls = 'lbRow';
    if (isMe) cls += ' lbMe';
    if (i < 3) cls += ` lbTop${i + 1}`;
    const rankIcon = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : (i + 1);
    let sortVal;
    switch (leaderboardSortBy) {
      case 'highScore': sortVal = p.highScore + '分'; break;
      case 'kills': sortVal = '击杀 ' + p.kills; break;
      case 'games': sortVal = p.games + '场'; break;
      default: sortVal = p.totalScore + '分';
    }
    return `
      <div class="${cls}">
        <span class="lbRank">${rankIcon}</span>
        <span class="lbName">${escapeHtml(p.name)}</span>
        <span class="lbVal">${sortVal}</span>
      </div>
    `;
  }).join('');

  if (myIdx >= 0) {
    const mk = leaderboardMyRank;
    const bestRank = Math.min(
      mk.totalScore || 999, mk.highScore || 999, mk.kills || 999
    );
    lbMe.innerHTML = `
      <span>🏅 当前排名: <strong>第 ${mk[leaderboardSortBy] || '-'} 名</strong></span>
      <span>|</span>
      <span>📊 最佳排名: <strong>第 ${bestRank === 999 ? '-' : bestRank} 名</strong></span>
      <span>|</span>
      <span>🏆 最高分: <strong>${myStats.highScore || 0}</strong></span>
    `;
  }
}

// ==================== 游戏结束检测 ====================
let lastKnownScore = 0;   // 记录最后一次已知分数，用于房间重置时显示
let lastKnownKills = 0;

function checkGameOver() {
  if (!gameState || !myPlayerId || gameOverTriggered) return;
  const me = gameState.players[myPlayerId];
  const players = Object.values(gameState.players);

  // 更新最后已知分数
  if (me) {
    lastKnownScore = me.score;
    lastKnownKills = me.kills;
  }

  const totalScore = (me ? me.score : lastKnownScore) + (me ? me.kills : lastKnownKills) * 50;

  if (me && !me.alive) {
    // 情况1：玩家本人还在状态中，但已死亡 → 弹出淘汰提示
    gameOverTriggered = true;
    deathScore.textContent = `你的得分: ${totalScore} 分`;
    const rank = players.filter(p => (p.score + p.kills * 50) > totalScore).length + 1;
    deathRank.textContent = `排名: 第 ${rank} 名`;
    deathOverlay.classList.remove('hidden');
    stopRenderLoop();
    startRespawnCountdown();
  } else if (!me && prevGameState && prevGameState.players && prevGameState.players[myPlayerId]) {
    // 情况2：玩家之前在状态中，但现在消失了 → 说明房间因全员死亡重置了
    // 此时也应弹出淘汰提示，避免画面"卡死"
    const prevMe = prevGameState.players[myPlayerId];
    if (prevMe && prevMe.alive) {
      gameOverTriggered = true;
      deathScore.textContent = `你的得分: ${totalScore} 分`;
      const rank = players.filter(p => (p.score + p.kills * 50) > totalScore).length + 1;
      deathRank.textContent = `排名: 第 ${rank} 名`;
      deathOverlay.classList.remove('hidden');
      stopRenderLoop();
      startRespawnCountdown();
    }
  }
  // 注意：不再因为"只剩自己存活"就立即结束游戏。
  // 这样击败其他玩家后仍可继续吃食物、等新玩家加入，直到自己被淘汰为止。
}

// ==================== 死亡复活倒计时 ====================
const RESPAWN_DELAY = 3;  // 死亡后等待秒数
let respawnTimer = null;
let respawnSecondsLeft = 0;

function startRespawnCountdown() {
  respawnSecondsLeft = RESPAWN_DELAY;
  continueBtn.disabled = true;
  continueBtn.textContent = `继续游戏 (${respawnSecondsLeft}s)`;
  respawnCountdown.textContent = `${respawnSecondsLeft} 秒后可复活...`;

  respawnTimer = setInterval(() => {
    respawnSecondsLeft--;
    if (respawnSecondsLeft <= 0) {
      clearInterval(respawnTimer);
      respawnTimer = null;
      continueBtn.disabled = false;
      continueBtn.textContent = '继续游戏';
      respawnCountdown.textContent = '可以复活了！';
    } else {
      continueBtn.textContent = `继续游戏 (${respawnSecondsLeft}s)`;
      respawnCountdown.textContent = `${respawnSecondsLeft} 秒后可复活...`;
    }
  }, 1000);
}

function clearRespawnCountdown() {
  if (respawnTimer) {
    clearInterval(respawnTimer);
    respawnTimer = null;
  }
  respawnCountdown.textContent = '';
  continueBtn.disabled = false;
  continueBtn.textContent = '继续游戏';
}

// ==================== 重新开始（在当前对局中重生） ====================
function continueGame() {
  if (continueBtn.disabled) return;  // 倒计时未结束，不允许复活
  clearRespawnCountdown();
  gameOverTriggered = false;
  lastKnownScore = 0;
  lastKnownKills = 0;
  prevGameState = null;
  baseRealTime = 0;   // 重置时钟基准
  baseTick = 0;
  deathOverlay.classList.add('hidden');
  if (ws && connected) {
    ws.send(JSON.stringify({ type: 'rejoin' }));
  }
  startRenderLoop();
}

// ==================== 返回大厅 ====================
function returnToLobby() {
  clearRespawnCountdown();
  returning = true;
  gameOverTriggered = false;
  connected = false;
  prevGameState = null;
  baseRealTime = 0;
  baseTick = 0;
  gameState = null;
  MAP_W = 0;
  myPlayerId = null;
  deathOverlay.classList.add('hidden');
  gameScreen.classList.add('hidden');
  joinScreen.classList.remove('hidden');
  joinBtn.disabled = false;
  nameInput.disabled = false;
  joinBtn.textContent = '加入战斗';
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (ws) { ws.close(); ws = null; }
}

// ==================== 加入游戏 ====================
function joinGame() {
  if (connecting || connected) return;
  const name = nameInput.value.trim() || 'Player';
  connect(name);
  startRenderLoop();
}

// ==================== 按钮事件 ====================
joinBtn.addEventListener('click', () => joinGame());

nameInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    e.stopPropagation();
    joinGame();
  }
});

continueBtn.addEventListener('click', () => continueGame());
returnBtn.addEventListener('click', () => returnToLobby());

restartWinBtn.addEventListener('click', () => location.reload());

// 初始聚焦输入框
nameInput.focus();
