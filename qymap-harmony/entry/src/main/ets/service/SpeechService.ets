/**
 * AI 向导语音输入服务（结合鸿蒙课程第 13 周《语音识别与麦克风权限管理》实现）：
 *
 * 1. 运行时动态申请 user_grant 级别的 ohos.permission.MICROPHONE 权限；
 * 2. 调用 @kit.CoreSpeechKit 的 speechRecognizer 做中文短语音一句话识别（PCM 16kHz 单声道 16bit）；
 * 3. 同时兼容 JSON 字符串与纯文本两种识别返回形态，并以追加（而非覆盖）方式拼入输入框；
 * 4. 内置 25 秒超时看门狗，防止异常情况下 onComplete 未回调导致提交按钮锁死。
 */
import { abilityAccessCtrl, common } from '@kit.AbilityKit';
import { speechRecognizer } from '@kit.CoreSpeechKit';

/** 一句话识别的音频参数约定：PCM / 16000Hz / 单声道 / 16bit */
const SAMPLE_RATE: number = 16000;

/** 兜底时长：引擎 maxAudioDuration 20 秒 + 5 秒余量，防止录音状态卡死 */
const MAX_LISTENING_MS: number = 25000;

/**
 * 动态申请麦克风权限（user_grant 权限必须在运行时向用户弹窗申请）
 */
export async function requestMicPermission(context: common.UIAbilityContext): Promise<boolean> {
  const atManager = abilityAccessCtrl.createAtManager();
  const res = await atManager.requestPermissionsFromUser(context, ['ohos.permission.MICROPHONE']);
  return res.authResults.length > 0 && res.authResults[0] === abilityAccessCtrl.GrantStatus.PERMISSION_GRANTED;
}

/**
 * 解析语音识别返回结果：兼容 {"text":"..."} JSON 字符串与直接返回纯文本两种形态
 */
export function parseRecognizedText(raw: string): string {
  if (raw === undefined || raw === null) {
    return '';
  }
  const trimmed: string = raw.trim();
  if (trimmed === '') {
    return '';
  }
  try {
    const data: Record<string, Object> = JSON.parse(trimmed) as Record<string, Object>;
    return pickText(data);
  } catch {
    return trimmed;
  }
}

function pickText(data: Record<string, Object>): string {
  const direct: Object = data['text'];
  if (typeof direct === 'string' && (direct as string).trim() !== '') {
    return (direct as string).trim();
  }
  const nested: Object = data['result'];
  if (typeof nested === 'string') {
    return parseRecognizedText(nested as string);
  }
  return '';
}

/**
 * 录音前已输入的文字 + 语音识别文本 = 追加合并，不覆盖用户已手打的文字
 */
export function mergePromptText(base: string, spoken: string): string {
  const head: string = (base === undefined || base === null) ? '' : base;
  const tail: string = (spoken === undefined || spoken === null) ? '' : spoken.trim();
  if (tail === '') {
    return head;
  }
  if (head.trim() === '') {
    return tail;
  }
  return head + tail;
}

/**
 * 将引擎错误码转换为易懂的中文操作提示
 */
export function describeVoiceError(code: number, message: string): string {
  if (code === 102) {
    return '没有听到声音，请靠近麦克风再试一次。';
  }
  if (code === 103) {
    return '没有识别到有效内容，请说得清楚一点。';
  }
  if (code === 1001) {
    return '语音识别服务未就绪，请稍后重试或使用文字输入。';
  }
  if (message !== undefined && message !== '') {
    return `语音识别失败（${code}）：${message}`;
  }
  return `语音识别失败（${code}），可继续使用文字输入。`;
}

/**
 * 语音识别引擎生命周期管理助手
 */
export class SpeechHelper {
  private engine?: speechRecognizer.SpeechRecognitionEngine;
  private sessionId: string = '';
  private listening: boolean = false;
  private watchdog: number = -1;
  private completion?: () => void;
  private spoken: string = '';

  isListening(): boolean {
    return this.listening;
  }

  private clearWatchdog(): void {
    if (this.watchdog !== -1) {
      clearTimeout(this.watchdog);
      this.watchdog = -1;
    }
  }

  async start(
    onResult: (text: string) => void,
    onComplete: () => void,
    onError: (msg: string) => void,
    onStatus?: (stage: string) => void
  ): Promise<void> {
    if (!this.engine) {
      this.engine = await speechRecognizer.createEngine({
        language: 'zh-CN',
        online: 1,
        extraParams: { 'locate': 'CN', 'recognizerMode': 'short' }
      });
    }
    this.spoken = '';
    this.completion = onComplete;
    this.engine.setListener({
      onStart: (_sessionId: string, _eventMessage: string) => {
        this.listening = true;
        if (onStatus !== undefined) {
          onStatus('麦克风采集中，请说出你的出行需求…');
        }
      },
      onEvent: (_sessionId: string, eventCode: number, _eventMessage: string) => {
        if (onStatus !== undefined) {
          onStatus(`语音引擎状态码：${eventCode}`);
        }
      },
      onResult: (_sessionId: string, result: speechRecognizer.SpeechRecognitionResult) => {
        const text: string = parseRecognizedText(result.result);
        if (text === '') {
          return;
        }
        this.spoken = text;
        if (onStatus !== undefined) {
          onStatus(`实时识别：${text}`);
        }
        onResult(this.spoken);
      },
      onComplete: (_sessionId: string, _eventMessage: string) => {
        this.listening = false;
        this.clearWatchdog();
        onComplete();
      },
      onError: (_sessionId: string, code: number, message: string) => {
        this.listening = false;
        this.clearWatchdog();
        if (onStatus !== undefined) {
          onStatus(`语音引擎错误 ${code}：${message}`);
        }
        onError(describeVoiceError(code, message));
      }
    });

    this.sessionId = 'guide_mic_' + Date.now();
    this.listening = true;
    this.clearWatchdog();
    this.watchdog = setTimeout(() => {
      this.watchdog = -1;
      if (!this.listening) {
        return;
      }
      try {
        if (this.engine && this.sessionId !== '') {
          this.engine.finish(this.sessionId);
          this.sessionId = '';
        }
      } catch {
        // 忽略超时收尾异常
      }
      this.listening = false;
      if (this.completion !== undefined) {
        this.completion();
      }
    }, MAX_LISTENING_MS);

    this.engine.startListening({
      sessionId: this.sessionId,
      audioInfo: {
        audioType: 'pcm',
        sampleRate: SAMPLE_RATE,
        soundChannel: 1,
        sampleBit: 16
      },
      extraParams: { 'recognitionMode': 0, 'vadBegin': 2000, 'vadEnd': 3000, 'maxAudioDuration': 20000 }
    });
  }

  /** 停止录音，通知引擎输出最后一句识别结果 */
  stop(): void {
    this.listening = false;
    this.clearWatchdog();
    try {
      if (this.engine && this.sessionId !== '') {
        this.engine.finish(this.sessionId);
        this.sessionId = '';
      }
    } catch {
      this.sessionId = '';
    }
  }

  /** 组件销毁时关闭引擎，释放麦克风占用 */
  release(): void {
    this.listening = false;
    this.clearWatchdog();
    this.sessionId = '';
    if (this.engine) {
      try {
        this.engine.shutdown();
      } catch {
        // 忽略释放异常
      }
      this.engine = undefined;
    }
  }
}
