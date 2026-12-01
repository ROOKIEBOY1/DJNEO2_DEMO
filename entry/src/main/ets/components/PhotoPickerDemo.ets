import { fileIo } from '@kit.CoreFileKit';
import { image } from '@kit.ImageKit';
import { media } from '@kit.MediaKit';
import { photoAccessHelper, PhotoPickerComponent, PickerController, PickerOptions, SelectMode } from '@kit.MediaLibraryKit';
import { MediaKind } from '../core/media/MediaDirectory';
import { DroneAlbum } from './DroneAlbum';

type PickerSource = 'phone' | 'drone';

interface PickerSelection {
  uri: string;
  kind: MediaKind;
}

@Component
export struct PhotoPickerDemo {
  @Prop aircraftName: string = '';
  @Prop @Watch('aircraftSessionChanged') aircraftSessionKey: string = '';
  @Link droneDetailOpen: boolean;
  onClose: () => void = (): void => {};
  @State private source: PickerSource = 'phone';
  @State private selection: PickerSelection | undefined = undefined;
  @State private previewError: string = '';
  @State private phoneError: string = '';
  @State private phoneBusy: boolean = false;
  @State private pendingPhoneUri: string = '';
  @State private pickerController: PickerController = new PickerController();
  private readonly pickerOptions: PickerOptions = {
    MIMEType: photoAccessHelper.PhotoViewMIMETypes.IMAGE_VIDEO_TYPE,
    maxSelectNumber: 1,
    selectMode: SelectMode.SINGLE_SELECT,
    isPhotoTakingSupported: false,
    isPreviewForSingleSelectionSupported: false
  };
  private active: boolean = false;
  private phoneRequest: number = 0;
  private phoneVideo?: fileIo.File;

  aboutToAppear(): void {
    this.active = true;
  }

  aboutToDisappear(): void {
    this.active = false;
    this.releasePhoneVideo();
  }

  private aircraftSessionChanged(): void {
    if (this.source === 'drone') this.switchSource('phone');
  }

  private switchSource(source: PickerSource): void {
    if (this.source === source) return;
    this.source = source;
    this.resetSelection();
  }

  private resetSelection(): void {
    this.phoneRequest++;
    this.phoneBusy = false;
    this.pendingPhoneUri = '';
    this.phoneError = '';
    this.previewError = '';
    this.selection = undefined;
    this.droneDetailOpen = false;
    this.releasePhoneVideo();
    if (this.source === 'phone') this.pickerController = new PickerController();
  }

  private releasePhoneVideo(): void {
    const file = this.phoneVideo;
    this.phoneVideo = undefined;
    if (file !== undefined) fileIo.closeSync(file);
  }

  private isPhoneRequestCurrent(request: number): boolean {
    return this.active && this.source === 'phone' && this.phoneRequest === request;
  }

  private selectPhoneUri(uri: string): void {
    if (!this.active || this.source !== 'phone' || this.selection !== undefined || uri.length === 0) return;
    this.updatePendingPhoneUri(uri);
  }

  private deselectPhoneUri(uri: string): void {
    if (this.pendingPhoneUri === uri) this.updatePendingPhoneUri('');
  }

  private updatePendingPhoneUri(uri: string): void {
    this.phoneRequest++;
    this.pendingPhoneUri = uri;
    this.phoneBusy = false;
    this.phoneError = '';
  }

  private async openSystemPicker(): Promise<void> {
    if (!this.active || this.source !== 'phone' || this.phoneBusy || this.selection !== undefined) return;
    const request = ++this.phoneRequest;
    this.phoneBusy = true;
    this.phoneError = '';
    try {
      const result = await new photoAccessHelper.PhotoViewPicker().select({
        MIMEType: photoAccessHelper.PhotoViewMIMETypes.IMAGE_VIDEO_TYPE,
        maxSelectNumber: 1
      });
      if (this.isPhoneRequestCurrent(request)) this.selectPhoneUri(result.photoUris[0] ?? '');
    } catch (_) {
      if (this.isPhoneRequestCurrent(request)) this.phoneError = '无法打开系统选择器，请重试';
    } finally {
      if (this.isPhoneRequestCurrent(request)) this.phoneBusy = false;
    }
  }

  private async phoneMediaKind(fd: number): Promise<MediaKind> {
    let source: image.ImageSource | undefined;
    try {
      source = image.createImageSource(fd);
      await source.getImageInfo();
      return 'photo';
    } catch (_) {
      // The same selected file may be a video.
    } finally {
      await source?.release();
    }
    const extractor = await media.createAVMetadataExtractor();
    try {
      extractor.fdSrc = { fd: fd };
      const metadata = await extractor.fetchMetadata();
      if (metadata.hasVideo === 'yes') return 'video';
      throw new Error('Unsupported phone album media type');
    } finally {
      await extractor.release();
    }
  }

  private async pickFromPhone(): Promise<void> {
    const uri = this.pendingPhoneUri;
    if (!this.active || this.source !== 'phone' || this.phoneBusy || uri.length === 0) return;
    const request = ++this.phoneRequest;
    this.phoneBusy = true;
    this.phoneError = '';
    let file: fileIo.File | undefined;
    try {
      file = await fileIo.open(uri, fileIo.OpenMode.READ_ONLY);
      if (!this.isPhoneRequestCurrent(request)) return;
      const kind = await this.phoneMediaKind(file.fd);
      if (!this.isPhoneRequestCurrent(request)) return;
      const previewUri = kind === 'video' ? `fd://${file.fd}` : uri;
      if (kind === 'video') {
        this.phoneVideo = file;
        file = undefined;
      }
      this.pendingPhoneUri = '';
      this.selection = { uri: previewUri, kind: kind };
    } catch (_) {
      if (this.isPhoneRequestCurrent(request)) this.phoneError = '无法读取所选媒体，请重新选择';
    } finally {
      if (this.isPhoneRequestCurrent(request)) this.phoneBusy = false;
      if (file !== undefined) fileIo.closeSync(file);
    }
  }

  private acceptDroneSelection(uri: string, kind: MediaKind): void {
    if (!this.active || this.source !== 'drone' || this.selection !== undefined || uri.length === 0) return;
    this.droneDetailOpen = false;
    this.selection = { uri: uri, kind: kind };
  }

  @Builder
  sourceTab(label: string, source: PickerSource) {
    Button(label, { type: ButtonType.Normal })
      .layoutWeight(1).height(42).borderRadius(12).fontSize(15).fontWeight(FontWeight.Medium)
      .backgroundColor(this.source === source ? '#E1EBFF' : '#F2F4F7')
      .fontColor(this.source === source ? '#174BB0' : '#475467')
      .accessibilityDescription(this.source === source ? '当前相册' : '')
      .onClick(() => this.switchSource(source))
  }

  @Builder
  phoneAlbum() {
    Column({ space: 8 }) {
      PhotoPickerComponent({
        pickerOptions: this.pickerOptions,
        pickerController: this.pickerController,
        onSelect: (uri: string) => this.selectPhoneUri(uri),
        onDeselect: (uri: string) => this.deselectPhoneUri(uri)
      }).width('100%').layoutWeight(1)
      if (this.phoneBusy || this.phoneError.length > 0) {
        Text(this.phoneBusy ? '正在读取所选媒体…' : this.phoneError).fontSize(14).width('100%')
          .textAlign(TextAlign.Center).padding({ left: 16, right: 16 })
          .fontColor(this.phoneBusy ? '#475467' : '#B42318')
      }
      Row({ space: 10 }) {
        Button('打开系统选择器', { type: ButtonType.Normal }).height(42).borderRadius(12)
          .fontColor('#174BB0').backgroundColor('#EBF2FF').fontSize(14)
          .enabled(!this.phoneBusy).onClick(() => { this.openSystemPicker(); })
        if (this.pendingPhoneUri.length > 0) {
          Button('使用此素材', { type: ButtonType.Normal }).height(42).borderRadius(12)
            .fontColor(Color.White).backgroundColor('#1F54BA').fontSize(14)
            .enabled(!this.phoneBusy).onClick(() => { this.pickFromPhone(); })
        }
      }.width('100%').justifyContent(FlexAlign.Center).padding({ left: 16, right: 16 })
    }.width('100%').layoutWeight(1).padding({ bottom: 16 })
  }

  @Builder
  preview(item: PickerSelection) {
    Column({ space: 12 }) {
      Text(item.kind === 'photo' ? '已选择照片' : '已选择视频')
        .width('100%').fontSize(16).fontWeight(FontWeight.Medium).fontColor('#344054')
      Stack() {
        if (item.kind === 'photo') {
          Image(item.uri).width('100%').height('100%').objectFit(ImageFit.Contain)
            .accessibilityText('已选照片预览')
            .onError(() => { this.previewError = '照片预览打开失败，请重新选择'; })
        } else {
          Video({ src: item.uri }).width('100%').height('100%').objectFit(ImageFit.Contain)
            .controls(true).autoPlay(false)
            .onError(() => { this.previewError = '视频播放失败，请重新选择'; })
        }
      }.width('100%').layoutWeight(1).borderRadius(16).clip(true).backgroundColor('#17171C')
      if (this.previewError.length > 0) {
        Text(this.previewError).width('100%').fontSize(14).fontColor('#B42318')
      }
      Row({ space: 10 }) {
        Button('重新选择', { type: ButtonType.Normal }).layoutWeight(1).height(46).borderRadius(12)
          .fontColor('#344054').backgroundColor('#EAECF0').onClick(() => this.resetSelection())
        Button('完成', { type: ButtonType.Normal }).layoutWeight(1).height(46).borderRadius(12)
          .backgroundColor('#1F54BA').fontColor(Color.White).onClick(() => this.onClose())
      }.width('100%')
    }.width('100%').layoutWeight(1).padding({ top: 4, left: 16, right: 16, bottom: 16 })
  }

  build() {
    Column() {
      Row({ space: 12 }) {
        Button('关闭', { type: ButtonType.Normal }).height(40).borderRadius(20).fontSize(14)
          .fontColor('#344054').backgroundColor('#F2F4F7').onClick(() => this.onClose())
        Text('PhotoPicker 示例').fontSize(20).fontWeight(FontWeight.Bold).fontColor('#202027')
      }.width('100%').padding({ left: 16, right: 16, top: 10, bottom: 10 })
        .border({ width: { bottom: 1 }, color: '#E4E7EC' })
      Row({ space: 8 }) {
        this.sourceTab('手机相册', 'phone')
        this.sourceTab('无人机相册', 'drone')
      }.width('100%').padding({ left: 16, right: 16, top: 10, bottom: 10 })
      if (this.selection !== undefined) {
        this.preview(this.selection)
      } else if (this.source === 'phone') {
        this.phoneAlbum()
      } else {
        Column() {
          DroneAlbum({
            aircraftName: this.aircraftName,
            detailOpen: $droneDetailOpen,
            pickMode: true,
            onClose: () => this.switchSource('phone'),
            onPick: (uri: string, kind: MediaKind) => this.acceptDroneSelection(uri, kind)
          })
        }.width('100%').layoutWeight(1)
      }
    }.width('100%').height('100%').backgroundColor('#F8FAFC').hitTestBehavior(HitTestMode.Default)
  }
}
