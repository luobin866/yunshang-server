# 云上道观 · 多人版服务器

一个很小的 Node.js WebSocket 服务器，只做「在场同步」状态中继：谁在线、在哪个场景、站在哪、什么姿势、房内聊天、敲门应门。**不存数据库，状态只放内存**，进程重启后所有在线状态清空（玩家重新连入即可）。

## 连接地址

部署到 Render 后，页面里连这个地址：

```
wss://yunshang-server.onrender.com
```

（服务名若被占用改了名，地址随之变成 `wss://<你的服务名>.onrender.com`。）

注意：Render 免费实例闲置约 15 分钟会休眠，下一个玩家连入时要等约 30–60 秒唤醒，属正常现象。

## 部署步骤（Render 免费版）

1. 把本目录推到一个 GitHub 仓库（根目录含 `server.js`、`package.json`、`render.yaml`）。
2. 注册/登录 [Render](https://render.com)（可用 GitHub 账号登录）。
3. Dashboard → **New** → **Blueprint**，选择刚才的 GitHub 仓库；Render 会读到 `render.yaml`，自动按免费版（free）、新加坡区（singapore）创建 Web Service。确认后点 **Apply**。
   - 也可以不用 Blueprint：New → Web Service → 连仓库 → Runtime 选 Node、Region 选 Singapore、Instance Type 选 Free、Build Command 填 `npm install`、Start Command 填 `node server.js`、Health Check Path 填 `/`。
4. 等首次部署完成，服务页顶部会给出地址，形如 `https://yunshang-server.onrender.com`；对应的 WebSocket 地址就是把 `https` 换成 `wss`。
5. 把这个 `wss://` 地址填进「云上道观」多人版页面的服务器地址配置里，玩家打开页面即自动连入。

服务器监听 `process.env.PORT`（Render 会自动注入），本地运行时默认 3000。

## 本地运行

```bash
npm install
node server.js        # 或 npm start
node test.js          # 自测：双客户端验证全部转发
```

根路径 `GET /` 返回一行文字（在线人数），供平台健康检查。

## 协议

全部消息为 JSON。客户端 → 服务器：

| type | 字段 | 说明 |
|---|---|---|
| `join` | `name, look:{gender, robe}, scene, x?, y?, room?` | 进观。服务器分配 id，回复 `peers` 名单，并向其他人广播 `peer-join` |
| `state` | `scene, x, y, pose, room?` | 位置/姿势更新。`pose` ∈ `stand / walk / sit / taiji` |
| `chat` | `room, text` | 房内聊天，只转发给同一 `room` 的其他人（text 截断 200 字） |
| `knock` | `room` | 敲门，转发给该 `room` 的在住玩家 |
| `knock-reply` | `toId, open` | 应门回复，按 `toId` 转发回去 |

服务器 → 客户端：

| type | 说明 |
|---|---|
| `peers` | `list:[{id,name,look,scene,x,y,pose,room}]` 当前全部在线者（join 后立即下发） |
| `peer-join` | 有人进观（附其完整状态） |
| `peer-state` | 有人移动/换姿势（附其完整状态） |
| `peer-chat` | `{id, name, room, text}` 房内有人说话 |
| `peer-knock` | `{fromId, fromName, room}` 有人敲你的房门 |
| `peer-knock-reply` | `{fromId, fromName, open}` 对方是否开门 |
| `peer-leave` | `{id}` 有人离观 |

健壮性：JSON 解析失败/未知类型直接丢弃；`name` 截断 12 字；每连接限速约 20 条/秒，超了丢弃；每 30 秒 ping 保活，无响应自动断开。
