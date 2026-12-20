// One entry point: from a source tree + boot stack, produce the ranked routes the board shows
// and the targets the attacks run against. Keeps the orchestrator free of discovery details.
import type { Stack, Tree } from './stack.js';
import { discoverRoutes, type Route } from './routes.js';
import { rankRoutes, type Probe, type RankedRoute } from './rank.js';
import { planRequest, type RequestPlan } from './request.js';
import type { RouteInfo } from '../board.js';

export interface Target { route: Route; plan: RequestPlan; ranked: RankedRoute }
export interface Discovery {
  ranked: RankedRoute[];
  routeInfos: RouteInfo[];
  target(probe: Probe, known?: Record<string, unknown>): Target | undefined;
}

export function discover(tree: Tree | undefined, stack: Stack | undefined): Discovery {
  const ranked = tree ? rankRoutes(discoverRoutes(tree, stack?.dir ?? '')) : [];
  const routeInfos: RouteInfo[] = ranked.map((r) => ({
    method: r.route.method, path: r.route.path,
    handlerFile: r.route.handler?.file, handlerLine: r.route.handler?.line,
    score: r.score, probes: r.probes, reasons: r.reasons,
  }));
  return {
    ranked, routeInfos,
    target(probe, known = {}) {
      const r = ranked.find((x) => x.probes.includes(probe));
      if (!r) return undefined;
      return { route: r.route, ranked: r, plan: planRequest(r.route, known) };
    },
  };
}
