/**
 * AI 向导图片输入服务（结合鸿蒙课程第 14 周《拍照提问与图片上传》实现）：
 *
 * 1. 动态申请 ohos.permission.CAMERA 相机权限，打开后置/前置摄像头将预览流挂载到 XComponent Surface；
 * 2. 拍照时从 Surface 抓取一帧 PixelMap，用 ImagePacker 压缩为 quality 90 的 JPEG，校验 <= 8MB 后用 Base64Helper 编码为 Data URL；
 * 3. 支持 PhotoViewPicker 从系统相册免权限选图并编码为 Data URL（兼容真机与无摄像头模拟器）；
 * 4. 结合鸿蒙 @kit.CoreVisionKit 端侧 OCR（textRecognition）自动提取照片中的路牌/店名/菜单文字辅助 AI 推荐。
 */
import { abilityAccessCtrl, common } from '@kit.AbilityKit';
import { camera } from '@kit.CameraKit';
import { image } from '@kit.ImageKit';
import { photoAccessHelper } from '@kit.MediaLibraryKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';
import { BusinessError } from '@kit.BasicServicesKit';
import { textRecognition } from '@kit.CoreVisionKit';

/** 与课程第 14 周课件一致：JPEG 压缩质量 90，上限 8 MB */
const JPEG_QUALITY: number = 90;
export const MAX_VISION_IMAGE_BYTES: number = 8 * 1024 * 1024;
const CAPTURE_RETRY_TIMES: number = 4;
const CAPTURE_RETRY_DELAY_MS: number = 150;

export interface VisionPhotoResult {
  dataUrl: string;
  bytes: number;
  width: number;
  height: number;
  label: string;
  ocrText: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(() => {
      resolve();
    }, ms);
  });
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return (bytes / 1024 / 1024).toFixed(1) + ' MB';
  }
  return Math.max(1, Math.round(bytes / 1024)) + ' KB';
}

function mimeOf(uri: string): string {
  const lower: string = uri.toLowerCase();
  if (lower.endsWith('.png')) {
    return 'image/png';
  }
  if (lower.endsWith('.webp')) {
    return 'image/webp';
  }
  return 'image/jpeg';
}

function fileNameOf(uri: string): string {
  const idx: number = uri.lastIndexOf('/');
  return idx >= 0 ? uri.substring(idx + 1) : uri;
}

/** 运行时申请相机权限（user_grant） */
export async function requestCameraPermission(context: common.UIAbilityContext): Promise<boolean> {
  const atManager = abilityAccessCtrl.createAtManager();
  const res = await atManager.requestPermissionsFromUser(context, ['ohos.permission.CAMERA']);
  return res.authResults.length > 0 && res.authResults[0] === abilityAccessCtrl.GrantStatus.PERMISSION_GRANTED;
}

/** 端侧视觉文字提取（CoreVisionKit）：提取路牌、店招、海报或截图中的文字线索，不支持时静默跳过 */
async function tryRecognizeText(pixelMap: image.PixelMap): Promise<string> {
  try {
    if (!canIUse('SystemCapability.AI.OCR.TextRecognition')) {
      return '';
    }
    const visionInfo: textRecognition.VisionInfo = { pixelMap: pixelMap };
    const res: textRecognition.TextRecognitionResult = await textRecognition.recognizeText(visionInfo);
    if (res && typeof res.value === 'string') {
      return res.value.replace(/\s+/g, ' ').trim().substring(0, 80);
    }
  } catch {
    // 模拟器或无文字画面时静默降级
  }
  return '';
}

/** 从系统相册选择一张图片并编码为 Base64 Data URL（第 14 周 GalleryService 链路） */
export async function pickPhotoFromGallery(): Promise<VisionPhotoResult | null> {
  const options = new photoAccessHelper.PhotoSelectOptions();
  options.MIMEType = photoAccessHelper.PhotoViewMIMETypes.IMAGE_TYPE;
  options.maxSelectNumber = 1;
  const picker = new photoAccessHelper.PhotoViewPicker();
  const result: photoAccessHelper.PhotoSelectResult = await picker.select(options);
  if (result.photoUris === undefined || result.photoUris.length === 0) {
    return null;
  }
  const uri: string = result.photoUris[0];
  const file = fs.openSync(uri, fs.OpenMode.READ_ONLY);
  let pixelMap: image.PixelMap | undefined = undefined;
  let imgSource: image.ImageSource | undefined = undefined;
  try {
    const stat = fs.statSync(file.fd);
    if (stat.size <= 0) {
      throw new Error('选中的图片为空文件，请换一张图片');
    }
    if (stat.size > MAX_VISION_IMAGE_BYTES) {
      throw new Error('图片超过 8 MB，请选择小一点的图片');
    }
    const buffer: ArrayBuffer = new ArrayBuffer(stat.size);
    const read: number = fs.readSync(file.fd, buffer);
    if (read <= 0) {
      throw new Error('读取图片失败，请重试');
    }
    const base64: string = await new util.Base64Helper().encodeToString(new Uint8Array(buffer));
    let width: number = 0;
    let height: number = 0;
    let ocrText: string = '';
    try {
      imgSource = image.createImageSource(buffer);
      pixelMap = await imgSource.createPixelMap();
      const info: image.ImageInfo = await pixelMap.getImageInfo();
      width = info.size.width;
      height = info.size.height;
      ocrText = await tryRecognizeText(pixelMap);
    } catch {
      // 解码尺寸/OCR 失败不影响图片本身展示与提问
    }
    return {
      dataUrl: `data:${mimeOf(uri)};base64,${base64}`,
      bytes: stat.size,
      width: width,
      height: height,
      label: fileNameOf(uri),
      ocrText: ocrText
    };
  } finally {
    if (pixelMap !== undefined) {
      try {
        await pixelMap.release();
      } catch {
      }
    }
    if (imgSource !== undefined) {
      try {
        await imgSource.release();
      } catch {
      }
    }
    fs.closeSync(file);
  }
}

function describeCameraError(code: number): string {
  switch (code) {
    case 7400101:
      return '相机参数不正确，请重新开启相机。';
    case 7400102:
      return '当前相机状态忙，请先关闭相机再试。';
    case 7400103:
      return '相机会话未就绪，请重新开启相机。';
    case 7400201:
      return '相机服务异常，可改用「相册选图」。';
    default:
      return `相机启动失败（${code}），可改用「相册选图」。`;
  }
}

/**
 * 相机预览与抓帧服务（第 14 周 CameraService 链路，支持后置实景拍摄与前后镜头切换）
 */
export class CameraInputHelper {
  private input?: camera.CameraInput;
  private preview?: camera.PreviewOutput;
  private session?: camera.PhotoSession;
  private surfaceId: string = '';
  private frameWidth: number = 0;
  private frameHeight: number = 0;
  private running: boolean = false;
  private preferFront: boolean = false;

  isRunning(): boolean {
    return this.running;
  }

  isFront(): boolean {
    return this.preferFront;
  }

  toggleFacing(): void {
    this.preferFront = !this.preferFront;
  }

  async open(context: common.UIAbilityContext, surfaceId: string): Promise<void> {
    if (this.running) {
      return;
    }
    if (!surfaceId || surfaceId.length === 0) {
      throw new Error('相机预览画布尚未就绪，请重试');
    }
    const manager: camera.CameraManager = camera.getCameraManager(context);
    const devices: camera.CameraDevice[] = manager.getSupportedCameras();
    if (!devices || devices.length === 0) {
      throw new Error('当前设备未检测到摄像头，请使用「相册选图」');
    }
    const targetPos: camera.CameraPosition = this.preferFront
      ? camera.CameraPosition.CAMERA_POSITION_FRONT
      : camera.CameraPosition.CAMERA_POSITION_BACK;
    const matched: camera.CameraDevice | undefined = devices.find(
      (d: camera.CameraDevice) => d.cameraPosition === targetPos
    );
    const device: camera.CameraDevice = matched !== undefined ? matched : devices[0];
    const mode: camera.SceneMode = camera.SceneMode.NORMAL_PHOTO;
    const profile: camera.Profile = this.pickPreviewProfile(manager, device, mode);
    try {
      const input: camera.CameraInput = manager.createCameraInput(device);
      await input.open();
      const preview: camera.PreviewOutput = manager.createPreviewOutput(profile, surfaceId);
      const session: camera.PhotoSession = manager.createSession<camera.PhotoSession>(mode);
      session.beginConfig();
      session.addInput(input);
      session.addOutput(preview);
      await session.commitConfig();
      await session.start();
      this.input = input;
      this.preview = preview;
      this.session = session;
      this.surfaceId = surfaceId;
      this.frameWidth = profile.size.width;
      this.frameHeight = profile.size.height;
      this.running = true;
    } catch (err) {
      const failure = err as BusinessError;
      const code: number = failure !== undefined && failure.code !== undefined ? failure.code : -1;
      await this.release();
      if (code >= 0) {
        throw new Error(describeCameraError(code));
      }
      throw new Error('相机开启失败，请改用「相册选图」');
    }
  }

  private pickPreviewProfile(
    manager: camera.CameraManager,
    device: camera.CameraDevice,
    mode: camera.SceneMode
  ): camera.Profile {
    let capability: camera.CameraOutputCapability = manager.getSupportedOutputCapability(device, mode);
    let profiles: camera.Profile[] = capability.previewProfiles;
    if ((profiles === undefined || profiles.length === 0) && mode === camera.SceneMode.NORMAL_PHOTO) {
      capability = manager.getSupportedOutputCapability(device, camera.SceneMode.NORMAL_VIDEO);
      profiles = capability.previewProfiles;
    }
    if (profiles === undefined || profiles.length === 0) {
      throw new Error('未找到可用相机预览规格，请改用「相册选图」');
    }
    for (let i = 0; i < profiles.length; i++) {
      if (profiles[i].size.width <= 1280 && profiles[i].size.height <= 1280) {
        return profiles[i];
      }
    }
    return profiles[0];
  }

  /** 抓取当前预览帧 → JPEG (quality 90) → Base64 Data URL + 端侧文字识别 */
  async capture(): Promise<VisionPhotoResult> {
    if (!this.running || this.surfaceId === '') {
      throw new Error('相机尚未开启，请先点击「拍照输入」');
    }
    let lastError: Error = new Error('抓拍画面失败，请重试');
    for (let i = 0; i < CAPTURE_RETRY_TIMES; i++) {
      try {
        return await this.grabFrame();
      } catch (err) {
        lastError = err as Error;
        await sleep(CAPTURE_RETRY_DELAY_MS);
      }
    }
    throw lastError;
  }

  private async grabFrame(): Promise<VisionPhotoResult> {
    const region: image.Region = {
      x: 0,
      y: 0,
      size: { width: this.frameWidth, height: this.frameHeight }
    };
    const frame: image.PixelMap = await image.createPixelMapFromSurface(this.surfaceId, region);
    const packer: image.ImagePacker = image.createImagePacker();
    try {
      const jpeg: ArrayBuffer = await packer.packToData(frame, {
        format: 'image/jpeg',
        quality: JPEG_QUALITY
      });
      if (jpeg.byteLength === 0) {
        throw new Error('抓拍照片为空，请重试');
      }
      if (jpeg.byteLength > MAX_VISION_IMAGE_BYTES) {
        throw new Error('照片超过 8 MB，请重拍或使用相册选图');
      }
      const base64: string = await new util.Base64Helper().encodeToString(new Uint8Array(jpeg));
      const info: image.ImageInfo = await frame.getImageInfo();
      const ocrText: string = await tryRecognizeText(frame);
      return {
        dataUrl: 'data:image/jpeg;base64,' + base64,
        bytes: jpeg.byteLength,
        width: info.size.width,
        height: info.size.height,
        label: '相机实拍',
        ocrText: ocrText
      };
    } finally {
      await Promise.allSettled([frame.release(), packer.release()]);
    }
  }

  /** 按课程规范顺序释放：stop session → release session → release preview → close input */
  async release(): Promise<void> {
    this.running = false;
    this.surfaceId = '';
    const session = this.session;
    const preview = this.preview;
    const input = this.input;
    this.session = undefined;
    this.preview = undefined;
    this.input = undefined;
    if (session !== undefined) {
      try {
        await session.stop();
      } catch {
      }
      try {
        await session.release();
      } catch {
      }
    }
    if (preview !== undefined) {
      try {
        await preview.release();
      } catch {
      }
    }
    if (input !== undefined) {
      try {
        await input.close();
      } catch {
      }
    }
  }
}
