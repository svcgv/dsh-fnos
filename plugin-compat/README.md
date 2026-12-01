# plugin-compat

fnOS 入口的浏览器兼容层，通过上游 `webServer` 的 `webserver/index-inject` 扩展点，
在 index.html 的 `<head>` 中、应用脚本之前注入两段经典脚本：

- `shim.js`：把第三方插件浏览器半边的**根绝对路径**请求重定位到应用挂载前缀下；
- `account-login.js`：说明 DeepSeek 账号登录在反向代理下的上游限制，并引导到「添加 API Key」。

两段脚本都只在非回环页面（飞牛网关入口）生效；直接访问 Harness（桌面客户端 /
`dsh web` 根路径）时完全不介入。

## 一、插件根绝对路径兼容

飞牛统一网关把 Harness 挂在 `/app/dsh-fnos/workspace/` 下，而不少第三方插件（例如
`dsh-quota-overview`、旧版 `dsh-better-sidebar`）的 client 半边直接请求自己 host 半边的路由：

```js
fetch("/api/dsh-quota-overview/status")
fetch("/sidebar/api/...")
```

浏览器会把 `/api/...` 解析到网关根路径，请求落到飞牛 Web UI（返回 HTML/404），
永远到不了 Harness，于是插件显示“查询失败”。直接访问 Harness 端口（根路径）时一切正常，
所以这类插件只在 fnOS 应用入口失败。

`shim.js` 改写：

- `fetch`（字符串、`URL`、`Request`）
- `XMLHttpRequest.prototype.open`
- `WebSocket` / `EventSource`
- `navigator.sendBeacon`

只改写**同源根绝对路径**，且只在页面确实从子路径挂载（`document.baseURI` 不是 `/`）时启用：

| 输入 | 页面挂在 `/app/dsh-fnos/workspace/` | 页面挂在 `/` |
| --- | --- | --- |
| `/api/x` | `/app/dsh-fnos/workspace/api/x` | 不变 |
| `/app/dsh-fnos/workspace/api/x` | 不变 | 不变 |
| `/app/other` | 不变（网关应用命名空间） | 不变 |
| `https://other.example/api/x` | 不变（跨源） | 不变 |
| `api/x`（相对） | 不变 | 不变 |

## 二、DeepSeek 账号登录入口屏蔽与提示

DeepSeek 账号登录（Platform OAuth）只接受**回环地址回调**：
`http://localhost|127.0.0.1|[::1]:<port>/oauth/callback`，且平台会拒绝非回环的
`redirect_uri`。飞牛网关是反向代理入口（非回环 origin），因此上游账号登录必然失败并显示
通用的“登录失败 / 操作未完成，请重试”；上游文档也明确说明，反向代理部署应改用 API Key。

`account-login.js` 在该场景下：

- **隐藏左下角账号菜单里的「登录」行**（8 种上游语言的 `signIn` 文案），并拦截其键盘/脚本激活；
- 若通过其它入口仍打开登录失败弹窗，追加一块说明：
- 说明当前入口无法完成账号登录的原因；
- 区分两种情况：尚未配置 API Key 时引导添加；**已添加官方 API Key 时提示可直接关闭弹窗，模型仍可正常使用**；
- 提供「添加 / 管理 API Key」按钮，直接触发弹窗自带的同一个 API Key 入口；
- 提示需要账号登录时，使用桌面客户端或在本机运行 `dsh web`。

它不改动登录流程、不读取凭据、不发起任何网络请求；在回环页面（可正常登录）上完全不生效。

## 加载方式

由 `harness-patches/workspace.patch.yml` 的 `dsh-fnos-plugin-compat` 行加载，
随 Harness payload 一起发布；不写入、不依赖任何用户的 profile。

## 验证

```sh
node --test test/plugin-compat.test.mjs
```
