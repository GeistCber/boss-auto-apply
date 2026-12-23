# 开发接手指南

v2.1.0 · Edge / Chrome 扩展 · Manifest V3 · 原生 JavaScript

只想安装时看[操作手册](../02-操作手册/README.md)。[插件本体](../01-插件本体)就是浏览器加载目录。修改文件后不用编译，测试和打包都从 [开发工具](../01-插件本体/开发工具) 运行。

## 1. 在独立环境跑通

准备 Windows、Edge、Node.js 20 以上和 npm。按下面的顺序在仓库根目录打开 PowerShell。已有源码就从第一行开始。

```powershell
Set-Location -LiteralPath '.\01-插件本体\开发工具'
npm ci
npm start -- -CheckOnly
npm test
npm run test:profiles
npm run test:studio
```

预检只检查文件和浏览器路径。单测基线为 54 项，后两条使用隔离的 Edge 和模拟网页，预期分别看到 `PROFILES PASS`、`STUDIO PASS`。无需登录招聘账号。

手动调试时，在单独的 Edge 用户配置中运行 `npm start` 打开安装引导，选择上一级 **01-插件本体**。在 `edge://extensions/` 点「重新加载」，刷新旧标签页。使用「仅筛选」验证，避免在日常登录账号里测试发送。

## 2. 改什么，先看哪里

以下路径相对于 `01-插件本体/`。开发工具不参与插件运行。

| 需求 | 先看这里 | 改完怎么查 |
| --- | --- | --- |
| 改面板和按钮 | [popup/popup.html](../01-插件本体/popup/popup.html)、popup.css、workspace.css、popup.js 的 bindEvents | 小弹窗和 `?full=1` 大面板都要看 |
| 改默认话术、新增职业 | [lib/edition.js](../01-插件本体/lib/edition.js)、[popup/roles.js](../01-插件本体/popup/roles.js) 的 starters | `npm run test:profiles` |
| 改筛选、岗位评分 | [lib/shared.js](../01-插件本体/lib/shared.js) 的 quickReject、evaluateJob 和 [lib/profiles.js](../01-插件本体/lib/profiles.js) 的 compare、choose | `npm test`、`npm run test:e2e -- --quick` |
| 改平台、资料及文件规则 | [lib/materials.js](../01-插件本体/lib/materials.js)、lib/vault.js、studio/studio.js、studio/form.js | `npm run test:studio` |
| BOSS 页面变化 | [content/content.js](../01-插件本体/content/content.js) 的 extractCardInfo、matchesDetail、handleApplyFeedback | 先改 tests/fixtures/mock-boss.html 再跑 `npm run test:e2e` |
| 话术、回执、附件 | [lib/follow.js](../01-插件本体/lib/follow.js)、[content/chat.js](../01-插件本体/content/chat.js)、shared.js 的 followDecision | `npm run test:audit`、`npm run test:e2e -- --follow --newest` |
| 调度、停止、休眠恢复 | [background.js](../01-插件本体/background.js)、[lib/watchdog.js](../01-插件本体/lib/watchdog.js) | `npm run test:limit`、`npm run test:e2e -- --handoff` |

## 3. 跟一次投递请求

1. 面板发 `START_QUICK` 或 `START_UNTIL_LIMIT`。后台 handleMessage → startRunInternal 检查活动任务、配置、平台限额和每日上限，生成队列及快照。
2. 职位页 boot 通过 `CLAIM_QUERY` 认领当前文档。processCurrentQuery 过滤卡片，processCard 复查详情、公司和招聘方。试筛到候选列表即止。
3. 正式点击前先把职位键标为 `pending`。确认成功后 recordApplied 写入 history.records。点击后结果不明时保留标记，不能自动重试。
4. follow.js 通过 `FOLLOW_FIND` 核实会话，发送前持久化 greetingClaimed 或 resumeClaimed，再发 `FOLLOW_SEND`。聊天跟进要求话术有回执、对方有文字回复、附件入口可用。首轮的选简历弹窗另走 chooseResume。

**状态位置**　chrome.storage.local 存 config、runState、history、scheduleState、meta 和 platformLimitDay。runId 标记一次运行，batchId 关联续投。history.seen 用于去重。chrome.storage.session 保存专用消息页编号。资料库使用 IndexedDB 的 apply-materials，items 和 files 在同一事务中写入。

## 4. 两个常见改造

### 给所有用户增加职业模板

在 `popup/roles.js` 的 starters 数组追加一行，依次是名称、搜索词、命中词、问候句关注点。

```js
['测试工程师', '软件测试，自动化测试', '软件测试，Playwright', '测试工具和覆盖范围'],
```

模板只生成草稿。保存后在「筛选条件」选择它。若要改评分，注意默认内置词走 SIGNALS，自定义关键词走字面匹配，最高分并列时不代选。增加模板还要更新 `开发工具/tests/release.e2e.mjs` 中的模板数量断言。

### 接另一家招聘网站

先查 `studio/form.js` 能否处理现有 HTTPS 标准表单。企业表单需用户确认后填入，由用户在原站提交。图片和 ZIP 不进入 BOSS 自动发送。

需要新站专用流程时，在 materials.js 声明能力，同步更新 studio/index.html 和 studio.js 的平台选择、预览与执行分支。给职位键、账号、额度和会话加平台范围，设计旧记录迁移。独立实现页面识别、目标复查与回执判断，先用离线夹具覆盖草稿、重名、页面跳转、超时和重复提交。需要新权限时同步检查两份 manifest。

## 5. 打包与验收

仍在 `01-插件本体/开发工具` 中执行。

```powershell
npm run test:e2e
npm run pack:extension
npm run pack:public
npm run test:release
```

成品在该目录下的 `dist/`。新增运行文件要更新 `scripts/pack-extension.ps1` 的白名单和 `scripts/open-setup.ps1` 的入口检查。升级版本时同步个人版清单、`scripts/public/manifest.json`、package.json 和锁文件。

- **个人版**保留内置个人经历和原扩展标识，仅供本人使用。
- **通用版**改用 `scripts/public/` 下的清单和文案。发布前核查个人信息、权限与真实网站兼容性。
- **回退**先停任务并确认最后一次操作。保留原配置、安装目录和旧包，不清空去重记录。CSV 只能查阅，无法恢复去重表。
