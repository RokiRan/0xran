---
title: 五个月后再测 ego lite：它开始像 Agent 的本地工作间了
description: 升级到 0.6.4.33，不重复宣传参数，改用一条真实工作流检验跨进程现场、上传、弹窗、页面请求、下载和 Cookie 防护。
date: 2026-12-12
tags:
  - AI
  - tools
  - review
kind: 随笔
---

7 月我写过一篇 [ego lite 实测](/zh/blog/ego-lite-review/)：当时的结论是，Snapshot、登录态继承和独立 Space 都站得住，但它更像一件顺手的自动化工具，离完整的 Agent 工作环境还差一截。

五个月过去，更新日志已经滚到 0.6.5.x。我把本机升级到当前稳定通道提供的 **0.6.4.33**（Chromium 158、内置 Node 26.13.0），再写一篇新的。这次不重复测 token 压缩率，也不拿几个网页打开速度充当 benchmarks，只问一个问题：

**Agent 能不能在浏览器里从头跑到尾，最后交出文件，而不是只交一段“我点完了”？**

先说明版本口径：官网在 12 月 11 日列出了 **0.6.5.26（Staged rollout）**，但本机升级通道安装的是 0.6.4.33。因此，分批推送里的按 Profile 代理、WebRTC 防泄漏等新能力不在这次实测范围内。

## 一条完整工作流，1.027 秒跑完

我搭了一个本地测试站，不依赖第三方网站的心情，也不拿真实账号冒险。流程包含：

1. 填写一份草稿，结束脚本，再从新的 Node.js 进程读回；
2. 上传本地文件；
3. 打开一个模拟人工审核的弹窗；
4. 在页面上下文里发送同源 POST；
5. 下载处理结果并保存到绝对路径；
6. 读取开放 Shadow DOM，检查首屏之外的全页快照。

这些操作在一个 Space 里连续执行。结果如下：

| 环节 | 实测结果 |
| --- | --- |
| 跨进程现场 | 新进程读回同一份草稿、文件名和 Shadow DOM 结果 |
| 文件上传 | `evidence.txt`，41 字节，类型识别正确 |
| 弹窗 | 自动获得新 Page `p2`，读到 `APPROVAL_POPUP_OK` |
| 页面内请求 | HTTP 200，服务端收到完整 JSON，测试 Cookie 已携带 |
| 下载 | `ego-result.txt` 成功落盘，内容逐字读回一致 |
| 页面理解 | 全页快照包含屏外标记，开放 Shadow DOM 中的 `NEBULA-42` 也进入了快照 |

整条流程耗时 **1.027 秒**。这是本地受控环境，不含模型思考时间，也不代表公网网站速度；它证明的是这些 API 能少来回、少胶水地串起来，而不是“所有任务都能一秒完成”。

![本地 Ego Workflow Lab：草稿、上传和带 Cookie 的同源请求实测](/images/blog/ego-lite-workflows/01-workflow-lab.webp)

现在的代码已经很有“交付物导向”了：

```js
const popupPromise = page.waitForEvent("popup");
await page.click("#popup");
const popup = await popupPromise;

const response = await page.fetch("/api/echo", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ task: "ego-workflow", approved: true }),
});

const downloadPromise = page.waitForEvent("download");
await page.click("#download");
const download = await downloadPromise;
await download.saveAs("/absolute/path/ego-result.txt");
```

`page.fetch()` 不是 Node 里另起一个没有身份的请求。它走当前页面的 `window.fetch`，同源 Cookie、Service Worker 和浏览器 CORS 都保留。对“页面上能看到数据，但网站没有导出按钮”的工作，这比解析一整屏按钮更接近真正的终点。

## Space 正从隔离标签页变成任务管理器

上一篇里，Space 的主要价值是“不抢我的标签页”。这次更明显的变化是，它开始管理任务的整个生命周期。

按 0.6.3.12 到 0.6.4.28 的[更新日志](https://lite.ego.app/changelog)，Space 菜单会按 **Needs attention、Done、Running** 分组，带实时预览；可以固定、关闭、清理已完成任务，也能把已有标签页移进另一个 Space。后台任务需要输入或失败时，菜单会紧凑地提醒，但不抢焦点。Space 总览还支持拖动排序，重启后恢复。

我没有逐个操作这些原生菜单，所以这些属于更新日志确认，不冒充实测。真正被我重新验证的是底层那件事：**每次 CLI 调用都是新的 Node 进程，但任务空间、页面和未提交草稿仍在。** 第二条脚本重新取得同一个 Space 后，第一条脚本填写的内容原样读回。

这个能力比“多开几个浏览器标签”重要。Agent 可以先收资料，人再审核，下一条命令继续同一个现场；工作不再被一次命令的进程边界切碎。但它不是永久存储：普通 Agent 任务 Space 默认 30 分钟无命令会关闭，主动 `finish()` 时也要用 `keep` 明确保留页面。

## Cookie 默认加锁，但不是万能安全罩

这次最有价值的结果来自一组对照：

```text
page.fetch("/api/echo")       → 200，cookieSeen: true
page.cdp("Network.getCookies") → Reading cookies is not allowed
```

也就是说，自动化可以正常沿用页面登录态，却默认不能通过 Node CDP 的 `Network.getCookies`、`Network.getAllCookies` 或 `Storage.getCookies` 把 Cookie 批量读走。0.6.4.22 加入了这道默认限制，确有需要时可以在 `about:flags` 里打开。

我只使用自己写入测试站点的非 HttpOnly Cookie，没有读取任何真实网站凭据。这个结论也不能扩大成“Agent 已经安全”：

- 页面请求仍会带身份，Agent 依然能以你的权限操作网站；
- 非 HttpOnly Cookie 仍可能从页面 JavaScript 读到；
- 开关可以被用户重新打开；
- 它挡的是最方便的批量导出通道，不是完整的权限审批系统。

**能复用登录态，和能随意拿走登录态，是两回事。** 这个方向是对的，但高风险操作仍需要人的确认。

## 浏览器本体也在补“日常可用”这门课

这几个月并不只有 Agent API 在变化。更新日志里还有几条很实际：

- **垂直标签页与标签组**：0.6.0.12 加入，适合 Space 和普通标签页同时增多的场景。
- **更多浏览器迁移**：Safari、Firefox、Arc、Dia、Comet、Opera、Vivaldi、Yandex、Zen 等陆续进入支持列表，后续版本又修了大量密码、Cookie、扩展和部分数据损坏时的导入问题。
- **Passkey 与 DRM**：支持 macOS iCloud 钥匙串里的 Passkey；也补上受保护音视频播放。加载 DRM 内容后，Agent 的截图、录屏和打印能力会被限制。
- **Windows 已进入 Beta**：官网提供 Windows (beta) 下载入口、更新日志和安装文档；但这篇文章只实测了 macOS，不替 Windows 版下体验结论。
- **可选聊天侧栏**：0.6.3.12 加入，引入时默认关闭；0.6.4.22 增加未读数和选中网页文字后的“Add to chat”。我没有为了评测开启实验 Flag，所以它不在通过清单里。

这些变化说明 ego lite 不想只做一个被 CLI 驱动的壳。它在同时补日常浏览器和 Agent 工作间两条线。

## 现在比较值得试的三种玩法

**一是让任务以文件收尾。** 调研、对账、报表、资料收集，都可以走“登录页面 → 页面内请求 → 下载或 `saveAs` → 本地验收”。最后得到可检查的产物，而不是聊天框里一段无法复核的摘要。

**二是把浏览器当成人机交接台。** Agent 先跑机械步骤，需要登录、验证码或审批时通过 `handOff()` 交还控制；人处理完，再继续同一个 Space。我的弹窗测试验证了页面链路，真实人工接管仍应遵守“人来操作，不让 Agent 猜”。

**三是把你已经打开的工作现场交给 Agent。** “Move tab to Space”比重新打开空白实例更自然：你先找到正确页面，再让 Agent 接着做。配合任务状态菜单，浏览器开始像一张工作队列，而不只是许多标签页。

## 结论

如果说 7 月的 ego lite 是“很好用的 Agent 浏览器”，0.6.4.33 让我看到的方向是：**带浏览器 UI 的本地 Agent 执行环境**。

最实在的不是又多了几个动画，也不是官网新的 47%～63% 速度宣传，而是这条闭环逐渐完整了：保留现场、操作页面、携带身份、处理弹窗、读写文件、交还人类，再给 Cookie 导出加一道默认锁。

它仍然不是开箱即用的 AI 浏览器——你得自己带 Agent 和模型；共享登录态的风险也没有消失。但如果你已经用 Agent CLI 干活，现在的 ego lite 比五个月前更值得从“测试工具”挪到“日常工作流”里试一试。
