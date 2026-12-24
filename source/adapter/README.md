# XiStudio 文字会话接口 v1

供 Node.js 后端使用。只从 `source/adapter/index.js` 导入，类型见 `index.d.ts`。不需要导入引擎包、解析原生事件或管理历史文件。

## 从一次对话开始

在 `source/backend/` 下使用以下代码（ESM）。`workspace` 是服务端查出的已授权目录绝对路径，`id` 是会话 ID。**只有明确传 `null` 才新建**，旧 ID 打不开时不自动新建。`push` 是同步函数，负责把事件写入当前连接，连接断开后直接返回。

```js
import { createChat, openChat, listChats, ChatError } from '../adapter/index.js';

export async function reply(workspace, id, text, push) {
  if (typeof text !== 'string' || !text.trim()) throw new ChatError('INVALID_INPUT', 'send');
  const chat = id === null ? await createChat(workspace) : await openChat(workspace, id);
  // 首先交付 ID，客户端才能在首轮结束前停止或重新连接。
  push({ type: 'chat', id: chat.id });
  const status = await chat.send(text, delta => push({ type: 'delta', text: delta }));
  return { id: chat.id, status, messages: chat.history() };
}

export async function stop(workspace, id) {
  const chat = await openChat(workspace, id);
  await chat.stop();
}

export async function resume(workspace, id) {
  const chat = await openChat(workspace, id);
  return { id: chat.id, busy: chat.busy, messages: chat.history() };
}

export async function recent(workspace) {
  return listChats(workspace);
}
```

`reply`、`stop`、`resume`、`recent` 是上面的示例函数，不是适配层导出。示例不绑定 HTTP 协议。发送请求由服务端持有到结束；不要在发送期间锁住整个工作区，否则停止请求进不来。

例如调用 `reply(workspace, null, '早上好', push)`，`push` 依次收到以下对象（分片次数不固定）：

```json
[{"type":"chat","id":"c1"},{"type":"delta","text":"你"},{"type":"delta","text":"好"}]
```

`reply` 成功返回：

```json
{"id":"c1","status":"done","messages":[{"role":"user","text":"早上好","timestamp":1780000000000},{"role":"assistant","text":"你好","timestamp":1780000000130}]}
```

续聊传回同一个 `id`。流式内容只做临时展示；结束后用 `messages` **替换**临时内容，不要再追加一次。示例中的事件是后端自行包装的，`send` 的回调只接收字符串。

## 接口速查

除 `history()`、`id`、`busy` 外均为异步接口。时间字段均为 Unix 毫秒。

| 调用 | 返回值与规则 |
| --- | --- |
| `await createChat(workspace)` | 新 `Chat`。立即可按 ID 打开；尚未持久化的空会话可能不在列表中，关闭后或重启后不能保证找回。 |
| `await openChat(workspace, id)` | `Chat`。同一进程按真实目录和 ID 复用打开中的请求及已打开的实例；不会自动创建。 |
| `await listChats(workspace)` | 已持久化会话数组，例如 `[{"id":"c1","title":"早上好","updatedAt":1780000000130}]`。标题取名称或首条提问。无记录为 `[]`。 |
| `chat.id`、`chat.busy` | 只读字符串和布尔值。ID 不透明；`busy` 是瞬时状态，不代替 `BUSY` 错误处理。 |
| `chat.history()` | 当前分支已完成的文字消息数组，按对话顺序。字段见上例，`role` 仅 `user` 或 `assistant`。不返回工具、思考、附件或未结束的文本增量。 |
| `await chat.send(text, onDelta?)` | 非空白字符串；可选同步回调 `(delta: string) => void`。返回 `done`（本轮结束，不保证有文字）、`stopped`（请求停止或被中止）、`truncated`（达到长度限制）。不等待异步回调。同步回调抛错后不再推送，本轮仍继续。 |
| `await chat.stop()` | 无返回值。空闲时无操作；运行中请求停止，不能回滚已执行的工作。以原 `send` 结束为准，再发下一轮。 |
| `await chat.close()` | 无返回值。释放共享实例，不删历史。重复关闭无操作；之后旧引用不能再读写。 |

## 服务端必须处理的情况

- **并发**：不同会话可并行，同一会话不排队。不要在两个工作进程中同时写同一会话；首版只支持单服务进程。共享目录里的任务仍可能操作同一个文件。
- **断线**：不要因此调用 `stop`、`close` 或重发。用 `resume` 查已完成消息；若 `busy` 为真，稍后再查。不能重新订阅正在输出的增量。进程重启后只恢复已持久化的历史，不续跑。
- **释放**：由服务端统一管理活动引用。最后一个使用者离开且发送结束后，对持有的 `chat` 调用 `await chat.close()`。不要每次请求结束都关，也不要长期积累闲置实例。若关闭时又有新请求，处理 `BUSY` 或 `CLOSED`。
- **边界**：目录会解析符号链接。工作区不是权限沙箱；不能直接采用浏览器给出的路径。先在服务端校验真实目录的访问权限。工具仍可执行真实操作。只连接可信目录和配置。

## 错误处理

`history()` 同步抛错，异步方法拒绝 Promise。用 `err instanceof ChatError` 判断；按 `err.code` 分支，日志记录 `err.operation`（`create/open/list/history/send/stop/close`），不解析 `message`。示例：`{ "code": "BUSY", "operation": "send" }`。以下 HTTP 状态仅为映射示例。流已开始时改发失败事件，不再修改 HTTP 状态。

| code | 建议 | 处理 |
| --- | --- | --- |
| `INVALID_WORKSPACE` | 400 | 目录不存在、不可访问或不是绝对目录，重新选择 |
| `NOT_FOUND` | 404 | 此工作区没有该 ID，刷新列表，不自动新建 |
| `INVALID_INPUT` | 400 | 检查空白文本或回调类型 |
| `BUSY` | 409 | 正在运行，不能再次发送或关闭；等待或主动停止 |
| `CLOSED` | 409 | 丢弃旧引用，按需重新打开 |
| `SEND_FAILED` | 502 | 模型、授权或执行失败；核对历史与配置，不盲目重发 |
| `ENGINE_FAILED` | 500 | 根据 `operation` 定位失败的操作；关闭失败时旧引用仍作废 |

## 运行与验证

Node.js 24，根目录 `npm ci`、`npm test`。运行前配置默认模型与凭据。当前依赖 Pi Coding Agent 1.11.0，默认使用运行账号的配置，可在启动前设置 `PI_CODING_AGENT_DIR`。不依赖 `PiSource/`。测试使用真实 SDK 和临时目录内的配置，模型由本机测试服务模拟，无需真实密钥。

## 服务商与模型

同一入口新增 `getCatalog`、`getBuiltinCatalog`、`setProviderKey`、`setDefaultModel`。服务商和模型 ID 都是原样传递的字符串，模型 ID 可包含 `/`，不要用分隔符解析。

```js
import { getCatalog, createChat } from '../adapter/index.js';

export async function firstReply(workspace, provider, id, text, push) {
  const { providers } = await getCatalog(workspace);
  const source = providers.find(p => p.id === provider);
  if (!source?.models.some(m => m.id === id && m.enabled)) throw new Error('模型不可用');
  const chat = await createChat(workspace);
  try {
    const status = await chat.send(text, push, { provider, id });
    return { id: chat.id, status, model: chat.model, messages: chat.history() };
  } finally { await chat.close(); }
}
```

- `await getCatalog(workspace)` → `{ providers, defaultModel, readOnly }`。每项服务商提供 `id/name/supports/connected/authMode/removable/models`。`supports` 为认证方式数组（`apikey`、`oauth`），`connected` 表示引擎识别到配置，不保证密钥有效。`models` 只含对话模型，提供 `id/name/contextWindow/maxTokens/image/thinking/enabled`。`enabled` 表示当前可选。目录不包含请求头、密钥和令牌。
- `await getBuiltinCatalog()` 只读取内置目录，不合并本机配置、用户服务商、授权状态或默认模型。`readOnly: true`。公开展示只用这个接口，不要公开管理接口。
- `await setProviderKey(provider, key)` → `void`。仅支持一次密钥输入的原生登录。传 `null` 仅移除已存 API Key，不删除环境变量、OAuth 或外部配置。OAuth 和多步骤登录使用下述交互接口。仅通过可信通道提交密钥，不记录请求体。
- `await setDefaultModel(workspace, { provider, id })` → `void`。仅接受可用模型，写入共享配置的全局默认值，不切换已有会话。工作区原生配置可能覆盖默认值。密钥和默认模型都作用于同一配置目录，非单个浏览器。
- `chat.model` 为当前 `{ provider, id }` 或 `null`；`send` 第三个参数可选。指定后在本轮发送前切换，仅作用于这个会话；省略则由引擎恢复或选择。切换失败不自动换用其他模型发送。
- `operation` 增加 `catalog/provider/defaultModel/model`。无效输入返回 `INVALID_INPUT`，目录与配置操作失败返回 `ENGINE_FAILED`，本轮切换或生成失败返回 `SEND_FAILED`。写入失败时先重新读取状态，勿自动重试。

### 服务商交互登录与退出

`await loginProvider(providerId, method, { signal, ask, show })`。`method` 从该服务商的 `supports` 中选择 `apikey` 或 `oauth`。登录可能有多步，只有整个 Promise 成功才表示引擎已保存凭据；不返回密钥或令牌。API Key 保存成功不代表已验证余额或权限。

- `show({text?, url?, code?})`：同步展示进度、授权链接或用户设备码。用纯文本显示，链接由用户点击打开；设备码不是要回传给后端的授权码。引擎自行轮询。
- `ask({label, hint?, choices?, secret}, signal)`：返回 `Promise<string>`。存在 `choices` 时展示每项 `label`，提交选中的 `id`。否则展示输入框，`secret` 字段需遮掩。允许非敏感字段按提示留空。浏览器回调无法到达服务端时，按提示粘贴授权码或完整回调地址。不要自行换取令牌。
- 外层 `signal` 取消整个流程；单步 `signal` 取消时立即撤下该输入并拒绝等待中的 Promise，例如本机回调已成功。单步取消不表示整个登录失败。不要记录链接、设备码、回答或凭据。
- `await logoutProvider(providerId)`：移除本机存储的 API Key 或 OAuth 授权，不注销第三方账号，不删除外部环境配置。`removable` 表示存在可移除的本机凭据。切换认证方式前先由用户确认移除旧凭据。登录或退出后重新 `getCatalog(workspace)`。
- 后端使用 `POST /api/provider-login` 发起登录，逐行读取通知与提示；`POST /api/provider-answer` 以一次性 `{id,value}` 回答。关闭登录页取消请求；同一服务商登录中不可重复发起。`POST /api/provider-logout` 传入 `{provider}` 完成退出。
