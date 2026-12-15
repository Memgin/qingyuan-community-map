/**
 * 鸿蒙原生高透毛玻璃主题（明亮晴空流光美学版）：
 *
 * 视觉原理：
 * 1. 背景层（GlassBackdrop）采用明亮晴空日光基调（#F8FCFA → #EFF7FF → #FFF8F0），
 *    搭配边缘清晰的半透明翡翠绿、晴空蓝、落日珊瑚色流光色带与等高线光环（背景本身绝不预模糊！）；
 * 2. 上层卡片、顶栏、底栏与输入框统一采用鸿蒙 ArkUI 实时毛玻璃引擎 backgroundEffect
 *    （模糊半径 28~64 + 饱和度提亮 1.55 + 亮度抬升 1.07 + 半透奶白磨砂层）与 1.5vp 纯白高光切边。
 *    当清晰多彩的流光色带穿过卡片底部时，会在卡片内实时融化成细腻明亮的磨砂玻璃折射效果，对比鲜明！
 */
export class GlassTheme {
  /** 明亮晴空页面底色 */
  static readonly PAGE_BASE: string = '#F7FBF9';
  /** 与 backgroundEffect 搭配时组件自身底色保持近透明，交由原生毛玻璃着色器统一渲染 */
  static readonly SURFACE: string = '#03FFFFFF';
  static readonly SURFACE_SOFT: string = '#03FFFFFF';
  static readonly SURFACE_STRONG: string = '#05FFFFFF';
  /** 高亮纯白玻璃切边（1.5vp 高光边缘是毛玻璃肉眼立体感的关键） */
  static readonly BORDER: string = '#E6FFFFFF';
  /** 次级玻璃内描边 */
  static readonly BORDER_SOFT: string = '#BFffffff';
  /** 明亮悬浮柔和投影 */
  static readonly SHADOW: string = '#1C16382C';
  /** 品牌绿着色玻璃 */
  static readonly TINT_GREEN: string = '#802F6D5A';
  /** 珊瑚色着色玻璃 */
  static readonly TINT_CORAL: string = '#80EB765E';

  /** 顶栏与底部 Tabs 导航栏原生实时毛玻璃参数 */
  static readonly BAR_EFFECT: BackgroundEffectOptions = {
    radius: 56,
    saturation: 1.6,
    brightness: 1.06,
    color: '#6BFFFFFF',
    adaptiveColor: AdaptiveColor.DEFAULT,
    policy: BlurStyleActivePolicy.ALWAYS_ACTIVE
  };

  /** 主功能卡片原生实时毛玻璃参数（高饱和折射 + 明亮磨砂白） */
  static readonly CARD_EFFECT: BackgroundEffectOptions = {
    radius: 44,
    saturation: 1.58,
    brightness: 1.07,
    color: '#57FFFFFF',
    adaptiveColor: AdaptiveColor.DEFAULT,
    policy: BlurStyleActivePolicy.ALWAYS_ACTIVE
  };

  /** 输入框、分类胶囊、内部子项轻薄原生毛玻璃参数 */
  static readonly SOFT_EFFECT: BackgroundEffectOptions = {
    radius: 28,
    saturation: 1.45,
    brightness: 1.08,
    color: '#52FFFFFF',
    adaptiveColor: AdaptiveColor.DEFAULT,
    policy: BlurStyleActivePolicy.ALWAYS_ACTIVE
  };

  /** 地图底部弹出详情卡高浓原生毛玻璃参数 */
  static readonly SHEET_EFFECT: BackgroundEffectOptions = {
    radius: 64,
    saturation: 1.65,
    brightness: 1.06,
    color: '#73FFFFFF',
    adaptiveColor: AdaptiveColor.DEFAULT,
    policy: BlurStyleActivePolicy.ALWAYS_ACTIVE
  };

  /** 兼容保留的 BackgroundBlurStyleOptions */
  static readonly CARD_BLUR_OPTIONS: BackgroundBlurStyleOptions = {
    colorMode: ThemeColorMode.LIGHT,
    adaptiveColor: AdaptiveColor.AVERAGE,
    scale: 1.0,
    policy: BlurStyleActivePolicy.ALWAYS_ACTIVE
  };
}

/**
 * 明亮晴空山水流光背景（清远北江与青山日光意象）：
 * 保持清晰的渐变流光胶囊、阳光球体与纤细等高线圆环（不加预模糊），
 * 让上方悬浮的每一张鸿蒙原生毛玻璃卡片都能折射出肉眼清晰可见的磨砂边缘融化效果！
 */
@Component
export struct GlassBackdrop {
  build() {
    Stack() {
      // 1. 明亮日光底布（清透薄荷白 → 晴空冰蓝 → 暖阳奶油白）
      Column()
        .width('100%')
        .height('100%')
        .linearGradient({
          angle: 155,
          colors: [['#F4FBF7', 0], ['#EDF6FF', 0.48], ['#FFF7EE', 1]]
        })

      // 2. 右上：清远青山翡翠渐变光球 + 外圈清晰等高线环
      Row()
        .width(240)
        .height(240)
        .borderRadius(120)
        .linearGradient({
          angle: 135,
          colors: [['#8CF0C8', 0], ['#38B88E', 1]]
        })
        .opacity(0.62)
        .position({ x: '56%', y: 36 })

      Row()
        .width(300)
        .height(300)
        .borderRadius(150)
        .border({ width: 2, color: '#6638B88E' })
        .position({ x: '48%', y: 6 })

      // 3. 左上偏中：北江晴空蓝倾斜流光色带（穿过首屏卡片与输入框后方，强化毛玻璃折射对比）
      Row()
        .width(280)
        .height(126)
        .borderRadius(63)
        .linearGradient({
          angle: 90,
          colors: [['#76C8FF', 0], ['#5B9BFF', 1]]
        })
        .opacity(0.54)
        .rotate({ angle: -22 })
        .position({ x: -55, y: 145 })

      // 4. 中部偏右：暖阳珊瑚杏色光球 + 等高线细环
      Row()
        .width(220)
        .height(220)
        .borderRadius(110)
        .linearGradient({
          angle: 140,
          colors: [['#FFC299', 0], ['#FA7E61', 1]]
        })
        .opacity(0.56)
        .position({ x: '52%', y: '38%' })

      Row()
        .width(276)
        .height(276)
        .borderRadius(138)
        .border({ width: 1.5, color: '#66FA7E61' })
        .position({ x: '45%', y: '34%' })

      // 5. 中下部：暖金阳光流光带与碧玉光球交叠
      Row()
        .width(260)
        .height(116)
        .borderRadius(58)
        .linearGradient({
          angle: 110,
          colors: [['#FFE484', 0], ['#FFB84D', 1]]
        })
        .opacity(0.56)
        .rotate({ angle: 20 })
        .position({ x: -30, y: '60%' })

      Row()
        .width(210)
        .height(210)
        .borderRadius(105)
        .linearGradient({
          angle: 160,
          colors: [['#7AE8DC', 0], ['#3FB8AF', 1]]
        })
        .opacity(0.54)
        .position({ x: '46%', y: '72%' })

      // 6. 左下底部：晴空浅紫粉柔光球，托起底部 Tab 毛玻璃栏
      Row()
        .width(220)
        .height(220)
        .borderRadius(110)
        .linearGradient({
          angle: 120,
          colors: [['#B5D4FF', 0], ['#FFD0B8', 1]]
        })
        .opacity(0.58)
        .position({ x: -40, y: '82%' })
    }
    .width('100%')
    .height('100%')
    .backgroundColor(GlassTheme.PAGE_BASE)
    .clip(true)
  }
}
