'use strict';
/*
 * 云上道观 · 多人版在场同步服务器
 * 只做状态中继：不存数据库，全部状态只放内存，进程重启即清空。
 * 协议见 README.md。
 */
const http = require('http');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;

/** 在线玩家：id -> { id, name, look, scene, x, y, pose, room, ws } */
const players = new Map();
let nextId = 1;

const trunc = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

function publicView(p) {
  return {
    id: p.id,
    name: p.name,
    look: p.look,
    scene: p.scene,
    x: p.x,
    y: p.y,
    pose: p.pose,
    room: p.room || null,
  };
}

function send(ws, obj) {
  if (ws && ws.readyState === ws.OPEN) {
    try { ws.send(JSON.stringify(obj)); } catch (_) { /* 连接已坏，忽略 */ }
  }
}

/** 广播给除 excludeId 外的所有人 */
function broadcast(obj, excludeId) {
  for (const p of players.values()) {
    if (p.id !== excludeId) send(p.ws, obj);
  }
}

/** 广播给同一 room 的其他人 */
function broadcastRoom(room, obj, excludeId) {
  if (!room) return;
  for (const p of players.values()) {
    if (p.id !== excludeId && p.room === room) send(p.ws, obj);
  }
}

/* ---------- HTTP：根路径健康检查 ---------- */
const httpServer = http.createServer((req, res) => {
  if (req.method === 'GET' && (req.url === '/' || req.url === '')) {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(`云上道观多人服务器运行中 · 在线 ${players.size} 人\n`);
  } else {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('not found\n');
  }
});

/* ---------- WebSocket ---------- */
const wss = new WebSocketServer({ server: httpServer });

wss.on('connection', (ws) => {
  const id = 'p' + nextId++ + Math.random().toString(36).slice(2, 6);
  let me = null; // join 之后才有玩家记录

  // 保活：30 秒 ping 一次，没回 pong 就断开
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  // 限流：每连接每秒最多约 20 条消息，超了丢弃
  let windowStart = Date.now();
  let windowCount = 0;
  function rateOk() {
    const now = Date.now();
    if (now - windowStart >= 1000) { windowStart = now; windowCount = 0; }
    windowCount += 1;
    return windowCount <= 20;
  }

  ws.on('message', (raw) => {
    if (!rateOk()) return;
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch (_) { return; }
    if (!msg || typeof msg.type !== 'string') return;

    switch (msg.type) {
      case 'join': {
        if (me) return; // 重复 join 忽略
        me = {
          id,
          ws,
          name: trunc(msg.name, 12) || '无名客',
          look: {
            gender: trunc(msg.look && msg.look.gender, 8),
            robe: trunc(msg.look && msg.look.robe, 16),
          },
          scene: trunc(msg.scene, 24) || 'court',
          x: isNum(msg.x) ? msg.x : 50,
          y: isNum(msg.y) ? msg.y : 80,
          pose: 'stand',
          room: trunc(msg.room, 24) || null,
        };
        players.set(id, me);
        // 把当前全部在线者名单（含自己）发给新来者
        send(ws, { type: 'peers', list: [...players.values()].map(publicView) });
        // 广播新玩家加入
        broadcast({ type: 'peer-join', ...publicView(me) }, id);
        break;
      }

      case 'state': {
        if (!me) return;
        if (typeof msg.scene === 'string') me.scene = trunc(msg.scene, 24);
        if (isNum(msg.x)) me.x = msg.x;
        if (isNum(msg.y)) me.y = msg.y;
        if (['stand', 'walk', 'sit', 'taiji'].includes(msg.pose)) me.pose = msg.pose;
        if (typeof msg.room === 'string') me.room = trunc(msg.room, 24) || null;
        broadcast({ type: 'peer-state', ...publicView(me) }, id);
        break;
      }

      case 'chat': {
        if (!me) return;
        const room = trunc(msg.room, 24) || me.room;
        const text = trunc(msg.text, 200);
        if (!room || !text) return;
        me.room = room;
        broadcastRoom(room, { type: 'peer-chat', id, name: me.name, room, text }, id);
        break;
      }

      case 'knock': {
        if (!me) return;
        const room = trunc(msg.room, 24);
        if (!room) return;
        broadcastRoom(room, { type: 'peer-knock', fromId: id, fromName: me.name, room }, id);
        break;
      }

      case 'knock-reply': {
        if (!me) return;
        const target = players.get(trunc(msg.toId, 32));
        if (!target) return;
        send(target.ws, { type: 'peer-knock-reply', fromId: id, fromName: me.name, open: !!msg.open });
        break;
      }

      default:
        break; // 未知类型丢弃
    }
  });

  function onGone() {
    if (me && players.has(id)) {
      players.delete(id);
      broadcast({ type: 'peer-leave', id }, id);
    }
    me = null;
  }
  ws.on('close', onGone);
  ws.on('error', onGone);
});

// 保活定时器
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) { try { ws.terminate(); } catch (_) {} continue; }
    ws.isAlive = false;
    try { ws.ping(); } catch (_) {}
  }
}, 30000);
wss.on('close', () => clearInterval(heartbeat));

httpServer.listen(PORT, () => {
  console.log(`[yunshang-server] listening on :${PORT}`);
});
