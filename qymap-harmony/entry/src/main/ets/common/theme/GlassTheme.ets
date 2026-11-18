/**
 * 液态玻璃主题：颜色令牌 + 可复用的背景光斑层。
 *
 * 用法：
 * 1. 页面根节点用 Stack() { GlassBackdrop(); 原内容 } 包裹；
 * 2. 需要玻璃质感的表面统一使用 SURFACE 半透明白 + backgroundBlurStyle(BlurStyle.Thin)
 *    + BORDER 高光描边 + SHADOW 柔阴影，即使用户设备不支持背景模糊，
 *    半透明与高光描边也能保留玻璃观感。
 */
export class GlassTheme {
  /** 页面底色（光斑层最底层） */
  static readonly PAGE_BASE: string = '#EEF2EF';
  /** 标准玻璃表面：约 55% 白 */
  static readonly SURFACE: string = '#8CFFFFFF';
  /** 轻玻璃表面：约 36% 白，用于输入框、胶囊 */
  static readonly SURFACE_SOFT: string = '#5CFFFFFF';
  /** 强玻璃表面：约 70% 白，用于弹窗、主卡片 */
  static readonly SURFACE_STRONG: string = '#B3FFFFFF';
  /** 玻璃高光描边 */
  static readonly BORDER: string = '#B3FFFFFF';
  /** 弱高光描边 */
  static readonly BORDER_SOFT: string = '#80FFFFFF';
  /** 玻璃投影 */
  static readonly SHADOW: string = '#14231F1A';
  /** 品牌绿着色玻璃（30% 绿） */
  static readonly TINT_GREEN: string = '#802F6D5A';
  /** 珊瑚色着色玻璃 */
  static readonly TINT_CORAL: string = '#80EB765E';
}

/**
 * 背景光斑层：底色 + 四个低饱和模糊圆，营造可被玻璃折射的液态底。
 * 放在 Stack 的最底层，宽高 100%，不拦截交互（无点击事件）。
 */
@Component
export struct GlassBackdrop {
  build() {
    Stack() {
      Column()
        .width('100%')
        .height('100%')
        .linearGradient({
          angle: 152,
          colors: [['#E1EFE7', 0], ['#E4EBF6', 0.5], ['#F6E9E2', 1]]
        })

      Circle({ width: 360, height: 360 })
        .fill('#665FB894')
        .blur(70)
        .position({ x: -110, y: -80 })

      Circle({ width: 300, height: 300 })
        .fill('#667095CC')
        .blur(70)
        .position({ x: '64%', y: 10 })

      Circle({ width: 320, height: 320 })
        .fill('#59EB765E')
        .blur(80)
        .position({ x: '56%', y: '66%' })

      Circle({ width: 260, height: 260 })
        .fill('#59F2C75B')
        .blur(80)
        .position({ x: -80, y: '68%' })
    }
    .width('100%')
    .height('100%')
    .clip(true)
  }
}