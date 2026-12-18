import type {
  AllocationMatch,
  Centre,
  CentreDietNeed,
  CentreRequest,
  FoodBatch,
  Hub,
  LatLng,
  MatchScoreBreakdown,
  Restaurant,
} from '../types';
import { evaluateBatchSpoilage } from './spoilageEngine';

/**
 * Haversine straight-line distance in km.
 */
export function haversineKm(a: LatLng, b: LatLng): number {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const lat1 = (a.lat * Math.PI) / 180;
  const lat2 = (b.lat * Math.PI) / 180;
  const x =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
  return R * c;
}

/**
 * Prompt specification:
 * Estimate road distance as straight-line x 1.3 at 18 km/h.
 */
export function estimateRoadTravel(
  from: LatLng,
  to: LatLng,
): { distanceKm: number; minutes: number } {
  const straight = haversineKm(from, to);
  const roadKm = Math.max(0.4, straight * 1.3);
  const minutes = Math.max(4, Math.round((roadKm / 18) * 60));
  return {
    distanceKm: Number(roadKm.toFixed(2)),
    minutes,
  };
}

export function isDietCompatible(
  batchDiet: FoodBatch['diet'],
  centreNeed: CentreDietNeed,
): boolean {
  if (centreNeed === 'non-veg-ok') return true;
  if (centreNeed === 'veg' || centreNeed === 'jain' || centreNeed === 'soft-veg') {
    return batchDiet === 'veg';
  }
  return false;
}

export interface HardRuleCheckResult {
  allowed: boolean;
  reason?: string;
  routeMode: 'via-hub' | 'direct';
  estimatedDistanceKm: number;
  estimatedArrivalMinutes: number;
  projectedDangerAtArrival: number;
  currentSafeTimeLeft: number;
}

/**
 * Hard rules checked FIRST (cannot be overridden even by Admin):
 * 1. Batch active & available servings > 0 & currently not DO_NOT_SERVE
 * 2. Diet compatible
 * 3. Zero allergen overlap
 * 4. Centre is open
 * 5. Danger clock MUST still be under 240 min at estimated arrival (including hub time if via hub;
 *    if safe time is short, skip hub and go direct; if even direct exceeds 240 min -> HARD BLOCK).
 */
export function evaluateHardRules(
  batch: FoodBatch,
  request: CentreRequest,
  restaurant: Restaurant,
  centre: Centre,
  hub: Hub | undefined,
  referenceTimeMs: number,
): HardRuleCheckResult {
  const available = batch.confirmedServings - batch.allocatedServings;

  if (batch.stage === 'Expired' || batch.stage === 'Cancelled') {
    return {
      allowed: false,
      reason: `Batch ${batch.id} is ${batch.stage} and cannot be matched.`,
      routeMode: 'direct',
      estimatedDistanceKm: 0,
      estimatedArrivalMinutes: 0,
      projectedDangerAtArrival: 999,
      currentSafeTimeLeft: 0,
    };
  }

  if (batch.stage !== 'Confirmed' && batch.stage !== 'Matched' && batch.stage !== 'At hub') {
    return {
      allowed: false,
      reason: `Batch ${batch.id} is in stage "${batch.stage}" and not available for matching.`,
      routeMode: 'direct',
      estimatedDistanceKm: 0,
      estimatedArrivalMinutes: 0,
      projectedDangerAtArrival: 999,
      currentSafeTimeLeft: 0,
    };
  }

  if ((batch.stage === 'At hub' && batch.hubRecheck?.decision !== 'accepted') ||
      (batch.directToHub && batch.stage !== 'At hub')) {
    return {allowed:false,reason:'Waiting for verified hub intake.',routeMode:'via-hub',estimatedDistanceKm:0,estimatedArrivalMinutes:0,projectedDangerAtArrival:999,currentSafeTimeLeft:0};
  }

  if (available <= 0) {
    return {
      allowed: false,
      reason: `Batch ${batch.id} has no remaining unallocated servings.`,
      routeMode: 'direct',
      estimatedDistanceKm: 0,
      estimatedArrivalMinutes: 0,
      projectedDangerAtArrival: 0,
      currentSafeTimeLeft: 0,
    };
  }

  if (!centre.isOpen) {
    return {
      allowed: false,
      reason: `${centre.name} is currently closed.`,
      routeMode: 'direct',
      estimatedDistanceKm: 0,
      estimatedArrivalMinutes: 0,
      projectedDangerAtArrival: 0,
      currentSafeTimeLeft: 0,
    };
  }

  if (!isDietCompatible(batch.diet, request.dietNeed)) {
    return {
      allowed: false,
      reason: `Diet mismatch: batch is ${batch.diet}, but ${centre.name} requires ${request.dietNeed}.`,
      routeMode: 'direct',
      estimatedDistanceKm: 0,
      estimatedArrivalMinutes: 0,
      projectedDangerAtArrival: 0,
      currentSafeTimeLeft: 0,
    };
  }

  const combinedExclusions = new Set(
    [...centre.excludedAllergens, ...request.allergies].map((a) => a.toLowerCase()),
  );
  const allergenConflict = batch.allergens.find((a) =>
    combinedExclusions.has(a.toLowerCase()),
  );
  if (allergenConflict) {
    return {
      allowed: false,
      reason: `Allergen conflict: batch contains ${allergenConflict}, excluded by ${centre.name}.`,
      routeMode: 'direct',
      estimatedDistanceKm: 0,
      estimatedArrivalMinutes: 0,
      projectedDangerAtArrival: 0,
      currentSafeTimeLeft: 0,
    };
  }

  const nowMetrics = evaluateBatchSpoilage(batch, referenceTimeMs, 0);
  if (nowMetrics.status === 'DO_NOT_SERVE' || nowMetrics.dangerMinutes >= 240) {
    return {
      allowed: false,
      reason: `Safety block: batch ${batch.id} is DO NOT SERVE (${nowMetrics.dangerMinutes} danger min, gas ${nowMetrics.gasIndex}).`,
      routeMode: 'direct',
      estimatedDistanceKm: 0,
      estimatedArrivalMinutes: 0,
      projectedDangerAtArrival: nowMetrics.dangerMinutes,
      currentSafeTimeLeft: 0,
    };
  }

  // Evaluate direct travel vs via-hub travel (Leg 1 + 12 min hub recheck + Leg 2)
  const directTravel = estimateRoadTravel(batch.stage === 'At hub' && hub ? hub.location : restaurant.location, centre.location);
  const directArrivalMin = directTravel.minutes + 8; // pickup + handover buffer

  let viaHubDistanceKm = directTravel.distanceKm;
  let viaHubArrivalMin = directArrivalMin;
  if (hub && batch.stage !== 'At hub') {
    const leg1 = estimateRoadTravel(restaurant.location, hub.location);
    const leg2 = estimateRoadTravel(hub.location, centre.location);
    viaHubDistanceKm = Number((leg1.distanceKm + leg2.distanceKm).toFixed(2));
    viaHubArrivalMin = leg1.minutes + 12 + leg2.minutes + 6;
  }

  const arrivalViaHubMetrics = evaluateBatchSpoilage(
    batch,
    referenceTimeMs,
    viaHubArrivalMin,
  );
  const arrivalDirectMetrics = evaluateBatchSpoilage(
    batch,
    referenceTimeMs,
    directArrivalMin,
  );

  // Rule: Use hub normally, but if safe time is short (< 85 min) or via-hub exceeds 240 danger min, skip hub and go direct!
  const shouldUseHub =
    Boolean(hub) &&
    batch.stage !== 'At hub' &&
    nowMetrics.safeTimeLeftMinutes >= 85 &&
    arrivalViaHubMetrics.dangerMinutes < 240 &&
    arrivalViaHubMetrics.status !== 'DO_NOT_SERVE';

  if (shouldUseHub) {
    return {
      allowed: true,
      routeMode: 'via-hub',
      estimatedDistanceKm: viaHubDistanceKm,
      estimatedArrivalMinutes: viaHubArrivalMin,
      projectedDangerAtArrival: arrivalViaHubMetrics.dangerMinutes,
      currentSafeTimeLeft: nowMetrics.safeTimeLeftMinutes,
    };
  }

  // Try direct route
  if (
    arrivalDirectMetrics.dangerMinutes < 240 &&
    arrivalDirectMetrics.status !== 'DO_NOT_SERVE'
  ) {
    return {
      allowed: true,
      routeMode: 'direct',
      estimatedDistanceKm: directTravel.distanceKm,
      estimatedArrivalMinutes: directArrivalMin,
      projectedDangerAtArrival: arrivalDirectMetrics.dangerMinutes,
      currentSafeTimeLeft: nowMetrics.safeTimeLeftMinutes,
    };
  }

  return {
    allowed: false,
    reason: `Safety block: even direct delivery (${directArrivalMin} min) arrives at ${arrivalDirectMetrics.dangerMinutes} danger min (>= 240 min limit).`,
    routeMode: 'direct',
    estimatedDistanceKm: directTravel.distanceKm,
    estimatedArrivalMinutes: directArrivalMin,
    projectedDangerAtArrival: arrivalDirectMetrics.dangerMinutes,
    currentSafeTimeLeft: nowMetrics.safeTimeLeftMinutes,
  };
}

/**
 * Score 0-100:
 * - Urgency of need: 35%
 * - Safe time left: 30%
 * - Distance: 20%
 * - Quantity fit: 15%
 */
export function computeMatchScore(
  request: CentreRequest,
  availableServings: number,
  remainingNeed: number,
  safeTimeLeftMinutes: number,
  distanceKm: number,
): MatchScoreBreakdown {
  // Urgency (35 pts): shorter neededByMinutes & high urgency -> higher score
  const urgencyBase =
    request.urgency === 'high' ? 1.0 : request.urgency === 'medium' ? 0.72 : 0.45;
  const timeUrgency = Math.max(0, Math.min(1, 1 - (request.neededByMinutes - 20) / 150));
  const urgencyScore = Number(((urgencyBase * 0.6 + timeUrgency * 0.4) * 35).toFixed(1));

  // Safe time left (30 pts): prioritize rescuing batches that have less safe time left (so they aren't wasted), while still safe to deliver
  const rescuePriority = Math.max(
    0.2,
    Math.min(1, 1 - (safeTimeLeftMinutes - 30) / 210),
  );
  const safeTimeScore = Number((rescuePriority * 30).toFixed(1));

  // Distance (20 pts): closer is better (0.5 km -> 20 pts, 8+ km -> 2 pts)
  const distNorm = Math.max(0.1, Math.min(1, 1 - (distanceKm - 0.5) / 8));
  const distanceScore = Number((distNorm * 20).toFixed(1));

  // Quantity fit (15 pts): how cleanly the available servings cover the request
  const alloc = Math.min(availableServings, remainingNeed);
  const fitRatio = alloc / Math.max(1, Math.max(remainingNeed, availableServings * 0.6));
  const quantityFitScore = Number((Math.min(1, fitRatio) * 15).toFixed(1));

  const total = Math.min(
    100,
    Math.round(urgencyScore + safeTimeScore + distanceScore + quantityFitScore),
  );

  return {
    urgencyScore,
    safeTimeScore,
    distanceScore,
    quantityFitScore,
    total,
  };
}

export function buildMatchExplanation(
  batch: FoodBatch,
  centre: Centre,
  servings: number,
  hardCheck: HardRuleCheckResult,
  score: MatchScoreBreakdown,
): string {
  const routeNote =
    hardCheck.routeMode === 'direct'
      ? `Direct express route (${hardCheck.estimatedArrivalMinutes} min, skips hub to protect safe window)`
      : `Routed via Hub (${hardCheck.estimatedArrivalMinutes} min total, arrives at ${hardCheck.projectedDangerAtArrival} danger min < 240 limit)`;

  return `${servings} servings from ${batch.restaurantName} -> ${centre.name} · Score ${score.total}/100 (Urgency ${score.urgencyScore}/35, Safe window ${score.safeTimeScore}/30, Distance ${score.distanceScore}/20, Fit ${score.quantityFitScore}/15) · ${routeNote}.`;
}

/**
 * Runs multi-batch / batch-splitting matching across all open requests and confirmed batches.
 * Never allocates more than available.
 */
export function runGreedySmartMatching(params: {
  batches: FoodBatch[];
  requests: CentreRequest[];
  restaurants: Restaurant[];
  centres: Centre[];
  hubs: Hub[];
  referenceTimeMs: number;
}): AllocationMatch[] {
  const { batches, requests, restaurants, centres, hubs, referenceTimeMs } = params;

  const restById = new Map(restaurants.map((r) => [r.id, r]));
  const centreById = new Map(centres.map((c) => [c.id, c]));

  const remainingBatch = new Map<string, number>();
  batches.forEach((b) => {
    const avail = Math.max(0, b.confirmedServings - b.allocatedServings);
    if (
      avail > 0 &&
      (b.stage === 'Confirmed' || b.stage === 'Matched' || b.stage === 'At hub')
    ) {
      remainingBatch.set(b.id, avail);
    }
  });

  const remainingReq = new Map<string, number>();
  requests.forEach((req) => {
    const need = Math.max(0, req.servingsNeeded - req.servingsAllocated);
    if (need > 0 && req.status !== 'Delivered') {
      remainingReq.set(req.id, need);
    }
  });

  const newMatches: AllocationMatch[] = [];

  // Iteratively pick highest-scoring valid (batch, request) pair until no valid pairs remain
  for (let iter = 0; iter < 50; iter++) {
    let bestCandidate: {
      batch: FoodBatch;
      request: CentreRequest;
      centre: Centre;
      hardCheck: HardRuleCheckResult;
      score: MatchScoreBreakdown;
      alloc: number;
    } | null = null;

    for (const request of requests) {
      const need = remainingReq.get(request.id) ?? 0;
      if (need <= 0) continue;
      const centre = centreById.get(request.centreId);
      if (!centre) continue;

      for (const batch of batches) {
        if (batch.areaId !== request.areaId) continue;
        const avail = remainingBatch.get(batch.id) ?? 0;
        if (avail <= 0) continue;

        const restaurant = restById.get(batch.restaurantId);
        if (!restaurant) continue;

        const hub = hubs.find((h) => h.areaId === batch.areaId);
        const virtualBatch: FoodBatch = {
          ...batch,
          allocatedServings: batch.confirmedServings - avail,
        };

        const hardCheck = evaluateHardRules(
          virtualBatch,
          request,
          restaurant,
          centre,
          hub,
          referenceTimeMs,
        );
        if (!hardCheck.allowed || hardCheck.estimatedArrivalMinutes > request.neededByMinutes) continue;

        const score = computeMatchScore(
          request,
          avail,
          need,
          hardCheck.currentSafeTimeLeft,
          hardCheck.estimatedDistanceKm,
        );

        const alloc = Math.min(avail, need);
        if (!bestCandidate || score.total > bestCandidate.score.total) {
          bestCandidate = {
            batch,
            request,
            centre,
            hardCheck,
            score,
            alloc,
          };
        }
      }
    }

    if (!bestCandidate) break;

    const { batch, request, centre, hardCheck, score, alloc } = bestCandidate;
    remainingBatch.set(batch.id, (remainingBatch.get(batch.id) ?? 0) - alloc);
    remainingReq.set(request.id, (remainingReq.get(request.id) ?? 0) - alloc);

    newMatches.push({
      id: `M-${Date.now().toString().slice(-4)}-${iter + 1}`,
      batchId: batch.id,
      requestId: request.id,
      restaurantId: batch.restaurantId,
      centreId: centre.id,
      servings: alloc,
      routeMode: hardCheck.routeMode,
      estimatedDistanceKm: hardCheck.estimatedDistanceKm,
      estimatedArrivalMinutes: hardCheck.estimatedArrivalMinutes,
      projectedDangerAtArrival: hardCheck.projectedDangerAtArrival,
      score,
      explanation: buildMatchExplanation(batch, centre, alloc, hardCheck, score),
      isAdminOverride: false,
      createdAt: new Date(referenceTimeMs).toISOString(),
    });
  }

  return newMatches;
}
