# 开发接手指南

v2.1.3 · Edge / Chrome 扩展 · Manifest V3 · 原生 JavaScript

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

预检只检查文件和浏览器路径。单测基线为 59 项，后两条使用隔离的 Edge 和模拟网页，预期分别看到 `PROFILES PASS`、`STUDIO PASS`。无需登录招聘账号。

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
| 首条话术和回执 | [lib/follow.js](../01-插件本体/lib/follow.js)、[content/chat.js](../01-插件本体/content/chat.js)、shared.js 的 followDecision | `npm run test:audit`、`npm run test:e2e -- --follow --newest` |
| 调度、停止、休眠恢复 | [background.js](../01-插件本体/background.js)、[lib/watchdog.js](../01-插件本体/lib/watchdog.js) | `npm run test:limit`、`npm run test:e2e -- --handoff` |

## 3. 跟一次投递请求

1. 面板发 `START_QUICK` 或 `START_UNTIL_LIMIT`。后台 handleMessage → startRunInternal 检查活动任务、配置、平台限额和每日上限，生成队列及快照。
2. 职位页 boot 通过 `CLAIM_QUERY` 认领当前文档。processCurrentQuery 过滤卡片，processCard 复查详情、公司和招聘方。试筛到候选列表即止。
3. 正式点击前先把职位键标为 `pending`。确认成功后 recordApplied 写入 history.records。点击后结果不明时保留标记，不能自动重试。
4. follow.js 只处理当前批次 10 分钟内标记 initialOnly 的首条话术。用 FOLLOW_FIND 核实会话，发送前持久化 greetingClaimed。送达即结束，对方先回复则停止。聊天脚本不监听后续回复、不自动发送简历，首次投递的选简历弹窗仍走 chooseResume。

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

### 列表与回执异常回归

用 `npm run test:recovery` 模拟空白、迟到的列表、短暂空提示、延迟回执、登录失效和搜索跳转。空白页不能记为搜完，延迟回执不允许第二次提交。仅在同日、同配置且能确认未接手的搜索切换中恢复原批次。旧版心跳超时记录由 interruptedNavigation 核对前后组与日志。

### 快速筛选与只读自检

- `lib/shared.js → createQuickScreen` 每组只准备一次配置，职业打分与交流词复用结果。试筛按职位 ID 去重。限定名单投递会比较筛选、话术、附件与资料快照，允许单独修改定量目标。
- `popup/popup.js → probeList` 在空闲时用 LIST_PROBE 检查一组或依次检查各组首页。卡片与历史比对、跨组去重在本机完成，不打开详情、不写 runState 或历史。仅汇总临时标识和数量。遇到平台提示或异常跳转停止。用 `npm run test:quality` 核对多组自检、取消、窗口同步和旧名单拦截。
- 已确认沟通的计数、历史和去重标记在一次本地存储调用中保存。超时记录预留额度，不因再次预览而遗失。此机制不保证跨网站和本机的原子提交，结果不明时仍需先核对。

## 5. 打包与验收

运行 **`npm run test:all`** 可依次执行 23 个阶段，含启动检查、脚本解析、单测、17 组隔离浏览器场景、双包构建与首启验证。进度及各项耗时写到 `tests/artifacts/quality.json`。脚本不会注册、移除真实 Windows 任务或登录个人账号。完整测试要求 Windows、Edge 与已安装的开发依赖。

仍在 `01-插件本体/开发工具` 中执行。

```powershell
npm run test:e2e
npm run pack:extension
npm run pack:public
npm run test:release
```

成品在该目录下的 `dist/`。新增运行文件要更新 `scripts/pack-extension.ps1` 的白名单和 `scripts/open-setup.ps1` 的入口检查。升级版本时同步 lib/shared.js 的 BUILD、个人版清单、`scripts/public/manifest.json`、package.json 和锁文件。

- **个人版**保留内置个人经历和原扩展标识，仅供本人使用。
- **通用版**改用 `scripts/public/` 下的清单和文案。发布前核查个人信息、权限与真实网站兼容性。
- **回退**先停任务并确认最后一次操作。保留原配置、安装目录和旧包，不清空去重记录。CSV 只能查阅，无法恢复去重表。
