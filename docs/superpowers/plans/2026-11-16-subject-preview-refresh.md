# Subject Preview Refresh Repair

**Goal:** 修复V9初次选中主体后，确认按钮出现但所有候选框和选中框不刷新的回归。

## Evidence

- 用户明确发生在confirm阶段，所有框均消失；当前USB没有连接设备，未读取本次手机日志。
- V9真实编译产物把`subjectPreview(this.state)`编译为`subjectPreview(ObservedObject.GetRawObject(this.state))`，内部候选ForEach和选中框If/ForEach只捕获普通displayed快照。
- 外部确认按钮仍直接读取this.state，所以能单独推进到确认阶段，与用户症状吻合。
- 旧产物保留在`diagnostics/subject-preview-refresh-20261116/AssistantSheet.v9.compiled.ts`。
- 官方ArkUI规则：按值传给@Builder的状态变化不触发内部UI刷新；私有Builder可直接读取组件状态。

## Scope

- 无参subjectPreview()直接读取this.state，恢复候选、选中框及画面状态的响应式依赖。
- 普通previewClickHandler(displayed)在响应式Stack更新时生成闭包，保留该轮显示快照，防止点击旧画面却借用新的会话信息。
- 保留同一个XComponent/Surface，不使用重建视频组件来刷新框。
- 不改变模型、自动寻人、主体协议和任务执行判据。

## Verification

- [x] 快照事件方法新增回归先失败，修复后32项相关回归通过。
- [x] 对真实ArkUI编译产物验证初始空候选到confirm、改选及退出确认阶段的依赖更新，旧产物失败，新产物通过。
- [x] 鸿蒙编译、完整业务回归和独立审查。
- [x] 新版本HAP签名校验，保留V9；不安装、不操作飞机。

## Results

- 新增快照处理器回归先RED后GREEN，32项定向通过。
- `tools/test-compiled-subject-preview.cjs`读取真实ArkUI编译产物执行依赖刷新：V9进入confirm仍为零候选，修复后confirm显示两候选和选中框，改选/坐标变化会刷新，plan阶段清框。XComponent只创建一次。
- 完整业务回归1085/1085通过，0失败/取消/跳过；日志`diagnostics/subject-preview-refresh-20261116/full-core.log`。
- 完整鸿蒙构建与签名校验通过；126份生产文件与英文临时构建副本SHA256一致。
- 新包按既有命名顺延为`autoSearchV10.hap`，未覆盖V9；交付记录见`diagnostics/subject-preview-refresh-20261116/artifact.json`。

实际触屏与画框效果仍须真机复验。
