import { CancellationToken, ErrorLayer, failure, OperationResult, success } from '../domain/OperationResult';
import { DroneSession } from '../domain/DroneSession';
import { DirectoryStream, makeDirectoryRequest, MediaEntry, MediaKind } from './MediaDirectory';
import { MediaDownloader, MediaDownloadResult, PARTIAL_THUMBNAIL_ERROR } from './MediaDownloader';

export class MediaRepository {
  private readonly session: DroneSession;
  private fileSession: number = 1;
  private busy: boolean = false;
  private directoryToken?: CancellationToken;
  private albumDirectoryRead: boolean = false;
  private cachedEntries: MediaEntry[] = [];
  private readonly downloader: MediaDownloader = new MediaDownloader();

  constructor(session: DroneSession) {
    this.session = session;
  }

  entries(): MediaEntry[] {
    return this.cachedEntries.slice();
  }

  async listMedia(token?: CancellationToken, timeoutMs: number = 6000,
    albumRead: boolean = false): Promise<OperationResult<MediaEntry[]>> {
    if (timeoutMs <= 0 || timeoutMs > 10000) {
      return failure(ErrorLayer.COMMAND, 'MEDIA_TIMEOUT_INVALID', 'Media timeout is outside bounds', false);
    }
    if (this.albumDirectoryRead && !albumRead && !token?.isCancelled()) this.directoryToken?.cancel();
    // A cancelled album read still owns the handler until its native acknowledgement settles.
    const releaseDeadline = Date.now() + Math.min(timeoutMs, 2500);
    while (this.busy && this.directoryToken?.isCancelled() && !token?.isCancelled() && Date.now() < releaseDeadline) {
      await delay(50);
    }
    if (token?.isCancelled()) {
      return failure(ErrorLayer.TASK, 'MEDIA_CANCELLED', 'Media request was cancelled before send');
    }
    if (this.busy) {
      return failure(ErrorLayer.TASK, 'MEDIA_BUSY', 'Another media directory request is active');
    }
    this.busy = true;
    this.directoryToken = token;
    this.albumDirectoryRead = albumRead;
    let listening = false;
    try {
      if (!this.session.isReliableLinkFresh() && !(await this.session.refreshReliableLink())) {
        return failure(ErrorLayer.NETWORK, 'LINK_NOT_FRESH', 'Media directory requires a fresh verified link');
      }
      if (token?.isCancelled()) {
        return failure(ErrorLayer.TASK, 'MEDIA_CANCELLED', 'Media request was cancelled before send');
      }
      this.fileSession = this.fileSession % 0xffff + 1;
      const stream = new DirectoryStream(this.session.sessionId(), this.fileSession,
        this.session.nextChannel3Sequence());
      this.session.setChannel3Handler((packet: Uint8Array) => stream.feed(packet));
      listening = true;
      const reply = await this.session.requestNative(1, 0, 0x26, makeDirectoryRequest(this.fileSession),
        Math.min(2000, timeoutMs), token);
      if (token?.isCancelled()) {
        return failure(ErrorLayer.TASK, 'MEDIA_CANCELLED', 'Media request was cancelled');
      }
      if (reply !== undefined && !(reply.length === 1 && reply[0] === 0)) {
        return failure(ErrorLayer.COMMAND, 'MEDIA_DIRECTORY_REJECTED', 'Aircraft rejected the directory request');
      }
      const deadline = Date.now() + timeoutMs;
      while (!stream.isDone() && Date.now() < deadline) {
        if (token?.isCancelled()) {
          return failure(ErrorLayer.TASK, 'MEDIA_CANCELLED', 'Media request was cancelled');
        }
        await delay(50);
      }
      if (!stream.isDone()) {
        return failure(ErrorLayer.TRANSPORT, 'MEDIA_DIRECTORY_INCOMPLETE',
          'Media directory data was not completely received');
      }
      if (stream.error().length > 0) {
        return failure(ErrorLayer.TRANSPORT, 'MEDIA_DIRECTORY_INVALID', stream.error());
      }
      this.cachedEntries = stream.entries();
      return success(this.cachedEntries.slice());
    } catch (error) {
      return failure(ErrorLayer.TASK, 'MEDIA_DIRECTORY_FAILED', errorMessage(error));
    } finally {
      if (listening) this.session.setChannel3Handler(undefined);
      this.directoryToken = undefined;
      this.albumDirectoryRead = false;
      this.busy = false;
    }
  }

  latest(kind: MediaKind): MediaEntry | undefined {
    return this.cachedEntries.find((entry: MediaEntry) => entry.kind === kind);
  }

  async downloadLatest(kind: MediaKind, outputDirectory: string,
    token?: CancellationToken): Promise<OperationResult<MediaDownloadResult>> {
    const listed = await this.listMedia(token);
    if (!listed.ok || listed.data === undefined) {
      return failure(ErrorLayer.TASK, 'MEDIA_LIST_REQUIRED',
        listed.error?.message ?? 'Could not refresh the media directory');
    }
    const entry = listed.data.find((candidate: MediaEntry) => candidate.kind === kind);
    if (entry === undefined) {
      return failure(ErrorLayer.TASK, 'MEDIA_NOT_FOUND', 'No matching original exists in the aircraft directory');
    }
    return this.downloadEntry(entry, outputDirectory, token);
  }

  async downloadEntry(entry: MediaEntry, outputDirectory: string,
    token?: CancellationToken): Promise<OperationResult<MediaDownloadResult>> {
    if (token?.isCancelled() || !this.session.isReliableLinkFresh()) {
      return failure(ErrorLayer.NETWORK, 'LINK_NOT_FRESH', '下载需要当前飞机的有效连接');
    }
    const selection = this.session.networkSelection();
    if (selection === undefined) {
      return failure(ErrorLayer.NETWORK, 'AIRCRAFT_NETWORK_MISSING', 'Aircraft Wi-Fi selection is unavailable');
    }
    try {
      return success(await this.downloader.download(entry, outputDirectory, selection, token));
    } catch (error) {
      return failure(ErrorLayer.TASK, 'MEDIA_DOWNLOAD_FAILED', errorMessage(error));
    }
  }

  async thumbnailEntry(entry: MediaEntry, token: CancellationToken): Promise<OperationResult<Uint8Array>> {
    if (token.isCancelled() || !this.session.isReliableLinkFresh()) {
      return failure(ErrorLayer.NETWORK, 'LINK_NOT_FRESH', '预览需要当前飞机的有效连接');
    }
    const selection = this.session.networkSelection();
    if (selection === undefined) {
      return failure(ErrorLayer.NETWORK, 'AIRCRAFT_NETWORK_MISSING', '无人机 Wi-Fi 连接不可用');
    }
    try {
      const thumbnail = await this.downloader.thumbnail(entry, selection, token);
      if (thumbnail !== undefined) return success(thumbnail);
      return failure(ErrorLayer.TASK, 'ALBUM_THUMBNAIL_UNAVAILABLE', '这项素材暂无可用缩略图');
    } catch (error) {
      if (error instanceof Error && error.name === PARTIAL_THUMBNAIL_ERROR) {
        return failure(ErrorLayer.TRANSPORT, PARTIAL_THUMBNAIL_ERROR, '缩略图传输中途断开');
      }
      return failure(ErrorLayer.TASK, 'ALBUM_THUMBNAIL_FAILED', errorMessage(error));
    }
  }
}

function delay(milliseconds: number): Promise<void> {
  return new Promise<void>((resolve: () => void) => setTimeout(resolve, milliseconds));
}

function errorMessage(error: Object): string {
  return error instanceof Error ? error.message : String(error);
}
