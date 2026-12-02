import { common } from '@kit.AbilityKit';
import { fileUri } from '@kit.CoreFileKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { AppRuntime } from '../core/domain/AppController';
import { DroneSessionSnapshot } from '../core/domain/DroneSession';
import { CancellationToken } from '../core/domain/OperationResult';
import { MediaEntry, MediaKind } from '../core/media/MediaDirectory';
import { MediaDownloadResult } from '../core/media/MediaDownloader';

const RECENT_ALBUM_LIMIT: number = 45;
const ALBUM_REFRESH_INTERVAL_MS: number = 4000;
const MAX_THUMBNAIL_REQUESTS: number = 45;
const MAX_THUMBNAIL_ATTEMPTS: number = 4;

interface ThumbnailRetry {
  attempts: number;
  next: 'immediate' | 'checkState' | 'stop';
}

type DetailThumbnailState = 'available' | 'used' | 'stopped';

function mediaVersion(entry: MediaEntry): string {
  return `${entry.path}:${entry.timestamp}:${entry.fileId}:${entry.size ?? ''}`;
}

function mediaType(entry: MediaEntry): string {
  return entry.kind === 'photo' ? '照片' : '视频';
}

function mediaDate(stamp: string): string {
  return `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}`;
}

function mediaTime(stamp: string): string {
  return `${stamp.slice(8, 10)}:${stamp.slice(10, 12)}`;
}

@Component
export struct DroneAlbum {
  @Prop aircraftName: string = '';
  @Prop pickMode: boolean = false;
  @Link @Watch('detailVisibilityChanged') detailOpen: boolean;
  onClose: () => void = (): void => {};
  onPick: (uri: string, kind: MediaKind) => void = (_uri: string, _kind: MediaKind): void => {};
  private controller = AppRuntime.controller();
  private active: boolean = false;
  private openedAt: number = 0;
  private listToken?: CancellationToken;
  private refreshTimer?: number;
  private refreshRequested: boolean = false;
  private albumSession: string = '';
  private catalogLoaded: boolean = false;
  private thumbnailRequests: Map<string, CancellationToken> = new Map();
  private detailThumbnailState: DetailThumbnailState = 'stopped';
  private detailThumbnailRetryTimer?: number;
  private downloadToken?: CancellationToken;
  private thumbnailRetries: Map<string, ThumbnailRetry> = new Map();
  @State entries: MediaEntry[] = [];
  @State thumbnails: Map<string, string> = new Map();
  @State loading: boolean = true;
  @State listError: string = '';
  @State selected: MediaEntry | undefined = undefined;
  @State downloaded: MediaDownloadResult | undefined = undefined;
  @State previewUri: string = '';
  @State previewError: string = '';
  @State downloadNote: string = '';
  @State downloading: boolean = false;
  @State cancellingDownload: boolean = false;
  @State saving: boolean = false;
  @State saved: boolean = false;

  aboutToAppear(): void {
    this.active = true;
    this.openedAt = Date.now();
    hilog.info(0, 'NeoAlbumPerf', '%{public}s', `event=album_open limit=${MAX_THUMBNAIL_REQUESTS}`);
    this.refresh();
  }

  aboutToDisappear(): void {
    this.active = false;
    this.stopListRefresh();
    this.stopThumbnails();
    this.downloadToken?.cancel();
  }

  private newToken(): CancellationToken {
    return new CancellationToken(this.controller.snapshot().session.generation);
  }

  private listVisible(): boolean {
    return this.active && this.selected === undefined;
  }

  private clearRefreshTimer(): void {
    if (this.refreshTimer !== undefined) clearTimeout(this.refreshTimer);
    this.refreshTimer = undefined;
  }

  private stopListRefresh(): void {
    this.clearRefreshTimer();
    this.refreshRequested = false;
    this.listToken?.cancel();
  }

  private syncAlbumSession(session: DroneSessionSnapshot): string {
    const key = session.phase === 'ready' ? `${session.generation}/${session.sessionHex}` : '';
    if (key !== this.albumSession) {
      this.albumSession = key;
      this.catalogLoaded = false;
      this.stopThumbnails();
      this.thumbnailRetries.clear();
      this.thumbnails = new Map();
      this.entries = [];
      this.listError = '';
    }
    return key;
  }

  private acceptCatalogResult(token: CancellationToken, session: string): boolean {
    if (token.isCancelled() || !this.listVisible()) return false;
    if (this.syncAlbumSession(this.controller.snapshot().session) === session) return true;
    this.refreshRequested = true;
    return false;
  }

  private async refresh(explicit: boolean = true): Promise<void> {
    if (!this.listVisible() || this.downloadToken !== undefined) return;
    this.clearRefreshTimer();
    if (explicit) this.thumbnailRetries.clear();
    if (this.listToken !== undefined) {
      this.refreshRequested = true;
      return;
    }
    const session = this.controller.snapshot().session;
    const sessionKey = this.syncAlbumSession(session);
    const token = new CancellationToken(session.generation);
    this.listToken = token;
    const startedAt = Date.now();
    if (!this.catalogLoaded && (explicit || this.listError.length === 0)) {
      this.loading = true;
      this.listError = '';
    }
    try {
      const result = await this.controller.listDroneAlbum(token);
      if (!this.acceptCatalogResult(token, sessionKey)) return;
      hilog.info(0, 'NeoAlbumPerf', '%{public}s', `event=catalog atMs=${Date.now() - this.openedAt} ` +
        `elapsedMs=${Date.now() - startedAt} entries=${result.data?.length ?? 0} ok=${result.ok}`);
      if (result.ok && result.data !== undefined) {
        this.updateEntries(result.data.slice(0, RECENT_ALBUM_LIMIT));
        this.catalogLoaded = true;
        this.listError = '';
      } else if (!this.catalogLoaded) this.listError = result.error?.message ?? '无法读取无人机相册';
    } catch (error) {
      if (this.acceptCatalogResult(token, sessionKey) && !this.catalogLoaded) {
        this.listError = error instanceof Error ? error.message : '无法读取无人机相册';
      }
    } finally {
      this.listToken = undefined;
      if (this.listVisible() && this.downloadToken === undefined) {
        this.loading = false;
        if (this.refreshRequested) {
          this.refreshRequested = false;
          this.refresh(false);
        } else {
          this.refreshTimer = setTimeout(() => {
            this.refreshTimer = undefined;
            this.refresh(false);
          }, ALBUM_REFRESH_INTERVAL_MS);
        }
        this.loadThumbnails();
      }
    }
  }

  private updateEntries(entries: MediaEntry[]): void {
    this.thumbnailRetries.forEach((retry: ThumbnailRetry, key: string) => {
      if (retry.next === 'checkState') this.thumbnailRetries.delete(key);
    });
    if (entries.length === this.entries.length && entries.every((entry: MediaEntry, index: number) =>
      mediaVersion(entry) === mediaVersion(this.entries[index]))) return;
    const versions = new Set(entries.map((entry: MediaEntry) => mediaVersion(entry)));
    const thumbnails = new Map(this.thumbnails);
    thumbnails.forEach((_cover: string, key: string) => { if (!versions.has(key)) thumbnails.delete(key); });
    this.thumbnailRetries.forEach((_retry: ThumbnailRetry, key: string) => {
      if (!versions.has(key)) this.thumbnailRetries.delete(key);
    });
    this.thumbnailRequests.forEach((token: CancellationToken, key: string) => {
      if (!versions.has(key)) token.cancel();
    });
    if (thumbnails.size !== this.thumbnails.size) this.thumbnails = thumbnails;
    this.entries = entries;
  }

  private stopThumbnails(): void {
    this.stopDetailThumbnailRetry();
    this.cancelThumbnails();
  }

  private cancelThumbnails(keepVersion?: string): void {
    this.thumbnailRequests.forEach((token: CancellationToken, key: string) => {
      if (key !== keepVersion) token.cancel();
    });
  }

  private stopDetailThumbnailRetry(): void {
    if (this.detailThumbnailRetryTimer !== undefined) clearTimeout(this.detailThumbnailRetryTimer);
    this.detailThumbnailRetryTimer = undefined;
    this.detailThumbnailState = 'stopped';
  }

  private scheduleDetailStateCheck(key: string): void {
    if (this.detailThumbnailState !== 'available') return;
    const timer = setTimeout(() => {
      if (this.detailThumbnailRetryTimer !== timer) return;
      this.detailThumbnailRetryTimer = undefined;
      this.detailThumbnailState = 'used';
      if (this.selected !== undefined && mediaVersion(this.selected) === key && this.thumbnailRetries.get(key)?.next === 'checkState') {
        this.thumbnailRetries.delete(key);
        this.loadThumbnails();
      }
    }, ALBUM_REFRESH_INTERVAL_MS);
    this.detailThumbnailRetryTimer = timer;
  }

  private thumbnailSessionIsCurrent(session: DroneSessionSnapshot): boolean {
    const previous = this.albumSession;
    if (this.syncAlbumSession(session) === previous) return true;
    if (this.listVisible()) this.refresh(false);
    return false;
  }

  private loadThumbnails(): void {
    if (!this.active || !this.catalogLoaded || this.loading || this.downloadToken !== undefined ||
      this.downloaded !== undefined || this.thumbnailRequests.size >= MAX_THUMBNAIL_REQUESTS) return;
    const selected = this.selected;
    if (selected !== undefined &&
      (this.detailThumbnailState === 'stopped' || this.detailThumbnailRetryTimer !== undefined)) return;
    const candidates = selected === undefined ? this.entries : [selected];
    let generation: number | undefined;
    for (const entry of candidates) {
      if (this.thumbnailRequests.size >= MAX_THUMBNAIL_REQUESTS) return;
      const key = mediaVersion(entry);
      if (this.thumbnailRequests.has(key) || this.thumbnails.has(key)) continue;
      const previous = this.thumbnailRetries.get(key);
      if (previous !== undefined && previous.next !== 'immediate') {
        if (selected !== undefined && previous.next === 'checkState') this.scheduleDetailStateCheck(key);
        continue;
      }
      if (generation === undefined) {
        const session = this.controller.snapshot().session;
        if (!this.thumbnailSessionIsCurrent(session)) return;
        generation = session.generation;
      }
      this.loadThumbnail(entry, key, new CancellationToken(generation));
    }
  }

  private async loadThumbnail(entry: MediaEntry, key: string, token: CancellationToken): Promise<void> {
    this.thumbnailRequests.set(key, token);
    const startedAt = Date.now();
    const attempts = (this.thumbnailRetries.get(key)?.attempts ?? 0) + 1;
    const attempt = `id=${entry.fileId} kind=${entry.kind} size=${entry.size ?? 0} retry=${attempts > 1} ` +
      `attempt=${attempts} startedMs=${startedAt - this.openedAt} active=${this.thumbnailRequests.size}`;
    try {
      const result = await this.controller.droneAlbumThumbnail(entry, token);
      if (token.isCancelled() || !this.thumbnailSessionIsCurrent(this.controller.snapshot().session)) return;
      if (result.ok && result.data !== undefined) {
        this.thumbnailRetries.delete(key);
        const thumbnails = new Map(this.thumbnails);
        thumbnails.set(key, result.data);
        this.thumbnails = thumbnails;
        hilog.info(0, 'NeoAlbumPerf', '%{public}s', `event=publish ${attempt} elapsedMs=${Date.now() - startedAt}`);
      } else {
        this.recordThumbnailFailure(key, attempts, result.error?.code ?? 'NO_RESULT', attempt, startedAt);
      }
    } catch (_) {
      if (!token.isCancelled() && this.thumbnailSessionIsCurrent(this.controller.snapshot().session)) {
        this.recordThumbnailFailure(key, attempts, 'EXCEPTION', attempt, startedAt);
      }
    } finally {
      this.thumbnailRequests.delete(key);
      this.loadThumbnails();
    }
  }

  private recordThumbnailFailure(key: string, attempts: number, code: string,
    attempt: string, startedAt: number): void {
    const retry: ThumbnailRetry = { attempts, next: attempts < MAX_THUMBNAIL_ATTEMPTS ? 'immediate' : 'stop' };
    switch (code) {
      case 'ALBUM_CAMERA_BUSY':
      case 'LINK_NOT_FRESH':
      case 'AIRCRAFT_NETWORK_MISSING':
      case 'ALBUM_SESSION_CHANGED':
      case 'ALBUM_ENTRY_MISSING':
        retry.next = 'checkState';
        break;
      case 'ALBUM_CANCELLED':
        retry.next = 'stop';
        break;
    }
    this.thumbnailRetries.set(key, retry);
    hilog.info(0, 'NeoAlbumPerf', '%{public}s', `event=thumb_fail ${attempt} elapsedMs=${Date.now() - startedAt} ` +
      `code=${code} next=${retry.next}`);
  }

  private discardThumbnail(entry: MediaEntry): void {
    const key = mediaVersion(entry);
    if (!this.thumbnails.has(key)) return;
    this.thumbnailRetries.set(key, { attempts: 0, next: 'stop' });
    const thumbnails = new Map(this.thumbnails);
    thumbnails.delete(key);
    this.thumbnails = thumbnails;
    hilog.info(0, 'NeoAlbumPerf', '%{public}s', `event=image_error id=${entry.fileId} atMs=${Date.now() - this.openedAt}`);
  }

  private thumbnailRendered(entry: MediaEntry): void {
    hilog.info(0, 'NeoAlbumPerf', '%{public}s',
      `event=image_ready id=${entry.fileId} kind=${entry.kind} atMs=${Date.now() - this.openedAt}`);
  }

  private openEntry(entry: MediaEntry): void {
    if (!this.listVisible() || !this.entries.some((item: MediaEntry) => mediaVersion(item) === mediaVersion(entry))) return;
    this.selected = entry;
    this.detailThumbnailState = 'available';
    this.stopListRefresh();
    const key = mediaVersion(entry);
    this.cancelThumbnails(key);
    if (this.thumbnailRetries.get(key)?.next === 'checkState') this.thumbnailRetries.delete(key);
    this.detailOpen = true;
    this.loadThumbnails();
  }

  private detailVisibilityChanged(): void {
    if (!this.detailOpen && this.selected !== undefined) this.backToAlbum();
  }

  private backToAlbum(): void {
    this.downloadToken?.cancel();
    this.stopThumbnails();
    this.selected = undefined;
    this.downloaded = undefined;
    this.previewUri = '';
    this.previewError = '';
    this.downloadNote = '';
    this.downloading = false;
    this.cancellingDownload = false;
    this.saving = false;
    this.saved = false;
    this.detailOpen = false;
    this.refresh(false);
  }

  private cancelDownload(): void {
    this.downloadToken?.cancel();
    this.cancellingDownload = true;
  }

  private async download(): Promise<void> {
    const entry = this.selected;
    if (!this.active || !this.detailOpen || entry === undefined || this.downloading) return;
    if (this.downloadToken !== undefined) {
      this.downloadNote = '上一项下载正在结束，请稍后重试';
      return;
    }
    this.stopDetailThumbnailRetry();
    this.cancelThumbnails();
    const pickMode = this.pickMode;
    const token = this.newToken();
    this.downloadToken = token;
    this.downloading = true;
    this.downloadNote = '';
    try {
      const result = await this.controller.downloadDroneAlbumEntry(entry, token);
      if (token.isCancelled() || !this.active || !this.detailOpen || this.pickMode !== pickMode) return;
      if (result.ok && result.data !== undefined) {
        const uri = fileUri.getUriFromPath(result.data.path);
        if (pickMode) {
          this.onPick(uri, entry.kind);
        } else {
          this.previewUri = uri;
          this.downloaded = result.data;
          this.downloadNote = '原片已下载';
        }
      } else this.downloadNote = result.error?.message ?? '下载原片失败，请重试';
    } catch (error) {
      if (!token.isCancelled()) this.downloadNote = error instanceof Error ? error.message : '下载原片失败，请重试';
    } finally {
      this.downloadToken = undefined;
      if (this.active && this.downloading) {
        this.downloading = false;
        this.cancellingDownload = false;
        if (token.isCancelled()) this.downloadNote = '下载已取消';
      }
      if (this.listVisible()) this.refresh(false);
      else this.loadThumbnails();
    }
  }

  private async save(): Promise<void> {
    const media = this.downloaded;
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
    if (media === undefined || this.saving || this.saved) return;
    if (context === undefined) {
      this.downloadNote = '当前页面尚未就绪，请重试';
      return;
    }
    this.saving = true;
    this.downloadNote = '';
    try {
      await this.controller.saveDroneAlbumEntry(context, media);
      if (this.active && this.downloaded?.path === media.path) this.saved = true;
    } catch (error) {
      if (this.active && this.downloaded?.path === media.path) {
        this.downloadNote = error instanceof Error ? error.message : '保存失败，请重试';
      }
    } finally {
      if (this.active && this.downloaded?.path === media.path) this.saving = false;
    }
  }

  @Builder
  thumbnailPlaceholder(entry: MediaEntry) {
    Image(entry.kind === 'photo' ? $r('app.media.voice_input_camera') : $r('app.media.result_play'))
      .width(26).height(26).objectFit(ImageFit.Contain).opacity(0.65).accessibilityLevel('no')
  }

  @Builder
  tile(entry: MediaEntry) {
    Column({ space: 3 }) {
      Stack() {
        if (this.thumbnails.has(mediaVersion(entry))) {
          Image(this.thumbnails.get(mediaVersion(entry)) ?? '').width('100%').height('100%').objectFit(ImageFit.Cover)
            .onComplete(() => this.thumbnailRendered(entry))
            .onError(() => this.discardThumbnail(entry)).accessibilityLevel('no')
        } else {
          this.thumbnailPlaceholder(entry)
        }
      }.width('100%').aspectRatio(1).borderRadius(12).clip(true).backgroundColor('#E8EBF0')
      Text(mediaType(entry)).fontSize(13).fontWeight(FontWeight.Medium).fontColor('#344054')
      Text(mediaDate(entry.timestamp)).fontSize(11).fontColor('#667085').maxLines(1)
    }.width('100%').alignItems(HorizontalAlign.Start)
      .accessibilityText(`${mediaType(entry)}，${mediaDate(entry.timestamp)} ${mediaTime(entry.timestamp)}`)
      .onClick(() => this.openEntry(entry))
  }

  @Builder
  gallery() {
    if (this.loading || this.listError.length > 0 || this.entries.length === 0) {
      Column({ space: 12 }) {
        if (this.loading) LoadingProgress().width(30).height(30).color('#3E7CFC')
        Text(this.loading ? '正在读取无人机相册…' : this.listError || '飞机上还没有照片或视频')
          .fontSize(15).fontColor('#475467').textAlign(TextAlign.Center).width('100%')
      }.width('100%').layoutWeight(1).padding(24).justifyContent(FlexAlign.Center)
    } else {
      Text(`最近 ${this.entries.length} 项`).fontSize(12).fontColor('#667085').width('100%')
        .padding({ left: 16, right: 16, top: 12 })
      Grid() {
        ForEach(this.entries, (entry: MediaEntry) => {
          GridItem() {
            this.tile(entry)
          }
        }, (entry: MediaEntry) => mediaVersion(entry))
      }.columnsTemplate('1fr 1fr 1fr').columnsGap(10).rowsGap(14)
        .width('100%').layoutWeight(1).padding({ top: 12, left: 16, right: 16, bottom: 12 })
    }
  }

  @Builder
  detail(entry: MediaEntry) {
    Scroll() {
      Column({ space: 12 }) {
        Stack() {
          if (this.previewUri.length > 0) {
            if (entry.kind === 'photo') {
              Image(this.previewUri).width('100%').height('100%').objectFit(ImageFit.Contain)
                .onError(() => { this.previewError = '原片已下载，照片预览打开失败'; })
            } else {
              Video({ src: this.previewUri }).width('100%').height('100%').objectFit(ImageFit.Contain)
                .controls(true).autoPlay(false).onError(() => { this.previewError = '原片已下载，视频播放失败'; })
            }
          } else if (this.thumbnails.has(mediaVersion(entry))) {
            Image(this.thumbnails.get(mediaVersion(entry)) ?? '').width('100%').height('100%').objectFit(ImageFit.Contain)
              .onError(() => this.discardThumbnail(entry))
          } else {
            this.thumbnailPlaceholder(entry)
          }
        }.width('100%').aspectRatio(4 / 3).borderRadius(16).clip(true)
          .backgroundColor(this.previewUri.length > 0 ? '#17171C' : '#E8EBF0')
        Column({ space: 5 }) {
          Text(entry.name).fontSize(15).fontWeight(FontWeight.Medium).fontColor('#344054').width('100%')
          Text(`${mediaType(entry)} · ${mediaDate(entry.timestamp)} ${mediaTime(entry.timestamp)}`)
            .fontSize(13).fontColor('#667085')
        }.width('100%').alignItems(HorizontalAlign.Start)
        if (!this.pickMode && this.downloaded !== undefined) {
          if (this.saved) {
            Text('已保存至相册').fontSize(14).fontColor('#48765A')
          } else {
            SaveButton({ text: SaveDescription.SAVE_TO_GALLERY }).enabled(!this.saving)
              .onClick((_event: ClickEvent, result: SaveButtonOnClickResult) => {
                if (result === SaveButtonOnClickResult.SUCCESS) this.save();
                else this.downloadNote = '尚未获得相册保存授权';
              })
          }
        } else if (this.downloading) {
          Row({ space: 10 }) {
            LoadingProgress().width(22).height(22).color('#3E7CFC')
            Text(this.cancellingDownload ? '正在取消下载…' : '正在下载原片…').fontSize(14).fontColor('#475467')
            Button('取消下载', { type: ButtonType.Normal }).height(34).fontSize(13)
              .backgroundColor('#F2F4F7').fontColor('#344054').enabled(!this.cancellingDownload)
              .onClick(() => this.cancelDownload())
          }.width('100%').justifyContent(FlexAlign.Center)
        } else {
          Button(this.pickMode ? '使用此素材' : '下载原片')
            .height(44).backgroundColor('#3E7CFC').onClick(() => this.download())
        }
        if (this.saving || this.downloadNote.length > 0) {
          Text(this.saving ? '正在保存至相册…' : this.downloadNote).fontSize(13).fontColor('#475467')
        }
        if (this.previewError.length > 0) {
          Text(this.previewError).fontSize(13).fontColor('#B42318')
        }
      }.width('100%').constraintSize({ maxWidth: 600 }).padding(16)
    }.width('100%').layoutWeight(1)
  }

  build() {
    Column() {
      Row({ space: 8 }) {
        Button(this.selected === undefined ? '关闭' : '返回', { type: ButtonType.Normal }).height(40)
          .fontSize(14).fontColor('#344054').backgroundColor('#F2F4F7').borderRadius(20)
          .onClick(() => {
            if (this.selected === undefined) this.onClose();
            else this.backToAlbum();
          })
        Column({ space: 3 }) {
          Text('无人机相册').fontSize(20).fontWeight(FontWeight.Bold).fontColor('#202027')
          if (this.aircraftName.length > 0) {
            Text(this.aircraftName).fontSize(12).fontColor('#667085').maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        if (this.selected === undefined) {
          Button('刷新', { type: ButtonType.Normal }).height(40).fontSize(14).fontColor('#3E7CFC')
            .backgroundColor('#EBF2FF').borderRadius(20).enabled(!this.loading).onClick(() => this.refresh())
        }
      }.width('100%').padding({ left: 16, right: 16, top: 10, bottom: 10 })
        .border({ width: { bottom: 1 }, color: '#E4E7EC' })
      if (this.selected !== undefined) this.detail(this.selected)
      else this.gallery()
    }.width('100%').height('100%').backgroundColor('#F8FAFC').hitTestBehavior(HitTestMode.Default)
  }
}
