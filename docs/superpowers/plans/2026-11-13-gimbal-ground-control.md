# Gimbal Ground Control Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 接入独立的地面云台点动与原始姿态观察，交付可安装 HAP。

**Architecture:** 专用无 DUML 应答指令复用既有隧道。独立有界点动服务负责会话所有权、限时与确认，AppController/工程面板只做适配。

**Tech Stack:** ArkTS、既有 DUML/可靠传输、Node18 离线测试、HarmonyOS API21。

**Spec:** docs/superpowers/specs/2026-11-13-gimbal-ground-control-design.md

## Global Constraints

- 复用当前 D:/无人机demo/Neo2 checkout；不新建 worktree，不提交或推送本轮功能。
- 固定200ms、±100 raw、50ms间隔；仅落地停桨，禁止调用飞行/任务控制实现云台停止。
- 不声明角度单位或保证零速停转；保留可靠传输序列和重传。
- HAP 名称沿用 autoSearchV<N>，旧包保留。

## Review Focus

- 延迟的发送回调不能延长200ms非零输出，也不能污染重连后的会话。
- 松手/离页/断链后非零续发停止；停止候选的发送不能因非零回调挂起而被阻塞。
- 非新鲜、未来时间、飞行或任务忙状态不得触发云台非零输出。
- 传输未确认或姿态未稳定时不得重新开始点动，也不得误报停止成功。
- 旧任务请求保持flags40，云台只使用4/0c，不产生飞行或相机指令。

## Task 1: Wire codec and attitude

- [x] 写独立向量与拒绝错误路由/长度的失败测试并运行。
- [x] 新增 GimbalCodec；给 buildTunneledRequest 增加默认保持0x40的flags参数。
- [x] TelemetryStore新增 GimbalTelemetry、gimbalAgeMs，严格匹配50字节04/05。
- [x] 运行协议/遥测测试。

## Task 2: Bounded ground pulse

- [x] 写时间上限、取消、陈旧会话、传输未确认和姿态稳定等失败测试并运行。
- [x] 新增 GimbalControl，端口 context()/sendSpeed()/nowMs()/schedule()/cancel()；snapshot/pulse/stop/retire；发送至多4次非零，独立截止定时器。
- [x] DroneSession新增专用sendGimbalSpeed与外层确认追踪，不创建DUML应答等待器；清理时重置追踪。
- [x] 验证控制与会话集成行为。

## Task 3: App, UI, package

- [x] AppController适配独立云台服务、操作互斥和生命周期清理；新入口不调用飞行控制。
- [x] 工程面板新增点动、停止续发和原值/状态展示；松手提前结束。
- [x] 执行全部离线测试、构建签名HAP、核对源码哈希；审查本轮改动。
- [x] 交付项目根目录下下一个autoSearchV<N>.hap并说明仍需地面验证的停转行为。
