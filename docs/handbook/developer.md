# 投递工作台开发接手指南

适用版本 2.1.0　·　代码基线 cfe5571　·　Windows / Edge

先在独立环境跑通测试，再看任务和数据如何流转。需要新增职业、修改资料规则或接入新平台，可直接按目录跳转。

## 开始｜先跑通一条离线链路

从[私有源码仓库](https://github.com/GeistCber/boss-auto-apply)获取已授权的副本，或使用项目所有者交付的源码。安装 ZIP 不含测试和打包工具。以下命令在项目根目录的 PowerShell 中执行。

### 1　确认环境和来源

工程入口是 `package.json`，浏览器加载入口是 `extension/manifest.json`。使用 Node.js 20 以上、npm、Windows PowerShell 和本机 Edge。先确认 Git 分支和工作区，避免在上级目录或真实扩展正在使用的目录试改。

```powershell
git rev-parse --show-toplevel
git status --short --branch
git log -1 --oneline
node --version
npm --version
```

### 2　建立基线

```powershell
npm ci
npm start -- -CheckOnly
npm test
npm run test:profiles
npm run test:studio
```

`npm ci` 在新工作副本里按锁文件安装依赖，会重建 node_modules。仓库使用 playwright-core 和本机 Edge，无需前端打包服务。测试配置默认无头，先确认环境变量 `E2E_HEADED` 没有设为 1。

**通过标准**　入口预检能找到 Edge 且不启动窗口。基线单测 54 项。两个端到端命令分别打印 `PROFILES PASS` 和 `STUDIO PASS`。浏览器夹具模拟 BOSS 页面和企业表单，不要求登录。

> ! **保护真实账户**　`npm start` 不带检查参数会打开扩展管理页和文件夹。手工调试请用独立 Edge 用户配置加载开发副本，先关闭定时运行，不使用本人登录配置做提交测试。原目录中的个人版包含个人经历。

## 架构｜先分清四个执行环境

扩展采用 Manifest V3，使用原生 HTML、CSS 和 JavaScript。页面脚本、服务工作线程和网页内容脚本有各自的全局对象。跨环境用消息或存储传递状态。

<!-- flow -->
面板 popup.js / 后台 background.js / 职位 content.js / 会话 chat.js
<!-- /flow -->

| 入口 | 职责与第一处断点 |
| --- | --- |
| `extension/popup/popup.html` | 小弹窗与 `?full=1` 大面板共用页面。popup.js 里先看 `init`、`collectConfig`、`updateDynamic`。roles.js 管理职业草稿。 |
| `extension/background.js` | Service Worker。`initialize` 恢复配置和闹钟，`handleMessage` 分发请求，`startRunInternal` 建立任务并打开工作页。 |
| `extension/content/content.js` | 职位页内容脚本。`boot` 识别正确页面，`processCurrentQuery` 取卡片，`processCard` 核对详情，`handleApplyFeedback` 识别提交结果。 |
| `extension/content/chat.js` | 消息页内容脚本。`find` 定位会话，`inspect` 取得状态，`guard` 复核目标，`submitGreeting` 与 `submitResume` 执行动作。 |
| `extension/studio/index.html` | 独立扩展页。studio.js 管理资料、试算与用户确认。form.js 提供可注入目标文档的 `RecruitmentForm`。 |

### 公共库怎么装载

后台用 `importScripts`，弹窗和资料页用 script 标签，内容脚本由两份清单声明。个人版 edition.js 提供文案，profiles.js 读取它，shared.js 使用岗位匹配器。materials.js 用到 profiles.js，vault.js 用到 materials.js。Node 测试可通过 CommonJS 使用纯规则模块。

> **改动入口时**　分别检查启动顺序、网页脚本列表、两份清单和打包白名单。只让源码版跑通容易漏掉发布包中的文件。

## 消息｜从按钮追到后台任务

先在 popup.js 搜索按钮 ID，再在 background.js 的 `handleMessage` 搜索消息类型。所有正式启动路径都要经过 `startRunInternal` 的额度和活动任务检查。

| 入口与消息 | 关键行为 |
| --- | --- |
| `untilLimitBtn` → `START_UNTIL_LIMIT` | source 为 until_limit。传递未保存的 pendingConfig。快速模式，goal 为 0，受当日额度和搜索范围约束。 |
| `startBtn` 或 `dryBtn` → `START_QUICK` | source 为 quick。正式调用应显式传 `dryRun: false`，后台对其他值按试筛处理。 |
| `START_RUN` | 详细模式，后台使用 `Boolean(message.dryRun)`。省略可导致真实运行，测试必须显式传 true。 |
| `APPLY_LIST` | 带 previewId 和可选旧列表链接。由 candidatePool 限定范围，续投保留成功岗位。 |
| `PREVIEW_ONE` / `APPLY_ONE` | 先给 jobId 与搜索 URL。第二次传 previewId 和 autoFollow。预览失效、目标不一致就结束。 |
| `CLAIM_QUERY` / `FOLLOW_SLOT` | 前者校验任务、标签页、查询下标和发送文档。后者在投递间隔内给自动跟进一个执行机会。 |
| `STOP_RUN` / `FOLLOW_CONTROL` | 任务停止请求与单条跟进控制分离。后者以 at、key 和 action 定位记录。 |
| `REVIEW_UNCONFIRMED` | 核对已结束的批次。keys 中元素是 [at, key]。只有 supplement 明确为 true 才会进入补发分支。 |

### 两条容易忽略的路径

`chrome.alarms` 定时触发 `runTickInternal`，Windows 后备入口通过 `AUTO_RUN_REQUEST` 进入相同的启动逻辑。它们使用 schedule 或 os-task 来源。不要把面板上的快速定量目标直接套在定时任务上。

**并发边界**　`enqueue` 串行化多种后台任务，但内容脚本有独立写队列，停止请求也有独立分支。不要假设所有存储操作都自动互斥。

## 数据｜配置、快照和历史分别存在哪里

扩展页和后台用 `chrome.storage.local` 保存业务状态，短期标签页归属放在 `chrome.storage.session`。二进制附件在扩展自身的 IndexedDB 中。

| 数据 | 读取方式与修改约束 |
| --- | --- |
| `config` | 用户当前配置。`normalizeConfig` 为旧数据补默认值。roleBook 含已保存的方案和 selected。编辑器未保存的草稿不在这里。 |
| `runState` | 一次运行的 runId、批次 batchId、来源、队列和下标、计数、queryOwner、configSnapshot、materials、候选与日志。新任务会覆盖当前视图。 |
| `history.daily` | 以本机日期为键。applied 记录确认数，quotaOffset 校准额度，reservations 对不明提交预留名额。 |
| `history.seen` | 岗位处理状态和时间。优先使用职位 ID。无 ID 时用标题、公司、区域、薪资归一化后的散列作为兜底。快速投递另要求可核实的职位 ID。 |
| `history.records` | 成功记录、实际发送文案、简历状态和 follow。通过批次、at 和 key 找回原始上下文，不用新话术覆盖历史。 |
| `scheduleState` / `meta` | 下次触发时间、上次尝试日期、工作页编号、队列恢复信息。另有平台限额日 platformLimitDay 和短效更新票据 reloadTicket。 |
| `followTabId` | session 中的专用消息页编号。标签页仍需重新核对地址、归属和活动状态。 |

### 修改数据结构的顺序

1. 在 shared.js 的初始值、规范化函数和历史读取处补默认值。用缺字段、旧值、无效类型、跨日期四种输入测试。
2. 更新 UI 的加载、保存和回显，再验证任务快照、恢复时比较及历史序列化。确保未知或损坏的数据不会扩大外发范围。
3. 日志最多 140 条，历史记录最多 1500 条，seen 上限 5000 条，按 30 天期限清理。CSV 不能回灌去重记录，不要把它当完整备份。

## 匹配｜按调用顺序排查“为什么没投”

以“杭州的 Qt 开发岗位没出现在候选列表”为例。只看话术编辑器中的分数，会遗漏搜索队列、学历、历史和简历规则。

1. **搜索范围**　`shared.js → deriveSearchKeywords / buildQueue`。选中单个方案时取该方案的查询词。否则先用全局搜索词，缺省时从标签等推导。检查城市编码及 queue[].url。
2. **卡片信息**　`content.js → extractCardInfo` 和 `shared.js → cardQualifications`。识别学历和年限。专科归为大专，缺失学历可能被跳过。快速模式忽略活跃度、正文过滤、详细街道和猎头过滤。
3. **快速预筛**　`quickReject / getPrefilterReject` 检查学历、经验、已沟通、pending、去重和区域等。`evaluateJob` 再核对标签、职业限定及简历规则。
4. **岗位选择**　`profiles.js → compare / choose`。内置方案在关键词与默认列表一致时走 SIGNALS。自定义词按标题、标签、正文、公司分别计 25、10、5、1 分。公司只为已有命中加分。最高分并列或无合适方案返回 null。
5. **话术与资料**　`quickGreeting` 使用快速评分。`compose` 尝试正文和短版组合。存在资料快照时由 `ApplicationKit.personalize` 决定替换。详情或收件人复核仍然可能淘汰已匹配岗位。

### 用一条命令验证纯函数

```powershell
node -e "const S=require('./extension/lib/shared.js'); const j={title:'Qt 开发',tags:['C++','Qt']}; console.log(S.quickGreeting(j,true,Infinity,S.profiles.normalize()).id)"
```

预期打印 `qt`。它只说明样例选中了 Qt 方案，不保证真实卡片通过所有筛选，也没有调用浏览器或外发。

## 改造一｜增加某个职业，并写回归测试

先决定作用域。单个用户直接在「岗位与话术」新建即可。想让所有人都能从同一模板创建草稿，修改 `extension/popup/roles.js` 中的 `starters`。

### 示例，把「测试工程师」加入模板

在 starters 数组里加一行。四个位置依次为名称、搜索词、命中词和问候句中的关注点。这里是可应用的示例，当前版本没有预装这条模板。

```js
['测试工程师', '软件测试，自动化测试',
 '软件测试，自动化测试，Playwright', '测试覆盖范围和工具链'],
```

选择模板会生成新 ID 和草稿。保存前必须检查 label、queries、keywords、body。新增后还需更新 `tests/release.e2e.mjs` 中对模板选项总数的断言，或改为按名称验证。不要把新职业强塞进用户已保存的 roleBook。

### 把下面的独立测试放到 tests/qa-role.test.cjs

```js
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../extension/lib/profiles.js');
test('测试岗需要自动化工具，排除培训', () => {
  const role = { id:'qa', label:'测试工程师', queries:['软件测试'],
    keywords:['软件测试'], must:['Playwright'], avoid:['培训'],
    body:'您好，想了解测试团队的工作内容。' };
  const book = P.normalize({items:[role], selected:'qa'});
  assert.equal(P.validate(book), '');
  const choose = title => P.choose({title,tags:['Playwright']},
    false, Infinity, book, true);
  assert.equal(choose('软件测试工程师').id, 'qa');
  assert.equal(choose('软件测试培训'), null);
});
```

运行 `node --test tests/qa-role.test.cjs`，再运行 `npm run test:profiles`。补一个 UI 用例检查模板、保存、刷新和选中后的搜索范围。仅改默认话术时还要分别检查个人版和通用版的 edition.js。

## 资料库｜理解优先级、冲突和文件事务

`lib/materials.js` 管规则，`lib/vault.js` 管存储，`studio/studio.js` 管界面和用户确认。可用 `npm run test:studio` 从新建资料跑到离线表单回读。

### 规则为什么选中这份资料

`validate` 规范名称、kind、platform、role、priority、keywords、avoid、enabled 和 auto。`match` 先过滤职业、平台、启用状态及排除词，再按 text、image、zip 分组。每种只选一个最高分。同类最高分并列写入 conflicts。

```text
score = priority × 100000
      + 限定职业 × 10000 + 指定平台 × 5000
      + 标题命中数 × 100 + 总命中数
```

例如两条文字都为优先级 10，其他条件相同，限定当前职业的比跨职业的多 10000 分。普通预览和 BOSS 自动替换使用不同的候选集合。后者只接受明确启用自动替换的文字。没有命中时保留原话术，自动文字冲突或超长返回 null。

### IndexedDB 操作边界

| 位置 | 关键约束 |
| --- | --- |
| `open / tx` | 数据库 apply-materials，版本 1。items 以 id 为键，files 按同一 id 存 Blob。写入两个对象仓库时共用事务。 |
| `prepare / inspectFile` | 检查文件名、类型标记、大小和 ZIP 目录边界。图片通过 createImageBitmap 解码。不会解压文件，也不提供内容安全扫描。 |
| `write / get / remove` | revision 乐观并发检查。重名、过期版本、容量超限要中止。读取文件时核实大小，历史里不放二进制。 |
| `backup / restore` | apply.materials.1 明文 JSON。先校验全部条目再写入，新条目停用且 auto 关闭。职业 ID 未必在另一配置里存在。 |

> **改容量前**　同步更新材料校验、库总量、图片解码、备份大小、UI 提示和测试。自动文字快照还占用 chrome.storage.local 空间，应测大批量和写入失败。

## 改造二｜调整界面和资料规则

用“让用户能设置某类资料的优先级”来追踪已有实现，再按同一路径增加新字段。不要只改预览界面，后台需要独立验证配置。

![匹配预览。职业来自 profiles，资料清单来自 match，BOSS 实际文字来自 personalize。](images/match.png)

1. **表单**　`studio/index.html` 提供控件，`studio/studio.js` 中的 edit 回显、save 采集、render 列表展示和 simulate 试算都要同步更新。
2. **规则**　`lib/materials.js` 的 validate 要保留新字段，match 读取归一后的值。兼容旧条目，给缺失值明确默认值。新开关默认不扩大外发。
3. **后台**　`startRunInternal` 只收集已授权自动使用的文字资料。列表和单岗正式提交会比较预览资料快照。中途编辑不能悄悄改变续投批次正文。
4. **回归**　在 `tests/materials.test.cjs` 验证命中、冲突、排除、旧字段。在 `tests/studio.e2e.mjs` 验证保存、刷新、试算和模拟投递历史都一致。

## 投递｜从候选到首次沟通的写入顺序

排查重复投递时，从“点击前最后一次可靠写入”往后看。页面事件、后台存储和外部网站反馈彼此独立，不能承诺跨系统原子提交。

<!-- flow -->
卡片通过 / 详情复核 / 写入 pending / 站点反馈
<!-- /flow -->

### 处理一条职位

1. `content/content.js → processCurrentQuery` 读取快照和当天记录。快速模式先过滤卡片并批量记跳过。试筛通过 addCandidate 记录候选，避免点击沟通。
2. `processCard` 打开详情。`matchesDetail / waitForDetail` 校验职位、操作入口和稳定性。对已有会话、无法核实的收件人、未知弹窗和草稿分别处理。
3. `inspectGreeting / fillGreeting` 检查文本、长度与回读。在 `safeClick` 前，先将 jobKey 以 pending 写进 history.seen，再做停止、目标和招呼框复查。
4. `handleApplyFeedback` 分类页面反馈，`recordApplied` 追加沟通记录与话术快照，成功标记为 applied。若首轮有简历弹窗，`chooseResume` 是另一个可能选择附件的位置。

| 情形 | 预期结果 |
| --- | --- |
| 已有会话、岗位不可用 | 按实际情况记录 exists 或 unavailable，继续下一项，不计作本轮新沟通。 |
| 提交前确认没有执行点击 | 可在明确的分支释放本次 pending。只释放当前 key。 |
| 点击后未收到成功反馈 | unconfirmed 停止，保留 pending。后续搜索应跳过，不因超时重发。 |
| 达到平台上限 | 记录本机日期，拒绝同日新任务。即使实际确认数还不到 150 也要停。 |

> **改选择器时**　先在 mock-boss.html 复现目标页面，再补反例。至少覆盖陈旧详情、同名岗位、按钮切换、点击后超时。不要通过删掉复核让测试变绿。

## 跟进｜话术和附件为什么不能盲目重试

后台 `lib/follow.js` 组织队列和写锁，消息页 `content/chat.js` 观察页面、执行动作，纯函数 `shared.js → followDecision` 决定是否有下一步。

### 从消息列表追踪一次发送

1. `cycle` 筛选 queued、checking、waiting 等活动记录。搜索运行中由 FOLLOW_SLOT 让出时间，结束后由唤醒和闹钟继续处理。用户选中的消息页不在普通后台执行范围内。
2. `advance` 向专用消息页发送 FOLLOW_FIND。`find / isTarget / inspect` 比对公司、招聘方、会话职位和本人消息。拒收、草稿、弹窗和无法唯一定位的目标需要停下。
3. `syncReceipt` 记录可确认的送达、已读或附件。决定发送前先持久化 greetingClaimed 或 resumeClaimed，再发 FOLLOW_SEND。页面还会核验 client 和当前会话。
4. 完整话术已送达且对方有文字回复后，仍要检查附件入口、简历规则和已有附件。已读、系统卡片和自动提示不能代替对方文字。首次沟通弹窗另走职位页逻辑。

### 复核入口的区别

| 入口 | 可以做什么 |
| --- | --- |
| `review(...supplement=false)` | 对当前批次符合条件的未确认记录做核对，更新回执，不点发送。 |
| `review(...supplement=true)` | 先核实仅有默认首条招呼，无回复、附件、草稿或拒收，再核对一次。已确认、已补发或停止的会跳过。 |
| `control({action:'check'})` | 重新入队，可继续发话术或附件。不同于只读核验。 |
| `control({action:'stop'})` | 按 at 与 key 定位，取消并写为 stopped。停止列表任务不会停止所有跟进。 |

> **曾尝试发送的超时记录**　仅显式复核路径可在特定条件下再补一次。检查 maySupplement 和 review 的完整条件，包括记录至少 10 分钟、跨文档看到同一默认首条、状态允许、未被补发过。禁止把超时直接改为 queued 重发。

## 稳定性｜任务恢复、调度和当日上限

处理休眠或更新故障时，先判断当前任务有没有可能已提交。恢复搜索页与恢复跟进页是两条不同路径。

### 页面归属

- `CLAIM_QUERY` 检查 runId、queueIndex、tabId 与 documentId。内容脚本的 updateRun 再比较 queryOwner。旧文档不能继续覆盖新任务的计数。
- `lib/watchdog.js → checkJobWorker` 用 Web Locks 协调检查。连续投递同日且心跳过期时，再对比非活动工作页、城市、搜索词、bossRun 和页面状态。
- `recoverDetailPage` 只面向未提交且连续缺失详情的分支，每组限制换页次数。`recoverChat` 识别专用消息页，核对窗口、提交中状态和跟进记录。正常达到上限后仍可能只恢复跟进。
- `background.js → recoverStaleRun` 的失联阈值是 120 秒。不要只根据一个计时器判定动作没有发生。

### 续投和重载

`popup.js → reloadContinue` 请求停止并等待稳定，写短效 reloadTicket。`restorePanelAfterUpdate` 消费票据并检查批次、时间、配置和目标搜索页。`canResumeAfterReload` 要求有效期小于 60 秒。普通空闲重载用 reloadIdle，不自动发起新任务。

### 额度与定时

`quotaUsed` 汇总已确认、平台差额与未确认预留。`platformBlocked` 另行校验平台限额日期。`initialize` 兼容从旧 runState 迁移。`resetToday` 不会移除独立的上限标志。按本机日期跨日后重判。

`ALARM_TICK` 定期触发检查。`scripts/install-task.ps1` 可选安装 Windows 后备任务，`daily-launch.ps1` 启动触发页，后台核实 enabled、dueAt 和 lastAttemptDate。安装计划任务会改变系统并可能触发外发，不属于首次开发启动。

> **测试入口**　`tests/watchdog.test.cjs` 负责归属和恢复规则。`npm run test:e2e -- --handoff` 测更新续投。`npm run test:limit` 和 `--quota` 测两种上限。

## 平台｜跟踪企业申请表的授权和回读

当前有一条完整的 BOSS 职位与会话流程，以及一条需要逐次确认的企业网页填写流程。通用表单不会点击最终提交按钮。

<!-- pair 46 -->
![隔离页面中的字段映射。](images/form.png)
<!-- right -->
1. 从目标网页点击扩展图标。`popup.js → openStudio` 将 HTTPS 目标标签号交给资料页，排除 BOSS 域名。
2. `studio.js → scan / callForm` 使用 activeTab 和 scripting 请求执行 RecruitmentForm，保存文档标识、URL、标题和结构。
3. `drawMap` 默认不填入。用户逐项指定字段。`fill` 弹出目的站点、岗位和资料名称，确认后按 revision 读取文件。
<!-- /pair -->

### 注入代码的检查顺序

`studio/form.js` 必须能独立序列化执行，不依赖扩展页外层变量。识别可见、可写的 textarea 或 file 输入，限定同源 HTTPS 表单。排除带密码输入的表单、特定敏感标签、禁用字段和目录上传。

填入时重新比较页面和字段快照，拒绝不同表单、已有内容、重复目标、长度和 accept 不符的输入。文件用 DataTransfer 写入，随后触发 input 和 change，并检查回读。

> ! **网站可能在 change 时上传。** DOM 写入不是事务。后续字段失败时，前面可能已上传。展示“请核对原页面”，不能自动重试整批。

**验证边界**　`tests/studio.e2e.mjs` 用测试桥把相同字段函数送到离线模拟页。它验证草稿保护、映射和填入结果。真实权限弹窗、第三方上传和跨浏览器行为仍需授权验收。

## 改造三｜接入一个新招聘站

以新增一个企业网站为例。先用现有「企业招聘表单」检查是否已能完成需求。如果同源标准字段可识别，只需完善标签和测试。涉及独立搜索、沟通和回执时，再拆出专用适配器。

### 扩展路径建议

1. **定义能力**　在 materials.js 的 platforms 里声明平台 ID、显示名、支持的资料类型、站内简历能力和自动化范围。同步检查 studio/index.html 的平台选项、studio.js 的 simulate、drawMap、callForm 和填入分支。当前平台选择有硬编码，新增一行配置不会自动得到投递能力。
2. **先读后写**　用离线网页做只读扫描，归一岗位、公司和站点唯一 ID。为授权、草稿、职位下线、登录和限制写明返回状态。目标不明确时不执行。
3. **隔离身份**　当前 jobKey 以 BOSS 的 ID 为主。多平台自动投递前要给职位和联系人加平台及账号范围，兼容原有 key。迁移中同时识别旧记录，防止已投岗位在新版本“变新”。
4. **分离副作用**　新站的选择器、材料上传、回执和失败分类独立放置。后台共用排队、快照、额度和操作锁。不要复用 BOSS 的成功文案去判断另一站已投递。
5. **接入构建**　更新个人和通用清单、最小权限、打包白名单、预检文件以及回归测试。先封闭运行，再用获准的测试账号验收。

### 建议的新站边界，当前源码未实现该接口

```text
scan(document)                 -> Job[]
plan(job, config, materials)   -> Plan | Conflict
verify(plan, document)         -> Ready | Blocked
submit(confirmedPlan)          -> Confirmed | Pending | Rejected
readReceipt(pendingKey)        -> Confirmed | Unknown
```

> **最小验收**　同名公司不同职位、站点相同编号、账号切换、已有草稿、上传失败、回执延迟、限额和重载各有用例。重复运行不能多一次外部提交。

## 测试｜按改动挑选最小回归集

先跑 `npm test`。再按改动选择下面的命令。发布前跑完整回归，避免某个入口单独通过但另一种启动方式失效。

| 改动范围 | 在项目根执行 | 看什么 |
| --- | --- | --- |
| 职业与 UI | `npm run test:profiles` | 保存、切换、命中、窄屏和仅筛选 |
| 资料与表单 | `npm run test:studio` | 文字替换、图片与 ZIP、版本冲突、导入与草稿 |
| 快速筛选 | `npm run test:e2e -- --quick` | 批量跳过、卡片优先、符合条件才沟通 |
| 定量与列表 | `npm run test:e2e -- --goal` | 指定列表、候选不足、续投和停止 |
| 单岗 | `npm run test:e2e -- --single` | 链接、预览、身份复查与单岗发送 |
| 消息与附件 | `npm run test:e2e -- --follow --newest` | 文本回执、对方回复、入口开放、附件一次 |
| 复核补发 | `npm run test:audit` | 首次补发、超时复查、已有回执不再提交 |
| 额度与更新 | `npm run test:limit`、`npm run test:e2e -- --quota`、`npm run test:e2e -- --handoff` | 限额日、余额、跨组、恢复后没有重复 |
| 综合 | `npm run test:e2e` | 详细模式、定时入口、手停、旧详情与超时去重 |
| 发布包 | `npm run test:release` | 先打包。检查文件一致性、独立标识和首次启动 |

### 如何新增一条夹具

`tests/e2e.extension.mjs` 用临时用户目录加载扩展，设置离线、域名解析隔离和路由拦截。职位场景在 `tests/fixtures/mock-boss.html`，会话场景在 `mock-chat.html`。给新场景一个独立 query 和 jobId，添加预期结果和禁止出现的事件。

**例如模拟提交后超时**　第一次记录一次 apply-click，最终为 unconfirmed。重复启动同一场景应走去重分支，累计点击仍为 1。不要只断言日志里出现了“成功”二字。按顺序运行会复用同名截图的用例，避免测试产物互相覆盖。

## 排错｜从用户看到的现象找到断点

在独立测试配置中打开 `edge://extensions/`，开启开发人员模式。找到助手卡片，点「服务工作进程」检查后台。扩展大面板、资料页和目标网页各有自己的开发者工具。

![Edge 中的扩展卡片。版本号下方的「服务工作进程」是后台检查入口。](images/edge-update.png)

### 先只读状态，不打印个人资料

在扩展大面板或服务工作线程的控制台执行下面的只读片段。不要在陌生网页的主环境运行。对外提供诊断时只分享必要计数。

```js
const v = await chrome.storage.local.get(
  ['runState', 'history', 'platformLimitDay']);
const r = v.runState || {};
console.table({
  active: r.active, source: r.source, reason: r.reason,
  queueIndex: r.queueIndex, applied: r.counts?.applied,
  historySize: v.history?.records?.length,
  seenSize: Object.keys(v.history?.seen || {}).length,
  platformLimitDay: v.platformLimitDay
});
```

| 现象 | 优先核对 |
| --- | --- |
| 新增字段保存后消失 | collectConfig、normalizeConfig、hydrateForm 和对应快照是否都保留该字段。 |
| 岗位匹配但不沟通 | 先查 dryRun、goal、platformLimitDay 和 seen，再看详情身份、审核弹窗和停止原因。 |
| 话术没送达 | 先看 greetingClaimed、verifiedAt 和 follow.note，再查聊天页状态。避免手动删除锁。 |
| 新增文件只在源码版正常 | 对照 scripts/pack-extension.ps1、两份 manifest、脚本引入顺序，再跑包级测试。 |

## 交付｜分开打包、验收和回退

发布前先检查清单版本、依赖、权限和个人数据，再用生成的 ZIP 重新加载测试。项目版本与本手册基线均为 2.1.0。

```powershell
git status --short --branch
git diff --check
npm run pack:extension
npm run pack:public
npm run test:release
```

| 产物 | 生成方式与边界 |
| --- | --- |
| `boss-auto-apply-2.1.0.zip` | 个人版。使用 extension 下的原清单和 lib/edition.js，保留原扩展标识与个人经历。只交付给本人。 |
| `apply-studio-public-2.1.0.zip` | 通用候选版。由 scripts/public 下的清单及 lib/edition.js 替换对应文件，删除个人版固定 key 和个人文案。仍须单独审核。 |

1. 升版本时同步检查 package.json、package-lock.json、两份 manifest 和文档。清单、preflight 脚本、测试及白名单应列出所有新增资源。
2. 输出在 dist。已有同名 ZIP 时可能带时间戳。本版每包校验 24 个文件。`tests/release.e2e.mjs` 选相应版本最近生成的包，解压到临时目录并离线加载。
3. 先在独立测试配置比对更新前后配置、投递记录、已处理 ID 和资料版本。确认新任务未自动启动，发送锁、日期和回执不丢失。
4. 回退前停止任务、核实未知发送、保留旧目录和备份。在相同浏览器配置、路径和标识下恢复已验证版本。存储结构若有变更，先验证旧版本的读取兼容性。
5. 对照 `docs/release.md` 记录实站验收、权限审查、商店政策和回退计划。当前企业表单仍需用户最终提交，不能把离线测试写成跨站自动投递已获验证。

> ! **对外分享前**　不要公开整个个人版仓库。备份 JSON、CSV、真实日志、聊天截图、浏览器用户目录和个人话术均不属于通用发行物。发布候选包不等于已经上架。

## 索引｜接到需求，先改哪一个文件

下列路径以仓库根为起点。优先在现有边界内做最小改动，写出失败场景后再调整代码。需要核对界面时同时打开个人版操作手册。

| 我要改什么 | 第一处入口 | 还要核对 |
| --- | --- | --- |
| 新增职业模板 | `extension/popup/roles.js` 的 starters | 角色保存、模板数量、test:profiles 与 test:release |
| 改原始招呼正文 | `extension/lib/edition.js` | 通用版用 `scripts/public/lib/edition.js`，已保存的用户方案要单独编辑 |
| 调岗位打分 | `extension/lib/profiles.js` 的 compare | 区分内置规则和自定义词。测同分、排除词、英文边界 |
| 调经验或学历 | `extension/lib/shared.js` 的 cardQualifications、quickReject | 面板显示的筛选说明、职业卡片样例与 quick.test.cjs |
| 调搜索城市 | `shared.js` 的 CITIES、buildQueue | popup.js 的城市编码回显、搜索顺序与跨城市去重 |
| 改简历选择 | `shared.js` 的 pickResumeProfile | content.js 的 chooseResume 和 chat.js 的 submitResume 是不同入口 |
| 增加资料格式 | `lib/materials.js` 与 `lib/vault.js` | 编辑器、备份恢复、平台能力、字段类型与文件回读 |
| 调会话补发 | `lib/follow.js` 的 advance 或 review | followDecision、消息页 guard、锁记录和重复点击次数 |
| 改后台恢复 | `lib/watchdog.js` | 文档归属、手停、等待回执、跨日、验证页和重载续投 |
| 修改样式 | `popup/workspace.css` 或 `studio/studio.css` | 小弹窗、全页、窄屏、不同缩放比例和键盘导航 |

### 提交前留下这三条信息

- 说明改动影响的新任务、已有任务、历史记录和用户授权范围。
- 记录具体测试命令、夹具场景和实际点击次数，注明哪些尚未实站验证。
- 写出回退包、兼容性要求与恢复步骤。移除调试用外发入口和任何真实会话数据。
