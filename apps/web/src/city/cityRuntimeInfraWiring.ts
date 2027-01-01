// 运行时基建接线：帧循环、道路寻路系统与火烧城市特效的装配，从组合根抽出。
// 三者共享 scene/renderer 句柄；frameLoop 的火烧覆盖层由本模块内创建的
// burnCityEffect 直接供给，组合根无需感知该衔接。
import { CITY_LIMIT, CITY_ONLY_BOUNDS, ECHO_OBSERVATORY_AREA, NORTH_DISTRICT_AREA, ROAD_COORDS, WEST_BEACH } from './data/cityConfig';
import { buildMeadowTrailGraph, createRoadNavigationSystem } from './navigation/roadNavigation';
import { createBurnCityEffect } from './burnCityEffect';
import { createFrameLoop, type FrameLoopOptions } from './frameLoop';
import type { createYearTownWiring } from './yearTownWiring';

export type CityRuntimeInfraWiringOptions = Omit<FrameLoopOptions, 'getBurnOverlay'> & {
  reduced: boolean;
};

export function createCityRuntimeInfraWiring(options: CityRuntimeInfraWiringOptions) {
  const burnCityEffect = createBurnCityEffect({
    getScene: options.getScene,
    getRenderer: options.getRenderer,
    cityLimit: CITY_LIMIT,
    reduced: options.reduced,
  });

  // 模块装载时场景配置还没返回；等 init 选定世界后再构建相应的路网。
  function createRoadNavigation(yearTown: Pick<ReturnType<typeof createYearTownWiring>, 'anchors' | 'transit'> | null) {
    return createRoadNavigationSystem({
      roadCoords: ROAD_COORDS,
      northDistrictArea: NORTH_DISTRICT_AREA,
      cityLimit: CITY_LIMIT,
      getBuildings: options.getBuildings,
      ...(yearTown ? {
        echoObservatoryArea: ECHO_OBSERVATORY_AREA,
        meadowTrail: buildMeadowTrailGraph(),
        westBeach: WEST_BEACH,
        yearTownAnchors: yearTown.anchors,
        transit: yearTown.transit,
      } : { worldBounds: CITY_ONLY_BOUNDS }),
    });
  }

  const frameLoop = createFrameLoop({
    ...options,
    getBurnOverlay: () => burnCityEffect,
  });

  return { frameLoop, createRoadNavigation, burnCityEffect };
}
