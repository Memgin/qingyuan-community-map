/**
 * 地图页：社区点位在地图上的分布。
 *
 * 地图有两套渲染实现，互为兜底：
 * 1. 华为 Map Kit 原生地图（MapComponent）—— 需要先在 AppGallery Connect 开通
 *    「地图服务」并把 client_id 写进 module.json5 的 metadata；
 * 2. 社区示意图（CommunityAtlas）—— 用 Canvas 按真实经纬度投影，无需任何配置，
 *    在没有 client_id 的机器上也能正常展示与交互。
 *
 * 启动后先尝试原生地图，若初始化回调报错或 5 秒内没有回调，则自动降级到示意图，
 * 用户也可以在右上角手动切换。
 */
import { AsyncCallback, BusinessError } from '@kit.BasicServicesKit';
import { common } from '@kit.AbilityKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { map, mapCommon, MapComponent } from '@kit.MapKit';
import { webview } from '@kit.ArkWeb';
import {
  CATEGORIES,
  CategoryInfo,
  MAP_CENTER_LAT,
  MAP_CENTER_LNG,
  MAP_DEFAULT_ZOOM,
  categoryColor,
  categoryIcon,
  categoryLabel,
  categoryPin,
  navigationUrl
} from '../common/constants/AppConstants';
import { toast } from '../common/utils/CommonUtil';
import { locateOnce } from '../common/utils/LocationUtil';
import { openExternalUrl } from '../common/utils/AbilityUtil';
import { openEmergency, openSpotDetail } from '../common/utils/NavUtil';
import { Session } from '../common/utils/Session';
import { PreferenceUtil } from '../common/utils/PreferenceUtil';
import { GlassTheme } from '../common/theme/GlassTheme';
import { Spot, SpotPhoto } from '../model/SpotModels';
import { SpotLoad, SpotRepository } from '../service/SpotRepository';
import { CommunityApi } from '../service/CommunityApi';
import { RoutePlan, RouteSegment, orderRouteSpots, planRoute } from '../service/RouteService';
import { CommunityAtlas } from './CommunityAtlas';

/** 网页地图 → 原生的事件桥：点图钉或底图加载失败时通知 ArkTS */
class MapBridge {
  onPick: (id: number) => void = (id: number): void => {};
  onError: (reason: string) => void = (reason: string): void => {};

  openSpot(id: string): void {
    const num: number = Number(id);
    if (!Number.isNaN(num)) {
      this.onPick(num);
    }
  }

  onMapError(reason: string): void {
    this.onError(reason);
  }
}

/** 传给网页地图的轻量结构（ArkTS 不允许匿名对象字面量） */
interface WebSpot {
  id: number;
  name: string;
  category: string;
  lat: number;
  lng: number;
  address: string;
  description: string;
}

/** 传给网页地图的路线点位结构 */
interface WebRouteSpot {
  lat: number;
  lng: number;
  name: string;
}

const DOMAIN: number = 0x0000;
const TAG: string = 'QyMapTab';

@Component
export struct MapTab {
  /** 由首页传入：当前 Tab 是否可见，切回来时按需刷新 */
  @Prop active: boolean = false;

  /**
   * AI 向导推荐命中的点位 id 串（逗号分隔）。
   * 向导页写入 AppStorage，这里用 StorageLink 双向绑定，
   * 一有推荐结果就自动把地图切到「推荐路线」模式。
   */
  @StorageLink('routeSpotIds') @Watch('onRouteIdsChanged') routeSpotIds: string = '';

  @State spots: Spot[] = [];
  @State shown: Spot[] = [];
  @State category: string = 'all';
  @State selected: Spot | null = null;
  @State loading: boolean = true;
  @State offlineMode: boolean = false;
  @State banner: string = '';
  /** 当前选中图钉的社区照片（点击图钉时异步加载） */
  @State selectedPhotos: SpotPhoto[] = [];
  @State errorText: string = '';
  @State nativeMap: boolean = true;
  /** 原生地图不可用时的第二方案：WebView 加载高德网页地图 */
  @State webMap: boolean = false;
  @State webReady: boolean = false;
  @State locating: boolean = false;
  /** 推荐路线：非空时在地图上叠加路线折线与序号徽标 */
  @State routeOn: boolean = false;
  @State routeSummary: string = '';
  @State routePlanning: boolean = false;

  private controller: map.MapComponentController | null = null;
  private webController: webview.WebviewController = new webview.WebviewController();
  private bridge: MapBridge = new MapBridge();
  private markers: map.Marker[] = [];
  private markerSpots: Spot[] = [];
  /** 路线折线与序号徽标（退出路线时统一清理） */
  private routeLines: map.MapPolyline[] = [];
  private routeBadges: map.Marker[] = [];
  private routeBadgeSpots: Spot[] = [];
  /** 控制器已回调：只说明 MapComponent 初始化成功，不代表瓦片画出来了 */
  private mapReady: boolean = false;
  /**
   * 瓦片真正渲染完成（收到 mapLoad 事件）。
   * 这是判断原生地图是否可用的唯一可靠信号——授权失败时控制器照样会回调成功，
   * 但地图容器永远是空白，只能靠 mapLoad 有没有来区分。
   */
  private mapLoaded: boolean = false;
  private fallbackTimer: number = -1;

  // 缩放控件与定位控件与网页端保持一致（定位权限已在 module.json5 声明）
  private mapOptions: mapCommon.MapOptions = {
    position: {
      target: { latitude: MAP_CENTER_LAT, longitude: MAP_CENTER_LNG },
      zoom: MAP_DEFAULT_ZOOM
    },
    zoomControlsEnabled: true,
    myLocationControlsEnabled: true,
    compassControlsEnabled: true
  };

  private mapCallback: AsyncCallback<map.MapComponentController> =
    (err: BusinessError, controller: map.MapComponentController) => {
      if (!this.nativeMap) {
        return;
      }
      if (err !== undefined && err !== null) {
        hilog.warn(DOMAIN, TAG, 'map init failed: %{public}s', JSON.stringify(err));
        this.fallbackToAtlas('地图初始化失败');
        return;
      }
      this.controller = controller;
      this.mapReady = true;

      // 监听地图真正加载完成：只有收到 mapLoad 才算瓦片能正常渲染
      const events: map.MapEventManager = controller.getEventManager();
      events.on('mapLoad', () => {
        if (!this.nativeMap) {
          return;
        }
        this.mapLoaded = true;
        this.clearFallbackTimer();
        hilog.info(DOMAIN, TAG, 'mapLoad fired, native map is ready');
      });
      // 授权失败 / 网络异常时 SDK 会抛 error，直接降级
      events.on('error', (error: BusinessError) => {
        if (!this.nativeMap) {
          return;
        }
        hilog.warn(DOMAIN, TAG, 'map error: %{public}s', JSON.stringify(error));
        this.fallbackToAtlas('华为地图授权不可用');
      });

      controller.on('markerClick', (marker: map.Marker) => {
        this.onMarkerClick(marker);
      });
      this.syncMarkers();
      // 地图就绪后补画之前挂起的路线
      this.maybeDrawPendingRoute();
    };

  aboutToAppear(): void {
    this.bridge.onPick = (id: number): void => { this.pickSpot(id); };
    this.bridge.onError = (reason: string): void => {
      if (this.webMap) {
        this.fallbackToAtlas(reason);
      }
    };
    // 记住上次可用的地图形态：真机原生可用就不必每次重试，模拟器直接进网页地图或示意图
    const savedMode: string = PreferenceUtil.getString('map_mode', '');
    if (savedMode === 'web') {
      this.nativeMap = false;
      this.webMap = true;
    } else if (savedMode === 'atlas') {
      // 旧版本会把临时降级写成 atlas，启动时重试真实底图。
      this.nativeMap = false;
      this.webMap = true;
    }
    this.load();
    if (this.nativeMap || this.webMap) {
      this.startFallbackTimer();
    }
  }

  /**
   * 调试入口：地图就绪且点位加载完成后，若 AppStorage 已带路线点位则补画。
   * 正常情况下 @Watch 会处理；这里兜住「先有路线、后加载点位」的时序。
   */
  private maybeDrawPendingRoute(): void {
    if (this.routeSpotIds.length === 0) {
      return;
    }
    this.onRouteIdsChanged();
  }

  aboutToDisappear(): void {
    this.clearFallbackTimer();
  }

  /**
   * 原生地图需要 AGC 开通「地图服务」、client_id 与签名证书指纹匹配。
   * 任何一环不满足时，MapComponent 依然会回调成功、图钉也照样能叠上去，
   * 但底图是一片空白——所以必须等到 mapLoad 才认为地图可用。
   */
  private startFallbackTimer(): void {
    this.clearFallbackTimer();
    this.fallbackTimer = setTimeout(() => {
      this.fallbackTimer = -1;
      if (!this.mapLoaded && this.nativeMap) {
        hilog.warn(DOMAIN, TAG, 'mapLoad not fired in 6s, fallback to web map');
        this.fallbackToAtlas('未检测到华为地图授权，已切换到网页地图');
      } else if (this.webMap && !this.webReady) {
        hilog.warn(DOMAIN, TAG, 'web map not ready in 6s, fallback to atlas');
        this.fallbackToAtlas('网页地图加载超时，已切换到社区示意图');
      }
    }, 20000);
  }

  private clearFallbackTimer(): void {
    if (this.fallbackTimer !== -1) {
      clearTimeout(this.fallbackTimer);
      this.fallbackTimer = -1;
    }
  }

  private fallbackToAtlas(reason: string): void {
    if (this.nativeMap) { // 第一级：原生 → 网页地图
      this.clearFallbackTimer();
      this.nativeMap = false;
      this.mapLoaded = false;
      this.controller = null;
      this.webMap = true;
      this.webReady = false;
      this.startFallbackTimer();
      toast(this.getUIContext(), '未检测到华为地图授权，已切换到网页地图');
      return;
    }
    if (this.webMap) { // 第二级：网页地图也不可用 → 社区示意图
      this.clearFallbackTimer();
      this.webMap = false;
      this.webReady = false;
      toast(this.getUIContext(), reason.length > 0 ? `${reason}，已切换到社区示意图` : '网页地图不可用，已切换到社区示意图');
    }
  }

  /** 把当前筛选后的点位推给网页地图 */
  private pushSpotsToWeb(): void {
    if (!this.webMap || !this.webReady) {
      return;
    }
    const list: WebSpot[] = this.shown.map((spot: Spot): WebSpot => {
      const item: WebSpot = {
        id: spot.id,
        name: spot.name,
        category: spot.category,
        lat: spot.lat,
        lng: spot.lng,
        address: spot.address,
        description: spot.description
      };
      return item;
    });
    const payload: string = JSON.stringify(list);
    try {
      this.webController.runJavaScript('window.renderSpots(' + payload + ')');
    } catch (error) {
      hilog.warn(DOMAIN, TAG, 'push spots to web map failed: %{public}s', JSON.stringify(error));
    }
  }

  /** 页面加载完成后确认高德脚本是否就绪；失败则继续降级 */
  private checkWebMap(): void {
    try {
      this.webController.runJavaScript('window.__qyMapReady === true', (err: BusinessError, result: string) => {
        if (err !== undefined && err !== null || result !== 'true') {
          this.webReady = false;
          this.fallbackToAtlas('网页地图不可用');
          return;
        }
        this.clearFallbackTimer();
        this.webReady = true;
        this.pushSpotsToWeb();
        // 网页就绪前向导已给出推荐路线的话，这里补画
        this.onRouteIdsChanged();
      });
    } catch (error) {
      hilog.warn(DOMAIN, TAG, 'check web map failed: %{public}s', JSON.stringify(error));
      this.fallbackToAtlas('网页地图不可用');
    }
  }

  /** 网页地图点图钉 → 选中该点位，弹出 App 自己的底部卡片 */
  private pickSpot(id: number): void {
    const spot: Spot | undefined = this.spots.find((item: Spot) => item.id === id);
    if (spot === undefined) {
      return;
    }
    this.selected = spot;
    this.loadSelectedPhotos(id);
  }

  /**
   * 向导页更新推荐点位后，自动画出推荐路线。
   * 注意：@Watch 可能在 aboutToAppear / 地图就绪之前触发，
   * 所以要等 controller 与点位数据都齐备后再画，避免空指针导致页面加载失败。
   */
  onRouteIdsChanged(): void {
    const raw: string = this.routeSpotIds;
    if (raw.length === 0) {
      if (this.routeOn) {
        this.routeOn = false;
        this.routeSummary = '';
        this.clearRouteOverlay();
        this.routeBadgeSpots = [];
      }
      return;
    }
    // 地图或点位还没准备好，等 onMapReady / load 完成后再补画
    if (this.spots.length === 0) {
      return;
    }
    if (this.nativeMap && this.controller === null) {
      return;
    }
    if (this.webMap && !this.webReady) {
      return; // 网页就绪后 checkWebMap 会补画
    }
    const ids: number[] = raw.split(',').map((item: string) => Number(item));
    const picked: Spot[] = [];
    for (let i = 0; i < ids.length; i++) {
      const hit: Spot | undefined = this.spots.find((item: Spot) => item.id === ids[i]);
      if (hit !== undefined) {
        picked.push(hit);
      }
    }
    if (picked.length >= 2) {
      this.routeOn = true;
      this.drawRoute(picked);
    }
  }

  private context(): common.UIAbilityContext {
    return this.getUIContext().getHostContext() as common.UIAbilityContext;
  }

  /** 拉取地图点位：网络 → 本地缓存 → 内置兜底数据 */
  private async load(): Promise<void> {
    this.loading = true;
    this.errorText = '';
    const previousSync: string = Session.getLastSync();
    const load: SpotLoad = await SpotRepository.loadMapSpots(this.context());
    this.spots = load.spots;
    this.offlineMode = load.offline;
    if (load.error.length > 0 && !load.offline) {
      this.errorText = load.error;
    }
    this.applyFilter();
    this.loading = false;
    // 点位到位后补画之前挂起的路线（向导页先出结果、地图后加载的情况）
    this.maybeDrawPendingRoute();

    // 增量同步：提示其他端（网页 / 其他手机）新提交的点位
    if (previousSync.length > 0) {
      const count: number = await SpotRepository.countUpdatesSince(previousSync);
      this.banner = count > 0 ? `有 ${count} 个新点位，点击刷新` : '';
    }
  }

  private applyFilter(): void {
    if (this.category === 'all') {
      this.shown = this.spots;
    } else {
      this.shown = this.spots.filter((item: Spot) => item.category === this.category);
    }
    const current: Spot | null = this.selected;
    if (current !== null) {
      const keep: Spot | undefined = this.shown.find((item: Spot) => item.id === current.id);
      this.selected = keep === undefined ? null : keep;
    }
    this.syncMarkers();
  }

  private async syncMarkers(): Promise<void> {
    if (this.webMap) {
      this.pushSpotsToWeb();
      return;
    }
    const controller: map.MapComponentController | null = this.controller;
    if (controller === null || !this.nativeMap) {
      return;
    }
    controller.clear();
    this.markers = [];
    this.markerSpots = [];
    for (let i = 0; i < this.shown.length; i++) {
      const spot: Spot = this.shown[i];
      const options: mapCommon.MarkerOptions = {
        position: { latitude: spot.lat, longitude: spot.lng },
        title: spot.name,
        icon: categoryPin(spot.category),
        clickable: true,
        visible: true
      };
      const marker: map.Marker = await controller.addMarker(options);
      this.markers.push(marker);
      this.markerSpots.push(spot);
    }
    this.fitBounds();
  }

  // ================= 推荐路线 =================

  /** 清除地图上的路线覆盖物（折线 + 序号徽标） */
  private clearRouteOverlay(): void {
    if (this.webMap && this.webReady) {
      try {
        this.webController.runJavaScript('window.clearRoute && window.clearRoute()');
      } catch (error) {
        hilog.warn(DOMAIN, TAG, 'clear web route failed: %{public}s', JSON.stringify(error));
      }
    }
    for (let i = 0; i < this.routeLines.length; i++) {
      this.routeLines[i].remove();
    }
    this.routeLines = [];
    for (let i = 0; i < this.routeBadges.length; i++) {
      this.routeBadges[i].remove();
    }
    this.routeBadges = [];
  }

  /**
   * 把推荐点位画成一条贴合道路的路线，并叠加序号徽标。
   * 与网页端一致：蓝色实线 + 起终点序号，失败段保留直线兜底。
   */
  private async drawRoute(spots: Spot[]): Promise<void> {
    if (this.webMap) { // 网页地图：最近邻排序后由高德 JS 画折线
      if (!this.webReady || spots.length < 2) {
        return;
      }
      this.routePlanning = true;
      const ordered: Spot[] = spots.slice();
      const list: WebRouteSpot[] = ordered.map((spot: Spot): WebRouteSpot => {
        const item: WebRouteSpot = { lat: spot.lat, lng: spot.lng, name: spot.name };
        return item;
      });
      const payload: string = JSON.stringify(list);
      try {
        this.webController.runJavaScript('window.renderRoute(' + payload + ')');
      } catch (error) {
        hilog.warn(DOMAIN, TAG, 'render web route failed: %{public}s', JSON.stringify(error));
      }
      this.routeSummary = `${ordered.length} 站 · 网页路线`;
      this.routePlanning = false;
      return;
    }
    const controller: map.MapComponentController | null = this.controller;
    if (controller === null || !this.nativeMap || spots.length < 2) {
      return;
    }
    this.routePlanning = true;
    this.clearRouteOverlay();
    const plan: RoutePlan = await planRoute(spots);
    // 规划期间用户可能切走或关闭路线
    if (!this.routeOn) {
      this.routePlanning = false;
      return;
    }
    const lineColor: number = 0xFF2F80ED;
    for (let i = 0; i < plan.segments.length; i++) {
      const seg: RouteSegment = plan.segments[i];
      if (seg.points.length < 2) {
        continue;
      }
      const options: mapCommon.MapPolylineOptions = {
        points: seg.points,
        color: lineColor,
        width: 8,
        visible: true,
        clickable: false,
        jointType: mapCommon.JointType.DEFAULT
      };
      const line: map.MapPolyline = await controller.addPolyline(options);
      this.routeLines.push(line);
    }
    // 序号徽标：起点到终点的游览顺序
    for (let i = 0; i < plan.ordered.length; i++) {
      const spot: Spot = plan.ordered[i];
      const badge: map.Marker = await controller.addMarker({
        position: { latitude: spot.lat, longitude: spot.lng },
        title: `${i + 1}. ${spot.name}`,
        icon: $r('app.media.pin_scenic'),
        clickable: true,
        visible: true
      });
      this.routeBadges.push(badge);
      this.routeBadgeSpots.push(spot);
    }
    this.routeSummary = plan.hasStraight
      ? `${plan.ordered.length} 站 · 部分路段为直线`
      : `${plan.ordered.length} 站 · 已贴合道路`;
    this.routePlanning = false;
    // 视野收到整条路线
    this.focusRoute(plan.ordered);
  }

  /** 相机移动到刚好覆盖整条推荐路线 */
  private focusRoute(ordered: Spot[]): void {
    const controller: map.MapComponentController | null = this.controller;
    if (controller === null || ordered.length === 0) {
      return;
    }
    let minLat: number = ordered[0].lat;
    let maxLat: number = ordered[0].lat;
    let minLng: number = ordered[0].lng;
    let maxLng: number = ordered[0].lng;
    for (let i = 1; i < ordered.length; i++) {
      minLat = Math.min(minLat, ordered[i].lat);
      maxLat = Math.max(maxLat, ordered[i].lat);
      minLng = Math.min(minLng, ordered[i].lng);
      maxLng = Math.max(maxLng, ordered[i].lng);
    }
    if (maxLat - minLat < 0.0005 && maxLng - minLng < 0.0005) {
      controller.animateCamera(map.newLatLng({ latitude: minLat, longitude: minLng }, 15), 600);
      return;
    }
    const bounds: mapCommon.LatLngBounds = {
      southwest: { latitude: minLat, longitude: minLng },
      northeast: { latitude: maxLat, longitude: maxLng }
    };
    controller.animateCamera(map.newLatLngBounds(bounds, 80), 600);
  }

  /** 退出路线模式，恢复普通图钉视图 */
  private async exitRoute(): Promise<void> {
    this.routeOn = false;
    this.routeSummary = '';
    this.clearRouteOverlay();
    this.routeBadgeSpots = [];
    AppStorage.setOrCreate('routeSpotIds', '');
    await this.syncMarkers();
  }

  /** 把相机移动到刚好覆盖全部点位的范围 */
  private fitBounds(): void {
    const realController: map.MapComponentController | null = this.controller;
    if (realController === null || this.shown.length === 0) {
      return;
    }
    let minLat: number = this.shown[0].lat;
    let maxLat: number = this.shown[0].lat;
    let minLng: number = this.shown[0].lng;
    let maxLng: number = this.shown[0].lng;
    for (let i = 1; i < this.shown.length; i++) {
      const spot: Spot = this.shown[i];
      minLat = Math.min(minLat, spot.lat);
      maxLat = Math.max(maxLat, spot.lat);
      minLng = Math.min(minLng, spot.lng);
      maxLng = Math.max(maxLng, spot.lng);
    }
    if (this.shown.length === 1 || (maxLat - minLat < 0.0005 && maxLng - minLng < 0.0005)) {
      const center: mapCommon.LatLng = { latitude: minLat, longitude: minLng };
      realController.animateCamera(map.newLatLng(center, 15), 600);
      return;
    }
    const bounds: mapCommon.LatLngBounds = {
      southwest: { latitude: minLat, longitude: minLng },
      northeast: { latitude: maxLat, longitude: maxLng }
    };
    realController.animateCamera(map.newLatLngBounds(bounds, 60), 600);
  }

  private onMarkerClick(marker: map.Marker): void {
    for (let i = 0; i < this.markers.length; i++) {
      if (this.markers[i] === marker) {
        this.selected = this.markerSpots[i];
        this.loadSelectedPhotos(this.markerSpots[i].id);
        return;
      }
    }
  }

  /** 点击图钉后拉取该点位的社区照片，与网页端地图弹窗的照片墙对齐 */
  private async loadSelectedPhotos(spotId: number): Promise<void> {
    this.selectedPhotos = [];
    try {
      this.selectedPhotos = await CommunityApi.listSpotPhotos(spotId);
    } catch {
      // 照片加载失败不影响卡片基础信息
    }
  }

  private async locateMe(): Promise<void> {
    this.locating = true;
    const result = await locateOnce(this.context());
    this.locating = false;
    toast(this.getUIContext(), result.message);
    if (result.ok && this.controller !== null) {
      const center: mapCommon.LatLng = { latitude: result.lat, longitude: result.lng };
      this.controller.animateCamera(map.newLatLng(center, 15), 600);
    }
  }

  private openDetail(spot: Spot): void {
    openSpotDetail(this.getUIContext(), spot);
  }

  private async navigateTo(spot: Spot): Promise<void> {
    const ok: boolean = await openExternalUrl(this.context(), navigationUrl(spot.name, spot.lat, spot.lng));
    if (!ok) {
      toast(this.getUIContext(), '未找到可用的地图应用');
    }
  }

  @Builder
  categoryChips() {
    Scroll() {
      Row({ space: 8 }) {
        ForEach(CATEGORIES, (item: CategoryInfo) => {
          Row({ space: 6 }) {
            Text(item.icon)
              .fontSize(12)
              .fontColor(this.category === item.key ? '#FFFFFF' : item.color)
            Text(item.label)
              .fontSize(13)
              .fontColor(this.category === item.key ? '#FFFFFF' : '#192B2A')
          }
          .padding({ left: 12, right: 12, top: 7, bottom: 7 })
          .borderRadius(18)
          .backgroundColor(this.category === item.key ? item.color : GlassTheme.SURFACE_STRONG)
          .backgroundBlurStyle(this.category === item.key ? BlurStyle.NONE : BlurStyle.COMPONENT_REGULAR, GlassTheme.CARD_BLUR_OPTIONS)
          .border({ width: 1, color: this.category === item.key ? item.color : GlassTheme.BORDER })
          .onClick(() => {
            this.category = item.key;
            this.applyFilter();
          })
        }, (item: CategoryInfo) => item.key)
      }
      .padding({ left: 12, right: 12 })
    }
    .scrollable(ScrollDirection.Horizontal)
    .scrollBar(BarState.Off)
    .width('100%')
  }

  @Builder
  mapTools() {
    Column({ space: 10 }) {
      Button('⌖')
        .fontSize(18)
        .width(42)
        .height(42)
        .backgroundColor(GlassTheme.SURFACE_STRONG)
        .backgroundEffect(GlassTheme.CARD_EFFECT)
        .fontColor('#2F6D5A')
        .borderRadius(21)
        .border({ width: 1, color: GlassTheme.BORDER })
        .enabled(!this.locating)
        .onClick(() => {
          this.locateMe();
        })
      Button(this.nativeMap ? '图' : (this.webMap ? '网' : '示'))
        .fontSize(13)
        .width(42)
        .height(42)
        .backgroundColor(GlassTheme.SURFACE_STRONG)
        .backgroundEffect(GlassTheme.CARD_EFFECT)
        .fontColor('#192B2A')
        .borderRadius(21)
        .border({ width: 1, color: GlassTheme.BORDER })
        .onClick(() => {
          if (this.nativeMap) { // 图 → 网
            this.clearFallbackTimer();
            this.nativeMap = false;
            this.controller = null;
            this.webMap = true;
            this.webReady = false;
            this.startFallbackTimer();
            PreferenceUtil.putString('map_mode', 'web');
          } else if (this.webMap) { // 网 → 示
            this.clearFallbackTimer();
            this.webMap = false;
            this.webReady = false;
            PreferenceUtil.putString('map_mode', 'atlas');
          } else { // 示 → 图
            this.nativeMap = true;
            this.webMap = false;
            this.mapReady = false;
            this.mapLoaded = false;
            this.startFallbackTimer();
            PreferenceUtil.putString('map_mode', 'native');
          }
        })
      Button('↻')
        .fontSize(18)
        .width(42)
        .height(42)
        .backgroundColor('#2F6D5A')
        .fontColor('#FFFFFF')
        .borderRadius(21)
        .onClick(() => {
          this.load();
        })
      // 路线开关：把当前筛选结果串成一条推荐路线
      Button('线')
        .fontSize(14)
        .width(42)
        .height(42)
        .backgroundColor(this.routeOn ? '#2F80ED' : GlassTheme.SURFACE_STRONG)
        .backgroundBlurStyle(this.routeOn ? BlurStyle.NONE : BlurStyle.COMPONENT_REGULAR, GlassTheme.CARD_BLUR_OPTIONS)
        .fontColor(this.routeOn ? '#FFFFFF' : '#2F80ED')
        .borderRadius(21)
        .border({ width: 1, color: GlassTheme.BORDER })
        .onClick(() => {
          if (this.routeOn) {
            this.exitRoute();
            return;
          }
          if (this.shown.length < 2) {
            toast(this.getUIContext(), '点位不足以生成路线');
            return;
          }
          // 最多取 8 个点位，避免一次规划请求过多
          this.routeOn = true;
          this.drawRoute(this.shown.slice(0, 8));
        })
      Button('🚨')
        .fontSize(16)
        .width(42)
        .height(42)
        .backgroundColor('#66FEF2F2')
        .backgroundEffect(GlassTheme.CARD_EFFECT)
        .fontColor('#DC2626')
        .borderRadius(21)
        .border({ width: 1, color: '#FECACA' })
        .onClick(() => {
          openEmergency(this.getUIContext());
        })
    }
  }

  @Builder
  selectedCard(spot: Spot) {
    Column({ space: 10 }) {
      Row({ space: 8 }) {
        Text(categoryIcon(spot.category))
          .fontSize(12)
          .fontColor('#FFFFFF')
          .textAlign(TextAlign.Center)
          .width(20)
          .height(20)
          .borderRadius(10)
          .backgroundColor(categoryColor(spot.category))
        Text(spot.name)
          .fontSize(17)
          .fontWeight(FontWeight.Medium)
          .fontColor('#192B2A')
          .layoutWeight(1)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        Text('✕')
          .fontSize(15)
          .fontColor('#9AA6A0')
          .padding(4)
          .onClick(() => {
            this.selected = null;
          })
      }
      .width('100%')

      Text(`${categoryLabel(spot.category)} · ${spot.address}`)
        .fontSize(12)
        .fontColor('#71807A')
        .width('100%')
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })

      Text(spot.description)
        .fontSize(13)
        .fontColor('#4A5A54')
        .width('100%')
        .maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })

      // ---------------- 社区照片墙（与网页端地图弹窗对齐） ----------------
      if (this.selectedPhotos.length > 0) {
        Scroll() {
          Row({ space: 8 }) {
            ForEach(this.selectedPhotos, (photo: SpotPhoto) => {
              Column({ space: 3 }) {
                Image(photo.url)
                  .width(96)
                  .height(72)
                  .borderRadius(8)
                  .objectFit(ImageFit.Cover)
                  .alt($r('app.media.startIcon'))
                Text(photo.username.length > 0 ? `@${photo.username}` : '社区成员')
                  .fontSize(9)
                  .fontColor('#9AA6A0')
                  .maxLines(1)
              }
              .alignItems(HorizontalAlign.Start)
            }, (photo: SpotPhoto) => `${photo.id}-${photo.url}`)
          }
        }
        .scrollable(ScrollDirection.Horizontal)
        .scrollBar(BarState.Off)
        .width('100%')
      }

      Row({ space: 10 }) {
        Button('查看详情')
          .fontSize(14)
          .height(36)
          .layoutWeight(1)
          .backgroundColor('#2F6D5A')
          .fontColor('#FFFFFF')
          .onClick(() => {
            this.openDetail(spot);
          })
        Button('导航')
          .fontSize(14)
          .height(36)
          .layoutWeight(1)
          .backgroundColor(GlassTheme.SURFACE_SOFT)
          .backgroundEffect(GlassTheme.SOFT_EFFECT)
          .fontColor('#2F6D5A')
          .border({ width: 1, color: '#2F6D5A' })
          .onClick(() => {
            this.navigateTo(spot);
          })
      }
      .width('100%')
    }
    .width('100%')
    .padding(14)
    .backgroundColor(GlassTheme.SURFACE_STRONG)
    .backgroundEffect(GlassTheme.SHEET_EFFECT)
    .borderRadius(16)
    .border({ width: 1, color: GlassTheme.BORDER })
    .shadow({ radius: 18, color: GlassTheme.SHADOW, offsetY: 6 })
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      // ---------------- 地图层 ----------------
      Column() {
        if (this.nativeMap) {
          MapComponent({ mapOptions: this.mapOptions, mapCallback: this.mapCallback })
            .width('100%')
            .height('100%')
        } else if (this.webMap) {
          Web({ src: $rawfile('map.html'), controller: this.webController })
            .width('100%')
            .height('100%')
            .javaScriptAccess(true)
            .domStorageAccess(true)
            .geolocationAccess(true)
            .mixedMode(MixedMode.All)
            .javaScriptProxy({
              object: this.bridge,
              name: 'qyBridge',
              methodList: ['openSpot', 'onMapError'],
              controller: this.webController
            })
            .onPageEnd(() => {
              this.checkWebMap();
            })
            .onErrorReceive((event) => {
              if (event && event.request.isMainFrame()) {
                this.fallbackToAtlas('网页地图加载失败');
              }
            })
        } else {
          CommunityAtlas({
            spots: this.shown,
            selectedId: this.selected === null ? -1 : (this.selected as Spot).id,
            onPick: (spot: Spot) => {
              this.selected = spot;
            }
          })
        }
      }
      .width('100%')
      .height('100%')

      // ---------------- 顶部筛选 ----------------
      Column({ space: 8 }) {
        this.categoryChips()

        if (this.banner.length > 0) {
          Row() {
            Text(this.banner)
              .fontSize(13)
              .fontColor('#8A5A00')
              .layoutWeight(1)
            Text('刷新')
              .fontSize(13)
              .fontColor('#2F6D5A')
              .fontWeight(FontWeight.Medium)
              .onClick(() => {
                this.banner = '';
                this.load();
              })
          }
          .width('100%')
          .padding({ left: 12, right: 12, top: 8, bottom: 8 })
          .backgroundColor('#FFF6E5')
          .borderRadius(10)
        }

        if (this.offlineMode) {
          Text('离线模式：展示本地缓存 / 内置点位数据')
            .fontSize(12)
            .fontColor('#8A5A00')
            .width('100%')
            .padding({ left: 12, right: 12, top: 6, bottom: 6 })
            .backgroundColor('#FFF6E5')
            .borderRadius(10)
        }

        if (this.errorText.length > 0) {
          Text(this.errorText)
            .fontSize(12)
            .fontColor('#B33A3A')
            .width('100%')
            .padding({ left: 12, right: 12, top: 6, bottom: 6 })
            .backgroundColor('#FDECEC')
            .borderRadius(10)
        }

        if (this.routeOn) {
          Row({ space: 8 }) {
            Text('推荐路线')
              .fontSize(12)
              .fontColor('#FFFFFF')
              .padding({ left: 8, right: 8, top: 3, bottom: 3 })
              .backgroundColor('#2F80ED')
              .borderRadius(8)
            Text(this.routePlanning ? '正在规划路线…' : this.routeSummary)
              .fontSize(12)
              .fontColor('#1B4A8A')
              .layoutWeight(1)
            Text('退出')
              .fontSize(12)
              .fontColor('#2F80ED')
              .fontWeight(FontWeight.Medium)
              .onClick(() => {
                this.exitRoute();
              })
          }
          .width('100%')
          .padding({ left: 10, right: 10, top: 7, bottom: 7 })
          .backgroundColor('#E8F1FC')
          .borderRadius(10)
        }

        Row({ space: 8 }) {
          Text(this.loading ? '正在加载点位…' : `共 ${this.shown.length} 个点位 · 点击图钉查看`)
            .fontSize(12)
            .fontColor('#192B2A')
            .padding({ left: 10, right: 10, top: 5, bottom: 5 })
            .backgroundColor(GlassTheme.SURFACE_STRONG)
            .backgroundEffect(GlassTheme.CARD_EFFECT)
            .borderRadius(12)
            .border({ width: 1, color: GlassTheme.BORDER })
        }
      }
      .width('100%')
      .padding({ top: 10 })

      // ---------------- 右侧工具条 ----------------
      Column() {
        this.mapTools()
      }
      .width('100%')
      .height('100%')
      .alignItems(HorizontalAlign.End)
      .justifyContent(FlexAlign.Center)
      .padding({ right: 12 })
      .hitTestBehavior(HitTestMode.Transparent)

      // ---------------- 底部详情卡 ----------------
      Column() {
        if (this.selected !== null) {
          this.selectedCard(this.selected as Spot)
        }
      }
      .width('100%')
      .height('100%')
      .justifyContent(FlexAlign.End)
      .padding(12)
      .hitTestBehavior(HitTestMode.Transparent)
    }
    .width('100%')
    .height('100%')
    .backgroundColor(Color.Transparent)
  }
}
