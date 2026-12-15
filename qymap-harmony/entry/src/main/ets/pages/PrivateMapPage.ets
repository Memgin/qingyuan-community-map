/**
 * 私人地图详情页：展示某个私人地图里收藏的点位。
 *
 * 对应后端 GET /api/maps/:id/spots —— 只有地图拥有者能读取，
 * 与网页端「我的私人地图」看到的是同一份数据。
 */
import { pasteboard } from '@kit.BasicServicesKit';
import { toast } from '../common/utils/CommonUtil';
import { describeError } from '../common/utils/HttpUtil';
import { goBack, openSpotDetail, readPrivateMapName, readPrivateMapParam } from '../common/utils/NavUtil';
import { Spot } from '../model/SpotModels';
import { CommunityApi } from '../service/CommunityApi';
import { GlassBackdrop, GlassTheme } from '../common/theme/GlassTheme';
import { SpotCard } from '../view/SpotCard';

@Entry
@Component
struct PrivateMapPage {
  @State mapId: number = 0;
  @State mapName: string = '私人地图';
  @State spots: Spot[] = [];
  @State loading: boolean = true;
  @State errorText: string = '';
  @State shareToken: string = '';
  @State collaborators: Record<string, Object>[] = [];
  @State collabInput: string = '';
  @State showCollab: boolean = false;

  aboutToAppear(): void {
    this.mapId = readPrivateMapParam(this.getUIContext());
    this.mapName = readPrivateMapName(this.getUIContext());
    this.load();
  }

  private async load(): Promise<void> {
    this.loading = true;
    this.errorText = '';
    try {
      this.spots = await CommunityApi.listMapSpots(this.mapId);
      this.collaborators = await CommunityApi.listCollaborators(this.mapId);
    } catch (err) {
      this.errorText = describeError(err);
    }
    this.loading = false;
  }

  private async copyShareLink(): Promise<void> {
    try {
      const token: string = await CommunityApi.shareMap(this.mapId);
      this.shareToken = token;
      const url: string = `https://qymap.pages.dev/shared.html?t=${token}`;
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, url);
      await pasteboard.getSystemPasteboard().setData(data);
      toast(this.getUIContext(), '只读分享链接已复制');
    } catch (err) {
      toast(this.getUIContext(), describeError(err));
    }
  }

  private async revokeShare(): Promise<void> {
    try {
      await CommunityApi.revokeShareMap(this.mapId);
      this.shareToken = '';
      toast(this.getUIContext(), '已撤销分享链接');
    } catch (err) {
      toast(this.getUIContext(), describeError(err));
    }
  }

  private async addCollab(): Promise<void> {
    const name: string = this.collabInput.trim();
    if (name.length === 0) {
      toast(this.getUIContext(), '请输入协作者用户名或昵称');
      return;
    }
    try {
      await CommunityApi.addCollaborator(this.mapId, name);
      this.collabInput = '';
      this.collaborators = await CommunityApi.listCollaborators(this.mapId);
      toast(this.getUIContext(), '已添加协作者');
    } catch (err) {
      toast(this.getUIContext(), describeError(err));
    }
  }

  private async removeCollab(userId: number): Promise<void> {
    try {
      await CommunityApi.removeCollaborator(this.mapId, userId);
      this.collaborators = await CommunityApi.listCollaborators(this.mapId);
      toast(this.getUIContext(), '已移除协作者');
    } catch (err) {
      toast(this.getUIContext(), describeError(err));
    }
  }

  private async removeSpot(spotId: number): Promise<void> {
    try {
      await CommunityApi.removeSpotFromMap(this.mapId, spotId);
      this.spots = this.spots.filter((s: Spot) => s.id !== spotId);
      toast(this.getUIContext(), '已从地图移除');
    } catch (err) {
      toast(this.getUIContext(), describeError(err));
    }
  }

  private highlightOnMap(): void {
    if (this.spots.length < 2) {
      toast(this.getUIContext(), '至少需要 2 个点位才能在地图串联高亮');
      return;
    }
    AppStorage.setOrCreate('routeSpotIds', this.spots.map((s: Spot) => s.id).join(','));
    toast(this.getUIContext(), '已同步到首页地图');
    goBack(this.getUIContext());
  }

  private async moveToTrash(): Promise<void> {
    try {
      await CommunityApi.deleteMap(this.mapId, false);
      toast(this.getUIContext(), '已移入回收站（30 天内可恢复）');
      goBack(this.getUIContext());
    } catch (err) {
      toast(this.getUIContext(), describeError(err));
    }
  }

  build() {
    Stack() {
      GlassBackdrop()

      Column() {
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
        Column({ space: 2 }) {
          Text(this.mapName)
            .fontSize(17)
            .fontWeight(FontWeight.Medium)
            .fontColor('#192B2A')
          Text('PRIVATE MAP')
            .fontSize(10)
            .fontColor('#9AA6A0')
            .letterSpacing(2)
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
        Text('↻')
          .fontSize(18)
          .fontColor('#2F6D5A')
          .padding(6)
          .onClick(() => {
            this.load();
          })
      }
      .width('100%')
      .padding({ left: 8, right: 12, top: 10, bottom: 10 })
      .backgroundColor(GlassTheme.SURFACE_STRONG)
      .backgroundEffect(GlassTheme.BAR_EFFECT)
      .border({ width: { bottom: 1 }, color: GlassTheme.BORDER_SOFT })

      // 快捷操作条：分享 / 协作 / 地图高亮 / 回收站
      Row({ space: 6 }) {
        Button('分享')
          .fontSize(12)
          .height(30)
          .layoutWeight(1)
          .backgroundColor('#2F6D5A')
          .fontColor('#FFFFFF')
          .onClick(() => { this.copyShareLink(); })
        if (this.shareToken.length > 0) {
          Button('撤销分享')
            .fontSize(12)
            .height(30)
            .backgroundColor('#FFFFFF')
            .fontColor('#B33A3A')
            .border({ width: 1, color: '#FECACA' })
            .onClick(() => { this.revokeShare(); })
        }
        Button(this.showCollab ? '收起协作' : `协作(${this.collaborators.length})`)
          .fontSize(12)
          .height(30)
          .layoutWeight(1)
          .backgroundColor('#FFFFFF')
          .fontColor('#2F6D5A')
          .border({ width: 1, color: GlassTheme.BORDER })
          .onClick(() => { this.showCollab = !this.showCollab; })
        Button('地图高亮')
          .fontSize(12)
          .height(30)
          .layoutWeight(1)
          .backgroundColor('#E8F1FC')
          .fontColor('#1B4A8A')
          .onClick(() => { this.highlightOnMap(); })
        Button('删图')
          .fontSize(12)
          .height(30)
          .backgroundColor('#FDECEC')
          .fontColor('#B33A3A')
          .onClick(() => { this.moveToTrash(); })
      }
      .width('100%')
      .padding({ left: 12, right: 12, top: 8, bottom: 8 })

      if (this.showCollab) {
        Column({ space: 8 }) {
          Row({ space: 8 }) {
            TextInput({ text: this.collabInput, placeholder: '输入协作者用户名或昵称' })
              .height(34)
              .fontSize(12)
              .layoutWeight(1)
              .backgroundColor('#FFFFFF')
              .borderRadius(8)
              .onChange((v: string) => { this.collabInput = v; })
            Button('添加')
              .fontSize(12)
              .height(34)
              .backgroundColor('#2F6D5A')
              .fontColor('#FFFFFF')
              .onClick(() => { this.addCollab(); })
          }
          .width('100%')

          ForEach(this.collaborators, (c: Record<string, Object>, idx: number) => {
            Row() {
              Text(`${String(c['nickname'] ?? c['username'] ?? '协作者')} (${String(c['role'] ?? 'editor')})`)
                .fontSize(12)
                .fontColor('#192B2A')
                .layoutWeight(1)
              Text('移除')
                .fontSize(11)
                .fontColor('#B33A3A')
                .onClick(() => {
                  this.removeCollab(Number(c['user_id'] ?? c['id'] ?? 0));
                })
            }
            .width('100%')
            .padding({ top: 4, bottom: 4 })
          }, (c: Record<string, Object>, idx: number) => `${idx}-${String(c['user_id'] ?? c['id'] ?? idx)}`)
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 8, bottom: 8 })
        .backgroundColor(GlassTheme.SURFACE_SOFT)
        .backgroundEffect(GlassTheme.SOFT_EFFECT)
      }

      if (this.loading) {
        Column() {
          LoadingProgress().width(36).height(36).color('#2F6D5A')
          Text('正在加载收藏…')
            .fontSize(13)
            .fontColor('#71807A')
            .margin({ top: 10 })
        }
        .width('100%')
        .layoutWeight(1)
        .justifyContent(FlexAlign.Center)
      } else if (this.errorText.length > 0) {
        Column({ space: 12 }) {
          Text(this.errorText)
            .fontSize(13)
            .fontColor('#B33A3A')
            .textAlign(TextAlign.Center)
          Button('重试')
            .fontSize(14)
            .backgroundColor('#2F6D5A')
            .onClick(() => {
              this.load();
            })
        }
        .width('100%')
        .layoutWeight(1)
        .justifyContent(FlexAlign.Center)
        .padding(24)
      } else if (this.spots.length === 0) {
        Column({ space: 10 }) {
          Text('这张私人地图还是空的')
            .fontSize(15)
            .fontColor('#192B2A')
          Text('在点位详情页点「收藏」，就能把地点放进这里。')
            .fontSize(13)
            .fontColor('#71807A')
            .textAlign(TextAlign.Center)
        }
        .width('100%')
        .layoutWeight(1)
        .justifyContent(FlexAlign.Center)
        .padding(24)
      } else {
        List({ space: 10 }) {
          ForEach(this.spots, (item: Spot) => {
            ListItem() {
              Column({ space: 4 }) {
                SpotCard({
                  spot: item,
                  showStatus: false,
                  onOpen: (spot: Spot) => {
                    openSpotDetail(this.getUIContext(), spot);
                  },
                  onLike: (spot: Spot) => {
                    toast(this.getUIContext(), '请到点位详情页点赞');
                  }
                })
                Row() {
                  Text('从这张地图移除')
                    .fontSize(11)
                    .fontColor('#B33A3A')
                    .padding({ left: 8, right: 8, top: 4, bottom: 4 })
                    .onClick(() => {
                      this.removeSpot(item.id);
                    })
                }
                .width('100%')
                .justifyContent(FlexAlign.End)
              }
            }
          }, (item: Spot) => `pm-${item.id}`)
        }
        .width('100%')
        .layoutWeight(1)
        .padding(16)
        .scrollBar(BarState.Off)
      }
    }
      .width('100%')
      .height('100%')
      .backgroundColor(Color.Transparent)
    }
    .width('100%')
    .height('100%')
  }
}
