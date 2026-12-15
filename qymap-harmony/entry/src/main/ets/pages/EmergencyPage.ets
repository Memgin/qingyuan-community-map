/**
 * 应急地图与求助页：
 * - 一键定位 + 搜索附近警察局 / 医院 / 消防 / 避难所并支持一键导航；
 * - 110 / 120 / 119 一键拨号；
 * - 紧急联系人管理（仅存本机 Preferences）；
 * - SOS 求助文本（自动附带高德定位链接）+ 一键复制。
 */
import { common } from '@kit.AbilityKit';
import { pasteboard } from '@kit.BasicServicesKit';
import { MAP_CENTER_LAT, MAP_CENTER_LNG, navigationUrl } from '../common/constants/AppConstants';
import { GlassBackdrop, GlassTheme } from '../common/theme/GlassTheme';
import { openExternalUrl } from '../common/utils/AbilityUtil';
import { distanceMeters, formatDistance, toast } from '../common/utils/CommonUtil';
import { describeError } from '../common/utils/HttpUtil';
import { locateOnce } from '../common/utils/LocationUtil';
import { goBack } from '../common/utils/NavUtil';
import { PreferenceUtil } from '../common/utils/PreferenceUtil';
import { Place } from '../model/SpotModels';
import { CommunityApi } from '../service/CommunityApi';

interface EmergencyCategory {
  key: string;
  label: string;
  keyword: string;
  color: string;
}

interface EmergencyContact {
  name: string;
  phone: string;
}

const EMERGENCY_CONTACTS_KEY: string = 'emergency_contacts';

const EMERGENCY_CATEGORIES: EmergencyCategory[] = [
  { key: 'police', label: '警察局', keyword: '派出所', color: '#1D4ED8' },
  { key: 'hospital', label: '医院', keyword: '医院', color: '#DC2626' },
  { key: 'fire', label: '消防', keyword: '消防', color: '#EA580C' },
  { key: 'shelter', label: '避难所', keyword: '应急避难场所', color: '#15803D' }
];

@Entry
@Component
struct EmergencyPage {
  @State lat: number = MAP_CENTER_LAT;
  @State lng: number = MAP_CENTER_LNG;
  @State located: boolean = false;
  @State locateStatus: string = '正在获取当前位置…';
  @State activeKey: string = 'hospital';
  @State facilities: Place[] = [];
  @State searching: boolean = false;
  @State contacts: EmergencyContact[] = [];
  @State contactName: string = '';
  @State contactPhone: string = '';

  aboutToAppear(): void {
    this.loadContacts();
    this.locateAndSearch();
  }

  private context(): common.UIAbilityContext {
    return this.getUIContext().getHostContext() as common.UIAbilityContext;
  }

  private loadContacts(): void {
    const raw: string = PreferenceUtil.getString(EMERGENCY_CONTACTS_KEY, '[]');
    try {
      const parsed: EmergencyContact[] = JSON.parse(raw) as EmergencyContact[];
      this.contacts = Array.isArray(parsed) ? parsed : [];
    } catch {
      this.contacts = [];
    }
  }

  private saveContacts(): void {
    PreferenceUtil.putString(EMERGENCY_CONTACTS_KEY, JSON.stringify(this.contacts));
  }

  private async locateAndSearch(): Promise<void> {
    this.locateStatus = '正在定位…';
    const result = await locateOnce(this.context());
    if (result.ok) {
      this.lat = result.lat;
      this.lng = result.lng;
      this.located = true;
      this.locateStatus = `已定位（${result.lat.toFixed(4)}, ${result.lng.toFixed(4)}）`;
    } else {
      this.located = false;
      this.locateStatus = `${result.message}，已使用清远市中心`;
    }
    await this.searchFacilities(this.activeKey);
  }

  private async searchFacilities(key: string): Promise<void> {
    this.activeKey = key;
    const cat: EmergencyCategory | undefined = EMERGENCY_CATEGORIES.find((c: EmergencyCategory) => c.key === key);
    if (cat === undefined) {
      return;
    }
    this.searching = true;
    this.facilities = [];
    try {
      const list: Place[] = await CommunityApi.searchPlaces(cat.keyword, '清远');
      if (this.activeKey !== key) {
        return;
      }
      list.sort((a: Place, b: Place) => {
        const da: number = distanceMeters(this.lat, this.lng, a.lat, a.lng);
        const db: number = distanceMeters(this.lat, this.lng, b.lat, b.lng);
        return da - db;
      });
      this.facilities = list.slice(0, 12);
    } catch (err) {
      if (this.activeKey === key) {
        toast(this.getUIContext(), describeError(err));
      }
    }
    if (this.activeKey === key) {
      this.searching = false;
    }
  }

  private sosMessage(): string {
    if (!this.located) {
      return '【紧急求助】我需要帮助！当前无法获取位置，请通过电话联系我。';
    }
    const url: string = `https://uri.amap.com/marker?position=${this.lng},${this.lat}&name=${encodeURIComponent('我的位置')}`;
    return `【紧急求助】我需要帮助！我的位置：${url}`;
  }

  private async copySos(): Promise<void> {
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, this.sosMessage());
      const board = pasteboard.getSystemPasteboard();
      await board.setData(data);
      toast(this.getUIContext(), '求助信息已复制到剪贴板');
    } catch {
      toast(this.getUIContext(), '复制失败');
    }
  }

  private async dial(phone: string): Promise<void> {
    const ok: boolean = await openExternalUrl(this.context(), `tel:${phone}`);
    if (!ok) {
      toast(this.getUIContext(), `请手动拨打 ${phone}`);
    }
  }

  private addContact(): void {
    const name: string = this.contactName.trim();
    const phone: string = this.contactPhone.trim();
    if (name.length === 0 || phone.length < 3) {
      toast(this.getUIContext(), '请填写联系人姓名与电话');
      return;
    }
    const next: EmergencyContact[] = this.contacts.slice();
    next.push({ name: name, phone: phone });
    this.contacts = next;
    this.contactName = '';
    this.contactPhone = '';
    this.saveContacts();
    toast(this.getUIContext(), '已保存紧急联系人');
  }

  private removeContact(index: number): void {
    const next: EmergencyContact[] = this.contacts.slice();
    next.splice(index, 1);
    this.contacts = next;
    this.saveContacts();
  }

  build() {
    Stack() {
      GlassBackdrop()

      Column() {
        Row() {
          Text('← 返回')
            .fontSize(15)
            .fontColor('#2F6D5A')
            .onClick(() => {
              goBack(this.getUIContext());
            })
          Text('应急地图与求助')
            .fontSize(17)
            .fontWeight(FontWeight.Medium)
            .fontColor('#192B2A')
            .layoutWeight(1)
            .textAlign(TextAlign.Center)
          Text('↻ 定位')
            .fontSize(14)
            .fontColor('#DC2626')
            .onClick(() => {
              this.locateAndSearch();
            })
        }
        .width('100%')
        .height(50)
        .padding({ left: 16, right: 16 })
        .backgroundColor(GlassTheme.SURFACE_STRONG)
        .backgroundEffect(GlassTheme.BAR_EFFECT)
        .border({ width: { bottom: 1 }, color: GlassTheme.BORDER_SOFT })

        Scroll() {
          Column({ space: 14 }) {
            // 一键报警
            Column({ space: 8 }) {
              Text(this.locateStatus)
                .fontSize(12)
                .fontColor('#71807A')
                .width('100%')
              Row({ space: 8 }) {
                Button('110 报警')
                  .fontSize(13)
                  .height(38)
                  .layoutWeight(1)
                  .backgroundColor('#1D4ED8')
                  .fontColor('#FFFFFF')
                  .onClick(() => { this.dial('110'); })
                Button('120 急救')
                  .fontSize(13)
                  .height(38)
                  .layoutWeight(1)
                  .backgroundColor('#DC2626')
                  .fontColor('#FFFFFF')
                  .onClick(() => { this.dial('120'); })
                Button('119 消防')
                  .fontSize(13)
                  .height(38)
                  .layoutWeight(1)
                  .backgroundColor('#EA580C')
                  .fontColor('#FFFFFF')
                  .onClick(() => { this.dial('119'); })
              }
              .width('100%')
            }
            .width('100%')
            .padding(14)
            .backgroundColor('#FEF2F2')
            .borderRadius(14)
            .border({ width: 1, color: '#FECACA' })

            // SOS 文本
            Column({ space: 8 }) {
              Row() {
                Text('一键求助信息（附定位链接）')
                  .fontSize(14)
                  .fontWeight(FontWeight.Medium)
                  .fontColor('#192B2A')
                  .layoutWeight(1)
                Button('复制 SOS')
                  .fontSize(12)
                  .height(30)
                  .backgroundColor('#DC2626')
                  .fontColor('#FFFFFF')
                  .onClick(() => { this.copySos(); })
              }
              .width('100%')
              Text(this.sosMessage())
                .fontSize(12)
                .fontColor('#4A5A54')
                .width('100%')
                .lineHeight(18)
            }
            .width('100%')
            .padding(14)
            .backgroundColor(GlassTheme.SURFACE)
            .backgroundEffect(GlassTheme.CARD_EFFECT)
            .borderRadius(14)
            .border({ width: 1, color: GlassTheme.BORDER })

            // 附近应急设施
            Column({ space: 10 }) {
              Text('附近应急设施')
                .fontSize(15)
                .fontWeight(FontWeight.Medium)
                .fontColor('#192B2A')
                .width('100%')

              Row({ space: 8 }) {
                ForEach(EMERGENCY_CATEGORIES, (cat: EmergencyCategory) => {
                  Button(cat.label)
                    .fontSize(12)
                    .height(32)
                    .layoutWeight(1)
                    .backgroundColor(this.activeKey === cat.key ? cat.color : '#FFFFFF')
                    .fontColor(this.activeKey === cat.key ? '#FFFFFF' : cat.color)
                    .border({ width: 1, color: cat.color })
                    .onClick(() => {
                      this.searchFacilities(cat.key);
                    })
                }, (cat: EmergencyCategory) => cat.key)
              }
              .width('100%')

              if (this.searching) {
                Text('正在搜索附近设施…')
                  .fontSize(12)
                  .fontColor('#71807A')
                  .padding(8)
              } else if (this.facilities.length === 0) {
                Text('暂未找到相关设施')
                  .fontSize(12)
                  .fontColor('#9AA6A0')
                  .padding(8)
              } else {
                ForEach(this.facilities, (place: Place, index: number) => {
                  Row({ space: 8 }) {
                    Column({ space: 2 }) {
                      Text(place.name)
                        .fontSize(14)
                        .fontWeight(FontWeight.Medium)
                        .fontColor('#192B2A')
                        .maxLines(1)
                        .textOverflow({ overflow: TextOverflow.Ellipsis })
                      Text(`${formatDistance(distanceMeters(this.lat, this.lng, place.lat, place.lng))} · ${place.address}`)
                        .fontSize(11)
                        .fontColor('#71807A')
                        .maxLines(1)
                        .textOverflow({ overflow: TextOverflow.Ellipsis })
                    }
                    .alignItems(HorizontalAlign.Start)
                    .layoutWeight(1)

                    Button('导航')
                      .fontSize(12)
                      .height(30)
                      .backgroundColor('#2F6D5A')
                      .fontColor('#FFFFFF')
                      .onClick(() => {
                        openExternalUrl(this.context(), navigationUrl(place.name, place.lat, place.lng));
                      })
                  }
                  .width('100%')
                  .padding(10)
                  .backgroundColor(GlassTheme.SURFACE_SOFT)
                  .backgroundEffect(GlassTheme.SOFT_EFFECT)
                  .borderRadius(10)
                  .border({ width: 1, color: GlassTheme.BORDER_SOFT })
                }, (place: Place, index: number) => `${index}-${place.name}-${place.lat}`)
              }
            }
            .width('100%')
            .padding(14)
            .backgroundColor(GlassTheme.SURFACE)
            .backgroundEffect(GlassTheme.CARD_EFFECT)
            .borderRadius(14)
            .border({ width: 1, color: GlassTheme.BORDER })

            // 紧急联系人
            Column({ space: 10 }) {
              Text('紧急联系人（仅存本机）')
                .fontSize(15)
                .fontWeight(FontWeight.Medium)
                .fontColor('#192B2A')
                .width('100%')

              Row({ space: 8 }) {
                TextInput({ text: this.contactName, placeholder: '姓名' })
                  .height(36)
                  .fontSize(13)
                  .layoutWeight(1)
                  .backgroundColor('#FFFFFF')
                  .borderRadius(8)
                  .onChange((v: string) => { this.contactName = v; })
                TextInput({ text: this.contactPhone, placeholder: '电话' })
                  .height(36)
                  .fontSize(13)
                  .layoutWeight(1.4)
                  .backgroundColor('#FFFFFF')
                  .borderRadius(8)
                  .onChange((v: string) => { this.contactPhone = v; })
                Button('添加')
                  .fontSize(12)
                  .height(36)
                  .backgroundColor('#2F6D5A')
                  .fontColor('#FFFFFF')
                  .onClick(() => { this.addContact(); })
              }
              .width('100%')

              ForEach(this.contacts, (c: EmergencyContact, index: number) => {
                Row({ space: 8 }) {
                  Column({ space: 2 }) {
                    Text(c.name).fontSize(13).fontWeight(FontWeight.Medium).fontColor('#192B2A')
                    Text(c.phone).fontSize(11).fontColor('#71807A')
                  }
                  .alignItems(HorizontalAlign.Start)
                  .layoutWeight(1)

                  Button('拨打')
                    .fontSize(11)
                    .height(28)
                    .backgroundColor('#2F6D5A')
                    .fontColor('#FFFFFF')
                    .onClick(() => { this.dial(c.phone); })
                  Text('删除')
                    .fontSize(11)
                    .fontColor('#B33A3A')
                    .padding(4)
                    .onClick(() => { this.removeContact(index); })
                }
                .width('100%')
                .padding(8)
                .backgroundColor(GlassTheme.SURFACE_SOFT)
                .backgroundEffect(GlassTheme.SOFT_EFFECT)
                .borderRadius(8)
                .border({ width: 1, color: GlassTheme.BORDER_SOFT })
              }, (c: EmergencyContact, index: number) => `${index}-${c.phone}`)
            }
            .width('100%')
            .padding(14)
            .backgroundColor(GlassTheme.SURFACE)
            .backgroundEffect(GlassTheme.CARD_EFFECT)
            .borderRadius(14)
            .border({ width: 1, color: GlassTheme.BORDER })
          }
          .width('100%')
          .padding(16)
        }
        .layoutWeight(1)
        .scrollBar(BarState.Off)
      }
      .width('100%')
      .height('100%')
    }
    .width('100%')
    .height('100%')
  }
}
