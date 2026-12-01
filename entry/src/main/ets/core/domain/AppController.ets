import { NativeTaskConfig, NativeTaskService, NativeTaskSnapshot } from './NativeTaskService';
import { AutoCompositionService, AutoCompositionSnapshot } from './AutoCompositionService';
import { TelemetryObservation } from './TelemetryStore';
import { GimbalControl, GimbalControlContext, GimbalControlPort, GimbalControlPose,
  GimbalControlSnapshot, GimbalDirection } from './GimbalControl';
import { DollyFraming, NativeTaskKind } from '../protocol/NativeTaskCodec';
import { VoiceMotion } from './VoiceMotion';
import * as nativeVideo from 'libneovideo.so';
import { OrderedVideoInput } from '../media/OrderedVideoInput';
import { VideoPreview, VideoPreviewSnapshot, videoSessionIdentity } from '../media/VideoPreview';
import { VideoKeyframeRecovery, VideoKeyframeRecoveryInput, VideoKeyframeRecoverySnapshot,
  VideoKeyframeRequestReason } from '../media/VideoKeyframeRecovery';
import { systemDateTime } from '@kit.BasicServicesKit';
import { fileIo, fileUri } from '@kit.CoreFileKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { CameraService } from './CameraService';
import { DroneSession, DroneSessionSnapshot } from './DroneSession';
import { FlightCommandService, FlightCommandSnapshot } from './FlightCommandService';
import { MediaRepository } from '../media/MediaRepository';
import { MediaEntry, MediaKind } from '../media/MediaDirectory';
import { GallerySaver } from '../platform/GallerySaver';
import { common } from '@kit.AbilityKit';
import { GalleryVideoReceiver } from '../media/GalleryVideoReceiver';
import { systemGalleryPort } from '../platform/SystemGallery';
import { CloudVlmKeyStore } from '../platform/CloudVlmKeyStore';
import { CloudVlmClient } from '../platform/CloudVlmClient';
import { util } from '@kit.ArkTS';
import { SelfReferencePhotoStore } from '../platform/SelfReferencePhotoStore';
import { FaceProbeRunner, formatProbeReport, pickReferenceMatch, ProbeCandidateResult, ReferencePick }
  from '../platform/FaceProbe';
import { isSelfSubjectRequest } from './SelfReference';
import { knownLabelList, rosterLabelInText, SELF_LABEL } from './ReferenceCircle';
import { CaptureMedia } from '../media/CaptureMedia';
import { MediaDownloadResult } from '../media/MediaDownloader';
import { CancellationToken, ErrorLayer, failure, OperationResult, success } from './OperationResult';
import { MovementDirection } from '../protocol/StickCodec';
import { parseVoiceCommand, VoiceCommand, VoiceCommandAdapter, VoiceCommandSnapshot } from './VoiceCommandAdapter';
import { Context } from '@kit.AbilityKit';
import { LocalSpeechRecognizer } from '../platform/LocalSpeechRecognizer';
import { AircraftProfileStore, AircraftProfileSummary } from '../profile/AircraftProfileStore';
import { NeoWifiLink } from '../platform/NeoWifiLink';
import { VlxFlowBridge, VlxFlowCloudReadState, VlxFlowEvent, VlxFlowObservationListener, VlxFlowSnapshot, VlxFlowVideoState } from '../platform/VlxFlowBridge';
import { MossFrame, MossRealtime } from '../platform/MossRealtime';
import { isUnambiguousVisualCaptureSubject, mayHaveVisualCaptureCondition, VisualCaptureIntent,
  VISUAL_CAPTURE_HIT_TEXT } from './VisualCaptureIntent';
import { SubjectBox, selectedSubjectOverlay } from './SubjectObservation';
import { SubjectTaskWorkflow, SubjectTaskSnapshot, SubjectTaskPort } from './SubjectTaskWorkflow';
import { ManualSubjectContext, ManualSubjectPick, freshSubjectCandidates, manualSubjectCandidates } from './ManualSubjectSelection';
import { VoicePointingSample, SpatialPointingMode, spatialPointingMode, matchingPointingCandidate, preferredPointingFrame,
  hasSpokenPointingAppearance, POINTING_FRAME_WINDOW_MS, POINTING_RECOVERY_MESSAGE, POINTING_SEARCH_MESSAGE } from './SpatialPointing';
import { newPointingCandidates, stableNewPointingCandidates } from './PointingSearch';
import { AutoSubjectSearch, SubjectSearchResult } from './AutoSubjectSearch';
import { SEARCH_PICTURE_WAIT_MS, searchPictureNeedsRecovery, SubjectSearchFrameUnavailable,
  SubjectSearchPictureStability } from './SubjectSearchPicture';
import { normalizeDroneUtterance } from './VoiceUtterance';
import { CloseupSequence, CloseupSequenceSnapshot, CloseupSequencePort } from './CloseupSequence';
import { CloseupMediaGroup } from '../media/CloseupMediaGroup';
import { CloseupSubjectGuard } from './CloseupSubjectGuard';
import { MovementStep, runMovementSequence } from './MovementSequence';
import { MovieComposer, MovieCompositionSnapshot } from '../media/MovieComposer';
import { movieMediaReady, movieSourceReady } from '../media/MovieEligibility';
import { NativeMovieFiles, nativeMoviePort } from '../platform/NativeMovieExport';
import { image } from '@kit.ImageKit';
import { canApplyVlmSelection, closestFrameSubjects, markVlmCandidates, trackedSubjectId, VlmFrame } from '../media/VlmFrame';
import { AgentAction, AgentObservation, AgentOutcome, AgentResponse, DirectFlightAction, parseDirectCompositionVoice,
  parseDirectFlightVoice, parseDirectStopVoice, agentActionLabel, agentNeedsConfirmation,
  actionNeedsSubjectSelection, agentObservationTimeoutMs, validateAgentAction, validateAgentResponse } from './AgentAction';

export interface ConsoleSnapshot {
  movie: MovieCompositionSnapshot;
  moviePreparing: boolean;
  movieSaving: boolean;
  movieCanCompose: boolean;
  closeup: CloseupSequenceSnapshot;
  subjectTask: SubjectTaskSnapshot;
  groundDolly: SubjectTaskSnapshot;
  dollyDemo: DollyDemoSnapshot;
  aircraftProfiles: AircraftProfileSummary[];
  selectedAircraftId: string;
  wifiProgress: string;
  connectionReady: boolean;
  connectionRecovering: boolean;
  session: DroneSessionSnapshot;
  flight: FlightCommandSnapshot;
  circlePrepared: boolean;
  circleStarted: boolean;
  circleObserved: boolean;
  cameraBusy: boolean;
  recordingRequested: boolean;
  voice: VoiceCommandSnapshot;
  nativeTask: NativeTaskSnapshot;
  autoComposition?: AutoCompositionSnapshot;
  nativeConfig: NativeTaskConfig;
  calibrationSummary: string;
  defaultMovementSeconds: number;
  busy: boolean;
  lastOperation: string;
  lastErrorLayer: string;
  lastError: string;
  logs: string[];
  videoPreview: VideoPreviewSnapshot;
  vlxFlow: VlxFlowSnapshot;
  visualCapture?: VisualCaptureStatus;
  videoKeyframeRecovery?: VideoKeyframeRecoverySnapshot;
  agentConfirmation: string;
  agentFeedback: string;
  agentMediaUri: string;
  agentMediaKind: string;
  agentMediaSaving: boolean;
  agentMediaCount: number;
  agentMediaIndex: number;
  agentMediaUris: string[];
  agentVideoResultReady: boolean;
  videoCapturePending: boolean;
  cloudVlmConfigured: boolean;
  cloudVlmStatus: string;
  subjectScanStatus: string;
  selectedSubjectOverlay: SubjectBox[];
  gimbal: GimbalControlSnapshot;
  faceProbeReport: string;
}

interface PendingAgentAction { observation: AgentObservation; command: AgentAction; expiresAt: number; }
type VisualCapturePhase = 'preparing' | 'waiting' | 'triggered' | 'stopped';
interface VisualCaptureStatus {
  phase: VisualCapturePhase;
  message: string;
  observationInstruction?: string;
}
interface VisualCaptureRelay { url: string; token: string; }
interface VisualCaptureSession {
  intent: VisualCaptureIntent;
  relay?: VisualCaptureRelay;
  mossKey?: string;
  preparation?: CancellationToken;
  wait?: VisualCaptureWait;
  triggerStatus?: VisualCaptureStatus;
}
interface VisualCaptureWait {
  subjectId: number;
  isCurrent: () => boolean;
  deadlineMs: number;
  resolve: () => void;
  reject: (error: Error) => void;
  timer?: number;
  liveInput: boolean;
  videoState: VlxFlowVideoState;
  cloudReadState: VlxFlowCloudReadState;
  cloudHasRead: boolean;
  liveSinceMs?: number;
}
const VISUAL_CAPTURE_WAIT_MS: number = 120000;
const VISUAL_CAPTURE_REPORT_MAX_AGE_MS: number = 1500;
const VISUAL_CAPTURE_MANUAL_SUBJECT_PROMPT: string = '请点击画面中要拍的人，再确认主体并开始观察';
type SearchTurnDirection = 'turn_left' | 'turn_right';
interface PointingTurnView { frame: VlmFrame; initialIds: Set<number>; candidates: SubjectBox[]; decoderEpoch: number; }
interface CompositionSelection {
  sessionGeneration: number;
  flightGeneration: number;
  afterMs: number;
  scanReadyAt?: number;
  renderedFrames: number;
  decoderEpoch?: number;
  ready: boolean;
}

export interface DollyDemoSnapshot {
  stage: string;
  message: string;
  videoUri: string;
  candidate?: SubjectBox;
}

export type ConsoleListener = (snapshot: ConsoleSnapshot) => void;

export class AppController {
  // Exposed so the face probe can read the same validated reference bytes the cloud path uses.
  private readonly referencePhotos: SelfReferencePhotoStore;
  private readonly faceProbe: FaceProbeRunner = new FaceProbeRunner();
  private faceProbeReport: string = '';
  private readonly movieComposer: MovieComposer = new MovieComposer(nativeMoviePort());
  private readonly movieFiles: NativeMovieFiles = new NativeMovieFiles();
  private moviePreparing: boolean = false;
  private moviePreparationEpoch: number = 0;
  private movieSaving: boolean = false;
  private movieSourceIdentity: string = '';
  private movieSourceRevision: string = '';
  private movieCachedKey: string = '';
  private movieCacheAttemptKey: string = '';
  private movieTimer?: number;
  private readonly closeupSequence = new CloseupSequence((): void => this.emit());
  private readonly closeupMedia = new CloseupMediaGroup();
  // Legacy field/API aliases share this single generic owner; no dolly-only selection state remains.
  private readonly groundDolly = new SubjectTaskWorkflow((): void => this.emit());
  readonly video: VideoPreview = new VideoPreview(nativeVideo);
  readonly vlxFlow: VlxFlowBridge = new VlxFlowBridge((): void => {
    if (!this.videoSessionEnabled || !this.session.isReliableLinkFresh()) return;
    this.session.requestVideoKeyframe('automatic').catch((error: Error) => {
      this.log(`VLX-Flow 关键帧请求未发出：${error.message}`);
    });
  });
  private readonly mossObservation: MossRealtime = new MossRealtime((message: string): void => this.log(message));
  private mossDirect: boolean = false;
  private mossObservationKey: string = '';
  private orderedVideoInput?: OrderedVideoInput;
  readonly session: DroneSession;
  readonly flight: FlightCommandService;
  readonly nativeTasks: NativeTaskService;
  private readonly autoComposition: AutoCompositionService;
  private compositionWork?: Promise<void>;
  private compositionSelection?: CompositionSelection;
  private compositionPresenceMessage?: string;
  readonly media: MediaRepository;
  readonly camera: CameraService;
  readonly voice: VoiceCommandAdapter = new VoiceCommandAdapter();
  private readonly speech: LocalSpeechRecognizer;
  private readonly outputDirectory: string;
  private readonly profiles: AircraftProfileStore;
  private readonly wifi: NeoWifiLink = new NeoWifiLink();
  private listener?: ConsoleListener;
  private previewTimer?: number;
  private previewPollAt: number = 0;
  private videoDiagnosticsAt: number = 0;
  private previewMaxLagMs: number = 0;
  private videoSessionEnabled: boolean = false;
  private videoSessionId: string = '';
  private keyframeRecovery?: VideoKeyframeRecovery;
  private lastKeyframeLog: string = '';
  private readonly keyframeClock: () => number = (): number =>
    systemDateTime.getUptime(systemDateTime.TimeType.STARTUP, false);
  private connectionRecoveryReason: string = '';
  private readyConnectionSession?: number;
  private connectionAttempt?: Promise<void>;
  private connectionEpoch: number = 0;
  private hoverScanAttempted: boolean = false;
  private autoScanGeneration: number = -1;
  private autoScanRequestedGeneration: number = -1;
  private autoScanGateLog: string = '';
  private autoScanHoverSince?: number;
  private autoScanFailures: number = 0;
  private autoScanRetryAt: number = 0;
  private autoScanRunning: boolean = false;
  private autoScanMessage: string = '起飞悬停后自动扫描主体';
  private selectedSubjectId?: number;
  private pointingAnchor?: SubjectBox;
  private vlmFramePending: boolean = false;
  private vlmFrameOwner: number = 0;
  private vlmFrameRetired: number = 0;
  private agentGeneration: number = 0;
  private movementSequenceToken?: CancellationToken;
  private subjectSearch?: AutoSubjectSearch;
  private subjectSearchToken?: CancellationToken;
  private subjectSearchPictureRevision: number = 0;
  private agentRequestSequence: number = 0;
  private latestAgentRequestId: string = '';
  private acceptedAgentRequestId: string = '';
  private pendingAgentAction?: PendingAgentAction;
  private agentFeedback: string = '';
  private agentMediaUri: string = '';
  private agentMediaKind: string = '';
  private agentMediaSaving: boolean = false;
  private agentMediaUris: string[] = [];
  private agentVideoResultReady: boolean = false;
  private agentMediaIndex: number = 0;
  private readonly cloudKeys: CloudVlmKeyStore = new CloudVlmKeyStore();
  private readonly cloudVlm: CloudVlmClient;
  private visualCaptureRelay?: VisualCaptureRelay;
  private visualCaptureSession?: VisualCaptureSession;
  private visualCaptureStatus?: VisualCaptureStatus;
  private cloudInitialized: boolean = false;
  private cloudInitialization?: Promise<void>;
  private cloudVlmConfigured: boolean = false;
  private cloudVlmStatus: string = '手机直连DeepSeek，等待读取配置';
  private readonly gallerySaver: GallerySaver = new GallerySaver();
  private droneAlbumSession: string = '';
  private readonly droneAlbumEntries: Map<string, MediaEntry> = new Map<string, MediaEntry>();
  private droneAlbumDownloadActive: boolean = false;
  private readonly galleryVideoReceiver: GalleryVideoReceiver = new GalleryVideoReceiver();
  private readonly captureMedia: CaptureMedia;
  private demoStage: string = 'closed';
  private demoMessage: string = '';
  private demoVideoUri: string = '';
  private demoCandidate?: SubjectBox;
  private demoSessionId?: number;
  private demoStartAt?: number;
  private demoSawExecution: boolean = false;
  private demoMediaBefore: Set<string> = new Set<string>();
  private busyValue: boolean = false;
  private activeOperations: number = 0;
  private defaultMovementSeconds: number = 0.5;
  private operationToken?: CancellationToken;
  private captureRecoveryToken?: CancellationToken;
  private readonly motion: VoiceMotion = new VoiceMotion();
  private nativeConfig: NativeTaskConfig = { radiusMeters: 2, framing: '半身', zoom: 2, retreat: true };
  private lastOperationValue: string = '等待连接';
  private lastErrorLayerValue: string = '';
  private lastErrorValue: string = '';
  private logsValue: string[] = [];
  private wifiProgressValue: string = '等待选择飞机';
  private gimbalControl?: GimbalControl;
  private gimbalActionSequence: number = 0;
  private gimbalActionOwner?: number;
  private controlIntentVlm?: CloudVlmClient;
  private controlIntentOwner?: string;

  constructor(filesDirectory: string, context: Context) {
    this.outputDirectory = filesDirectory;
    this.referencePhotos = new SelfReferencePhotoStore(context);
    this.cloudVlm = new CloudVlmClient(this.cloudKeys, this.referencePhotos);
    this.profiles = new AircraftProfileStore(filesDirectory);
    this.session = new DroneSession();
    this.flight = new FlightCommandService(this.session);
    this.media = new MediaRepository(this.session);
    this.camera = new CameraService(this.session, this.media);
    this.captureMedia = new CaptureMedia(this.session, this.media, filesDirectory);
    this.nativeTasks = new NativeTaskService(this.session, this.flight, this.camera);
    this.autoComposition = new AutoCompositionService(this.session, this.flight,
      (message: string): void => this.log(message), (): void => this.emit());
    try {
      const path = `${filesDirectory}/voice-calibration.json`;
      if (fileIo.accessSync(path)) this.motion.importJson(fileIo.readTextSync(path));
    } catch (error) { this.log(`标定文件未载入：${asError(error).message}`); }
    this.speech = new LocalSpeechRecognizer(context, this.voice);
    this.speech.setStatusListener((message: string) => {
      this.log(message);
      this.emit();
    });
    this.session.setVideoFrameListener((frame: Uint8Array): void => {
      if (this.videoSessionId.length === 0) return;
      if (this.orderedVideoInput === undefined) {
        this.orderedVideoInput = new OrderedVideoInput(
          (): nativeVideo.VideoFrameOrder => nativeVideo.createVideoFrameOrder(),
          (ordered: Uint8Array): void => {
            this.video.submit(ordered);
            this.vlxFlow.submit(ordered);
          });
      }
      this.orderedVideoInput.push(frame);
    });
    this.session.setCameraTelemetryListener((): void => this.observeShootingTelemetry());
    this.session.setTaskTelemetryListener((observation: TelemetryObservation): void => this.observeTaskTelemetry(observation));
    this.session.setListener((state: DroneSessionSnapshot) => {
      this.gimbalControl?.observe();
      this.setVideoSession(this.videoSessionEnabled ? videoSessionIdentity(state.phase, state.sessionHex) : '');
      this.pollVideoKeyframeRecovery();
      this.emit();
      this.pollAutomaticMedia().catch((error: Error) => this.recordException('自动取回原片', error));
    });
    this.voice.setListener((command: VoiceCommand) => {
      this.executeVoice(command).catch((error: Error) => this.recordException('语音命令', error));
    });
    this.voice.setStatusListener(() => this.emit());
    this.voice.setBusyProvider(() => this.busyValue);
    this.voice.setMovementDurationProvider(() => this.defaultMovementSeconds);
  }

  setListener(listener?: ConsoleListener): void {
    if (this.previewTimer !== undefined) { clearInterval(this.previewTimer); this.previewTimer = undefined; }
    this.listener = listener;
    this.previewPollAt = Date.now();
    if (listener !== undefined) this.previewTimer = setInterval(() => {
      const now = Date.now();
      this.previewMaxLagMs = Math.max(this.previewMaxLagMs, Math.max(0, now - this.previewPollAt - 250));
      this.previewPollAt = now;
      this.pollAutomaticMedia().catch((error: Error) => this.recordException('自动取回原片', error));
      this.pollAutoSubjectScan().catch((error: Error) => this.recordException('自动扫描', error));
      this.pollVideoKeyframeRecovery();
      this.logVideoDiagnostics(now);
      this.gimbalControl?.observe();
      this.emit();
    }, 250);
    this.emit();
  }

  private logVideoDiagnostics(now: number): void {
    if (now - this.videoDiagnosticsAt < 5000) return;
    const session = this.session.snapshot();
    if (!['handshaking', 'registering', 'ready'].includes(session.phase)) return;
    const preview = this.video.snapshot();
    const stats = preview.stats;
    if (stats.assembledFrames <= 0 && session.videoAgeMs === undefined) return;
    this.videoDiagnosticsAt = now;
    this.log(`图传诊断：会话=${session.sessionHex}，阶段=${session.phase}，UDP累计=${session.receivedDatagrams}，` +
      `下行/视频年龄=${session.downlinkAgeMs ?? -1}/${session.videoAgeMs ?? -1}ms，` +
      `组帧待收/丢帧/无效/重复=${session.video.pending}/${session.video.droppedFrames}/${session.video.invalidPackets}/${session.video.duplicatePackets}，` +
      `界面延迟峰值=${Math.round(this.previewMaxLagMs)}ms，预览=${preview.state}，` +
      `解码快照=${JSON.stringify(stats)}`);
    this.previewMaxLagMs = 0;
  }

  private videoKeyframeInput(): VideoKeyframeRecoveryInput {
    const session = this.session.snapshot();
    return { contextId: `${session.generation ?? 0}:${this.session.sessionId()}`,
      connected: this.videoSessionEnabled === true && this.session.isReliableLinkFresh(),
      videoAgeMs: session.videoAgeMs, preview: this.video.snapshot() };
  }

  private videoRecoveryController(): VideoKeyframeRecovery {
    if (this.keyframeRecovery === undefined) {
      const now = this.keyframeClock ?? ((): number =>
        systemDateTime.getUptime(systemDateTime.TimeType.STARTUP, false));
      this.keyframeRecovery = new VideoKeyframeRecovery(async (reason: VideoKeyframeRequestReason): Promise<void> => {
        if (!this.videoSessionEnabled || !this.session.isReliableLinkFresh()) throw new Error('控制连接已过期，未请求关键帧');
        await this.session.requestVideoKeyframe(reason);
      }, now, (status: VideoKeyframeRecoverySnapshot): void => {
        if (status.message.length > 0 && status.message !== this.lastKeyframeLog) {
          this.lastKeyframeLog = status.message;
          this.log(`画面恢复：${status.message}`);
        }
        this.emit();
      });
    }
    return this.keyframeRecovery;
  }

  private pollVideoKeyframeRecovery(): void {
    if (typeof this.session?.requestVideoKeyframe !== 'function' || this.video === undefined) return;
    if (!this.videoSessionEnabled) { this.keyframeRecovery?.reset(); return; }
    try { this.videoRecoveryController().observe(this.videoKeyframeInput()); }
    catch (error) {
      const message = `关键帧恢复观察失败：${asError(error).message}`;
      if (message !== this.lastKeyframeLog) { this.lastKeyframeLog = message; this.log(message); }
    }
  }

  async recoverVideoPreview(): Promise<void> {
    try {
      if (this.vlmFramePending) throw new Error('正在读取主体画面，请等待取帧结束后再恢复画面');
      if (typeof this.session?.requestVideoKeyframe !== 'function') throw new Error('当前连接不支持画面恢复');
      const recovery = this.videoRecoveryController();
      const input = this.videoKeyframeInput();
      recovery.assertManualRequestAllowed(input);
      if (!input.preview.stats.running || input.preview.stats.recoveryPaused === true) {
        if (!this.video.restart()) throw new Error('实时预览尚未打开，未请求关键帧');
      }
      // Re-sample after an explicit restart so old render/key counters cannot be
      // mistaken for evidence from this new request. No await splits the checks.
      await recovery.requestManual(this.videoKeyframeInput());
    } catch (error) {
      this.log(`画面恢复请求未完成：${asError(error).message}`);
      this.emit();
      throw asError(error);
    }
  }

  private gimbalContext(): GimbalControlContext {
    const state = this.session.snapshot(); const telemetry = state.telemetry;
    const now = Date.now(); const pose = telemetry.gimbal;
    const ageValid = (age: number | undefined, limit: number): boolean =>
      age !== undefined && Number.isFinite(age) && age >= 0 && age <= limit;
    const gimbalPose: GimbalControlPose | undefined = pose === undefined ? undefined :
      { observedAtMs: pose.observedAtMs, pitchRaw: pose.pitchRaw };
    const result: GimbalControlContext = {
      // A grounded flight-cycle reset keeps the same gimbal/transport session.
      // It must not retire the pending zero candidate or bypass pose checks.
      identity: `${state.generation}:${state.sessionHex}`,
      ready: state.phase === 'ready' && state.deviceVerified && state.lastError.length === 0 &&
        this.connectionAttempt === undefined && ageValid(state.controlDownlinkAgeMs, 1000) &&
        pose !== undefined && pose.observedAtMs <= now,
      pose: gimbalPose, poseAgeMs: pose === undefined ? undefined : now - pose.observedAtMs,
      pendingPackets: this.session.gimbalPendingPackets()
    };
    return result;
  }

  private gimbalService(): GimbalControl {
    if (this.gimbalControl === undefined) {
      const port: GimbalControlPort = { context: (): GimbalControlContext => this.gimbalContext(),
        sendSpeed: (speedRaw: number): Promise<void> => this.session.sendGimbalSpeed(speedRaw),
        nowMs: (): number => this.keyframeClock(),
        schedule: (callback: () => void, delayMs: number): number => setTimeout(callback, delayMs),
        cancel: (timer: number): void => clearTimeout(timer),
        log: (message: string): void => { this.log(`云台控制：${message}`); this.emit(); } };
      this.gimbalControl = new GimbalControl(port);
    }
    return this.gimbalControl;
  }

  pulseGimbal(direction: GimbalDirection): void {
    try { this.gimbalService().pulse(direction, this.defaultMovementSeconds); }
    catch (error) { this.log(`云台点动未发送：${asError(error).message}`); }
    this.emit();
  }

  stopGimbal(reason: string = '用户停止'): void {
    this.cancelControlIntent();
    this.gimbalControl?.stop(reason); this.emit();
  }

  isGimbalActionActive(): boolean {
    return this.controlIntentOwner !== undefined || this.gimbalActionOwner !== undefined ||
      this.gimbalControl?.snapshot().active === true;
  }

  private async executeGimbalAction(direction: GimbalDirection, seconds: number): Promise<AgentOutcome> {
    if (this.gimbalActionOwner !== undefined) throw new Error('已有云台调节正在执行');
    const owner = (this.gimbalActionSequence ?? 0) + 1;
    this.gimbalActionSequence = owner; this.gimbalActionOwner = owner;
    const label = `云台${direction === 'up' ? '向上' : '向下'} ${seconds} 秒`;
    this.agentFeedback = `正在调节${label}…`; this.log(this.agentFeedback); this.emit();
    try {
      // Gimbal work owns neither flight busy state nor native-task cancellation.
      await this.gimbalService().run(direction, seconds);
      const outcome: AgentOutcome = { message: `已完成${label}调节` };
      if (this.gimbalActionOwner === owner) this.agentFeedback = outcome.message;
      return outcome;
    } finally {
      if (this.gimbalActionOwner === owner) this.gimbalActionOwner = undefined;
      this.emit();
    }
  }

  async executeGimbalVoice(text: string): Promise<AgentOutcome | undefined> {
    const command = parseVoiceCommand(text);
    if (command?.kind === 'gimbal_stop') {
      this.stopGimbal('语音停止云台');
      return { message: '已停止云台续发' };
    }
    if (command?.kind !== 'gimbal') return undefined;
    const seconds = command.usesDefaultDuration ? this.defaultMovementSeconds : command.durationSeconds;
    return this.executeGimbalAction(command.direction as GimbalDirection, seconds as number);
  }

  snapshot(): ConsoleSnapshot {
    this.syncMovieSources();
    if (this.pendingAgentAction !== undefined && Date.now() > this.pendingAgentAction.expiresAt) {
      this.pendingAgentAction = undefined;
      this.agentFeedback = '动作确认已过期，请重新发起';
    }
    const circle = this.nativeTasks.snapshot();
    const camera = this.camera.snapshot();
    const session = this.session.snapshot();
    this.updateDollyDemo(session, circle);
    const subject = session.telemetry.subject;
    const subjectTask = this.groundDolly.snapshot();
    const preview = this.video.snapshot();
    const anchor = this.pointingAnchor;
    const pointingBox = subjectTask.previewOnly && anchor !== undefined && subjectTask.subjectId === anchor.id ?
      matchingPointingCandidate(anchor, freshSubjectCandidates(subject, preview, Date.now())) : undefined;
    const candidate = this.dollyDemoHasTrack(session, this.demoCandidate?.id) ? subject?.overlay[0] :
      subject?.candidateCount === 1 && subject.candidates[0].id === this.demoCandidate?.id ? subject.candidates[0] : undefined;
    const result: ConsoleSnapshot = {
      movie: this.movieComposer.snapshot(), moviePreparing: this.moviePreparing, movieSaving: this.movieSaving,
      movieCanCompose: false,
      closeup: this.closeupSequence.snapshot(),
      subjectTask: subjectTask,
      groundDolly: subjectTask,
      dollyDemo: { stage: this.demoStage, message: this.demoMessage, videoUri: this.demoVideoUri, candidate: candidate },
      aircraftProfiles: this.profiles.list(),
      selectedAircraftId: this.profiles.selectedId(),
      wifiProgress: this.wifiProgressValue,
      connectionReady: this.connectionControlReady(),
      connectionRecovering: this.connectionAttempt !== undefined,
      session: session,
      flight: this.flight.snapshot(),
      circlePrepared: circle.prepared,
      circleStarted: circle.startedAtMs !== undefined,
      circleObserved: circle.executionObserved,
      cameraBusy: camera.operationActive,
      recordingRequested: camera.recordingRequested,
      voice: this.voice.snapshot(),
      nativeTask: circle,
      autoComposition: this.compositionPresenceMessage === undefined ? this.autoComposition?.snapshot() :
        { stage: 'waiting_hover', message: this.compositionPresenceMessage, active: true, taskMayBeActive: false },
      nativeConfig: { radiusMeters: this.nativeConfig.radiusMeters, framing: this.nativeConfig.framing,
        zoom: this.nativeConfig.zoom, retreat: this.nativeConfig.retreat },
      calibrationSummary: this.motion.summary(),
      defaultMovementSeconds: this.defaultMovementSeconds,
      busy: this.busyValue,
      lastOperation: this.lastOperationValue,
      lastErrorLayer: this.lastErrorLayerValue,
      lastError: this.lastErrorValue,
      logs: this.logsValue.slice(),
      videoPreview: preview,
      vlxFlow: this.observationSnapshot(),
      visualCapture: this.visualCaptureStatus,
      videoKeyframeRecovery: this.keyframeRecovery?.snapshot(),
      agentConfirmation: this.pendingAgentAction === undefined ? '' : agentActionLabel(this.pendingAgentAction.command) +
        (!this.pendingAgentAction.observation.context.airborne &&
          ['dolly_zoom', 'circle', 'follow'].includes(this.pendingAgentAction.command.action) ? '（地面启动，飞机可能自动起飞）' : ''),
      agentFeedback: this.agentFeedback, agentMediaUri: this.agentMediaUri, agentMediaKind: this.agentMediaKind,
      agentMediaSaving: this.agentMediaSaving,
      agentMediaCount: this.agentMediaUris.length, agentMediaIndex: this.agentMediaIndex,
      agentMediaUris: this.agentMediaUris.slice(),
      agentVideoResultReady: this.agentVideoResultReady,
      videoCapturePending: this.captureMedia.hasPending('video'),
      cloudVlmConfigured: this.cloudVlmConfigured, cloudVlmStatus: this.cloudVlmStatus,
      subjectScanStatus: this.autoScanMessage,
      gimbal: this.gimbalService().snapshot(),
      faceProbeReport: this.faceProbeReport,
      selectedSubjectOverlay: subjectTask.previewOnly ? (pointingBox === undefined ? [] : [pointingBox]) :
        selectedSubjectOverlay(subject, this.selectedSubjectId)
    };
    result.movieCanCompose = movieSourceReady(result);
    return result;
  }

  private syncMovieSources(): void {
    const sources = this.agentVideoResultReady && this.agentMediaKind === 'video' ? this.agentMediaUris : [];
    const identity = JSON.stringify(sources);
    if (identity === this.movieSourceIdentity) { this.restoreCurrentCachedMovie(); return; }
    this.moviePreparationEpoch++;
    this.movieSourceIdentity = identity;
    this.movieSourceRevision = this.movieFiles.revision(sources);
    this.movieComposer.setSources(sources, this.movieSourceRevision);
    this.movieCachedKey = '';
    this.movieCacheAttemptKey = '';
    const movie = this.movieComposer.snapshot();
    this.restoreCurrentCachedMovie();
    if (movie.busy) this.ensureMoviePolling();
  }

  private restoreCurrentCachedMovie(): void {
    const movie = this.movieComposer.snapshot();
    if (movie.sources.length === 0 || movie.busy || movie.stage !== 'idle' || this.movieCacheAttemptKey === movie.sourceKey) return;
    this.movieCacheAttemptKey = movie.sourceKey;
    const cache = this.movieFiles.loadCompleted(this.outputDirectory, movie.sourceKey);
    if (cache !== undefined && this.movieComposer.restoreCompleted(movie.sources, this.movieSourceRevision, cache.outputPath, cache.durationMs)) {
      this.movieCachedKey = cache.sourceKey;
    }
  }

  async composeMovie(context: common.UIAbilityContext): Promise<void> {
    if (this.moviePreparing) return;
    this.syncMovieSources();
    const before = this.movieComposer.snapshot();
    if (before.busy || before.stage === 'completed') return;
    if (!movieSourceReady(this.snapshot())) throw new Error('请等待本次拍摄完整完成、全部录像取回后再一键成片');
    this.moviePreparing = true;
    const epoch = ++this.moviePreparationEpoch;
    this.emit();
    try {
      const music = await this.movieFiles.prepareMusic(context, this.outputDirectory);
      if (epoch !== this.moviePreparationEpoch) return;
      this.syncMovieSources();
      if (this.movieComposer.snapshot().sourceKey !== before.sourceKey || !movieMediaReady(this.snapshot())) {
        throw new Error('本次素材已变更，请对当前拍摄结果重新一键成片');
      }
      this.movieComposer.start(this.movieFiles.newOutputPath(this.outputDirectory), music);
      this.log('小艺开始本地一键成片，使用自选音轨；保留全部原片');
      this.ensureMoviePolling();
    } finally { this.moviePreparing = false; this.emit(); }
  }

  cancelMovie(): void {
    this.moviePreparationEpoch++;
    this.movieComposer.cancel();
    this.emit();
  }

  private ensureMoviePolling(): void {
    if (this.movieTimer !== undefined) return;
    this.movieTimer = setInterval(() => {
      this.syncMovieSources();
      this.movieComposer.poll();
      this.syncMovieSources();
      const movie = this.movieComposer.snapshot();
      if (movie.stage === 'completed' && movie.sourceKey !== this.movieCachedKey) {
        try {
          this.movieFiles.saveCompleted(this.outputDirectory, movie, this.movieSourceRevision);
          this.movieCachedKey = movie.sourceKey;
          this.log(`本地成片已生成，${(movie.durationMs / 1000).toFixed(1)}秒，使用自选音轨`);
        } catch (error) { this.log(`成片已生成，缓存清单未保存：${asError(error).message}`); }
      }
      if (!movie.busy) {
        clearInterval(this.movieTimer); this.movieTimer = undefined;
        if (movie.stage === 'failed') this.log(`本地成片失败：${movie.error}`);
      }
      this.emit();
    }, 250);
  }

  async saveMovieToGallery(context: common.UIAbilityContext): Promise<void> {
    if (this.movieSaving || this.agentMediaSaving) throw new Error('正在保存素材，请稍候');
    const movie = this.movieComposer.snapshot();
    if (movie.stage !== 'completed' || movie.outputPath.length === 0 || movie.durationMs <= 0) throw new Error('成片尚未制作完成');
    const uri = this.movieFiles.playableUri(movie.outputPath);
    this.movieSaving = true; this.emit();
    try {
      await this.galleryVideoReceiver.save([uri], systemGalleryPort(context));
      this.log('成片已保存至相册，保留原片和对话内预览');
    } finally { this.movieSaving = false; this.emit(); }
  }

  selectAircraft(profileId: string): void {
    if (!this.profileChangesAllowed()) return this.rejectProfileChange('活动会话期间不能切换飞机');
    try {
      this.profiles.select(profileId);
      this.log('已选择目标飞机');
    } catch (error) { this.recordException('选择飞机', asError(error)); }
    this.emit();
  }

  createAircraft(displayName: string, ssid: string, password: string): void {
    if (!this.profileChangesAllowed()) return this.rejectProfileChange('活动会话期间不能新增飞机');
    try {
      this.profiles.create(displayName, ssid, password);
      this.log('已新增飞机档案；请导入验证后的注册资料和该飞机路由状态');
    } catch (error) { this.recordException('新增飞机', asError(error)); }
    this.emit();
  }

  updateSelectedAircraft(displayName: string, ssid: string, password: string): void {
    if (!this.profileChangesAllowed()) return this.rejectProfileChange('活动会话期间不能编辑飞机');
    try {
      this.profiles.updateCredentials(this.profiles.selectedId(), displayName, ssid, password);
      this.log('飞机凭据已保存到应用私有目录');
    } catch (error) { this.recordException('编辑凭据', asError(error)); }
    this.emit();
  }

  importRoutingState(jsonText: string): boolean {
    if (!this.profileChangesAllowed()) return false;
    try {
      this.profiles.importRoutingState(this.profiles.selectedId(), jsonText);
      this.lastErrorLayerValue = '';
      this.lastErrorValue = '';
      this.log('导入路由状态: 完成');
      this.emit();
      return true;
    } catch (error) {
      this.recordException('导入路由状态', asError(error));
      return false;
    }
  }

  rebuildRoutingState(): void {
    if (!this.profileChangesAllowed()) return this.rejectProfileChange('活动会话期间不能重建路由状态');
    try {
      this.profiles.initializeRoutingState(this.profiles.selectedId());
      this.log('路由状态已从 1 重建；先给飞机断电重启再连接，避免飞机仍记住旧计数');
      this.emit();
    } catch (error) {
      this.recordException('重建路由状态', asError(error));
      this.emit();
    }
  }

  importRegistrationProfile(jsonText: string): boolean {
    if (!this.profileChangesAllowed()) return false;
    try {
      this.profiles.importRegistrationProfile(this.profiles.selectedId(), jsonText);
      this.log('导入注册资料: 完成');
      this.emit();
      return true;
    } catch (error) {
      this.recordException('导入注册资料', asError(error));
      return false;
    }
  }

  removeSelectedAircraft(confirmed: boolean): void {
    if (!confirmed || !this.profileChangesAllowed()) return;
    try {
      this.profiles.remove(this.profiles.selectedId());
      this.log('飞机档案已删除');
    } catch (error) { this.recordException('删除飞机', asError(error)); }
    this.emit();
  }

  async connectSelectedAircraft(): Promise<void> {
    const epoch = this.connectionEpoch;
    await this.run<DroneSessionSnapshot>('连接', async () => {
      try {
        const selected = this.profiles.selected();
        if (selected === undefined || !selected.configured || !selected.registrationReady) {
          return failure<DroneSessionSnapshot>(ErrorLayer.HANDSHAKE_REGISTRATION,
            'AIRCRAFT_PROFILE_INCOMPLETE', 'Aircraft credentials or registration profile are incomplete', false);
        }
        if (!selected.routingReady) {
          return failure<DroneSessionSnapshot>(ErrorLayer.HANDSHAKE_REGISTRATION,
            'ROUTING_STATE_REQUIRED',
            'Latest routing sequence state is required; import the state for this aircraft before connecting', false);
        }
        const runtime = this.profiles.runtime(this.profiles.selectedId());
        const localMovie = this.movieComposer?.snapshot();
        const keepLocalResult = localMovie !== undefined &&
          (localMovie.stage !== 'idle' || localMovie.busy || this.moviePreparing) && movieSourceReady(this.snapshot());
        this.flight.resetForAircraftSession();
        this.hoverScanAttempted = false;
        this.selectedSubjectId = undefined;
        this.nativeTasks.resetForAircraftSession();
        this.camera.resetForAircraftSession();
        this.captureMedia.reset();
        this.agentGeneration++;
        this.pendingAgentAction = undefined;
        if (!keepLocalResult) {
          this.agentMediaUri = '';
          this.agentMediaKind = '';
          this.agentMediaUris = [];
          this.agentVideoResultReady = false;
          this.agentMediaIndex = 0;
        }
        this.retireCloseup();
        this.groundDolly?.retireInactive();
        this.agentFeedback = keepLocalResult ? '已保留本地拍摄结果，可继续播放、成片或保存至相册' : '';
        this.wifiProgressValue = '检查目标飞机 Wi-Fi';
        this.emit();
        const selection = await this.wifi.join(runtime, (message: string) => {
          this.wifiProgressValue = message;
          this.emit();
        });
        if (epoch !== this.connectionEpoch) {
          await this.wifi.leave();
          return failure<DroneSessionSnapshot>(ErrorLayer.NETWORK, 'CONNECTION_CANCELLED', '连接已取消');
        }
        this.videoSessionEnabled = true;
        const result = await this.session.connect(runtime, selection);
        if (!result.ok) await this.wifi.leave();
        return result;
      } catch (error) {
        await this.wifi.leave();
        return failure<DroneSessionSnapshot>(ErrorLayer.NETWORK, 'AIRCRAFT_CONNECT_FAILED', asError(error).message);
      }
    });
  }
  async connect(): Promise<void> { await this.connectSelectedAircraft(); }
  async initialize(): Promise<void> {
    await this.run('初始化', async () => {
      const sessionId = this.session.sessionId();
      // The aircraft can provide its first decodable keyframe only after the
      // control connection is usable. Visual actions check previewReady separately.
      const result = await this.session.initialize(15000);
      if (this.session.sessionId() === sessionId) {
        this.connectionRecoveryReason = result.ok ? '' : result.error?.message ?? '连接初始化未完成';
        if (result.ok) this.readyConnectionSession = sessionId;
      }
      return result;
    });
  }

  private previewReady(): boolean {
    const preview = this.video.snapshot();
    const stats = preview.stats;
    return preview.state === 'live' && stats.running && !stats.waitingForKey && !stats.recoveryPaused &&
      stats.lastRenderedAgeMs >= 0 && stats.lastRenderedAgeMs <= 1000;
  }

  private connectionHealthy(): boolean {
    return this.connectionControlReady() && this.previewReady();
  }

  private connectionControlReady(): boolean {
    return !this.connectionRecoveryReason && this.session.isStartupReady?.() === true;
  }

  private canRetryInitialRegistration(state: DroneSessionSnapshot): boolean {
    const telemetry = state.telemetry;
    if (!['registering', 'failed'].includes(state.phase) || state.deviceVerified !== false ||
      this.readyConnectionSession === this.session.sessionId() ||
      telemetry.flight !== undefined || telemetry.task !== undefined || telemetry.camera !== undefined) return false;
    const flight = this.flight.snapshot();
    const camera = this.camera.snapshot();
    const task = this.nativeTasks.snapshot();
    // Missing telemetry is never proof of landing. This narrowly permits a new
    // handshake before this session has ever established control or issued an action.
    return flight.takeoffSent === false && flight.takeoffAcknowledged === false && flight.nativeTaskMayFly === false &&
      flight.movementActive === false && flight.landRequested === false && flight.landSent === false &&
      flight.landAcknowledged === false && flight.nativeStartedAtMs === undefined &&
      camera.operationActive === false && camera.recordingRequested === false &&
      task.busy === false && task.prepared === false && task.startedAtMs === undefined &&
      this.nativeTasks.activeOrUnknown() === false;
  }

  async ensureReadyConnection(): Promise<void> {
    if (this.connectionAttempt !== undefined) return this.connectionAttempt;
    if (this.busyValue) return;
    const attempt = this.establishReadyConnection();
    this.connectionAttempt = attempt;
    this.emit();
    try { await attempt; }
    finally {
      if (this.connectionAttempt === attempt) this.connectionAttempt = undefined;
      this.emit();
    }
  }

  private async establishReadyConnection(): Promise<void> {
    const epoch = this.connectionEpoch;
    const state = this.session.snapshot();
    const phase = state.phase;
    const failedExistingSession = phase === 'failed' &&
      (state.transport !== undefined || state.deviceVerified || state.telemetry.flight !== undefined);
    if (phase === 'ready' || failedExistingSession) {
      if (phase === 'ready' && this.connectionHealthy()) return;
      await this.recoverGroundedConnection(epoch);
      return;
    }
    if (phase === 'disconnected' || phase === 'failed') await this.connectSelectedAircraft();
    if (epoch !== this.connectionEpoch) return;
    if (!this.busyValue && this.session.snapshot().phase === 'registering') {
      await this.initialize();
      if (epoch === this.connectionEpoch && !this.connectionHealthy() && !this.busyValue &&
        this.session.snapshot().phase === 'registering') {
        await this.recoverGroundedConnection(epoch);
      }
    }
  }

  private async recoverGroundedConnection(epoch: number): Promise<void> {
    const state = this.session.snapshot();
    const telemetry = state.telemetry;
    const camera = this.camera.snapshot();
    const groundedIdle = (telemetry.flightAgeMs ?? Infinity) <= 1000 &&
      telemetry.flight?.airborne === false && telemetry.flight.motorsOn === false &&
      (telemetry.cameraAgeMs ?? Infinity) <= 1000 && telemetry.camera?.recordingCandidate === false &&
      !camera.recordingRequested && !camera.operationActive && !this.flight.snapshot().movementActive &&
      !this.nativeTasks.activeOrUnknown();
    if (this.busyValue || (!groundedIdle && !this.canRetryInitialRegistration(state))) {
      this.agentFeedback = '连接尚未就绪；请确认落地停桨、录像和任务结束后，再点击连接飞机恢复';
      this.log(this.agentFeedback); this.emit(); return;
    }
    this.log(`${groundedIdle ? '地面重建连接' : '初始注册未完成，重新握手'}：` +
      `${this.connectionRecoveryReason || '图传或飞行、任务、相机状态未就绪'}`);
    this.cancelOperations();
    this.videoSessionEnabled = false;
    this.setVideoSession('', true);
    // No flight, task or camera command is replayed. A new handshake resets both
    // the aircraft stream session and our decoder's retained configuration.
    await this.session.disconnect();
    if (epoch !== this.connectionEpoch) return;
    await this.connectSelectedAircraft();
    if (epoch !== this.connectionEpoch) return;
    if (!this.busyValue && this.session.snapshot().phase === 'registering') await this.initialize();
  }

  private async pollAutoSubjectScan(): Promise<void> {
    if (this.subjectSearch?.snapshot().active === true) return;
    const flight = this.flight.snapshot();
    if (this.autoScanGeneration !== flight.generation) {
      this.autoScanGeneration = flight.generation;
      this.autoScanHoverSince = undefined;
      this.autoScanFailures = 0; this.autoScanRetryAt = 0;
      this.autoScanMessage = '起飞悬停后自动扫描主体';
    }
    if (this.autoScanRunning) return;
    const state = this.session.snapshot();
    const camera = this.camera.snapshot();
    const planning = this.latestAgentRequestId.length > 0 && this.latestAgentRequestId !== this.acceptedAgentRequestId;
    const gate = `扫描条件：轮次=${flight.generation}，本轮请求=${this.autoScanRequestedGeneration === flight.generation}，` +
      `飞行=${state.telemetry.flight?.modeRaw ?? '无'}/${(state.telemetry.flightAgeMs ?? Infinity) <= 1000}，` +
      `任务=${state.telemetry.task?.payloadHex ?? '无'}/${(state.telemetry.taskAgeMs ?? Infinity) <= 1000}，` +
      `扫描位=${state.telemetry.subject?.scanStateRaw ?? '无'}，候选=${state.telemetry.subject?.candidateCount ?? '无'}，` +
      `跟踪=${state.telemetry.subject?.tracking === true}，原生占用=${flight.nativeTaskMayFly === true}，` +
      `忙=${this.busyValue}，模型等待=${planning}，录像请求=${camera.recordingRequested}，` +
      `相机操作=${camera.operationActive}，录制=${state.telemetry.camera?.recordingCandidate}，` +
      `降落=${flight.landRequested === true || flight.landSent === true}，` +
      `起飞请求/确认=${flight.takeoffSent}/${flight.takeoffAcknowledged}，` +
      `空中/电机=${state.telemetry.flight?.airborne ?? '未知'}/${state.telemetry.flight?.motorsOn ?? '未知'}，` +
      `连接/身份=${state.phase}/${state.deviceVerified}，` +
      `链路/图传新鲜=${(state.downlinkAgeMs ?? Infinity) <= 1000}/${(state.videoAgeMs ?? Infinity) <= 1000}，` +
      `聆听=${this.speech.isListeningOnce()}，扫描失败次数=${this.autoScanFailures}`;
    if (gate !== this.autoScanGateLog) { this.autoScanGateLog = gate; this.log(gate); }
    if (state.phase !== 'ready' || ((state.telemetry.flightAgeMs ?? Infinity) <= 1000 &&
      state.telemetry.flight?.airborne === false && state.telemetry.flight.motorsOn === false)) {
      this.autoScanHoverSince = undefined;
      this.autoScanMessage = '起飞悬停后自动扫描主体';
      return;
    }
    if (flight.landRequested || flight.landSent) {
      this.autoScanHoverSince = undefined;
      this.autoScanMessage = '降落中，主体扫描已停止';
      return;
    }
    const subject = state.telemetry.subject;
    if (subject?.tracking) {
      this.autoScanHoverSince = undefined;
      this.autoScanMessage = `正在跟踪主体 #${trackedSubjectId(subject)}`;
      return;
    }
    const cameraIdle = (state.telemetry.cameraAgeMs ?? Infinity) <= 1000 &&
      state.telemetry.camera?.recordingCandidate === false && !camera.recordingRequested;
    if (this.busyValue || planning || this.pendingAgentAction !== undefined || this.demoStage !== 'closed' ||
      camera.operationActive || this.speech.isListeningOnce() || !cameraIdle ||
      !flight.takeoffAcknowledged || !this.isOrdinarySubjectHover(state, flight)) {
      this.autoScanHoverSince = undefined;
      return;
    }
    const task = state.telemetry.task;
    const scanning = subject?.scanStateRaw === 1 || (subject?.scanStateRaw === undefined &&
      this.hoverScanAttempted && subject?.candidateCount !== undefined);
    if (this.autoScanRequestedGeneration === flight.generation && scanning && task?.phaseRaw === 0 && task.modeRaw === 0) {
      this.hoverScanAttempted = true;
      this.autoScanHoverSince = undefined;
      this.autoScanFailures = 0;
      this.autoScanRetryAt = 0;
      this.autoScanMessage = '主体扫描中，说出你想选谁';
      return;
    }
    if (this.autoScanFailures >= 3) return;
    const now = Date.now();
    if (now < this.autoScanRetryAt) return;
    this.autoScanHoverSince = this.autoScanHoverSince ?? now;
    this.autoScanMessage = '悬停已确认，正在准备主体扫描…';
    if (now - this.autoScanHoverSince < 2000) return;
    this.autoScanRunning = true;
    try {
      await this.run<string>('自动主体扫描', async (token: CancellationToken) => {
        const result = await this.requestHoverSubjectScan(token, true);
        if (result.ok) this.autoScanRequestedGeneration = flight.generation;
        this.autoScanMessage = result.ok ? '主体扫描已请求，等待候选回报' :
          result.error?.message ?? '主体扫描未确认';
        this.autoScanFailures++;
        this.autoScanRetryAt = Date.now() + 5000;
        return result;
      });
    } finally {
      this.autoScanRunning = false;
      this.autoScanHoverSince = undefined;
    }
  }

  private isOrdinarySubjectHover(state: DroneSessionSnapshot, flight: FlightCommandSnapshot): boolean {
    const telemetry = state.telemetry;
    const task = telemetry.task;
    return state.phase === 'ready' && state.deviceVerified && (state.downlinkAgeMs ?? Infinity) <= 1000 &&
      (state.videoAgeMs ?? Infinity) <= 1000 && flight.takeoffSent && !flight.nativeTaskMayFly &&
      !flight.movementActive && !flight.landRequested && !flight.landSent && !this.nativeTasks.activeOrUnknown() &&
      (telemetry.flightAgeMs ?? Infinity) <= 1000 && telemetry.flight?.modeRaw === 6 &&
      telemetry.flight.airborne && telemetry.flight.motorsOn && task !== undefined &&
      ((task.phaseRaw === 0 && task.modeRaw === 0) || ([0, 5].includes(task.phaseRaw) && task.modeRaw === 9)) &&
      (telemetry.taskAgeMs ?? Infinity) <= 1000;
  }

  async startHoverSubjectScan(): Promise<void> {
    await this.run<string>('开始主体扫描', (token: CancellationToken) => this.requestHoverSubjectScan(token));
  }

  private async requestHoverSubjectScan(token: CancellationToken, restart: boolean = false,
    operationDeadlineMs?: number, isCurrent: () => boolean = (): boolean => true): Promise<OperationResult<string>> {
      if (!isCurrent()) return failure<string>(ErrorLayer.TASK, 'SUBJECT_CANCELLED', '主体扫描已取消或确认已过期');
      if (this.hoverScanAttempted && !restart) {
        return failure<string>(ErrorLayer.TASK, 'SUBJECT_SCAN_ALREADY_ATTEMPTED', '本次连接已发送过扫描请求，请查看候选列表');
      }
      const deadline = Math.min(Date.now() + 2000, operationDeadlineMs ?? Infinity);
      let manualTask = false;
      let waited = false;
      while (true) {
        if (token.isCancelled() || !isCurrent()) {
          return failure<string>(ErrorLayer.TASK, 'SUBJECT_CANCELLED', '主体扫描已取消');
        }
        const state = this.session.snapshot();
        const flight = this.flight.snapshot();
        const telemetry = state.telemetry;
        if (!this.isOrdinarySubjectHover(state, flight)) {
          // Takeoff handover is not instantaneous: the aircraft may still report a
          // transition state a few seconds after the takeoff acknowledgement. Wait out
          // the remaining budget instead of failing the request on the first sample;
          // the condition itself is never relaxed.
          if (Date.now() >= deadline) {
            return failure<string>(ErrorLayer.TASK, 'SUBJECT_HOVER_REQUIRED', '请普通起飞并保持悬停，确认视频和飞行状态持续更新');
          }
          if (!waited) {
            waited = true;
            this.log(`自动主体扫描：悬停尚未就绪，等待至多${Math.max(0, deadline - Date.now())}ms，` +
              `模式=${telemetry.flight?.modeRaw ?? '未知'}，任务=${telemetry.task?.payloadHex ?? '未知'}`);
          }
          await new Promise<void>((resolve: () => void) => setTimeout(resolve, 100));
          continue;
        }
        const count = telemetry.subject?.candidateCount;
        manualTask = telemetry.task !== undefined && [0, 5].includes(telemetry.task.phaseRaw) && telemetry.task.modeRaw === 9;
        const stoppedScan = restart && telemetry.subject?.scanStateRaw === 0;
        if (!manualTask && count === undefined && !stoppedScan) {
          return failure<string>(ErrorLayer.TASK, 'SUBJECT_SCAN_BASELINE', '尚未收到有效候选状态');
        }
        if (!manualTask && (count ?? 0) > 0 && !restart) return success('飞机已回传候选，请查看实时视频下方的列表');
        if (Date.now() >= deadline) break;
        await new Promise<void>((resolve: () => void) => setTimeout(resolve, 100));
      }
      if (operationDeadlineMs !== undefined && Date.now() >= operationDeadlineMs) {
        return failure<string>(ErrorLayer.TASK, 'SUBJECT_SCAN_TIMEOUT', '自动寻人已达到总时限');
      }
      this.hoverScanAttempted = true;
      if (token.isCancelled() || !isCurrent()) return failure<string>(ErrorLayer.TASK, 'SUBJECT_CANCELLED', '主体扫描已取消或确认已过期');
      if (manualTask || restart) {
        const requested = Date.now();
        const sessionId = this.session.sessionId();
        const stopped = await this.session.requestNative(0x92, 0x23, 0x15, new Uint8Array(0),
          Math.min(1000, (operationDeadlineMs ?? Infinity) - Date.now()), token);
        if (token.isCancelled() || !isCurrent() || stopped === undefined || stopped.length !== 1 || stopped[0] !== 0) {
          return failure<string>(ErrorLayer.TASK, 'SUBJECT_STOP_UNCONFIRMED', '飞机未确认进入可选人状态');
        }
        const scanDeadline = Math.min(Date.now() + 4000, operationDeadlineMs ?? Infinity);
        while (!token.isCancelled() && isCurrent() && this.session.sessionId() === sessionId && Date.now() < scanDeadline) {
          const state = this.session.snapshot();
          const task = state.telemetry.task;
          const subject = state.telemetry.subject;
          if (this.isOrdinarySubjectHover(state, this.flight.snapshot()) && task?.phaseRaw === 0 && task.modeRaw === 0 &&
            task.observedAtMs >= requested && subject?.scanStateRaw === 1 && (subject.scanObservedAt ?? -1) >= requested) {
            return success('候选扫描已开启，点候选编号选中主体');
          }
          await new Promise<void>((resolve: () => void) => setTimeout(resolve, 100));
        }
        return failure<string>(ErrorLayer.TASK, 'SUBJECT_SCAN_UNCONFIRMED', '未收到任务空闲和扫描开启回报，暂不能选人');
      }
      const reply = await this.session.requestNative(0x92, 0x0a, 0xba, new Uint8Array([1, 3, 0]),
        Math.min(1000, (operationDeadlineMs ?? Infinity) - Date.now()), token);
      if (token.isCancelled() || !isCurrent()) return failure<string>(ErrorLayer.TASK, 'SUBJECT_CANCELLED', '主体扫描已取消');
      if (reply === undefined || reply.length !== 1 || reply[0] !== 0) {
        return failure<string>(ErrorLayer.TASK, 'SUBJECT_SCAN_UNCONFIRMED', '飞机未确认扫描请求，请查看后续候选回传');
      }
      return success('飞机已确认扫描请求，是否识别到主体以候选回传为准');
  }

  async selectSubject(targetId?: number): Promise<void> {
    await this.run<string>(targetId === undefined ? '取消主体' : `选择主体 #${targetId}`,
      (token: CancellationToken) => this.requestSubjectSelection(token, targetId));
  }

  async selectVlmSubject(frame: VlmFrame, id: number, generation: number): Promise<void> {
    let selectionError = '已有操作执行中，请稍后重试';
    await this.run<string>(`视觉选择主体 #${id}`, async (token: CancellationToken) => {
      const state = this.session.snapshot();
      const flight = this.flight.snapshot();
      if (!canApplyVlmSelection(frame, id, this.session.sessionId(), generation, flight.generation, Date.now()) ||
        !this.isOrdinarySubjectHover(state, flight) ||
        (state.telemetry.subject?.scanStateRaw !== 1 && !state.telemetry.subject?.tracking) ||
        trackedSubjectId(state.telemetry.subject) !== frame.currentSubjectId) {
        selectionError = '锁定状态已变化或样本已过期，请重新说一次';
        return failure<string>(ErrorLayer.TASK, 'VLM_STALE', selectionError);
      }
      const result = await this.requestSubjectSelection(token, id);
      selectionError = result.ok ? '' : result.error?.message ?? '未确认主体选择';
      return result;
    });
    if (selectionError.length > 0) throw new Error(selectionError);
  }

  private async requestSubjectSelection(token: CancellationToken, targetId?: number,
    operationDeadlineMs?: number, isCurrent: () => boolean = (): boolean => true): Promise<OperationResult<string>> {
      if (!isCurrent()) return failure<string>(ErrorLayer.TASK, 'SUBJECT_CANCELLED', '主体操作已取消或确认已过期');
      const state = this.session.snapshot();
      const telemetry = state.telemetry;
      const subject = telemetry.subject;
      const flight = this.flight.snapshot();
      if (targetId !== undefined && telemetry.task !== undefined &&
        [0, 5].includes(telemetry.task.phaseRaw) && telemetry.task.modeRaw === 9) {
        return failure<string>(ErrorLayer.TASK, 'SUBJECT_SCAN_REQUIRED', '请先点开始主体扫描，等飞机进入可选人状态后再选择');
      }
      const idle = telemetry.task?.phaseRaw === 0 && (telemetry.taskAgeMs ?? Infinity) <= 1000;
      const demoSelection = this.demoStage === 'starting' && targetId !== undefined && targetId === this.demoCandidate?.id;
      const hover = (this.hoverScanAttempted || demoSelection) && this.isOrdinarySubjectHover(state, flight) &&
        (targetId !== undefined || subject?.tracking === true);
      if (!this.session.isReliableLinkFresh() || flight.landRequested || flight.landSent || flight.movementActive ||
        this.nativeTasks.activeOrUnknown() || (!idle && !hover)) {
        return failure<string>(ErrorLayer.TASK, 'SUBJECT_CONTEXT', '需要新鲜连接，且任务空闲或已开启普通悬停扫描');
      }
      const requested = Date.now();
      if (operationDeadlineMs !== undefined && requested >= operationDeadlineMs) {
        return failure<string>(ErrorLayer.TASK, 'SUBJECT_SELECTION_TIMEOUT', '自动寻人已达到总时限');
      }
      if (targetId !== undefined && (!Number.isInteger(targetId) || targetId < 0 || targetId > 255 ||
        subject === undefined || subject.detectionAt === undefined || requested - subject.detectionAt > 500 ||
        !subject.candidates.some(candidate => candidate.id === targetId))) {
        return failure<string>(ErrorLayer.TASK, 'SUBJECT_STALE', '候选已过期或编号不受支持，请等候新的候选框');
      }
      const payload = targetId === undefined ? new Uint8Array([1, 3, 0]) : new Uint8Array([1, 5, targetId]);
      this.selectedSubjectId = undefined;
      const reply = await this.session.requestNative(0x92, 0x0a, 0xba, payload,
        Math.min(1000, (operationDeadlineMs ?? Infinity) - Date.now()), token);
      if (token.isCancelled() || !isCurrent()) return failure<string>(ErrorLayer.TASK, 'SUBJECT_CANCELLED', '主体操作已取消或确认已过期');
      if (reply === undefined || reply.length !== 1 || reply[0] !== 0) {
        return failure<string>(ErrorLayer.TASK, 'SUBJECT_UNCONFIRMED', '飞机未确认主体操作');
      }
      if (targetId === undefined) return success('飞机已确认取消请求');
      const deadline = Date.now() + 2000;
      while (!token.isCancelled() && isCurrent() && this.session.isReliableLinkFresh() && Date.now() < deadline) {
        const latest = this.session.snapshot().telemetry.subject;
        if (latest !== undefined && (latest.detectionAt ?? -1) >= requested &&
          (latest.trackingAt ?? -1) >= requested && latest.selectedIdCandidate === targetId &&
          latest.overlay.length === 1 && latest.overlay[0].id === targetId) {
          this.selectedSubjectId = targetId;
          return success('已收到匹配编号的跟踪框，请核对实际主体。飞行跟随需单独启动');
        }
        await new Promise<void>((resolve: () => void) => setTimeout(resolve, 50));
      }
      if (token.isCancelled() || !isCurrent()) return failure<string>(ErrorLayer.TASK, 'SUBJECT_CANCELLED', '主体操作已取消或确认已过期');
      return failure<string>(ErrorLayer.TASK, 'SUBJECT_TRACK_UNCONFIRMED', '飞机已确认选择请求，但尚未回传匹配编号的跟踪框');
  }
  // Experiment only: measures whether on-device face comparison can tell the roster
  // apart in real drone frames. It never changes the selection path or flight state.
  async runFaceProbe(label: string = '小袁'): Promise<void> {
    if (this.busyValue) { this.faceProbeReport = '当前操作未结束，请稍后再试'; this.emit(); return; }
    if (this.video.snapshot().state !== 'live') {
      this.faceProbeReport = '实时图传尚未就绪，请等画面稳定后再试'; this.emit(); return;
    }
    this.faceProbeReport = '正在取帧…'; this.emit();
    try {
      const frame = await this.captureVlmFrame(undefined, undefined, undefined, true);
      const rgba = frame.rgba;
      if (rgba === undefined) throw new Error('取帧未返回原始像素');
      const candidates = frame.candidates;
      if (candidates.length === 0) throw new Error('当前画面没有候选人体，请等飞机看到人');
      this.faceProbeReport = `正在加载『${label}』的参考照片…`; this.emit();
      const reference = await this.referencePhotos.read(label);
      if (reference === undefined) throw new Error('参考照片不可用');
      const comma = reference.indexOf(',');
      if (comma < 0) throw new Error('参考照片编码异常');
      const jpeg = new util.Base64Helper().decodeSync(reference.substring(comma + 1));
      await this.faceProbe.loadReference(label, jpeg);
      this.faceProbeReport = `已取得 ${candidates.length} 个候选，正在比对…`; this.emit();
      const report = await this.faceProbe.run({ rgba: rgba, width: frame.width, height: frame.height }, candidates);
      this.faceProbeReport = formatProbeReport(report);
    } catch (error) {
      this.faceProbeReport = `人脸比对实验失败：${asError(error).message}`;
    } finally {
      this.log(`人脸比对实验：${this.faceProbeReport.replace(/\n/g, ' / ')}`);
      this.emit();
    }
  }

  async disconnect(): Promise<void> {
    this.connectionEpoch++;
    this.captureMedia.reset();
    this.videoSessionEnabled = false;
    this.setVideoSession('', true);
    this.cancelOperations();
    await this.run('断开', async () => {
      await this.stopAutoCompositionBeforeLanding();
      if (this.nativeTasks.activeOrUnknown()) this.recordResult('停止原生任务', await this.nativeTasks.stop());
      const result = await this.flight.foregroundOnlySafetyShutdown();
      await this.wifi.leave();
      this.wifiProgressValue = '已断开并清理 Wi-Fi 候选配置';
      return result;
    }, false);
  }
  async takeoffConfirmed(automaticComposition: boolean = true): Promise<void> {
    if (this.busyValue) { this.log('当前操作未结束，未排队起飞'); this.emit(); return; }
    const current = this.flight.snapshot();
    if (current.takeoffSent || current.nativeTaskMayFly || current.landRequested) {
      const reset = this.flight.prepareGroundedCycle(true);
      if (!reset.ok) { this.recordResult('准备重飞', reset); return; }
      this.nativeTasks.resetAfterGroundedCycle();
      this.camera.resetAfterGroundedCycle();
      this.hoverScanAttempted = false;
      this.selectedSubjectId = undefined;
      this.session.clearSubjectObservation();
    }
    // The cycle reset is synchronous; run now allocates a token for the new generation.
    const composition = this.autoComposition;
    const eligible = automaticComposition && composition !== undefined && !this.nativeTasks.snapshot().prepared &&
      this.groundDolly?.snapshot().active !== true && this.closeupSequence?.snapshot().active !== true;
    const connectionEpoch = this.connectionEpoch;
    const generation = this.flight.snapshot().generation;
    const sessionId = eligible ? this.session.sessionId() : undefined;
    const sessionGeneration = eligible ? this.session.snapshot().generation : undefined;
    let acknowledged = false;
    await this.run('起飞请求', async (token: CancellationToken) => {
      const result = await this.flight.takeoff(true, token);
      acknowledged = result.ok && !token.isCancelled();
      return result;
    });
    if (eligible && acknowledged && connectionEpoch === this.connectionEpoch && this.session.sessionId() === sessionId &&
      this.session.snapshot().generation === sessionGeneration && this.flight.snapshot().generation === generation) {
      await this.composeHalfBody(true);
    }
  }

  async composeHalfBody(waitForTakeoffHover: boolean = false): Promise<OperationResult<string>> {
    return this.runHalfBodyComposition(waitForTakeoffHover);
  }

  private async runHalfBodyComposition(waitForTakeoffHover: boolean,
    checkSubjectOwner?: () => void): Promise<OperationResult<string>> {
    checkSubjectOwner?.();
    const composition = this.autoComposition;
    const native = this.nativeTasks.snapshot();
    const camera = this.camera?.snapshot();
    const subjectTask = this.groundDolly?.snapshot();
    const ownsComposition = checkSubjectOwner !== undefined && subjectTask?.stage === 'composing';
    if (this.compositionWork !== undefined || this.busyValue || native.busy || native.prepared || native.activeOrUnknown ||
      this.pendingAgentAction !== undefined || (subjectTask?.active === true && !ownsComposition) ||
      this.closeupSequence?.snapshot().active === true || this.subjectSearch?.snapshot().active === true ||
      camera?.operationActive === true || camera?.recordingRequested === true || this.isGimbalActionActive() ||
      ((this.latestAgentRequestId?.length ?? 0) > 0 && this.latestAgentRequestId !== this.acceptedAgentRequestId)) {
      return failure(ErrorLayer.TASK, 'COMPOSITION_CONTEXT_BUSY', '当前有其他操作或拍摄任务，请完成后再构图');
    }
    if (!waitForTakeoffHover) {
      const state = this.session.snapshot();
      const flight = this.flight.snapshot();
      if ((state.telemetry.flightAgeMs ?? Infinity) <= 1000 &&
        (state.telemetry.flight?.modeRaw === 26 || state.telemetry.subject?.tracking === true)) {
        return failure(ErrorLayer.FLIGHT, 'COMPOSITION_TRACKING_ACTIVE', '请先结束当前跟踪，再在普通悬停时构图');
      }
      if (!flight.takeoffAcknowledged || !this.session.isReliableLinkFresh() || !this.isOrdinarySubjectHover(state, flight)) {
        return failure(ErrorLayer.FLIGHT, 'COMPOSITION_HOVER_REQUIRED', '请先普通起飞并稳定悬停，再进行自动构图');
      }
    }
    const sessionId = this.session.sessionId();
    const sessionGeneration = this.session.snapshot().generation;
    const flightGeneration = this.flight.snapshot().generation;
    const controlGeneration = this.agentGeneration;
    const check = (): void => {
      checkSubjectOwner?.();
      if (this.session.sessionId() !== sessionId || this.session.snapshot().generation !== sessionGeneration ||
        this.flight.snapshot().generation !== flightGeneration || this.agentGeneration !== controlGeneration ||
        !this.session.isReliableLinkFresh()) throw new Error('自动构图准备已取消或飞机状态已变化');
    };
    let result = failure<string>(ErrorLayer.TASK, 'COMPOSITION_UNAVAILABLE', '当前操作未结束，自动构图未开始');
    this.compositionSelection = undefined;
    const work = (async (): Promise<void> => {
      try {
        await this.waitForCompositionPeople(check);
        check();
      } catch (error) {
        result = failure<string>(ErrorLayer.TASK, 'COMPOSITION_PEOPLE_UNCONFIRMED', asError(error).message);
        this.recordResult('自动构图前寻人', result);
        this.emit();
        return;
      }
      await this.run<string>('半身自动构图', async (token: CancellationToken) => {
        check();
        result = await composition.compose(token, (validate: () => void) => this.restoreCompositionSubjectScan(token, validate), check);
        return result;
      }, true, false);
    })();
    this.compositionWork = work;
    try { await work; return result; }
    finally { if (this.compositionWork === work) this.compositionWork = undefined; }
  }

  private async waitForCompositionView(check: () => void, deadlineMs: number, afterMs: number = 0): Promise<SubjectBox[]> {
    while (Date.now() < deadlineMs) {
      check();
      const state = this.session.snapshot();
      const subject = state.telemetry.subject;
      const observedAt = subject?.detectionAt ?? -1;
      const now = Date.now();
      const age = now - observedAt;
      const preview = this.video.snapshot();
      if (this.isOrdinarySubjectHover(state, this.flight.snapshot()) && this.compositionCameraIdle(state) &&
        !this.busyValue && preview.state === 'live' && preview.stats.running && !preview.stats.waitingForKey &&
        !preview.stats.recoveryPaused && now - preview.stats.lastRenderedAgeMs >= afterMs &&
        preview.stats.lastRenderedAgeMs >= 0 && preview.stats.lastRenderedAgeMs <= 500 &&
        subject !== undefined && (subject.candidates.length > 0 || subject.scanStateRaw === 1) &&
        observedAt >= afterMs && age >= 0 && age <= 500) return subject.candidates;
      await this.pollAutoSubjectScan();
      await new Promise<void>((resolve: () => void) => setTimeout(resolve, 50));
    }
    check();
    throw new Error('未取得悬停后新鲜的画面和人体候选，未开始自动构图');
  }

  private async waitForCompositionPeople(check: () => void): Promise<void> {
    this.compositionPresenceMessage = '正在确认画面里是否有人';
    this.emit();
    try {
      const startedAt = Date.now();
      if ((await this.waitForCompositionView(check, startedAt + 12000, startedAt)).length > 0) return;
      check();
      let settledAt = 0;
      const search = new AutoSubjectSearch((): void => {
        if (this.subjectSearch !== search) return;
        const stage = search.snapshot().stage;
        this.compositionPresenceMessage = stage === 'turning' ? '画面里没人，正在原地转向寻人' : '正在寻找能入画的人';
        this.emit();
      });
      this.subjectSearch = search;
      try {
        await search.find({
          isCurrent: (): boolean => { try { check(); return true; } catch (_) { return false; } },
          settle: async (deadline: number): Promise<void> => { settledAt = await this.settleSubjectSearch(check, deadline); },
          inspect: async (deadline: number): Promise<SubjectSearchResult> => {
            const candidates = await this.waitForCompositionView(check, Math.min(deadline, Date.now() + 3500), settledAt);
            return candidates.length > 0 ? { status: 'found', subjectId: candidates[0].id } : { status: 'not_found' };
          },
          turn: (seconds: number, deadline: number): Promise<void> => this.turnForSubjectSearch(seconds, check, deadline)
        });
      } finally {
        if (this.subjectSearch === search) this.subjectSearch = undefined;
      }
    } finally {
      this.compositionPresenceMessage = undefined;
      this.emit();
    }
  }

  private async prepareSubjectTaskComposition(checkSubjectOwner?: () => void): Promise<boolean> {
    checkSubjectOwner?.();
    const telemetry = this.session.snapshot().telemetry;
    const subject = telemetry.subject;
    const age = Date.now() - (subject?.detectionAt ?? -Infinity);
    const freshEmpty = subject?.candidateCount === 0 && !subject.tracking && age >= 0 && age <= 500;
    if (this.currentCompositionSelection()?.ready === true && !freshEmpty) return false;
    if (telemetry.flight?.modeRaw === 26 || telemetry.subject?.tracking === true) {
      this.ensureDollyHoverReady();
      let release = failure<string>(ErrorLayer.TASK, 'COMPOSITION_TRACK_RELEASE', '当前操作未结束，尚未解除主体跟踪');
      await this.run<string>('自动构图前解除跟踪', async (token: CancellationToken) => {
        checkSubjectOwner?.();
        const isCurrent = (): boolean => {
          try { checkSubjectOwner?.(); return !token.isCancelled(); }
          catch (_) { return false; }
        };
        release = await this.requestSubjectSelection(token, undefined, Date.now() + 4000, isCurrent);
        return release;
      }, true, false);
      checkSubjectOwner?.();
      agentResult(release);
    }
    const result = await this.runHalfBodyComposition(true, checkSubjectOwner);
    checkSubjectOwner?.();
    agentResult(result);
    if (this.currentCompositionSelection()?.ready !== true) throw new Error('构图后的主体扫描尚未恢复，请稍后重试');
    return true;
  }

  private currentCompositionSelection(): CompositionSelection | undefined {
    const selection = this.compositionSelection;
    if (selection !== undefined && this.session.snapshot().generation === selection.sessionGeneration &&
      this.flight.snapshot().generation === selection.flightGeneration) return selection;
    return undefined;
  }

  private completeCompositionScanIfReady(selection: CompositionSelection): boolean {
    const state = this.session.snapshot();
    const telemetry = state.telemetry;
    const subject = telemetry.subject;
    const now = Date.now();
    const detectionAge = now - (subject?.detectionAt ?? -Infinity);
    const preview = this.video.snapshot();
    const stats = preview.stats;
    const hoverAt = telemetry.flight?.observedAtMs ?? -1;
    const scanAt = subject?.scanObservedAt ?? -1;
    if (!this.isOrdinarySubjectHover(state, this.flight.snapshot()) || subject?.tracking !== false ||
      hoverAt < selection.afterMs || !this.compositionCameraIdle(state) ||
      telemetry.task?.phaseRaw !== 0 || telemetry.task.modeRaw !== 0 || telemetry.task.observedAtMs < selection.afterMs ||
      (telemetry.camera?.observedAtMs ?? -1) < selection.afterMs ||
      subject.scanStateRaw !== 1 || scanAt < selection.afterMs) return false;
    // A detection pushed during the transition out of tracking can still contain only the old subject.
    const sceneAfter = selection.scanReadyAt ?? Math.max(hoverAt, scanAt);
    selection.scanReadyAt = sceneAfter;
    if ((subject.detectionAt ?? -1) < sceneAfter || detectionAge < 0 || detectionAge > 500 ||
      preview.state !== 'live' || !stats.running || stats.waitingForKey || stats.recoveryPaused ||
      !Number.isSafeInteger(stats.decoderEpoch) || !Number.isFinite(stats.lastRenderedAgeMs) ||
      stats.lastRenderedAgeMs < 0 || stats.lastRenderedAgeMs > 1000 || now - stats.lastRenderedAgeMs < sceneAfter ||
      stats.renderedFrames <= (stats.decoderEpoch === selection.decoderEpoch ? selection.renderedFrames : 0)) return false;
    this.hoverScanAttempted = true;
    this.autoScanRequestedGeneration = selection.flightGeneration;
    this.autoScanFailures = 0;
    this.autoScanRetryAt = 0;
    this.autoScanMessage = '主体扫描中，说出你想选谁';
    selection.afterMs = sceneAfter;
    selection.ready = true;
    this.log(`构图后主体扫描已恢复：候选=${subject.candidates.map((box: SubjectBox) => box.id).join(',') || '无'}，` +
      `候选时间=${subject.detectionAt}，解码轮次=${stats.decoderEpoch}`);
    return true;
  }

  private compositionCameraIdle(state: DroneSessionSnapshot): boolean {
    const camera = this.camera?.snapshot();
    return (state.telemetry.cameraAgeMs ?? Infinity) <= 1000 && state.telemetry.camera?.recordingCandidate === false &&
      camera?.recordingRequested !== true && camera?.operationActive !== true;
  }

  private async restoreCompositionSubjectScan(token: CancellationToken, checkComposition: () => void): Promise<void> {
    checkComposition();
    const state = this.session.snapshot();
    const preview = this.video.snapshot();
    const selection: CompositionSelection = { sessionGeneration: state.generation,
      flightGeneration: this.flight.snapshot().generation, afterMs: Date.now() + 1, decoderEpoch: preview.stats.decoderEpoch,
      renderedFrames: preview.stats.renderedFrames, ready: false };
    this.compositionSelection = selection;
    this.selectedSubjectId = undefined;
    this.pointingAnchor = undefined;
    const deadline = selection.afterMs + 9000;
    const isCurrent = (): boolean => {
      try { checkComposition(); } catch (_) { return false; }
      return Date.now() < deadline && this.compositionCameraIdle(this.session.snapshot());
    };
    let hoverSince: number | undefined;
    let scanRequested = false;
    if (state.telemetry.flight?.modeRaw === 26 || state.telemetry.subject?.tracking === true) {
      this.log('构图后主体扫描：正在解除构图跟踪');
      const released = await this.requestSubjectSelection(token, undefined, deadline, isCurrent);
      if (!released.ok) {
        this.log(`构图后解除跟踪未确认：${released.error?.message ?? '未知原因'}`);
        throw new Error('解除跟踪未确认，请点击「取消主体」后重试');
      }
    }
    while (isCurrent()) {
      const current = this.session.snapshot();
      const subject = current.telemetry.subject;
      if (this.completeCompositionScanIfReady(selection)) return;
      if (this.isOrdinarySubjectHover(current, this.flight.snapshot()) && subject?.tracking === false &&
        (current.telemetry.flight?.observedAtMs ?? -1) >= selection.afterMs) {
        hoverSince = hoverSince ?? Date.now();
        const scanObserved = subject.scanStateRaw === 1 && (subject.scanObservedAt ?? -1) >= selection.afterMs;
        const knownStoppedScan = subject.scanStateRaw === 0 && (subject.scanObservedAt ?? -1) >= selection.afterMs;
        const canScan = knownStoppedScan || subject.candidateCount !== undefined || current.telemetry.task?.modeRaw === 9;
        if (!scanObserved && !scanRequested && canScan && Date.now() - hoverSince >= 600) {
          scanRequested = true;
          selection.afterMs = Date.now() + 1;
          selection.scanReadyAt = undefined;
          this.log('构图后主体扫描：已回到普通悬停，重新开启候选扫描');
          agentResult(await this.requestHoverSubjectScan(token, true, deadline, isCurrent));
        }
      } else hoverSince = undefined;
      await new Promise<void>((resolve: () => void) => setTimeout(resolve, 50));
    }
    checkComposition();
    const telemetry = this.session.snapshot().telemetry;
    this.log(`构图后主体扫描未确认：模式=${telemetry.flight?.modeRaw ?? '未知'}，` +
      `跟踪=${telemetry.subject?.tracking ?? '未知'}，扫描=${telemetry.subject?.scanStateRaw ?? '未知'}`);
    throw new Error('主体扫描尚未恢复，请等待画面和候选更新后再试');
  }

  async land(): Promise<void> {
    this.connectionEpoch++;
    const task = this.nativeTasks.snapshot();
    this.cancelOperations();
    await this.run('降落请求', async () => {
      await this.stopAutoCompositionBeforeLanding();
      if (task.busy || task.prepared || task.activeOrUnknown) this.recordResult('停止原生任务', await this.nativeTasks.stop());
      return this.flight.land();
    }, false);
  }
  async center(): Promise<void> {
    this.connectionEpoch++;
    const task = this.nativeTasks.snapshot(); this.cancelOperations();
    await this.run('停止/回中', async () => {
      if (this.autoComposition?.snapshot().taskMayBeActive === true) return this.autoComposition.stopIfNeeded();
      if (task.busy || task.prepared || task.activeOrUnknown) return this.nativeTasks.stop();
      const result = await this.flight.centerSticks();
      return result.ok ? success('已回中') : failure<string>(ErrorLayer.COMMAND, 'CENTER_FAILED', result.error?.message ?? '回中失败');
    }, false);
  }

  private async stopAutoCompositionBeforeLanding(): Promise<void> {
    if (this.autoComposition?.snapshot().taskMayBeActive === true) {
      this.recordResult('停止自动构图', await this.autoComposition.stopIfNeeded(false));
    }
  }
  async move(direction: MovementDirection, seconds: number): Promise<void> {
    await this.run(`移动 ${direction} ${seconds.toFixed(1)}s`, (token: CancellationToken) => this.flight.move(direction, seconds, token));
  }
  setMovementSeconds(seconds: number): void {
    if (!Number.isFinite(seconds) || seconds < 0.5 || seconds > 10) return;
    this.defaultMovementSeconds = seconds; this.emit();
  }
  async prepareCircle(): Promise<void> { await this.prepareNative('circle'); }
  async startCircleConfirmed(): Promise<void> { await this.startNativeConfirmed('circle'); }
  async stopCircle(): Promise<void> { await this.center(); }
  async prepareNative(kind: NativeTaskKind): Promise<void> {
    await this.run(`准备${this.taskLabel(kind)}`, (token: CancellationToken) => this.prepareNativeTask(kind, token));
  }
  private async prepareNativeTask(kind: NativeTaskKind, token: CancellationToken,
    fromHover: boolean = false, reservation?: CancellationToken): Promise<OperationResult<boolean>> {
    const sessionId = this.session.sessionId();
    const result = fromHover ? await this.nativeTasks.prepareHover(kind, this.nativeConfig, token, reservation) :
      await this.nativeTasks.prepare(kind, this.nativeConfig, token);
    if (!result.ok && result.error?.code === 'NATIVE_PREPARE_FAILED' && !token.isCancelled() &&
      this.session.sessionId() === sessionId) {
      this.connectionRecoveryReason = result.error.message;
      this.log(`任务参数准备失败，落地停桨后可点击连接飞机重建会话：${result.error.message}`);
    }
    return result;
  }
  async startNativeConfirmed(kind: NativeTaskKind): Promise<void> {
    await this.run(`启动${this.taskLabel(kind)}`, async (token: CancellationToken) => {
      const task = this.nativeTasks.snapshot();
      if (!task.prepared || task.kind !== kind) {
        const prepared = await this.prepareNativeTask(kind, token);
        if (!prepared.ok) return failure<string>(ErrorLayer.TASK, 'NATIVE_PREPARE_REQUIRED', prepared.error?.message ?? '任务准备失败');
      }
      return this.startNativeWithCapture(token);
    });
  }
  setTaskSettings(radius: number, framing: DollyFraming, zoom: number, retreat: boolean): void {
    if (this.busyValue || this.nativeTasks.activeOrUnknown()) { this.log('先停止当前操作，再修改任务参数'); this.emit(); return; }
    if (!Number.isFinite(radius) || radius < 2 || radius > 10 || !['半身', '全身', '远景'].includes(framing) || (zoom !== 2 && zoom !== 3)) return;
    this.pendingAgentAction = undefined;
    this.voice.cancelPending(); this.nativeTasks.cancel();
    this.nativeConfig = { radiusMeters: radius, framing: framing, zoom: zoom, retreat: retreat };
    this.log(`任务参数：环绕${radius}米 / ${framing} / 1–${zoom}倍 / 渐远${retreat ? '开' : '关'}`); this.emit();
  }
  recordCalibration(direction: MovementDirection, seconds: number, amount: number): void {
    if (this.busyValue || this.nativeTasks.activeOrUnknown()) return;
    try {
      this.motion.record(direction, seconds, amount);
      const path = `${this.outputDirectory}/voice-calibration.json`;
      const file = fileIo.openSync(`${path}.tmp`, fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
      try { fileIo.writeSync(file.fd, this.motion.exportJson()); fileIo.fsyncSync(file.fd); }
      finally { fileIo.closeSync(file); }
      fileIo.renameSync(`${path}.tmp`, path);
      this.log('实测标定已保存；米数/角度动作按标定估算');
    } catch (error) { this.recordException('保存标定', asError(error)); }
    this.emit();
  }
  async shoot(): Promise<void> {
    await this.run('拍照', async (token: CancellationToken) => {
      if (this.nativeTasks.activeOrUnknown()) return failure<string>(ErrorLayer.TASK, 'NATIVE_CONTEXT_ACTIVE', '先停止原生任务，再切换拍照上下文');
      this.nativeTasks.cancel(); this.voice.cancelPending();
      return this.shootAndRetrieve(token);
    });
  }
  async startRecording(): Promise<void> { await this.run('开始录像', (token: CancellationToken) => this.beginRecording(token)); }
  async stopRecording(): Promise<void> {
    this.cancelOperations();
    await this.run('停止录像', async (token: CancellationToken) => {
      this.operationToken = token;
      this.agentFeedback = '正在停止录像…';
      const stopped = await this.camera.stopRecording();
      if (!stopped.ok || !this.captureMedia.hasPending('video')) {
        this.agentFeedback = stopped.ok ? '飞机已确认停止录像请求' : stopped.error?.message ?? '停止录像未获确认';
        return stopped;
      }
      this.captureMedia.markReady('video');
      try { return success(await this.retrieveCapture('video', token)); }
      catch (error) { return failure<string>(ErrorLayer.TASK, 'VIDEO_RETURN_PENDING', `停止请求已确认，取回录像未完成：${asError(error).message}`); }
    }, false);
  }
  async listMedia(): Promise<void> {
    await this.run('刷新媒体目录', async (token: CancellationToken) => {
      const result = await this.camera.listMedia(token);
      if (result.ok && result.data !== undefined) this.log(`相册${result.data.length}项：${result.data.slice(0, 5).map(item => item.name).join('、')}`);
      return result;
    });
  }

  async listDroneAlbum(token: CancellationToken): Promise<OperationResult<MediaEntry[]>> {
    const session = this.droneAlbumSessionKey();
    if (session.length === 0) {
      return failure(ErrorLayer.NETWORK, 'ALBUM_NOT_CONNECTED', '连接无人机后即可浏览机身相册');
    }
    const listed = await this.media.listMedia(token, 6000, true);
    if (token.isCancelled()) {
      return failure(ErrorLayer.TASK, 'ALBUM_CANCELLED', '已取消读取无人机相册');
    }
    if (session !== this.droneAlbumSessionKey()) {
      return failure(ErrorLayer.NETWORK, 'ALBUM_SESSION_CHANGED', '无人机连接已变化，请刷新相册');
    }
    if (!listed.ok || listed.data === undefined) {
      if (listed.error?.code === 'MEDIA_BUSY') {
        return failure(ErrorLayer.TASK, 'MEDIA_BUSY', '正在读取机身媒体，请稍后刷新');
      }
      if (listed.error?.code === 'LINK_NOT_FRESH') {
        return failure(ErrorLayer.NETWORK, 'LINK_NOT_FRESH', '无人机连接不稳定，请重连后刷新');
      }
      return failure(ErrorLayer.TASK, 'ALBUM_LIST_FAILED', '读取无人机相册失败，请刷新重试');
    }
    this.droneAlbumSession = session;
    this.droneAlbumEntries.clear();
    listed.data.forEach((entry: MediaEntry) => this.droneAlbumEntries.set(entry.path, entry));
    return listed;
  }

  async droneAlbumThumbnail(entry: MediaEntry, token: CancellationToken): Promise<OperationResult<string>> {
    const selected = this.checkDroneAlbumEntry(entry, token);
    if (!selected.ok || selected.data === undefined) return { ok: false, error: selected.error };
    const session = this.droneAlbumSession;
    const thumbnail = await this.media.thumbnailEntry(selected.data, token);
    if (token.isCancelled() || session !== this.droneAlbumSessionKey()) {
      return failure(ErrorLayer.TASK, 'ALBUM_CANCELLED', '相册预览已取消');
    }
    if (!thumbnail.ok || thumbnail.data === undefined) return { ok: false, error: thumbnail.error };
    return success('data:image/jpeg;base64,' + new util.Base64Helper().encodeToStringSync(thumbnail.data));
  }

  async downloadDroneAlbumEntry(entry: MediaEntry, token: CancellationToken): Promise<OperationResult<MediaDownloadResult>> {
    const selected = this.checkDroneAlbumEntry(entry, token);
    if (!selected.ok || selected.data === undefined) return { ok: false, error: selected.error };
    if (this.droneAlbumDownloadActive) {
      return failure(ErrorLayer.TASK, 'ALBUM_DOWNLOAD_BUSY', '上一项下载正在结束，请稍后重试');
    }
    const session = this.droneAlbumSession;
    this.droneAlbumDownloadActive = true;
    try {
      const result = await this.media.downloadEntry(selected.data, `${this.outputDirectory}/drone-album`, token);
      if (token.isCancelled()) return failure(ErrorLayer.TASK, 'ALBUM_CANCELLED', '下载已取消');
      if (session !== this.droneAlbumSessionKey()) {
        return failure(ErrorLayer.NETWORK, 'ALBUM_SESSION_CHANGED', '无人机连接已变化，请刷新相册');
      }
      return result;
    } finally {
      this.droneAlbumDownloadActive = false;
    }
  }

  async saveDroneAlbumEntry(context: common.UIAbilityContext, media: MediaDownloadResult): Promise<void> {
    const kind: MediaKind = media.path.toLowerCase().endsWith('.mp4') ? 'video' : 'photo';
    await this.gallerySaver.save(context, fileUri.getUriFromPath(media.path), kind);
  }

  private droneAlbumSessionKey(): string {
    const session = this.session.snapshot();
    return session.phase === 'ready' ? `${session.generation}/${this.session.sessionId()}` : '';
  }

  private checkDroneAlbumEntry(entry: MediaEntry, token: CancellationToken): OperationResult<MediaEntry> {
    if (token.isCancelled()) return failure(ErrorLayer.TASK, 'ALBUM_CANCELLED', '相册操作已取消');
    if (this.droneAlbumSession.length === 0 || this.droneAlbumSession !== this.droneAlbumSessionKey()) {
      return failure(ErrorLayer.NETWORK, 'ALBUM_SESSION_CHANGED', '无人机连接已变化，请刷新相册');
    }
    const listed = this.droneAlbumEntries.get(entry.path);
    if (listed === undefined || listed.size !== entry.size) {
      return failure(ErrorLayer.TASK, 'ALBUM_ENTRY_MISSING', '素材已变化，请刷新相册');
    }
    if (!this.isMediaCameraIdle()) {
      return failure(ErrorLayer.TASK, 'ALBUM_CAMERA_BUSY', '请等待拍摄任务结束、相机空闲后再取回素材');
    }
    return success(listed);
  }

  async downloadLatest(kind: MediaKind): Promise<void> {
    await this.run(`下载最新${kind === 'photo' ? '照片' : '视频'}`, async (token: CancellationToken) => {
      return success(await this.downloadForPreview(kind, token));
    });
  }

  private async shootAndRetrieve(token: CancellationToken): Promise<OperationResult<string>> {
    this.agentVideoResultReady = false;
    if (this.closeupSequence?.snapshot().active !== true) this.retireCloseup();
    await this.captureMedia.begin('photo', token);
    const shot = await this.camera.shoot(token);
    if (!shot.ok) {
      if (shot.error?.code !== 'CAMERA_CAPTURE_UNCONFIRMED') {
        this.captureMedia.discard('photo');
      }
      return shot;
    }
    this.log('飞机已确认拍照请求，正在取回本次照片');
    this.captureMedia.markReady('photo');
    try { return success(await this.retrieveCapture('photo', token)); }
    catch (error) {
      return failure<string>(ErrorLayer.TASK, 'PHOTO_RETURN_PENDING',
        `拍照请求已确认，取回照片未完成：${asError(error).message}`);
    }
  }

  private async beginRecording(token: CancellationToken): Promise<OperationResult<string>> {
    this.agentVideoResultReady = false;
    if (this.closeupSequence?.snapshot().active !== true) this.retireCloseup();
    await this.captureMedia.begin('video', token);
    const result = await this.camera.startRecording(token);
    if (!result.ok && !this.camera.snapshot().recordingRequested) this.captureMedia.discard('video');
    return result;
  }

  private async startNativeWithCapture(token: CancellationToken, selectedTarget?: number,
    videoSequence?: number, reservation?: CancellationToken): Promise<OperationResult<string>> {
    if (videoSequence !== undefined) {
      const sequence = this.closeupSequence.snapshot();
      const kind = this.nativeTasks.snapshot().kind;
      if (!sequence.active || !['dolly', 'circle'].includes(sequence.stage) || kind !== sequence.stage ||
        !this.captureMedia.isVideoSequenceCurrent(videoSequence)) {
        throw new Error('组合录像阶段或序列已失效，未启动任务');
      }
    }
    this.agentVideoResultReady = false;
    if (this.closeupSequence?.snapshot().active !== true) this.retireCloseup();
    if (videoSequence === undefined) await this.captureMedia.begin('video', token);
    else {
      if (this.captureMedia.canContinueVideoSequence(videoSequence)) this.captureMedia.continueVideoSequence(videoSequence, token);
    }
    const previousStart = this.nativeTasks.snapshot().startedAtMs;
    const preparing = this.nativeTasks.snapshot();
    const before = this.session.snapshot().telemetry;
    this.log(`原生任务启动准备：任务=${preparing.kind}，目标=${selectedTarget ?? '无'}，` +
      `配置=${JSON.stringify(preparing.config)}，飞行模式=${before.flight?.modeRaw ?? '无'}，` +
      `任务状态=${before.task?.payloadHex ?? '无'}，相机模式=${before.camera?.modeRaw ?? '无'}，` +
      `校时=${before.camera?.timeSynchronized ?? '无'}，录像状态=${before.camera?.recordStateRaw ?? '无'}`);
    const result = await this.nativeTasks.start(true, token, selectedTarget, reservation);
    const started = this.nativeTasks.snapshot();
    this.log(`原生任务启动结果：任务=${started.kind}，成功=${result.ok}，` +
      `startReply=${started.startReply ?? '无'}，启动时间=${started.startedAtMs ?? '无'}，` +
      `之前启动时间=${previousStart ?? '无'}，原因=${result.error?.message ?? '无'}`);
    if (!result.ok && this.nativeTasks.snapshot().startedAtMs === previousStart && videoSequence === undefined) {
      this.captureMedia.discard('video');
    }
    return result;
  }

  private presentAgentMedia(kind: MediaKind, downloaded: MediaDownloadResult): void {
    this.presentAgentMediaGroup(kind, [downloaded]);
  }

  private presentAgentMediaGroup(kind: MediaKind, downloaded: MediaDownloadResult[]): void {
    const received = downloaded.map(item => fileUri.getUriFromPath(item.path));
    this.agentMediaUris = kind === 'video' ? this.closeupMedia.add(received,
      this.session.sessionId(), this.flight.snapshot().generation) : received;
    this.agentMediaIndex = 0;
    this.agentMediaUri = this.agentMediaUris[0];
    this.agentMediaKind = kind;
    this.agentVideoResultReady = kind === 'video';
    this.agentFeedback = `本次${kind === 'photo' ? '照片' : '录像'}已取回${downloaded.length > 1 ? `，共${downloaded.length}段` : ''}`;
    downloaded.forEach((item: MediaDownloadResult, index: number) =>
      this.log(`本次素材 ${index + 1}/${downloaded.length} 已取回：${item.path}，${item.size} 字节`));
    if (kind === 'video' && this.demoSessionId === this.session.sessionId() && this.demoSawExecution &&
      ['shooting', 'recorded', 'downloading'].includes(this.demoStage)) {
      this.demoVideoUri = this.agentMediaUri;
      this.demoStage = 'playback';
      this.demoMessage = this.agentFeedback;
    }
    this.emit();
  }

  private async retrieveCapture(kind: MediaKind, token: CancellationToken): Promise<string> {
    const downloaded = await this.captureMedia.retrieveAll(kind, token, (message: string) => {
      this.agentFeedback = message;
      this.emit();
    });
    this.presentAgentMediaGroup(kind, downloaded);
    return `本次${kind === 'photo' ? '照片' : '录像'}已取回${downloaded.length > 1 ? `，共${downloaded.length}段` : ''}`;
  }

  selectAgentMedia(index: number): void {
    if (this.agentMediaSaving || !Number.isInteger(index) || index < 0 || index >= this.agentMediaUris.length) return;
    this.agentMediaIndex = index;
    this.agentMediaUri = this.agentMediaUris[index];
    if (this.demoStage === 'playback' && this.agentMediaKind === 'video') this.demoVideoUri = this.agentMediaUri;
    this.emit();
  }

  private isMediaCameraIdle(): boolean {
    const telemetry = this.session.snapshot().telemetry;
    return !this.nativeTasks.activeOrUnknown() && (telemetry.cameraAgeMs ?? Infinity) <= 1000 &&
      telemetry.camera?.recordingCandidate === false;
  }

  private async downloadForPreview(kind: MediaKind, token: CancellationToken): Promise<string> {
    if (!this.isMediaCameraIdle()) throw new Error('请等待拍摄任务结束、相机空闲后再取回素材');
    if (this.captureMedia.hasPending(kind)) {
      this.captureMedia.markReady(kind);
      return this.retrieveCapture(kind, token);
    }
    const sessionId = this.session.sessionId();
    const downloaded = await this.camera.downloadLatest(kind, this.outputDirectory, token);
    if (!downloaded.ok || downloaded.data === undefined) throw new Error(downloaded.error?.message ?? '下载失败');
    if (token.isCancelled() || sessionId !== this.session.sessionId()) throw new Error('素材取回已取消或飞机会话发生变化');
    this.presentAgentMedia(kind, downloaded.data);
    return `最新${kind === 'photo' ? '照片' : '录像'}已取回`;
  }

  recordTaskStopNotice(id: string, message: string): void {
    this.log(`任务停止提示已请求：标识=${id}，内容=${message}`);
  }

  private observeTaskTelemetry(observation: TelemetryObservation): void {
    if (!this.videoSessionEnabled || this.session.snapshot().phase !== 'ready') return;
    this.nativeTasks.observeTelemetry(observation);
    const exception = observation.taskException;
    if (exception !== undefined && exception.codeRaw !== 0) {
      const session = this.session.snapshot();
      const telemetry = session.telemetry;
      const native = this.nativeTasks.snapshot();
      this.log(`运镜异常回报：会话=${session.generation}/${session.sessionHex}，` +
        `接收时间=${exception.observedAtMs}，序号=${exception.sequence}，0A/39原始码=${exception.codeRaw}，` +
        `负载=${exception.payloadHex}，本轮启动=${native.startedAtMs ?? '无'}，任务=${native.kind}/${telemetry.task?.payloadHex ?? '无'}，` +
        `执行/录像已观察=${native.executionSeen}/${native.recordingSeen}，` +
        `飞行=${telemetry.flight?.modeRaw ?? '无'}/${telemetry.flight?.airborne ?? '无'}/${telemetry.flight?.motorsOn ?? '无'}，` +
        `速度=${telemetry.flight?.velocityXMetersPerSecond ?? '无'}/${telemetry.flight?.velocityYMetersPerSecond ?? '无'}/${telemetry.flight?.velocityZMetersPerSecond ?? '无'}，` +
        `导航=${JSON.stringify(telemetry.navigation) ?? '无'}，动作中=${exception.inAction}，` +
        `相机=${telemetry.camera?.modeRaw ?? '无'}/${telemetry.camera?.recordStateRaw ?? '无'}，` +
        `跟踪=${telemetry.subject?.tracking === true}/${trackedSubjectId(telemetry.subject) ?? '无'}，` +
        `关联=${JSON.stringify(native.stopReport) ?? '等待终态'}`);
    }
  }

  private observeShootingTelemetry(): void {
    if (!this.videoSessionEnabled || this.session.snapshot().phase !== 'ready') return;
    const telemetry = this.session.snapshot().telemetry;
    // Each sink records local evidence only. Keep UI emission, downloads and
    // aircraft operations outside the synchronous receive callback.
    try {
      if (telemetry.camera !== undefined) this.nativeTasks.observeCameraTelemetry(telemetry.camera);
    } catch (error) { this.log(`停止提示观察异常：${asError(error).message}`); }
    try {
      const progress = this.nativeTasks.observeProgress();
      if (progress !== undefined) this.log(progress);
    } catch (error) { this.log(`录像状态观察异常（任务）：${asError(error).message}`); }
    try { this.camera.observeTelemetry(telemetry); }
    catch (error) { this.log(`录像状态观察异常（相机）：${asError(error).message}`); }
    try { this.captureMedia.observe(telemetry, this.nativeTasks.activeOrUnknown()); }
    catch (error) { this.log(`录像状态观察异常（素材）：${asError(error).message}`); }
  }

  private async pollAutomaticMedia(): Promise<void> {
    if (!this.videoSessionEnabled || this.session.snapshot().phase !== 'ready') return;
    this.observeShootingTelemetry();
    const taskActive = this.nativeTasks.activeOrUnknown();
    const telemetry = this.session.snapshot().telemetry;
    const kind = this.captureMedia.readyKind();
    const flight = this.flight.snapshot();
    if ((flight.landRequested || flight.landSent) && ((telemetry.flightAgeMs ?? Infinity) > 1000 ||
      telemetry.flight?.airborne !== false || telemetry.flight?.motorsOn !== false)) return;
    const planning = this.latestAgentRequestId.length > 0 && this.latestAgentRequestId !== this.acceptedAgentRequestId;
    if (kind === undefined || this.busyValue || taskActive || planning || this.subjectSearch?.snapshot().active === true || this.pendingAgentAction !== undefined ||
      this.vlmFramePending || this.speech.isListeningOnce() || this.camera.snapshot().operationActive) return;
    await this.run('自动取回本次素材', async (token: CancellationToken) => {
      try { return success(await this.retrieveCapture(kind, token)); }
      catch (error) {
        this.agentFeedback = `自动取回未完成：${asError(error).message}`;
        return failure<string>(ErrorLayer.TASK, 'MEDIA_RETURN_PENDING', this.agentFeedback);
      }
    });
  }

  openDollyDemo(): void {
    if (this.demoStage === 'closed') {
      this.demoStage = 'opening';
      this.demoMessage = '正在检查起飞条件…';
      this.demoVideoUri = '';
      this.demoCandidate = undefined;
    }
    this.emit();
  }

  async captureAgentObservation(waitForScan: boolean = true, frameDeadlineMs?: number,
    minCapturedAtMs?: number, checkCurrent?: () => void, publish: boolean = true,
    includeImage: boolean = true, keepRaw: boolean = false): Promise<AgentObservation> {
    const sessionId = this.session.sessionId();
    const generation = this.flight.snapshot().generation;
    const controlGeneration = this.agentGeneration;
    if (publish) this.pendingAgentAction = undefined;
    if (waitForScan) await this.waitForAutomaticSubjectScan();
    let frame: VlmFrame | undefined;
    if (includeImage && this.video.snapshot().state === 'live') {
      try { frame = await this.captureVlmFrame(frameDeadlineMs, minCapturedAtMs, checkCurrent, keepRaw); }
      catch (error) {
        this.log(`动作请求未附图像：${asError(error).message}`);
        if (minCapturedAtMs !== undefined) throw error as Error;
      }
    } else if (minCapturedAtMs !== undefined) {
      checkCurrent?.();
      throw new SubjectSearchFrameUnavailable('decoder_unready', '寻人画面暂未就绪，等待恢复');
    }
    if (sessionId !== this.session.sessionId() || generation !== this.flight.snapshot().generation ||
      controlGeneration !== this.agentGeneration || !this.session.isReliableLinkFresh()) {
      throw new Error('飞机连接或控制状态已变化');
    }
    const state = this.session.snapshot();
    const native = this.nativeTasks.snapshot();
    const telemetry = state.telemetry;
    const requestedAtMs = Date.now();
    const requestId = `${sessionId}-${generation}-${requestedAtMs}-${++this.agentRequestSequence}`;
    if (publish) {
      this.pendingAgentAction = undefined;
      this.agentFeedback = '';
      this.latestAgentRequestId = requestId;
    }
    return {
      requestId: requestId,
      sessionId: sessionId, flightGeneration: generation, controlGeneration: controlGeneration,
      requestedAtMs: requestedAtMs, frame: frame,
      context: {
        phase: state.phase, airborne: telemetry.flight?.airborne ?? false,
        flightStateFresh: (telemetry.flightAgeMs ?? Infinity) <= 1000,
        flightMode: telemetry.flight?.modeRaw, tracking: telemetry.subject?.tracking ?? false,
        currentSubjectId: trackedSubjectId(telemetry.subject), taskKind: native.kind,
        taskPrepared: native.prepared, taskActive: native.activeOrUnknown,
        cameraIdle: (telemetry.cameraAgeMs ?? Infinity) <= 1000 && telemetry.camera?.recordingCandidate === false,
        recording: telemetry.camera?.recordingCandidate ?? this.camera.snapshot().recordingRequested,
        radiusMeters: this.nativeConfig.radiusMeters, framing: this.nativeConfig.framing,
        zoom: this.nativeConfig.zoom, retreat: this.nativeConfig.retreat, movementSeconds: this.defaultMovementSeconds,
        referenceLabels: knownLabelList()
      }
    };
  }

  private async waitForAutomaticSubjectScan(checkCurrent?: () => void): Promise<void> {
    const deadline = Date.now() + 9000;
    while (Date.now() < deadline) {
      checkCurrent?.();
      const state = this.session.snapshot();
      const subject = state.telemetry.subject;
      if (!this.isOrdinarySubjectHover(state, this.flight.snapshot()) || subject?.tracking ||
        state.telemetry.camera?.recordingCandidate !== false || this.camera.snapshot().recordingRequested ||
        (this.autoScanRequestedGeneration === this.flight.snapshot().generation &&
          subject?.scanStateRaw === 1 && state.telemetry.task?.modeRaw === 0)) return;
      if (this.busyValue && !this.autoScanRunning) throw new Error('当前操作未结束，请稍后重试');
      await this.pollAutoSubjectScan();
      checkCurrent?.();
      if (this.autoScanFailures >= 3) return;
      await new Promise<void>((resolve: () => void) => setTimeout(resolve, 100));
    }
  }

  private ensureAgentObservation(observation: AgentObservation, command: AgentAction): void {
    validateAgentResponse({ version: 2, requestId: observation.requestId, command: command }, observation,
      this.session.sessionId(), this.flight.snapshot().generation, Date.now());
    if (observation.controlGeneration !== this.agentGeneration || !this.session.isReliableLinkFresh()) {
      throw new Error('动作已取消或飞机连接已变化');
    }
  }

  async acceptAgentResponse(observation: AgentObservation, response: AgentResponse): Promise<AgentOutcome> {
    validateAgentResponse(response, observation, this.session.sessionId(), this.flight.snapshot().generation, Date.now());
    if (observation.requestId !== this.latestAgentRequestId || observation.requestId === this.acceptedAgentRequestId) {
      throw new Error('该动作已处理或已被新请求替代');
    }
    this.acceptedAgentRequestId = observation.requestId;
    const command = response.command as AgentAction;
    this.ensureAgentObservation(observation, command);
    validateAgentAction(command, observation);
    if (actionNeedsSubjectSelection(command)) {
      return this.beginSubjectTask(agentActionLabel(command), command, observation);
    }
    if (agentNeedsConfirmation(command)) {
      if (this.busyValue) throw new Error('当前操作未结束，请稍后重试');
      this.pendingAgentAction = { observation: observation, command: command,
        expiresAt: Math.min(Date.now() + 10000, observation.requestedAtMs + agentObservationTimeoutMs(observation)) };
      this.agentFeedback = `请确认执行「${agentActionLabel(command)}」`;
      this.emit();
      return { message: this.agentFeedback, confirmationRequired: true };
    }
    return this.performAgentAction(observation, command);
  }

  async confirmAgentAction(): Promise<AgentOutcome> {
    const pending = this.pendingAgentAction;
    this.pendingAgentAction = undefined;
    this.emit();
    if (pending === undefined || Date.now() > pending.expiresAt) throw new Error('没有有效的待确认动作');
    return this.performAgentAction(pending.observation, pending.command);
  }

  cancelAgentAction(includeFlightWork: boolean = false): void {
    this.cancelVisualCapture();
    if (!includeFlightWork && this.isGimbalActionActive()) {
      this.stopGimbal('取消云台动作'); return;
    }
    this.stopGimbal('取消控制请求');
    this.cancelControlIntent();
    this.subjectSearchToken?.cancel(); this.subjectSearch?.cancel();
    this.movementSequenceToken?.cancel();
    this.captureRecoveryToken?.cancel();
    this.nativeTasks?.cancel();
    this.closeupSequence?.cancel();
    this.groundDolly?.cancel();
    this.pendingAgentAction = undefined;
    this.agentGeneration++;
    this.cloudVlm?.cancelPending();
    this.acceptedAgentRequestId = this.latestAgentRequestId;
    this.agentFeedback = '语音动作已取消';
    this.emit();
  }

  finishAgentObservation(requestId: string): void {
    if (requestId === this.latestAgentRequestId) this.acceptedAgentRequestId = requestId;
  }

  async acceptVideosInSystemGallery(context: common.UIAbilityContext): Promise<void> {
    if (this.agentMediaSaving) throw new Error('正在保存素材，请稍候');
    if (this.agentMediaKind !== 'video' || this.agentMediaUris.length === 0) throw new Error('本次录像尚未取回');
    const originals = this.agentMediaUris.slice();
    this.agentMediaSaving = true; this.emit();
    try {
      // User explicitly requested immediate gallery handoff, without a grounded-state gate.
      await this.galleryVideoReceiver.accept(originals, systemGalleryPort(context));
    } finally { this.agentMediaSaving = false; this.emit(); }
  }

  async saveVideosToGallery(context: common.UIAbilityContext): Promise<void> {
    if (this.agentMediaSaving) throw new Error('正在保存素材，请稍候');
    if (this.agentMediaKind !== 'video' || this.agentMediaUris.length === 0) throw new Error('本次录像尚未取回');
    const originals = this.agentMediaUris.slice();
    this.agentMediaSaving = true; this.emit();
    try {
      await this.galleryVideoReceiver.save(originals, systemGalleryPort(context));
      this.log(`本次 ${originals.length} 段录像已保存至相册，保留对话内预览`);
    } finally { this.agentMediaSaving = false; this.emit(); }
  }

  async retryCapturedVideo(): Promise<void> {
    if (this.busyValue) throw new Error('正在执行其他操作，请稍候');
    if (!this.captureMedia.hasPending('video')) throw new Error('没有待重试的本次录像');
    await this.run('重试取回本次录像', async (token: CancellationToken) => {
      try { return success(await this.downloadForPreview('video', token)); }
      catch (error) {
        this.agentFeedback = `自动取回未完成：${asError(error).message}`;
        return failure<string>(ErrorLayer.TASK, 'MEDIA_RETURN_PENDING', this.agentFeedback);
      }
    });
    if (this.lastErrorValue.length > 0) throw new Error(this.lastErrorValue);
  }

  async saveAgentMedia(context: Context): Promise<void> {
    if (this.agentMediaSaving) throw new Error('正在保存到图库，请稍候');
    const uri = this.agentMediaUri;
    const kind = this.agentMediaKind;
    const group = this.agentMediaUris;
    if (uri.length === 0 || (kind !== 'photo' && kind !== 'video')) throw new Error('没有可以保存的原片');
    this.agentMediaSaving = true;
    this.emit();
    try {
      await this.gallerySaver.save(context, uri, kind as MediaKind);
      if (this.agentMediaUris === group && group.includes(uri)) {
        this.agentMediaUris = group.filter(item => item !== uri);
        this.agentMediaIndex = Math.max(0, Math.min(this.agentMediaIndex, this.agentMediaUris.length - 1));
        this.agentMediaUri = this.agentMediaUris[this.agentMediaIndex] ?? '';
        if (this.agentMediaUris.length === 0) this.agentMediaKind = '';
      } else if (this.agentMediaUri === uri && this.agentMediaUris.length === 0) {
        this.agentMediaUri = '';
        this.agentMediaKind = '';
      }
      this.agentFeedback = '已保存到图库';
      this.log('原片已保存到系统图库');
    } finally {
      this.agentMediaSaving = false;
      this.emit();
    }
  }

  private async performAgentAction(observation: AgentObservation, command: AgentAction,
    videoSequence?: number, reservation?: CancellationToken): Promise<AgentOutcome> {
    this.ensureAgentObservation(observation, command);
    if (command.action === 'none') return { message: command.message ?? '请说一个明确的动作' };
    if (command.action === 'gimbal') return this.executeGimbalAction(command.direction as GimbalDirection, command.seconds as number);
    if (command.action === 'gimbal_stop') {
      this.stopGimbal('VLM停止云台'); return { message: '已停止云台续发' };
    }
    if (command.action === 'takeoff' || command.action === 'land') return this.performVoiceFlightAction(command.action);
    if (command.action === 'compose_half_body') return { message: agentResult(await this.composeHalfBody()) };
    if (command.action === 'stop' || command.action === 'record_stop') {
      if (command.action === 'stop') await this.center();
      else await this.stopRecording();
      if (this.lastErrorValue.length > 0) throw new Error(this.lastErrorValue);
      return { message: command.action === 'stop' ? '停止请求已处理，请核对飞机状态' :
        this.agentFeedback };
    }
    let outcome: AgentOutcome | undefined;
    let executionError = '已有操作正在执行';
    if (command.action === 'move_sequence') this.retireInactiveFlightPresentation();
    await this.run<string>(agentActionLabel(command), async (token: CancellationToken) => {
      try {
        this.ensureAgentObservation(observation, command);
        if (reservation !== undefined) {
          const target = command.subjectId;
          const prepared = this.nativeTasks.snapshot();
          const kind = command.action === 'dolly_zoom' ? 'dolly' : command.action;
          if (target === undefined || !prepared.prepared || prepared.kind !== kind || reservation.isCancelled()) {
            throw new Error('本轮事件运镜准备已失效，请重新发起拍摄');
          }
          await this.waitAgentTaskTargetReady(target, observation, token);
          this.log(`事件拍摄：沿用主体 #${target} 的实时跟踪，启动已准备的${agentActionLabel(command)}`);
          outcome = { message: agentResult(await this.startNativeWithCapture(token, target, videoSequence, reservation)) };
        } else {
          outcome = await this.requestAgentExecution(observation, command, token, videoSequence);
        }
        return success(outcome.message);
      } catch (error) {
        executionError = asError(error).message;
        return failure<string>(ErrorLayer.TASK, 'AGENT_ACTION_FAILED', executionError);
      }
    });
    if (outcome === undefined) throw new Error(executionError);
    this.agentFeedback = outcome.message;
    this.emit();
    return outcome;
  }

  async executeLocalFlightVoice(text: string): Promise<AgentOutcome | undefined> {
    this.cancelVisualCapture();
    const gimbal = await this.executeGimbalVoice(text);
    if (gimbal !== undefined) return gimbal;
    const stop = parseDirectStopVoice(text);
    if (stop !== undefined) {
      if (stop === 'stop') await this.center();
      else await this.stopRecording();
      if (this.lastErrorValue.length > 0) throw new Error(this.lastErrorValue);
      const message = stop === 'stop' ? '停止请求已处理，请核对飞机状态' : this.agentFeedback;
      this.agentFeedback = message; this.emit();
      return { message: message };
    }
    if (parseDirectCompositionVoice(text)) return { message: agentResult(await this.composeHalfBody()) };
    const action = parseDirectFlightVoice(text);
    if (action !== undefined) this.retireInactiveFlightPresentation();
    return action === undefined ? undefined : this.performVoiceFlightAction(action);
  }

  private retireInactiveFlightPresentation(): void {
    const camera = this.camera?.snapshot();
    if (this.busyValue || this.groundDolly?.snapshot().active === true ||
      this.closeupSequence?.snapshot().active === true || this.captureMedia?.hasPending('video') === true ||
      this.nativeTasks.activeOrUnknown() || camera?.operationActive === true || camera?.recordingRequested === true) return;
    // Retire only the old workflow card. Local clips remain the movie job's sources.
    this.groundDolly?.retireInactive();
  }

  async initializeCloudVlm(): Promise<void> {
    if (this.cloudInitialized) return;
    if (this.cloudInitialization === undefined) this.cloudInitialization = this.loadCloudVlm();
    try { await this.cloudInitialization; } finally { this.cloudInitialization = undefined; }
  }

  private async loadCloudVlm(): Promise<void> {
    try {
      await this.cloudKeys.importPrivateFile(`${this.outputDirectory}/cloud-key-import.txt`);
      this.cloudVlmConfigured = (await this.cloudKeys.read()) !== undefined;
      this.cloudVlmStatus = this.cloudVlmConfigured ? '手机直连DeepSeek，密钥已配置' : '尚未配置云端密钥，请长按标题打开设置';
      this.cloudInitialized = true;
    } catch (error) {
      this.cloudVlmStatus = asError(error).message;
      throw asError(error);
    } finally { this.emit(); }
  }

  async saveCloudVlmKey(key: string): Promise<void> {
    this.cancelAgentAction();
    await this.cloudKeys.save(key);
    this.cloudInitialized = true; this.cloudVlmConfigured = true;
    this.cloudVlmStatus = '密钥已保存到手机安全存储'; this.emit();
  }

  async clearCloudVlmKey(): Promise<void> {
    this.cancelAgentAction();
    await this.cloudKeys.clear();
    this.cloudInitialized = true; this.cloudVlmConfigured = false;
    this.cloudVlmStatus = '云端密钥已清除'; this.emit();
  }

  async testCloudVlmConnection(): Promise<void> {
    await this.initializeCloudVlm();
    this.cloudVlmStatus = '正在测试手机到DeepSeek的连接…'; this.emit();
    try {
      const started = Date.now(); await this.cloudVlm.testConnection();
      this.cloudVlmConfigured = true;
      this.cloudVlmStatus = `手机直连正常，耗时${Date.now() - started}毫秒`;
      this.log(this.cloudVlmStatus);
    } catch (error) { this.cloudVlmStatus = asError(error).message; throw asError(error); }
    finally { this.emit(); }
  }

  async runCloudVoiceRequest(description: string, pointingSample?: VoicePointingSample): Promise<AgentOutcome> {
    this.cancelVisualCapture();
    const normalized = normalizeDroneUtterance(description);
    if (mayHaveVisualCaptureCondition(normalized)) {
      return this.prepareVisualCapture(normalized);
    }
    const requestedPointingMode = spatialPointingMode(normalized);
    const pointingMode = requestedPointingMode === 'implicit' && pointingSample === undefined ? undefined : requestedPointingMode;
    const selection = this.currentCompositionSelection();
    const compositionWork = this.compositionWork;
    if (compositionWork !== undefined) {
      const controlGeneration = this.agentGeneration;
      const restoring = selection !== undefined && this.autoComposition.snapshot().stage === 'restoring_scan';
      if (pointingMode === undefined) {
        const independent = await this.classifyAlongsideWork(description, false);
        if (independent !== undefined) return independent;
      }
      if (!restoring || selection === undefined) throw new Error('自动构图正在进行，请稍后再发起拍摄');
      await compositionWork;
      if (selection !== this.currentCompositionSelection() || controlGeneration !== this.agentGeneration) {
        throw new Error('飞机状态已变化，请重新发起拍摄');
      }
      if (selection.ready && pointingMode !== undefined &&
        (pointingSample === undefined || pointingSample.frame.capturedAtMs < selection.afterMs)) {
        throw new Error('主体扫描已恢复，请重新指向并说一次');
      }
    }
    const waitingForCompositionScan = selection !== undefined && !selection.ready && !this.completeCompositionScanIfReady(selection);
    if (pointingMode !== undefined) {
      if (waitingForCompositionScan) throw new Error('构图后的主体扫描尚未就绪，请稍后再指向');
      if (this.currentCompositionSelection()?.ready !== true) {
        if (this.groundDolly.snapshot().active) throw new Error('请先完成当前主体任务，再开始构图和指向');
        const controlGeneration = this.agentGeneration;
        const sessionGeneration = this.session.snapshot().generation;
        const flightGeneration = this.flight.snapshot().generation;
        await this.prepareSubjectTaskComposition((): void => {
          if (this.agentGeneration !== controlGeneration || this.groundDolly.snapshot().active ||
            this.session.snapshot().generation !== sessionGeneration || this.flight.snapshot().generation !== flightGeneration) {
            throw new Error('指向取景已取消或飞机状态已变化');
          }
        });
        throw new Error('自动构图已完成，请对着新画面重新指向并说一次');
      }
      const pointing = await this.runPointingVoiceRequest(normalized, pointingMode, pointingSample);
      if (pointing !== undefined) return pointing;
    }
    if (this.busyValue || this.pendingAgentAction !== undefined || this.subjectSearch?.snapshot().active === true ||
      this.groundDolly?.snapshot().active === true || this.closeupSequence?.snapshot().active === true ||
      ((this.latestAgentRequestId?.length ?? 0) > 0 && this.latestAgentRequestId !== this.acceptedAgentRequestId)) {
      const independent = await this.classifyAlongsideWork(description, !waitingForCompositionScan);
      if (independent !== undefined) return independent;
    }
    await this.interruptSubjectSearchForControl();
    if (this.closeupSequence?.snapshot().active !== true) this.retireCloseup();
    // The recognised wording is the only evidence that can separate a mis-heard name
    // from a model mistake, so both the raw and the normalised text are recorded.
    this.log(`语音识别=${description}`);
    if (normalized !== description) {
      this.log(`语音已规整=${normalized}`);
      description = normalized;
    }
    // Intent classification can use an already available image, but must not wait
    // for subject scanning. Only an authorized shoot enters subject preparation.
    const observation = waitingForCompositionScan ?
      await this.captureAgentObservation(false, undefined, undefined, undefined, true, false) :
      await this.captureAgentObservation(false);
    try {
      const telemetry = this.session.snapshot().telemetry;
      const grounded = observation.context.flightStateFresh && !observation.context.airborne &&
        telemetry.flight?.motorsOn === false;
      if (grounded) {
        observation.purpose = 'ground_dolly_intent';
        observation.frame = undefined;
      } else observation.purpose = 'shoot_intent';
      this.log(`云端意图阶段=${observation.purpose ?? '普通动作'}，地面停桨=${grounded}，` +
        `空中=${observation.context.airborne}，飞行状态新鲜=${observation.context.flightStateFresh}，候选=${observation.frame?.candidates.length ?? 0}`);
      const response = await this.requestCloudAgentAction(observation, description);
      if (response.command?.action === 'compose_half_body' && !description.includes('构图')) {
        throw new Error('请明确说明需要自动构图');
      }
      if (response.command?.referenceLabel !== undefined) {
        // Freeze the roster label for the whole scan; later frames must reuse it verbatim
        // and may not re-derive it from new wording or a different visible person.
        observation.referenceLabel = response.command.referenceLabel;
        this.log(`标签冻结 label=${observation.referenceLabel} 来源=云端 action=${response.command.action}`);
      } else if (isSelfSubjectRequest(description) && response.command !== undefined) {
        // Safety net only: the cloud now maps first-person wording to 小袁 itself. This
        // branch covers a model reply that classified the action but dropped the label.
        if (['photo', 'record_start'].includes(response.command.action)) response.command.subjectRequired = true;
        observation.referenceLabel = SELF_LABEL;
        this.log(`标签冻结 label=${SELF_LABEL} 来源=本地兜底（云端未返回 referenceLabel）` +
          ` action=${response.command.action}`);
      } else if (response.command !== undefined && actionNeedsSubjectSelection(response.command)) {
        // Without the recognised wording there is no way to tell 「给小羽拍」 from a
        // mis-recognised 「给我拍」. If the utterance literally named one of the saved
        // people but the cloud returned no label, refuse instead of silently selecting
        // somebody else — a wrong target costs a full scan cycle and a wrong photo.
        const named = rosterLabelInText(description);
        if (named !== undefined) {
          this.log(`云端未返回称呼但语音提到『${named}』，已拒绝按描述选人`);
          throw new Error(`没有听清你要拍谁：语音里出现了「${named}」，但没有确认称呼，请再说一次`);
        }
        this.log(`未冻结标签，按描述走云端选人 action=${response.command.action}`);
      }
      const pendingSubject = this.groundDolly.snapshot();
      const replacingSubject = response.command?.action === 'select_subject' &&
        ['confirm', 'plan'].includes(pendingSubject.stage);
      if (pendingSubject.active && !replacingSubject &&
        !['stop', 'land', 'record_stop', 'none', 'gimbal', 'gimbal_stop'].includes(response.command?.action ?? '')) {
        throw new Error('拍摄流程进行中，请确认主体，或取消、降落后重试');
      }
      if (response.command !== undefined && actionNeedsSubjectSelection(response.command)) {
        if (waitingForCompositionScan) throw new Error('构图后的主体扫描尚未就绪，请稍后再发起拍摄');
        this.ensureAgentObservation(observation, response.command);
        if (this.closeupSequence?.snapshot().active === true) throw new Error('飞行任务正在执行，请等待结束或先停止任务');
        this.finishAgentObservation(observation.requestId);
        return await this.beginSubjectTask(description, response.command, observation);
      }
      return await this.acceptAgentResponse(observation, response);
    } finally { this.finishAgentObservation(observation.requestId); }
  }

  configureVisualCaptureRelay(url: string, token: string): void {
    const config: VisualCaptureRelay = { url: url.trim(), token: token.trim() };
    if (this.visualCaptureRelay?.url === config.url && this.visualCaptureRelay?.token === config.token) return;
    this.cancelVisualCapture();
    this.visualCaptureRelay = config;
  }

  configureMossObservation(enabled: boolean, apiKey: string): void {
    const key = apiKey.trim();
    if (this.mossDirect === enabled && this.mossObservationKey === key) return;
    this.cancelVisualCapture();
    this.stopFrameObservation();
    this.mossDirect = enabled;
    this.mossObservationKey = key;
    this.emit();
  }

  private observationSnapshot(): VlxFlowSnapshot {
    return this.mossDirect ? this.mossObservation.snapshot() : this.vlxFlow.snapshot();
  }

  async startFrameObservation(instruction: string): Promise<void> {
    if (this.visualCaptureSession !== undefined || ['running', 'connecting'].includes(this.observationSnapshot().phase)) {
      throw new Error('已有画面观察在运行，请先停止');
    }
    if (!this.mossDirect) {
      const relay = this.visualCaptureRelay;
      if (relay === undefined) throw new Error('请先填写 VLX-Flow 中转地址');
      await this.vlxFlow.start(relay.url, relay.token, instruction);
    } else {
      if (this.video.snapshot().state !== 'live') throw new Error('请先连接无人机并打开实时画面');
      const update = (): void => this.emit();
      await this.mossObservation.start(this.requireMossObservationKey(), instruction, () => this.captureMossFrame(), {
        onVideoInput: update, onVideoState: update, onCloudReadState: update, onEvent: update, onClosed: update
      });
    }
    this.emit();
  }

  stopFrameObservation(): void {
    if (this.mossDirect) this.mossObservation.stop();
    else this.vlxFlow.stop();
    this.emit();
  }

  private requireMossObservationKey(): string {
    const key = this.mossObservationKey;
    if (key.length === 0 || /\s/.test(key)) throw new Error('请先在画面观察中填写有效的 MOSS API Key');
    return key;
  }

  private async captureMossFrame(): Promise<MossFrame | undefined> {
    if (this.vlmFramePending || this.video.snapshot().state !== 'live') return undefined;
    try {
      const now = Date.now();
      const frame = await this.captureVlmFrame(now + 900, now, undefined, false, true, undefined, true);
      return { bytes: frame.jpeg, capturedAtMs: frame.capturedAtMs };
    } catch (_) {
      return undefined; // The observation client skips unavailable frames without queuing.
    }
  }

  cancelVisualCapture(): void {
    const event = this.visualCaptureSession;
    if (event === undefined) return;
    this.finishVisualCapture(event, '已取消事件拍摄');
    this.groundDolly.cancel();
  }

  private setVisualCaptureStatus(phase: VisualCapturePhase, message: string): void {
    const observationInstruction = this.visualCaptureSession?.intent.observationInstruction;
    const previous = this.visualCaptureStatus;
    if (previous?.phase === phase && previous.message === message &&
      previous.observationInstruction === observationInstruction) return;
    this.visualCaptureStatus = { phase, message, observationInstruction };
    this.emit();
  }

  private async prepareVisualCapture(description: string): Promise<AgentOutcome> {
    const mossKey = this.mossDirect ? this.requireMossObservationKey() : undefined;
    const relay = this.visualCaptureRelay;
    if (mossKey === undefined &&
      (relay === undefined || !/^wss?:\/\/[^\s/?#@]+(?:[/?][^\s#]*)?$/.test(relay.url) || /[\r\n]/.test(relay.token))) {
      throw new Error('请先在设置中填写 VLX-Flow 中转地址和令牌');
    }
    this.ensureVisualCapturePreparationReady();
    if (this.latestAgentRequestId.length > 0 && this.latestAgentRequestId !== this.acceptedAgentRequestId) {
      throw new Error('请先完成当前操作，再设置事件拍摄');
    }
    const observation = await this.captureAgentObservation(false, undefined, undefined, undefined, true, false);
    observation.purpose = 'visual_capture_intent';
    let event: VisualCaptureSession | undefined;
    try {
      const response = await this.requestCloudAgentAction(observation, description);
      const intent = response.visualCapture;
      const command = response.command;
      if (intent === undefined || command === undefined || command.action === 'none') {
        throw new Error(command?.message ?? '请明确要等待的可见动作、拍摄主体和运镜');
      }
      observation.purpose = observation.context.airborne ? 'shoot_intent' : 'ground_dolly_intent';
      this.ensureAgentObservation(observation, command);
      if ((this.mossDirect ? this.mossObservationKey : undefined) !== mossKey ||
        (mossKey === undefined && this.visualCaptureRelay !== relay) || this.latestAgentRequestId !== observation.requestId) {
        throw new Error('事件拍摄配置或请求已变化，请重新发起');
      }
      this.ensureVisualCapturePreparationReady();
      const telemetry = this.session.snapshot().telemetry;
      if (!observation.context.flightStateFresh || (telemetry.flightAgeMs ?? Infinity) > 1000 ||
        telemetry.flight?.airborne !== observation.context.airborne ||
        (telemetry.cameraAgeMs ?? Infinity) > 1000 || telemetry.camera?.recordingCandidate !== false ||
        (!observation.context.airborne && telemetry.flight?.motorsOn !== false)) {
        throw new Error('飞机和相机状态尚未就绪，未开始事件拍摄');
      }
      event = { intent: intent, relay: relay, mossKey: mossKey };
      this.visualCaptureSession = event;
      this.log(`事件拍摄：已识别条件口令，触发主体=${intent.actor}，动作=${command.action}`);
      this.setVisualCaptureStatus('preparing', '已识别事件拍摄，确认主体后将连接云端观察');
      this.finishAgentObservation(observation.requestId);
      return await this.beginSubjectTask(intent.captureDescription, command, observation, event);
    } catch (error) {
      if (event !== undefined) this.finishVisualCapture(event, asError(error).message);
      throw asError(error);
    } finally { this.finishAgentObservation(observation.requestId); }
  }

  private ensureVisualCapturePreparationReady(): void {
    if (['running', 'connecting'].includes(this.observationSnapshot().phase)) throw new Error('请先停止当前画面观察');
    if (!this.videoSessionEnabled || !this.session.isReliableLinkFresh()) throw new Error('请先连接无人机并恢复实时画面');
    if (this.busyValue || this.groundDolly.snapshot().active || this.nativeTasks.activeOrUnknown() ||
      this.compositionWork !== undefined || this.subjectSearch?.snapshot().active === true ||
      this.closeupSequence.snapshot().active || this.pendingAgentAction !== undefined) {
      throw new Error('请先完成当前操作，再设置事件拍摄');
    }
  }

  private async prepareVisualCaptureMotion(event: VisualCaptureSession, command: AgentAction,
    checkOwner: () => void): Promise<void> {
    checkOwner();
    const kind = command.action === 'dolly_zoom' ? 'dolly' : command.action;
    if (kind !== 'dolly' && kind !== 'circle' && kind !== 'follow') throw new Error('事件运镜类型不受支持');
    const reservation = this.flight.newCancellationToken();
    event.preparation = reservation;
    let result = failure<boolean>(ErrorLayer.TASK, 'EVENT_PREPARE_BUSY', '当前操作未结束，事件运镜未准备');
    await this.run<boolean>('事件拍摄：选人前准备运镜参数', async (token: CancellationToken) => {
      const check = (): void => {
        checkOwner();
        if (event !== this.visualCaptureSession || token.isCancelled() || reservation.isCancelled()) {
          throw new Error('本轮事件运镜准备已取消');
        }
      };
      try {
        check();
        const telemetry = this.session.snapshot().telemetry;
        if (telemetry.flight?.modeRaw === 26 || telemetry.subject?.tracking === true) {
          agentResult(await this.requestSubjectSelection(token));
          await this.waitForReleasedHover(check);
        }
        check();
        if (kind === 'dolly') this.applyAgentDollySettings(command, true);
        if (kind === 'circle') this.nativeConfig = { radiusMeters: command.radiusMeters ?? 2,
          framing: this.nativeConfig.framing, zoom: this.nativeConfig.zoom, retreat: this.nativeConfig.retreat };
        result = await this.prepareNativeTask(kind, token, true, reservation);
        check();
        if (result.ok) {
          const task = this.session.snapshot().telemetry.task;
          if (task?.modeRaw === 9 && [0, 5].includes(task.phaseRaw)) agentResult(await this.requestHoverSubjectScan(token, true));
          check();
        }
      } catch (error) {
        result = failure<boolean>(ErrorLayer.TASK, 'EVENT_PREPARE_FAILED', asError(error).message);
      }
      return result;
    }, true, false);
    checkOwner();
    agentResult(result);
  }

  private waitForVisualCapture(event: VisualCaptureSession, command: AgentAction, isCurrent: () => boolean): Promise<void> {
    const subjectId = command.subjectId;
    if (this.visualCaptureSession !== event || !isCurrent() || subjectId === undefined) {
      return Promise.reject(new Error('已确认的事件拍摄主体失效'));
    }
    if (['running', 'connecting'].includes(this.observationSnapshot().phase)) {
      return Promise.reject(new Error('画面观察已被其他会话占用'));
    }
    return new Promise<void>((resolve: () => void, reject: (error: Error) => void) => {
      const wait: VisualCaptureWait = { subjectId: subjectId, isCurrent: isCurrent,
        deadlineMs: Date.now() + VISUAL_CAPTURE_WAIT_MS, resolve: resolve, reject: reject,
        liveInput: false, videoState: 'starting', cloudReadState: 'waiting', cloudHasRead: false };
      event.wait = wait;
      this.setVisualCaptureStatus('waiting', '正在连接画面观察，保留已确认的主体');
      wait.timer = setInterval((): void => {
        if (!isCurrent() || Date.now() >= wait.deadlineMs) {
          const timeout = wait.cloudReadState === 'reading' ? '等待动作超时，事件拍摄已结束' :
            '等待云端取流确认超时，事件拍摄已结束';
          this.finishVisualCapture(event, !isCurrent() ? '飞机状态已变化，事件拍摄已取消' : timeout);
        } else if (wait.liveInput) {
          this.showVisualCaptureWait(event, wait);
        }
      }, 250);
      const listener: VlxFlowObservationListener = {
        onVideoInput: (acceptFrames: boolean): void => {
          if (this.visualCaptureSession !== event) return;
          if (!acceptFrames) {
            this.finishVisualCapture(event, '事件拍摄需要中转接入本次无人机实时图传');
            return;
          }
          wait.liveInput = true;
          this.showVisualCaptureWait(event, wait);
        },
        onVideoState: (state: VlxFlowVideoState): void => {
          if (this.visualCaptureSession !== event || wait.videoState === state) return;
          wait.videoState = state;
          wait.liveSinceMs = state === 'live' ? Date.now() : undefined;
          this.logVisualCaptureUpload(state);
          this.showVisualCaptureWait(event, wait);
        },
        onCloudReadState: (state: VlxFlowCloudReadState): void => {
          if (this.visualCaptureSession !== event || event.wait !== wait || wait.cloudReadState === state) return;
          wait.cloudReadState = state;
          if (state === 'reading') wait.cloudHasRead = true;
          this.logVisualCaptureUpload(state === 'reading' ? 'cloud_reading' : 'cloud_waiting');
          this.showVisualCaptureWait(event, wait);
        },
        onEvent: (report: VlxFlowEvent): void => { this.acceptVisualCaptureReport(event, wait, report); },
        onClosed: (reason: string): void => {
          if (this.visualCaptureSession !== event) return;
          this.logVisualCaptureUpload('closed');
          this.finishVisualCapture(event, reason);
        }
      };
      this.startVisualCaptureObservation(event, listener).then((): void => {
        const observation = this.observationSnapshot();
        if (observation.phase === 'error') this.finishVisualCapture(event, observation.label);
      }, (error: Error): void => this.finishVisualCapture(event, error.message));
    });
  }

  private startVisualCaptureObservation(event: VisualCaptureSession, listener: VlxFlowObservationListener): Promise<void> {
    const instruction = event.intent.observationInstruction;
    if (event.mossKey !== undefined) {
      return this.mossObservation.start(event.mossKey, instruction, () => this.captureMossFrame(), listener);
    }
    const relay = event.relay;
    if (relay === undefined) return Promise.reject(new Error('中转配置已失效'));
    return this.vlxFlow.start(relay.url, relay.token, instruction, listener);
  }

  private logVisualCaptureUpload(state: string): void {
    if (this.mossDirect) {
      const observation = this.mossObservation.snapshot();
      this.log(`事件拍摄 MOSS：状态=${state}，已接纳帧=${observation.sentFrames}，跳过帧=${observation.droppedFrames}`);
      return;
    }
    const relay = this.vlxFlow.snapshot();
    const upload = this.vlxFlow.uploadSnapshot?.();
    this.log(`事件拍摄中转：状态=${state}，已发帧=${relay.sentFrames}，丢帧=${relay.droppedFrames}，` +
      `最后发送时间=${upload?.lastSentAtMs ?? '无'}，发送耗时=${upload?.lastSendDurationMs ?? '无'}，` +
      `发包数=${upload?.sendBatches ?? 0}，最大合批=${upload?.maxBatchFrames ?? 0}，` +
      `队列峰值=${upload?.maxQueueDepth ?? 0}，最长等待=${upload?.maxQueueWaitMs ?? 0}ms，` +
      `最长发送=${upload?.maxSendDurationMs ?? 0}ms，` +
      `请求关键帧=${upload?.keyframeRequests ?? 0}，最近恢复原因=${upload?.lastRecoveryReason ?? '无'}`);
  }

  private canTriggerVisualCapture(wait: VisualCaptureWait): boolean {
    if (!wait.liveInput || wait.videoState !== 'live' || !wait.isCurrent() || Date.now() >= wait.deadlineMs) return false;
    const preview = this.video.snapshot();
    if (preview.state !== 'live' || preview.stats.waitingForKey || preview.stats.recoveryPaused) return false;
    const subject = this.session.snapshot().telemetry.subject;
    const trackingAge = Date.now() - (subject?.trackingAt ?? 0);
    if (trackedSubjectId(subject) !== wait.subjectId || trackingAge < 0 || trackingAge > 500) return false;
    try { this.ensureDollyHoverReady(); return true; }
    catch (_) { return false; }
  }

  private showVisualCaptureWait(event: VisualCaptureSession, wait: VisualCaptureWait): void {
    if (wait.videoState === 'recovering') {
      this.setVisualCaptureStatus('waiting', event.mossKey === undefined ? '正在恢复中转画面' : '正在恢复 MOSS 画面观察');
      return;
    }
    if (wait.videoState === 'starting') {
      this.setVisualCaptureStatus('waiting', event.mossKey === undefined ? '正在准备中转画面' : '正在等待 MOSS 处理画面');
      return;
    }
    if (wait.cloudReadState !== 'reading') {
      this.setVisualCaptureStatus('waiting', wait.cloudHasRead ?
        '取流已中断，正在等待云端重新取流' : '中转画面已就绪，正在等待云端取流');
      return;
    }
    this.setVisualCaptureStatus('waiting', this.canTriggerVisualCapture(wait) ?
      `${event.mossKey === undefined ? '云端已开始取流' : 'MOSS 已开始观察'}，请做动作：${event.intent.condition}` :
      '等待恢复已确认主体的跟踪和实时画面');
  }

  private acceptVisualCaptureReport(event: VisualCaptureSession, wait: VisualCaptureWait, report: VlxFlowEvent): void {
    if (this.visualCaptureSession !== event || event.wait !== wait || this.observationSnapshot().sentFrames === 0 ||
      (report.type !== 'text' && report.type !== 'alert') || !this.canTriggerVisualCapture(wait)) return;
    const now = Date.now();
    const age = now - report.receivedAtMs;
    if (wait.liveSinceMs === undefined || !Number.isSafeInteger(report.receivedAtMs) || report.receivedAtMs < wait.liveSinceMs ||
      age < 0 || age > VISUAL_CAPTURE_REPORT_MAX_AGE_MS) return;
    if (report.text.trim() !== VISUAL_CAPTURE_HIT_TEXT) return;
    if (event.intent.actor === 'subject' && !isUnambiguousVisualCaptureSubject(
      this.session.snapshot().telemetry.subject, wait.subjectId, now)) return;
    this.log(`事件拍摄：${event.mossKey === undefined ? 'VLX-Flow' : 'MOSS'} 回报命中，触发主体=${event.intent.actor}，已确认主体=#${wait.subjectId}`);
    this.finishVisualCapture(event);
  }

  private finishVisualCapture(event: VisualCaptureSession, error?: string): void {
    if (this.visualCaptureSession !== event) return;
    this.visualCaptureSession = undefined;
    if (error !== undefined && event.preparation !== undefined) this.nativeTasks.discardPreparation(event.preparation);
    const wait = event.wait;
    if (wait !== undefined) {
      if (wait.timer !== undefined) clearInterval(wait.timer);
      if (event.mossKey === undefined) this.vlxFlow.stop();
      else this.mossObservation.stop();
      if (error === undefined) wait.resolve();
      else wait.reject(new Error(error));
    }
    this.setVisualCaptureStatus(error === undefined ? 'triggered' : 'stopped', error ?? '动作已确认，已触发本轮拍摄');
    if (error === undefined) event.triggerStatus = this.visualCaptureStatus;
  }

  private async runPointingVoiceRequest(description: string, mode: SpatialPointingMode,
    sample?: VoicePointingSample): Promise<AgentOutcome | undefined> {
    this.ensureDollyHoverReady();
    const existing = this.groundDolly.snapshot();
    if ((existing.active && !(existing.stage === 'confirm' && existing.previewOnly)) ||
      this.pendingAgentAction !== undefined || this.subjectSearch?.snapshot().active === true ||
      this.closeupSequence?.snapshot().active === true ||
      (this.latestAgentRequestId.length > 0 && this.latestAgentRequestId !== this.acceptedAgentRequestId)) {
      throw new Error('当前拍摄请求仍在进行，请先完成或取消，再使用手势选人');
    }
    const preview = this.video.snapshot();
    const decoderEpoch = preview.stats.decoderEpoch;
    if (preview.stats.waitingForKey || decoderEpoch === undefined || !Number.isSafeInteger(decoderEpoch)) {
      throw new Error('实时画面尚未稳定，请保持指向再说一次');
    }
    if (existing.previewOnly && mode !== 'implicit') this.groundDolly.cancel();
    const state = this.session.snapshot();
    const sessionGeneration = state.generation;
    const observation = await this.captureAgentObservation(false, undefined, undefined, undefined, true, false);
    const isCurrent = (): boolean => observation.requestId === this.latestAgentRequestId &&
      observation.sessionId === this.session.sessionId() && observation.controlGeneration === this.agentGeneration &&
      observation.flightGeneration === this.flight.snapshot().generation &&
      sessionGeneration === this.session.snapshot().generation &&
      this.session.isReliableLinkFresh();
    const checkRequest = (): void => {
      if (!isCurrent()) throw new Error('取景或飞机状态已变化，请重新指向并说一次');
    };
    const check = (): void => {
      checkRequest();
      if (this.video.snapshot().stats.decoderEpoch !== decoderEpoch) throw new Error('取景状态已变化，请重新指向并说一次');
    };
    try {
      const compositionAfter = this.currentCompositionSelection()?.afterMs;
      let alternate: VlmFrame | undefined;
      if (sample !== undefined && sample.sessionGeneration === sessionGeneration &&
        sample.flightGeneration === observation.flightGeneration && sample.controlGeneration === observation.controlGeneration &&
        sample.decoderEpoch === decoderEpoch) {
        const usable = (frame?: VlmFrame): boolean => {
          const frameAge = Date.now() - (frame?.capturedAtMs ?? -Infinity);
          return frame !== undefined && frameAge >= 0 && frameAge <= POINTING_FRAME_WINDOW_MS + 500 &&
            frame.sessionId === observation.sessionId && (compositionAfter === undefined ||
              (frame.capturedAtMs >= compositionAfter &&
                (frame.candidates.length === 0 || frame.candidatesObservedAtMs >= compositionAfter)));
        };
        if (usable(sample.frame)) observation.frame = sample.frame;
        if (usable(sample.alternateFrame)) {
          if (observation.frame === undefined) observation.frame = sample.alternateFrame;
          else if (sample.alternateFrame?.capturedAtMs !== observation.frame.capturedAtMs) alternate = sample.alternateFrame;
        }
      }
      if (mode === 'implicit' && observation.frame === undefined) return undefined;
      observation.purpose = 'shoot_intent';
      observation.spatialPointing = true;
      observation.pointingMode = mode;
      const tracked = state.telemetry.subject;
      const trackingAge = Date.now() - (tracked?.trackingAt ?? -Infinity);
      const previous = observation.context.currentSubjectId;
      if (mode !== 'deictic' || previous === undefined || previous !== this.selectedSubjectId ||
        trackingAge < 0 || trackingAge > 500 || observation.frame?.currentSubjectId !== previous) {
        observation.context.currentSubjectId = undefined;
      }
      check();
      this.log(`指向解析：方式=${mode}，语音=${description}，候选=${observation.frame?.candidates.length ?? 0}，` +
        `取帧年龄=${observation.frame === undefined ? '无' : Date.now() - observation.frame.capturedAtMs}`);
      const response = await this.requestCloudAgentAction(observation, description);
      this.logPointingEvidence('语音帧', response);
      const command = response.command as AgentAction;
      this.ensureAgentObservation(observation, command);
      check();
      this.ensureDollyHoverReady();
      if (mode === 'implicit' && !actionNeedsSubjectSelection(command)) return undefined;
      if (command.action === 'none') return { message: command.message ?? '没有确认要拍摄的动作，请再说一次' };
      if (command.referenceLabel !== undefined || !actionNeedsSubjectSelection(command)) {
        throw new Error('手势选人需要明确的主体拍摄动作，请再说一次');
      }
      const intent = this.subjectTaskIntent(command, observation);
      let frame = observation.frame;
      let proposalEpoch = decoderEpoch;
      let turnedView: PointingTurnView | undefined;
      let targeting = response;
      let selectedId = response.pointingSource === 'gesture' || (mode === 'deictic' &&
        response.pointingSource === 'current' && command.subjectId === observation.context.currentSubjectId &&
        command.subjectId === trackedSubjectId(this.session.snapshot().telemetry.subject)) ?
        command.subjectId : undefined;
      const needsPointingFrame = response.pointingSource === 'gesture' ||
        (mode === 'explicit' && (frame === undefined || frame.candidates.length === 0));

      if (selectedId === undefined && response.pointingOutside === undefined) {
        const retryFrame = alternate ?? (needsPointingFrame ? await this.recoverPointingFrame(check) : undefined);
        if (retryFrame !== undefined) {
          observation.frame = retryFrame;
          try {
            const retry = await this.requestCloudAgentAction(observation, description, Date.now() + 7000);
            check();
            this.logPointingEvidence(alternate === undefined ? '补扫帧' : '备用语音帧', retry);
            // Only a frame captured during the request can authorize a turn. A later scan can recover an onscreen ID.
            if (retry.pointingSource === 'gesture' && retry.command?.action === intent.action &&
              (retry.command.subjectId !== undefined || (alternate !== undefined &&
                (mode === 'implicit' || retry.pointingOutside !== undefined || retry.pointingProjection === 'end_on')))) {
              targeting = retry; selectedId = retry.command.subjectId; frame = retryFrame;
            }
          } catch (error) {
            check(); this.log(`手势候选复核未完成：${asError(error).message}`);
          } finally { observation.frame = frame; }
        }
      }
      if (mode === 'implicit') {
        if (targeting.pointingSource !== 'gesture') return undefined;
        if (existing.previewOnly) this.groundDolly.cancel();
      }
      const outside = targeting.pointingOutside;
      if (selectedId === undefined && targeting.pointingSource === 'gesture' && outside !== undefined &&
        frame !== undefined && frame.jpeg.byteLength > 0 && Date.now() - frame.capturedAtMs >= 0 &&
        Date.now() - frame.capturedAtMs <= 9000) {
        if (this.captureMedia.hasPending('video')) throw new Error('上一轮录像仍在处理中，请等待取回后再寻人');
        const side = outside === 'either' ? (Math.random() < 0.5 ? 'left' : 'right') : outside;
        const direction: SearchTurnDirection = side === 'left' ? 'turn_left' : 'turn_right';
        if (outside === 'either') this.log(`画外指向寻人：左右不明确，本轮选择向${side === 'left' ? '左' : '右'}`);
        turnedView = await this.findPointingTurnView(frame, direction, checkRequest, check);
        checkRequest();
        frame = turnedView.frame;
        proposalEpoch = turnedView.decoderEpoch;
        if (this.video.snapshot().stats.decoderEpoch !== proposalEpoch) throw new Error('取景状态已变化，请重新指向并说一次');
        if (targeting.pointingHasAppearance === true && hasSpokenPointingAppearance(description)) {
          const fresh = await this.captureAgentObservation(false, undefined, undefined, undefined, true, false);
          try {
            if (fresh.sessionId !== observation.sessionId || fresh.flightGeneration !== observation.flightGeneration ||
              fresh.controlGeneration !== observation.controlGeneration || this.session.snapshot().generation !== sessionGeneration) {
              throw new Error('寻人期间飞机状态已变化，请重新发起');
            }
            fresh.purpose = 'shoot_intent'; fresh.frame = frame; fresh.appearanceAfterPointing = true;
            this.finishAgentObservation(fresh.requestId);
            return await this.startGroundDolly(description, intent, fresh, 'hover', command, undefined, direction);
          } finally { this.finishAgentObservation(fresh.requestId); }
        }
        selectedId = targeting.pointingActor !== 'unboxed' && turnedView.initialIds.size > 0 &&
          turnedView.candidates.length === 1 ? turnedView.candidates[0].id : undefined;
      }
      const suggested = frame !== undefined && Date.now() - frame.capturedAtMs <= 9000 ?
        frame.candidates.find((box: SubjectBox): boolean => box.id === selectedId) : undefined;
      const candidates = freshSubjectCandidates(this.session.snapshot().telemetry.subject, this.video.snapshot(), Date.now());
      const needsManualPick = turnedView !== undefined && newPointingCandidates(turnedView.initialIds, candidates).length !== 1;
      this.pointingAnchor = suggested === undefined || needsManualPick ? undefined : matchingPointingCandidate(suggested, candidates);
      this.log(`指向解析：来源=${targeting.pointingSource ?? 'ambiguous'}，推荐=${selectedId ?? '不明确'}，` +
        `当前待确认=${this.pointingAnchor?.id ?? '手动点选'}`);
      const result = await this.startGroundDolly(description, intent, observation,
        'hover', undefined, proposalEpoch);
      if (selectedId === undefined && targeting.pointingProjection === 'end_on') {
        result.message = candidates.length === 0 ? '暂未检测到可选主体，手势的左右方向不明确，请重新指向' :
          '请在画面中点选目标，或重新指向。手势的左右方向不明确';
      } else if (candidates.length === 0) {
        result.message = '暂未检测到可选主体，请保持指向，用「我指的那个人」重新描述拍摄要求';
      } else if (turnedView !== undefined && this.pointingAnchor === undefined) {
        result.message = '请在画面中点选你想拍的人，再确认';
      }
      return result;
    } finally {
      if (observation.requestId === this.latestAgentRequestId && (this.agentFeedback === POINTING_RECOVERY_MESSAGE ||
        this.agentFeedback.startsWith(POINTING_SEARCH_MESSAGE))) {
        this.agentFeedback = ''; this.emit();
      }
      this.finishAgentObservation(observation.requestId);
    }
  }

  private logPointingEvidence(round: string, response: AgentResponse): void {
    this.log(`指向判定：取帧=${round}，来源=${response.pointingSource ?? 'ambiguous'}，` +
      `指向者=${response.pointingActor ?? '未确认'}，投影=${response.pointingProjection ?? '未确认'}，` +
      `目标=${response.command?.subjectId ?? '无'}，画外方向=${response.pointingOutside ?? '无'}`);
  }

  private async findPointingTurnView(initial: VlmFrame, direction: SearchTurnDirection,
    check: () => void, checkInitialView: () => void): Promise<PointingTurnView> {
    const initialIds = new Set<number>(initial.candidates.map((box: SubjectBox): number => box.id));
    let turned = false;
    let settledAt = 0;
    let found: PointingTurnView | undefined;
    const side = direction === 'turn_left' ? '左' : '右';
    const search = new AutoSubjectSearch((): void => {
      const progress = search.snapshot();
      if (this.subjectSearch !== search || !progress.active) return;
      this.agentFeedback = `${POINTING_SEARCH_MESSAGE}，向${side}转…`;
      this.log(`画外指向寻人：方向=${side}，阶段=${progress.stage}，自转次数=${progress.turns}`);
      this.emit();
    });
    this.subjectSearch = search;
    await search.find({
      isCurrent: (): boolean => { try { check(); return true; } catch (_) { return false; } },
      settle: async (deadline: number): Promise<void> => { settledAt = await this.settleSubjectSearch(check, deadline); },
      turn: async (seconds: number, deadline: number): Promise<void> => {
        if (!turned) {
          checkInitialView();
          if (Date.now() - initial.capturedAtMs > 9000) throw new Error('原指向画面已过期，请重新指向');
          const before = freshSubjectCandidates(this.session.snapshot().telemetry.subject, this.video.snapshot(), Date.now());
          for (const candidate of before) initialIds.add(candidate.id);
        }
        await this.turnForSubjectSearch(seconds, check, deadline, direction, true);
        turned = true;
      },
      inspect: async (deadline: number): Promise<SubjectSearchResult> => {
        if (!turned) return { status: 'not_found' };
        const view = await this.readPointingTurnView(initialIds, settledAt, check, deadline);
        if (view.candidates.length === 0) return { status: 'not_found' };
        found = view;
        // This ID only stops the shared search loop. The full set determines whether to suggest or require a tap.
        return { status: 'found', subjectId: view.candidates[0].id };
      }
    });
    check();
    if (found === undefined) throw new Error('未取得转向后的新候选，请重新指向');
    return found;
  }

  private async readPointingTurnView(initialIds: Set<number>, settledAt: number, check: () => void,
    deadline: number): Promise<PointingTurnView> {
    const pictureDeadline = Math.min(deadline, Date.now() + SEARCH_PICTURE_WAIT_MS);
    while (Date.now() < pictureDeadline) {
      this.ensureSubjectSearchCurrent(check, deadline, false, true);
      const decoderEpoch = this.video.snapshot().stats.decoderEpoch;
      try {
        const frame = await this.captureVlmFrame(pictureDeadline, settledAt,
          (): void => this.ensureSubjectSearchCurrent(check, deadline, false, true));
        check();
        if (decoderEpoch === undefined || this.video.snapshot().stats.decoderEpoch !== decoderEpoch ||
          searchPictureNeedsRecovery(this.video.snapshot())) {
          throw new SubjectSearchFrameUnavailable('decoder_changed', '转向后的画面已变化');
        }
        const verifyBy = Math.min(pictureDeadline, Date.now() + 500);
        while (Date.now() < verifyBy) {
          this.ensureSubjectSearchCurrent(check, deadline, false, true);
          const preview = this.video.snapshot();
          if (preview.stats.decoderEpoch !== decoderEpoch || searchPictureNeedsRecovery(preview)) {
            throw new SubjectSearchFrameUnavailable('decoder_changed', '复核新候选时画面已变化');
          }
          const subject = this.session.snapshot().telemetry.subject;
          const age = Date.now() - (subject?.detectionAt ?? -Infinity);
          if ((subject?.detectionAt ?? -1) > frame.candidatesObservedAtMs && age >= 0 && age <= 500) {
            const current = freshSubjectCandidates(subject, preview, Date.now());
            const candidates = stableNewPointingCandidates(initialIds, frame.candidates, current);
            return { frame: frame, initialIds: initialIds, candidates: candidates, decoderEpoch: decoderEpoch };
          }
          await new Promise<void>((resolve: () => void) => setTimeout(resolve, 50));
        }
        throw new SubjectSearchFrameUnavailable('candidate_unmatched', '未收到新的候选回报用于复核');
      } catch (error) {
        if (!(error instanceof SubjectSearchFrameUnavailable)) throw error as Error;
        this.log(`画外指向寻人：等待新帧，原因=${error.reason}`);
        await this.waitForSubjectSearchPicture(check, pictureDeadline, true);
        settledAt = await this.settleSubjectSearch(check, pictureDeadline);
      }
    }
    throw new Error('未取得转向后的有效画面，寻人已停止');
  }

  private async recoverPointingFrame(check: () => void): Promise<VlmFrame | undefined> {
    check(); this.ensureDollyHoverReady();
    this.agentFeedback = POINTING_RECOVERY_MESSAGE; this.emit();
    const deadline = Date.now() + 8500;
    let minimum = Date.now();
    const state = this.session.snapshot();
    const flight = this.flight.snapshot();
    const subject = state.telemetry.subject;
    if (this.isOrdinarySubjectHover(state, flight) && subject?.tracking !== true && subject?.scanStateRaw === 0) {
      let scanStarted = false;
      await this.run<string>('手势候选扫描', async (token: CancellationToken) => {
        const valid = (): boolean => {
          try { check(); } catch (_) { return false; }
          const current = this.session.snapshot();
          return !token.isCancelled() && this.isOrdinarySubjectHover(current, this.flight.snapshot()) &&
            current.telemetry.subject?.tracking !== true && (current.telemetry.cameraAgeMs ?? Infinity) <= 1000 &&
            current.telemetry.camera?.recordingCandidate === false && !this.camera.snapshot().recordingRequested &&
            this.speech?.isListeningOnce() !== true;
        };
        const result = await this.requestHoverSubjectScan(token, true, deadline, valid);
        scanStarted = result.ok && valid();
        if (scanStarted) this.autoScanRequestedGeneration = flight.generation;
        return result;
      });
      check();
      if (!scanStarted) { this.log('手势候选恢复：飞机未确认开启本轮扫描'); return undefined; }
      minimum = Math.max(minimum, this.session.snapshot().telemetry.subject?.scanObservedAt ?? minimum);
    }
    let reason = '没有新鲜候选';
    while (Date.now() < deadline) {
      check();
      const current = this.session.snapshot().telemetry;
      if (!this.busyValue && !this.vlmFramePending && (current.subject?.detectionAt ?? -1) >= minimum &&
        freshSubjectCandidates(current.subject, this.video.snapshot(), Date.now()).length > 0) {
        try {
          const frame = await this.captureVlmFrame(Math.min(deadline, Date.now() + 850), minimum, check);
          check();
          if (frame.candidates.length > 0 && frame.candidatesObservedAtMs >= minimum) return frame;
          reason = '新帧与本轮候选未配对';
        } catch (error) { reason = asError(error).message; check(); }
      }
      await new Promise<void>((resolve: () => void) => setTimeout(resolve, 100));
    }
    this.log(`手势候选恢复：${reason}`);
    return undefined;
  }

  private async classifyAlongsideWork(description: string, includeImage: boolean = true): Promise<AgentOutcome | undefined> {
    if (this.controlIntentOwner !== undefined) throw new Error('已有独立云台意图请求正在处理');
    // Do not compete with a search/cloud request for its image or owner. When
    // only a confirmation is pending, retain normal visual retargeting input.
    const visualRequestActive = this.subjectSearch?.snapshot().active === true ||
      ((this.latestAgentRequestId?.length ?? 0) > 0 && this.latestAgentRequestId !== this.acceptedAgentRequestId);
    const observation = await this.captureAgentObservation(false, undefined, undefined, undefined, false, includeImage && !visualRequestActive);
    if (this.controlIntentOwner !== undefined) throw new Error('已有独立云台意图请求正在处理');
    observation.purpose = observation.context.flightStateFresh && !observation.context.airborne &&
      this.session.snapshot().telemetry.flight?.motorsOn === false ? 'ground_dolly_intent' : 'shoot_intent';
    this.controlIntentOwner = observation.requestId;
    try {
      const isCurrent = (): boolean => this.controlIntentOwner === observation.requestId &&
        observation.controlGeneration === this.agentGeneration && observation.sessionId === this.session.sessionId() &&
        observation.flightGeneration === this.flight.snapshot().generation && this.session.isReliableLinkFresh();
      const response = await this.requestCloudAgentAction(observation, description, undefined, true);
      if (!isCurrent()) throw new Error('云台意图请求已取消或飞机会话发生变化');
      validateAgentResponse(response, observation, this.session.sessionId(), this.flight.snapshot().generation, Date.now());
      const command = response.command as AgentAction;
      this.ensureAgentObservation(observation, command);
      if (command.action === 'compose_half_body') throw new Error('当前有其他操作或拍摄任务，请完成后再构图');
      if (['gimbal', 'gimbal_stop', 'none', 'stop', 'land', 'record_stop'].includes(command.action)) {
        return this.performAgentAction(observation, command);
      }
      // A flight/task request is re-observed through its normal path only
      // after any automatic search relinquishes its flight controls.
      return undefined;
    } finally {
      if (this.controlIntentOwner === observation.requestId) this.controlIntentOwner = undefined;
    }
  }

  private cancelControlIntent(): void {
    this.controlIntentOwner = undefined; this.controlIntentVlm?.cancelPending();
  }

  private async beginSubjectTask(description: string, command: AgentAction,
    observation: AgentObservation, visualCapture?: VisualCaptureSession): Promise<AgentOutcome> {
    const pending = this.groundDolly.snapshot();
    if (pending.active) {
      if (command.action !== 'select_subject' || !['confirm', 'plan'].includes(pending.stage) || pending.plan === undefined) {
        throw new Error('主体任务流程进行中，请确认主体，或停止、降落后重试');
      }
      command = this.retargetSubjectTask(pending.plan, command);
      this.groundDolly.cancel();
    }
    if (this.closeupSequence?.snapshot().active === true) throw new Error('飞行任务正在执行，请等待结束或先停止任务');
    const state = this.session.snapshot();
    const grounded = observation.context.flightStateFresh && !observation.context.airborne &&
      state.telemetry.flight?.motorsOn === false;
    if (grounded && ['photo', 'record_start', 'select_subject'].includes(command.action)) {
      throw new Error('指定主体需要悬停扫描，请先起飞，再描述要选择的主体；本次未发送起飞请求');
    }
    this.ensureAgentObservation(observation, command);
    if (grounded) await this.recoverPreviousGroundedVideo(observation);
    if (observation.requestId !== this.latestAgentRequestId) {
      throw new Error('本次主体任务请求已被新请求替代，未开始任务');
    }
    this.ensureAgentObservation(observation, command);
    return this.startGroundDolly(description, this.subjectTaskIntent(command, observation), observation,
      grounded ? 'ground' : 'hover', grounded ? undefined : command, undefined, 'turn_left', visualCapture);
  }

  private subjectTaskIntent(command: AgentAction, observation: AgentObservation): AgentAction {
    const intent: AgentAction = { action: command.action };
    if (command.referenceLabel !== undefined) intent.referenceLabel = command.referenceLabel;
    if (command.action === 'dolly_zoom') {
      intent.framing = command.framing ?? (command.recipe === 'dolly_circle' ? '半身' : observation.context.framing);
      intent.zoom = command.zoom ?? (command.recipe === 'dolly_circle' ? 3 : observation.context.zoom);
      intent.retreat = command.retreat ?? (command.recipe === 'dolly_circle' ? true : observation.context.retreat);
      if (command.recipe !== undefined) intent.recipe = command.recipe;
    }
    if (command.action === 'circle') intent.radiusMeters = command.radiusMeters ?? observation.context.radiusMeters;
    return intent;
  }

  private retargetSubjectTask(original: AgentAction, selection: AgentAction): AgentAction {
    const command: AgentAction = { action: original.action };
    if (selection.subjectId !== undefined) command.subjectId = selection.subjectId;
    else if (['photo', 'record_start', 'select_subject'].includes(original.action)) command.subjectRequired = true;
    if (original.referenceLabel !== undefined) command.referenceLabel = original.referenceLabel;
    if (original.action === 'dolly_zoom') {
      if (original.framing !== undefined) command.framing = original.framing;
      if (original.zoom !== undefined) command.zoom = original.zoom;
      if (original.retreat !== undefined) command.retreat = original.retreat;
      if (original.recipe !== undefined) command.recipe = original.recipe;
    }
    if (original.action === 'circle' && original.radiusMeters !== undefined) command.radiusMeters = original.radiusMeters;
    return command;
  }

  private async recoverPreviousGroundedVideo(observation: AgentObservation): Promise<void> {
    if (!this.captureMedia.hasPending('video')) return;
    let recovered = false;
    let recoveryError = '上次拍摄素材正在处理中，请稍后重试';
    const check = (): void => {
      if (this.session.sessionId() !== observation.sessionId || this.agentGeneration !== observation.controlGeneration ||
        this.flight.snapshot().generation !== observation.flightGeneration ||
        this.session.snapshot().phase !== 'ready' || !this.session.isReliableLinkFresh()) {
        throw new Error('整理上次素材已取消或飞机状态已变化');
      }
    };
    await this.run<string>('整理上次拍摄素材', async (token: CancellationToken) => {
      this.captureRecoveryToken = token;
      try {
        check();
        this.agentFeedback = '正在核对上次拍摄的录像目录…';
        this.emit();
        const originals = await this.captureMedia.reconcileGroundedVideo(token, (message: string): void => {
          this.agentFeedback = message;
          this.emit();
        });
        check();
        if (originals.length > 0) this.presentAgentMediaGroup('video', originals);
        const message = originals.length > 0 ? `已保留上次拍摄的${originals.length}段原片，继续本次拍摄` :
          '上次目录确认未生成新录像，已关闭空素材记录，继续本次拍摄';
        recovered = true;
        return success(message);
      } catch (error) {
        recoveryError = asError(error).message;
        return failure<string>(ErrorLayer.TASK, 'PREVIOUS_CAPTURE_RECOVERY_FAILED', recoveryError);
      } finally {
        if (this.captureRecoveryToken === token) this.captureRecoveryToken = undefined;
      }
    });
    if (!recovered) throw new Error(recoveryError);
  }

  private ensureDollyHoverReady(allowCompleted: boolean = false, allowVideoWait: boolean = false): void {
    const state = this.session.snapshot();
    const telemetry = state.telemetry;
    const flight = this.flight.snapshot();
    const camera = this.camera.snapshot();
    if (this.busyValue || this.nativeTasks.snapshot().busy || camera.operationActive) {
      throw new Error('当前操作尚未结束，请稍后再拍摄');
    }
    if (state.phase !== 'ready' || !state.deviceVerified || !this.session.isReliableLinkFresh() ||
      (state.downlinkAgeMs ?? Infinity) > 1000 || (!allowVideoWait && ((state.videoAgeMs ?? Infinity) > 1000 ||
      this.video.snapshot().state !== 'live'))) throw new Error('实时画面或飞机连接尚未就绪，请稍后再拍摄');
    if (!flight.takeoffSent || !flight.takeoffAcknowledged || flight.movementActive || flight.landRequested || flight.landSent ||
      (telemetry.flightAgeMs ?? Infinity) > 1000 || telemetry.flight?.airborne !== true ||
      telemetry.flight.motorsOn !== true || ![6, 26].includes(telemetry.flight.modeRaw)) {
      throw new Error('尚未确认本轮稳定悬停，未开始主体任务');
    }
    if ((telemetry.cameraAgeMs ?? Infinity) > 1000 || telemetry.camera?.recordingCandidate !== false || camera.recordingRequested) {
      throw new Error('相机仍在录制或状态不明确，请等待相机空闲后再拍摄');
    }
    if (this.nativeTasks.activeOrUnknown()) throw new Error('原生任务仍在执行或状态不明确，请等待结束或先停止任务');
    const completed = allowCompleted && flight.nativeTaskMayFly && this.nativeTasks.canCompleteForHover().ok;
    const task = telemetry.task;
    if ((telemetry.taskAgeMs ?? Infinity) > 1000 || task === undefined ||
      (!completed && !((task.phaseRaw === 0 && task.modeRaw === 0) ||
        (telemetry.flight.modeRaw === 6 && [0, 5].includes(task.phaseRaw) && task.modeRaw === 9))) ||
      (flight.nativeTaskMayFly && !completed)) {
      throw new Error('飞行任务尚未恢复悬停就绪，请等待任务结束后重试');
    }
    if (telemetry.flight.modeRaw === 26) {
      const age = Date.now() - (telemetry.subject?.trackingAt ?? 0);
      if (trackedSubjectId(telemetry.subject) === undefined || age < 0 || age > 500) {
        throw new Error('当前主体跟踪尚未稳定，请等待新画面后重试');
      }
    }
  }

  private async interruptSubjectSearchForControl(): Promise<void> {
    if (this.subjectSearch?.snapshot().active !== true) return;
    this.cancelAgentAction(true);
    if (this.flight.snapshot().movementActive) {
      agentResult(await this.flight.centerSticks());
      const deadline = Date.now() + 1000;
      while (this.flight.snapshot().movementActive && Date.now() < deadline) {
        await new Promise<void>((resolve: () => void) => setTimeout(resolve, 25));
      }
      if (this.flight.snapshot().movementActive) throw new Error('寻人自转尚未结束，请稍后重试');
    }
  }

  private ensureSubjectSearchCurrent(check: () => void, deadlineMs: number, rotating: boolean = false,
    allowVideoWait: boolean = false): void {
    check();
    if (Date.now() >= deadlineMs) throw new Error('自动寻人已达到总时限，未开始拍摄');
    if (!rotating) { this.ensureDollyHoverReady(false, allowVideoWait); return; }
    const flight = this.flight.snapshot();
    const state = this.session.snapshot();
    const telemetry = state.telemetry;
    if (this.busyValue || !this.session.isActionLinkFresh() || !flight.takeoffAcknowledged ||
      flight.nativeTaskMayFly || flight.landRequested || flight.landSent || this.nativeTasks.activeOrUnknown() ||
      (telemetry.flightAgeMs ?? Infinity) > 1000 || telemetry.flight?.modeRaw !== 6 ||
      telemetry.flight.airborne !== true || telemetry.flight.motorsOn !== true ||
      (telemetry.taskAgeMs ?? Infinity) > 1000 || telemetry.task === undefined ||
      !((telemetry.task.phaseRaw === 0 && telemetry.task.modeRaw === 0) ||
        ([0, 5].includes(telemetry.task.phaseRaw) && telemetry.task.modeRaw === 9)) ||
      (telemetry.cameraAgeMs ?? Infinity) > 1000 || telemetry.camera?.recordingCandidate !== false ||
      this.camera.snapshot().recordingRequested || this.camera.snapshot().operationActive ||
      this.video.snapshot().state !== 'live' || this.video.snapshot().stats?.waitingForKey === true) {
      throw new Error('自动寻人的悬停、任务、相机或图传状态已变化');
    }
  }

  private async waitForSubjectSearchPicture(check: () => void, deadlineMs: number, force: boolean = false): Promise<boolean> {
    this.ensureSubjectSearchCurrent(check, Infinity, false, true);
    if (Date.now() >= deadlineMs) throw new Error('等待寻人画面恢复超时，已保持悬停并停止搜索');
    if (!force && !searchPictureNeedsRecovery(this.video.snapshot())) return false;
    const started = Date.now();
    const deadline = Math.min(deadlineMs, started + SEARCH_PICTURE_WAIT_MS);
    const stable = new SubjectSearchPictureStability();
    this.agentFeedback = '寻人已暂停转向，正在等待实时画面恢复…';
    this.autoScanMessage = this.agentFeedback;
    this.log(`自动寻人画面：进入恢复等待，截止=${deadline}，转向次数=${this.subjectSearch?.snapshot().turns ?? 0}`);
    this.emit();
    while (Date.now() < deadline) {
      this.ensureSubjectSearchCurrent(check, deadlineMs, false, true);
      const preview = this.video.snapshot();
      if (preview.stats?.recoveryPaused === true || preview.stats?.running === false || preview.state === 'stopped') {
        throw new Error('图传自动恢复已暂停或预览已关闭，请恢复画面后重新寻人');
      }
      this.pollVideoKeyframeRecovery();
      if (stable.observe(this.video.snapshot(), Date.now())) {
        this.ensureSubjectSearchCurrent(check, deadlineMs, false, true);
        this.subjectSearchPictureRevision = (this.subjectSearchPictureRevision ?? 0) + 1;
        this.log(`自动寻人画面：已恢复稳定新输出，等待=${Date.now() - started}ms，解码轮次=${this.video.snapshot().stats?.decoderEpoch ?? '无'}`);
        this.agentFeedback = '实时画面已恢复，继续寻找同一目标…'; this.autoScanMessage = this.agentFeedback; this.emit();
        return true;
      }
      await new Promise<void>((resolve: () => void) => setTimeout(resolve, Math.min(100, Math.max(1, deadline - Date.now()))));
    }
    this.ensureSubjectSearchCurrent(check, Infinity, false, true);
    throw new Error('等待寻人画面恢复超时，已保持悬停并停止搜索');
  }

  private async settleSubjectSearch(check: () => void, deadlineMs: number): Promise<number> {
    let since = Date.now();
    let deadline = Math.min(deadlineMs, since + 5000);
    let transientSince: number | undefined;
    while (Date.now() < deadline) {
      if (await this.waitForSubjectSearchPicture(check, deadlineMs)) {
        since = Date.now(); deadline = Math.min(deadlineMs, since + 5000);
      }
      try {
        this.ensureSubjectSearchCurrent(check, deadlineMs);
        transientSince = undefined;
      } catch (error) {
        // A brief aircraft-side transition report must not end the whole search. Wait for
        // it to clear inside a bounded window, and record the exact mode and task payload,
        // because those numbers are the only evidence when the aircraft reports a state
        // the app does not expect.
        if (!transientHoverState(asError(error))) throw error as Error;
        const now = Date.now();
        transientSince = transientSince ?? now;
        if (now - transientSince > HOVER_TRANSIENT_GRACE_MS) throw error as Error;
        const state = this.session.snapshot().telemetry;
        this.log(`自动寻人：悬停状态短暂变化，模式=${state.flight?.modeRaw ?? '未知'}，` +
          `任务=${state.task?.payloadHex ?? '未知'}，等待恢复`);
        since = now;
        await new Promise<void>((resolve: () => void) => setTimeout(resolve, 100));
        continue;
      }
      const telemetry = this.session.snapshot().telemetry;
      if (Date.now() - since >= 500 && (telemetry.flight?.observedAtMs ?? -1) >= since &&
        (telemetry.task?.observedAtMs ?? -1) >= since && (telemetry.camera?.observedAtMs ?? -1) >= since &&
        (telemetry.subject?.detectionAt ?? -1) >= since) return Date.now();
      await new Promise<void>((resolve: () => void) => setTimeout(resolve, 50));
    }
    check();
    throw new Error('寻人转向后未确认稳定的新鲜画面，已停止搜索');
  }

  private async turnForSubjectSearch(seconds: number, check: () => void, deadlineMs: number,
    direction: SearchTurnDirection = 'turn_left', requireFreshPicture: boolean = false): Promise<void> {
    this.ensureSubjectSearchCurrent(check, deadlineMs);
    const token = this.flight.newCancellationToken(); this.subjectSearchToken = token;
    try {
      if (this.session.snapshot().telemetry.subject?.tracking === true ||
        this.session.snapshot().telemetry.flight?.modeRaw === 26) {
        agentResult(await this.requestSubjectSelection(token, undefined, deadlineMs));
        const releaseDeadline = Math.min(deadlineMs, Date.now() + 4000);
        while (Date.now() < releaseDeadline) {
          check();
          if (token.isCancelled()) throw new Error('自动寻人已取消');
          const state = this.session.snapshot();
          if (this.isOrdinarySubjectHover(state, this.flight.snapshot()) && state.telemetry.subject?.tracking !== true) break;
          await new Promise<void>((resolve: () => void) => setTimeout(resolve, 50));
        }
        check();
        if (!this.isOrdinarySubjectHover(this.session.snapshot(), this.flight.snapshot())) {
          throw new Error('退出跟踪后尚未恢复普通悬停，未继续自转');
        }
      }
      const state = this.session.snapshot();
      if (state.telemetry.task?.modeRaw === 9 || state.telemetry.subject?.scanStateRaw !== 1) {
        agentResult(await this.requestHoverSubjectScan(token, true, deadlineMs));
      }
      if (requireFreshPicture) await this.waitForSubjectSearchPicture(check, deadlineMs);
      this.ensureSubjectSearchCurrent(check, deadlineMs, true);
      if (token.isCancelled() || Date.now() + seconds * 1000 >= deadlineMs) throw new Error('自动寻人已取消或达到总时限');
      const moved = await this.flight.move(direction, seconds, token, (): boolean => {
        try {
          this.ensureSubjectSearchCurrent(check, deadlineMs, true);
          return !token.isCancelled() && (!requireFreshPicture || !searchPictureNeedsRecovery(this.video.snapshot()));
        }
        catch (_) { return false; }
      });
      if (!moved.ok && ['MOVEMENT_CONTEXT_CHANGED', 'MOVEMENT_LINK_LOST'].includes(moved.error?.code ?? '')) {
        this.ensureSubjectSearchCurrent(check, deadlineMs, false, true);
        if (searchPictureNeedsRecovery(this.video.snapshot())) {
          this.log('自动寻人画面：转向期间画面失效，已回中，等待恢复后继续观察');
          await this.waitForSubjectSearchPicture(check, deadlineMs, true);
          return;
        }
      }
      agentResult(moved);
      check();
    } finally {
      if (this.subjectSearchToken === token) this.subjectSearchToken = undefined;
    }
  }

  // Runs the on-device 1:1 comparison for a frozen roster label. Returning undefined
  // means the local path is unavailable, so the caller keeps the cloud selection.
  private async selectByReference(frame: VlmFrame, ground: AgentObservation,
    check: () => void): Promise<ReferencePick | undefined> {
    const label = ground.referenceLabel;
    const rgba = frame.rgba;
    if (label === undefined || rgba === undefined || frame.candidates.length === 0) return undefined;
    try {
      const reference = await this.referencePhotos.read(label);
      if (reference === undefined) return undefined;
      const comma = reference.indexOf(',');
      if (comma < 0) return undefined;
      const jpeg = new util.Base64Helper().decodeSync(reference.substring(comma + 1));
      await this.faceProbe.loadReference(label, jpeg);
      check();
      const report = await this.faceProbe.run({ rgba: rgba, width: frame.width, height: frame.height },
        frame.candidates);
      check();
      if (!report.ok) {
        this.log(`端侧比对不可用，回落云端：${report.message}`);
        return undefined;
      }
      const pick = pickReferenceMatch(report.candidates);
      const detail = report.candidates.map((item: ProbeCandidateResult): string =>
        `#${item.id}=${item.similarity.toFixed(3)}(${item.faceWidth}x${item.faceHeight}px)`).join(' ');
      this.log(`端侧比对『${label}』：${detail} → ${pick.status}` +
        (pick.subjectId === undefined ? '' : ` #${pick.subjectId}`));
      this.agentFeedback = pick.status === 'found' ?
        `端侧比对『${label}』命中 #${pick.subjectId}（相似度 ${pick.similarity.toFixed(2)}）` :
        pick.status === 'ambiguous' ? pick.message : `画面中未找到『${label}』`;
      this.emit();
      return pick;
    } catch (error) {
      this.log(`端侧比对失败，回落云端：${asError(error).message}`);
      return undefined;
    }
  }

  private async findSubjectForTask(text: string, ground: AgentObservation, entry: 'ground' | 'hover',
    inferred: AgentAction | undefined, check: () => void, direction: SearchTurnDirection): Promise<AgentAction | undefined> {
    let selectedObservation: AgentObservation | undefined;
    let firstView = true;
    let settledAt = Date.now();
    const initialPictureRevision = this.subjectSearchPictureRevision ?? 0;
    const roster = ground.referenceLabel;
    const search = new AutoSubjectSearch((): void => {
      const progress = this.subjectSearch?.snapshot();
      if (this.subjectSearch !== search || progress === undefined) return;
      const message = roster === undefined ? progress.message : `按『${roster}』寻找：${progress.message}`;
      this.agentFeedback = message; this.autoScanMessage = message;
      this.log(`自动寻人：阶段=${progress.stage}，自转次数=${progress.turns}，${progress.message}` +
        (roster === undefined ? '' : `，参考称呼=${roster}`));
      this.emit();
    });
    this.subjectSearch = search;
    const id = await search.find({
      isCurrent: (): boolean => { try { check(); return true; } catch (_) { return false; } },
      settle: async (deadline: number): Promise<void> => { settledAt = await this.settleSubjectSearch(check, deadline); },
      turn: (seconds: number, deadline: number): Promise<void> =>
        this.turnForSubjectSearch(seconds, check, deadline, direction, ground.appearanceAfterPointing === true),
      inspect: async (deadline: number): Promise<SubjectSearchResult> => {
        let pictureDeadline: number | undefined;
        while (true) {
        this.ensureSubjectSearchCurrent(check, deadline, false, true);
        if (searchPictureNeedsRecovery(this.video.snapshot())) {
          firstView = false;
          pictureDeadline = pictureDeadline ?? Math.min(deadline, Date.now() + SEARCH_PICTURE_WAIT_MS);
          await this.waitForSubjectSearchPicture(check, pictureDeadline, true);
          settledAt = await this.settleSubjectSearch(check, pictureDeadline);
        }
        this.ensureSubjectSearchCurrent(check, deadline);
        const epoch = this.video.snapshot().stats?.decoderEpoch;
        let observation: AgentObservation | undefined;
        try {
          observation = await this.captureAgentObservation(false, pictureDeadline ?? deadline, settledAt,
            (): void => this.ensureSubjectSearchCurrent(check, deadline, false, true),
            true, true, ground.referenceLabel !== undefined);
          this.ensureSubjectSearchCurrent(check, deadline, false, true);
          if (this.video.snapshot().stats?.decoderEpoch !== epoch || searchPictureNeedsRecovery(this.video.snapshot())) {
            throw new SubjectSearchFrameUnavailable('decoder_changed', '寻人取帧期间画面已变化，等待新画面');
          }
          const frame = observation.frame;
          this.log(`寻人帧校验：停稳时间=${settledAt}，帧时间=${frame?.capturedAtMs ?? '无'}，` +
            `帧距停稳=${frame === undefined ? '无' : frame.capturedAtMs - settledAt}ms，候选时间=${frame?.candidatesObservedAtMs ?? '无'}，` +
            `会话=${observation.sessionId}/${frame?.sessionId ?? '无'}，解码轮次=${epoch ?? '无'}/${this.video.snapshot().stats?.decoderEpoch ?? '无'}`);
          if (frame === undefined || frame.sessionId !== observation.sessionId ||
            !Number.isSafeInteger(frame.capturedAtMs) || !Number.isSafeInteger(frame.candidatesObservedAtMs) ||
            Math.abs(frame.capturedAtMs - frame.candidatesObservedAtMs) > 200 ||
            frame.capturedAtMs < settledAt || frame.capturedAtMs > Date.now() ||
            this.video.snapshot().stats?.decoderEpoch !== epoch) throw new Error('寻人未取得本次停稳后的有效新帧');
          const canReuse = firstView && entry === 'hover' && inferred?.subjectId !== undefined && !isSelfSubjectRequest(text) &&
            (this.subjectSearchPictureRevision ?? 0) === initialPictureRevision;
          firstView = false;
          this.log(`寻人选人样本：画面时间=${frame.capturedAtMs}，候选=${frame.candidates.length}，入口=${entry}`);
          if (frame.candidates.length === 0) return { status: 'not_found' };
          observation.purpose = 'subject_selection';
          observation.referenceLabel = ground.referenceLabel;
          if (ground.appearanceAfterPointing === true) observation.appearanceAfterPointing = true;
          let selected: AgentAction;
          // A frozen roster label resolves on device first. Undefined means the local path
          // is unavailable and the cloud selection below stays exactly as it was.
          const localPick = await this.selectByReference(frame, ground, check);
          check();
          if (localPick !== undefined && localPick.status === 'not_found') return { status: 'not_found' };
          if (localPick !== undefined && (localPick.status === 'ambiguous' || localPick.subjectId === undefined)) {
            return { status: 'ambiguous', message: localPick.message };
          }
          if (localPick !== undefined && localPick.subjectId !== undefined) {
            this.ensureAgentObservation(observation, { action: 'select_subject', subjectId: localPick.subjectId });
            selected = { action: 'select_subject', subjectId: localPick.subjectId };
          } else if (canReuse && inferred !== undefined) {
            this.ensureAgentObservation(ground, inferred);
            selected = { action: 'select_subject', subjectId: inferred.subjectId };
            this.log(`复用本次云端选人结果并核对新画面：主体 #${inferred.subjectId}`);
          } else {
            selected = (await this.requestCloudAgentAction(observation, text, deadline)).command as AgentAction;
          }
          this.ensureSubjectSearchCurrent(check, deadline, false, true);
          if (this.video.snapshot().stats?.decoderEpoch !== epoch || searchPictureNeedsRecovery(this.video.snapshot())) {
            throw new SubjectSearchFrameUnavailable('decoder_changed', '寻人识别期间画面已变化，丢弃旧结果后重新观察');
          }
          this.ensureAgentObservation(observation, selected);
          if (selected.action === 'none') return { status: selected.selectionStatus ?? 'ambiguous', message: selected.message };
          if (selected.action !== 'select_subject' || selected.subjectId === undefined) throw new Error('寻人阶段未返回有效主体');
          selectedObservation = observation;
          return { status: 'found', subjectId: selected.subjectId };
        } catch (error) {
          if (!(error instanceof SubjectSearchFrameUnavailable)) throw error as Error;
          this.ensureSubjectSearchCurrent(check, deadline, false, true);
          firstView = false; selectedObservation = undefined;
          pictureDeadline = pictureDeadline ?? Math.min(deadline, Date.now() + SEARCH_PICTURE_WAIT_MS);
          this.log(`自动寻人画面：本轮观察待重取，原因=${error.reason}，截止=${pictureDeadline}`);
          await this.waitForSubjectSearchPicture(check, pictureDeadline, true);
          settledAt = await this.settleSubjectSearch(check, pictureDeadline);
        } finally {
          if (observation !== undefined) this.finishAgentObservation(observation.requestId);
        }
        }
      }
    });
    check(); this.ensureDollyHoverReady();
    if (id === undefined) return undefined;
    const observation = selectedObservation;
    const latest = this.session.snapshot().telemetry.subject;
    const detectionAge = Date.now() - (latest?.detectionAt ?? -Infinity);
    if (observation === undefined || !latest?.candidates.some((box: SubjectBox): boolean => box.id === id) ||
      detectionAge < 0 || detectionAge > 500) throw new Error('找到的主体已离开当前画面，请重新寻人');
    const selected: AgentAction = { action: 'select_subject', subjectId: id };
    this.ensureAgentObservation(observation, selected);
    if (entry !== 'hover' || observation.frame?.currentSubjectId !== id || trackedSubjectId(latest) !== id) {
      await this.performAgentAction(observation, selected);
    } else {
      this.selectedSubjectId = id;
      this.log(`主体 #${id} 仍稳定锁定，免重复发送选人指令`);
    }
    check();
    return selected;
  }

  private async startGroundDolly(description: string, intent: AgentAction, ground: AgentObservation,
    entry: 'ground' | 'hover' = 'ground', inferred?: AgentAction, pointingDecoderEpoch?: number,
    direction: SearchTurnDirection = 'turn_left', visualCapture?: VisualCaptureSession): Promise<AgentOutcome> {
    const pointing = pointingDecoderEpoch !== undefined;
    if (entry === 'hover') {
      this.ensureDollyHoverReady(!pointing);
      if (this.captureMedia.hasPending('video')) throw new Error('上一轮录像仍在处理中，请等待取回后再拍摄');
      const observedTarget = ground.frame === undefined ? ground.context.currentSubjectId : ground.frame.currentSubjectId;
      if (!pointing && trackedSubjectId(this.session.snapshot().telemetry.subject) !== observedTarget) {
        throw new Error('当前锁定已变化，请重新说一次拍摄要求');
      }
      if (this.flight.snapshot().nativeTaskMayFly) {
        let released = false;
        await this.run<string>('准备悬停组合拍摄', async (token: CancellationToken) => {
          try {
            await this.handoffCompletedNativeTask(ground, token); released = true;
            return success('已归还上一轮悬停控制');
          } catch (error) { return failure<string>(ErrorLayer.TASK, 'HOVER_HANDOFF_FAILED',
            `上一轮尚未恢复悬停就绪：${asError(error).message}`); }
        });
        if (!released) throw new Error(this.lastErrorValue || '上一轮悬停控制尚未归还，请稍后重试');
        this.ensureDollyHoverReady();
      }
      if (ground.requestId !== this.latestAgentRequestId) throw new Error('本次拍摄请求已被新请求替代，未开始拍摄');
      if (!pointing) this.ensureAgentObservation(ground, inferred ?? intent);
    }
    if (['dolly_zoom', 'follow', 'circle', 'record_start'].includes(intent.action)) this.retireCloseup();
    this.log(`拍摄准备入口=${entry === 'hover' ? '空中悬停' : '地面起飞'}，` +
      `方案=${intent.recipe ?? intent.action}，视觉目标=${inferred?.subjectId ?? '待选'}`);
    if (['dolly_zoom', 'follow', 'circle', 'record_start'].includes(intent.action)) this.agentVideoResultReady = false;
    const sessionId = ground.sessionId;
    const controlGeneration = ground.controlGeneration;
    let flightGeneration = ground.flightGeneration;
    let tookOff = entry === 'hover';
    let pointingConfirmed = false;
    const sessionGeneration = this.session.snapshot().generation;
    const isCurrent = (): boolean => {
      const flight = this.flight.snapshot();
      const state = this.session.snapshot();
      return this.session.sessionId() === sessionId && this.agentGeneration === controlGeneration &&
        flight.generation === flightGeneration && state.phase === 'ready' &&
        (!pointing || (state.generation === sessionGeneration &&
          (pointingConfirmed || this.video.snapshot().stats.decoderEpoch === pointingDecoderEpoch))) &&
        this.session.isReliableLinkFresh() && (!tookOff || (!flight.landRequested && !flight.landSent));
    };
    const check = (): void => { if (!isCurrent()) throw new Error('拍摄流程已取消或飞机状态已变化'); };
    let selectionInference = inferred;
    const manualSelectionPrompt = visualCapture === undefined ? undefined : VISUAL_CAPTURE_MANUAL_SUBJECT_PROMPT;
    const port: SubjectTaskPort = {
      isCurrent: isCurrent,
      manualSelectionPrompt: manualSelectionPrompt,
      takeoff: async (): Promise<void> => {
        check();
        await this.performVoiceFlightAction('takeoff', false);
        // takeoffConfirmed may allocate a new flight generation after an earlier landing.
        if (this.session.sessionId() !== sessionId || this.agentGeneration !== controlGeneration) {
          throw new Error('起飞期间拍摄流程已取消');
        }
        flightGeneration = this.flight.snapshot().generation; tookOff = true;
        check();
      },
      prepareComposition: async (checkOwner: () => void): Promise<void> => {
        const composed = await this.prepareSubjectTaskComposition(checkOwner);
        const afterMs = this.currentCompositionSelection()?.afterMs;
        if (composed || (afterMs !== undefined && ground.frame !== undefined && ground.frame.capturedAtMs < afterMs)) {
          selectionInference = undefined;
        }
        if (visualCapture !== undefined) await this.prepareVisualCaptureMotion(visualCapture, intent, checkOwner);
      },
      waitForCandidates: async (): Promise<void> => {
        const deadline = Date.now() + 30000;
        const checkScanning = (): void => {
          check();
          if (Date.now() >= deadline) throw new Error('悬停扫描未找到候选主体，未开始拍摄；请调整站位后重试或降落');
        };
        while (Date.now() < deadline) {
          checkScanning();
          // Scan preparation may clear an early takeoff candidate. Inspect only
          // the fresh state after that barrier, as captureAgentObservation does.
          await this.waitForAutomaticSubjectScan(checkScanning);
          checkScanning();
          if (this.session.snapshot().telemetry.subject?.candidates.length === 0) {
            await this.pollAutoSubjectScan();
            checkScanning();
          }
          const state = this.session.snapshot();
          const subject = state.telemetry.subject;
          if (entry === 'hover') this.ensureDollyHoverReady();
          const trackingAge = Date.now() - (subject?.trackingAt ?? 0);
          const trackedHover = entry === 'hover' && state.telemetry.flight?.modeRaw === 26 &&
            trackedSubjectId(subject) !== undefined && trackingAge >= 0 && trackingAge <= 500;
          const detectionAge = Date.now() - (subject?.detectionAt ?? 0);
          if (!this.busyValue && (this.isOrdinarySubjectHover(state, this.flight.snapshot()) || trackedHover) &&
            state.telemetry.task?.phaseRaw === 0 && state.telemetry.task.modeRaw === 0 &&
            subject !== undefined &&
            detectionAge >= 0 && detectionAge <= 500 && this.video.snapshot().state === 'live' &&
            (visualCapture === undefined || freshSubjectCandidates(subject, this.video.snapshot(), Date.now()).length > 0)) return;
          await this.pollAutoSubjectScan();
          await new Promise<void>((resolve: () => void) => setTimeout(resolve, 100));
        }
        throw new Error('悬停扫描未找到候选主体，未开始拍摄；请调整站位后重试或降落');
      },
      select: async (text: string, settings: AgentAction): Promise<AgentAction | undefined> => {
        if (visualCapture !== undefined) return undefined;
        return this.findSubjectForTask(text, ground, entry, selectionInference, check, direction);
      },
      shoot: async (command: AgentAction): Promise<AgentOutcome> => {
        check();
        const beforePreview = this.video.snapshot();
        const observation = visualCapture === undefined ? await this.captureAgentObservation() :
          await this.captureAgentObservation(false, undefined, undefined, undefined, true, false);
        try {
          check();
          const afterPreview = this.video.snapshot();
          if (afterPreview.state !== 'live' || afterPreview.stats?.waitingForKey === true ||
            afterPreview.stats?.decoderEpoch !== beforePreview.stats?.decoderEpoch) {
            throw new Error('实时画面在主体确认后发生变化，请重新确认主体');
          }
          if (entry === 'hover' || visualCapture !== undefined) this.ensureDollyHoverReady();
          const subject = this.session.snapshot().telemetry.subject;
          const trackingAge = Date.now() - (subject?.trackingAt ?? 0);
          const observedTarget = visualCapture === undefined ? observation.frame?.currentSubjectId : observation.context.currentSubjectId;
          if (observedTarget !== command.subjectId || trackedSubjectId(subject) !== command.subjectId ||
            trackingAge < 0 || trackingAge > 500) {
            throw new Error('已确认的主体跟踪发生变化，请重新选人后拍摄');
          }
          if (visualCapture !== undefined) {
            if (visualCapture.preparation === undefined) throw new Error('本轮事件运镜尚未准备');
            observation.confirmedSubjectId = command.subjectId;
          }
          return command.recipe === 'dolly_circle' ? await this.runCloseupSequence(observation, command, visualCapture?.preparation) :
            await this.performAgentAction(observation, command, undefined, visualCapture?.preparation);
        } finally { this.finishAgentObservation(observation.requestId); }
      }
    };
    if (visualCapture !== undefined) {
      port.awaitTrigger = (command: AgentAction, isCurrent: () => boolean): Promise<void> =>
        this.waitForVisualCapture(visualCapture, command, isCurrent);
    }
    try {
      if (pointing) {
        port.confirmSelection = async (id: number, isConfirmationCurrent: () => boolean): Promise<void> => {
          await this.lockPointingSubject(id, isConfirmationCurrent);
          pointingConfirmed = true;
        };
        return this.groundDolly.startProposal(intent, port, this.pointingAnchor?.id);
      }
      return await this.groundDolly.start(description, intent, port, entry);
    }
    catch (error) {
      this.log(`拍摄准备失败：${asError(error).message}`);
      throw asError(error);
    }
  }

  private async lockPointingSubject(id: number, isCurrent: () => boolean): Promise<void> {
    this.ensureDollyHoverReady();
    const anchor = this.pointingAnchor;
    const subject = this.session.snapshot().telemetry.subject;
    if (!isCurrent() || anchor === undefined || anchor.id !== id ||
      matchingPointingCandidate(anchor, freshSubjectCandidates(subject, this.video.snapshot(), Date.now())) === undefined) {
      throw new Error('推荐主体的画面已变化，请重新点击当前候选人');
    }
    const trackingAge = Date.now() - (subject?.trackingAt ?? -Infinity);
    if (trackedSubjectId(subject) === id && trackingAge >= 0 && trackingAge <= 500) {
      this.selectedSubjectId = id;
      this.log(`手势主体确认 #${id}：复用已有跟踪`);
      return;
    }
    let selectionError = '当前操作尚未结束，未锁定手势主体';
    await this.run<string>(`确认手势主体 #${id}`, async (token: CancellationToken) => {
      const selected = await this.requestSubjectSelection(token, id, undefined, isCurrent);
      selectionError = selected.ok ? '' : selected.error?.message ?? '飞机未确认手势主体锁定';
      return selected;
    });
    if (!isCurrent()) throw new Error('手势主体确认已取消或画面已变化');
    if (selectionError.length > 0) throw new Error(selectionError);
  }

  logManualSubjectTap(message: string): void {
    this.log(`手动主体点击：${message}`);
  }

  async refreshSubjectTaskCandidates(context: ManualSubjectContext): Promise<AgentOutcome> {
    const confirmation = this.groundDolly.snapshot();
    if (confirmation.stage !== 'confirm') throw new Error('请在主体确认界面刷新候选');
    if (confirmation.previewOnly) throw new Error('请让目标进入实时画面后点击，或重新指向并说一次');
    this.ensureDollyHoverReady();
    const displayedAge = Date.now() - context.detectionAtMs;
    if (!Number.isSafeInteger(context.detectionAtMs) || displayedAge < 0 || displayedAge > 500 ||
      !Number.isSafeInteger(context.decoderEpoch) || context.decoderEpoch < 0) {
      throw new Error('点击的候选画面已过期，请等待更新后重试');
    }
    const controlGeneration = this.agentGeneration;
    const deadline = Date.now() + 6000;
    const renderedBefore = this.video.snapshot().stats.renderedFrames;
    const contextCurrent = (): boolean => {
      const state = this.session.snapshot();
      const telemetry = state.telemetry;
      const flight = this.flight.snapshot();
      const camera = this.camera.snapshot();
      const preview = this.video.snapshot();
      const task = telemetry.task;
      return this.agentGeneration === controlGeneration && state.generation === context.sessionGeneration &&
        flight.generation === context.flightGeneration && preview.stats.decoderEpoch === context.decoderEpoch &&
        state.phase === 'ready' && state.deviceVerified && this.session.isReliableLinkFresh() &&
        (state.downlinkAgeMs ?? Infinity) >= 0 && (state.downlinkAgeMs ?? Infinity) <= 1000 &&
        !flight.landRequested && !flight.landSent && !flight.movementActive &&
        flight.takeoffAcknowledged && !flight.nativeTaskMayFly && !this.nativeTasks.activeOrUnknown() &&
        (telemetry.flightAgeMs ?? Infinity) >= 0 && (telemetry.flightAgeMs ?? Infinity) <= 1000 &&
        telemetry.flight?.airborne === true && telemetry.flight.motorsOn === true &&
        [6, 15, 26].includes(telemetry.flight.modeRaw) &&
        (telemetry.taskAgeMs ?? Infinity) >= 0 && (telemetry.taskAgeMs ?? Infinity) <= 1000 && task !== undefined &&
        ((task.phaseRaw === 0 && task.modeRaw === 0) || ([0, 5].includes(task.phaseRaw) && task.modeRaw === 9)) &&
        (telemetry.cameraAgeMs ?? Infinity) >= 0 && (telemetry.cameraAgeMs ?? Infinity) <= 1000 &&
        telemetry.camera?.recordingCandidate === false && !camera.operationActive && !camera.recordingRequested &&
        preview.state === 'live' && preview.stats.running && !preview.stats.waitingForKey &&
        !preview.stats.recoveryPaused && Number.isFinite(preview.stats.lastRenderedAgeMs) &&
        preview.stats.lastRenderedAgeMs >= 0 && preview.stats.lastRenderedAgeMs <= 1000;
    };
    if (!contextCurrent()) throw new Error('候选画面或飞机状态已变化，请等待更新后重试');
    this.log(`手动候选刷新开始：原主体=${confirmation.subjectId ?? '无'}，会话=${context.sessionGeneration}，` +
      `飞行轮次=${context.flightGeneration}，解码轮次=${context.decoderEpoch}，截止=${deadline}`);
    try {
      const result = await this.groundDolly.refreshSubjectCandidates(async (isCurrent: () => boolean): Promise<void> => {
        const valid = (): boolean => isCurrent() && contextCurrent() && Date.now() < deadline;
        let refreshError = '当前操作尚未结束，未刷新候选';
        await this.run<string>('刷新手动候选', async (token: CancellationToken): Promise<OperationResult<string>> => {
          const check = (): void => {
            if (token.isCancelled() || !valid()) throw new Error('候选刷新已取消、过期或画面/飞机状态已变化');
          };
          try {
            check();
            let requested = Date.now();
            agentResult(await this.requestSubjectSelection(token, undefined, deadline, valid));
            check(); this.log('手动候选刷新：取消锁定已获回复，等待普通悬停和新候选');
            let scanRestored = false;
            while (Date.now() < deadline) {
              check();
              const state = this.session.snapshot();
              const subject = state.telemetry.subject;
              const ordinary = this.isOrdinarySubjectHover(state, this.flight.snapshot()) && subject?.tracking !== true &&
                (state.telemetry.flight?.observedAtMs ?? -1) >= requested;
              if (ordinary && subject?.scanStateRaw !== 1 && !scanRestored) {
                scanRestored = true; requested = Date.now();
                this.log('手动候选刷新：已确认普通悬停，恢复候选扫描');
                agentResult(await this.requestHoverSubjectScan(token, true, deadline, valid));
                check(); continue;
              }
              const preview = this.video.snapshot();
              if (ordinary && state.telemetry.task?.phaseRaw === 0 && state.telemetry.task.modeRaw === 0 &&
                state.telemetry.task.observedAtMs >= requested && subject?.scanStateRaw === 1 &&
                (subject.scanObservedAt ?? -1) > requested && (subject.detectionAt ?? -1) > requested &&
                Number.isSafeInteger(renderedBefore) && preview.stats.renderedFrames > renderedBefore &&
                manualSubjectCandidates(confirmation, subject, preview, Date.now()).length > 0) {
                this.log(`手动候选刷新完成：候选=${subject.candidates.map((box: SubjectBox): number => box.id).join(',')}，` +
                  `候选时间=${subject.detectionAt}，扫描时间=${subject.scanObservedAt}，等待用户重新点选`);
                refreshError = ''; return success('候选已刷新，请再点击想拍的人');
              }
              await new Promise<void>((resolve: () => void) => setTimeout(resolve, Math.min(50, deadline - Date.now())));
            }
            throw new Error('刷新候选超时，请等待画面更新后重新点选或取消');
          } catch (error) {
            refreshError = asError(error).message;
            return failure<string>(ErrorLayer.TASK, 'MANUAL_CANDIDATES_UNCONFIRMED', refreshError);
          }
        });
        if (refreshError.length > 0) throw new Error(refreshError);
        if (!valid()) throw new Error('候选刷新已取消或确认已过期');
      });
      this.agentFeedback = result.message; this.emit(); return result;
    } catch (error) {
      this.log(`手动候选刷新失败：${asError(error).message}`);
      if (this.agentGeneration === controlGeneration && this.session.snapshot().generation === context.sessionGeneration &&
        this.flight.snapshot().generation === context.flightGeneration && this.groundDolly.snapshot().stage === 'confirm') {
        this.agentFeedback = asError(error).message; this.emit();
      }
      throw asError(error);
    }
  }

  async reselectSubjectTaskTarget(pick: ManualSubjectPick): Promise<AgentOutcome> {
    const confirmation = this.groundDolly.snapshot();
    if (confirmation.stage !== 'confirm') throw new Error('请在主体确认界面点击候选人更换');
    this.ensureDollyHoverReady();
    const displayedAge = Date.now() - pick.detectionAtMs;
    if (!Number.isSafeInteger(pick.subjectId) || pick.subjectId < 0 || pick.subjectId > 255 ||
      !Number.isSafeInteger(pick.detectionAtMs) || displayedAge < 0 || displayedAge > 500 ||
      !Number.isSafeInteger(pick.decoderEpoch) || pick.decoderEpoch < 0) {
      throw new Error('点击的候选画面已过期，请等待新画面后再点选');
    }
    const controlGeneration = this.agentGeneration;
    const contextCurrent = (): boolean => {
      const state = this.session.snapshot();
      const telemetry = state.telemetry;
      const flight = this.flight.snapshot();
      const camera = this.camera.snapshot();
      const preview = this.video.snapshot();
      return this.agentGeneration === controlGeneration && state.generation === pick.sessionGeneration &&
        flight.generation === pick.flightGeneration && preview.stats.decoderEpoch === pick.decoderEpoch &&
        state.phase === 'ready' && state.deviceVerified && this.session.isReliableLinkFresh() &&
        (state.downlinkAgeMs ?? Infinity) >= 0 && (state.downlinkAgeMs ?? Infinity) <= 1000 &&
        !flight.landRequested && !flight.landSent && !flight.movementActive &&
        flight.takeoffAcknowledged && !flight.nativeTaskMayFly && !this.nativeTasks.activeOrUnknown() &&
        (telemetry.flightAgeMs ?? Infinity) >= 0 && (telemetry.flightAgeMs ?? Infinity) <= 1000 &&
        telemetry.flight?.airborne === true && telemetry.flight.motorsOn === true &&
        [6, 26].includes(telemetry.flight.modeRaw) &&
        (telemetry.taskAgeMs ?? Infinity) >= 0 && (telemetry.taskAgeMs ?? Infinity) <= 1000 &&
        telemetry.task?.phaseRaw === 0 && telemetry.task.modeRaw === 0 &&
        (telemetry.cameraAgeMs ?? Infinity) >= 0 && (telemetry.cameraAgeMs ?? Infinity) <= 1000 &&
        telemetry.camera?.recordingCandidate === false && !camera.operationActive && !camera.recordingRequested &&
        (telemetry.subject?.detectionAt ?? -Infinity) >= pick.detectionAtMs &&
        manualSubjectCandidates(confirmation, telemetry.subject, preview, Date.now())
          .some((box: SubjectBox): boolean => box.id === pick.subjectId);
    };
    if (!contextCurrent()) throw new Error('候选、画面或飞机状态已变化，请重新点击当前候选人');
    try {
      const result = await this.groundDolly.reselectSubject(pick.subjectId, async (isCurrent: () => boolean): Promise<void> => {
        const valid = (): boolean => isCurrent() && contextCurrent();
        if (confirmation.previewOnly) {
          const candidate = freshSubjectCandidates(this.session.snapshot().telemetry.subject, this.video.snapshot(), Date.now())
            .find((box: SubjectBox): boolean => box.id === pick.subjectId);
          if (!valid() || candidate === undefined) throw new Error('点选主体已变化，请点击当前画面中的人');
          this.pointingAnchor = candidate;
          return;
        }
        let selectionError = '当前操作尚未结束，未更换主体';
        await this.run<string>(`手动更换主体 #${pick.subjectId}`, async (token: CancellationToken) => {
          if (!valid()) return failure<string>(ErrorLayer.TASK, 'SUBJECT_CANCELLED', '主体改选已取消或画面已变化');
          const selected = await this.requestSubjectSelection(token, pick.subjectId, undefined, valid);
          selectionError = selected.ok ? '' : selected.error?.message ?? '未确认主体改选';
          return selected;
        });
        if (selectionError.length > 0) throw new Error(selectionError);
        if (!valid()) throw new Error('主体改选已取消或画面已变化，请重新确认');
      });
      this.agentFeedback = result.message; this.log(`手动主体改选完成：目标 #${pick.subjectId}，等待用户确认`); this.emit();
      return { message: result.message, confirmationRequired: true, subjectId: pick.subjectId };
    } catch (error) {
      // The workflow guard owns cancellation; a late failure must not overwrite a newer request.
      if (this.agentGeneration === controlGeneration && this.session.snapshot().generation === pick.sessionGeneration &&
        this.flight.snapshot().generation === pick.flightGeneration && this.groundDolly.snapshot().stage === 'confirm') {
        this.agentFeedback = asError(error).message; this.log(`手动主体改选失败：${this.agentFeedback}`); this.emit();
      }
      throw asError(error);
    }
  }

  async confirmSubjectTask(): Promise<AgentOutcome> {
    try {
      const event = this.visualCaptureSession;
      const outcome = await this.groundDolly.confirm(event !== undefined);
      if (event !== undefined && this.visualCaptureSession === event && this.groundDolly.snapshot().stage === 'plan') {
        this.executeSubjectPlan().catch((error: Error) => {
          if (event.preparation !== undefined) this.nativeTasks.discardPreparation(event.preparation);
          this.finishVisualCapture(event, error.message);
          if (event.triggerStatus !== undefined && this.visualCaptureStatus === event.triggerStatus) {
            this.setVisualCaptureStatus('stopped', error.message);
          }
        });
        return { message: '主体已确认，正在连接云端观察' };
      }
      return outcome;
    }
    catch (error) {
      this.agentFeedback = asError(error).message;
      this.log(`主体任务确认失败：${this.agentFeedback}`); this.emit(); throw asError(error);
    }
  }
  async executeSubjectPlan(): Promise<AgentOutcome> { return this.groundDolly.execute(); }
  async confirmGroundDolly(): Promise<AgentOutcome> { return this.confirmSubjectTask(); }
  async executeGroundDolly(): Promise<AgentOutcome> { return this.executeSubjectPlan(); }

  private async runCloseupSequence(first: AgentObservation, command: AgentAction, reservation?: CancellationToken): Promise<AgentOutcome> {
    const target = command.subjectId;
    if (target === undefined) throw new Error('特写组合需要先确认拍摄主体');
    const previousStart = this.nativeTasks.snapshot().startedAtMs;
    const captureToken = new CancellationToken(first.flightGeneration);
    let videoSequence: number | undefined;
    let startAttempted: boolean = false;
    let returned: string[] = [];
    const sessionGeneration = this.session.snapshot().generation;
    const isCurrent = (): boolean => {
      const flight = this.flight.snapshot();
      return this.session.sessionId() === first.sessionId && this.agentGeneration === first.controlGeneration &&
        flight.generation === first.flightGeneration && !flight.landRequested && !flight.landSent &&
        this.session.snapshot().generation === sessionGeneration &&
        this.session.snapshot().phase === 'ready' && this.session.isReliableLinkFresh();
    };
    const requireTarget = (observation: AgentObservation, gate: () => boolean): void => {
      const subject = this.session.snapshot().telemetry.subject;
      const age = Date.now() - (subject?.trackingAt ?? 0);
      if (!gate()) throw new Error('特写组合拍摄已取消或飞机状态已变化');
      if ((observation.frame?.currentSubjectId ?? observation.confirmedSubjectId) !== target ||
        trackedSubjectId(subject) !== target || age < 0 || age > 500) {
        throw new Error('原拍摄主体跟踪已丢失或变化，未启动后续运镜');
      }
    };
    const port: CloseupSequencePort = {
      isCurrent: isCurrent,
      startDolly: async (gate: () => boolean): Promise<void> => {
        requireTarget(first, gate); this.agentVideoResultReady = false;
        try {
          videoSequence = await this.captureMedia.beginVideoSequence(captureToken);
          requireTarget(first, gate);
          this.closeupMedia.begin(first.sessionId, first.flightGeneration);
          startAttempted = true;
          await this.performAgentAction(first, { action: 'dolly_zoom', subjectId: target,
            framing: command.framing, zoom: command.zoom, retreat: command.retreat }, videoSequence, reservation);
        } finally { this.finishAgentObservation(first.requestId); }
      },
      finishDolly: async (gate: () => boolean): Promise<void> => {
        await this.waitForCloseupStep(gate, target, videoSequence as number);
      },
      startCircle: async (gate: () => boolean): Promise<void> => {
        if (!gate()) throw new Error('特写组合拍摄已取消或飞机状态已变化');
        const handoffStartedAt = Date.now();
        const fresh = await this.waitForCloseupTarget(gate, target);
        try {
          if (fresh.frame?.currentSubjectId === undefined) {
            if (!gate() || !this.closeupCandidateHover(this.session.snapshot(), target) ||
              !this.closeupCandidateFrame(fresh, target, handoffStartedAt)) {
              throw new Error('原主体候选、画面或悬停状态已变化，未启动环绕');
            }
          } else requireTarget(fresh, gate);
          this.agentVideoResultReady = false;
          await this.performAgentAction(fresh, { action: 'circle', subjectId: target, radiusMeters: 2 }, videoSequence);
        } finally { this.finishAgentObservation(fresh.requestId); }
      },
      finishCircle: async (gate: () => boolean): Promise<void> => {
        await this.waitForCloseupStep(gate, target, videoSequence as number);
      },
      returnMedia: async (gate: () => boolean): Promise<void> => {
        if (!gate()) throw new Error('特写组合拍摄已取消或飞机状态已变化');
        this.captureMedia.finishVideoSequence(videoSequence as number, captureToken);
        returned = await this.waitForCloseupMedia(gate);
      }
    };
    try {
      await this.closeupSequence.run(port);
      this.presentCloseupVideos(returned, true);
      return { message: '特写组合拍摄已完成：滑动变焦与同主体2米环绕，本次全部录像已取回' };
    } catch (error) {
      this.log(`特写组合中断：${error instanceof Error ? error.message : '未知原因'}`);
      throw error instanceof Error ? error : new Error('特写组合拍摄未完成');
    } finally {
      captureToken.cancel();
      if (videoSequence !== undefined) this.captureMedia.releaseVideoSequence(videoSequence,
        !startAttempted || (isCurrent() && this.nativeTasks.snapshot().startedAtMs === previousStart));
    }
  }

  private async waitForCloseupStep(isCurrent: () => boolean, target: number, videoSequence: number): Promise<void> {
    const deadline = Date.now() + 180000;
    const targetGuard = new CloseupSubjectGuard(target);
    let lastTargetState: string = '';
    let terminalIdleSinceMs: number | undefined;
    while (Date.now() < deadline) {
      if (!isCurrent()) throw new Error('特写组合拍摄已取消或飞机状态已变化');
      // Observe completion while the terminal task report is still fresh; this also
      // preserves the existing handoff evidence if the camera later enters manual mode.
      const completed = this.nativeTasks.canCompleteForHover();
      const native = this.nativeTasks.snapshot();
      if ((native.executionSeen || native.executionObserved) && native.activeOrUnknown) {
        const telemetry = this.session.snapshot().telemetry;
        const subject = telemetry.subject;
        const now = Date.now();
        const targetState = targetGuard.assess(subject, now);
        if (targetState !== lastTargetState) {
          lastTargetState = targetState;
          const label = targetState === 'unknown' ? '组合运行期跟踪框未知，仅等待原生结束' :
            targetState === 'different' ? '组合主体保护触发：明确不同ID' : '组合运行期跟踪框已确认';
          this.log(`${label}：任务=${native.kind}/${telemetry.task?.payloadHex ?? '无'}，任务年龄=${telemetry.taskAgeMs ?? -1}ms，` +
            `目标=${target}，当前跟踪=${trackedSubjectId(subject) ?? '无'}，跟踪时间=${subject?.trackingAt ?? '无'}，` +
            `跟踪年龄=${subject?.trackingAt === undefined ? -1 : now - subject.trackingAt}ms，` +
            `飞行模式=${telemetry.flight?.modeRaw ?? '无'}，飞行年龄=${telemetry.flightAgeMs ?? -1}ms，` +
            `录像=${telemetry.camera?.recordingCandidate ?? '无'}/${telemetry.camera?.recordStateRaw ?? '无'}，` +
            `相机年龄=${telemetry.cameraAgeMs ?? -1}ms，执行已观察=${native.executionSeen}，当前执行=${native.executionObserved}`);
        }
        if (targetState === 'different') {
          const stopped = await this.nativeTasks.stop();
          this.log(`组合主体保护停止回复：${stopped.ok ? '已确认' : stopped.error?.message ?? '未确认'}`);
          throw new Error(stopped.ok ? '原主体跟踪已明确变化，已请求停止当前运镜，后续步骤未启动' :
            '原主体跟踪已明确变化，停止尚未确认，请观察飞机并降落');
        }
      }
      if (completed.ok && !native.executionSeen) throw new Error('未观察到本步运镜实际执行，后续运镜未启动');
      if (completed.ok && native.recordingSeen === false && !native.activeOrUnknown &&
        !native.executionObserved && !this.busyValue) {
        const telemetry = this.session.snapshot().telemetry;
        const flight = telemetry.flight;
        const camera = telemetry.camera;
        const startedAt = native.startedAtMs;
        const now = Date.now();
        const cameraIdle = startedAt !== undefined && camera !== undefined &&
          (telemetry.cameraAgeMs ?? Infinity) >= 0 && (telemetry.cameraAgeMs ?? Infinity) <= 1000 &&
          camera.observedAtMs >= startedAt && camera.observedAtMs <= now &&
          camera.recordingCandidate === false && camera.recordStateRaw === 0;
        // A completed airborne task can exit without ever recording. Require a
        // continuous grace period of fresh positive idle evidence, resetting it
        // on stale/unknown state or any resumed execution/recording.
        if (cameraIdle) {
          if (terminalIdleSinceMs === undefined) terminalIdleSinceMs = now;
        } else terminalIdleSinceMs = undefined;
        const grounded = startedAt !== undefined && (telemetry.flightAgeMs ?? Infinity) <= 1000 &&
          (telemetry.cameraAgeMs ?? Infinity) <= 1000 && flight !== undefined && camera !== undefined &&
          flight.observedAtMs >= startedAt && camera.observedAtMs >= startedAt &&
          flight.airborne === false && flight.motorsOn === false && camera.recordingCandidate === false;
        if (grounded || (terminalIdleSinceMs !== undefined && now - terminalIdleSinceMs >= 2000)) {
          this.log(`组合本步结束但未观察到录像：任务=${native.kind}/${telemetry.task?.payloadHex ?? '无'}，` +
            `startReply=${native.startReply}，启动时间=${startedAt}，任务年龄=${telemetry.taskAgeMs ?? -1}ms，` +
            `执行已观察=${native.executionSeen}，当前执行=${native.executionObserved}，活动或未知=${native.activeOrUnknown}，` +
            `录像已观察=${native.recordingSeen}，连续空闲=${terminalIdleSinceMs === undefined ? 0 : now - terminalIdleSinceMs}ms，` +
            `相机模式=${camera?.modeRaw ?? '无'}，录像=${camera?.recordingCandidate ?? '无'}，录像状态=${camera?.recordStateRaw ?? '无'}，` +
            `相机年龄=${telemetry.cameraAgeMs ?? -1}ms，相机时间=${camera?.observedAtMs ?? '无'}，` +
            `飞行模式=${flight?.modeRaw ?? '无'}，空中/电机=${flight?.airborne ?? '无'}/${flight?.motorsOn ?? '无'}，` +
            `飞行年龄=${telemetry.flightAgeMs ?? -1}ms，目标=${target}，当前跟踪=${trackedSubjectId(telemetry.subject) ?? '无'}，` +
            `跟踪时间=${telemetry.subject?.trackingAt ?? '无'}，配置=${JSON.stringify(native.config)}；保留未核对素材票据`);
          throw new Error('本次运镜已结束，未观察到录像；后续运镜未启动，上次素材仍待核对');
        }
      } else terminalIdleSinceMs = undefined;
      if (completed.ok && !this.busyValue && this.captureMedia.canContinueVideoSequence(videoSequence)) {
        this.log(`组合本步已结束并封存录像：${native.kind}，序列=${videoSequence}；尚未下载`);
        return;
      }
      await new Promise<void>((resolve: () => void) => setTimeout(resolve, 100));
    }
    // Cancellation/landing owns its existing stop/landing operation. Do not race
    // it with a new request merely because its deadline coincides with this wait.
    if (!isCurrent()) throw new Error('特写组合拍摄已取消或飞机状态已变化');
    if (this.nativeTasks.snapshot().activeOrUnknown) {
      this.log('组合本步等待超时，正在请求停止仍活动或未确认结束的原生任务');
      const stopped = await this.nativeTasks.stop();
      this.log(`组合超时停止回复：${stopped.ok ? '已确认' : stopped.error?.message ?? '未确认'}`);
      throw new Error(stopped.ok ? '等待本步任务结束或录像封存超时，已请求停止当前运镜，后续运镜未启动' :
        '等待本步任务结束或录像封存超时，停止尚未确认，请观察飞机并降落');
    }
    throw new Error('等待本步任务结束或录像封存超时，后续运镜未启动');
  }

  private async waitForCloseupMedia(isCurrent: () => boolean): Promise<string[]> {
    const deadline = Date.now() + 180000;
    while (Date.now() < deadline) {
      if (!isCurrent()) throw new Error('特写组合拍摄已取消或飞机状态已变化');
      if (this.agentFeedback.startsWith('自动取回未完成')) throw new Error(this.agentFeedback);
      if (!this.busyValue && !this.captureMedia.hasPending('video') && this.agentVideoResultReady &&
        this.agentMediaKind === 'video' && this.agentMediaUris.length > 0) return this.agentMediaUris.slice();
      await new Promise<void>((resolve: () => void) => setTimeout(resolve, 100));
    }
    throw new Error('特写组合已拍摄，统一取回录像超时，可重试取回本次录像');
  }

  private closeupCandidateHover(state: DroneSessionSnapshot, target: number): boolean {
    const telemetry = state.telemetry;
    if (telemetry.flight?.modeRaw !== 6 || telemetry.subject?.tracking !== false) return false;
    const flight = this.flight.snapshot();
    const camera = this.camera.snapshot();
    const native = this.nativeTasks.snapshot();
    const detectionAge = Date.now() - (telemetry.subject.detectionAt ?? -Infinity);
    const fresh = (age?: number): boolean => age !== undefined && Number.isFinite(age) && age >= 0 && age <= 1000;
    // A positively completed task may retain native ownership (and report manual
    // task mode 9) until completeForHover. Do not require that release in advance.
    return state.phase === 'ready' && state.deviceVerified && this.session.isReliableLinkFresh() &&
      fresh(state.downlinkAgeMs) && fresh(state.videoAgeMs) && fresh(telemetry.flightAgeMs) &&
      fresh(telemetry.taskAgeMs) && fresh(telemetry.cameraAgeMs) &&
      flight.takeoffSent && flight.takeoffAcknowledged && !flight.movementActive &&
      !flight.landRequested && !flight.landSent && telemetry.flight.airborne && telemetry.flight.motorsOn &&
      telemetry.camera?.recordingCandidate === false && telemetry.camera.recordStateRaw === 0 &&
      !camera.operationActive && !camera.recordingRequested && !this.busyValue &&
      !native.busy && !native.executionObserved && this.nativeTasks.canCompleteForHover().ok &&
      detectionAge >= 0 && detectionAge <= 500 &&
      telemetry.subject.candidates.some((candidate: SubjectBox): boolean => candidate.id === target);
  }

  private closeupCandidateFrame(observation: AgentObservation, target: number, startedAt: number): boolean {
    return observation.frame?.currentSubjectId === undefined && this.closeupHandoffFrame(observation, target, startedAt);
  }

  private closeupHandoffFrame(observation: AgentObservation, target: number, startedAt: number): boolean {
    const frame = observation.frame;
    if (frame === undefined) return false;
    const now = Date.now();
    const frameAge = now - frame.capturedAtMs;
    const detectionAge = now - frame.candidatesObservedAtMs;
    return observation.sessionId === this.session.sessionId() && frame.sessionId === observation.sessionId &&
      observation.flightGeneration === this.flight.snapshot().generation && observation.controlGeneration === this.agentGeneration &&
      frame.jpeg.byteLength > 0 && frame.width > 0 && frame.height > 0 &&
      frame.capturedAtMs >= startedAt && frameAge >= 0 && frameAge <= 1000 &&
      detectionAge >= 0 && detectionAge <= 500 && Math.abs(frame.capturedAtMs - frame.candidatesObservedAtMs) <= 200 &&
      frame.candidates.some((candidate: SubjectBox): boolean => candidate.id === target);
  }

  private async waitForCloseupTarget(isCurrent: () => boolean, target: number): Promise<AgentObservation> {
    const startedAt = Date.now();
    const sessionGeneration = this.session.snapshot().generation;
    const flightGeneration = this.flight.snapshot().generation;
    const controlGeneration = this.agentGeneration;
    const current = (): boolean => {
      const flight = this.flight.snapshot();
      return isCurrent() && this.session.snapshot().generation === sessionGeneration &&
        this.agentGeneration === controlGeneration && flight.generation === flightGeneration &&
        !flight.landRequested && !flight.landSent && !flight.movementActive;
    };
    const hoverDeadline = startedAt + 15000;
    const absoluteDeadline = startedAt + 30000;
    let pictureDeadline: number | undefined;
    let stableSince: number | undefined;
    let outputAt: number | undefined;
    let outputCount: number | undefined;
    let outputEpoch: number | undefined;
    let lastWaitMessage = '';
    const resetProgress = (): void => {
      stableSince = undefined; outputAt = undefined; outputCount = undefined; outputEpoch = undefined;
    };
    const freshOutput = (preview: VideoPreviewSnapshot): boolean => preview.state === 'live' &&
      preview.stats.running && !preview.stats.recoveryPaused && !preview.stats.waitingForKey &&
      Number.isFinite(preview.stats.lastRenderedAgeMs) && preview.stats.lastRenderedAgeMs >= 0 &&
      preview.stats.lastRenderedAgeMs <= 500 && Number.isInteger(preview.stats.renderedFrames) &&
      preview.stats.renderedFrames > 0;
    const stableOutput = (preview: VideoPreviewSnapshot, now: number): boolean => {
      if (!freshOutput(preview)) { resetProgress(); return false; }
      const count = preview.stats.renderedFrames;
      const at = now - preview.stats.lastRenderedAgeMs;
      const epoch = preview.stats.decoderEpoch;
      if (outputCount === undefined || outputAt === undefined || outputEpoch !== epoch || count < outputCount ||
        at < outputAt || at - outputAt > 500) {
        stableSince = at; outputAt = at; outputCount = count; outputEpoch = epoch;
        return false;
      }
      if (count > outputCount) { outputAt = at; outputCount = count; }
      else if (now - outputAt > 500) { resetProgress(); return false; }
      return stableSince !== undefined && outputAt - stableSince >= 1000;
    };
    const waitMessage = (message: string): void => {
      if (message === lastWaitMessage) return;
      lastWaitMessage = message; this.agentFeedback = message; this.log(`组合交接：${message}`); this.emit();
    };
    const freshStream = (preview: VideoPreviewSnapshot): boolean => preview.stats.running &&
      !preview.stats.recoveryPaused && preview.stats.lastAssembledAgeMs >= 0 &&
      preview.stats.lastAssembledAgeMs <= 1000;
    const sameHover = (state: DroneSessionSnapshot): boolean => {
      const telemetry = state.telemetry; const subject = telemetry.subject;
      const age = Date.now() - (subject?.trackingAt ?? 0);
      return trackedSubjectId(subject) === target && age >= 0 && age <= 500 &&
        (telemetry.flightAgeMs ?? Infinity) <= 1000 && telemetry.flight?.modeRaw === 26 &&
        telemetry.flight.airborne === true && telemetry.flight.motorsOn === true;
    };
    waitMessage(`等待飞机完成收尾并恢复原主体 #${target} 悬停，暂不下载录像`);
    while (true) {
      if (!current()) throw new Error('特写组合拍摄已取消或飞机状态已变化');
      const now = Date.now();
      if (now >= (pictureDeadline ?? hoverDeadline) || now >= absoluteDeadline) break;
      const state = this.session.snapshot();
      const telemetry = state.telemetry;
      const subject = telemetry.subject;
      const tracked = trackedSubjectId(subject);
      const age = Date.now() - (subject?.trackingAt ?? 0);
      if (tracked !== undefined && age >= 0 && age <= 1000 && tracked !== target) {
        this.log(`组合交接拒绝：目标=${target}，当前跟踪=${tracked}，跟踪年龄=${age}ms`);
        throw new Error('原主体跟踪已明确变为其他人，未启动环绕');
      }
      const sameTargetHover = sameHover(state);
      const candidateHover = this.closeupCandidateHover(state, target);
      const verifiedHover = sameTargetHover || candidateHover;
      const preview = this.video.snapshot();
      if (verifiedHover && pictureDeadline === undefined) {
        pictureDeadline = Math.min(now + 15000, absoluteDeadline);
        resetProgress();
        waitMessage('飞机已恢复原主体悬停，正在等待稳定新画面后继续环绕');
      }
      if (pictureDeadline !== undefined && (!verifiedHover || !freshStream(preview))) {
        throw new Error('恢复实时画面期间原主体、悬停或图传状态已失效，未启动环绕');
      }
      // Observe stalls before the native decoder labels a reset. This shares the
      // existing automatic quota/cooldown and never reopens a paused decoder.
      if (pictureDeadline !== undefined) this.pollVideoKeyframeRecovery();
      if (verifiedHover && pictureDeadline !== undefined && stableOutput(preview, now)) {
        if (!current()) throw new Error('特写组合拍摄已取消或飞机状态已变化');
        // A known fresh candidate needs pixels, not another automatic scan that
        // can clear it or wait beyond this handoff's deadline.
        const fresh = await this.captureAgentObservation(false, pictureDeadline);
        let accepted = false;
        try {
          if (!current()) throw new Error('特写组合拍摄已取消或飞机状态已变化');
          if (Date.now() >= pictureDeadline || Date.now() >= absoluteDeadline) {
            throw new Error('实时画面恢复或取新帧超时，未启动环绕，已拍摄录像将保留');
          }
          const frameId = fresh.frame?.currentSubjectId;
          const afterState = this.session.snapshot();
          const after = afterState.telemetry.subject;
          const afterId = trackedSubjectId(after); const afterAge = Date.now() - (after?.trackingAt ?? 0);
          if ((frameId !== undefined && frameId !== target) ||
            (afterId !== undefined && afterAge >= 0 && afterAge <= 1000 && afterId !== target)) {
            this.log(`组合交接拒绝：目标=${target}，画面=${frameId ?? '无'}，跟踪=${afterId ?? '无'}`);
            throw new Error('原主体跟踪或当前画面已明确变为其他人，未启动环绕');
          }
          const afterPreview = this.video.snapshot();
          const afterCandidateHover = candidateHover && this.closeupCandidateHover(afterState, target);
          if ((!sameHover(afterState) && !afterCandidateHover) ||
            !freshStream(afterPreview)) {
            throw new Error('取帧期间原主体、悬停或图传状态已失效，未启动环绕');
          }
          const sameDecoder = freshOutput(afterPreview) &&
            afterPreview.stats.decoderEpoch === preview.stats.decoderEpoch;
          if (afterCandidateHover && sameDecoder && this.closeupCandidateFrame(fresh, target, startedAt)) {
            accepted = true;
            this.log(`组合交接：普通悬停新画面确认原主体候选 #${target}，接下来重新锁定并确认跟踪`);
            return fresh;
          }
          if (frameId === target && afterId === target && afterAge >= 0 && afterAge <= 500 && sameDecoder &&
            this.closeupHandoffFrame(fresh, target, startedAt)) {
            accepted = true; this.log(`组合交接：新画面与跟踪均确认原主体 #${target}`); return fresh;
          }
          if (!sameDecoder) {
            waitMessage('小艺正在恢复实时画面，确认原主体后继续环绕');
            this.log('组合交接：取帧期间解码器已重置或尚未恢复，丢弃本张画面并重新取帧');
          }
          this.log(`组合交接暂未匹配：目标=${target}，画面=${frameId ?? '无'}，跟踪=${afterId ?? '无'}，将重新取帧`);
        } finally {
          if (!accepted) { this.finishAgentObservation(fresh.requestId); resetProgress(); }
        }
      }
      const remaining = Math.min(pictureDeadline ?? hoverDeadline, absoluteDeadline) - Date.now();
      if (remaining > 0) await new Promise<void>((resolve: () => void) => setTimeout(resolve, Math.min(100, remaining)));
    }
    if (!current()) throw new Error('特写组合拍摄已取消或飞机状态已变化');
    const last = this.session.snapshot().telemetry;
    this.log(`组合交接超时：目标=${target}，飞行模式=${last.flight?.modeRaw ?? '无'}，` +
      `跟踪=${trackedSubjectId(last.subject) ?? '无'}，跟踪时间=${last.subject?.trackingAt ?? '无'}`);
    if (pictureDeadline !== undefined) throw new Error('实时画面恢复或取新帧超时，未启动环绕，已拍摄录像将保留');
    throw new Error('等待飞机结束收尾并恢复原主体悬停超时，未启动环绕，已拍摄录像将保留');
  }

  private presentCloseupVideos(uris: string[], complete: boolean): void {
    this.agentMediaUris = this.closeupMedia.add(uris, this.session.sessionId(), this.flight.snapshot().generation);
    this.agentMediaIndex = 0;
    this.agentMediaUri = this.agentMediaUris[0] ?? ''; this.agentMediaKind = 'video';
    this.agentVideoResultReady = this.agentMediaUris.length > 0;
    this.agentFeedback = complete ? `特写组合全部录像已取回，共${this.agentMediaUris.length}段` :
      `特写组合未完成，已保留${this.agentMediaUris.length}段录像`;
    this.emit();
  }

  private retireCloseup(): void {
    this.closeupSequence?.reset(); this.closeupMedia?.clear();
  }

  async requestCloudAgentAction(observation: AgentObservation, description: string, deadlineMs?: number,
    independent: boolean = false): Promise<AgentResponse> {
    await this.initializeCloudVlm();
    const isCurrent = (): boolean => observation.controlGeneration === this.agentGeneration &&
      observation.sessionId === this.session.sessionId() && observation.flightGeneration === this.flight.snapshot().generation &&
      (independent ? observation.requestId === this.controlIntentOwner : observation.requestId === this.latestAgentRequestId) &&
      this.session.snapshot().phase === 'ready';
    const started = Date.now();
    if (independent && this.controlIntentVlm === undefined) this.controlIntentVlm = new CloudVlmClient(this.cloudKeys);
    const client = independent ? this.controlIntentVlm as CloudVlmClient : this.cloudVlm;
    const response = await client.request(observation, description, isCurrent, deadlineMs);
    if (!isCurrent()) throw new Error('云端请求已取消或飞机会话发生变化');
    this.cloudVlmStatus = `手机直连DeepSeek · ${Date.now() - started}毫秒`; this.emit();
    return response;
  }

  private async performVoiceFlightAction(action: DirectFlightAction, automaticComposition: boolean = true): Promise<AgentOutcome> {
    if (action === 'takeoff') {
      if (this.busyValue) throw new Error('当前操作正在执行，未排队起飞');
      const state = this.session.snapshot();
      const telemetry = state.telemetry;
      if (state.phase !== 'ready') throw new Error('请先完成飞机连接与初始化');
      if ((telemetry.flightAgeMs ?? Infinity) > 1000 || telemetry.flight === undefined) {
        throw new Error('尚无新鲜飞行状态，未发送起飞请求');
      }
      if (telemetry.flight.airborne !== false || telemetry.flight.motorsOn !== false) {
        throw new Error('飞机尚未处于落地停桨状态，未重复发送起飞请求');
      }
      await this.takeoffConfirmed(automaticComposition);
    } else await this.land();
    if (this.lastErrorValue.length > 0) throw new Error(this.lastErrorValue);
    const message = action === 'takeoff' ? '飞机已确认起飞请求' : '飞机已确认降落请求';
    this.agentFeedback = message; this.emit();
    return { message: message };
  }

  private async requestAgentExecution(observation: AgentObservation, command: AgentAction,
    token: CancellationToken, videoSequence?: number): Promise<AgentOutcome> {
    switch (command.action) {
      case 'select_subject': {
        const frame = observation.frame as VlmFrame;
        if (trackedSubjectId(this.session.snapshot().telemetry.subject) !== frame.currentSubjectId) {
          throw new Error('当前锁定已变化，请重新说一次');
        }
        agentResult(await this.requestSubjectSelection(token, command.subjectId));
        return { message: `已选中主体 #${command.subjectId}`, subjectId: command.subjectId };
      }
      case 'cancel_subject':
        agentResult(await this.requestSubjectSelection(token));
        return { message: '飞机已确认取消主体请求' };
      case 'set_dolly':
        this.applyAgentDollySettings(command);
        return { message: `已设置 ${this.nativeConfig.framing} / ${this.nativeConfig.zoom} 倍 / 渐远${this.nativeConfig.retreat ? '开' : '关'}` };
      case 'dolly_zoom':
        if (command.recipe !== undefined) throw new Error('组合拍摄需要先确认主体和飞行方案后执行');
        return this.startAgentDolly(observation, command, token, videoSequence);
      case 'follow':
        return this.startAgentSubjectTask('follow', observation, command, token);
      case 'prepare_dolly':
        this.applyAgentDollySettings(command);
        agentResult(await this.prepareNativeTask('dolly', token));
        return { message: '本轮滑动变焦已在地面准备，可以普通起飞后选人拍摄' };
      case 'circle': {
        if (command.subjectId !== undefined) return this.startAgentSubjectTask('circle', observation, command, token, videoSequence);
        if (this.nativeTasks.activeOrUnknown()) throw new Error('请先停止当前原生任务');
        const radius = command.radiusMeters ?? this.nativeConfig.radiusMeters;
        this.nativeConfig = { radiusMeters: radius, framing: this.nativeConfig.framing,
          zoom: this.nativeConfig.zoom, retreat: this.nativeConfig.retreat };
        if (this.session.snapshot().telemetry.flight?.airborne) {
          await this.handoffCompletedNativeTask(observation, token);
          await this.releaseHoverTaskTarget(observation, token);
          agentResult(await this.prepareNativeTask('circle', token, true));
        } else agentResult(await this.prepareNativeTask('circle', token));
        return { message: agentResult(await this.startNativeWithCapture(token)) };
      }
      case 'photo': {
        if (this.nativeTasks.activeOrUnknown()) throw new Error('请先停止原生任务，再拍照');
        if (command.subjectId !== undefined) {
          this.ensureAgentPhotoSession(observation, token);
          const frame = observation.frame as VlmFrame;
          const subject = this.session.snapshot().telemetry.subject;
          if (trackedSubjectId(subject) !== frame.currentSubjectId) throw new Error('当前锁定已变化，请重新发起拍照');
          this.agentFeedback = `正在确认主体 #${command.subjectId} 的跟踪框…`; this.emit();
          if (trackedSubjectId(subject) !== command.subjectId) {
            agentResult(await this.requestSubjectSelection(token, command.subjectId));
          }
          await this.waitAgentPhotoTarget(command.subjectId, observation, token);
        }
        if (trackedSubjectId(this.session.snapshot().telemetry.subject) !== undefined) {
          this.agentFeedback = '目标已确认，正在结束跟踪并切回普通悬停…'; this.emit();
          agentResult(await this.requestSubjectSelection(token));
          await this.waitAgentPhotoHover(observation, token);
        }
        this.nativeTasks.cancel();
        this.voice.cancelPending();
        this.agentFeedback = '正在切换拍照模式并拍摄…'; this.emit();
        const message = agentResult(await this.shootAndRetrieve(token));
        return { message: message };
      }
      case 'record_start':
        return { message: agentResult(await this.beginRecording(token)) };
      case 'download_photo': case 'download_video': {
        const kind: MediaKind = command.action === 'download_photo' ? 'photo' : 'video';
        const telemetry = this.session.snapshot().telemetry;
        if (this.nativeTasks.activeOrUnknown() || (telemetry.cameraAgeMs ?? Infinity) > 1000 ||
          telemetry.camera?.recordingCandidate !== false) throw new Error('请等待拍摄结束和新鲜的相机空闲状态，再下载原片');
        return { message: await this.downloadForPreview(kind, token) };
      }
      case 'move':
        if (this.nativeTasks.activeOrUnknown()) throw new Error('请先停止当前原生任务');
        this.log(`执行语音基础运动：方向=${command.direction}，时长=${command.seconds}s；直接执行`);
        this.agentFeedback = `小艺正在执行${agentActionLabel(command)}…`; this.emit();
        agentResult(await this.flight.move(command.direction as MovementDirection, command.seconds as number, token));
        return { message: `已完成${agentActionLabel(command)}并回中` };
      case 'gimbal':
        return this.executeGimbalAction(command.direction as GimbalDirection, command.seconds as number);
      case 'gimbal_stop':
        this.stopGimbal('VLM停止云台'); return { message: '已停止云台续发' };
      case 'move_sequence':
        return this.executeMovementSequence(observation, command, token);
      default: throw new Error('没有可执行的动作');
    }
  }

  private movementSequenceBlockReason(observation: AgentObservation, token: CancellationToken): string {
    const flight = this.flight.snapshot();
    if (token.isCancelled() || token.generation() !== flight.generation ||
      flight.generation !== observation.flightGeneration || this.agentGeneration !== observation.controlGeneration ||
      this.session.sessionId() !== observation.sessionId || flight.landRequested || flight.landSent) {
      return '连续基础运动已取消或飞机状态已变化，后续步骤未执行';
    }
    if (!this.session.isActionLinkFresh()) return '飞机连接或图传已不新鲜，连续基础运动已停止';
    const telemetry = this.session.snapshot().telemetry;
    if (!flight.takeoffAcknowledged || (telemetry.flightAgeMs ?? Infinity) > 1000 ||
      telemetry.flight?.airborne !== true || telemetry.flight.motorsOn !== true || telemetry.flight.modeRaw !== 6) {
      return '连续基础运动需要本轮已确认的普通空中悬停，请先起飞或停止跟踪任务';
    }
    if (flight.nativeTaskMayFly || this.nativeTasks.activeOrUnknown() || this.groundDolly.snapshot().active ||
      this.closeupSequence.snapshot().active) {
      return '请先结束当前主体或运镜任务，再执行连续基础运动';
    }
    return '';
  }

  private async executeMovementSequence(observation: AgentObservation, command: AgentAction,
    token: CancellationToken): Promise<AgentOutcome> {
    this.movementSequenceToken = token;
    const assertCurrent = (): void => {
      const reason = this.movementSequenceBlockReason(observation, token);
      if (reason.length > 0) throw new Error(reason);
    };
    try {
      await runMovementSequence(command.steps, {
        assertCurrent: assertCurrent,
        onStep: (step: MovementStep, index: number, total: number): void => {
          this.agentFeedback = `小艺正在执行第 ${index}/${total} 步：${agentActionLabel({ action: 'move',
            direction: step.direction, seconds: step.seconds })}`;
          this.log(this.agentFeedback); this.emit();
        },
        move: async (step: MovementStep): Promise<void> => {
          agentResult(await this.flight.move(step.direction, step.seconds, token,
            (): boolean => this.movementSequenceBlockReason(observation, token).length === 0));
        }
      });
      return { message: `已按顺序完成 ${command.steps?.length ?? 0} 步基础运动，摇杆已回中` };
    } catch (error) {
      this.agentFeedback = `连续基础运动已中止：${asError(error as Error).message}；后续步骤未执行`;
      this.emit();
      throw error as Error;
    } finally {
      if (this.movementSequenceToken === token) this.movementSequenceToken = undefined;
    }
  }

  private ensureAgentPhotoSession(observation: AgentObservation, token: CancellationToken): void {
    if (token.isCancelled() || this.session.sessionId() !== observation.sessionId ||
      this.flight.snapshot().generation !== observation.flightGeneration ||
      observation.controlGeneration !== this.agentGeneration || !this.session.isReliableLinkFresh()) {
      throw new Error('拍摄已取消或飞机会话发生变化');
    }
  }

  private async waitAgentPhotoTarget(target: number, observation: AgentObservation,
    token: CancellationToken): Promise<void> {
    const deadline = Date.now() + 4000;
    let stableSince: number | undefined;
    while (Date.now() < deadline) {
      this.ensureAgentPhotoSession(observation, token);
      const subject = this.session.snapshot().telemetry.subject;
      const now = Date.now();
      if (subject?.selectedIdCandidate === target && trackedSubjectId(subject) === target &&
        now - (subject.trackingAt ?? 0) <= 500 && now - (subject.detectionAt ?? 0) <= 500) {
        stableSince = stableSince ?? now;
        if (now - stableSince >= 500) return;
      } else {
        stableSince = undefined;
      }
      await new Promise<void>((resolve: () => void) => setTimeout(resolve, 50));
    }
    throw new Error('目标未持续锁定，未发送拍照请求');
  }

  private waitAgentPhotoHover(observation: AgentObservation, token: CancellationToken): Promise<void> {
    return this.waitForReleasedHover((): void => this.ensureAgentPhotoSession(observation, token),
      '结束跟踪后未确认普通悬停，未发送拍照请求');
  }

  private async waitForReleasedHover(checkCurrent: () => void, timeoutMessage: string = '结束跟踪后未确认普通悬停'): Promise<void> {
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      checkCurrent();
      const telemetry = this.session.snapshot().telemetry;
      const task = telemetry.task;
      const manualTask = task !== undefined &&
        ((task.phaseRaw === 0 && task.modeRaw === 0) || ([0, 5].includes(task.phaseRaw) && task.modeRaw === 9));
      if ((telemetry.flightAgeMs ?? Infinity) <= 1000 && telemetry.flight?.modeRaw === 6 &&
        telemetry.flight.airborne && telemetry.flight.motorsOn && (telemetry.taskAgeMs ?? Infinity) <= 1000 &&
        manualTask && telemetry.subject?.tracking !== true) return;
      await new Promise<void>((resolve: () => void) => setTimeout(resolve, 50));
    }
    throw new Error(timeoutMessage);
  }

  private applyAgentDollySettings(command: AgentAction, allowHover: boolean = false): void {
    if (this.nativeTasks.activeOrUnknown()) throw new Error('请先停止当前原生任务');
    const config: NativeTaskConfig = { radiusMeters: this.nativeConfig.radiusMeters,
      framing: command.framing ?? this.nativeConfig.framing, zoom: command.zoom ?? this.nativeConfig.zoom,
      retreat: command.retreat ?? this.nativeConfig.retreat };
    const changed = config.framing !== this.nativeConfig.framing || config.zoom !== this.nativeConfig.zoom ||
      config.retreat !== this.nativeConfig.retreat;
    if (changed) {
      const telemetry = this.session.snapshot().telemetry;
      const flight = this.flight.snapshot();
      const hover = allowHover && flight.takeoffAcknowledged && !flight.nativeTaskMayFly && !flight.movementActive &&
        !flight.landRequested && !flight.landSent && telemetry.flight?.airborne === true &&
        telemetry.flight.motorsOn && [6, 26].includes(telemetry.flight.modeRaw);
      if ((telemetry.flightAgeMs ?? Infinity) > 1000 || (!hover && (telemetry.flight?.airborne || telemetry.flight?.motorsOn))) {
        throw new Error('修改滑动变焦参数需要落地停桨后重新准备');
      }
      this.nativeTasks.cancel();
      this.nativeConfig = config;
    }
  }

  private async startAgentDolly(observation: AgentObservation, command: AgentAction,
    token: CancellationToken, videoSequence?: number): Promise<AgentOutcome> {
    return this.startAgentSubjectTask('dolly', observation, command, token, videoSequence);
  }

  private async handoffCompletedNativeTask(observation: AgentObservation, token: CancellationToken,
    videoSequence?: number): Promise<void> {
    if (!this.flight.snapshot().nativeTaskMayFly) return;
    this.ensureAgentPhotoSession(observation, token);
    if (this.captureMedia.hasPending('video') && (videoSequence === undefined ||
      !this.captureMedia.canContinueVideoSequence(videoSequence))) {
      throw new Error('请先取回上一轮录像，再开始下一次拍摄');
    }
    agentResult(this.nativeTasks.canCompleteForHover());
    const observedTarget = observation.frame === undefined ? observation.context.currentSubjectId : observation.frame.currentSubjectId;
    if (trackedSubjectId(this.session.snapshot().telemetry.subject) !== observedTarget) {
      throw new Error('上一轮锁定状态已变化，请重新发起拍摄');
    }
    await this.releaseHoverTaskTarget(observation, token);
    this.ensureAgentPhotoSession(observation, token);
    agentResult(this.nativeTasks.completeForHover());
    this.log('上一轮任务已结束，已归还普通悬停控制，可准备下一次拍摄');
  }

  private async releaseHoverTaskTarget(observation: AgentObservation, token: CancellationToken): Promise<void> {
    this.ensureAgentPhotoSession(observation, token);
    if (trackedSubjectId(this.session.snapshot().telemetry.subject) !== undefined) {
      this.agentFeedback = '正在退出主体跟踪，准备悬停任务…'; this.emit();
      agentResult(await this.requestSubjectSelection(token));
      await this.waitAgentPhotoHover(observation, token);
    }
    this.ensureAgentPhotoSession(observation, token);
  }

  private async waitAgentTaskTargetReady(target: number, observation: AgentObservation,
    token: CancellationToken): Promise<void> {
    const deadline = Date.now() + 2000;
    let lastState: string = '';
    while (Date.now() < deadline) {
      this.ensureAgentPhotoSession(observation, token);
      const flight = this.flight.snapshot();
      if (!flight.takeoffSent || !flight.takeoffAcknowledged || flight.nativeTaskMayFly || flight.movementActive ||
        flight.landRequested || flight.landSent || this.nativeTasks.activeOrUnknown()) {
        throw new Error('起飞轮次或任务控制状态已变化，未启动运镜');
      }
      const telemetry = this.session.snapshot().telemetry;
      const subject = telemetry.subject;
      const tracked = trackedSubjectId(subject);
      const age = Date.now() - (subject?.trackingAt ?? 0);
      if (tracked !== undefined && age >= 0 && age <= 1000 && tracked !== target) {
        throw new Error('主体跟踪已变化，未启动运镜');
      }
      const task = telemetry.task;
      const taskFresh = (telemetry.taskAgeMs ?? Infinity) <= 1000;
      if (taskFresh && task !== undefined && (task.phaseRaw !== 0 || task.modeRaw !== 0)) {
        throw new Error('主体选择后任务状态已变化，未启动运镜');
      }
      if ((telemetry.flightAgeMs ?? Infinity) <= 1000 && telemetry.flight?.modeRaw === 26 &&
        telemetry.flight.airborne && telemetry.flight.motorsOn && taskFresh && task?.phaseRaw === 0 && task.modeRaw === 0 &&
        tracked === target && age >= 0 && age <= 500 && (telemetry.cameraAgeMs ?? Infinity) <= 1000 &&
        telemetry.camera?.recordingCandidate === false) {
        this.log(`运镜启动状态已同步：主体 #${target}，跟踪模式26，任务空闲`);
        return;
      }
      const status = `目标=${target}，跟踪=${tracked ?? '无'}，飞行模式=${telemetry.flight?.modeRaw ?? '无'}，` +
        `任务=${task?.payloadHex ?? '无'}，飞行年龄=${telemetry.flightAgeMs ?? '无'}，相机年龄=${telemetry.cameraAgeMs ?? '无'}`;
      if (status !== lastState) { this.log(`等待运镜启动状态同步：${status}`); lastState = status; }
      await new Promise<void>((resolve: () => void) => setTimeout(resolve, 50));
    }
    this.ensureAgentPhotoSession(observation, token);
    throw new Error('已选中主体，但飞机跟踪和任务状态尚未同步就绪，未启动运镜');
  }

  private async startAgentSubjectTask(kind: NativeTaskKind, observation: AgentObservation, command: AgentAction,
    token: CancellationToken, videoSequence?: number): Promise<AgentOutcome> {
    if (this.nativeTasks.activeOrUnknown()) {
      let completedSequence = false;
      if (kind === 'circle' && videoSequence !== undefined) {
        const sequence = this.closeupSequence.snapshot();
        const native = this.nativeTasks.snapshot();
        completedSequence = sequence.active && sequence.stage === 'circle' &&
          this.flight.snapshot().nativeTaskMayFly && !native.busy && !native.executionObserved &&
          this.captureMedia.canContinueVideoSequence(videoSequence) && this.nativeTasks.canCompleteForHover().ok;
      }
      if (!completedSequence) throw new Error('请先停止当前原生任务');
    }
    const state = this.session.snapshot().telemetry;
    if (kind === 'circle') this.nativeConfig = { radiusMeters: command.radiusMeters ?? 2,
      framing: this.nativeConfig.framing, zoom: this.nativeConfig.zoom, retreat: this.nativeConfig.retreat };
    if ((state.flightAgeMs ?? Infinity) > 1000 || state.flight === undefined) throw new Error('飞行遥测尚未就绪');
    if (!state.flight.airborne && !state.flight.motorsOn) {
      if (command.subjectId !== undefined) throw new Error('请先起飞扫描主体，再指定拍摄目标');
      if (kind === 'dolly') this.applyAgentDollySettings(command);
      agentResult(await this.prepareNativeTask(kind, token));
      return { message: agentResult(await this.startNativeWithCapture(token, undefined, videoSequence)) };
    }
    const candidates = observation.frame?.candidates;
    const observedTarget = observation.frame?.currentSubjectId ?? observation.confirmedSubjectId;
    const target = command.subjectId ?? observedTarget ??
      (candidates?.length === 1 ? candidates[0].id : undefined);
    if (target === undefined) throw new Error('请先指定或锁定拍摄主体');
    if (trackedSubjectId(state.subject) !== observedTarget) throw new Error('锁定状态已变化，请重新发起');
    await this.handoffCompletedNativeTask(observation, token, videoSequence);
    if (kind === 'dolly') this.applyAgentDollySettings(command, true);
    await this.releaseHoverTaskTarget(observation, token);
    this.agentFeedback = `正在悬停准备${this.taskLabel(kind)}…`; this.emit();
    this.log(`悬停准备${this.taskLabel(kind)}，目标 #${target}，${this.nativeConfig.framing}/${this.nativeConfig.zoom}倍`);
    agentResult(await this.prepareNativeTask(kind, token, true));
    this.ensureAgentPhotoSession(observation, token);
    const task = this.session.snapshot().telemetry.task;
    if (task?.modeRaw === 9 && [0, 5].includes(task.phaseRaw)) {
      agentResult(await this.requestHoverSubjectScan(token, true));
    }
    this.agentFeedback = `正在锁定主体 #${target}，确认后启动${this.taskLabel(kind)}…`; this.emit();
    agentResult(await this.requestSubjectSelection(token, target));
    await this.waitAgentTaskTargetReady(target, observation, token);
    return { message: agentResult(await this.startNativeWithCapture(token, target, videoSequence)) };
  }

  async captureVlmFrame(frameDeadlineMs?: number, minCapturedAtMs?: number, checkCurrent?: () => void,
    keepRaw: boolean = false, allowUnmarked: boolean = false, trackingId?: number,
    rawObservation: boolean = false): Promise<VlmFrame> {
    const selection = this.currentCompositionSelection();
    const compositionAfter = selection?.ready === true ? selection.afterMs : undefined;
    if (compositionAfter !== undefined) minCapturedAtMs = Math.max(minCapturedAtMs ?? compositionAfter, compositionAfter);
    if (this.vlmFramePending) throw new Error('已有图传取帧请求正在处理');
    if ((this.vlmFrameRetired ?? 0) >= 2) throw new Error('图像处理连续超时，旧请求尚未退出，请重启App后重试');
    if (this.video.snapshot().state !== 'live') {
      if (minCapturedAtMs !== undefined) throw new SubjectSearchFrameUnavailable('decoder_unready', '寻人画面暂未就绪，等待恢复');
      throw new Error('实时图传尚未就绪');
    }
    const sessionId = this.session.sessionId();
    const sessionGeneration = this.session.snapshot().generation;
    const flightGeneration = this.flight.snapshot().generation;
    const controlGeneration = this.agentGeneration;
    const owner = (this.vlmFrameOwner ?? 0) + 1;
    this.vlmFrameOwner = owner;
    const startedAt = Date.now();
    const captureDeadline = Math.min(startedAt + 3000, frameDeadlineMs ?? Infinity);
    let stage: string = 'native-readback';
    let failedStage: string | undefined;
    let active: boolean = true;
    let settled: boolean = false;
    let retired: boolean = false;
    const timeoutError = (): Error => {
      const message = `图传取帧超时（阶段=${stage}），本次请求已退出`;
      return minCapturedAtMs === undefined ? new Error(message) :
        new SubjectSearchFrameUnavailable(stage === 'native-readback' ? 'readback_timeout' : 'image_timeout', message);
    };
    let before = this.session.snapshot().telemetry.subject;
    const decoderEpoch = this.video.snapshot().stats?.decoderEpoch;
    const checkReadback = (): void => {
      if (!active || this.vlmFrameOwner !== owner || Date.now() >= captureDeadline) throw timeoutError();
      checkCurrent?.();
      if (this.session.sessionId() !== sessionId || this.session.snapshot().generation !== sessionGeneration ||
        this.flight.snapshot().generation !== flightGeneration || this.agentGeneration !== controlGeneration ||
        !this.session.isReliableLinkFresh()) throw new Error('取帧期间飞机会话或控制状态已变化');
      if (minCapturedAtMs !== undefined && this.video.snapshot().stats?.decoderEpoch !== decoderEpoch) {
        throw new SubjectSearchFrameUnavailable('decoder_changed', '寻人取帧期间解码器已重置，请重新发起');
      }
    };
    this.vlmFramePending = true;
    if (!rawObservation) this.log(`图传取帧开始：请求=${owner}，会话=${sessionId}/${sessionGeneration}，总限时=${captureDeadline - startedAt}ms`);
    const capture = async (): Promise<VlmFrame> => {
      checkReadback();
      let ticket = nativeVideo.requestFrame();
      if (ticket === 0) {
        if (minCapturedAtMs !== undefined) throw new SubjectSearchFrameUnavailable('decoder_unready', '图传解码器尚未就绪');
        throw new Error('图传解码器尚未就绪');
      }
      const deadline = Math.min(Date.now() + 600, frameDeadlineMs ?? Infinity);
      while (Date.now() < deadline && this.session.sessionId() === sessionId && this.session.isReliableLinkFresh()) {
        checkReadback();
        const frame = nativeVideo.takeFrame(ticket);
        if (frame === undefined) {
          const remaining = deadline - Date.now();
          if (remaining > 0) await new Promise<void>((resolve: () => void) => setTimeout(resolve, Math.min(16, remaining)));
          continue;
        }
        checkReadback();
        if (minCapturedAtMs !== undefined) {
          if (!Number.isSafeInteger(frame.capturedAtMs) || frame.capturedAtMs > Date.now()) {
            this.log(`寻人取帧拒绝：原因=invalid_frame_time，帧时间=${frame.capturedAtMs}，停稳时间=${minCapturedAtMs}，当前=${Date.now()}`);
            throw new Error('寻人图像时间无效，请重新取帧');
          }
          if (frame.capturedAtMs < minCapturedAtMs) {
            this.log(`寻人取帧等待新帧：票据=${ticket}，帧时间=${frame.capturedAtMs}，停稳时间=${minCapturedAtMs}，` +
              `早于停稳=${minCapturedAtMs - frame.capturedAtMs}ms，解码轮次=${decoderEpoch ?? '无'}`);
            const remaining = deadline - Date.now();
            if (remaining <= 0) break;
            before = this.session.snapshot().telemetry.subject;
            ticket = nativeVideo.requestFrame();
            if (ticket === 0) throw new SubjectSearchFrameUnavailable('decoder_unready', '图传解码器尚未就绪');
            await new Promise<void>((resolve: () => void) => setTimeout(resolve, Math.min(16, remaining)));
            continue;
          }
        }
        if (frame.rgba.byteLength === 0) throw new Error('设备未提供可读取的解码帧');
        const after = this.session.snapshot().telemetry.subject;
        const beforeAt = trackingId === undefined ? before?.detectionAt : before?.trackingAt;
        const afterAt = trackingId === undefined ? after?.detectionAt : after?.trackingAt;
        const report = closestFrameSubjects(frame.capturedAtMs,
          (beforeAt ?? -Infinity) >= (compositionAfter ?? -Infinity) ? before : undefined,
          (afterAt ?? -Infinity) >= (compositionAfter ?? -Infinity) ? after : undefined, trackingId);
        const observedAt = trackingId === undefined ? report?.detectionAt : report?.trackingAt;
        if (!allowUnmarked && observedAt === undefined) {
          this.log(`图传候选配对失败：请求=${owner}，帧时间=${frame.capturedAtMs}，` +
            `取帧前候选时间=${before?.detectionAt ?? '无'}，取帧后候选时间=${after?.detectionAt ?? '无'}，` +
            `前时间差=${before?.detectionAt === undefined ? '无' : Math.abs(frame.capturedAtMs - before.detectionAt)}ms，` +
            `后时间差=${after?.detectionAt === undefined ? '无' : Math.abs(frame.capturedAtMs - after.detectionAt)}ms，匹配窗口=200ms`);
          if (minCapturedAtMs !== undefined) {
            throw new SubjectSearchFrameUnavailable('candidate_unmatched', '没有时间匹配的候选回报');
          }
          throw new Error('没有时间匹配的候选回报');
        }
        // Copy before marking: the drawn candidate boxes would otherwise pollute any
        // downstream face analysis that asks for the raw frame.
        const rawCopy = keepRaw ? frame.rgba.slice(0) : undefined;
        const candidates = (trackingId === undefined ? report?.candidates : report?.overlay) ?? [];
        if (!rawObservation && (!allowUnmarked || candidates.length > 0)) {
          markVlmCandidates(frame.rgba, frame.width, frame.height, candidates);
        }
        stage = 'pixel-map';
        const pixels = await image.createPixelMap(frame.rgba, { size: { width: frame.width, height: frame.height },
          srcPixelFormat: image.PixelMapFormat.RGBA_8888, pixelFormat: image.PixelMapFormat.RGBA_8888 });
        try {
          checkReadback();
          stage = 'jpeg-encode';
          const packer = image.createImagePacker();
          try {
            const jpeg = await packer.packToData(pixels, { format: 'image/jpeg', quality: rawObservation ? 75 : 85 });
            checkReadback();
            if (frameDeadlineMs !== undefined && Date.now() >= frameDeadlineMs) throw new Error('交接取帧已超时');
            if (this.session.sessionId() !== sessionId || !this.session.isReliableLinkFresh()) throw new Error('取帧期间飞机会话已变化');
            return { jpeg: jpeg, width: frame.width, height: frame.height, sessionId: sessionId,
              capturedAtMs: frame.capturedAtMs, candidatesObservedAtMs: observedAt ?? 0, candidates: candidates,
              currentSubjectId: trackedSubjectId(report), rgba: rawCopy };
          } catch (error) {
            failedStage = failedStage ?? stage; throw asError(error);
          } finally {
            try { stage = 'packer-release'; await packer.release(); }
            catch (error) { this.log(`图传取帧清理异常：请求=${owner}，阶段=${stage}，${asError(error).message}`); }
          }
        } catch (error) {
          failedStage = failedStage ?? stage; throw asError(error);
        } finally {
          try { stage = 'pixel-release'; await pixels.release(); }
          catch (error) { this.log(`图传取帧清理异常：请求=${owner}，阶段=${stage}，${asError(error).message}`); }
        }
      }
      checkReadback();
      if (minCapturedAtMs !== undefined) throw new SubjectSearchFrameUnavailable('readback_timeout', '寻人取帧超时，未等到停稳后的新画面');
      throw new Error('实时图传取帧超时或会话已断开');
    };
    // Do not release a pixel map while native encoding may still be using it.
    // A timed-out job drains in its own finally; it never owns a replacement job.
    const work = capture();
    const finished = (): void => {
      settled = true;
      if (retired) this.vlmFrameRetired = Math.max(0, (this.vlmFrameRetired ?? 0) - 1);
    };
    work.then(finished, finished);
    let timer: number = -1;
    const timeout = new Promise<VlmFrame>((_resolve, reject) => {
      timer = setTimeout(() => reject(timeoutError()), Math.max(0, captureDeadline - Date.now()));
    });
    try {
      const result = await Promise.race([work, timeout]);
      checkReadback();
      if (!rawObservation) this.log(`图传取帧完成：请求=${owner}，耗时=${Date.now() - startedAt}ms`);
      return result;
    } catch (error) {
      const detail = asError(error);
      this.log(`图传取帧失败：请求=${owner}，会话=${sessionId}/${sessionGeneration}，阶段=${failedStage ?? stage}，` +
        `耗时=${Date.now() - startedAt}ms，${detail.message}，堆栈=${detail.stack ?? '无'}`);
      throw detail;
    } finally {
      active = false; clearTimeout(timer);
      if (!settled) { retired = true; this.vlmFrameRetired = (this.vlmFrameRetired ?? 0) + 1; }
      if (this.vlmFrameOwner === owner) this.vlmFramePending = false;
    }
  }

  async takeoffForDollyDemo(): Promise<void> {
    if (this.demoStage !== 'opening') return;
    if (this.busyValue) { this.failDollyTakeoff('请等待当前操作完成。'); this.emit(); return; }
    await this.run<string>('运镜预览起飞', async (token: CancellationToken) => {
      this.demoStage = 'preflight';
      this.demoSessionId = this.session.sessionId();
      const initial = this.session.snapshot().telemetry;
      const flight = this.flight.snapshot();
      if (!this.session.isActionLinkFresh() || initial.flight === undefined ||
        (initial.flightAgeMs ?? Infinity) > 1000 || initial.flight.airborne || initial.flight.motorsOn ||
        flight.takeoffSent || flight.nativeTaskMayFly || flight.landRequested || flight.landSent) {
        return this.failDollyTakeoff('需要已初始化的连接和新鲜的落地停桨状态。');
      }
      this.demoMessage = '正在准备变焦、录像模式和媒体目录…';
      this.emit();
      try {
        const prepared = await this.prepareNativeTask('dolly', token);
        if (!prepared.ok || !this.dollyPreflightCurrent(token)) {
          return this.failDollyTakeoff(prepared.error?.message ?? '准备已取消');
        }
        const before = await this.media.listMedia(token);
        if (!before.ok || before.data === undefined || !this.dollyPreflightCurrent(token)) {
          return this.failDollyTakeoff(before.error?.message ?? '媒体目录未确认，未起飞');
        }
        this.demoMediaBefore = new Set<string>(before.data.map(entry => entry.path));
        const ground = this.session.snapshot().telemetry;
        const video = this.video.snapshot();
        if (ground.flight === undefined || (ground.flightAgeMs ?? Infinity) > 1000 ||
          ground.flight.airborne || ground.flight.motorsOn) return this.failDollyTakeoff('飞行状态已变化，未发送起飞');
        if (video.state !== 'live' || video.stats.lastRenderedAgeMs > 1000) {
          return this.failDollyTakeoff('弹窗图传尚未出画面，未发送起飞。');
        }
        this.demoMessage = '正在起飞，等待飞机进入悬停…';
        this.emit();
        const launched = await this.flight.takeoff(true, token);
        if (!launched.ok || !this.dollyPreflightCurrent(token)) {
          return this.failDollyTakeoff(launched.error?.message ?? '起飞流程已中断，请查看飞机状态');
        }
        const deadline = Date.now() + 15000;
        let hoverSince: number | undefined;
        let hoverConfirmed = false;
        while (this.dollyPreflightCurrent(token) && Date.now() < deadline) {
          const state = this.session.snapshot();
          const task = state.telemetry.task;
          if (this.isOrdinarySubjectHover(state, this.flight.snapshot()) && task?.phaseRaw === 5 && task.modeRaw === 9) {
            const now = Date.now();
            hoverSince = hoverSince ?? now;
            if (now - hoverSince >= 2000) { hoverConfirmed = true; break; }
          } else {
            hoverSince = undefined;
          }
          await new Promise<void>((resolve: () => void) => setTimeout(resolve, 100));
        }
        if (!this.dollyPreflightCurrent(token)) return this.failDollyTakeoff('预览流程已中断');
        if (!hoverConfirmed) return this.failDollyTakeoff('未确认普通悬停状态，请查看飞机状态或降落。');
        this.demoMessage = '正在等待飞机进入候选扫描…';
        this.emit();
        if (!this.dollyPreflightCurrent(token)) return this.failDollyTakeoff('预览流程已中断');
        const stopSentAt = Date.now();
        // Match the original hover trial. Sending through NativeTaskService.stop would discard ground preparation.
        const stopped = await this.session.requestNative(0x92, 0x23, 0x15, new Uint8Array(0), 1000, token);
        if (!this.dollyPreflightCurrent(token) || stopped === undefined || stopped.length !== 1 || stopped[0] !== 0) {
          return this.failDollyTakeoff('悬停停止对照未获确认，请查看飞机状态或降落。');
        }
        this.log('运镜预览：飞机已确认停止对照，等待任务空闲和扫描回报');
        const previewDeadline = Date.now() + 15000;
        while (this.dollyPreflightCurrent(token) && Date.now() < previewDeadline) {
          const state = this.session.snapshot();
          const preview = this.video.snapshot();
          const subject = state.telemetry.subject;
          const task = state.telemetry.task;
          if (this.isOrdinarySubjectHover(state, this.flight.snapshot()) && subject?.candidateCount === 1 &&
            task?.phaseRaw === 0 && task.modeRaw === 0 && task.observedAtMs >= stopSentAt &&
            subject.scanStateRaw === 1 && (subject.scanObservedAt ?? -1) >= stopSentAt &&
            (subject.detectionAt ?? -1) >= stopSentAt &&
            subject.candidates[0].id <= 255 &&
            preview.state === 'live' && preview.stats.lastRenderedAgeMs <= 1000) {
            this.demoCandidate = subject.candidates[0];
            this.demoStage = 'confirm';
            this.demoMessage = '飞机已悬停，请确认画面后开始运镜。';
            return success(this.demoMessage);
          }
          await new Promise<void>((resolve: () => void) => setTimeout(resolve, 100));
        }
        return this.failDollyTakeoff('未同时收到任务空闲、扫描开启和唯一候选回报，请检查现场或降落。');
      } catch (error) {
        return this.failDollyTakeoff(asError(error as Error).message);
      }
    });
  }

  private dollyPreflightCurrent(token: CancellationToken): boolean {
    return !token.isCancelled() && this.demoStage === 'preflight' && this.session.sessionId() === this.demoSessionId;
  }

  private failDollyTakeoff(message: string): OperationResult<string> {
    this.demoStage = 'failed';
    this.demoMessage = message;
    return failure<string>(ErrorLayer.TASK, 'DEMO_PREFLIGHT_FAILED', message);
  }

  private dollyDemoHasTrack(state: DroneSessionSnapshot, target?: number): boolean {
    const telemetry = state.telemetry;
    const subject = telemetry.subject;
    return target !== undefined && (telemetry.flightAgeMs ?? Infinity) <= 1000 &&
      telemetry.flight?.modeRaw === 26 && telemetry.flight.airborne && telemetry.flight.motorsOn &&
      (telemetry.taskAgeMs ?? Infinity) <= 1000 && telemetry.task?.phaseRaw === 0 && telemetry.task.modeRaw === 0 &&
      subject?.tracking === true && subject.overlay.length === 1 && subject.overlay[0].id === target;
  }

  closeDollyDemo(): void {
    if (this.busyValue || this.demoStage === 'starting' || this.demoStage === 'shooting') return;
    this.demoStage = 'closed';
    this.emit();
  }

  async confirmDollyDemo(): Promise<void> {
    if (this.demoStage !== 'confirm' || this.busyValue) return;
    await this.run<string>('拍摄希区柯克运镜', async (token: CancellationToken) => {
      const state = this.session.snapshot();
      const target = this.demoCandidate?.id;
      const task = this.nativeTasks.snapshot();
      const preview = this.video.snapshot();
      const flight = this.flight.snapshot();
      const tracking = this.dollyDemoHasTrack(state, target);
      const scanning = this.isOrdinarySubjectHover(state, flight) && state.telemetry.task?.phaseRaw === 0 &&
        state.telemetry.task.modeRaw === 0 && state.telemetry.subject?.scanStateRaw === 1 &&
        state.telemetry.subject.candidateCount === 1 && state.telemetry.subject.candidates[0].id === target;
      if (target === undefined || this.session.sessionId() !== this.demoSessionId ||
        !this.session.isActionLinkFresh() || !flight.takeoffSent || flight.nativeTaskMayFly || flight.movementActive ||
        flight.landRequested || flight.landSent || this.nativeTasks.activeOrUnknown() || (!scanning && !tracking) ||
        preview.state !== 'live' || preview.stats.lastRenderedAgeMs > 1000) {
        this.demoMessage = '需要实时画面和本轮悬停状态才能确认拍摄。';
        this.log(`运镜确认：模式 ${state.telemetry.flight?.modeRaw ?? '无'}，任务 ${state.telemetry.task?.payloadHex ?? '无'}，` +
          `扫描 ${state.telemetry.subject?.scanStateRaw ?? '无'}，目标 ${target ?? '无'}，` +
          `跟踪 ${tracking ? '匹配' : '未匹配'}，图传 ${preview.state}`);
        return failure<string>(ErrorLayer.TASK, 'DEMO_NOT_READY', this.demoMessage);
      }
      if (task.kind !== 'dolly' || !task.prepared) {
        this.demoMessage = '本轮变焦准备已失效，请降落后再试。';
        return failure<string>(ErrorLayer.TASK, 'DEMO_AIRBORNE_NOT_READY', this.demoMessage);
      }
      this.demoStage = 'starting';
      this.demoMessage = '正在确认飞机跟踪画面中的主体…';
      this.demoSawExecution = false;
      this.demoStartAt = undefined;
      this.emit();
      try {
        const selection = tracking ? success('复用飞机当前跟踪') : await this.requestSubjectSelection(token, target);
        if (this.demoStage !== 'starting') return selection;
        if (!selection.ok || (!tracking && this.selectedSubjectId !== target) || token.isCancelled()) {
          this.demoStage = 'failed';
          this.demoMessage = selection.error?.message ?? '飞机未回传匹配的跟踪框，未启动运镜。';
          const current = this.session.snapshot().telemetry;
          this.log(`运镜选人 #${target}：回报编号 ${current.subject?.selectedIdCandidate ?? '无'}，` +
            `跟踪框 ${current.subject?.tracking ? current.subject.overlay.map(box => box.id).join(',') : '无'}，` +
            `飞行模式 ${current.flight?.modeRaw ?? '无'}，任务 ${current.task?.payloadHex ?? '无'}`);
          return failure<string>(ErrorLayer.TASK, 'DEMO_TARGET_UNCONFIRMED', this.demoMessage);
        }
        this.demoMessage = '正在切换滑动变焦模式，等待飞机状态确认…';
        this.emit();
        const result = await this.startNativeWithCapture(token, target);
        if (this.demoStage !== 'starting') return result;
        const started = this.nativeTasks.snapshot().startedAtMs;
        this.demoStartAt = started !== task.startedAtMs ? started : undefined;
        this.demoStage = this.demoStartAt === undefined ? 'confirm' : 'shooting';
        this.demoMessage = result.ok ? '等待飞机回报开始拍摄…' : result.error?.message ?? '启动状态未确认';
        return result;
      } catch (error) {
        this.demoStage = 'failed';
        this.demoMessage = asError(error as Error).message;
        return failure<string>(ErrorLayer.TASK, 'DEMO_START_FAILED', this.demoMessage);
      }
    });
  }

  private updateDollyDemo(session: DroneSessionSnapshot, task: NativeTaskSnapshot): void {
    if (this.demoStage !== 'shooting' || this.demoStartAt === undefined) return;
    if (session.phase !== 'ready' || this.session.sessionId() !== this.demoSessionId || task.startedAtMs !== this.demoStartAt) {
      this.demoStage = 'failed';
      this.demoMessage = '飞机会话已变化，无法确认本次拍摄结果。';
      return;
    }
    if (task.executionObserved) {
      this.demoSawExecution = true;
      this.demoMessage = '正在拍摄…';
    }
    const telemetry = session.telemetry;
    const native = telemetry.task;
    const camera = telemetry.camera;
    if (this.demoSawExecution && native !== undefined && native.observedAtMs > this.demoStartAt &&
      (telemetry.taskAgeMs ?? Infinity) <= 1000 && ['0000000101', '0000000102'].includes(native.payloadHex) &&
      camera !== undefined && (telemetry.cameraAgeMs ?? Infinity) <= 1000 && !camera.recordingCandidate) {
      this.demoStage = 'recorded';
      this.demoMessage = '飞机已结束拍摄，可以查看本次录像。';
    } else if (Date.now() - this.demoStartAt > 120000) {
      this.demoStage = 'failed';
      this.demoMessage = '未确认拍摄结束，请查看飞机状态。';
    }
  }

  async viewDollyDemoVideo(): Promise<void> {
    if (this.demoStage !== 'recorded' || this.busyValue) return;
    await this.run<string>('查看本次拍摄', async (token: CancellationToken) => {
      this.demoStage = 'downloading';
      this.demoMessage = '正在查找本次录像…';
      this.emit();
      try {
        if (this.captureMedia.hasPending('video')) {
          this.captureMedia.markReady('video');
          return success(await this.retrieveCapture('video', token));
        }
        for (let attempt = 0; attempt < 3 && !token.isCancelled(); attempt++) {
          if (this.session.sessionId() !== this.demoSessionId || !this.session.isReliableLinkFresh()) break;
          const listed = await this.media.listMedia(token);
          if (token.isCancelled() || this.session.sessionId() !== this.demoSessionId) break;
          const entry = listed.data?.find(candidate => candidate.kind === 'video' && !this.demoMediaBefore.has(candidate.path));
          if (entry !== undefined) {
            const telemetry = this.session.snapshot().telemetry;
            if ((telemetry.cameraAgeMs ?? Infinity) > 1000 || telemetry.camera?.recordingCandidate !== false) {
              this.demoStage = 'recorded';
              this.demoMessage = '请等待飞机相机结束录像后再下载。';
              return failure<string>(ErrorLayer.TASK, 'DEMO_CAMERA_NOT_IDLE', this.demoMessage);
            }
            this.demoMessage = '正在从飞机下载原片…';
            this.emit();
            const result = await this.media.downloadEntry(entry, this.outputDirectory, token);
            if (!token.isCancelled() && result.ok && result.data !== undefined) {
              this.demoVideoUri = fileUri.getUriFromPath(result.data.path);
              this.demoStage = 'playback';
              this.demoMessage = '本次录像已下载';
              return success(this.demoMessage);
            }
            this.demoMessage = result.error?.message ?? '下载已取消';
            this.demoStage = 'recorded';
            return failure<string>(ErrorLayer.TASK, 'DEMO_DOWNLOAD_FAILED', this.demoMessage);
          }
          if (!listed.ok) break;
          await new Promise<void>((resolve: () => void) => setTimeout(resolve, 800));
        }
        this.demoMessage = '尚未取得本次新增录像，可重新点击查看视频。';
      } catch (error) {
        this.demoMessage = asError(error as Error).message;
      }
      this.demoStage = 'recorded';
      return failure<string>(ErrorLayer.TASK, 'DEMO_VIDEO_UNAVAILABLE', this.demoMessage);
    });
  }

  private cancelOperations(): void {
    this.cancelVisualCapture();
    this.cancelControlIntent();
    this.gimbalControl?.stop('操作取消');
    this.subjectSearchToken?.cancel(); this.subjectSearch?.cancel();
    this.closeupSequence?.cancel();
    this.groundDolly?.cancel();
    this.pendingAgentAction = undefined;
    this.agentGeneration++;
    this.cloudVlm?.cancelPending();
    this.operationToken?.cancel(); this.nativeTasks.cancel(); this.voice.cancelPending();
    if (this.demoStage === 'preflight' || this.demoStage === 'confirm' || this.demoStage === 'starting' || this.demoStage === 'shooting') {
      this.demoStage = 'failed';
      this.demoMessage = '拍摄流程已中断，请查看飞机状态。';
    }
  }
  private taskLabel(kind: NativeTaskKind): string { return kind === 'circle' ? '环绕' : kind === 'follow' ? '跟随' : '滑动变焦'; }

  setVoiceEnabled(enabled: boolean): void {
    this.voice.setEnabled(enabled);
    if (!enabled) {
      this.cancelOperations();
      this.flight.centerSticks().catch((error: Error) => this.recordException('语音关闭回中', error));
      this.speech.stop(false).catch((error: Error) => this.recordException('关闭本地语音', error));
    }
    this.log(enabled ? '本地语音命令已启用' : '本地语音命令已禁用');
    this.emit();
  }

  async startListening(): Promise<void> {
    if (!this.voice.snapshot().enabled) {
      this.log('请先启用语音命令');
      this.emit();
      return;
    }
    try {
      await this.speech.start();
    } catch (error) {
      this.recordException('启动本地语音', error instanceof Error ? error : new Error(String(error)));
    }
    this.emit();
  }

  async listenForSubjectDescription(ready: () => void, followUp: boolean,
    onPointingSample?: (sample: VoicePointingSample) => void): Promise<string> {
    if (onPointingSample === undefined) return this.speech.listenOnce(ready, followUp);
    const frames: VlmFrame[] = [];
    let timer: number | undefined;
    let pending: Promise<void> | undefined;
    let listening = true;
    let startedAtMs = 0;
    let sessionGeneration = -1;
    let sessionId = -1;
    let decoderEpoch = -1;
    let controlGeneration = -1;
    let flightGeneration = -1;
    const isCurrent = (): boolean => this.session.sessionId() === sessionId && this.agentGeneration === controlGeneration &&
      this.flight.snapshot().generation === flightGeneration && this.session.snapshot().generation === sessionGeneration;
    const sample = async (): Promise<void> => {
      if (!listening || !isCurrent()) return;
      const epoch = this.video.snapshot().stats.decoderEpoch;
      if (epoch !== decoderEpoch) {
        frames.length = 0; decoderEpoch = epoch ?? -1;
      }
      try {
        const task = this.groundDolly.snapshot();
        const captureAvailable = epoch !== undefined && this.compositionWork === undefined && !this.vlmFramePending &&
          this.currentCompositionSelection()?.ready !== false && this.pendingAgentAction === undefined &&
          (this.latestAgentRequestId.length === 0 || this.latestAgentRequestId === this.acceptedAgentRequestId) &&
          (!task.active || (task.stage === 'confirm' && task.previewOnly === true)) &&
          this.subjectSearch?.snapshot().active !== true && this.closeupSequence?.snapshot().active !== true;
        if (captureAvailable) {
          this.ensureDollyHoverReady();
          const frame = await this.captureVlmFrame(Date.now() + 500, startedAtMs, (): void => {
            if (!listening || !isCurrent() || this.video.snapshot().stats.decoderEpoch !== epoch) {
              throw new Error('语音取帧已结束或画面已变化');
            }
          }, false, true);
          if (listening && isCurrent()) {
            frames.push(frame);
            if (frames.length > 9) frames.shift();
          }
        }
      } catch (_) {
        // A missed sample should never interrupt voice recognition.
      }
      if (listening && isCurrent()) timer = setTimeout(tick, 320);
    };
    const tick = (): void => { pending = sample(); };
    try {
      const text = await this.speech.listenOnce((): void => {
        ready();
        if (startedAtMs !== 0) return;
        startedAtMs = Date.now(); sessionId = this.session.sessionId();
        sessionGeneration = this.session.snapshot().generation;
        controlGeneration = this.agentGeneration; flightGeneration = this.flight.snapshot().generation;
        timer = setTimeout(tick, 0);
      }, followUp);
      const finishedAtMs = Date.now();
      listening = false;
      if (timer !== undefined) clearTimeout(timer);
      if (parseDirectStopVoice(text) !== undefined || parseDirectFlightVoice(text) === 'land') return text;
      await pending;
      if (spatialPointingMode(normalizeDroneUtterance(text)) !== undefined && isCurrent() &&
        this.video.snapshot().stats.decoderEpoch === decoderEpoch) {
        const frame = preferredPointingFrame(frames, startedAtMs, finishedAtMs);
        if (frame !== undefined) {
          const alternate = preferredPointingFrame(frames.filter((item: VlmFrame): boolean =>
            Math.abs(item.capturedAtMs - frame.capturedAtMs) >= 250), startedAtMs, finishedAtMs);
          onPointingSample({ frame: frame, alternateFrame: alternate, decoderEpoch: decoderEpoch,
            sessionGeneration: sessionGeneration, controlGeneration: controlGeneration, flightGeneration: flightGeneration });
        }
      }
      return text;
    } finally {
      listening = false;
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  async stopSubjectDescription(): Promise<void> { await this.speech.cancelOnce(); }

  async stopListening(): Promise<void> {
    try {
      await this.speech.stop(false);
    } catch (error) {
      this.recordException('停止本地语音', error instanceof Error ? error : new Error(String(error)));
    }
    this.emit();
  }

  submitTranscript(text: string): void {
    this.voice.acceptTranscript(text);
    this.log(this.voice.snapshot().feedback); this.emit();
  }

  confirmPendingVoice(): void {
    this.voice.confirmPending();
    this.emit();
  }

  async foregroundOnlySafetyShutdown(): Promise<void> {
    this.connectionEpoch++;
    this.captureMedia.reset();
    this.videoSessionEnabled = false;
    this.setVideoSession('', true);
    const task = this.nativeTasks.snapshot(); this.cancelOperations();
    try {
      await this.speech.stop(false);
    } catch (error) {
      this.recordException('后台语音清理', error instanceof Error ? error : new Error(String(error)));
    }
    this.voice.setEnabled(false);
    this.log('应用进入后台，执行回中/降落保护并断开');
    await this.stopAutoCompositionBeforeLanding();
    if (task.busy || task.prepared || task.activeOrUnknown) this.recordResult('停止原生任务', await this.nativeTasks.stop());
    await this.flight.foregroundOnlySafetyShutdown();
    await this.wifi.leave();
    this.wifiProgressValue = '后台安全断开完成';
    this.emit();
  }

  private setVideoSession(identity: string, stopObservation: boolean = false): void {
    if (stopObservation || identity !== this.videoSessionId) this.orderedVideoInput?.reset();
    if (stopObservation || (this.videoSessionId.length > 0 && identity !== this.videoSessionId)) {
      this.cancelVisualCapture();
      this.vlxFlow.stop();
      this.mossObservation?.stop();
    }
    if (identity === this.videoSessionId) return;
    this.videoSessionId = identity;
    this.vlxFlow.resetVideo();
    this.video.setSession(identity);
  }

  private profileChangesAllowed(): boolean {
    return !this.busyValue && this.session.snapshot().phase === 'disconnected';
  }

  private rejectProfileChange(message: string): void {
    this.lastErrorLayerValue = 'task';
    this.lastErrorValue = message;
    this.log(message);
    this.emit();
  }

  private async executeVoice(command: VoiceCommand): Promise<void> {
    if (command.kind === 'gimbal_stop') { this.stopGimbal('语音停止云台'); return; }
    if (command.kind === 'gimbal') {
      await this.executeGimbalAction(command.direction as GimbalDirection, command.durationSeconds as number); return;
    }
    if (command.kind === 'land') return this.land();
    if (['center', 'circle_stop', 'follow_stop', 'dolly_stop'].includes(command.kind)) return this.center();
    if (command.kind === 'pause') { this.setVoiceEnabled(false); return this.center(); }
    if (command.kind === 'status') { this.log(`连接${this.session.snapshot().phase}；${this.nativeTasks.snapshot().kind}执行${this.nativeTasks.snapshot().executionObserved ? '已观察' : '未观察'}`); this.emit(); return; }
    if (command.kind === 'takeoff' || command.kind === 'takeoff_again') return this.takeoffConfirmed();
    if (command.kind === 'circle_prepare') return this.prepareNative('circle');
    if (command.kind === 'follow_prepare') return this.prepareNative('follow');
    if (command.kind === 'dolly_prepare') return this.prepareNative('dolly');
    if (command.kind === 'circle_start') {
      if (command.radiusMeters !== undefined) {
        if (this.busyValue || this.nativeTasks.activeOrUnknown()) { this.log('先停止当前任务'); this.emit(); return; }
        this.setTaskSettings(command.radiusMeters, this.nativeConfig.framing, this.nativeConfig.zoom, this.nativeConfig.retreat);
      }
      return this.startNativeConfirmed('circle');
    }
    if (command.kind === 'follow_start') return this.startNativeConfirmed('follow');
    if (command.kind === 'dolly_start') return this.startNativeConfirmed('dolly');
    if (command.kind === 'circle_radius' || command.kind === 'dolly_framing' || command.kind === 'dolly_zoom' || command.kind === 'dolly_retreat') {
      this.setTaskSettings(command.kind === 'circle_radius' ? command.radiusMeters ?? 2 : this.nativeConfig.radiusMeters,
        command.kind === 'dolly_framing' ? command.value as DollyFraming : this.nativeConfig.framing,
        command.kind === 'dolly_zoom' ? Number(command.value) : this.nativeConfig.zoom,
        command.kind === 'dolly_retreat' ? command.value === 'on' : this.nativeConfig.retreat); return;
    }
    if (command.kind === 'photo') return this.shoot();
    if (command.kind === 'record_start') return this.startRecording();
    if (command.kind === 'record_stop') return this.stopRecording();
    if (command.kind === 'media_list') return this.listMedia();
    if (command.kind === 'download_photo') return this.downloadLatest('photo');
    if (command.kind === 'download_video') return this.downloadLatest('video');
    if (command.kind === 'move' && command.direction !== undefined) {
      const segments = this.motion.plan(command); const direction = command.direction;
      await this.run(`移动 ${direction} ${segments.reduce((sum: number, value: number) => sum + value, 0).toFixed(1)}s`, async (token: CancellationToken) => {
        for (let i = 0; i < segments.length; i++) {
          if (token.isCancelled()) return failure<boolean>(ErrorLayer.TASK, 'VOICE_MOVE_CANCELLED', '移动已取消');
          const result = await this.flight.move(direction, segments[i], token);
          if (!result.ok) return result;
        }
        return success(true);
      });
    }
  }

  private async run<T>(name: string, operation: (token: CancellationToken) => Promise<OperationResult<T>>,
    rejectWhenBusy: boolean = true, interruptSubjectSearch: boolean = true): Promise<void> {
    if (this.visualCaptureSession?.wait !== undefined) this.cancelVisualCapture();
    if (interruptSubjectSearch) await this.interruptSubjectSearchForControl();
    if ((this.busyValue || (this.connectionAttempt !== undefined && !['连接', '初始化'].includes(name))) && rejectWhenBusy) {
      this.log(`${name}: 已有操作执行中`);
      this.emit();
      return;
    }
    this.pendingAgentAction = undefined;
    const token = this.flight.newCancellationToken();
    if (rejectWhenBusy) this.operationToken = token;
    this.activeOperations++; this.busyValue = true;
    this.lastOperationValue = name;
    this.emit();
    try {
      this.recordResult(name, await operation(token));
    } catch (error) {
      this.recordException(name, error as Error);
    } finally {
      if (this.operationToken === token) this.operationToken = undefined;
      this.activeOperations--; this.busyValue = this.activeOperations > 0;
      this.emit();
    }
  }

  private recordResult<T>(name: string, result: OperationResult<T>): void {
    if (result.ok) {
      this.lastErrorLayerValue = '';
      this.lastErrorValue = '';
      this.log(`${name}: ${typeof result.data === 'string' ? result.data : '完成'}`);
    } else {
      this.lastErrorLayerValue = result.error?.layer ?? 'unknown';
      this.lastErrorValue = result.error?.message ?? '未知错误';
      this.log(`${name}: ${this.lastErrorLayerValue}/${result.error?.code ?? 'UNKNOWN'} ${this.lastErrorValue}`);
    }
    this.emit();
  }

  private recordException(name: string, error: Error): void {
    this.lastErrorLayerValue = 'internal';
    this.lastErrorValue = error.message;
    this.log(`${name}: ${error.message}`);
    this.emit();
  }

  private log(message: string): void {
    const stamp = new Date().toLocaleTimeString();
    this.logsValue.unshift(`${stamp}  ${message}`);
    if (this.logsValue.length > 80) this.logsValue.pop();
    hilog.info(0x0000, 'NeoApp', '%{public}s', message);
  }

  private emit(): void {
    const listener = this.listener;
    if (listener !== undefined) listener(this.snapshot());
  }
}

function agentResult<T>(result: OperationResult<T>): T {
  if (!result.ok || result.data === undefined) throw new Error(result.error?.message ?? '操作未确认完成');
  return result.data;
}

function asError(error: Object): Error {
  return error instanceof Error ? error : new Error(String(error));
}

// A single transient telemetry sample — a brief takeoff or landing handover report, for
// example — must not abort a whole subject search. The settle loop tolerates it for this
// bounded window before giving up.
const HOVER_TRANSIENT_GRACE_MS = 2500;

function transientHoverState(error: Error): boolean {
  return error.message === '飞行任务尚未恢复悬停就绪，请等待任务结束后重试' ||
    error.message === '当前主体跟踪尚未稳定，请等待新画面后重试';
}

export class AppRuntime {
  private static controllerValue?: AppController;

  static initialize(filesDirectory: string, context: Context): AppController {
    if (AppRuntime.controllerValue === undefined) {
      AppRuntime.controllerValue = new AppController(filesDirectory, context);
    }
    return AppRuntime.controllerValue;
  }

  static controller(): AppController {
    if (AppRuntime.controllerValue === undefined) {
      throw new Error('App runtime has not been initialized');
    }
    return AppRuntime.controllerValue;
  }
}
