# Manual candidate refresh implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Allow manual target replacement when aircraft locking reduces the candidate table to one person; deliver the next numbered HAP.

**Architecture:** In the confirmation view, a tap while the aircraft reports only the locked candidate begins a bounded release-and-refresh transaction. The user then taps the target in the newly refreshed live view. Keep the original task and its original confirmation lifetime. A pending manual-selection flag blocks confirmation until a new selection has real tracking evidence.

**Tech Stack:** Existing ArkTS UI, subject-task workflow, aircraft selection protocol, Node regression harness and Hvigor.

**Spec:** User authorized filling the manual-reselection gap and adding tap diagnostics. Refreshing uses no movement or capture command, preserves one displayed selection frame, and does not replay old image coordinates against a later view.

## Constraints

- Work in the current checkout and preserve all unrelated pending changes.
- No changes to model calls, reference photos or identity matching.
- No install, flight controls, Git commit or push.
- Keep candidate freshness (500ms), rendered-frame freshness, generation checks and original 30-second confirmation lifetime.
- Refresh permits only fresh hover, idle camera/task, no movement/native task/landing, and unchanged control/session/flight/decoder context.
- Release uses the existing selection cancellation command, followed by fresh ordinary hover/scan/table evidence. If scanning needs explicit restoration, retain its existing safety gates and add the transaction guard before each send/wait.
- Maximum refresh operation: 6 seconds. No retry can extend it. Expiry/cancellation must prevent subsequent commands or late state commits.
- After refresh begins, old-target confirmation stays blocked even if refreshing fails. A new verified manual selection is required.

## Tasks

- [x] Workflow: add guarded `refreshSubjectCandidates`, `manualSelectionRequired`, refreshing lifecycle and confirmation fence; write RED then GREEN tests for success, failure, overlap, expiry and cancellation.
- [x] Controller: add context-only refresh request and tap diagnostics, release/scan/fresh-table barriers and guarded timeout; test real state transitions and no control/capture/model calls.
- [x] UI: log every tap/gate, refresh a single locked table on first tap, accept a second fresh tap through existing reselection, preserve single frame and block confirmation while selection is required; RED then GREEN UI tests.
- [x] Review the combined patch, run targeted and full business regressions, compile/sign-check the next HAP and compare build/source hashes.

## Decisions

Refreshing does not automatically reinterpret the original tap after the scene changes. The refreshed view explicitly asks the user to tap the desired person again. No new buttons are introduced.

Validation: 77 targeted and 1141 full-suite tests passed; actual compiled ArkUI preview regression passed with one XComponent. All 127 production files match the build copy. Official signature verified, independent final review found no blocking issues. Delivered autoSearchV21.hap; not installed or flight-tested.
