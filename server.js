const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

// ==================== 配置 ====================
const PORT = process.env.PORT || 8080;
const TICK_RATE = 15;                        // 每秒游戏逻辑更新次数（提高流畅度）
const MAP_WIDTH = 80;                        // 地图宽度（格子数）
const MAP_HEIGHT = 60;                       // 地图高度（格子数）
const MAX_PLAYERS = 6;                       // 每局最大玩家数
const FOOD_COUNT = 55;                       // 地图上同时存在的食物数量
const INITIAL_SPEED = 150;                   // 初始移动间隔(ms)
const BOOST_SPEED = 60;                      // 加速移动间隔(ms)
const BOOST_COST = 1;                        // 每次加速消耗的长度

// ==================== 工具函数 ====================
function randomInt(min, max) {
  return Math.floor(Math.random() * (max - min)) + min;
}

function randomPos() {
  return { x: randomInt(1, MAP_WIDTH - 1), y: randomInt(1, MAP_HEIGHT - 1) };
}

function posEqual(a, b) {
  return a.x === b.x && a.y === b.y;
}

function posInList(pos, list) {
  return list.some(p => posEqual(p, pos));
}

// ==================== MIME 类型 ====================
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

// ==================== HTTP 静态文件服务 ====================
const server = http.createServer((req, res) => {
  let filePath = path.join(__dirname, 'public', req.url === '/' ? 'index.html' : req.url);
  const ext = path.extname(filePath);

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('404 Not Found');
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
});

// ==================== WebSocket ====================
const wss = new WebSocketServer({ server });

// ==================== 游戏状态 ====================
const COLORS = [
  '#4CAF50', '#2196F3', '#FF5722', '#FFEB3B',
  '#9C27B0', '#00BCD4', '#FF9800', '#E91E63',
];

let rooms = {};   // roomId -> room

// ==================== 排行榜（全局持久化） ====================
let globalLeaderboard = {};  // playerName -> { name, totalScore, highScore, games, kills }

function updateLeaderboard(name, score, kills) {
  if (!globalLeaderboard[name]) {
    globalLeaderboard[name] = { name, totalScore: 0, highScore: 0, games: 0, kills: 0 };
  }
  const entry = globalLeaderboard[name];
  entry.totalScore += score;
  entry.games += 1;
  entry.kills += (kills || 0);
  if (score > entry.highScore) entry.highScore = score;
}

function getLeaderboard(sortBy) {
  const entries = Object.values(globalLeaderboard);
  if (sortBy === 'highScore') {
    entries.sort((a, b) => b.highScore - a.highScore);
  } else if (sortBy === 'kills') {
    entries.sort((a, b) => b.kills - a.kills);
  } else if (sortBy === 'games') {
    entries.sort((a, b) => b.games - a.games);
  } else {
    // 默认 totalScore
    entries.sort((a, b) => b.totalScore - a.totalScore);
  }
  return entries.slice(0, 50); // 最多 50 条
}

// ==================== 玩家类 ====================
class Snake {
  constructor(id, name, color) {
    this.id = id;
    this.name = name;
    this.color = color;
    this.alive = true;
    this.score = 0;
    this.kills = 0;
    this.direction = { x: 1, y: 0 };
    this.nextDirection = { x: 1, y: 0 };
    this.boosting = false;
    this.speed = INITIAL_SPEED;
    this.lastMove = 0;

    // 初始身体（3节，水平排列）
    const start = randomPos();
    this.body = [
      { x: start.x, y: start.y },
      { x: start.x - 1, y: start.y },
      { x: start.x - 2, y: start.y },
    ];
  }

  reset() {
    this.alive = true;
    this.score = 0;
    this.kills = 0;
    this.direction = { x: 1, y: 0 };
    this.nextDirection = { x: 1, y: 0 };
    this.boosting = false;
    this.speed = INITIAL_SPEED;
    this.lastMove = 0;
    const start = randomPos();
    this.body = [
      { x: start.x, y: start.y },
      { x: start.x - 1, y: start.y },
      { x: start.x - 2, y: start.y },
    ];
  }
}

// ==================== 房间类 ====================
class Room {
  constructor(id) {
    this.id = id;
    this.players = new Map();  // ws -> Snake
    this.foods = [];
    this.status = 'waiting';   // waiting / playing / finished
    this.tickTimer = null;
    this.tickCount = 0;        // tick 计数器，用于附加时间戳
    this.spawnFoods();
  }

  get playerCount() {
    return this.players.size;
  }

  get aliveCount() {
    let count = 0;
    for (const p of this.players.values()) { if (p.alive) count++; }
    return count;
  }

  spawnFoods() {
    while (this.foods.length < FOOD_COUNT) {
      const pos = randomPos();
      let blocked = false;
      for (const snake of this.players.values()) {
        if (posInList(pos, snake.body)) {
          blocked = true;
          break;
        }
      }
      if (!blocked && !posInList(pos, this.foods)) {
        this.foods.push(pos);
      }
    }
  }

  addPlayer(ws, name) {
    if (this.playerCount >= MAX_PLAYERS) return false;
    const color = COLORS[this.playerCount % COLORS.length];
    this.players.set(ws, new Snake(ws._snakeId || `p${this.playerCount}`, name, color));
    return true;
  }

  removePlayer(ws) {
    this.players.delete(ws);
  }

  getState() {
    const playersObj = {};
    for (const snake of this.players.values()) {
      playersObj[snake.id] = {
        id: snake.id, name: snake.name, color: snake.color,
        alive: snake.alive, score: snake.score, kills: snake.kills,
        body: snake.body, boosting: snake.boosting,
      };
    }
    return {
      id: this.id,
      status: this.status,
      players: playersObj,
      foods: this.foods,
      mapWidth: MAP_WIDTH,
      mapHeight: MAP_HEIGHT,
      tick: this.tickCount,
    };
  }

  start() {
    this.status = 'playing';
    this.lastTick = Date.now();
    this.tickTimer = setInterval(() => this.tick(), 1000 / TICK_RATE);
  }

  tick() {
    if (this.status !== 'playing') return;

    const now = Date.now();
    const dt = now - (this.lastTick || now);
    this.lastTick = now;
    this.tickCount++;

    // 更新每条蛇
    for (const [ws, snake] of this.players) {
      if (!snake.alive) continue;

      // 应用方向（防反向）
      const nd = snake.nextDirection;
      if (!(nd.x === -snake.direction.x && nd.y === -snake.direction.y)) {
        snake.direction = { ...nd };
      }

      // 计算速度
      const interval = snake.boosting ? BOOST_SPEED : INITIAL_SPEED;
      snake.lastMove += dt;
      if (snake.lastMove < interval) continue;

      // 加速消耗
      if (snake.boosting && snake.body.length > 3) {
        snake.body.pop();
        if (snake.body.length <= 3) snake.boosting = false;
      }

      snake.lastMove = 0;

      // 计算新头部
      const head = snake.body[0];
      const newHead = { x: head.x + snake.direction.x, y: head.y + snake.direction.y };

      // 撞墙检测
      if (newHead.x < 0 || newHead.x >= MAP_WIDTH || newHead.y < 0 || newHead.y >= MAP_HEIGHT) {
        this.killSnake(snake);
        continue;
      }

      // 自撞检测
      if (posInList(newHead, snake.body.slice(0, -1))) {
        this.killSnake(snake);
        continue;
      }

      // 与其他蛇碰撞检测
      let died = false;
      for (const [otherWs, other] of this.players) {
        if (otherWs === ws) continue;
        if (!other.alive) continue;
        if (posInList(newHead, other.body)) {
          // 头碰头检测
          if (posEqual(newHead, other.body[0])) {
            if (snake.body.length > other.body.length) {
              this.killSnake(other);
              snake.kills++;
            } else if (snake.body.length < other.body.length) {
              this.killSnake(snake);
              other.kills++;
              died = true;
            } else {
              this.killSnake(snake);
              this.killSnake(other);
              died = true;
            }
          } else {
            this.killSnake(snake);
            died = true;
          }
          break;
        }
      }
      if (died) continue;

      // 移动蛇
      snake.body.unshift(newHead);

      // 吃食物检测
      const foodIdx = this.foods.findIndex(f => posEqual(f, newHead));
      if (foodIdx !== -1) {
        this.foods.splice(foodIdx, 1);
        snake.score += 10;
      } else {
        snake.body.pop();
      }

      // 补充食物
      if (this.foods.length < FOOD_COUNT) this.spawnFoods();
    }

    // 检查胜负 —— 所有玩家死亡时结束并更新排行榜
    if (this.aliveCount === 0 && this.playerCount >= 1 && this.status === 'playing') {
      this.status = 'finished';
      clearInterval(this.tickTimer);
      // 更新排行榜
      for (const snake of this.players.values()) {
        const totalScore = snake.score + snake.kills * 50;
        updateLeaderboard(snake.name, totalScore, snake.kills);
      }
      // 5秒后无人复活则重置房间
      this._resetTimer = setTimeout(() => this.reset(), 5000);
    }

    // 广播状态
    this.broadcast();
  }

  killSnake(snake) {
    if (!snake.alive) return;
    snake.alive = false;
    // 死亡蛇的身体变成食物
    for (let i = 0; i < snake.body.length; i += 2) {
      if (this.foods.length < FOOD_COUNT * 2) {
        this.foods.push({ ...snake.body[i] });
      }
    }
    // 更新排行榜（单个死亡也记录）
    const totalScore = snake.score + snake.kills * 50;
    updateLeaderboard(snake.name, totalScore, snake.kills);
  }

  reset() {
    while (this.players.size > 0) {
      const ws = this.players.keys().next().value;
      this.players.delete(ws);
    }
    this.foods = [];
    this.tickCount = 0;
    this.status = 'waiting';
    this.spawnFoods();
    this.broadcast();
  }

  broadcast() {
    const state = JSON.stringify({
      type: 'gameState',
      data: this.getState(),
      leaderboard: getLeaderboard('totalScore'),
    });
    for (const ws of this.players.keys()) {
      if (ws.readyState === ws.OPEN) {
        ws.send(state);
      }
    }
  }

  cleanupDead() {
    for (const ws of this.players.keys()) {
      if (ws.readyState !== ws.OPEN) {
        this.players.delete(ws);
      }
    }
  }
}

// ==================== 房间管理 ====================
let defaultRoom = new Room('default');

function getOrCreateRoom(roomId) {
  if (!roomId || roomId === 'default') return defaultRoom;
  if (!rooms[roomId]) rooms[roomId] = new Room(roomId);
  return rooms[roomId];
}

// 定期清理空房间
setInterval(() => {
  for (const id of Object.keys(rooms)) {
    if (rooms[id].playerCount === 0) {
      clearInterval(rooms[id].tickTimer);
      delete rooms[id];
    }
  }
}, 60000);

// ==================== WebSocket 连接处理 ====================
let playerIdCounter = 0;

wss.on('connection', (ws) => {
  const playerId = `p${++playerIdCounter}`;
  ws._snakeId = playerId;

  let currentRoom = null;
  let joined = false;

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch (e) { return; }

    switch (msg.type) {
      case 'join': {
        const name = (msg.name || 'Player').substring(0, 10);
        const roomId = msg.roomId || 'default';
        currentRoom = getOrCreateRoom(roomId);

        // 检查昵称是否重复
        for (const snake of currentRoom.players.values()) {
          if (snake.name === name) {
            ws.send(JSON.stringify({ type: 'error', message: '该昵称已被使用，请换一个' }));
            return;
          }
        }

        if (!currentRoom.addPlayer(ws, name)) {
          ws.send(JSON.stringify({ type: 'error', message: '房间已满' }));
          return;
        }
        joined = true;

        // 发送加入确认
        ws.send(JSON.stringify({
          type: 'joined',
          playerId,
          roomId: currentRoom.id,
          leaderboard: getLeaderboard('totalScore'),
        }));

        // 广播房间状态
        currentRoom.broadcast();

        // 有玩家加入且正在等待，自动开始
        if (currentRoom.playerCount >= 1 && currentRoom.status === 'waiting') {
          currentRoom.start();
        }
        break;
      }

      case 'direction': {
        if (!joined || !currentRoom) return;
        const snake = currentRoom.players.get(ws);
        if (!snake || !snake.alive) return;

        const dir = msg.direction;
        if (dir && typeof dir.x === 'number' && typeof dir.y === 'number') {
          if (dir.x === 0 && dir.y === 0) return;
          if (dir.x !== 0 && dir.y !== 0) return;
          const mag = Math.abs(dir.x) + Math.abs(dir.y);
          if (mag !== 1) return;
          // 防止反向：新方向不能与即将执行的方向相反
          // 用 nextDirection 而非 direction，防止快速连按导致反向通过检查
          if (dir.x === -snake.nextDirection.x && dir.y === -snake.nextDirection.y) return;
          // 防止快速按键导致蛇头撞向脖子：
          // 计算新头部位置，检查是否与脖子（body[1]）重叠
          if (snake.body.length >= 2) {
            const neck = snake.body[1];
            const head = snake.body[0];
            if (head.x + dir.x === neck.x && head.y + dir.y === neck.y) return;
          }
          snake.nextDirection = { x: dir.x, y: dir.y };
        }
        break;
      }

      case 'boost': {
        if (!joined || !currentRoom) return;
        const snake = currentRoom.players.get(ws);
        if (!snake || !snake.alive) return;
        snake.boosting = !!msg.active;
        break;
      }

      case 'rejoin': {
        if (!joined || !currentRoom) return;
        let snake = currentRoom.players.get(ws);
        if (!snake) return;
        snake.reset();
        // 如果房间因全员死亡已停止，重新启动
        if (currentRoom.status === 'finished') {
          currentRoom.status = 'playing';
          if (currentRoom._resetTimer) {
            clearTimeout(currentRoom._resetTimer);
            currentRoom._resetTimer = null;
          }
          currentRoom.tickTimer = setInterval(() => currentRoom.tick(), 1000 / TICK_RATE);
        }
        currentRoom.broadcast();
        break;
      }

      case 'getLeaderboard': {
        const sortBy = msg.sortBy || 'totalScore';
        ws.send(JSON.stringify({
          type: 'leaderboard',
          data: getLeaderboard(sortBy),
          sortBy,
        }));
        break;
      }
    }
  });

  ws.on('close', () => {
    if (currentRoom && joined) {
      currentRoom.removePlayer(ws);
      currentRoom.broadcast();
    }
  });

  ws.on('error', () => {});
});

// ==================== 启动服务器 ====================
server.listen(PORT, () => {
  console.log(`🐍 贪吃蛇对战服务器已启动: http://0.0.0.0:${PORT}`);
  console.log(`   - 地图: ${MAP_WIDTH}x${MAP_HEIGHT} (${MAP_WIDTH * MAP_HEIGHT} 格)`);
  console.log(`   - 最大玩家: ${MAX_PLAYERS}`);
  console.log(`   - Tick Rate: ${TICK_RATE}/s`);
  console.log(`   - 排行榜 & 插值渲染已启用`);
});
