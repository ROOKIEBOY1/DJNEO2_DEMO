# Search candidate synchronization V13 implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Recover a temporary mismatch between a decoded search frame and candidate telemetry, and deliver `autoSearchV13.hap`.

**Architecture:** Use the existing typed transient-frame error and the existing 15-second recovery window. Keep the aircraft hovering in the same direction while obtaining a new settled frame; candidate/frame alignment still requires at most 200 ms. Do not change VLM selection, native aircraft behavior, or frame resolution.

**Tech Stack:** HarmonyOS ArkTS, existing native video readback, Node test harness, Hvigor.

**Spec:** User-approved repair from the preceding flight-log analysis: bounded fresh-frame/candidate retries in the same view, then a clear failure if synchronization cannot recover.

## Global constraints

- Preserve current uncommitted project work and build from the current checkout.
- Keep 200 ms candidate/frame alignment and post-settle frame, session, decoder, cancellation, confirmation, and overall search checks.
- Reuse the existing 15,000 ms recovery window; repeated failures must not renew it or add turns.
- Non-search image capture keeps its existing explicit failure behavior.
- Produce `D:\无人机demo\Neo2\autoSearchV13.hap`; do not install or send aircraft controls.

## Review focus

- A valid decoded frame with missing or out-of-window candidate reports is retryable only for search.
- Temporary mismatch must not be interpreted as an empty candidate table or authorize another turn.
- Repeated mismatch must exhaust the original recovery deadline.
- Cancellation/session change cannot select a subject or execute a task after recovery.
- Diagnostics distinguish decoded-frame success from candidate pairing and record both candidate timestamps.

## Task 1: Recover candidate pairing failures

**Files:**
- Modify: `entry/src/main/ets/core/domain/SubjectSearchPicture.ets`
- Modify: `entry/src/main/ets/core/domain/AppController.ets`
- Test: `tests/search-fresh-frame.test.cjs`
- Test: `tests/auto-search-video-wait.test.cjs`

**Interfaces:** Add `candidate_unmatched` to `SubjectSearchFrameUnavailable.reason`. In `captureVlmFrame`, use this error only when a minimum settled frame time was supplied and `closestFrameSubjects` cannot return a valid report. Include frame time, pre/post detection times and deltas in the diagnostic log.

- [x] Add and run failing tests for typed mismatch, unchanged ordinary capture, same-view retry, bounded persistent failure, and cancellation.
- [x] Implement the typed error and pairing diagnostics without broadening the error catch.
- [x] Run targeted regressions and request independent deadline/cancellation review.

## Task 2: Verify and package V13

**Files:** diagnostic build/result files under `diagnostics/search-candidate-sync-20261117/` and the V13 HAP.

- [x] Run `tools/test-core.cjs` and inspect the final summary.
- [x] Build the full HAP using the existing English-path build copy, and compare every production source hash.
- [x] Verify the official HAP signature, record SHA256/size, and deliver the V13 link with the real-device validation limit.

No Git commits or pushes are included in this request.

Verification: 45 targeted tests and 1091 full-suite tests passed. Hvigor build and official signature verification passed; all 126 production source files match the build copy. Artifact SHA256: 6C9E02E8F207DEF6AA1E44330187D283713B64A7B432C5E509D3749768AAE055. Not installed or flight-tested. The 15-second window limits frame/candidate recovery; model response after recovery retains its existing separate deadline.
