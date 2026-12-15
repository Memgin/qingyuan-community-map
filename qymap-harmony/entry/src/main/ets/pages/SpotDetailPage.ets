/**
 * 点位详情页。
 *
 * 数据由上一页通过 router params 传入（见 NavUtil.spotToJson），
 * 页面负责点赞、举报、收藏到私人地图、导航等交互。
 */
import { common } from '@kit.AbilityKit';
import {
  categoryColor,
  categoryIcon,
  categoryLabel,
  navigationUrl,
  statusLabel
} from '../common/constants/AppConstants';
import { toast, relativeTime, distanceMeters, formatDistance } from '../common/utils/CommonUtil';
import { describeError } from '../common/utils/HttpUtil';
import { goBack, openLogin, readSpotParam } from '../common/utils/NavUtil';
import { openExternalUrl } from '../common/utils/AbilityUtil';
import { locateOnce } from '../common/utils/LocationUtil';
import { Session } from '../common/utils/Session';
import { PickedImage, pickOneImage } from '../common/utils/ImageUtil';
import { LikeResult, PrivateMap, ReviewListResult, ReviewStats, Spot, SpotPhoto, SpotReview } from '../model/SpotModels';
import { CommunityApi } from '../service/CommunityApi';
import { GlassBackdrop, GlassTheme } from '../common/theme/GlassTheme';
import { CommunityAtlas } from '../view/CommunityAtlas';

@Entry
@Component
struct SpotDetailPage {
  @State spot: Spot = new Spot();
  @State maps: PrivateMap[] = [];
  @State showReport: boolean = false;
  @State showMapPicker: boolean = false;
  @State reportReason: string = '';
  @State busy: boolean = false;
  @State distanceText: string = '';
  @State distanceLoading: boolean = false;
  @State photos: SpotPhoto[] = [];
  @State photoBusy: boolean = false;
  @State reviews: SpotReview[] = [];
  @State reviewStats: ReviewStats = new ReviewStats();
  @State reviewRating: number = 5;
  @State reviewContent: string = '';
  @State reviewAnonymous: boolean = false;
  @State reviewBusy: boolean = false;
  @State myReviewId: number = 0;

  aboutToAppear(): void {
    this.spot = readSpotParam(this.getUIContext());
    this.loadPhotos();
    this.loadReviews();
  }

  private async loadReviews(): Promise<void> {
    try {
      const result: ReviewListResult = await CommunityApi.listSpotReviews(this.spot.id);
      this.reviews = result.reviews;
      this.reviewStats = result.stats;
      const mine: SpotReview | undefined = result.reviews.find((r: SpotReview) => r.isMine);
      if (mine !== undefined) {
        this.myReviewId = mine.id;
        this.reviewRating = mine.rating;
        this.reviewContent = mine.content;
        this.reviewAnonymous = mine.anonymous;
      } else {
        this.myReviewId = 0;
      }
    } catch {
      // 点评加载失败不阻塞详情展示
    }
  }

  private async submitReview(): Promise<void> {
    if (this.reviewBusy) {
      return;
    }
    if (!Session.isLoggedIn()) {
      toast(this.getUIContext(), '请先登录后再发表点评');
      openLogin(this.getUIContext());
      return;
    }
    const text: string = this.reviewContent.trim();
    if (text.length < 2) {
      toast(this.getUIContext(), '点评内容至少 2 个字');
      return;
    }
    this.reviewBusy = true;
    try {
      await CommunityApi.upsertSpotReview(this.spot.id, this.reviewRating, text, this.reviewAnonymous);
      toast(this.getUIContext(), this.myReviewId > 0 ? '点评已修改' : '点评已发表');
      await this.loadReviews();
    } catch (err) {
      toast(this.getUIContext(), describeError(err));
    }
    this.reviewBusy = false;
  }

  private async removeMyReview(reviewId: number): Promise<void> {
    if (this.reviewBusy) {
      return;
    }
    this.reviewBusy = true;
    try {
      await CommunityApi.deleteReview(reviewId);
      this.myReviewId = 0;
      this.reviewRating = 5;
      this.reviewContent = '';
      this.reviewAnonymous = false;
      toast(this.getUIContext(), '点评已删除');
      await this.loadReviews();
    } catch (err) {
      toast(this.getUIContext(), describeError(err));
    }
    this.reviewBusy = false;
  }

  private async loadPhotos(): Promise<void> {
    try {
      this.photos = await CommunityApi.listSpotPhotos(this.spot.id);
    } catch {
      // 照片墙加载失败不打扰主流程
    }
  }

  /** 补充照片：选图 → 上传 R2 → 追加到照片墙（任何登录用户都可以） */
  private async addPhoto(): Promise<void> {
    if (this.photoBusy) {
      return;
    }
    if (!Session.isLoggedIn()) {
      toast(this.getUIContext(), '请先登录后再补充照片');
      openLogin(this.getUIContext());
      return;
    }
    this.photoBusy = true;
    try {
      const image: PickedImage | null = await pickOneImage();
      if (image === null) {
        this.photoBusy = false;
        return;
      }
      const url: string = await CommunityApi.uploadImage(image.bytes, image.contentType);
      await CommunityApi.addSpotPhoto(this.spot.id, url);
      toast(this.getUIContext(), '照片已补充到点位');
      this.photos = await CommunityApi.listSpotPhotos(this.spot.id);
    } catch (err) {
      toast(this.getUIContext(), describeError(err));
    }
    this.photoBusy = false;
  }

  private async removePhoto(photo: SpotPhoto): Promise<void> {
    try {
      await CommunityApi.deletePhoto(photo.id);
      this.photos = await CommunityApi.listSpotPhotos(this.spot.id);
      toast(this.getUIContext(), '照片已删除');
    } catch (err) {
      toast(this.getUIContext(), describeError(err));
    }
  }

  private async like(): Promise<void> {
    if (this.busy) {
      return;
    }
    this.busy = true;
    try {
      const result: LikeResult = await CommunityApi.likeSpot(this.spot.id);
      this.spot.likes = result.likes;
      this.spot.liked = result.liked;
      toast(this.getUIContext(), result.message.length > 0 ? result.message : '点赞成功');
    } catch (err) {
      toast(this.getUIContext(), describeError(err));
    }
    this.busy = false;
  }

  private async submitReport(): Promise<void> {
    const reason: string = this.reportReason.trim();
    if (reason.length < 2 || reason.length > 200) {
      toast(this.getUIContext(), '举报原因需为 2-200 个字符');
      return;
    }
    try {
      const message: string = await CommunityApi.reportSpot(this.spot.id, reason);
      this.showReport = false;
      this.reportReason = '';
      toast(this.getUIContext(), message);
    } catch (err) {
      toast(this.getUIContext(), describeError(err));
    }
  }

  private async openMapPicker(): Promise<void> {
    if (!Session.isLoggedIn()) {
      toast(this.getUIContext(), '请先登录后再收藏');
      openLogin(this.getUIContext());
      return;
    }
    try {
      this.maps = await CommunityApi.listMaps();
    } catch (err) {
      toast(this.getUIContext(), describeError(err));
      return;
    }
    if (this.maps.length === 0) {
      toast(this.getUIContext(), '还没有私人地图，请到「我的」页面创建');
      return;
    }
    this.showMapPicker = true;
  }

  private async addToMap(item: PrivateMap): Promise<void> {
    try {
      await CommunityApi.addSpotToMap(item.id, this.spot.id);
      this.showMapPicker = false;
      toast(this.getUIContext(), `已收藏到「${item.name}」`);
    } catch (err) {
      toast(this.getUIContext(), describeError(err));
    }
  }

  private async navigate(): Promise<void> {
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    const ok: boolean = await openExternalUrl(context,
      navigationUrl(this.spot.name, this.spot.lat, this.spot.lng));
    if (!ok) {
      toast(this.getUIContext(), '未找到可用的地图应用');
    }
  }

  /** 计算当前位置到该点位的直线距离（Location Kit） */
  private async measureDistance(): Promise<void> {
    this.distanceLoading = true;
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    const geo = await locateOnce(context);
    this.distanceLoading = false;
    if (!geo.ok) {
      toast(this.getUIContext(), geo.message);
      return;
    }
    const meters: number = distanceMeters(geo.lat, geo.lng, this.spot.lat, this.spot.lng);
    this.distanceText = `距你约 ${formatDistance(meters)}`;
  }

  @Builder
  infoRow(label: string, value: string) {
    Row({ space: 10 }) {
      Text(label)
        .fontSize(12)
        .fontColor('#9AA6A0')
        .width(56)
      Text(value)
        .fontSize(13)
        .fontColor('#2A3A34')
        .layoutWeight(1)
    }
    .width('100%')
    .alignItems(VerticalAlign.Top)
  }

  build() {
    Stack() {
      GlassBackdrop()

      Column() {
      // ---------------- 顶栏 ----------------
      Row({ space: 10 }) {
        Text('‹')
          .fontSize(24)
          .fontColor('#192B2A')
          .width(32)
          .height(32)
          .textAlign(TextAlign.Center)
          .onClick(() => {
            goBack(this.getUIContext());
          })
        Text('点位详情')
          .fontSize(17)
          .fontWeight(FontWeight.Medium)
          .fontColor('#192B2A')
          .layoutWeight(1)
        Text(this.spot.liked ? '♥' : '♡')
          .fontSize(20)
          .fontColor(this.spot.liked ? '#EB765E' : '#9AA6A0')
          .padding(6)
          .onClick(() => {
            this.like();
          })
      }
      .width('100%')
      .padding({ left: 8, right: 12, top: 10, bottom: 10 })
      .backgroundColor(GlassTheme.SURFACE_STRONG)
      .backgroundEffect(GlassTheme.BAR_EFFECT)
      .border({ width: { bottom: 1 }, color: GlassTheme.BORDER_SOFT })

      Scroll() {
        Column({ space: 14 }) {
          // ---------------- 配图 ----------------
          if (this.spot.imageUrl.length > 0) {
            Image(this.spot.imageUrl)
              .width('100%')
              .height(200)
              .objectFit(ImageFit.Cover)
              .borderRadius(16)
              .alt($r('app.media.startIcon'))
          }

          // ---------------- 社区照片墙 ----------------
          Column({ space: 10 }) {
            Row() {
              Text('社区照片')
                .fontSize(15)
                .fontWeight(FontWeight.Medium)
                .fontColor('#192B2A')
                .layoutWeight(1)
              Text(`${this.photos.length} 张`)
                .fontSize(12)
                .fontColor('#71807A')
            }
            .width('100%')

            if (this.photos.length > 0) {
              Swiper() {
                ForEach(this.photos, (photo: SpotPhoto) => {
                  Column({ space: 4 }) {
                    Stack({ alignContent: Alignment.TopEnd }) {
                      Image(photo.url)
                        .width('100%')
                        .height(180)
                        .borderRadius(12)
                        .objectFit(ImageFit.Cover)
                        .alt($r('app.media.startIcon'))
                      if (Session.isLoggedIn() && photo.userId === Session.getUserId()) {
                        Text('×')
                          .fontSize(14)
                          .fontColor('#FFFFFF')
                          .width(24)
                          .height(24)
                          .textAlign(TextAlign.Center)
                          .backgroundColor('rgba(25,43,42,0.72)')
                          .borderRadius(12)
                          .margin({ top: 6, right: 6 })
                          .onClick(() => {
                            this.removePhoto(photo);
                          })
                      }
                    }
                    Text(photo.username.length > 0 ? `@${photo.username}` : '社区成员')
                      .fontSize(10)
                      .fontColor('#9AA6A0')
                      .maxLines(1)
                  }
                  .width('100%')
                  .alignItems(HorizontalAlign.Start)
                }, (photo: SpotPhoto) => `${photo.id}-${photo.url}`)
              }
              .width('100%')
              .autoPlay(this.photos.length > 1)
              .interval(4000)
              .indicator(this.photos.length > 1)
              .loop(this.photos.length > 1)
            } else {
              Text('还没有人补充照片，你的实地照片对别人很有用')
                .fontSize(12)
                .fontColor('#9AA6A0')
                .width('100%')
            }

            Button(this.photoBusy ? '上传中…' : '＋ 补充照片')
              .fontSize(13)
              .height(38)
              .width('100%')
              .backgroundColor(GlassTheme.SURFACE_SOFT)
              .backgroundEffect(GlassTheme.SOFT_EFFECT)
              .fontColor('#2F6D5A')
              .border({ width: 1, color: '#2F6D5A' })
              .enabled(!this.photoBusy)
              .onClick(() => {
                this.addPhoto();
              })
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .padding(16)
          .backgroundColor(GlassTheme.SURFACE)
          .backgroundEffect(GlassTheme.CARD_EFFECT)
          .borderRadius(16)
          .border({ width: 1, color: GlassTheme.BORDER })
          .shadow({ radius: 16, color: GlassTheme.SHADOW, offsetY: 6 })

          // ---------------- 标题区 ----------------
          Column({ space: 10 }) {
            Row({ space: 10 }) {
              Text(categoryIcon(this.spot.category))
                .fontSize(13)
                .fontColor('#FFFFFF')
                .textAlign(TextAlign.Center)
                .width(24)
                .height(24)
                .borderRadius(12)
                .backgroundColor(categoryColor(this.spot.category))
              Text(this.spot.name)
                .fontSize(21)
                .fontWeight(FontWeight.Bold)
                .fontColor('#192B2A')
                .layoutWeight(1)
            }
            .width('100%')

            Text(this.spot.description)
              .fontSize(14)
              .lineHeight(23)
              .fontColor('#4A5A54')
              .width('100%')

            Row({ space: 8 }) {
              Text(categoryLabel(this.spot.category))
                .fontSize(11)
                .fontColor(categoryColor(this.spot.category))
                .padding({ left: 9, right: 9, top: 3, bottom: 3 })
                .backgroundColor('#FFFDF8')
                .borderRadius(9)
                .border({ width: 1, color: categoryColor(this.spot.category) })
              Text(statusLabel(this.spot.status))
                .fontSize(11)
                .fontColor('#2F6D5A')
                .padding({ left: 9, right: 9, top: 3, bottom: 3 })
                .backgroundColor('#E7F1EC')
                .borderRadius(9)
              if (this.spot.createdAt.length > 0) {
                Text(relativeTime(this.spot.createdAt))
                  .fontSize(11)
                  .fontColor('#9AA6A0')
              }
            }
            .width('100%')
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .padding(16)
          .backgroundColor(GlassTheme.SURFACE)
          .backgroundEffect(GlassTheme.CARD_EFFECT)
          .borderRadius(16)
          .border({ width: 1, color: GlassTheme.BORDER })
          .shadow({ radius: 16, color: GlassTheme.SHADOW, offsetY: 6 })

          // ---------------- 位置信息 ----------------
          Column({ space: 10 }) {
            this.infoRow('地址', this.spot.address)
            this.infoRow('坐标', `${this.spot.lat.toFixed(6)}, ${this.spot.lng.toFixed(6)}`)
            this.infoRow('点赞', `${this.spot.likes} 次`)

            Row({ space: 8 }) {
              Text(this.distanceText.length > 0 ? this.distanceText : '计算到我这里的距离')
                .fontSize(12)
                .fontColor('#2F6D5A')
                .layoutWeight(1)
              if (this.distanceLoading) {
                LoadingProgress().width(18).height(18).color('#2F6D5A')
              } else {
                Text('计算')
                  .fontSize(12)
                  .fontColor('#2F6D5A')
              }
            }
            .width('100%')
            .padding(10)
            .backgroundColor('#E7F1EC')
            .borderRadius(10)
            .onClick(() => {
              this.measureDistance();
            })

            // 单点位定位示意图
            Column() {
              CommunityAtlas({
                spots: [this.spot],
                selectedId: this.spot.id,
                onPick: (spot: Spot) => {
                }
              })
            }
            .width('100%')
            .height(160)
            .borderRadius(12)
            .clip(true)
            .border({ width: 1, color: '#DCE1D9' })
          }
          .width('100%')
          .padding(16)
          .backgroundColor(GlassTheme.SURFACE)
          .backgroundEffect(GlassTheme.CARD_EFFECT)
          .borderRadius(16)
          .border({ width: 1, color: GlassTheme.BORDER })
          .shadow({ radius: 16, color: GlassTheme.SHADOW, offsetY: 6 })

          // ---------------- 操作 ----------------
          Row({ space: 10 }) {
            Button(this.spot.liked ? '♥ 已点赞' : '♡ 点赞')
              .fontSize(14)
              .height(42)
              .layoutWeight(1)
              .backgroundColor(this.spot.liked ? '#EB765E' : '#2F6D5A')
              .fontColor('#FFFFFF')
              .enabled(!this.busy)
              .onClick(() => {
                this.like();
              })
            Button('导航')
              .fontSize(14)
              .height(42)
              .layoutWeight(1)
              .backgroundColor(GlassTheme.SURFACE_SOFT)
              .backgroundEffect(GlassTheme.SOFT_EFFECT)
              .fontColor('#2F6D5A')
              .border({ width: 1, color: '#2F6D5A' })
              .onClick(() => {
                this.navigate();
              })
            Button('收藏')
              .fontSize(14)
              .height(42)
              .layoutWeight(1)
              .backgroundColor(GlassTheme.SURFACE_SOFT)
              .backgroundEffect(GlassTheme.SOFT_EFFECT)
              .fontColor('#2F6D5A')
              .border({ width: 1, color: '#2F6D5A' })
              .onClick(() => {
                this.showMapPicker ? this.showMapPicker = false : this.openMapPicker();
              })
          }
          .width('100%')

          // ---------------- 收藏选择 ----------------
          if (this.showMapPicker) {
            Column({ space: 8 }) {
              Text('选择要收藏到的私人地图')
                .fontSize(13)
                .fontColor('#71807A')
                .width('100%')
              ForEach(this.maps, (item: PrivateMap) => {
                Row({ space: 8 }) {
                  Text('☆').fontSize(14).fontColor('#F2C75B')
                  Text(item.name)
                    .fontSize(14)
                    .fontColor('#192B2A')
                    .layoutWeight(1)
                  Text('收藏 ›')
                    .fontSize(12)
                    .fontColor('#2F6D5A')
                }
                .width('100%')
                .padding(10)
                .backgroundColor(GlassTheme.SURFACE_SOFT)
                .backgroundEffect(GlassTheme.SOFT_EFFECT)
                .borderRadius(10)
                .border({ width: 1, color: GlassTheme.BORDER_SOFT })
                .onClick(() => {
                  this.addToMap(item);
                })
              }, (item: PrivateMap) => String(item.id))
            }
            .width('100%')
            .padding(14)
            .backgroundColor(GlassTheme.SURFACE)
            .backgroundEffect(GlassTheme.CARD_EFFECT)
            .borderRadius(14)
            .border({ width: 1, color: GlassTheme.BORDER_SOFT })
          }

          // ---------------- 社区点评 ----------------
          Column({ space: 10 }) {
            Row() {
              Text('社区点评')
                .fontSize(15)
                .fontWeight(FontWeight.Medium)
                .fontColor('#192B2A')
                .layoutWeight(1)
              if (this.reviewStats.count > 0 && this.reviewStats.hasAverage) {
                Text(`★ ${this.reviewStats.average.toFixed(1)} · ${this.reviewStats.count} 条`)
                  .fontSize(13)
                  .fontColor('#D97706')
                  .fontWeight(FontWeight.Medium)
              } else {
                Text('暂无评分')
                  .fontSize(12)
                  .fontColor('#71807A')
              }
            }
            .width('100%')

            // 写/改点评表单
            if (Session.isLoggedIn()) {
              Column({ space: 8 }) {
                Row({ space: 6 }) {
                  Text('评分：')
                    .fontSize(13)
                    .fontColor('#4A5A54')
                  ForEach([1, 2, 3, 4, 5], (star: number) => {
                    Text(star <= this.reviewRating ? '★' : '☆')
                      .fontSize(22)
                      .fontColor(star <= this.reviewRating ? '#F59E0B' : '#C4CDC8')
                      .onClick(() => {
                        this.reviewRating = star;
                      })
                  }, (star: number) => String(star))
                }
                .width('100%')

                TextArea({ text: this.reviewContent, placeholder: '说说这家店的味道、环境、服务…（至少 2 字）' })
                  .height(76)
                  .fontSize(13)
                  .backgroundColor(GlassTheme.SURFACE_SOFT)
                  .backgroundEffect(GlassTheme.SOFT_EFFECT)
                  .borderRadius(10)
                  .border({ width: 1, color: GlassTheme.BORDER_SOFT })
                  .onChange((value: string) => {
                    this.reviewContent = value;
                  })

                Row() {
                  Row({ space: 6 }) {
                    Checkbox({ name: 'anon' })
                      .select(this.reviewAnonymous)
                      .selectedColor('#2F6D5A')
                      .onChange((checked: boolean) => {
                        this.reviewAnonymous = checked;
                      })
                    Text('匿名点评')
                      .fontSize(12)
                      .fontColor('#5B6B64')
                  }
                  .layoutWeight(1)

                  Button(this.reviewBusy ? '提交中…' : (this.myReviewId > 0 ? '保存修改' : '发表点评'))
                    .fontSize(13)
                    .height(34)
                    .backgroundColor('#2F6D5A')
                    .fontColor('#FFFFFF')
                    .enabled(!this.reviewBusy)
                    .onClick(() => {
                      this.submitReview();
                    })
                }
                .width('100%')
              }
              .width('100%')
              .padding(12)
              .backgroundColor(GlassTheme.SURFACE_SOFT)
              .backgroundEffect(GlassTheme.SOFT_EFFECT)
              .borderRadius(12)
              .border({ width: 1, color: GlassTheme.BORDER_SOFT })
            } else {
              Row() {
                Text('登录后即可发表点评（支持匿名）')
                  .fontSize(12)
                  .fontColor('#71807A')
                  .layoutWeight(1)
                Button('去登录')
                  .fontSize(12)
                  .height(30)
                  .backgroundColor('#2F6D5A')
                  .fontColor('#FFFFFF')
                  .onClick(() => {
                    openLogin(this.getUIContext());
                  })
              }
              .width('100%')
              .padding(10)
              .backgroundColor('#FFFFFFAA')
              .borderRadius(10)
            }

            // 点评列表
            if (this.reviews.length === 0) {
              Text('还没有点评，来抢沙发吧')
                .fontSize(12)
                .fontColor('#9AA6A0')
                .width('100%')
                .padding({ top: 4, bottom: 4 })
            } else {
              ForEach(this.reviews, (item: SpotReview) => {
                Column({ space: 6 }) {
                  Row({ space: 8 }) {
                    Text(item.anonymous ? '匿' : item.authorName.substring(0, 1))
                      .fontSize(12)
                      .fontColor('#FFFFFF')
                      .textAlign(TextAlign.Center)
                      .width(26)
                      .height(26)
                      .borderRadius(13)
                      .backgroundColor(item.anonymous ? '#9AA6A0' : '#2F6D5A')
                    Column({ space: 2 }) {
                      Text(item.authorName)
                        .fontSize(13)
                        .fontWeight(FontWeight.Medium)
                        .fontColor('#192B2A')
                      Text('★'.repeat(item.rating) + '☆'.repeat(Math.max(0, 5 - item.rating)))
                        .fontSize(11)
                        .fontColor('#F59E0B')
                    }
                    .alignItems(HorizontalAlign.Start)
                    .layoutWeight(1)

                    Text(relativeTime(item.createdAt))
                      .fontSize(11)
                      .fontColor('#9AA6A0')

                    if (item.isMine) {
                      Text('删除')
                        .fontSize(11)
                        .fontColor('#B33A3A')
                        .padding({ left: 6, right: 2, top: 2, bottom: 2 })
                        .onClick(() => {
                          this.removeMyReview(item.id);
                        })
                    }
                  }
                  .width('100%')

                  Text(item.content)
                    .fontSize(13)
                    .fontColor('#3F4F45')
                    .width('100%')
                    .lineHeight(19)
                }
                .width('100%')
                .padding(10)
                .backgroundColor(GlassTheme.SURFACE_SOFT)
                .backgroundEffect(GlassTheme.SOFT_EFFECT)
                .borderRadius(10)
                .border({ width: 1, color: GlassTheme.BORDER_SOFT })
              }, (item: SpotReview) => `${item.id}-${item.rating}-${item.content}-${item.anonymous}`)
            }
          }
          .width('100%')
          .padding(14)
          .backgroundColor(GlassTheme.SURFACE)
          .backgroundEffect(GlassTheme.CARD_EFFECT)
          .borderRadius(14)
          .border({ width: 1, color: GlassTheme.BORDER })

          // ---------------- 举报 ----------------
          if (this.showReport) {
            Column({ space: 10 }) {
              Text('举报这个点位')
                .fontSize(13)
                .fontColor('#71807A')
                .width('100%')
              TextInput({ text: this.reportReason, placeholder: '说明原因（2-200 字）' })
                .height(40)
                .fontSize(13)
                .backgroundColor(GlassTheme.SURFACE_SOFT)
                .backgroundEffect(GlassTheme.SOFT_EFFECT)
                .borderRadius(10)
                .border({ width: 1, color: GlassTheme.BORDER_SOFT })
                .onChange((value: string) => {
                  this.reportReason = value;
                })
              Row({ space: 10 }) {
                Button('取消')
                  .fontSize(13)
                  .height(36)
                  .layoutWeight(1)
                  .backgroundColor(GlassTheme.SURFACE_SOFT)
                  .backgroundEffect(GlassTheme.SOFT_EFFECT)
                  .fontColor('#71807A')
                  .border({ width: 1, color: GlassTheme.BORDER_SOFT })
                  .onClick(() => {
                    this.showReport = false;
                  })
                Button('提交举报')
                  .fontSize(13)
                  .height(36)
                  .layoutWeight(1)
                  .backgroundColor('#B33A3A')
                  .fontColor('#FFFFFF')
                  .onClick(() => {
                    this.submitReport();
                  })
              }
              .width('100%')
            }
            .width('100%')
            .padding(14)
            .backgroundColor('#FDECEC')
            .borderRadius(14)
          } else {
            Text('位置纠偏（用当前定位上报）')
              .fontSize(12)
              .fontColor('#2F6D5A')
              .width('100%')
              .textAlign(TextAlign.Center)
              .padding(6)
              .onClick(async () => {
                if (!Session.isLoggedIn()) {
                  toast(this.getUIContext(), '请先登录后再提交纠偏');
                  openLogin(this.getUIContext());
                  return;
                }
                const loc = await locateOnce(this.getUIContext().getHostContext() as common.UIAbilityContext);
                if (!loc.ok) {
                  toast(this.getUIContext(), loc.message);
                  return;
                }
                try {
                  await CommunityApi.submitCorrection(this.spot.id, loc.lat, loc.lng, '鸿蒙端现场定位纠偏');
                  toast(this.getUIContext(), '已提交位置纠偏，等待管理员确认');
                } catch (err) {
                  toast(this.getUIContext(), describeError(err));
                }
              })
            Text('举报不实或违规内容')
              .fontSize(12)
              .fontColor('#9AA6A0')
              .width('100%')
              .textAlign(TextAlign.Center)
              .padding(10)
              .onClick(() => {
                this.showReport = true;
              })
          }
        }
        .width('100%')
        .padding(16)
      }
      .layoutWeight(1)
      .scrollBar(BarState.Off)
    }
      .width('100%')
      .height('100%')
      .backgroundColor(Color.Transparent)
    }
    .width('100%')
    .height('100%')
  }
}
