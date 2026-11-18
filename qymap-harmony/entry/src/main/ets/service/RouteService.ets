/**
 * 推荐路线规划服务。
 *
 * 与网页端 `orderRouteSpots` + `planRouteLines` 对齐：
 * 1. 最近邻贪心排出游览顺序（Web 端同样的曼哈顿距离算法）；
 * 2. 逐段调用 Map Kit 驾车路径规划取真实道路点串；
 * 3. 单段失败或两点过近（<120m）时退回直线兜底，不拖垮整条线。
 *
 * 之所以不用高德：鸿蒙端走 Map Kit 的 navi 模块即可，无需额外 Key 与坐标系转换。
 */
import { hilog } from '@kit.PerformanceAnalysisKit';
import { mapCommon, navi } from '@kit.MapKit';
import { Spot } from '../model/SpotModels';

const DOMAIN: number = 0x0000;
const TAG: string = 'QyMapRoute';

/** 相邻点位过近时驾车规划会返回 no_data（起终点几乎重合），直接直线连接 */
const ROUTE_NEAR_METERS: number = 120;

/** 一段路线：roads 为贴合道路的点串，straight 表示该段只能直连兜底 */
export class RouteSegment {
  from: Spot;
  to: Spot;
  points: mapCommon.LatLng[];
  straight: boolean;

  constructor(from: Spot, to: Spot, points: mapCommon.LatLng[], straight: boolean) {
    this.from = from;
    this.to = to;
    this.points = points;
    this.straight = straight;
  }
}

export class RoutePlan {
  /** 按游览顺序排好的点位 */
  ordered: Spot[] = [];
  segments: RouteSegment[] = [];
  /** 是否有任意一段走了直线兜底（用于提示「部分路段为直线」） */
  hasStraight: boolean = false;
}

/** 两点球面距离（米） */
export function spotDistanceMeters(a: Spot, b: Spot): number {
  const rad: number = Math.PI / 180;
  const x: number = (b.lng - a.lng) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
  const y: number = (b.lat - a.lat) * rad;
  return Math.sqrt(x * x + y * y) * 6371000;
}

/**
 * 最近邻贪心排序：从首点出发，每次跳到剩余点里最近的一个。
 * 与网页端 orderRouteSpots 完全一致（曼哈顿距离），保证两端路线顺序观感相同。
 */
export function orderRouteSpots(spots: Spot[]): Spot[] {
  if (spots.length <= 2) {
    return spots.slice();
  }
  const remaining: Spot[] = spots.slice(1);
  const ordered: Spot[] = [spots[0]];
  let current: Spot = spots[0];
  while (remaining.length > 0) {
    let bestIndex: number = 0;
    let bestDistance: number = Number.MAX_VALUE;
    for (let i = 0; i < remaining.length; i++) {
      const distance: number =
        Math.abs(remaining[i].lat - current.lat) + Math.abs(remaining[i].lng - current.lng);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestIndex = i;
      }
    }
    current = remaining.splice(bestIndex, 1)[0];
    ordered.push(current);
  }
  return ordered;
}

/** 单段规划：成功返回道路点串，失败返回 null */
async function planSegment(from: Spot, to: Spot): Promise<mapCommon.LatLng[] | null> {
  try {
    const params: navi.DrivingRouteParams = {
      origins: [{ latitude: from.lat, longitude: from.lng }],
      destination: { latitude: to.lat, longitude: to.lng }
    };
    const result: navi.RouteResult = await navi.getDrivingRoutes(params);
    if (result.routes.length === 0) {
      return null;
    }
    const overview: mapCommon.LatLng[] | undefined = result.routes[0].overviewPolyline;
    if (overview !== undefined && overview.length >= 2) {
      return overview;
    }
    return null;
  } catch (err) {
    hilog.warn(DOMAIN, TAG, 'segment plan failed: %{public}s', JSON.stringify(err));
    return null;
  }
}

/**
 * 规划整条推荐路线。
 *
 * @param spots 推荐命中的点位（顺序不重要，内部会重排）
 */
export async function planRoute(spots: Spot[]): Promise<RoutePlan> {
  const plan: RoutePlan = new RoutePlan();
  plan.ordered = orderRouteSpots(spots);
  if (plan.ordered.length < 2) {
    return plan;
  }
  for (let i = 0; i < plan.ordered.length - 1; i++) {
    const from: Spot = plan.ordered[i];
    const to: Spot = plan.ordered[i + 1];
    // 起终点几乎重合时规划必然失败，直接画一段直线
    if (spotDistanceMeters(from, to) < ROUTE_NEAR_METERS) {
      plan.segments.push(new RouteSegment(from, to, [
        { latitude: from.lat, longitude: from.lng },
        { latitude: to.lat, longitude: to.lng }
      ], true));
      plan.hasStraight = true;
      continue;
    }
    const road: mapCommon.LatLng[] | null = await planSegment(from, to);
    if (road !== null) {
      plan.segments.push(new RouteSegment(from, to, road, false));
    } else {
      plan.segments.push(new RouteSegment(from, to, [
        { latitude: from.lat, longitude: from.lng },
        { latitude: to.lat, longitude: to.lng }
      ], true));
      plan.hasStraight = true;
    }
  }
  return plan;
}
