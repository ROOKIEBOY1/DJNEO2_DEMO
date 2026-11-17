# Gimbal Basic Actions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 将已验证的云台协议接入基础按钮、语音及VLM，支持飞行和任务期间独立调节。

**Architecture:** GimbalControl承担有界异步动作，AppController绕开飞行任务的busy/取消路径，严格区分gimbal与move。新鲜控制与姿态守门保留。

**Tech Stack:** ArkTS/API21、既有DUML、Node18离线测试、DeepSeek JSON动作协议。

**Spec:** docs/superpowers/specs/2026-11-13-gimbal-basic-actions-design.md

## Global Constraints

- 复用当前checkout并保留未提交的V3改动；本轮不推送、不安装、不控制设备。
- gimbal方向up/down、seconds0.1..10；gimbal_stop无字段；云台不操作飞行/原生任务。
- App/desktop schema与prompt保持一致，度数单位未标定。
- 新包autoSearchV4.hap，保留V1/V2/V3。

## Review Focus

- busy/airborne/native task条件不得暗中阻止或取消云台。
- 云台运行、取消和停止不得清除原生任务状态或发摇杆/降落/任务stop。
- 挂起回调不延长非零截止；旧session/旧owner不污染新动作。
- 云台与飞行上下不能混淆；无效字段/时长/角度/选人阶段拒绝。
- VLM请求前的寻人中断、对话取消和UI忙状态不得先停飞机再识别云台。

## Tasks

- [ ] 先失败测试再修改AgentAction/AgentPrompt/DeepSeekPayload/desktop列表与校验。
- [ ] 先失败测试再扩展GimbalControl的pulse(direction,seconds)/run/专用stop，并移除Session飞行任务门槛。
- [ ] 先失败测试再加入本地云台语音/停止，忙时仍可识别。
- [ ] 先失败测试再改AppController独立执行、VLM云台早分支、取消与UI操作。
- [ ] 独立审查、全量回归、构建签名HAP及源码哈希核对。
