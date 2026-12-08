# 航油 Fuel · 空港套件

> **空港套件 · Skyport Agent Ops**
> 本包是套件里的「航油 Fuel」（预算）。套件给 Agent 工位一套治理组件：账本（成本）· 航油（预算）· 黑匣子（回放）· 塔台（值守）· 链路（审计归集）· 机库（回滚）· 空港（总览）；七件共用同一份价格表、同一套审计口径。
> 单机五件一次装齐（空港/账本/航油/黑匣子/机库）：`dsh plugin --profile web add @lingda-ai/dsh-plugin-skyport-kit`；塔台与链路单独装。
> **能力边界**：单机自足；组织级统一额度需 Hub 下发。
>
> 同套件：[账本](https://github.com/lingda-ai/dsh-plugin-ledger) · [航油](https://github.com/lingda-ai/dsh-plugin-quota) · [黑匣子](https://github.com/lingda-ai/dsh-plugin-replay) · [塔台](https://github.com/lingda-ai/dsh-plugin-tower) · [链路](https://github.com/lingda-ai/dsh-plugin-hublink) · [机库](https://github.com/lingda-ai/dsh-plugin-vault) · [空港](https://github.com/lingda-ai/dsh-plugin-skyport)
>
> *Suite: cost, budget, replay, watch, audit relay, rollback and one overview pane — one price table, one audit trail. Works standalone on one machine; cross-machine aggregation and central policy require the Hub console (via `hublink`).*


本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。

This project authorizes DSH Plugin (https://dsh-plugin.org/) to list this repository and display its plugin information.

分类 / Category：开发与运维（`dev`）

> 安装包：`@lingda-ai/dsh-plugin-quota`
> 发版归属：本仓是 npm 上 `@lingda-ai/dsh-plugin-quota` 的归属仓库；日常开发与发版在合仓 [lingda-ai/skyport-kit](https://github.com/lingda-ai/skyport-kit/tree/main/packages/quota) 进行，发版时自动同步到本仓。Issue 与 PR 请提到合仓。
> 国内镜像：[Gitee](https://gitee.com/linzhengtong/dsh-plugin-quota)（访问更快，内容与主干同源）


> **预算与熔断**（代号「航油 / Fuel」）：给 Agent 一个按日/周/月的额度——
> 实时看见花了多少、按当前速度会不会超、到线时自动降级模型而不是把会话掐死。

装上之后右侧栏多一个「航油」页签，同时 Agent 可以用 `quota_query` 自己问额度。

## 在 DSH Desktop 里长什么样

![航油 · 周期预算](https://cdn.jsdelivr.net/gh/lingda-ai/dsh-plugin-quota@main/docs/assets/panel.png)

> 真实渲染：本周期 ¥0.0488 / ¥20.00，9 次调用，到线降级 v4-flash。实测环境：DeepSeek Harness 0.2.3-alpha.3 的 web profile + 本插件 0.1.x，安装步骤、验证结论与踩坑记录见 [dsh-desktop/docs/verified-install.md](https://github.com/lingda-ai/dsh-desktop/blob/main/docs/verified-install.md)。

和它常一起装的是：[账本](https://github.com/lingda-ai/dsh-plugin-ledger)、[空港](https://github.com/lingda-ai/dsh-plugin-skyport)。想一次装齐就直接用元包 [空港套件](https://github.com/lingda-ai/dsh-plugin-skyport-kit)。

## 为什么需要它

黑匣子能告诉你"这一次会话花了多少"，但它不拦人。真正会烧钱的是**没有上限的日常使用**：
一天里开了十个会话，每个都不贵，加起来一月几百。

航油只做三件事：

1. **记**：跨会话累计本周期的花费（含缓存命中折扣后的真实金额）；
2. **判**：按阈值分三档——正常 / 提醒 / 到线；
3. **做**：到线按你的策略行事：只提醒，或把模型降级到便宜的继续干。

它**不**做的事：不记对话内容、不改你的 prompt、不在会话中途硬杀请求。

## 安装

```bash
# 装完重启宿主即生效，不用手改 bundles（cordis.patch.yml 会自动组合）
dsh plugin --profile web add @lingda-ai/dsh-plugin-quota
```

插件入口导出 `apply(ctx)`；装好之后在 DSH 的插件中心就能看到它的面板，卸载不影响宿主里其它插件。

> 前提：profile 里已有宿主壳（`@deepseek-ai/dsh-base` + `dsh-acp-app` 或 `dsh-web-app`）。

## 配置：一个文件，改完即生效

`~/.dsh/ops/quota/policy.json`

```json
{
  "budget": { "period": "month", "amount": 20 },
  "thresholds": { "warn": 0.8, "limit": 1 },
  "action": { "atWarn": "notify", "atLimit": "downgrade", "downgradeModel": "deepseek-v4-flash" }
}
```

| 字段 | 含义 | 默认 |
|---|---|---|
| `budget.period` | `day` / `week` / `month`（本地时区为界） | `month` |
| `budget.amount` | 周期预算，单位与费率表一致（元） | **不设**（等于不限制） |
| `thresholds.warn` | 提醒线，`(0,1]` | `0.8` |
| `thresholds.limit` | 到线，`>=1` | `1` |
| `action.atWarn` | 提醒时做什么：`notify` | `notify` |
| `action.atLimit` | 到线时做什么：`notify` 或 `downgrade` | `downgrade` |
| `action.downgradeModel` | 降级到哪个模型 | `deepseek-v4-flash` |
| `sessionCap` | 单会话上限（预留） | 不设 |

**不设 `amount` 就等于没开预算**——默认什么都不拦。这是刻意的：一个默认拦人的插件没人敢装。

字段写错不会让整个预算失效：非法值退回默认并在面板里列出原因（`policyWarnings`）。
把 `amount` 写成字符串、把 `period` 写成 `quarter`、把阈值写成倒置，都会看到具体哪一条不对。

## 到线时到底发生什么

**降级**走宿主的 `agent/request` waterfall：把这次调用的 `LlmCallConfig.model` 换成便宜模型，
**会话继续，上下文不丢**。这是宿主提供的原生能力（账本已在线上验证过），不是我们伪造的拦截。

两条必须知道的边界：

- 降级发生在**请求真正发出之前**，但累计金额是**上一次调用之后**的值——
  所以可能出现"这一轮略超线、下一轮才降级"，最多差一次调用的钱。
- **没有硬停**。真正"不许再调模型"需要宿主提供阻断能力，当前版本没有；
  与其假装能拦，不如说清楚：到线后仍会继续，只是用便宜的模型。

## 面板读什么

- **已用 / 预算** 与进度条（80% 处有提醒刻度）
- **按当前速度，周期结束约多少**（周期开始 3% 时间内不给外推，避免"第一个小时×720 小时"的鬼话）
- **缓存已省**：命中缓存相对全价的差额
- **本周期日消耗**：最近 7 天柱状
- **最贵的会话** 前 5
- 费率未知的调用单独计数，**不摊进合计**，并在面板上标出来

## 落盘

```
~/.dsh/ops/quota/state.json     # 单文件快照，原子写（tmp + rename）
```

只存：金额、次数、会话 id、目录名、标题、按天桶。**不存**对话文本、工具参数、绝对路径、错误消息。

- 换周期自动滚动：总量清零，旧日桶按保留期（默认 120 天）裁剪
- 会话超过 500 个时淘汰最久未用的
- 写失败不会影响采集，下次重试

## 权限与兼容

| 项 | 事实 |
|---|---|
| 落盘路径 | `~/.dsh/ops/quota/`，只写这一个目录 |
| 网络 | **无任何外网请求**；只提供本机 `GET /dsh-quota/api` 只读接口 |
| 读取范围 | 可选读 `~/.dsh/ledger/pricing.json`（与账本同源的费率覆盖文件） |
| 宿主接口 | `session/event`、`agent/request`、`webServer`、`tools`；缺任何一个都降级而不是失效 |
| Node | ≥ 22.6 |
| 运行时依赖 | 无 |

没有 `agent/request` 能力时：只记钱与提醒，不降级。
没有 `webServer` 时：只记钱与降级，没有面板。
没有 `tools` 时：面板与记账照常，只是 Agent 不能自己查。

## 开发

```bash
node --test test/*.test.mjs                                  # 46 项断言
node scripts/check-listing.mjs                               # 收录前自检
node scripts/verify-real-host.mjs --profile quota-check       # 真机：记钱 + 到线降级
node scripts/dev-stub-llm.mjs 8791                           # 没 key 时联调界面用的假端点
```

`verify-real-host.mjs` 是最能说明问题的一条：它把预算设成 0.0001 元，
让第一轮就超线，然后断言**第二次请求真的换了模型**——不是看日志，是看请求本身。

## 与另外两件的关系

- **黑匣子**：每一步花了多少（明细）。航油：这个周期还能花多少（总额）。
- **机库**：把配置改坏了怎么退回去。航油：钱花超了怎么继续。

## 更新记录

- **0.1.3** — 修掉一个只在真机暴露的装配 bug：`quota_query` 工具从未注册成功。cordis 里没 `inject` 就取 `ctx.tools` 会抛，而外面套的 try 把异常吞了，结果是"面板正常、记账正常、只有工具不存在"。现在改成 `ctx.inject(['tools'], …)`，并补了一条用"读 ctx.tools 就抛"的假宿主把契约钉住的回归测试。
- **0.1.2** — 金额口径与账本同源；周期预算 + 回滞式熔断；策略非法字段回退并给出告警。
- **0.1.0** — 首个可用版本：日/周/月周期、面板、只读 API、到线动作。

## 装不上？进群

- 微信搜一搜公众号 **「林正深研」**（ID `linzhengview`），关注后回复 **「群」** 拿入群方式（公众号码是静态码，不会过期）
- 用法问题请开 [Discussions](https://github.com/lingda-ai/dsh-desktop/discussions)，答案能被搜到，不用在群里反复问

## 许可

Apache-2.0 © LingDaAi
