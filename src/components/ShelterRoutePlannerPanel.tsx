import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  Box,
  Layers,
  Map as MapIcon,
  Play,
  RefreshCw,
  Route as RouteIcon,
  Send,
  Sparkles,
  Truck,
} from 'lucide-react';
import { useAnnaSeva } from '../store/useAnnaSevaStore';
import { BENGALURU_AREAS } from '../store/dataAccess';
import { localizeAreaName } from '../i18n/translations';
import {
  solveShelterRoutePlan,
  type PlannedVehicleRoute,
  type PlannerObjective,
} from '../lib/routePlannerEngine';
import type { LatLng } from '../types';

interface ShelterRoutePlannerPanelProps {
  areaId?: string; // if omitted, shows city-wide selector (__ALL__ or per zone)
  onOpenTwin?: (batchId: string) => void;
  onOpenMap?: () => void;
  onDispatched?: () => void;
}

const ROUTE_COLORS = ['#139A78', '#EA6C53', '#2563EB', '#D97706', '#7C3AED'];

/**
 * Projects lat/lng coordinates cleanly into an SVG viewport with uniform aspect padding.
 */
function buildTopologyProjection(points: LatLng[], width: number, height: number, pad = 34) {
  if (points.length === 0) {
    return () => ({ x: width / 2, y: height / 2 });
  }
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  for (const p of points) {
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
    if (p.lng < minLng) minLng = p.lng;
    if (p.lng > maxLng) maxLng = p.lng;
  }
  const latSpan = Math.max(0.008, maxLat - minLat);
  const lngSpan = Math.max(0.008, maxLng - minLng);
  const innerW = width - pad * 2;
  const innerH = height - pad * 2;

  return (pt: LatLng) => ({
    x: pad + ((pt.lng - minLng) / lngSpan) * innerW,
    // Higher latitude = further north = smaller SVG Y
    y: height - pad - ((pt.lat - minLat) / latSpan) * innerH,
  });
}

export const ShelterRoutePlannerPanel: React.FC<ShelterRoutePlannerPanelProps> = ({
  areaId: propAreaId,
  onOpenTwin,
  onOpenMap,
  onDispatched,
}) => {
  const {
    state,
    referenceTimeMs,
    openBatchTwin,
    commitRoutePlan,
    startHubPoolSimulation,
  } = useAnnaSeva();

  const lang = state.language;
  const effectiveAreaId = propAreaId ?? 'basavanagudi-jayanagar';
  const [objective, setObjective] = useState<PlannerObjective>('balanced');
  const [maxStopsPerRoute, setMaxStopsPerRoute] = useState<number>(3);
  const [vehicleCapacityServings, setVehicleCapacityServings] = useState<number>(120);
  const [includeMatchedQueued, setIncludeMatchedQueued] = useState<boolean>(true);
  const [selectedRouteId, setSelectedRouteId] = useState<string | null>(null);

  const plan = useMemo(
    () =>
      solveShelterRoutePlan({
        batches: state.batches,
        requests: state.requests,
        restaurants: state.restaurants,
        centres: state.centres,
        hubs: state.hubs,
        drivers: state.drivers,
        referenceTimeMs,
        options: {
          areaId: effectiveAreaId,
          objective,
          maxStopsPerRoute,
          vehicleCapacityServings,
          includeMatchedQueued,
          activeDeliveries: state.deliveries,
        },
      }),
    [
      state.batches,
      state.requests,
      state.restaurants,
      state.centres,
      state.hubs,
      state.drivers,
      state.deliveries,
      referenceTimeMs,
      effectiveAreaId,
      objective,
      maxStopsPerRoute,
      vehicleCapacityServings,
      includeMatchedQueued,
    ],
  );

  // Build spatial topology SVG data from solved routes (or zone facilities if empty)
  const topology = useMemo(() => {
    const W = 680;
    const H = 260;
    const allPts: LatLng[] = [];

    plan.routes.forEach((r) => r.stops.forEach((s) => allPts.push(s.location)));
    const scopedHubs = state.hubs.filter(
      (h) => effectiveAreaId === '__ALL__' || h.areaId === effectiveAreaId,
    );
    scopedHubs.forEach((h) => allPts.push(h.location));

    if (allPts.length < 2) {
      state.restaurants
        .filter((r) => effectiveAreaId === '__ALL__' || r.areaId === effectiveAreaId)
        .slice(0, 6)
        .forEach((r) => allPts.push(r.location));
      state.centres
        .filter((c) => effectiveAreaId === '__ALL__' || c.areaId === effectiveAreaId)
        .slice(0, 6)
        .forEach((c) => allPts.push(c.location));
    }

    const project = buildTopologyProjection(allPts, W, H, 36);
    return { W, H, project, scopedHubs };
  }, [plan.routes, state.hubs, state.restaurants, state.centres, effectiveAreaId]);

  const handleDispatchAll = () => {
    const res = commitRoutePlan(plan);
    if (res.routesDispatched > 0 && onDispatched) {
      onDispatched();
    }
  };

  const handleDispatchSingle = (route: PlannedVehicleRoute) => {
    const result = commitRoutePlan(plan, route.id);
    if (result.routesDispatched > 0) {
      if (selectedRouteId === route.id) setSelectedRouteId(null);
      onDispatched?.();
    }
  };

  return (
    <div className="space-y-4">
      <div className="bg-white border border-[#EAE6DD] rounded-xl p-5 sm:p-6 space-y-5">
        {/* Top Bar */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[#EAE6DD]">
          <div className="space-y-0.5 min-w-0">
            <h3 className="font-display text-base font-bold text-[#154334] inline-flex items-center gap-2">
              <RouteIcon className="w-4.5 h-4.5 text-[#139A78]" />
              <span>Multi-Stop Shelter Route Planner (VRP + 2-Opt / Or-Opt)</span>
            </h3>
            <p className="text-xs text-[#6B7280] font-mono tabular-nums">
              {plan.summary.totalServings} servings · {plan.summary.sheltersCovered} shelters ·{' '}
              {plan.summary.totalOptimizedKm} km optimized
              {plan.summary.kmSaved > 0
                ? ` · ${plan.summary.kmSaved} km (${plan.summary.kmSavedPct}%) saved vs 1-to-1`
                : ''}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {onOpenMap && (
              <button
                type="button"
                onClick={onOpenMap}
                className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[#EAE6DD] bg-white hover:bg-[#FAF8F3] text-xs font-semibold text-[#154334] inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <MapIcon className="w-3.5 h-3.5 text-[#139A78]" />
                <span>Live Map</span>
              </button>
            )}

            <button
              type="button"
              disabled={plan.routes.length === 0}
              onClick={handleDispatchAll}
              className="min-h-[38px] px-4 py-1.5 rounded-lg bg-[#154334] hover:bg-[#0E3125] disabled:bg-[#9CA3AF]/40 disabled:cursor-not-allowed text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Send className="w-3.5 h-3.5" />
              <span>
                Dispatch Plan ({plan.routes.length} route{plan.routes.length === 1 ? '' : 's'})
              </span>
            </button>
          </div>
        </div>

        {/* VRP Savings & Constraint Strip */}
        <div className="rounded-xl border border-[#EAE6DD] bg-[#FAF8F3] grid grid-cols-2 sm:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x divide-[#EAE6DD] text-xs">
          <div className="p-3">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-[#6B7280]">
              VRP Tours
            </div>
            <div className="font-mono text-base font-bold text-[#154334] tabular-nums mt-0.5">
              {plan.summary.routesCount}
              <span className="text-[11px] font-normal text-[#6B7280] ml-1">
                ({plan.summary.consolidatedMultiPickupRoutes} multi-pickup)
              </span>
            </div>
          </div>
          <div className="p-3">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-[#6B7280]">
              1-to-1 Trips Replaced
            </div>
            <div className="font-mono text-base font-bold text-[#139A78] tabular-nums mt-0.5">
              {plan.summary.naiveTripsReplaced}
            </div>
          </div>
          <div className="p-3">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-[#6B7280]">
              Distance Saved
            </div>
            <div className="font-mono text-base font-bold text-[#139A78] tabular-nums mt-0.5">
              {plan.summary.kmSaved} km{' '}
              <span className="text-[11px] font-semibold">({plan.summary.kmSavedPct}%)</span>
            </div>
          </div>
          <div className="p-3">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-[#6B7280]">
              CO₂ Avoided
            </div>
            <div className="font-mono text-base font-bold text-[#154334] tabular-nums mt-0.5">
              {plan.summary.co2SavedKg} kg
            </div>
          </div>
          <div className="p-3">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-[#6B7280]">
              Peak Danger / Passes
            </div>
            <div className="font-mono text-base font-bold text-[#2A2F38] tabular-nums mt-0.5">
              {plan.summary.peakDangerMinutes}m / 240m
              <span className="text-[11px] font-normal text-[#6B7280] ml-1">
                · {plan.summary.solverPasses}x
              </span>
            </div>
          </div>
        </div>

        {/* Solver Parameters */}
        <div className="space-y-3">
          <div
            className={`grid grid-cols-1 gap-3 ${
              propAreaId ? 'sm:grid-cols-3' : 'sm:grid-cols-4'
            }`}
          >
            {!propAreaId && (
              <div className="space-y-1">
                <label
                  htmlFor="vrp-area"
                  className="block text-xs font-semibold text-[#52525B]"
                >
                  Planning Zone
                </label>
                <div
                  id="vrp-area"
                  className="w-full min-h-[38px] px-3 py-2 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs font-semibold text-[#2A2F38] flex items-center"
                >
                  {localizeAreaName(
                    BENGALURU_AREAS[0].id,
                    BENGALURU_AREAS[0].name,
                    lang,
                  )}
                </div>
              </div>
            )}

            <div className="space-y-1">
              <label
                htmlFor="vrp-objective"
                className="block text-xs font-semibold text-[#52525B]"
              >
                Solver Objective
              </label>
              <select
                id="vrp-objective"
                value={objective}
                onChange={(e) => setObjective(e.target.value as PlannerObjective)}
                className="w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs font-semibold text-[#2A2F38]"
              >
                <option value="balanced">Balanced VRP (Safety + km)</option>
                <option value="min-spoilage">Min Spoilage Risk (Direct)</option>
                <option value="min-distance">Shortest Road Tour (2-Opt + Or-Opt)</option>
              </select>
            </div>

            <div className="space-y-1">
              <label
                htmlFor="vrp-max-stops"
                className="block text-xs font-semibold text-[#52525B]"
              >
                Max Shelters per Route
              </label>
              <select
                id="vrp-max-stops"
                value={maxStopsPerRoute}
                onChange={(e) => setMaxStopsPerRoute(Number(e.target.value))}
                className="w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs font-semibold text-[#2A2F38] font-mono"
              >
                <option value={2}>2 shelters / trip</option>
                <option value={3}>3 shelters / trip</option>
                <option value={4}>4 shelters / trip</option>
                <option value={5}>5 shelters / trip</option>
              </select>
            </div>

            <div className="space-y-1">
              <label
                htmlFor="vrp-cap"
                className="block text-xs font-semibold text-[#52525B]"
              >
                Vehicle Capacity
              </label>
              <select
                id="vrp-cap"
                value={vehicleCapacityServings}
                onChange={(e) => setVehicleCapacityServings(Number(e.target.value))}
                className="w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs font-semibold text-[#2A2F38] font-mono"
              >
                <option value={60}>60 servings (Bike/Scooter)</option>
                <option value={120}>120 servings (EV Van)</option>
                <option value={220}>220 servings (Hot-Box Truck)</option>
              </select>
            </div>
          </div>

          {/* Re-optimize Queued Matched Stock Toggle */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs pt-1">
            <label className="inline-flex items-center gap-2 cursor-pointer text-[#4C5D54] font-medium">
              <input
                type="checkbox"
                checked={includeMatchedQueued}
                onChange={(e) => setIncludeMatchedQueued(e.target.checked)}
                className="rounded border-[#EAE6DD] accent-[#154334] cursor-pointer"
              />
              <RefreshCw className="w-3.5 h-3.5 text-[#139A78]" />
              <span>
                Consolidate awaiting-pickup matched batches into multi-stop VRP tours
                {plan.supersededBatchIds.length > 0
                  ? ` (${plan.supersededBatchIds.length} queued consolidated)`
                  : ''}
              </span>
            </label>

            {selectedRouteId && (
              <button
                type="button"
                onClick={() => setSelectedRouteId(null)}
                className="text-xs font-semibold text-[#139A78] hover:underline cursor-pointer"
              >
                Show All Routes on Graph
              </button>
            )}
          </div>
        </div>

        {/* Interactive Spatial Route Topology Diagram */}
        {plan.routes.length > 0 && (
          <div className="rounded-xl border border-[#EAE6DD] bg-[#FAF8F3] p-3.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-[#154334] inline-flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5 text-[#139A78]" />
                <span>Spatial Route Network Topology (Click route to inspect)</span>
              </span>
              <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#52525B]">
                <span className="inline-flex items-center gap-1">
                  <span className="w-2.5 h-2.5 rounded-xs bg-[#154334] inline-block" />
                  Pickup
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-2.5 h-2.5 rounded-full bg-[#139A78] inline-block" />
                  Hub (H)
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-2.5 h-2.5 rounded-full bg-[#EA6C53] inline-block" />
                  Shelters (1..N)
                </span>
              </div>
            </div>

            <div className="bg-white border border-[#EAE6DD] rounded-lg overflow-hidden">
              <svg
                viewBox={`0 0 ${topology.W} ${topology.H}`}
                className="w-full h-56 sm:h-64 block"
                role="img"
                aria-label="Multi-stop delivery route network graph"
              >
                <defs>
                  {ROUTE_COLORS.map((clr, idx) => (
                    <marker
                      key={`arrow-${idx}`}
                      id={`arrow-${idx}`}
                      markerWidth="7"
                      markerHeight="7"
                      refX="6"
                      refY="3.5"
                      orient="auto"
                    >
                      <polygon points="0 0, 7 3.5, 0 7" fill={clr} />
                    </marker>
                  ))}
                </defs>

                {/* Subtle Grid */}
                {[65, 130, 195].map((y) => (
                  <line
                    key={`gy-${y}`}
                    x1="0"
                    y1={y}
                    x2={topology.W}
                    y2={y}
                    stroke="#F3EFE6"
                    strokeWidth="1"
                  />
                ))}
                {[170, 340, 510].map((x) => (
                  <line
                    key={`gx-${x}`}
                    x1={x}
                    y1="0"
                    x2={x}
                    y2={topology.H}
                    stroke="#F3EFE6"
                    strokeWidth="1"
                  />
                ))}

                {/* Route Paths */}
                {plan.routes.map((route, rIdx) => {
                  const color = ROUTE_COLORS[rIdx % ROUTE_COLORS.length];
                  const isDimmed =
                    selectedRouteId !== null && selectedRouteId !== route.id;
                  const pts = route.stops.map((s) => topology.project(s.location));
                  if (pts.length < 2) return null;

                  return (
                    <g
                      key={`svg-route-${route.id}`}
                      opacity={isDimmed ? 0.22 : 1}
                      onClick={() =>
                        setSelectedRouteId((cur) => (cur === route.id ? null : route.id))
                      }
                      className="cursor-pointer"
                    >
                      {pts.slice(0, -1).map((from, sIdx) => {
                        const to = pts[sIdx + 1];
                        return (
                          <line
                            key={`seg-${route.id}-${sIdx}`}
                            x1={from.x}
                            y1={from.y}
                            x2={to.x}
                            y2={to.y}
                            stroke={color}
                            strokeWidth={selectedRouteId === route.id ? 3 : 2.2}
                            strokeDasharray={
                              route.stops[sIdx + 1]?.kind === 'dropoff-hub'
                                ? '5 3'
                                : undefined
                            }
                            markerEnd={`url(#arrow-${rIdx % ROUTE_COLORS.length})`}
                          />
                        );
                      })}

                      {/* Stop Nodes */}
                      {route.stops.map((stop) => {
                        const pt = topology.project(stop.location);
                        const isPickup =
                          stop.kind === 'pickup-restaurant' ||
                          stop.kind === 'pickup-hub';
                        const isHubStop =
                          stop.kind === 'dropoff-hub' || stop.kind === 'pickup-hub';

                        if (isHubStop) {
                          return (
                            <g key={`n-${route.id}-${stop.seq}`}>
                              <circle
                                cx={pt.x}
                                cy={pt.y}
                                r={9}
                                fill="#139A78"
                                stroke="#FFFFFF"
                                strokeWidth={2}
                              />
                              <text
                                x={pt.x}
                                y={pt.y + 3.5}
                                textAnchor="middle"
                                fontSize="9"
                                fontWeight="700"
                                fill="#FFFFFF"
                              >
                                H
                              </text>
                              <title>{stop.label}</title>
                            </g>
                          );
                        }

                        if (isPickup) {
                          return (
                            <g key={`n-${route.id}-${stop.seq}`}>
                              <rect
                                x={pt.x - 6}
                                y={pt.y - 6}
                                width={12}
                                height={12}
                                rx={3}
                                fill="#154334"
                                stroke="#FFFFFF"
                                strokeWidth={1.8}
                              />
                              <text
                                x={pt.x}
                                y={pt.y - 10}
                                textAnchor="middle"
                                fontSize="9"
                                fontWeight="700"
                                fill="#154334"
                              >
                                P
                              </text>
                              <title>{stop.label}</title>
                            </g>
                          );
                        }

                        return (
                          <g key={`n-${route.id}-${stop.seq}`}>
                            <circle
                              cx={pt.x}
                              cy={pt.y}
                              r={8.5}
                              fill={color}
                              stroke="#FFFFFF"
                              strokeWidth={2}
                            />
                            <text
                              x={pt.x}
                              y={pt.y + 3}
                              textAnchor="middle"
                              fontSize="9"
                              fontWeight="700"
                              fill="#FFFFFF"
                            >
                              {stop.seq}
                            </text>
                            <title>
                              {stop.label} ({stop.servings} serv · +{stop.cumulativeMinutes}m)
                            </title>
                          </g>
                        );
                      })}
                    </g>
                  );
                })}
              </svg>
            </div>
          </div>
        )}

        {/* Planned Routes List */}
        {plan.routes.length === 0 ? (
          <div className="py-8 text-center space-y-3 border-t border-[#EAE6DD]">
            <p className="text-sm text-[#6B7280]">
              No eligible batches or open shelter requests available for routing in this zone.
            </p>
            <button
              type="button"
              onClick={startHubPoolSimulation}
              className="min-h-[38px] px-4 py-1.5 rounded-lg bg-[#154334] hover:bg-[#0E3125] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>Start Live Wave</span>
            </button>
          </div>
        ) : (
          <div className="divide-y divide-[#EAE6DD] border-t border-[#EAE6DD]">
            {plan.routes.map((route, rIdx) => {
              const dropStops = route.stops.filter((s) => s.kind === 'dropoff-centre');
              const color = ROUTE_COLORS[rIdx % ROUTE_COLORS.length];
              const isSelected = selectedRouteId === route.id;
              const thermalPct = Math.min(
                100,
                Math.round((route.peakDangerMinutes / 240) * 100),
              );

              return (
                <div
                  key={route.id}
                  className={`py-4 px-2 rounded-lg space-y-2.5 text-xs transition-colors ${
                    isSelected ? 'bg-[#FAF8F3]' : ''
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2 font-mono text-[#6B7280]">
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedRouteId((cur) => (cur === route.id ? null : route.id))
                          }
                          className="inline-flex items-center gap-1.5 font-bold text-[#154334] hover:underline cursor-pointer"
                        >
                          <span
                            className="w-2.5 h-2.5 rounded-full inline-block"
                            style={{ backgroundColor: color }}
                          />
                          <span>{route.batchIds.join(' + ')}</span>
                        </button>
                        {route.isHubOrigin && (
                          <span className="px-1.5 py-0.5 rounded bg-[#EFF7F4] border border-[#C6E6DA] text-[#139A78] font-sans font-semibold text-[10px]">
                            Hub Origin
                          </span>
                        )}
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-1 text-[#2A2F38]">
                          <Truck className="w-3 h-3 text-[#139A78]" />
                          {route.driverName} ({route.driverDistanceToPickupKm} km to pickup)
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {route.routeMode === 'direct' ? 'Direct Express' : 'Via Hub'}
                        </span>
                      </div>

                      <div className="font-display text-sm sm:text-base font-bold text-[#2A2F38]">
                        {route.restaurantName} →{' '}
                        {dropStops
                          .map((s) => s.label.replace(/^Drop · /, ''))
                          .join(' → ')}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-3 shrink-0 font-mono tabular-nums">
                      <span className="text-[#139A78] font-semibold">
                        {route.totalServings} serv · {dropStops.length} stop
                        {dropStops.length > 1 ? 's' : ''} · {route.optimizedDistanceKm} km (
                        {route.estimatedTotalMinutes}m)
                      </span>
                      {onOpenTwin && (
                        <button
                          type="button"
                          onClick={() => {
                            openBatchTwin(route.batchId);
                            onOpenTwin(route.batchId);
                          }}
                          className="font-sans font-semibold text-[#154334] hover:underline inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Box className="w-3.5 h-3.5 text-[#139A78]" />
                          <span>3D Twin</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleDispatchSingle(route)}
                        className="font-sans min-h-[30px] px-2.5 py-1 rounded-md border border-[#154334] text-[#154334] hover:bg-[#154334] hover:text-white text-xs font-semibold cursor-pointer transition-colors"
                      >
                        Dispatch Route
                      </button>
                    </div>
                  </div>

                  {/* 240m Thermal Safety Budget Meter */}
                  <div className="flex items-center gap-3 font-mono text-[11px] text-[#52525B] tabular-nums">
                    <span>Peak Danger: {route.peakDangerMinutes}m / 240m</span>
                    <div className="flex-1 max-w-xs h-1.5 rounded-full bg-[#F3EFE6] overflow-hidden">
                      <div
                        className={`h-full ${
                          route.peakDangerMinutes >= 180
                            ? 'bg-[#EA6C53]'
                            : 'bg-[#139A78]'
                        }`}
                        style={{ width: `${thermalPct}%` }}
                      />
                    </div>
                    {route.distanceSavedKm > 0 && (
                      <span className="text-[#139A78] font-semibold">
                        -{route.distanceSavedKm} km vs 1-to-1 ({route.co2SavedKg} kg CO₂ saved)
                      </span>
                    )}
                  </div>

                  {/* Stop Sequence Details */}
                  <details open={isSelected || plan.routes.length <= 2} className="text-xs text-[#52525B]">
                    <summary className="cursor-pointer font-medium text-[#154334] hover:underline inline-flex items-center gap-1">
                      <Sparkles className="w-3 h-3 text-[#139A78]" />
                      <span>
                        Stop sequence & thermal telemetry ({route.stops.length} waypoints)
                      </span>
                    </summary>
                    <ol className="mt-2 divide-y divide-[#EAE6DD] border-t border-[#EAE6DD]">
                      {route.stops.map((stop) => (
                        <li
                          key={`${route.id}-${stop.seq}`}
                          className="py-2 flex flex-wrap items-center justify-between gap-2"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="font-mono font-bold text-[#154334]">
                              {stop.seq}.
                            </span>
                            <span className="font-medium text-[#2A2F38] truncate">
                              {stop.label}
                            </span>
                            <span className="font-mono text-[#139A78] font-semibold">
                              ({stop.servings} serv)
                            </span>
                            {stop.legDistanceKm > 0 && (
                              <span className="font-mono text-[11px] text-[#6B7280]">
                                +{stop.legDistanceKm} km
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-3 font-mono text-[11px] tabular-nums text-[#52525B]">
                            <span>+{stop.cumulativeMinutes}m ETA</span>
                            <span>{stop.projectedTempC.toFixed(1)}°C</span>
                            <span>{stop.projectedDangerMinutes}m danger</span>
                            {typeof stop.slackMinutes === 'number' && (
                              <span
                                className={
                                  stop.slackMinutes >= 0
                                    ? 'text-[#139A78]'
                                    : 'text-[#B91C1C]'
                                }
                              >
                                {stop.slackMinutes >= 0
                                  ? `${stop.slackMinutes}m slack`
                                  : `${Math.abs(stop.slackMinutes)}m late`}
                              </span>
                            )}
                          </div>
                        </li>
                      ))}
                    </ol>
                  </details>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Bottleneck Diagnostics */}
      {plan.unmatchedDiagnostics.length > 0 && (
        <div className="bg-white border border-[#EAE6DD] rounded-xl p-5 space-y-2.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#B45309] pb-2 border-b border-[#EAE6DD]">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>
              Constraint Bottlenecks ({plan.unmatchedDiagnostics.length} open shelter
              request{plan.unmatchedDiagnostics.length === 1 ? '' : 's'})
            </span>
          </div>
          <div className="divide-y divide-[#EAE6DD] text-xs">
            {plan.unmatchedDiagnostics.map((diag) => (
              <div
                key={diag.requestId}
                className="py-2.5 flex flex-wrap items-center justify-between gap-2"
              >
                <span className="font-semibold text-[#2A2F38]">
                  {diag.centreName} ({diag.remainingServings} needed)
                </span>
                <span className="text-[#6B7280]">{diag.reason}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
