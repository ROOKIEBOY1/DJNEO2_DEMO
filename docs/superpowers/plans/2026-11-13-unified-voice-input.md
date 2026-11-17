# Unified Voice Input Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 移除新增云台语音按钮，所有指令复用原来的语音输入控件。

**Architecture:** 保留AppController既有本地/VLM分流；输入控件聆听状态与未完成操作数量分离，epoch仅保护最新一轮显示，旧操作继续独立运行。

**Tech Stack:** ArkUI/ArkTS、现有Node18真实组件方法测试、签名HAP。

**Spec:** 用户本轮明确要求统一语音入口。任务处理中点击或长按继续聆听，聆听时再次点击只取消麦克风；明确说停止/降落仍走现有控制逻辑。

## Global Constraints

- 不新增云台输入或停止按钮；使用同一控件、同一本地与VLM路由。
- 打开/取消麦克风不调用飞行回中、任务取消或降落。
- 保留最新五台手机授权；新包autoSearchV6.hap，旧包保留。

## Review Focus

- 原运镜或确认请求的完成/失败不能覆盖新一轮聆听或提示。
- 取消麦克风后的迟到文本/ready回调不能继续执行动作或覆盖显示。
- 云台调节完成后原任务仍运行，processing仍表示未完成请求。
- 显式语音停止/降落正常，关闭对话和后台保留原清理流程。

## Tasks

- [x] 测试真实AssistantSheet方法的并行输入、取消、迟到回调及确认边界，先RED。
- [x] 删除speakGimbal和其状态/UI，改speak统一入口；以未完成操作计数维护processing。
- [x] 定向测试GREEN、独立审查、完整回归、构建autoSearchV6并验证新手机签名。
