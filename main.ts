// 云上道观 · 多人版在场同步服务器（Deno 版）
// 与 server.js（Node 版）协议完全一致，只做状态中继：
// 不存数据库，全部状态只放内存，进程重启即清空。协议见 README.md。
// 运行：deno run --allow-net --allow-env main.ts

/** 玩家对外视图（与 Node 版 publicView 一致） */
interface PublicView {
  id: string;
  name: string;
  look: { gender: string; robe: string };
  scene: string;
  x: number;
  y: number;
  pose: string;
  room: string | null;
}

interface Player extends PublicView {
  ws: WebSocket;
  lastSeen: number; // 最近一次收到该连接消息的时间（保活用）
}

/** 在线玩家：id -> Player */
const players = new Map<string, Player>();
let nextId = 1;

const trunc = (v: unknown, n: number): string =>
  typeof v === "string" ? v.slice(0, n) : "";
const isNum = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);

function publicView(p: Player): PublicView {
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

function send(ws: WebSocket | null | undefined, obj: unknown): void {
  if (ws && ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(JSON.stringify(obj));
    } catch (_) {
      /* 连接已坏，忽略 */
    }
  }
}

/** 广播给除 excludeId 外的所有人 */
function broadcast(obj: unknown, excludeId: string): void {
  for (const p of players.values()) {
    if (p.id !== excludeId) send(p.ws, obj);
  }
}

/** 广播给同一 room 的其他人 */
function broadcastRoom(
  room: string | null,
  obj: unknown,
  excludeId: string,
): void {
  if (!room) return;
  for (const p of players.values()) {
    if (p.id !== excludeId && p.room === room) send(p.ws, obj);
  }
}

function handleSocket(ws: WebSocket): void {
  const id = "p" + nextId++ + Math.random().toString(36).slice(2, 6);
  let me: Player | null = null; // join 之后才有玩家记录
  let gone = false;

  // 保活（等价处理）：Deno 的 WebSocket API 不暴露协议层 ping/pong，
  // 改为记录最近活动时间，由下方 30 秒定时器清掉 60 秒无任何消息的死连接。
  let lastSeen = Date.now();

  // 限流：每连接每秒最多约 20 条消息，超了丢弃（与 Node 版一致）
  let windowStart = Date.now();
  let windowCount = 0;
  function rateOk(): boolean {
    const now = Date.now();
    if (now - windowStart >= 1000) {
      windowStart = now;
      windowCount = 0;
    }
    windowCount += 1;
    return windowCount <= 20;
  }

  ws.addEventListener("message", (ev: MessageEvent) => {
    lastSeen = Date.now();
    if (me) me.lastSeen = lastSeen;
    if (!rateOk()) return;

    // Node 版收到的是文本帧；这里兼容 string 与二进制帧
    let raw: string;
    if (typeof ev.data === "string") {
      raw = ev.data;
    } else if (ev.data instanceof ArrayBuffer) {
      raw = new TextDecoder().decode(ev.data);
    } else {
      return;
    }

    // deno-lint-ignore no-explicit-any
    let msg: any;
    try {
      msg = JSON.parse(raw);
    } catch (_) {
      return;
    }
    if (!msg || typeof msg.type !== "string") return;

    switch (msg.type) {
      case "join": {
        if (me) return; // 重复 join 忽略
        me = {
          id,
          ws,
          lastSeen,
          name: trunc(msg.name, 12) || "无名客",
          look: {
            gender: trunc(msg.look && msg.look.gender, 8),
            robe: trunc(msg.look && msg.look.robe, 16),
          },
          scene: trunc(msg.scene, 24) || "court",
          x: isNum(msg.x) ? msg.x : 50,
          y: isNum(msg.y) ? msg.y : 80,
          pose: "stand",
          room: trunc(msg.room, 24) || null,
        };
        players.set(id, me);
        // 把当前全部在线者名单（含自己）发给新来者
        send(ws, { type: "peers", list: [...players.values()].map(publicView) });
        // 广播新玩家加入
        broadcast({ type: "peer-join", ...publicView(me) }, id);
        break;
      }

      case "state": {
        if (!me) return;
        if (typeof msg.scene === "string") me.scene = trunc(msg.scene, 24);
        if (isNum(msg.x)) me.x = msg.x;
        if (isNum(msg.y)) me.y = msg.y;
        if (["stand", "walk", "sit", "taiji"].includes(msg.pose)) {
          me.pose = msg.pose;
        }
        if (typeof msg.room === "string") me.room = trunc(msg.room, 24) || null;
        broadcast({ type: "peer-state", ...publicView(me) }, id);
        break;
      }

      case "chat": {
        if (!me) return;
        const room = trunc(msg.room, 24) || me.room;
        const text = trunc(msg.text, 200);
        if (!room || !text) return;
        me.room = room;
        broadcastRoom(
          room,
          { type: "peer-chat", id, name: me.name, room, text },
          id,
        );
        break;
      }

      case "knock": {
        if (!me) return;
        const room = trunc(msg.room, 24);
        if (!room) return;
        broadcastRoom(
          room,
          { type: "peer-knock", fromId: id, fromName: me.name, room },
          id,
        );
        break;
      }

      case "knock-reply": {
        if (!me) return;
        const target = players.get(trunc(msg.toId, 32));
        if (!target) return;
        send(target.ws, {
          type: "peer-knock-reply",
          fromId: id,
          fromName: me.name,
          open: !!msg.open,
        });
        break;
      }

      default:
        break; // 未知类型丢弃
    }
  });

  function onGone(): void {
    if (gone) return;
    gone = true;
    if (me && players.has(id)) {
      players.delete(id);
      broadcast({ type: "peer-leave", id }, id);
    }
    me = null;
  }
  ws.addEventListener("close", onGone);
  ws.addEventListener("error", onGone);
}

/* ---------- 保活定时器：每 30 秒扫一遍，清掉 60 秒无消息的连接 ---------- */
setInterval(() => {
  const now = Date.now();
  for (const p of [...players.values()]) {
    if (now - p.lastSeen > 60000) {
      try {
        p.ws.close();
      } catch (_) {
        /* 已断开则忽略，close 事件会走 onGone 清理 */
      }
    }
  }
}, 30000);

/* ---------- HTTP + WebSocket 入口 ---------- */
function handler(req: Request): Response {
  // WebSocket 升级（Node 版 ws 挂在同一个 http server 上，任意路径可升级）
  if (req.headers.get("upgrade") === "websocket") {
    const { socket, response } = Deno.upgradeWebSocket(req);
    handleSocket(socket);
    return response;
  }

  const url = new URL(req.url);
  if (req.method === "GET" && url.pathname === "/") {
    return new Response(
      `云上道观多人服务器运行中 · 在线 ${players.size} 人\n`,
      { headers: { "Content-Type": "text/plain; charset=utf-8" } },
    );
  }
  return new Response("not found\n", {
    status: 404,
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}

const portEnv = Deno.env.get("PORT");
const port = portEnv ? Number(portEnv) : 3000;
console.log(`[yunshang-server] listening on :${port}`);
Deno.serve({ port }, handler);
