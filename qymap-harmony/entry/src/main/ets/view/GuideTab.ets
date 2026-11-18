/**
 * AI 向导页：用自然语言提问，大模型从已上线点位里整理推荐。
 *
 * 对接的是后端 POST /api/recommend（智谱 glm-4.7-flash，带降级链与 25 秒超时）。
 * 后端除了返回中文文案，还会返回 spotIds（文案里提到的点位 id），
 * 这里据此把对应点位高亮展示，做到「文字 + 点位」联动。
 */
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
import { Session } from '../common/utils/Session';
import { GeoPoint, RecommendResult, Spot } from '../model/SpotModels';
import { CommunityApi } from '../service/CommunityApi';
import { orderRouteSpots } from '../service/RouteService';
import { GlassTheme } from '../common/theme/GlassTheme';

@Component
export struct GuideTab {
  @Prop active: boolean = false;

  @State prompt: string = '';
  @State asking: boolean = false;
  @State recommendation: string = '';
  @State model: string = '';
  @State matched: Spot[] = [];
  @State errorText: string = '';

  private examples: string[] = [
    '周末带孩子去哪玩',
    '想找一个安静的徒步地方',
    '附近有什么好吃的小店',
    '坐城际前想在附近转转'
  ];

  /** 当季主题（按当前月份自动判定，用于高亮「当季」角标） */
  private seasonNow: SeasonTheme | null = currentSeasonTheme();

  private async ask(text: string): Promise<void> {
    const question: string = text.trim();
    if (question.length < 2) {
      toast(this.getUIContext(), '请输入至少 2 个字的推荐需求');
      return;
    }
    // AI 推荐在后端要求登录；这里先拦一道，免得白等 20 秒超时才看到提示
    if (!Session.isLoggedIn()) {
      this.errorText = '请先登录后再使用 AI 推荐';
      toast(this.getUIContext(), '请先登录后再使用 AI 推荐');
      return;
    }
    this.asking = true;
    this.errorText = '';
    this.recommendation = '';
    this.matched = [];
    try {
      const center: GeoPoint = { lat: MAP_CENTER_LAT, lng: MAP_CENTER_LNG };
      const result: RecommendResult = await CommunityApi.recommend(question, center);
      this.recommendation = result.recommendation;
      this.model = result.model;
      // 文案里命中的点位，用地图接口的轻量数据补齐详情
      if (result.spotIds.length > 0) {
        const all: Spot[] = await CommunityApi.mapSpots();
        const ids: number[] = result.spotIds;
        this.matched = all.filter((item: Spot) => ids.indexOf(item.id) >= 0);
        // 把命中的点位交给地图页画成推荐路线（MapTab 监听 AppStorage 变化）
        if (this.matched.length >= 2) {
          const ordered: Spot[] = orderRouteSpots(this.matched);
          AppStorage.setOrCreate('routeSpotIds', ordered.map((item: Spot) => item.id).join(','));
        }
      }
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
          Text('AI GUIDE')
            .fontSize(11)
            .fontColor('#2F6D5A')
            .letterSpacing(2)
          Text('不知道去哪？问问清远。')
            .fontSize(22)
            .fontWeight(FontWeight.Bold)
            .fontColor('#192B2A')
          Text('描述你的需求，模型会从已上线的真实点位里整理一份推荐，并在地图上高亮对应地点。')
            .fontSize(13)
            .fontColor('#71807A')
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)

        // ---------------- 输入 ----------------
        TextArea({ text: this.prompt, placeholder: '例如：周末想找一个安静的徒步地方（2-200 字）' })
          .width('100%')
          .height(88)
          .fontSize(14)
          .backgroundColor(GlassTheme.SURFACE_SOFT)
          .backgroundBlurStyle(BlurStyle.Thin)
          .borderRadius(12)
          .border({ width: 1, color: GlassTheme.BORDER })
          .onChange((value: string) => {
            this.prompt = value;
          })

        Button(this.asking ? '正在思考…' : '开始推荐 →')
          .width('100%')
          .height(44)
          .fontSize(15)
          .backgroundColor('#2F6D5A')
          .fontColor('#FFFFFF')
          .enabled(!this.asking)
          .onClick(() => {
            this.ask(this.prompt);
          })

        // ---------------- 季节主题 ----------------
        Column({ space: 8 }) {
          Row({ space: 6 }) {
            Text('季节主题')
              .fontSize(13)
              .fontWeight(FontWeight.Medium)
              .fontColor('#192B2A')
            Text('点一下直接问')
              .fontSize(11)
              .fontColor('#9AA6A0')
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
                  .fontColor('#192B2A')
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
              .backgroundBlurStyle(BlurStyle.Thin)
              .borderRadius(16)
              .border({ width: 1, color: GlassTheme.BORDER })
              .enabled(!this.asking)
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
        Flex({ wrap: FlexWrap.Wrap }) {
          ForEach(this.examples, (item: string) => {
            Text(item)
              .fontSize(12)
              .fontColor('#4A5A54')
              .padding({ left: 10, right: 10, top: 6, bottom: 6 })
              .margin({ right: 8, bottom: 8 })
              .backgroundColor(GlassTheme.SURFACE_SOFT)
              .backgroundBlurStyle(BlurStyle.Thin)
              .borderRadius(14)
              .border({ width: 1, color: GlassTheme.BORDER })
              .onClick(() => {
                this.prompt = item;
                this.ask(item);
              })
          }, (item: string) => item)
        }
        .width('100%')

        // ---------------- 结果 ----------------
        if (this.asking) {
          Row({ space: 10 }) {
            LoadingProgress().width(26).height(26).color('#2F6D5A')
            Text('正在从社区点位中整理推荐…')
              .fontSize(13)
              .fontColor('#71807A')
          }
          .width('100%')
          .padding(14)
          .backgroundColor(GlassTheme.SURFACE)
          .backgroundBlurStyle(BlurStyle.Thin)
          .borderRadius(12)
          .border({ width: 1, color: GlassTheme.BORDER })
        }

        if (this.errorText.length > 0) {
          Column({ space: 8 }) {
            Text('推荐失败')
              .fontSize(14)
              .fontColor('#B33A3A')
            Text(this.errorText)
              .fontSize(13)
              .fontColor('#B33A3A')
            Text('AI 模型高峰期可能限流，稍后再试即可。')
              .fontSize(12)
              .fontColor('#71807A')
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .padding(14)
          .backgroundColor('#CCFDECEC')
          .backgroundBlurStyle(BlurStyle.Thin)
          .borderRadius(12)
          .border({ width: 1, color: '#B3FFFFFF' })
        }

        if (this.recommendation.length > 0) {
          Column({ space: 10 }) {
            Row({ space: 8 }) {
              Text('推荐结果')
                .fontSize(15)
                .fontWeight(FontWeight.Medium)
                .fontColor('#192B2A')
                .layoutWeight(1)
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

            Text(this.recommendation)
              .fontSize(14)
              .lineHeight(24)
              .fontColor('#2A3A34')
              .width('100%')
              .copyOption(CopyOptions.LocalDevice)
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .padding(14)
          .backgroundColor(GlassTheme.SURFACE)
          .backgroundBlurStyle(BlurStyle.Thin)
          .borderRadius(12)
          .border({ width: 1, color: GlassTheme.BORDER })
        }

        if (this.matched.length > 0) {
          Column({ space: 8 }) {
            Text(`文案中提到的 ${this.matched.length} 个点位`)
              .fontSize(13)
              .fontColor('#71807A')
              .width('100%')
            ForEach(this.matched, (item: Spot) => {
              Row({ space: 10 }) {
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
                    .fontColor('#192B2A')
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                  Text(categoryLabel(item.category))
                    .fontSize(11)
                    .fontColor('#71807A')
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Start)
                Text('详情 ›')
                  .fontSize(12)
                  .fontColor('#2F6D5A')
              }
              .width('100%')
              .padding(10)
              .backgroundColor(GlassTheme.SURFACE_SOFT)
              .backgroundBlurStyle(BlurStyle.Thin)
              .borderRadius(10)
              .border({ width: 1, color: GlassTheme.BORDER })
              .onClick(() => {
                this.openDetail(item);
              })
            }, (item: Spot) => String(item.id))
          }
          .width('100%')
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
