import { AgentAction, AgentOutcome } from './AgentAction';
import { SubjectSelectionWorkflow, SubjectSelectionPort } from './SubjectSelectionWorkflow';

const SUBJECT_TASK_ACTIONS: string[] = ['dolly_zoom', 'follow', 'circle', 'photo', 'record_start', 'select_subject'];

export interface SubjectTaskSnapshot {
  stage: string;
  message: string;
  entry?: 'ground' | 'hover';
  subjectId?: number;
  plan?: AgentAction;
  active: boolean;
  manualSelectionRequired?: boolean;
  previewOnly?: boolean;
}

export interface SubjectTaskPort {
  isCurrent: () => boolean;
  takeoff: () => Promise<void>;
  prepareComposition?: (checkCurrent: () => void) => Promise<void>;
  waitForCandidates: () => Promise<void>;
  select: (description: string, intent: AgentAction) => Promise<AgentAction | undefined>;
  manualSelectionPrompt?: string;
  confirmSelection?: (subjectId: number, isCurrent: () => boolean) => Promise<void>;
  awaitTrigger?: (command: AgentAction, isCurrent: () => boolean) => Promise<void>;
  shoot: (command: AgentAction) => Promise<AgentOutcome>;
}

export class SubjectTaskWorkflow {
  private stage: string = 'idle';
  private message: string = '';
  private entry: 'ground' | 'hover' = 'ground';
  private epoch: number = 0;
  private reselectionEpoch: number = 0;
  private manualSelectionRequired: boolean = false;
  private plan?: AgentAction;
  private host?: SubjectTaskPort;
  private selection: SubjectSelectionWorkflow;
  private changed: () => void;

  constructor(changed: () => void, now: () => number = (): number => Date.now()) {
    this.changed = changed;
    this.selection = new SubjectSelectionWorkflow((): void => this.changed(), now);
  }

  snapshot(): SubjectTaskSnapshot {
    const target = this.selection.snapshot();
    if (['scanning', 'selecting', 'confirm', 'confirming', 'plan', 'reselecting', 'refreshing'].includes(this.stage)) {
      if (!['confirming', 'reselecting', 'refreshing'].includes(this.stage) &&
        !(this.stage === 'confirm' && (this.manualSelectionRequired || this.host?.confirmSelection !== undefined)) &&
        ['scanning', 'selecting', 'confirm'].includes(target.stage)) {
        this.stage = target.stage; this.message = target.message;
      } else if (['failed', 'cancelled'].includes(target.stage)) {
        this.stage = target.stage; this.message = target.message;
        this.plan = undefined; this.host = undefined; this.manualSelectionRequired = false;
      }
    }
    return { stage: this.stage, message: this.message, entry: this.entry,
      subjectId: this.plan?.subjectId ?? target.subjectId,
      plan: this.plan === undefined ? undefined : copySubjectCommand(this.plan),
      active: ['taking_off', 'composing', 'scanning', 'selecting', 'confirm', 'confirming', 'plan', 'reselecting', 'refreshing', 'waiting_event', 'starting'].includes(this.stage),
      manualSelectionRequired: this.manualSelectionRequired,
      previewOnly: this.host?.confirmSelection !== undefined &&
        ['confirm', 'confirming', 'reselecting', 'refreshing'].includes(this.stage) ? true : undefined };
  }

  async start(description: string, intent: AgentAction, host: SubjectTaskPort,
    entry: 'ground' | 'hover' = 'ground'): Promise<AgentOutcome> {
    if (this.snapshot().active) throw new Error('已有主体任务流程进行中，请先取消或降落');
    if (!SUBJECT_TASK_ACTIONS.includes(intent.action)) {
      throw new Error('不是支持的主体任务请求');
    }
    const epoch = ++this.epoch;
    const command = copySubjectCommand(intent);
    this.manualSelectionRequired = false;
    this.host = host; this.plan = undefined; this.entry = entry;
    try {
      this.check(epoch, host);
      if (entry === 'ground' && ['dolly_zoom', 'follow', 'circle'].includes(command.action)) {
        this.update('taking_off', '已理解主体任务要求，正在起飞…');
        await host.takeoff(); this.check(epoch, host);
      }
      if (host.prepareComposition !== undefined) {
        const checkCurrent = (): void => {
          this.check(epoch, host);
          if (this.host !== host || this.stage !== 'composing') throw new Error('本轮构图已取消或流程发生变化');
        };
        this.update('composing', '正在准备半身自动构图…');
        checkCurrent();
        await host.prepareComposition(checkCurrent);
        checkCurrent();
      }
      let selectedCommand: AgentAction = copySubjectCommand(command);
      const selectionPort: SubjectSelectionPort = {
        isCurrent: (): boolean => epoch === this.epoch && host.isCurrent(),
        waitForCandidates: (): Promise<void> => host.waitForCandidates(),
        manualSelectionPrompt: host.manualSelectionPrompt,
        select: async (text: string): Promise<number | undefined> => {
          const selected = await host.select(text, copySubjectCommand(command));
          this.check(epoch, host);
          if (selected === undefined) {
            selectedCommand.subjectId = undefined;
            this.manualSelectionRequired = host.manualSelectionPrompt !== undefined;
            return undefined;
          }
          selectedCommand = this.selectionCommand(command, selected);
          return selectedCommand.subjectId as number;
        }
      };
      this.stage = 'scanning';
      await this.selection.start(description, selectionPort); this.check(epoch, host);
      this.plan = copySubjectCommand(selectedCommand);
      const confirmationPrompt = command.action === 'dolly_zoom' ?
        '请确认画面中框选的主体，确认后将生成本次飞行方案' : '请确认画面中框选的主体，确认后将执行本次任务';
      this.update('confirm', this.manualSelectionRequired ? host.manualSelectionPrompt ?? confirmationPrompt : confirmationPrompt);
      return { message: this.message, confirmationRequired: true };
    } catch (error) {
      if (epoch === this.epoch) {
        this.plan = undefined; this.host = undefined;
        this.update('failed', error instanceof Error ? error.message : '主体任务准备失败');
      }
      throw error instanceof Error ? error : new Error('主体任务准备失败');
    }
  }

  startProposal(intent: AgentAction, host: SubjectTaskPort, subjectId?: number): AgentOutcome {
    if (this.snapshot().active) throw new Error('已有主体任务流程进行中，请先取消或降落');
    if (!SUBJECT_TASK_ACTIONS.includes(intent.action) || host.confirmSelection === undefined) {
      throw new Error('不是支持的主体预选请求');
    }
    const epoch = ++this.epoch;
    const command = copySubjectCommand(intent);
    command.subjectId = subjectId;
    this.check(epoch, host);
    this.host = host; this.plan = command; this.entry = 'hover';
    this.manualSelectionRequired = subjectId === undefined;
    this.stage = 'confirm';
    this.message = this.manualSelectionRequired ? '没有看清你的指向，请点击画面中想拍的人，或重新说一次' :
      '请确认画面中框选的主体';
    try {
      this.selection.startProposal({ isCurrent: (): boolean => epoch === this.epoch && host.isCurrent() }, subjectId);
      return { message: this.message, confirmationRequired: true };
    } catch (error) {
      this.host = undefined; this.plan = undefined; this.manualSelectionRequired = false;
      this.update('failed', error instanceof Error ? error.message : '主体预选失败');
      throw error instanceof Error ? error : new Error('主体预选失败');
    }
  }

  async refreshSubjectCandidates(refresh: (isCurrent: () => boolean) => Promise<void>): Promise<AgentOutcome> {
    if (this.snapshot().stage !== 'confirm' || this.plan === undefined || this.host === undefined) {
      throw new Error('没有有效的主体确认，请重新发起');
    }
    const epoch = this.epoch; const reselection = ++this.reselectionEpoch;
    const host = this.host; const plan = this.plan;
    const isCurrent = (): boolean => epoch === this.epoch && reselection === this.reselectionEpoch &&
      this.stage === 'refreshing' && this.host === host && this.plan === plan && host.isCurrent() &&
      this.selection.snapshot().stage === 'confirm';
    // Refreshing may release the aircraft's old lock. Its previous confirmation
    // must stay blocked until a later manual selection observes the new lock.
    this.manualSelectionRequired = true;
    this.update('refreshing', '正在刷新候选主体，请稍候…');
    try {
      if (!isCurrent()) throw new Error('候选刷新已取消、过期或飞机状态已变化');
      await refresh(isCurrent);
      if (!isCurrent()) throw new Error('候选刷新已取消、过期或飞机状态已变化');
      this.update('confirm', '候选已刷新，请再点击想拍的人');
      return { message: this.message, confirmationRequired: true };
    } catch (error) {
      if (epoch === this.epoch && reselection === this.reselectionEpoch && this.host === host) {
        if (this.selection.snapshot().stage === 'confirm' && host.isCurrent()) {
          this.update('confirm', '候选刷新未完成，请重试刷新后再点击想拍的人');
        } else {
          this.plan = undefined; this.host = undefined;
          this.update('failed', '主体确认已过期或飞机状态已变化，请重新发起');
        }
      }
      throw error instanceof Error ? error : new Error('候选刷新失败');
    }
  }

  async reselectSubject(subjectId: number, select: (isCurrent: () => boolean) => Promise<void>): Promise<AgentOutcome> {
    if (this.snapshot().stage !== 'confirm' || this.plan === undefined || this.host === undefined) {
      throw new Error('没有有效的主体确认，请重新发起');
    }
    if (!Number.isInteger(subjectId) || subjectId < 0 || subjectId > 255) throw new Error('主体编号无效');
    const epoch = this.epoch; const reselection = ++this.reselectionEpoch;
    const host = this.host; const plan = this.plan;
    const isCurrent = (): boolean => epoch === this.epoch && reselection === this.reselectionEpoch &&
      this.stage === 'reselecting' && this.host === host && this.plan === plan && host.isCurrent() &&
      this.selection.snapshot().stage === 'confirm';
    this.update('reselecting', '正在更换画面中的主体，请稍候…');
    try {
      if (!isCurrent()) throw new Error('主体改选已取消、过期或飞机状态已变化');
      await select(isCurrent);
      if (!isCurrent()) throw new Error('主体改选已取消、过期或飞机状态已变化');
      const replacement = copySubjectCommand(plan); replacement.subjectId = subjectId;
      this.plan = replacement;
      this.selection.reselect(subjectId);
      this.manualSelectionRequired = false;
      this.update('confirm', '已更换框选主体，请再次确认后执行本次任务');
      return { message: this.message, confirmationRequired: true };
    } catch (error) {
      if (epoch === this.epoch && reselection === this.reselectionEpoch && this.host === host) {
        if (this.selection.snapshot().stage === 'confirm' && host.isCurrent()) {
          this.plan = plan;
          this.update('confirm', '主体改选未完成，请核对当前框选后重试或取消');
        } else {
          this.plan = undefined; this.host = undefined;
          this.update('failed', '主体确认已过期或飞机状态已变化，请重新发起');
        }
      }
      throw error instanceof Error ? error : new Error('主体改选失败');
    }
  }

  async confirm(deferEventExecution: boolean = false): Promise<AgentOutcome> {
    if (this.snapshot().stage !== 'confirm' || this.plan === undefined || this.host === undefined) {
      throw new Error('没有有效的主体确认，请重新发起');
    }
    if (this.manualSelectionRequired) throw new Error('请先点击想拍的人完成主体改选，再确认');
    const epoch = this.epoch;
    const host = this.host;
    const plan = this.plan;
    this.check(epoch, host);
    if (host.confirmSelection !== undefined) {
      const subjectId = plan.subjectId;
      if (subjectId === undefined) throw new Error('没有有效的主体确认，请重新发起');
      const isCurrent = (): boolean => epoch === this.epoch && this.stage === 'confirming' &&
        this.host === host && this.plan === plan && this.selection.snapshot().stage === 'confirm';
      const expiredMessage = '主体确认已取消或过期，或飞机状态已变化';
      this.update('confirming', '正在等待飞机确认主体锁定…');
      try {
        if (!isCurrent()) throw new Error(expiredMessage);
        await host.confirmSelection(subjectId, isCurrent);
        if (!isCurrent()) throw new Error(expiredMessage);
      } catch (error) {
        if (epoch === this.epoch && this.stage === 'confirming' && this.host === host) {
          if (this.selection.snapshot().stage === 'confirm') {
            this.update('confirm', '主体锁定未完成，请核对框选后重试');
          } else {
            this.host = undefined; this.plan = undefined;
            this.update('failed', expiredMessage);
          }
        }
        throw error instanceof Error ? error : new Error('主体锁定失败');
      }
    }
    this.selection.confirm();
    if (plan.action === 'dolly_zoom' || (deferEventExecution && host.awaitTrigger !== undefined)) {
      this.update('plan', host.awaitTrigger === undefined ? '小艺已生成本次飞行方案，请点击一键执行开始拍摄' :
        '小艺已确认主体，正在准备等待画面事件');
      return { message: this.message, confirmationRequired: true };
    }
    return this.executeAction();
  }

  async execute(): Promise<AgentOutcome> {
    if (this.snapshot().stage !== 'plan' || this.plan === undefined || this.host === undefined) {
      throw new Error('没有有效的飞行方案，请重新确认主体');
    }
    return this.executeAction();
  }

  cancel(): void {
    const active = this.snapshot().active;
    this.epoch++; this.plan = undefined; this.host = undefined; this.selection.cancel();
    this.manualSelectionRequired = false;
    if (active) this.update('cancelled', '主体任务流程已取消，请查看飞机状态');
    else if (['shooting', 'completed'].includes(this.stage)) this.update('idle', '');
  }

  retireInactive(): boolean {
    if (this.snapshot().active) return false;
    this.epoch++; this.plan = undefined; this.host = undefined; this.selection.retireInactive();
    this.manualSelectionRequired = false;
    this.update('idle', '');
    return true;
  }

  // Compatibility hooks do not own any selection or confirmation state.
  protected selectionCommand(intent: AgentAction, selected: AgentAction): AgentAction {
    if (selected.action !== 'select_subject' || selected.subjectId === undefined) {
      throw new Error(selected.message ?? '没有找到明确的主体，请重新描述');
    }
    const command = copySubjectCommand(intent); command.subjectId = selected.subjectId;
    return command;
  }

  private async executeAction(): Promise<AgentOutcome> {
    const epoch = this.epoch; const host = this.host; const plan = this.plan;
    if (host === undefined || plan === undefined) throw new Error('没有有效的主体确认，请重新发起');
    const subjectId = this.selection.consume();
    const command = copySubjectCommand(plan); command.subjectId = subjectId;
    try {
      this.check(epoch, host);
      if (host.awaitTrigger !== undefined) {
        const isCurrent = (): boolean => epoch === this.epoch && this.host === host && this.plan === plan &&
          this.stage === 'waiting_event' && host.isCurrent();
        const expiredMessage = '等待画面事件已取消或飞机状态已变化';
        this.update('waiting_event', '正在连接云端观察，请稍候…');
        if (!isCurrent()) throw new Error(expiredMessage);
        await host.awaitTrigger(copySubjectCommand(command), isCurrent);
        if (!isCurrent()) throw new Error(expiredMessage);
      }
      this.update('starting', command.action === 'dolly_zoom' ?
        '正在执行飞行方案，准备录像与滑动变焦…' : '主体已确认，正在执行本次任务…');
      this.check(epoch, host);
      const result = await host.shoot(command); this.check(epoch, host);
      this.host = undefined;
      this.update(['photo', 'select_subject'].includes(command.action) ? 'completed' : 'shooting', result.message);
      return result;
    } catch (error) {
      if (epoch === this.epoch) {
        this.plan = undefined; this.host = undefined;
        this.update('failed', error instanceof Error ? error.message : '主体任务启动失败');
      }
      throw error instanceof Error ? error : new Error('主体任务启动失败');
    }
  }

  private check(epoch: number, host: SubjectTaskPort): void {
    if (epoch !== this.epoch || !host.isCurrent()) throw new Error('主体任务流程已取消或飞机状态已变化');
  }

  private update(stage: string, message: string): void {
    this.stage = stage; this.message = message; this.changed();
  }
}

function copySubjectCommand(command: AgentAction): AgentAction {
  const copy: AgentAction = { action: command.action };
  if (command.subjectId !== undefined) copy.subjectId = command.subjectId;
  if (command.action === 'dolly_zoom') {
    if (command.framing !== undefined) copy.framing = command.framing;
    if (command.zoom !== undefined) copy.zoom = command.zoom;
    if (command.retreat !== undefined) copy.retreat = command.retreat;
    if (command.recipe !== undefined) copy.recipe = command.recipe;
  }
  if (command.action === 'circle' && command.radiusMeters !== undefined) copy.radiusMeters = command.radiusMeters;
  return copy;
}
