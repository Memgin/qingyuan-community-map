/**
 * AI 向导页：结合鸿蒙课程第 8～14 周，完整支持「文字输入 + 语音输入 + 图片输入（相机拍照/相册选图）」三模交互！
 *
 * 1. 文字输入（第 8～12 周）：多行文本输入、实时字数统计、一键清空、季节主题与快捷示例词；
 * 2. 语音输入（第 13 周）：动态申请 MICROPHONE 权限 + Core Speech Kit 一句话识别，结果追加不覆盖，带 25 秒防锁死看门狗；
 * 3. 图片输入（第 14 周）：动态申请 CAMERA 权限 + XComponent 实时预览抓帧（PixelMap → JPEG 90 → Base64 Data URL）
 *    + PhotoViewPicker 系统相册选图 + CoreVisionKit 端侧图片文字提取，支持有图无字直接推荐与带图联动；
 * 4. 路线联动：命中点位自动生成顺路清单，支持上下调序、移除点位并同步在首页大地图绘制路线。
 */
import { common } from '@kit.AbilityKit';
import {
  MAP_CENTER_LAT,
  MAP_CENTER_LNG,
  SEASON_THEMES,
  SeasonTheme,
  categoryColor,
  categoryIcon,
  categoryLabel,
  currentSeasonTheme
} from '../common/constants/AppConstants';
import { toast } from '../common/utils/CommonUtil';
import { describeError } from '../common/utils/HttpUtil';
import { openSpotDetail } from '../common/utils/NavUtil';
import { PreferenceUtil } from '../common/utils/PreferenceUtil';
import { Session } from '../common/utils/Session';
import { GlassTheme } from '../common/theme/GlassTheme';
import { GeoPoint, RecommendResult, Spot } from '../model/SpotModels';
import { CommunityApi } from '../service/CommunityApi';
import { orderRouteSpots } from '../service/RouteService';
import { SpeechHelper, mergePromptText, requestMicPermission } from '../service/SpeechService';
import {
  CameraInputHelper,
  VisionPhotoResult,
  formatBytes,
  pickPhotoFromGallery,
  requestCameraPermission
} from '../service/VisionInputService';

const VOICE_IDLE_COLOR: string = '#3D7A66';
const VOICE_RECORDING_COLOR: string = '#D9534F';
const CAMERA_IDLE_COLOR: string = '#3E72A8';
const CAMERA_ACTIVE_COLOR: string = '#6E8296';
const GALLERY_BTN_COLOR: string = '#7A639E';
const CAMERA_PREVIEW_HEIGHT: number = 176;

@Component
export struct GuideTab {
  @Prop @Watch('onActiveChanged') active: boolean = false;

  @State prompt: string = '';
  @State asking: boolean = false;
  @State recommendation: string = '';
  @State model: string = '';
  @State matched: Spot[] = [];
  @State errorText: string = '';

  // 第 13 周：语音输入状态机
  @State isListening: boolean = false;
  @State voiceBusy: boolean = false;
  @State voiceMessage: string = '';
  @State voiceStatus: string = '';

  // 第 14 周：相机拍照与相册选图状态机
  @State cameraOn: boolean = false;
  @State cameraReady: boolean = false;
  @State cameraBusy: boolean = false;
  @State captureBusy: boolean = false;
  @State cameraStatus: string = '';
  @State photoDataUrl: string = '';
  @State photoInfo: string = '';
  @State photoOcrText: string = '';
  /** 最近一次推荐所附带的图片，展示在推荐结果卡片内 */
  @State answeredPhotoUrl: string = '';

  private basePrompt: string = '';
  private speech: SpeechHelper = new SpeechHelper();
  private cameraHelper: CameraInputHelper = new CameraInputHelper();
  private xController: XComponentController = new XComponentController();

  private examples: string[] = [
    '周末带孩子去哪玩',
    '想找一个安静的徒步地方',
    '附近有什么好吃的小店',
    '坐城际前想在附近转转'
  ];

  private seasonNow: SeasonTheme | null = currentSeasonTheme();

  aboutToAppear(): void {
    this.restoreSaved();
  }

  aboutToDisappear(): void {
    this.isListening = false;
    this.speech.release();
    this.cameraOn = false;
    this.cameraReady = false;
    this.cameraHelper.release();
  }

  /** 切走 Tab 时自动停止录音与相机预览，释放麦克风和摄像头硬件 */
  onActiveChanged(): void {
    if (!this.active) {
      if (this.isListening) {
        this.stopVoice();
      }
      if (this.cameraOn) {
        this.closeCamera();
      }
    }
  }

  private async restoreSaved(): Promise<void> {
    const savedRec: string = PreferenceUtil.getString('guide_last_rec', '');
    if (savedRec.length === 0) {
      return;
    }
    this.prompt = PreferenceUtil.getString('guide_last_prompt', '');
    this.recommendation = savedRec;
    this.model = PreferenceUtil.getString('guide_last_model', '');
    const rawIds: string = PreferenceUtil.getString('route_draft_ids', '');
    if (rawIds.length > 0) {
      const ids: number[] = rawIds.split(',').map((s: string) => Number(s)).filter((n: number) => !Number.isNaN(n) && n > 0);
      if (ids.length > 0) {
        try {
          const all: Spot[] = await CommunityApi.mapSpots();
          const ordered: Spot[] = [];
          for (let i = 0; i < ids.length; i++) {
            const hit: Spot | undefined = all.find((item: Spot) => item.id === ids[i]);
            if (hit !== undefined) {
              ordered.push(hit);
            }
          }
          this.matched = ordered;
          if (ordered.length >= 2) {
            AppStorage.setOrCreate('routeSpotIds', ordered.map((item: Spot) => item.id).join(','));
          }
        } catch {
          // 离线时不阻塞文字恢复
        }
      }
    }
  }

  private saveRouteDraft(spots: Spot[]): void {
    const ids: string = spots.map((item: Spot) => item.id).join(',');
    PreferenceUtil.putString('route_draft_ids', ids);
    if (spots.length >= 2) {
      AppStorage.setOrCreate('routeSpotIds', ids);
    } else {
      AppStorage.setOrCreate('routeSpotIds', '');
    }
  }

  private moveStop(index: number, delta: number): void {
    const target: number = index + delta;
    if (target < 0 || target >= this.matched.length) {
      return;
    }
    const next: Spot[] = this.matched.slice();
    const tmp: Spot = next[index];
    next[index] = next[target];
    next[target] = tmp;
    this.matched = next;
    this.saveRouteDraft(next);
  }

  private removeStop(index: number): void {
    const next: Spot[] = this.matched.slice();
    next.splice(index, 1);
    this.matched = next;
    this.saveRouteDraft(next);
  }

  private clearSaved(): void {
    this.recommendation = '';
    this.model = '';
    this.matched = [];
    this.answeredPhotoUrl = '';
    PreferenceUtil.putString('guide_last_rec', '');
    PreferenceUtil.putString('guide_last_prompt', '');
    PreferenceUtil.putString('guide_last_model', '');
    PreferenceUtil.putString('route_draft_ids', '');
    AppStorage.setOrCreate('routeSpotIds', '');
  }

  /* ---------------- 第 13 周：语音输入链路 ---------------- */

  private async toggleVoiceInput(): Promise<void> {
    if (this.asking || this.voiceBusy) {
      return;
    }
    if (this.isListening) {
      this.stopVoice();
      return;
    }
    this.voiceBusy = true;
    this.voiceMessage = '';
    this.voiceStatus = '';
    try {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      let granted: boolean = false;
      try {
        granted = await requestMicPermission(context);
      } catch {
        this.voiceMessage = '麦克风权限申请失败，可继续使用文字或图片输入。';
        return;
      }
      if (!granted) {
        this.voiceMessage = '未获得麦克风权限，可继续使用文字或图片输入。';
        return;
      }
      this.basePrompt = this.prompt;
      try {
        await this.speech.start(
          (text: string) => {
            const merged: string = mergePromptText(this.basePrompt, text);
            this.prompt = merged.length > 200 ? merged.substring(0, 200) : merged;
            this.voiceMessage = '';
          },
          () => {
            this.isListening = false;
            this.voiceMessage = this.prompt.trim() === ''
              ? '未识别到语音内容，可再说一次或使用文字/图片输入。'
              : '语音输入完成，可继续编辑文字或点击「开始推荐」。';
          },
          (message: string) => {
            this.isListening = false;
            this.voiceMessage = message;
          },
          (stage: string) => {
            this.voiceStatus = stage;
          }
        );
      } catch (err) {
        this.isListening = false;
        const reason: string = (err as Error).message || '';
        this.voiceMessage = reason !== ''
          ? `语音引擎暂不可用（${reason}），请使用文字或图片输入。`
          : '当前设备不支持离线语音引擎（需真机运行），请使用文字或图片输入。';
        return;
      }
      this.isListening = this.speech.isListening();
      if (this.isListening) {
        this.voiceMessage = '正在录音，说完点击「停止录音」（识别文本将自动追加到输入框）。';
      }
    } finally {
      this.voiceBusy = false;
    }
  }

  private stopVoice(): void {
    this.voiceBusy = true;
    try {
      this.speech.stop();
    } finally {
      this.isListening = false;
      this.voiceBusy = false;
      this.voiceMessage = '正在整理刚才说的话…';
    }
  }

  /* ---------------- 第 14 周：相机拍照与相册图片输入链路 ---------------- */

  private async closeCamera(): Promise<void> {
    await this.cameraHelper.release();
    this.cameraOn = false;
    this.cameraReady = false;
    this.cameraStatus = '';
  }

  private async toggleCamera(): Promise<void> {
    if (this.cameraBusy || this.asking || this.captureBusy) {
      return;
    }
    this.cameraBusy = true;
    this.errorText = '';
    try {
      if (this.cameraOn) {
        await this.closeCamera();
        return;
      }
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      let granted: boolean = false;
      try {
        granted = await requestCameraPermission(context);
      } catch {
        this.cameraStatus = '相机权限申请失败，可改用「相册选图」。';
        return;
      }
      if (!granted) {
        this.cameraStatus = '未获得相机权限，可改用「相册选图」上传照片。';
        return;
      }
      this.photoDataUrl = '';
      this.photoInfo = '';
      this.photoOcrText = '';
      this.cameraReady = false;
      this.cameraStatus = '正在启动相机预览…';
      this.cameraOn = true;
    } finally {
      this.cameraBusy = false;
    }
  }

  private async startCameraPreview(): Promise<void> {
    try {
      const surfaceId: string = this.xController.getXComponentSurfaceId();
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      await this.cameraHelper.open(context, surfaceId);
      this.cameraReady = true;
      this.cameraStatus = '相机预览已就绪，对准路牌、店招或风景点击「拍照抓帧」。';
    } catch (err) {
      this.cameraReady = false;
      this.cameraStatus = (err as Error).message || '相机启动失败，请改用「相册选图」。';
      await this.cameraHelper.release();
      this.cameraOn = false;
    }
  }

  private async flipCamera(): Promise<void> {
    if (this.cameraBusy || !this.cameraOn || this.captureBusy) {
      return;
    }
    this.cameraBusy = true;
    try {
      await this.cameraHelper.release();
      this.cameraReady = false;
      this.cameraHelper.toggleFacing();
      await this.startCameraPreview();
    } finally {
      this.cameraBusy = false;
    }
  }

  private async takePhoto(): Promise<void> {
    if (this.captureBusy || !this.cameraReady || this.asking) {
      return;
    }
    this.captureBusy = true;
    try {
      const shot: VisionPhotoResult = await this.cameraHelper.capture();
      await this.closeCamera();
      this.applyPickedPhoto(shot);
    } catch (err) {
      this.cameraStatus = (err as Error).message || '拍照失败，请重试。';
    } finally {
      this.captureBusy = false;
    }
  }

  private async chooseFromGallery(): Promise<void> {
    if (this.asking || this.captureBusy) {
      return;
    }
    try {
      const picked: VisionPhotoResult | null = await pickPhotoFromGallery();
      if (picked === null) {
        return;
      }
      if (this.cameraOn) {
        await this.closeCamera();
      }
      this.applyPickedPhoto(picked);
    } catch (err) {
      toast(this.getUIContext(), (err as Error).message || '选择图片失败');
    }
  }

  private applyPickedPhoto(photo: VisionPhotoResult): void {
    this.photoDataUrl = photo.dataUrl;
    const dimText: string = photo.width > 0 ? `${photo.width}×${photo.height} · ` : '';
    const b64Size: string = formatBytes(Math.ceil(photo.bytes * 4 / 3));
    this.photoInfo = `${photo.label} · ${dimText}JPEG ${formatBytes(photo.bytes)}（Base64 ${b64Size}）`;
    this.photoOcrText = photo.ocrText;
    this.cameraStatus = photo.ocrText.length > 0
      ? `已提取图中文字线索：「${photo.ocrText}」，可直接点开始推荐！`
      : '图片已就绪（即使不打字，也可直接点击「开始推荐」按图片场景提问）。';
  }

  private clearPhoto(): void {
    this.photoDataUrl = '';
    this.photoInfo = '';
    this.photoOcrText = '';
    this.cameraStatus = '';
  }

  /* ---------------- 综合提交推荐（融合文字 / 语音 / 图片线索） ---------------- */

  private buildEffectiveQuestion(rawText: string): string {
    const typed: string = rawText.trim();
    if (this.photoDataUrl.length > 0) {
      if (typed.length >= 2 && this.photoOcrText.length > 0) {
        const combined: string = `${typed}（附图片识别线索：${this.photoOcrText}）`;
        return combined.length > 200 ? combined.substring(0, 200) : combined;
      }
      if (typed.length >= 2) {
        const combined: string = `${typed}（结合我上传的实拍图片推荐适合打卡的周边地点）`;
        return combined.length > 200 ? combined.substring(0, 200) : combined;
      }
      if (this.photoOcrText.length > 0) {
        const combined: string = `我拍了一张包含「${this.photoOcrText}」的照片，请推荐相关的清远好去处与顺路行程`;
        return combined.length > 200 ? combined.substring(0, 200) : combined;
      }
      return '我上传了一张清远出游参考照片，请推荐适合拍照打卡的景点与顺路美食路线';
    }
    return typed;
  }

  private async ask(text: string): Promise<void> {
    if (this.isListening) {
      this.voiceMessage = '正在录音，请先点击「停止录音」再开始推荐。';
      toast(this.getUIContext(), '请先停止录音再提交');
      return;
    }
    if (this.cameraOn) {
      this.cameraStatus = '相机预览开启中，请先点「拍照抓帧」或关闭相机再提交。';
      toast(this.getUIContext(), '请先完成拍照或关闭相机');
      return;
    }
    const question: string = this.buildEffectiveQuestion(text);
    if (question.length < 2) {
      toast(this.getUIContext(), '请输入文字、语音提问，或上传一张图片后再开始推荐');
      return;
    }
    if (!Session.isLoggedIn()) {
      this.errorText = '请先登录后再使用 AI 推荐';
      toast(this.getUIContext(), '请先登录后再使用 AI 推荐');
      return;
    }
    this.asking = true;
    this.errorText = '';
    this.voiceMessage = '';
    this.voiceStatus = '';
    this.recommendation = '';
    this.matched = [];
    const submittedPhoto: string = this.photoDataUrl;
    try {
      const center: GeoPoint = { lat: MAP_CENTER_LAT, lng: MAP_CENTER_LNG };
      const result: RecommendResult = await CommunityApi.recommend(question, center);
      this.recommendation = result.recommendation;
      this.model = result.model;
      this.answeredPhotoUrl = submittedPhoto;
      if (result.spotIds.length > 0) {
        const all: Spot[] = await CommunityApi.mapSpots();
        const ids: number[] = result.spotIds;
        const picked: Spot[] = all.filter((item: Spot) => ids.indexOf(item.id) >= 0);
        this.matched = orderRouteSpots(picked);
        this.saveRouteDraft(this.matched);
      } else {
        this.saveRouteDraft([]);
      }
      PreferenceUtil.putString('guide_last_prompt', question);
      PreferenceUtil.putString('guide_last_rec', this.recommendation);
      PreferenceUtil.putString('guide_last_model', this.model);
    } catch (err) {
      this.errorText = describeError(err);
    }
    this.asking = false;
  }

  private openDetail(spot: Spot): void {
    openSpotDetail(this.getUIContext(), spot);
  }

  build() {
    Scroll() {
      Column({ space: 14 }) {
        // ---------------- 标题 ----------------
        Column({ space: 6 }) {
          Text('AI GUIDE · TEXT · VOICE · VISION')
            .fontSize(11)
            .fontWeight(FontWeight.Medium)
            .fontColor('#2F6D5A')
            .letterSpacing(1.5)
          Text('不知道去哪？问问清远。')
            .fontSize(22)
            .fontWeight(FontWeight.Bold)
            .fontColor('#162925')
          Text('支持文字、语音提问与拍照/选图三模输入：AI 从已上线的真实点位中整理攻略并联动地图画线。')
            .fontSize(13)
            .fontColor('#53665F')
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)

        // ---------------- 文字 + 语音 + 图片 三模原生毛玻璃输入卡 ----------------
        Column({ space: 10 }) {
          Row({ space: 8 }) {
            Text(this.isListening
              ? '● 正在语音采集…'
              : (this.cameraOn ? '📷 相机取景中…' : '文字 · 语音 · 图片 三模输入'))
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.isListening ? VOICE_RECORDING_COLOR : '#1E5B47')
              .padding({ left: 8, right: 8, top: 3, bottom: 3 })
              .backgroundColor(this.isListening ? '#26D9534F' : '#2438B88E')
              .borderRadius(8)

            Blank()

            Text(`${this.prompt.length}/200`)
              .fontSize(11)
              .fontColor('#5E7069')

            if ((this.prompt.length > 0 || this.photoDataUrl.length > 0) && !this.asking && !this.isListening) {
              Text('清空')
                .fontSize(12)
                .fontColor('#B33A3A')
                .padding({ left: 4, right: 2 })
                .onClick(() => {
                  this.prompt = '';
                  this.voiceMessage = '';
                  this.voiceStatus = '';
                  this.clearPhoto();
                })
            }
          }
          .width('100%')

          TextArea({
            text: this.prompt,
            placeholder: '输入文字、点「语音输入」开口说，或「拍照 / 选图」拍下路牌店招与风景提问…'
          })
            .width('100%')
            .height(88)
            .fontSize(14)
            .maxLength(200)
            .enabled(!this.asking)
            .backgroundColor(GlassTheme.SURFACE_SOFT)
            .backgroundEffect(GlassTheme.SOFT_EFFECT)
            .borderRadius(12)
            .border({ width: 1.2, color: this.isListening ? VOICE_RECORDING_COLOR : GlassTheme.BORDER })
            .onChange((value: string) => {
              this.prompt = value;
            })

          // 三模多媒体输入工具栏（第 13 周语音 + 第 14 周相机拍照 + 相册选图）
          Row({ space: 8 }) {
            Button(this.isListening ? '■ 停止录音' : '🎤 语音输入')
              .layoutWeight(1)
              .height(38)
              .fontSize(13)
              .fontColor('#FFFFFF')
              .backgroundColor(this.isListening ? VOICE_RECORDING_COLOR : VOICE_IDLE_COLOR)
              .enabled(!this.asking && !this.voiceBusy && !this.cameraOn)
              .onClick(() => {
                this.toggleVoiceInput();
              })

            Button(this.cameraOn ? '✕ 关相机' : '📷 拍照输入')
              .layoutWeight(1)
              .height(38)
              .fontSize(13)
              .fontColor('#FFFFFF')
              .backgroundColor(this.cameraOn ? CAMERA_ACTIVE_COLOR : CAMERA_IDLE_COLOR)
              .enabled(!this.asking && !this.cameraBusy && !this.captureBusy && !this.isListening)
              .onClick(() => {
                this.toggleCamera();
              })

            Button('🖼 相册选图')
              .layoutWeight(1)
              .height(38)
              .fontSize(13)
              .fontColor('#FFFFFF')
              .backgroundColor(GALLERY_BTN_COLOR)
              .enabled(!this.asking && !this.captureBusy && !this.isListening)
              .onClick(() => {
                this.chooseFromGallery();
              })
          }
          .width('100%')

          // 第 14 周：实时相机 XComponent Surface 取景框
          if (this.cameraOn) {
            Column({ space: 8 }) {
              Stack({ alignContent: Alignment.Bottom }) {
                XComponent({
                  id: 'guideCameraSurface',
                  type: XComponentType.SURFACE,
                  controller: this.xController
                })
                  .width('100%')
                  .height(CAMERA_PREVIEW_HEIGHT)
                  .onLoad(() => {
                    this.startCameraPreview();
                  })

                Row({ space: 10 }) {
                  Button(this.cameraHelper.isFront() ? '🔄 切后置' : '🔄 切前置')
                    .height(34)
                    .fontSize(12)
                    .backgroundColor('#99192B2A')
                    .fontColor('#FFFFFF')
                    .enabled(this.cameraReady && !this.cameraBusy && !this.captureBusy)
                    .onClick(() => {
                      this.flipCamera();
                    })

                  Button(this.captureBusy ? '正在抓帧…' : '📸 拍照抓帧')
                    .height(34)
                    .fontSize(13)
                    .fontWeight(FontWeight.Medium)
                    .backgroundColor('#2F6D5A')
                    .fontColor('#FFFFFF')
                    .enabled(this.cameraReady && !this.captureBusy)
                    .onClick(() => {
                      this.takePhoto();
                    })
                }
                .padding({ bottom: 10 })
              }
              .width('100%')
              .height(CAMERA_PREVIEW_HEIGHT)
              .borderRadius(12)
              .clip(true)
              .backgroundColor('#101A17')
            }
            .width('100%')
          }

          // 第 14 周：已拍/已选照片预览卡（Data URL 渲染 + 字节统计 + OCR 线索提取）
          if (this.photoDataUrl.length > 0) {
            Column({ space: 6 }) {
              Stack({ alignContent: Alignment.TopEnd }) {
                Image(this.photoDataUrl)
                  .width('100%')
                  .height(152)
                  .objectFit(ImageFit.Cover)
                  .borderRadius(12)

                Text('✕ 移除')
                  .fontSize(11)
                  .fontColor('#FFFFFF')
                  .padding({ left: 8, right: 8, top: 4, bottom: 4 })
                  .backgroundColor('#AD192B2A')
                  .borderRadius(10)
                  .margin({ top: 8, right: 8 })
                  .onClick(() => {
                    this.clearPhoto();
                  })
              }
              .width('100%')

              if (this.photoInfo.length > 0) {
                Text(this.photoInfo)
                  .fontSize(11)
                  .fontColor('#4D615A')
                  .width('100%')
              }

              if (this.photoOcrText.length > 0) {
                Row({ space: 6 }) {
                  Text(`🔍 识图文字：${this.photoOcrText}`)
                    .fontSize(11)
                    .fontColor('#1E5B47')
                    .maxLines(2)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .layoutWeight(1)
                  Text('填入提问框')
                    .fontSize(11)
                    .fontWeight(FontWeight.Medium)
                    .fontColor('#2F6D5A')
                    .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                    .backgroundColor('#2938B88E')
                    .borderRadius(6)
                    .onClick(() => {
                      const merged: string = mergePromptText(this.prompt, this.photoOcrText);
                      this.prompt = merged.length > 200 ? merged.substring(0, 200) : merged;
                    })
                }
                .width('100%')
              }
            }
            .width('100%')
            .padding(8)
            .backgroundColor(GlassTheme.SURFACE_SOFT)
            .backgroundEffect(GlassTheme.SOFT_EFFECT)
            .borderRadius(12)
            .border({ width: 1, color: GlassTheme.BORDER })
          }

          if (this.voiceMessage.length > 0) {
            Text(this.voiceMessage)
              .fontSize(12)
              .fontColor(this.isListening ? VOICE_RECORDING_COLOR : '#3F524B')
              .width('100%')
          }

          if (this.voiceStatus.length > 0) {
            Text(this.voiceStatus)
              .fontSize(11)
              .fontColor('#64756E')
              .width('100%')
          }

          if (this.cameraStatus.length > 0) {
            Text(this.cameraStatus)
              .fontSize(12)
              .fontColor('#355B7C')
              .width('100%')
          }

          Button(this.asking
            ? '正在思考…'
            : (this.photoDataUrl.length > 0 ? '携带图片开始推荐 →' : '开始推荐 →'))
            .width('100%')
            .height(44)
            .fontSize(15)
            .fontWeight(FontWeight.Medium)
            .backgroundColor('#2F6D5A')
            .fontColor('#FFFFFF')
            .enabled(!this.asking && !this.isListening && !this.cameraOn)
            .onClick(() => {
              this.ask(this.prompt);
            })
        }
        .width('100%')
        .padding(14)
        .backgroundColor(GlassTheme.SURFACE)
        .backgroundEffect(GlassTheme.CARD_EFFECT)
        .borderRadius(18)
        .border({ width: 1.5, color: GlassTheme.BORDER })
        .shadow({ radius: 22, color: GlassTheme.SHADOW, offsetY: 7 })

        // ---------------- 季节主题 ----------------
        Column({ space: 8 }) {
          Row({ space: 6 }) {
            Text('季节主题')
              .fontSize(13)
              .fontWeight(FontWeight.Medium)
              .fontColor('#162925')
            Text('点一下填入并提问')
              .fontSize(11)
              .fontColor('#6E7F78')
          }
          .width('100%')

          Flex({ wrap: FlexWrap.Wrap }) {
            ForEach(SEASON_THEMES, (item: SeasonTheme) => {
              Row({ space: 6 }) {
                Text(item.icon)
                  .fontSize(12)
                  .fontColor('#FFFFFF')
                  .textAlign(TextAlign.Center)
                  .width(20)
                  .height(20)
                  .borderRadius(10)
                  .backgroundColor(item.color)
                Text(item.label)
                  .fontSize(13)
                  .fontColor('#162925')
                if (this.seasonNow !== null && this.seasonNow.key === item.key) {
                  Text('当季')
                    .fontSize(10)
                    .fontColor('#FFFFFF')
                    .padding({ left: 5, right: 5, top: 1, bottom: 1 })
                    .backgroundColor(item.color)
                    .borderRadius(6)
                }
              }
              .padding({ left: 10, right: 10, top: 7, bottom: 7 })
              .margin({ right: 8, bottom: 8 })
              .backgroundColor(GlassTheme.SURFACE_SOFT)
              .backgroundEffect(GlassTheme.SOFT_EFFECT)
              .borderRadius(16)
              .border({ width: 1.2, color: GlassTheme.BORDER })
              .enabled(!this.asking && !this.isListening && !this.cameraOn)
              .onClick(() => {
                this.prompt = item.prompt;
                this.ask(item.prompt);
              })
            }, (item: SeasonTheme) => item.key)
          }
          .width('100%')
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)

        // ---------------- 快捷提问 ----------------
        Column({ space: 8 }) {
          Row({ space: 6 }) {
            Text('快捷文字示例')
              .fontSize(13)
              .fontWeight(FontWeight.Medium)
              .fontColor('#162925')
            Text('点击可快速发起提问')
              .fontSize(11)
              .fontColor('#6E7F78')
          }
          .width('100%')

          Flex({ wrap: FlexWrap.Wrap }) {
            ForEach(this.examples, (item: string) => {
              Text(item)
                .fontSize(12)
                .fontColor('#2E423B')
                .padding({ left: 10, right: 10, top: 6, bottom: 6 })
                .margin({ right: 8, bottom: 8 })
                .backgroundColor(GlassTheme.SURFACE_SOFT)
                .backgroundEffect(GlassTheme.SOFT_EFFECT)
                .borderRadius(14)
                .border({ width: 1.2, color: GlassTheme.BORDER })
                .enabled(!this.asking && !this.isListening && !this.cameraOn)
                .onClick(() => {
                  this.prompt = item;
                  this.ask(item);
                })
            }, (item: string) => item)
          }
          .width('100%')
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)

        // ---------------- 结果 ----------------
        if (this.asking) {
          Row({ space: 10 }) {
            LoadingProgress().width(26).height(26).color('#2F6D5A')
            Text('正在从社区点位中整理推荐…')
              .fontSize(13)
              .fontColor('#4D615A')
          }
          .width('100%')
          .padding(14)
          .backgroundColor(GlassTheme.SURFACE)
          .backgroundEffect(GlassTheme.CARD_EFFECT)
          .borderRadius(14)
          .border({ width: 1.5, color: GlassTheme.BORDER })
        }

        if (this.errorText.length > 0) {
          Column({ space: 8 }) {
            Text('推荐失败')
              .fontSize(14)
              .fontWeight(FontWeight.Medium)
              .fontColor('#B33A3A')
            Text(this.errorText)
              .fontSize(13)
              .fontColor('#B33A3A')
            Text('AI 模型高峰期可能限流，稍后再试即可。')
              .fontSize(12)
              .fontColor('#5E7069')
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .padding(14)
          .backgroundColor('#59FDECEC')
          .backgroundEffect(GlassTheme.CARD_EFFECT)
          .borderRadius(14)
          .border({ width: 1.5, color: GlassTheme.BORDER })
        }

        if (this.recommendation.length > 0) {
          Column({ space: 10 }) {
            Row({ space: 8 }) {
              Text('推荐结果')
                .fontSize(15)
                .fontWeight(FontWeight.Medium)
                .fontColor('#162925')
                .layoutWeight(1)
              if (this.answeredPhotoUrl.length > 0) {
                Text('附带图片输入')
                  .fontSize(11)
                  .fontColor('#3E72A8')
                  .padding({ left: 8, right: 8, top: 2, bottom: 2 })
                  .backgroundColor('#E4EFFA')
                  .borderRadius(8)
              }
              if (this.model.length > 0) {
                Text(this.model)
                  .fontSize(11)
                  .fontColor('#2F6D5A')
                  .padding({ left: 8, right: 8, top: 2, bottom: 2 })
                  .backgroundColor('#E7F1EC')
                  .borderRadius(8)
              }
            }
            .width('100%')

            if (this.answeredPhotoUrl.length > 0) {
              Image(this.answeredPhotoUrl)
                .width('100%')
                .height(120)
                .objectFit(ImageFit.Cover)
                .borderRadius(10)
            }

            Text(this.recommendation)
              .fontSize(14)
              .lineHeight(24)
              .fontColor('#20332D')
              .width('100%')
              .copyOption(CopyOptions.LocalDevice)
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .padding(14)
          .backgroundColor(GlassTheme.SURFACE)
          .backgroundEffect(GlassTheme.CARD_EFFECT)
          .borderRadius(16)
          .border({ width: 1.5, color: GlassTheme.BORDER })
          .shadow({ radius: 20, color: GlassTheme.SHADOW, offsetY: 6 })
        }

        if (this.matched.length > 0) {
          Column({ space: 8 }) {
            Row() {
              Text(`路线编辑 · ${this.matched.length} 个点位`)
                .fontSize(13)
                .fontWeight(FontWeight.Medium)
                .fontColor('#162925')
                .layoutWeight(1)
              Text('清除')
                .fontSize(12)
                .fontColor('#B33A3A')
                .onClick(() => {
                  this.clearSaved();
                })
            }
            .width('100%')

            ForEach(this.matched, (item: Spot, index: number) => {
              Row({ space: 8 }) {
                Text(`${index + 1}`)
                  .fontSize(11)
                  .fontColor('#FFFFFF')
                  .textAlign(TextAlign.Center)
                  .width(20)
                  .height(20)
                  .borderRadius(10)
                  .backgroundColor('#2F80ED')
                Text(categoryIcon(item.category))
                  .fontSize(12)
                  .fontColor('#FFFFFF')
                  .textAlign(TextAlign.Center)
                  .width(22)
                  .height(22)
                  .borderRadius(11)
                  .backgroundColor(categoryColor(item.category))
                Column({ space: 2 }) {
                  Text(item.name)
                    .fontSize(14)
                    .fontColor('#162925')
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                  Text(categoryLabel(item.category))
                    .fontSize(11)
                    .fontColor('#5E7069')
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Start)
                .onClick(() => {
                  this.openDetail(item);
                })

                Text('↑')
                  .fontSize(14)
                  .fontColor(index === 0 ? '#C4CDC8' : '#2F6D5A')
                  .padding(4)
                  .onClick(() => { this.moveStop(index, -1); })
                Text('↓')
                  .fontSize(14)
                  .fontColor(index === this.matched.length - 1 ? '#C4CDC8' : '#2F6D5A')
                  .padding(4)
                  .onClick(() => { this.moveStop(index, 1); })
                Text('✕')
                  .fontSize(13)
                  .fontColor('#B33A3A')
                  .padding(4)
                  .onClick(() => { this.removeStop(index); })
              }
              .width('100%')
              .padding(10)
              .backgroundColor(GlassTheme.SURFACE_SOFT)
              .backgroundEffect(GlassTheme.SOFT_EFFECT)
              .borderRadius(12)
              .border({ width: 1.2, color: GlassTheme.BORDER })
            }, (item: Spot, index: number) => `${item.id}-${index}`)
          }
          .width('100%')
          .padding(14)
          .backgroundColor(GlassTheme.SURFACE)
          .backgroundEffect(GlassTheme.CARD_EFFECT)
          .borderRadius(16)
          .border({ width: 1.5, color: GlassTheme.BORDER })
          .shadow({ radius: 20, color: GlassTheme.SHADOW, offsetY: 6 })
        }
      }
      .width('100%')
      .padding(16)
      .alignItems(HorizontalAlign.Start)
    }
    .width('100%')
    .height('100%')
    .backgroundColor(Color.Transparent)
    .scrollBar(BarState.Off)
  }
}
