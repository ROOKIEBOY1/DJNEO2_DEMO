# Reference Circle Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 语音说出预置称呼时，用该称呼对应的照片作为视觉参考，完成主体选择并执行已授权的拍摄动作。

**Architecture:** 标签识别上移到云端，本地只提供名单并做白名单精确校验。意图阶段冻结 `referenceLabel`，选人阶段每轮复用同一标签与同一张照片。现有「我」通道保留为回落路径，语义不变。

**Tech Stack:** ArkTS、现有 DUML 与可靠传输、Node18 离线测试、HarmonyOS API21。

**Spec:** docs/superpowers/specs/2026-11-13-reference-circle-design.md

## Global Constraints

- 不新增任何飞行动作、协议指令或原生接口；只改参考照片的选择与传递。
- 标签名单固定四条（小羽、小鹏、小琳、小袁），以本地为准；模型返回的称呼必须完全相等，否则拒绝，不做模糊匹配、不做别名映射。
- 「我」的原路径语义与既有 1006 个断言不得改变；标签仅在其白名单校验命中时生效，未命中一律回落原路径。
- 参考照片的 base64 内容与本地文件路径不得写入日志、错误信息或界面快照；称呼本身可以出现在面向用户的提示里（用户需要知道是哪个称呼出了问题）。
- 照片文件名固定 `.jpg`，内容格式由魔数嗅探决定（已实现，含 PNG / WebP / HEIC）。
- 不修改 `diagnostics/`、不新增根目录 HAP 命名规则之外的文件。

## Review Focus

- 意图阶段返回的标签必须在整个选人与拍摄过程中保持不变，不得被后续轮次替换或清空。
- 选人阶段不得因当前候选唯一或 `currentSubjectId` 存在而退化为「无标签」选人，也不得用它们兜底。
- 标签未命中时必须回落「我」的判定，而不是直接失败或改走普通选人。
- 旋转多轮复用同一张参考图与同一份缓存，不得每轮重新解码，也不得串用其他标签的缓存。
- 旧回调、取消、超时、断链不得让上一条标签请求影响新会话，迟到结果不得写入新会话。
- 「我」的原有判定（否定、混合目标、受益人）行为逐条保持，改动后必须用既有用例证明。

## Task 1: 标签字典与照片读取

- [x] 先写失败测试：未知称呼、大小写变体、别名（如「我妈」）一律不命中白名单。
- [x] 新增 `core/domain/ReferenceCircle.ets`：标签常量、`label -> rawfile 名` 映射、`isKnownLabel`、`knownLabelsText`（用于界面与错误文案）。纯逻辑、无平台依赖。
- [x] `SelfReferencePhotoStore.read(label?)` 支持按标签读取，默认 `小袁`（对应现有 `circle/xiaoyuan.jpg`），缓存改为按标签独立的 Map。
- [x] `SelfReferencePhotoProvider.read` 签名同步加 `label` 参数；更新 `tests/self-reference-cloud.test.cjs` 等处的假 provider。
- [x] 测试：多标签独立缓存；未知标签拒绝；任一标签缺图只影响该标签，不阻断其他标签。

## Task 2: 协议与载荷

- [x] 先写失败测试：`referenceLabel` 非法、意图阶段同时返回 `subjectId` 与 `referenceLabel`、选人阶段改写标签，均应被拒。
- [x] `AgentAction.ets`：`AgentAction.referenceLabel?`、`AgentObservation.referenceLabel?`、`AgentContext.referenceLabels: string[]`。
- [x] `validateAgentResponse` 增加标签白名单校验，非法时抛出可读错误并列出可用称呼。
- [x] `DeepSeekPayload`：`ObservationText` 带名单；意图阶段要求返回 `referenceLabel` 且禁止同期给 `subjectId`；选人阶段沿用既有参考图比对规则，禁止用 `currentSubjectId` 或唯一候选兜底。
- [x] `AppController.captureAgentObservation` 填充 `referenceLabels`；`CloudVlmClient.testConnection` 的手工 `AgentContext` 补该字段。
- [x] 测试：名单只经 JSON context 传递、不写进提示词文本，因此手机端与桌面端提示词仍逐字一致；快照不含标签，日志只记称呼不记图片内容。

## Task 3: 云端取图

- [x] 先写失败测试：标签路径应取对应照片，未命中标签应回落「我」的照片。
- [x] 新增 `referenceLabelFor(observation)`：优先 `observation.referenceLabel`；未设置时回落 `isSelfSubjectRequest` 且结果为真则取 `小袁`，否则不附图。
- [x] `CloudVlmClient` 按 label 取图；请求体中参考图在前、当前帧在后；标签仅在受权意图下生效。
- [x] 测试：扩展 `self-reference-cloud`，覆盖标签路径、回落路径、标签未受权不附图。

## Task 4: 编排、冻结与提示

- [x] 先写失败测试：标签被后续轮次改写、取消后残留、跨会话污染。
- [x] `runCloudVoiceRequest` 校验并冻结标签；「显式自拍目标补 `subjectRequired`」的判断改为标签优先、未命中才回落。
- [x] `beginSubjectTask` / `retargetSubjectTask` 显式保留 `referenceLabel`；`findSubjectForTask` 每轮复用同一标签与照片。
- [x] 界面提示走既有 `autoScanMessage` 通道（「按『小羽』寻找：…」），`Index.ets` 无需改动；标签未命中时由校验错误文案列出可用称呼。
- [x] 测试：controller 层覆盖冻结、逐轮复用、无标签请求不被污染。

## Task 5: 验证与打包

- [x] 运行全部离线测试并通过（1023 个断言，0 失败）。
- [x] ArkTS 编译通过：复制到英文路径后 `CompileArkTS` 成功。本机项目路径含中文，hvigor 直接拒绝构建。
- [x] 照片到位并核对：四张均为 JPEG，`xiaopeng 1604x1876`、`xiaoyu 1119x1404`、`xiaolin 584x1427`、`xiaoyuan 720x1280`，均小于 8MB 源上限；`xiaoyuan` 尾部有约 30 字节附加数据，`FFD9` 完整，JPEG 流可正常解码。
- [x] 构建签名 HAP：`autoSearchV7.hap`（13.3 MB），四张照片已确认在包内 `resources/rawfile/circle/`，旧包保留。
- [x] 明确列出仍需真机验证的项：同框多人判别准确率、HEIC 解码可用性、旋转轮次与端到端耗时、认错后的表现。

## Task 6: 修复真机上的参考照片解码失败

- [x] 现场：转向 3 次取得有效帧与 1 个候选后，报「小袁」的参考照片不可用（`async context unwrap failed`），从进入云端请求到失败仅 6ms。
- [x] 诊断：失败早于任何 ImageKit 原生日志，且四张源图均 ≤750KB、本就满足上云限制——重编码是当年为处理 4.6MB 大图留下的冗余，正好卡在选人链路上。
- [x] 修复：新增直通路径（JPEG + ≤750KB + 最长边 ≤2048 + 无待应用 EXIF 旋转），宽高与 Orientation 全部用纯 JS 解析，零平台解码；重编码降为兜底并逐步记录失败步骤。
- [x] 验证：1027 断言全绿；真实四张照片全部直通，`imageCalls=0`，解码后字节与源文件完全一致；交付 `autoSearchV8.hap`。
- [ ] 真机复测：确认选人链路不再触发该错误，并观察直通原图（如 1604×1876）对识别率与延迟的影响。

## Task 7: 端侧人脸比对正式接入选人

- [x] 实测数据：本人 0.730–0.873，他人 0.506–0.544，人脸小至 57×66 仍可判对，端侧比对 197–421ms。
- [x] `FaceProbe` 新增 `pickReferenceMatch`：阈值 0.70、相邻差值 0.08，输出 found / ambiguous / not_found。
- [x] `captureVlmFrame` 与 `captureAgentObservation` 增加 `keepRaw` 透传，选人循环在存在标签时携带未标记 RGBA。
- [x] `findSubjectForTask` 的选人分支前置端侧判定：命中直接采用，未命中按 not_found 继续转向，模糊则停止；`selectByReference` 返回 undefined 时静默回落云端，循环结构未改。
- [x] 测试：端侧命中不再问云端、双人相近判为模糊、低分继续转向、设备不可用回落云端。1099 断言全绿。
- [x] 交付 `autoSearchV14.hap`（13,372,690B），四张照片在包内。
- [ ] 真机验证：多候选同框、侧脸与遮挡下的分数分布，以及端侧耗时对单轮周期的影响。

## Task 8: 标签来源可观测

- [x] 问题：云端返回与本地兜底都会写入同一个 `referenceLabel`，日志无法区分，无法自证「云端是否真的在判断意图」。
- [x] `runCloudVoiceRequest` 冻结标签时输出互斥三态：`来源=云端` / `来源=本地兜底（云端未返回 referenceLabel）` / `未冻结标签，按描述走云端选人`。第三种只在动作需要选人时输出，避免 stop、land 等无关动作刷日志。
- [x] `CloudVlmClient` 的 `手机直连返回` 增加 `称呼=`；非选人阶段解析失败时输出 `意图响应被拒 phase=… 原因=…`，覆盖模型幻觉标签被白名单拒绝的场景。
- [x] 测试：fixture 的 `log()` 改为收集数组；新增 2 个用例分别断言「云端 / 本地兜底」与「描述性请求不冻结标签」。1106 断言全绿。
- [x] 交付 `autoSearchV18.hap`（13,378,182B）。
- [ ] 真机验证：分别说「给小羽拍特写」与「给我拍特写」，确认前者 `来源=云端`、后者若为 `本地兜底` 则说明提示词仍未生效，需要继续调措辞。

## Task 9: 无标签拒绝 + 过渡态容错

- [x] 现象一：14:51–14:57 四次尝试的意图响应全部 `称呼=无`，每次都靠本地兜底冻结成「小袁」；全量归档中不存在「小雨」「小羽」，也无 `意图响应被拒`。
- [x] 现象二：14:56:01 `拍摄准备失败：飞行任务尚未恢复悬停就绪`，失败瞬间遥测为 `飞行=12 / 任务=0300000100`，1.5 秒后自愈。
- [x] 新增 `语音指令=<识别文本>` 日志：区分「听错」与「模型漏标签」的唯一证据。
- [x] 新增 `rosterLabelInText`：云端无标签但语音字面含名单称呼时拒绝并提示重说，不静默改走描述选人。
- [x] `settleSubjectSearch` 增加 2500ms 容错窗口（仅两条过渡态消息），`requestHoverSubjectScan` 在 2 秒预算内等待起飞交接；判定条件均不放松。
- [x] 测试 1112 全绿（+4）；交付 `autoSearchV19.hap`（13,386,782B）。
- [ ] 真机验证：起飞后立即说拍摄口令，确认不再出现 `SUBJECT_HOVER_REQUIRED` 或悬停未就绪中断；并核对新日志里 `语音指令=` 与用户实际所说是否一致。

## Task 10: 同音字交由云端解析

- [x] 现场证据：`语音指令=小艺小艺给小猿拍一个特写镜头。` → `action=none 称呼=无`；识别把「小袁」写成「小猿」，模型严格拒绝。
- [x] 决定：同音映射归云端，本地不留名单同音表（`VoiceUtterance` 删除 ROSTER_ALIASES）。
- [x] `ROSTER_INTENT`（手机 + 桌面两端同步）新增：同音（忽略声调）即映射到名单标签，并显式排除音近不同音、关系词、空格/大小写/多字变体。
- [x] 本地仅剥离唤醒词「小艺 / 小艺小艺」；日志改为 `语音识别=` + （有变化时）`语音已规整=`。
- [x] 测试 1116 全绿（+4，含两端提示词一致性）；交付 `autoSearchV20.hap`（13,386,144B）。
- [ ] 真机验证：说「小猿」应得到 `称呼=小袁`；说「小玲」应仍被拒绝并列出可用称呼。

## 说明

照片未到位不阻塞 Task 1 至 Task 4：离线测试全部使用合成 JPEG 与假 provider，不读取真实文件。只有 Task 5 的真机验证与打包依赖实际照片。
