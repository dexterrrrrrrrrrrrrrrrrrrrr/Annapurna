import type {
  AllocationMatch,
  Centre,
  CentreRequest,
  DeliveryJob,
  Driver,
  FoodBatch,
  Hub,
  LatLng,
  MatchScoreBreakdown,
  Restaurant,
} from '../types';
import {
  buildMatchExplanation,
  computeMatchScore,
  estimateRoadTravel,
  haversineKm,
  isDietCompatible,
  type HardRuleCheckResult,
} from './matchingEngine';
import { evaluateBatchSpoilage } from './spoilageEngine';

export type PlannerObjective = 'balanced' | 'min-spoilage' | 'min-distance';

export interface RoutePlannerOptions {
  areaId: string; // '__ALL__' or specific areaId
  objective: PlannerObjective;
  maxStopsPerRoute: number; // e.g., 2..5 shelters per multi-stop trip
  vehicleCapacityServings: number; // e.g., 60..220
  directCutoffSafeMin?: number; // skip hub below this thermal slack (default 85m)
  includeMatchedQueued?: boolean; // re-optimize un-picked-up Matched batches into multi-stop VRP
  activeDeliveries?: DeliveryJob[];
}

export interface PlannedRouteStop {
  seq: number;
  kind: 'pickup-restaurant' | 'dropoff-hub' | 'pickup-hub' | 'dropoff-centre';
  targetId: string;
  batchId?: string;
  requestId?: string;
  label: string;
  location: LatLng;
  servings: number;
  legDistanceKm: number;
  legMinutes: number;
  cumulativeMinutes: number;
  projectedTempC: number;
  projectedDangerMinutes: number;
  neededByMinutes?: number;
  slackMinutes?: number;
}

export interface PlannedVehicleRoute {
  id: string;
  areaId: string;
  batchId: string; // primary batch id (for legacy callers)
  batchIds: string[]; // all batches consolidated onto this vehicle tour
  consolidatedPickupsCount: number;
  isHubOrigin: boolean;
  restaurantId: string;
  restaurantName: string;
  driverId: string;
  driverName: string;
  driverPartnerType: Driver['partnerType'];
  driverVehicle: string;
  driverDistanceToPickupKm: number;
  routeMode: 'via-hub' | 'direct';
  totalServings: number;
  optimizedDistanceKm: number;
  baselineDistanceKm: number;
  distanceSavedKm: number;
  co2SavedKg: number;
  naiveTripsReplaced: number;
  estimatedTotalMinutes: number;
  peakDangerMinutes: number;
  stops: PlannedRouteStop[];
  allocations: AllocationMatch[];
}

export interface UnmatchedShelterDiagnostic {
  requestId: string;
  centreName: string;
  remainingServings: number;
  reason: string;
}

export interface RoutePlanSummary {
  routesCount: number;
  sheltersCovered: number;
  totalServings: number;
  totalOptimizedKm: number;
  totalBaselineKm: number;
  kmSaved: number;
  kmSavedPct: number;
  co2SavedKg: number;
  naiveTripsReplaced: number;
  peakDangerMinutes: number;
  solverPasses: number;
  consolidatedMultiPickupRoutes: number;
  hubOriginatedRoutes: number;
}

export interface RoutePlanResult {
  options: RoutePlannerOptions;
  routes: PlannedVehicleRoute[];
  summary: RoutePlanSummary;
  unmatchedDiagnostics: UnmatchedShelterDiagnostic[];
  supersededBatchIds: string[];
}

interface CandidateStopItem {
  request: CentreRequest;
  centre: Centre;
  servings: number;
  batchId: string;
  score: MatchScoreBreakdown;
}

interface BatchSupplyLot {
  batch: FoodBatch;
  restaurant: Restaurant;
  originKind: 'pickup-restaurant' | 'pickup-hub';
  originTargetId: string;
  originLabel: string;
  originLocation: LatLng;
  availableServings: number;
  safeTimeLeft: number;
}

function tourDistanceKm(origin: LatLng, items: CandidateStopItem[]): number {
  let dist = 0;
  let prev = origin;
  for (const item of items) {
    dist += estimateRoadTravel(prev, item.centre.location).distanceKm;
    prev = item.centre.location;
  }
  return Number(dist.toFixed(2));
}

function evaluateThermalSafetyAcrossBatches(
  origin: LatLng,
  seq: CandidateStopItem[],
  carriedBatches: FoodBatch[],
  baseOffsetMinutes: number,
  referenceTimeMs: number,
): boolean {
  let elapsed = baseOffsetMinutes;
  let prev = origin;
  for (const stop of seq) {
    const travel = estimateRoadTravel(prev, stop.centre.location);
    elapsed += travel.minutes + 4;
    for (const batch of carriedBatches) {
      const sp = evaluateBatchSpoilage(batch, referenceTimeMs, elapsed);
      if (sp.status === 'DO_NOT_SERVE' || sp.dangerMinutes >= 240) {
        return false;
      }
    }
    prev = stop.centre.location;
  }
  return true;
}

/**
 * Nearest-Neighbor sequence with Clarke-Wright geometric savings bias from depot/origin,
 * favoring tight clusters while respecting deadline urgency when needed.
 */
export function buildInitialStopSequence(
  origin: LatLng,
  items: CandidateStopItem[],
  objective: PlannerObjective,
): CandidateStopItem[] {
  const remaining = [...items];
  const ordered: CandidateStopItem[] = [];
  let cursor = origin;

  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestCost = Infinity;

    for (let i = 0; i < remaining.length; i++) {
      const cand = remaining[i];
      const leg = estimateRoadTravel(cursor, cand.centre.location);
      const fromOrigin = estimateRoadTravel(origin, cand.centre.location).distanceKm;
      const clarkeWrightBonus = ordered.length > 0 ? Math.max(0, fromOrigin - leg.distanceKm) * 0.2 : 0;

      const deadlinePenalty =
        objective === 'min-spoilage'
          ? cand.request.neededByMinutes * 0.14
          : objective === 'balanced'
            ? cand.request.neededByMinutes * 0.035
            : 0;
      const cost = leg.distanceKm - clarkeWrightBonus + deadlinePenalty;
      if (cost < bestCost) {
        bestCost = cost;
        bestIdx = i;
      }
    }

    const [chosen] = remaining.splice(bestIdx, 1);
    ordered.push(chosen);
    cursor = chosen.centre.location;
  }

  return ordered;
}

/**
 * Two-stage local search over drop-off stops:
 * 1) 2-Opt edge-crossing reversal
 * 2) Or-Opt single-stop relocation
 * Rejects any candidate move that pushes cumulative final-stop thermal danger >= 240 min.
 */
export function optimizeStopOrderWith2Opt(params: {
  origin: LatLng;
  items: CandidateStopItem[];
  batch: FoodBatch;
  extraBatches?: FoodBatch[];
  baseOffsetMinutes: number;
  referenceTimeMs: number;
}): {
  ordered: CandidateStopItem[];
  baselineKm: number;
  optimizedKm: number;
  passes: number;
} {
  const { origin, items, batch, extraBatches = [], baseOffsetMinutes, referenceTimeMs } = params;
  const baselineKm = tourDistanceKm(origin, items);
  if (items.length <= 2) {
    return { ordered: items, baselineKm, optimizedKm: baselineKm, passes: 1 };
  }

  const carried = [batch, ...extraBatches];
  let best = [...items];
  let bestKm = baselineKm;
  let improved = true;
  let passes = 0;

  while (improved && passes < 18) {
    improved = false;
    passes += 1;

    // Pass A: 2-Opt sub-tour reversals
    for (let i = 0; i < best.length - 1; i++) {
      for (let j = i + 1; j < best.length; j++) {
        const candidate = [
          ...best.slice(0, i),
          ...best.slice(i, j + 1).reverse(),
          ...best.slice(j + 1),
        ];
        const candKm = tourDistanceKm(origin, candidate);
        if (
          candKm + 0.01 < bestKm &&
          evaluateThermalSafetyAcrossBatches(
            origin,
            candidate,
            carried,
            baseOffsetMinutes,
            referenceTimeMs,
          )
        ) {
          best = candidate;
          bestKm = candKm;
          improved = true;
        }
      }
    }

    // Pass B: Or-Opt single-stop relocation (slides stop i into position j)
    for (let i = 0; i < best.length; i++) {
      for (let j = 0; j < best.length; j++) {
        if (i === j || j === i + 1) continue;
        const moving = best[i];
        const stripped = [...best.slice(0, i), ...best.slice(i + 1)];
        const insertAt = j > i ? j - 1 : j;
        const candidate = [
          ...stripped.slice(0, insertAt),
          moving,
          ...stripped.slice(insertAt),
        ];
        const candKm = tourDistanceKm(origin, candidate);
        if (
          candKm + 0.01 < bestKm &&
          evaluateThermalSafetyAcrossBatches(
            origin,
            candidate,
            carried,
            baseOffsetMinutes,
            referenceTimeMs,
          )
        ) {
          best = candidate;
          bestKm = candKm;
          improved = true;
        }
      }
    }
  }

  return {
    ordered: best,
    baselineKm,
    optimizedKm: bestKm,
    passes: Math.max(1, passes),
  };
}

function pickNearestAvailableDriver(params: {
  drivers: Driver[];
  areaId: string;
  firstPickupLoc: LatLng;
  totalServings: number;
  assignedDriverIds: Set<string>;
}): { driver: Driver | undefined; distanceToPickupKm: number } {
  const { drivers, areaId, firstPickupLoc, totalServings, assignedDriverIds } = params;
  const areaPool = drivers.filter((d) => d.areaId === areaId);
  const basePool = areaPool.length > 0 ? areaPool : drivers;
  const freshAvailable = basePool.filter(
    (d) => d.status === 'Available' && !assignedDriverIds.has(d.id),
  );
  const anyUnassigned = basePool.filter((d) => !assignedDriverIds.has(d.id));
  const choices =
    freshAvailable.length > 0
      ? freshAvailable
      : anyUnassigned.length > 0
        ? anyUnassigned
        : basePool;

  let bestDriver = choices[0];
  let bestScore = Infinity;
  let bestDistKm = 0;

  for (const drv of choices) {
    const distKm = Number(haversineKm(drv.location, firstPickupLoc).toFixed(2));
    const isBike = /bike|scooter/i.test(drv.vehicle);
    const isVan = /van|truck/i.test(drv.vehicle);
    const capacityPenalty =
      totalServings > 90 && isBike ? 6.5 : totalServings >= 120 && isVan ? -0.8 : 0;
    const availabilityPenalty = drv.status === 'Available' ? 0 : 2.5;
    const score = distKm + capacityPenalty + availabilityPenalty;
    if (score < bestScore) {
      bestScore = score;
      bestDriver = drv;
      bestDistKm = distKm;
    }
  }

  return {
    driver: bestDriver,
    distanceToPickupKm: bestDriver ? bestDistKm : 0,
  };
}

// Only re-plan fully queued, single-batch jobs; do not refund food already in transit.
export function canReoptimizeMatchedBatch(batchId: string, deliveries: DeliveryJob[] | undefined): boolean {
  if (!deliveries) return false;
  const related = deliveries.filter(j => j.status !== 'Cancelled' &&
    (j.batchId === batchId || j.stops.some(s => s.batchId === batchId)));
  return related.length > 0 && related.every(j =>
    (j.status === 'Awaiting Driver' || (j.status === 'At Hub' && j.leg === 2)) &&
    j.batchId === batchId && j.stops.every(s => s.batchId === batchId) &&
    !j.stops.some(s => s.kind === 'dropoff-centre' && s.completed));
}

/**
 * Solves multi-stop, multi-pickup capacitated vehicle routing + split-batch shelter
 * allocation under hard food-safety, dietary, allergen, and time-window constraints.
 */
export function solveShelterRoutePlan(params: {
  batches: FoodBatch[];
  requests: CentreRequest[];
  restaurants: Restaurant[];
  centres: Centre[];
  hubs: Hub[];
  drivers: Driver[];
  referenceTimeMs: number;
  options: RoutePlannerOptions;
}): RoutePlanResult {
  const {
    batches,
    requests,
    restaurants,
    centres,
    hubs,
    drivers,
    referenceTimeMs,
    options,
  } = params;

  const directCutoff = options.directCutoffSafeMin ?? 85;
  const maxStops = Math.max(1, Math.min(6, options.maxStopsPerRoute));
  const vehicleCap = Math.max(20, options.vehicleCapacityServings);
  const allowMatchedReopt = Boolean(options.includeMatchedQueued);

  const restById = new Map(restaurants.map((r) => [r.id, r]));
  const centreById = new Map(centres.map((c) => [c.id, c]));

  const supersededBatchIds: string[] = [];

  const scopedLots: BatchSupplyLot[] = [];
  for (const batch of batches) {
    if (options.areaId !== '__ALL__' && batch.areaId !== options.areaId) continue;
    if (batch.stage !== 'Confirmed' && batch.stage !== 'Matched' && batch.stage !== 'At hub') {
      continue;
    }

    if ((batch.stage === 'At hub' && batch.hubRecheck?.decision !== 'accepted') || (batch.directToHub && batch.stage !== 'At hub')) continue;
    const nowMetrics = evaluateBatchSpoilage(batch, referenceTimeMs, 0);
    if (nowMetrics.status === 'DO_NOT_SERVE' || nowMetrics.dangerMinutes >= 240) {
      continue;
    }

    const restaurant = restById.get(batch.restaurantId);
    if (!restaurant) continue;
    const hub = hubs.find((h) => h.areaId === batch.areaId);

    const freeDirect = Math.max(0, batch.confirmedServings - batch.allocatedServings);
    let availableServings = freeDirect;
    if (
      allowMatchedReopt &&
      batch.allocatedServings > 0 &&
      (batch.stage === 'Matched' || batch.stage === 'At hub') &&
      canReoptimizeMatchedBatch(batch.id, options.activeDeliveries) &&
      (options.activeDeliveries ?? []).filter(j => j.batchId === batch.id && j.status !== 'Cancelled').reduce((n,j) => n+j.servings,0) === batch.allocatedServings
    ) {
      availableServings = batch.confirmedServings;
      supersededBatchIds.push(batch.id);
    }

    if (availableServings <= 0) continue;

    const isAtHub = batch.stage === 'At hub' && Boolean(hub);
    scopedLots.push({
      batch,
      restaurant,
      originKind: isAtHub ? 'pickup-hub' : 'pickup-restaurant',
      originTargetId: isAtHub && hub ? hub.id : restaurant.id,
      originLabel: isAtHub && hub ? `Hub Pickup · ${hub.name}` : `Pickup · ${restaurant.name}`,
      originLocation: isAtHub && hub ? hub.location : restaurant.location,
      availableServings,
      safeTimeLeft: nowMetrics.safeTimeLeftMinutes,
    });
  }

  const remainingReq = new Map<string, number>();
  const scopedRequests: CentreRequest[] = [];
  for (const req of requests) {
    if (options.areaId !== '__ALL__' && req.areaId !== options.areaId) continue;
    if (req.status === 'Delivered') continue;

    // If we are re-optimizing queued Matched/At-hub batches, refund those unpicked servings to requests temporarily
    let need = Math.max(0, req.servingsNeeded - req.servingsAllocated);
    if (allowMatchedReopt && supersededBatchIds.length > 0 && options.activeDeliveries) {
      const queuedServingsForReq = options.activeDeliveries
        .filter((j) => {
          if (j.status !== 'Awaiting Driver' && j.status !== 'At Hub') return false;
          const touchesSuperseded =
            supersededBatchIds.includes(j.batchId) ||
            j.stops.some((s) => supersededBatchIds.includes(s.batchId));
          if (!touchesSuperseded) return false;
          return (
            j.requestId === req.id ||
            j.stops.some((s) => s.kind === 'dropoff-centre' && s.requestId === req.id)
          );
        })
        .reduce((sum, j) => {
          const matchingStops = j.stops.filter(
            (s) => s.kind === 'dropoff-centre' && s.requestId === req.id,
          );
          if (matchingStops.length > 0) {
            return sum + matchingStops.reduce((acc, s) => acc + (s.servings ?? 0), 0);
          }
          return sum + (j.requestId === req.id ? j.servings : 0);
        }, 0);
      need = Math.min(req.servingsNeeded - req.servingsReceived, need + queuedServingsForReq);
    }

    if (need > 0) {
      scopedRequests.push(req);
      remainingReq.set(req.id, need);
    }
  }

  const remainingBatch = new Map<string, number>(
    scopedLots.map((lot) => [lot.batch.id, lot.availableServings]),
  );

  // Order lots: min-spoilage -> lowest safe window first; min-distance -> group Hub/large first
  const orderedLots = [...scopedLots].sort((a, b) => {
    if (options.objective === 'min-spoilage') {
      return a.safeTimeLeft - b.safeTimeLeft;
    }
    if (options.objective === 'min-distance') {
      if (a.originKind !== b.originKind) {
        return a.originKind === 'pickup-hub' ? -1 : 1;
      }
      return (remainingBatch.get(b.batch.id) ?? 0) - (remainingBatch.get(a.batch.id) ?? 0);
    }
    return a.safeTimeLeft - b.safeTimeLeft;
  });

  const routes: PlannedVehicleRoute[] = [];
  const assignedDriverIds = new Set<string>();
  let totalPasses = 0;

  for (const primaryLot of orderedLots) {
    while (drivers.length > 0 && (remainingBatch.get(primaryLot.batch.id) ?? 0) > 0) {
      const primaryFree = remainingBatch.get(primaryLot.batch.id) ?? 0;
      const hub = hubs.find((h) => h.areaId === primaryLot.batch.areaId);

      // Step A: Optionally consolidate nearby compatible batches in same zone onto this vehicle tour!
      const tourLots: BatchSupplyLot[] = [primaryLot];
      let consolidatedCap = Math.min(primaryFree, vehicleCap);

      if (consolidatedCap < vehicleCap && options.objective !== 'min-spoilage') {
        for (const peerLot of orderedLots) {
          if (peerLot.batch.id === primaryLot.batch.id) continue;
          if (peerLot.batch.areaId !== primaryLot.batch.areaId) continue;
          const peerFree = remainingBatch.get(peerLot.batch.id) ?? 0;
          if (peerFree <= 0) continue;
          if (peerLot.batch.diet !== primaryLot.batch.diet) continue;
          if (peerLot.originKind !== primaryLot.originKind) continue;

          // Only merge if co-located at Hub OR nearby pickup (<= 2.8 km detour) and enough thermal slack
          const pickupDistKm = estimateRoadTravel(
            primaryLot.originLocation,
            peerLot.originLocation,
          ).distanceKm;
          const sameOrigin = primaryLot.originTargetId === peerLot.originTargetId;
          if (!sameOrigin && pickupDistKm > 2.8) continue;
          if (peerLot.safeTimeLeft < 75 || primaryLot.safeTimeLeft < 75) continue;

          const spaceLeft = vehicleCap - consolidatedCap;
          if (spaceLeft < 10) break;

          tourLots.push(peerLot);
          consolidatedCap += Math.min(peerFree, spaceLeft);
          if (tourLots.length >= 3 || consolidatedCap >= vehicleCap) break;
        }
      }

      // Compute feasible shelter requests for the consolidated load
      const feasibleCandidates: CandidateStopItem[] = [];
      for (const req of scopedRequests) {
        if (req.areaId !== primaryLot.batch.areaId) continue;
        const reqNeed = remainingReq.get(req.id) ?? 0;
        if (reqNeed <= 0) continue;

        const centre = centreById.get(req.centreId);
        if (!centre || !centre.isOpen) continue;

        // Every consolidated batch on the truck must be safe, diet-compatible, and allergen-clean for this shelter
        const exclusions = new Set(
          [...centre.excludedAllergens, ...req.allergies].map((a) => a.toLowerCase()),
        );
        const compatibleLots = tourLots.filter((lot) => {
          if (!isDietCompatible(lot.batch.diet, req.dietNeed)) return false;
          if (lot.batch.allergens.some((a) => exclusions.has(a.toLowerCase()))) return false;
          const directLeg = estimateRoadTravel(lot.originLocation, centre.location);
          const directEval = evaluateBatchSpoilage(
            lot.batch,
            referenceTimeMs,
            directLeg.minutes + 8,
          );
          return directEval.status !== 'DO_NOT_SERVE' && directEval.dangerMinutes < 240;
        });

        if (compatibleLots.length === 0) continue;

        // Filter out incompatible consolidated batches ONLY if needed; otherwise prefer first compatible lot
        const chosenBatchForItem = compatibleLots[0].batch;
        const legFromLastPickup = estimateRoadTravel(
          tourLots[tourLots.length - 1].originLocation,
          centre.location,
        );
        const score = computeMatchScore(
          req,
          consolidatedCap,
          reqNeed,
          primaryLot.safeTimeLeft,
          legFromLastPickup.distanceKm,
        );
        feasibleCandidates.push({
          request: req,
          centre,
          servings: Math.min(consolidatedCap, reqNeed),
          batchId: chosenBatchForItem.id,
          score,
        });
      }

      // If consolidated peer batches blocked all shelters, trim back to primaryLot only
      if (feasibleCandidates.length === 0 && tourLots.length > 1) {
        tourLots.splice(1);
        consolidatedCap = Math.min(primaryFree, vehicleCap);
        for (const req of scopedRequests) {
          if (req.areaId !== primaryLot.batch.areaId) continue;
          const reqNeed = remainingReq.get(req.id) ?? 0;
          if (reqNeed <= 0) continue;
          const centre = centreById.get(req.centreId);
          if (!centre || !centre.isOpen) continue;
          if (!isDietCompatible(primaryLot.batch.diet, req.dietNeed)) continue;
          const exclusions = new Set(
            [...centre.excludedAllergens, ...req.allergies].map((a) => a.toLowerCase()),
          );
          if (primaryLot.batch.allergens.some((a) => exclusions.has(a.toLowerCase()))) continue;
          const leg = estimateRoadTravel(primaryLot.originLocation, centre.location);
          const directEval = evaluateBatchSpoilage(
            primaryLot.batch,
            referenceTimeMs,
            leg.minutes + 8,
          );
          if (directEval.status === 'DO_NOT_SERVE' || directEval.dangerMinutes >= 240) continue;
          feasibleCandidates.push({
            request: req,
            centre,
            servings: Math.min(consolidatedCap, reqNeed),
            batchId: primaryLot.batch.id,
            score: computeMatchScore(
              req,
              consolidatedCap,
              reqNeed,
              primaryLot.safeTimeLeft,
              leg.distanceKm,
            ),
          });
        }
      }

      if (feasibleCandidates.length === 0) break;

      // Sort feasible drop-off shelters using Clarke-Wright / Objective weighting
      const lastPickupLoc = tourLots[tourLots.length - 1].originLocation;
      feasibleCandidates.sort((a, b) => {
        if (options.objective === 'min-distance') {
          const da = estimateRoadTravel(lastPickupLoc, a.centre.location).distanceKm;
          const db = estimateRoadTravel(lastPickupLoc, b.centre.location).distanceKm;
          return da - db;
        }
        if (options.objective === 'min-spoilage') {
          return a.request.neededByMinutes - b.request.neededByMinutes;
        }
        return b.score.total - a.score.total;
      });

      // Partition supply across consolidated batches proportionally/sequentially up to maxStops
      const lotSupplyLeft = new Map<string, number>();
      let totalLoaded = 0;
      for (const lot of tourLots) {
        const capLeft = vehicleCap - totalLoaded;
        const takeLot = Math.min(remainingBatch.get(lot.batch.id) ?? 0, capLeft);
        if (takeLot > 0) {
          lotSupplyLeft.set(lot.batch.id, takeLot);
          totalLoaded += takeLot;
        }
      }

      const chosenItems: CandidateStopItem[] = [];
      for (const cand of feasibleCandidates) {
        if (new Set(chosenItems.map(item => item.request.id)).size >= maxStops) break;
        const reqNeed = remainingReq.get(cand.request.id) ?? 0;
        let needLeft = reqNeed;

        // Try pulling from compatible batches on the vehicle
        for (const lot of tourLots) {
          if (needLeft <= 0) break;
          // Every portion allocated to this shelter must independently pass compatibility.
          if (!isDietCompatible(lot.batch.diet, cand.request.dietNeed)) continue;
          const exclusions = new Set([...cand.centre.excludedAllergens, ...cand.request.allergies].map(a => a.toLowerCase()));
          if (lot.batch.allergens.some(a => exclusions.has(a.toLowerCase()))) continue;
          const lotLeft = lotSupplyLeft.get(lot.batch.id) ?? 0;
          if (lotLeft <= 0) continue;
          const take = Math.min(lotLeft, needLeft);
          if (take <= 0) continue;

          // A shelter can receive portions of different batches. Keep each batch's own
          // manifest entry so the solver cannot over-allocate or scan the wrong QR.
          const existing = chosenItems.find((c) => c.request.id === cand.request.id && c.batchId === lot.batch.id);
          if (existing) {
            existing.servings += take;
          } else {
            chosenItems.push({
              ...cand,
              servings: take,
              batchId: lot.batch.id,
            });
          }
          lotSupplyLeft.set(lot.batch.id, lotLeft - take);
          needLeft -= take;
        }
      }

      if (chosenItems.length === 0) break;

      // Drop any consolidated batch whose servings weren't actually used
      const activeBatchUsage = new Map<string, number>();
      let usedAssigned = 0;
      for (const lot of tourLots) {
        const used = chosenItems.filter(item => item.batchId === lot.batch.id).reduce((n,item)=>n+item.servings,0);
        if (used > 0) {
          activeBatchUsage.set(lot.batch.id, used);
          usedAssigned += used;
        }
      }
      const activeLots = tourLots.filter((l) => (activeBatchUsage.get(l.batch.id) ?? 0) > 0);
      if (activeLots.length === 0 || usedAssigned <= 0) break;

      // Decide via-hub vs direct express:
      // - Never insert a dropoff-hub stop when batch is ALREADY at the Hub!
      // - Skip hub under 'min-spoilage' or low thermal buffer
      // - Under 'min-distance', only route via-hub if already at hub or hub consolidation beats direct
      const alreadyAtHub = activeLots.every((l) => l.originKind === 'pickup-hub');
      const minSafeAcrossLots = Math.min(...activeLots.map((l) => l.safeTimeLeft));
      const canConsiderHub =
        !alreadyAtHub &&
        activeLots.length === 1 &&
        Boolean(hub) &&
        minSafeAcrossLots >= directCutoff &&
        options.objective !== 'min-spoilage';

      // Estimate pickup tour distance across 1..N active pickup points
      let pickupLegsKm = 0;
      let pickupLegsMinutes = 6;
      for (let i = 1; i < activeLots.length; i++) {
        const leg = estimateRoadTravel(
          activeLots[i - 1].originLocation,
          activeLots[i].originLocation,
        );
        pickupLegsKm += leg.distanceKm;
        pickupLegsMinutes += leg.minutes + 4;
      }

      const lastPickupLocation = activeLots[activeLots.length - 1].originLocation;
      const legToHub =
        canConsiderHub && hub
          ? estimateRoadTravel(lastPickupLocation, hub.location)
          : null;

      // Evaluate whether via-hub makes sense distance/safety wise
      const hubBaseOffset = legToHub
        ? pickupLegsMinutes + legToHub.minutes + 12
        : pickupLegsMinutes;
      const hubOrigin = canConsiderHub && hub ? hub.location : lastPickupLocation;

      const hubNnSeq = buildInitialStopSequence(hubOrigin, chosenItems, options.objective);
      const hubOpt = optimizeStopOrderWith2Opt({
        origin: hubOrigin,
        items: hubNnSeq,
        batch: activeLots[0].batch,
        extraBatches: activeLots.slice(1).map((l) => l.batch),
        baseOffsetMinutes: hubBaseOffset,
        referenceTimeMs,
      });

      const directNnSeq = buildInitialStopSequence(
        lastPickupLocation,
        chosenItems,
        options.objective,
      );
      const directOpt = optimizeStopOrderWith2Opt({
        origin: lastPickupLocation,
        items: directNnSeq,
        batch: activeLots[0].batch,
        extraBatches: activeLots.slice(1).map((l) => l.batch),
        baseOffsetMinutes: pickupLegsMinutes,
        referenceTimeMs,
      });

      let useHub =
        Boolean(canConsiderHub && hub && legToHub) &&
        evaluateThermalSafetyAcrossBatches(
          hubOrigin,
          hubOpt.ordered,
          activeLots.map((l) => l.batch),
          hubBaseOffset,
          referenceTimeMs,
        );

      if (useHub && options.objective === 'min-distance' && legToHub) {
        const viaHubTotalKm = legToHub.distanceKm + hubOpt.optimizedKm;
        if (viaHubTotalKm > directOpt.optimizedKm + 0.4) {
          useHub = false;
        }
      }

      const finalOpt = useHub ? hubOpt : directOpt;
      if (!evaluateThermalSafetyAcrossBatches(useHub ? hubOrigin : lastPickupLocation, finalOpt.ordered, activeLots.map(l=>l.batch), useHub ? hubBaseOffset : pickupLegsMinutes, referenceTimeMs)) break;
      totalPasses += finalOpt.passes;

      // Construct exact stops sequence with cumulative thermal telemetry
      const stops: PlannedRouteStop[] = [];
      let cumMin = 0;
      let cumOptKm = 0;
      let peakDanger = 0;

      for (let idx = 0; idx < activeLots.length; idx++) {
        const lot = activeLots[idx];
        const servForLot = activeBatchUsage.get(lot.batch.id) ?? 0;
        let legKm = 0;
        let legMin = 6;
        if (idx > 0) {
          const leg = estimateRoadTravel(
            activeLots[idx - 1].originLocation,
            lot.originLocation,
          );
          legKm = leg.distanceKm;
          legMin = leg.minutes + 4;
        }
        cumMin += legMin;
        cumOptKm += legKm;
        const m = evaluateBatchSpoilage(lot.batch, referenceTimeMs, cumMin);
        peakDanger = Math.max(peakDanger, m.dangerMinutes);
        stops.push({
          seq: stops.length + 1,
          kind: lot.originKind,
          targetId: lot.originTargetId,
          batchId: lot.batch.id,
          label: lot.originLabel,
          location: lot.originLocation,
          servings: servForLot,
          legDistanceKm: legKm,
          legMinutes: legMin,
          cumulativeMinutes: cumMin,
          projectedTempC: m.tempC,
          projectedDangerMinutes: m.dangerMinutes,
        });
      }

      let cursorLoc = lastPickupLocation;

      if (useHub && hub && legToHub) {
        cumMin += legToHub.minutes + 12;
        cumOptKm += legToHub.distanceKm;
        const hubMetric = evaluateBatchSpoilage(activeLots[0].batch, referenceTimeMs, cumMin);
        peakDanger = Math.max(peakDanger, hubMetric.dangerMinutes);
        stops.push({
          seq: stops.length + 1,
          kind: 'dropoff-hub',
          targetId: hub.id,
          batchId: activeLots[0].batch.id,
          label: `Hub Intake · ${hub.name}`,
          location: hub.location,
          servings: usedAssigned,
          legDistanceKm: legToHub.distanceKm,
          legMinutes: legToHub.minutes + 12,
          cumulativeMinutes: cumMin,
          projectedTempC: hubMetric.tempC,
          projectedDangerMinutes: hubMetric.dangerMinutes,
        });
        cursorLoc = hub.location;
      }

      const acceptedItems: CandidateStopItem[] = [];
      for (const item of finalOpt.ordered) {
        const leg = estimateRoadTravel(cursorLoc, item.centre.location);
        const nextMin = cumMin + leg.minutes + 4;
        const stopMetric = evaluateBatchSpoilage(
          (activeLots.find(l => l.batch.id === item.batchId) ?? activeLots[0]).batch,
          referenceTimeMs,
          nextMin,
        );
        if (stopMetric.status === 'DO_NOT_SERVE' || stopMetric.dangerMinutes >= 240 || nextMin > item.request.neededByMinutes) {
          continue;
        }
        cumMin = nextMin;
        cumOptKm += leg.distanceKm;
        peakDanger = Math.max(peakDanger, stopMetric.dangerMinutes);
        stops.push({
          seq: stops.length + 1,
          kind: 'dropoff-centre',
          targetId: item.centre.id,
          batchId: item.batchId,
          requestId: item.request.id,
          label: `Drop · ${item.centre.name}`,
          location: item.centre.location,
          servings: item.servings,
          legDistanceKm: leg.distanceKm,
          legMinutes: leg.minutes + 4,
          cumulativeMinutes: cumMin,
          projectedTempC: stopMetric.tempC,
          projectedDangerMinutes: stopMetric.dangerMinutes,
          neededByMinutes: item.request.neededByMinutes,
          slackMinutes: item.request.neededByMinutes - cumMin,
        });
        acceptedItems.push(item);
        cursorLoc = item.centre.location;
      }

      if (acceptedItems.length !== finalOpt.ordered.length || acceptedItems.length === 0) {
        break;
      }

      const routeServings = acceptedItems.reduce((s, x) => s + x.servings, 0);

      // Reserve exactly the accepted drop-offs, not the tentative pickup manifest.
      for (const lot of activeLots) {
        const usedHere = acceptedItems.filter(item => item.batchId === lot.batch.id).reduce((n,item) => n+item.servings,0);
        remainingBatch.set(lot.batch.id, Math.max(0, (remainingBatch.get(lot.batch.id) ?? 0) - usedHere));
        const pickup = stops.find(s => s.batchId === lot.batch.id && (s.kind === 'pickup-restaurant' || s.kind === 'pickup-hub'));
        if (pickup) pickup.servings = usedHere;
      }
      for (const item of acceptedItems) {
        remainingReq.set(item.request.id, Math.max(0, (remainingReq.get(item.request.id) ?? 0) - item.servings));
      }

      // Compute TRUE naive 1-to-1 baseline: individual point-to-point trips per stop
      let naiveBaselineKm = 0;
      for (const item of acceptedItems) {
        const sourceLot =
          activeLots.find((l) => l.batch.id === item.batchId) ?? activeLots[0];
        if (useHub && hub) {
          naiveBaselineKm +=
            estimateRoadTravel(sourceLot.originLocation, hub.location).distanceKm +
            estimateRoadTravel(hub.location, item.centre.location).distanceKm;
        } else {
          naiveBaselineKm += estimateRoadTravel(
            sourceLot.originLocation,
            item.centre.location,
          ).distanceKm;
        }
      }
      // Also factor un-reordered tour km if single-stop or hub-split so baselineKm >= optimizedKm
      const optimizedKm = Number(cumOptKm.toFixed(2));
      const baselineKm = Number(
        Math.max(optimizedKm, naiveBaselineKm, finalOpt.baselineKm + (legToHub?.distanceKm ?? 0)).toFixed(2),
      );
      const distanceSavedKm = Number(Math.max(0, baselineKm - optimizedKm).toFixed(2));
      const co2SavedKg = Number((distanceSavedKm * 0.192).toFixed(2));

      // Pick nearest available driver matching vehicle capacity
      const { driver: chosenDriver, distanceToPickupKm } = pickNearestAvailableDriver({
        drivers,
        areaId: primaryLot.batch.areaId,
        firstPickupLoc: activeLots[0].originLocation,
        totalServings: routeServings,
        assignedDriverIds,
      });
      if (chosenDriver) {
        assignedDriverIds.add(chosenDriver.id);
      }

      const effectiveRouteMode: 'via-hub' | 'direct' =
        useHub || alreadyAtHub ? 'via-hub' : 'direct';

      const allocations: AllocationMatch[] = acceptedItems.map((item, idx) => {
        const stopRow = stops.find((s) => s.requestId === item.request.id && s.batchId === item.batchId);
        const etaMin = stopRow?.cumulativeMinutes ?? cumMin;
        const dangerMin = stopRow?.projectedDangerMinutes ?? peakDanger;
        const matchedLot =
          activeLots.find((l) => l.batch.id === item.batchId) ?? activeLots[0];
        const hardCheck: HardRuleCheckResult = {
          allowed: true,
          routeMode: effectiveRouteMode,
          estimatedDistanceKm: optimizedKm,
          estimatedArrivalMinutes: etaMin,
          projectedDangerAtArrival: dangerMin,
          currentSafeTimeLeft: matchedLot.safeTimeLeft,
        };
        return {
          id: `M-VRP-${Date.now().toString().slice(-4)}-${routes.length + 1}-${idx + 1}`,
          batchId: matchedLot.batch.id,
          requestId: item.request.id,
          restaurantId: matchedLot.restaurant.id,
          centreId: item.centre.id,
          servings: item.servings,
          routeMode: effectiveRouteMode,
          estimatedDistanceKm: optimizedKm,
          estimatedArrivalMinutes: etaMin,
          projectedDangerAtArrival: dangerMin,
          score: item.score,
          explanation: `Multi-Stop VRP (${options.objective}): ${buildMatchExplanation(matchedLot.batch, item.centre, item.servings, hardCheck, item.score)}`,
          isAdminOverride: false,
          createdAt: new Date(referenceTimeMs).toISOString(),
        };
      });

      const uniqueBatchIds = activeLots.map((l) => l.batch.id);
      const uniqueRestNames = Array.from(
        new Set(activeLots.map((l) => l.restaurant.name)),
      );

      routes.push({
        id: `PLAN-${routes.length + 1}`,
        areaId: primaryLot.batch.areaId,
        batchId: primaryLot.batch.id,
        batchIds: uniqueBatchIds,
        consolidatedPickupsCount: activeLots.length,
        isHubOrigin: alreadyAtHub,
        restaurantId: primaryLot.restaurant.id,
        restaurantName:
          uniqueRestNames.length > 1
            ? `${uniqueRestNames[0]} + ${uniqueRestNames.length - 1} kitchen${uniqueRestNames.length > 2 ? 's' : ''}`
            : primaryLot.restaurant.name,
        driverId: chosenDriver?.id ?? 'D-01',
        driverName: chosenDriver?.name ?? 'Volunteer Partner',
        driverPartnerType: chosenDriver?.partnerType ?? 'NGO Volunteer',
        driverVehicle: chosenDriver?.vehicle ?? 'EV Van',
        driverDistanceToPickupKm: distanceToPickupKm,
        routeMode: effectiveRouteMode,
        totalServings: routeServings,
        optimizedDistanceKm: optimizedKm,
        baselineDistanceKm: baselineKm,
        distanceSavedKm,
        co2SavedKg,
        naiveTripsReplaced: Math.max(0, acceptedItems.length - 1),
        estimatedTotalMinutes: cumMin,
        peakDangerMinutes: peakDanger,
        stops,
        allocations,
      });
    }
  }

  // Compute bottleneck diagnostics for any remaining unmet shelter demand
  const unmatchedDiagnostics: UnmatchedShelterDiagnostic[] = [];
  for (const req of scopedRequests) {
    const leftNeed = remainingReq.get(req.id) ?? 0;
    if (leftNeed <= 0) continue;

    const centre = centreById.get(req.centreId);
    let reason = 'No remaining unallocated servings in this zone.';

    const areaLeftLots = scopedLots.filter(
      (l) => l.batch.areaId === req.areaId && (remainingBatch.get(l.batch.id) ?? 0) > 0,
    );
    if (!centre?.isOpen) {
      reason = `${req.centreName} is currently closed.`;
    } else if (areaLeftLots.length > 0) {
      const anyDietOk = areaLeftLots.some((l) => isDietCompatible(l.batch.diet, req.dietNeed));
      if (!anyDietOk) {
        reason = `Requires ${req.dietNeed} meals; remaining pool stock differs.`;
      } else {
        const exclusions = new Set(
          [...(centre?.excludedAllergens ?? []), ...req.allergies].map((a) => a.toLowerCase()),
        );
        const anyAllergenOk = areaLeftLots.some(
          (l) =>
            isDietCompatible(l.batch.diet, req.dietNeed) &&
            !l.batch.allergens.some((a) => exclusions.has(a.toLowerCase())),
        );
        if (!anyAllergenOk) {
          reason = 'Excluded due to allergen restrictions.';
        } else {
          reason =
            'Remaining batch thermal window cannot reach this stop within 240 danger minutes.';
        }
      }
    }

    unmatchedDiagnostics.push({
      requestId: req.id,
      centreName: req.centreName,
      remainingServings: leftNeed,
      reason,
    });
  }

  const coveredCentreIds = new Set<string>();
  routes.forEach((r) =>
    r.stops
      .filter((s) => s.kind === 'dropoff-centre')
      .forEach((s) => coveredCentreIds.add(s.targetId)),
  );

  const totalOptimizedKm = Number(
    routes.reduce((s, r) => s + r.optimizedDistanceKm, 0).toFixed(2),
  );
  const totalBaselineKm = Number(
    routes.reduce((s, r) => s + r.baselineDistanceKm, 0).toFixed(2),
  );
  const kmSaved = Number(Math.max(0, totalBaselineKm - totalOptimizedKm).toFixed(2));
  const kmSavedPct =
    totalBaselineKm > 0 ? Math.round((kmSaved / totalBaselineKm) * 100) : 0;

  return {
    options,
    routes,
    summary: {
      routesCount: routes.length,
      sheltersCovered: coveredCentreIds.size,
      totalServings: routes.reduce((s, r) => s + r.totalServings, 0),
      totalOptimizedKm,
      totalBaselineKm,
      kmSaved,
      kmSavedPct,
      co2SavedKg: Number(routes.reduce((s, r) => s + r.co2SavedKg, 0).toFixed(2)),
      naiveTripsReplaced: routes.reduce((s, r) => s + r.naiveTripsReplaced, 0),
      peakDangerMinutes: routes.reduce(
        (maxD, r) => Math.max(maxD, r.peakDangerMinutes),
        0,
      ),
      solverPasses: Math.max(1, totalPasses),
      consolidatedMultiPickupRoutes: routes.filter((r) => r.consolidatedPickupsCount > 1)
        .length,
      hubOriginatedRoutes: routes.filter((r) => r.isHubOrigin).length,
    },
    unmatchedDiagnostics,
    supersededBatchIds: Array.from(new Set(supersededBatchIds)),
  };
}
