import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Bot,
  Box,
  Check,
  CheckCircle2,
  ChefHat,
  Clock,
  CloudRain,
  Database,
  GitBranch,
  HeartHandshake,
  Loader2,
  Map as MapIcon,
  Navigation,
  RefreshCw,
  Route as RouteIcon,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Thermometer,
  Truck,
  Warehouse,
  X,
} from 'lucide-react';
import type {
  AdminBrainClimateContext,
  AdminBrainParameterFactor,
  AdminBrainPlanProposal,
  DietType,
  ProposedBrainAllocation,
  ProposedKitchenRequest,
} from '../types';
import { useAnnaSeva } from '../store/useAnnaSevaStore';
import {
  TRANSLATIONS,
  localizeDiet,
  localizeDietNeed,
  localizeStage,
} from '../i18n/translations';
import { evaluateBatchSpoilage } from '../lib/spoilageEngine';
import {
  computeMatchScore,
  estimateRoadTravel,
  evaluateHardRules,
} from '../lib/matchingEngine';
import { StatusIndicator } from './StatusIndicator';

interface AdminBrainPanelProps {
  onOpenTwin: (batchId: string) => void;
  onJumpToMap: (dispatch?: boolean) => void;
  onOpenRoutePlanner: () => void;
}

export const AdminBrainPanel: React.FC<AdminBrainPanelProps> = ({
  onOpenTwin,
  onJumpToMap,
  onOpenRoutePlanner,
}) => {
  const {
    state,
    referenceTimeMs,
    openBatchTwin,
    adminManualAllocate,
    adminRequestKitchenFood,
    executeAdminBrainPlan,
    loadAdminStarterDemo,
  } = useAnnaSeva();
  const t = TRANSLATIONS[state.language];
  const lang = state.language;

  const activeHub =
    state.hubs.find((h) => h.areaId === state.activeAreaId) ?? state.hubs[0];
  const areaRestaurants = useMemo(
    () => state.restaurants.filter((r) => r.areaId === state.activeAreaId),
    [state.restaurants, state.activeAreaId],
  );
  const areaDrivers = useMemo(
    () => state.drivers.filter((d) => d.areaId === state.activeAreaId),
    [state.drivers, state.activeAreaId],
  );

  // Supply buckets: Collected at Hub vs Confirmed at Kitchens/Events
  const supplyBatches = useMemo(() => {
    return state.batches
      .filter(
        (b) =>
          b.areaId === state.activeAreaId &&
          (b.stage === 'At hub' || b.stage === 'Confirmed' || b.stage === 'Matched') &&
          b.confirmedServings - b.allocatedServings > 0 &&
          (b.stage === 'At hub' ? b.hubRecheck?.decision === 'accepted' : !b.directToHub),
      )
      .map((batch) => ({
        batch,
        spoilage: evaluateBatchSpoilage(batch, referenceTimeMs),
        freeServings: Math.max(0, batch.confirmedServings - batch.allocatedServings),
      }))
      .filter(({ spoilage }) => spoilage.status !== 'DO_NOT_SERVE')
      .sort((a, b) => {
        if (a.batch.stage === 'At hub' && b.batch.stage !== 'At hub') return -1;
        if (b.batch.stage === 'At hub' && a.batch.stage !== 'At hub') return 1;
        return a.spoilage.safeTimeLeftMinutes - b.spoilage.safeTimeLeftMinutes;
      });
  }, [state.batches, state.activeAreaId, referenceTimeMs]);

  const hubStockBatches = useMemo(
    () => supplyBatches.filter((s) => s.batch.stage === 'At hub'),
    [supplyBatches],
  );
  const kitchenSupplyBatches = useMemo(
    () => supplyBatches.filter((s) => s.batch.stage !== 'At hub'),
    [supplyBatches],
  );

  const openRequests = useMemo(() => {
    const rank = { high: 0, medium: 1, normal: 2 };
    return state.requests
      .filter(
        (r) =>
          r.areaId === state.activeAreaId &&
          r.status !== 'Delivered' &&
          r.servingsNeeded - r.servingsAllocated > 0,
      )
      .map((req) => ({
        request: req,
        remainingNeed: Math.max(0, req.servingsNeeded - req.servingsAllocated),
        centre: state.centres.find((c) => c.id === req.centreId),
      }))
      .sort((a, b) => rank[a.request.urgency] - rank[b.request.urgency]);
  }, [state.requests, state.centres, state.activeAreaId]);

  const kitchenRequests = useMemo(
    () =>
      (state.kitchenRequests ?? []).filter(
        (kr) => kr.areaId === state.activeAreaId,
      ),
    [state.kitchenRequests, state.activeAreaId],
  );

  const totalHubFree = hubStockBatches.reduce((s, x) => s + x.freeServings, 0);
  const totalKitchenFree = kitchenSupplyBatches.reduce(
    (s, x) => s + x.freeServings,
    0,
  );
  const totalOpenDemand = openRequests.reduce((s, x) => s + x.remainingNeed, 0);
  const totalFreeSupply = totalHubFree + totalKitchenFree;
  const supplyDemandGap = Math.max(0, totalOpenDemand - totalFreeSupply);
  const pendingKitchenReqCount = kitchenRequests.filter(
    (kr) => kr.status === 'Requested',
  ).length;

  // Live Bengaluru Climate Context (Parameter 4)
  const [liveClimate, setLiveClimate] = useState<AdminBrainClimateContext | null>(null);
  const [climateLoading, setClimateLoading] = useState<boolean>(false);
  const [climateError, setClimateError] = useState<string>('');

  const fetchLiveClimate = useCallback(async () => {
    const lat = activeHub?.location.lat ?? 12.9415;
    const lng = activeHub?.location.lng ?? 77.5742;
    setClimateLoading(true);
    setClimateError('');
    try {
      const today = new Date().toISOString().slice(0, 10);
      const res = await fetch(
        `/api/weather?lat=${lat.toFixed(4)}&lng=${lng.toFixed(4)}&day=${today}`,
      );
      const data = await res.json();
      if (!res.ok) {
        setClimateError(data.error || 'Weather sync paused');
        return;
      }
      const rainMm = Number(data.rain_mm ?? 0);
      setLiveClimate({
        temperatureC:
          typeof data.temperature_c === 'number' ? data.temperature_c : 26,
        rainMm,
        humidityPct:
          typeof data.humidity_pct === 'number' ? data.humidity_pct : undefined,
        conditionLabel: String(data.condition_label || 'Partly cloudy'),
        weatherSource: String(data.source || 'Open-Meteo · Asia/Kolkata'),
        trafficDelayFactor: rainMm >= 5 ? 1.3 : rainMm >= 1 ? 1.15 : 1.0,
      });
    } catch {
      setClimateError('Weather sync unavailable');
    } finally {
      setClimateLoading(false);
    }
  }, [activeHub?.location.lat, activeHub?.location.lng]);

  useEffect(() => {
    void fetchLiveClimate();
  }, [fetchLiveClimate]);

  // Pre-compute Nearest Centre Matrix (Parameter 3) & Fleet Readiness (Parameter 6)
  const trafficFactor = liveClimate?.trafficDelayFactor ?? 1.0;

  const nearestCentreMatrix = useMemo(() => {
    if (openRequests.length === 0) return [];
    const hubLoc = activeHub?.location;
    return openRequests.map(({ request, remainingNeed, centre }) => {
      if (!centre) {
        return {
          requestId: request.id,
          centreName: request.centreName,
          remainingNeed,
          urgency: request.urgency,
          hubDistanceKm: 0,
          hubEtaMinutes: 0,
          nearestKitchenName: 'N/A',
          nearestKitchenDistanceKm: 0,
        };
      }
      const hubTravel = hubLoc
        ? estimateRoadTravel(hubLoc, centre.location)
        : { distanceKm: 0, minutes: 0 };
      let nearestKitchenName = areaRestaurants[0]?.name ?? 'Zone Kitchen';
      let nearestKitchenDistanceKm = 999;
      for (const rest of areaRestaurants) {
        const d = estimateRoadTravel(rest.location, centre.location).distanceKm;
        if (d < nearestKitchenDistanceKm) {
          nearestKitchenDistanceKm = d;
          nearestKitchenName = rest.name;
        }
      }
      return {
        requestId: request.id,
        centreName: request.centreName,
        remainingNeed,
        urgency: request.urgency,
        hubDistanceKm: hubTravel.distanceKm,
        hubEtaMinutes: Math.round((hubTravel.minutes + 6) * trafficFactor),
        nearestKitchenName,
        nearestKitchenDistanceKm:
          nearestKitchenDistanceKm === 999 ? 0 : nearestKitchenDistanceKm,
      };
    });
  }, [openRequests, activeHub?.location, areaRestaurants, trafficFactor]);

  const nearestCentreHeadline = useMemo(() => {
    if (nearestCentreMatrix.length === 0) {
      return { label: 'No open drop', detail: 'Load demo or await request' };
    }
    const sorted = [...nearestCentreMatrix].sort(
      (a, b) =>
        Math.min(a.hubDistanceKm || 99, a.nearestKitchenDistanceKm || 99) -
        Math.min(b.hubDistanceKm || 99, b.nearestKitchenDistanceKm || 99),
    );
    const closest = sorted[0];
    const minKm = Math.min(
      closest.hubDistanceKm || 99,
      closest.nearestKitchenDistanceKm || 99,
    );
    return {
      label: `${minKm === 99 ? 0 : minKm} km · ${closest.hubEtaMinutes}m`,
      detail: closest.centreName,
    };
  }, [nearestCentreMatrix]);

  const tightestSafeLeftMin = useMemo(() => {
    if (supplyBatches.length === 0) return null;
    return Math.min(...supplyBatches.map((s) => s.spoilage.safeTimeLeftMinutes));
  }, [supplyBatches]);

  const driverStats = useMemo(() => {
    const activeDeliveries = state.deliveries.filter(
      (d) => d.status !== 'Delivered' && d.status !== 'Cancelled',
    );
    const hubLoc = activeHub?.location;
    const enriched = areaDrivers.map((d) => {
      const activeJobsCount = activeDeliveries.filter(
        (job) => job.driverId === d.id,
      ).length;
      const distKm = hubLoc
        ? estimateRoadTravel(d.location, hubLoc).distanceKm
        : 0;
      return {
        driverId: d.id,
        name: d.name,
        vehicle: d.vehicle,
        status: d.status,
        partnerType: d.partnerType,
        activeJobsCount,
        nearestPickupKm: distKm,
      };
    });
    const availableCount = enriched.filter((d) => d.status === 'Available').length;
    return { enriched, availableCount, totalCount: enriched.length };
  }, [areaDrivers, state.deliveries, activeHub?.location]);

  // Dual Control Mode: AI Option vs Manual Option
  const [controlMode, setControlMode] = useState<'ai' | 'manual'>('ai');

  // AI Brain Planner state (Propose -> Admin Reviews -> Confirm & Execute)
  const [adminDirective, setAdminDirective] = useState<string>('');
  const [planningAi, setPlanningAi] = useState<boolean>(false);
  const [aiError, setAiError] = useState<string>('');
  const [aiProposal, setAiProposal] = useState<AdminBrainPlanProposal | null>(null);

  // Manual Allocation Form state
  const [manualBatchId, setManualBatchId] = useState<string>(
    supplyBatches[0]?.batch.id ?? '',
  );
  const [manualRequestId, setManualRequestId] = useState<string>(
    openRequests[0]?.request.id ?? '',
  );
  const [manualServings, setManualServings] = useState<number>(30);
  const [manualRoutePref, setManualRoutePref] = useState<'auto' | 'direct' | 'via-hub'>(
    'auto',
  );
  const [manualDriverId, setManualDriverId] = useState<string>('');
  const [manualNote, setManualNote] = useState<string>('');
  const [manualError, setManualError] = useState<string>('');

  // Direct Kitchen Request Form state
  const [reqKitchenId, setReqKitchenId] = useState<string>(
    areaRestaurants[0]?.id ?? '',
  );
  const [reqServings, setReqServings] = useState<number>(60);
  const [reqDiet, setReqDiet] = useState<DietType>('veg');
  const [reqDishPref, setReqDishPref] = useState<string>(
    'Steamed Rice, Sambar, Dal & Chapati',
  );
  const [reqDispatchMode, setReqDispatchMode] = useState<
    'direct-to-centre' | 'collect-at-hub'
  >('collect-at-hub');
  const [reqTargetRequestId, setReqTargetRequestId] = useState<string>('');
  const [reqNote, setReqNote] = useState<string>('');

  const resolvedBatchId = supplyBatches.some((s) => s.batch.id === manualBatchId)
    ? manualBatchId
    : supplyBatches[0]?.batch.id ?? '';
  const resolvedRequestId = openRequests.some((r) => r.request.id === manualRequestId)
    ? manualRequestId
    : openRequests[0]?.request.id ?? '';

  // Live Safety Check preview for Manual Allocation
  const manualSafetyPreview = useMemo(() => {
    const supply = supplyBatches.find((s) => s.batch.id === resolvedBatchId);
    const reqWrap = openRequests.find((r) => r.request.id === resolvedRequestId);
    if (!supply || !reqWrap) return null;
    const rest = state.restaurants.find(
      (r) => r.id === supply.batch.restaurantId,
    );
    const centre = reqWrap.centre;
    if (!rest || !centre) return null;

    const hard = evaluateHardRules(
      supply.batch,
      reqWrap.request,
      rest,
      centre,
      activeHub,
      referenceTimeMs,
    );
    const isAtHub = supply.batch.stage === 'At hub';
    if (!hard.allowed) {
      return { allowed: false, reason: hard.reason ?? 'Blocked by safety rules.', isAtHub };
    }

    let dist = hard.estimatedDistanceKm;
    let eta = hard.estimatedArrivalMinutes;
    let danger = hard.projectedDangerAtArrival;
    let modeLabel =
      hard.routeMode === 'via-hub' ? 'Via Zone Hub' : 'Direct Express';

    if (isAtHub && activeHub) {
      const leg2 = estimateRoadTravel(activeHub.location, centre.location);
      dist = leg2.distanceKm;
      eta = leg2.minutes + 6;
      danger = evaluateBatchSpoilage(supply.batch, referenceTimeMs, eta).dangerMinutes;
      modeLabel = 'Hub Stock Outbound';
    } else if (manualRoutePref === 'direct') {
      const d = estimateRoadTravel(rest.location, centre.location);
      dist = d.distanceKm;
      eta = d.minutes + 8;
      danger = evaluateBatchSpoilage(supply.batch, referenceTimeMs, eta).dangerMinutes;
      modeLabel = 'Direct Express';
    } else if (manualRoutePref === 'via-hub' && activeHub) {
      const leg1 = estimateRoadTravel(rest.location, activeHub.location);
      const leg2 = estimateRoadTravel(activeHub.location, centre.location);
      dist = Number((leg1.distanceKm + leg2.distanceKm).toFixed(2));
      eta = leg1.minutes + 12 + leg2.minutes + 6;
      danger = evaluateBatchSpoilage(supply.batch, referenceTimeMs, eta).dangerMinutes;
      modeLabel = 'Via Zone Hub';
    }

    if (danger >= 240) {
      return {
        allowed: false,
        reason: `Selected route arrives at ${danger} danger min (>= 240m limit). Choose Direct Express.`,
        isAtHub,
      };
    }

    return {
      allowed: true,
      modeLabel,
      distKm: dist,
      etaMin: eta,
      dangerAtArrival: danger,
      maxServings: Math.min(supply.freeServings, reqWrap.remainingNeed),
      isAtHub,
    };
  }, [
    supplyBatches,
    openRequests,
    resolvedBatchId,
    resolvedRequestId,
    manualRoutePref,
    state.restaurants,
    activeHub,
    referenceTimeMs,
  ]);

  const handlePlanWithAiBrain = async (directiveOverride?: string) => {
    if (openRequests.length === 0) {
      setAiError('No open shelter requests right now to plan for.');
      return;
    }
    const effectiveDirective =
      typeof directiveOverride === 'string'
        ? directiveOverride
        : adminDirective.trim();
    if (typeof directiveOverride === 'string') {
      setAdminDirective(directiveOverride);
    }
    setControlMode('ai');
    setPlanningAi(true);
    setAiError('');

    try {
      // Pre-compute every safe eligible (batch, request) pair using evaluateHardRules
      const eligiblePairs: Array<{
        batchId: string;
        requestId: string;
        atHub: boolean;
        validModes: Array<'direct' | 'via-hub'>;
        recommendedMode: 'direct' | 'via-hub';
        distanceKm: number;
        arrivalMinutes: number;
        projectedDangerAtArrival: number;
        scoreTotal: number;
      }> = [];

      for (const s of supplyBatches) {
        const rest = state.restaurants.find((r) => r.id === s.batch.restaurantId);
        if (!rest) continue;
        for (const reqWrap of openRequests) {
          if (!reqWrap.centre) continue;
          const hard = evaluateHardRules(
            s.batch,
            reqWrap.request,
            rest,
            reqWrap.centre,
            activeHub,
            referenceTimeMs,
          );
          if (!hard.allowed) continue;
          const isAtHub = s.batch.stage === 'At hub';
          const score = computeMatchScore(
            reqWrap.request,
            s.freeServings,
            reqWrap.remainingNeed,
            hard.currentSafeTimeLeft,
            hard.estimatedDistanceKm,
          );
          const validModes: Array<'direct' | 'via-hub'> = isAtHub
            ? ['via-hub']
            : hard.routeMode === 'via-hub'
              ? ['via-hub', 'direct']
              : ['direct'];

          eligiblePairs.push({
            batchId: s.batch.id,
            requestId: reqWrap.request.id,
            atHub: isAtHub,
            validModes,
            recommendedMode: isAtHub ? 'via-hub' : hard.routeMode,
            distanceKm: hard.estimatedDistanceKm,
            arrivalMinutes: hard.estimatedArrivalMinutes,
            projectedDangerAtArrival: hard.projectedDangerAtArrival,
            scoreTotal: score.total,
          });
        }
      }

      const res = await fetch('/api/admin-brain/plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          areaLabel: activeHub?.neighbourhood || 'Basavanagudi - Jayanagar, Bengaluru',
          hubLocation: activeHub?.location ?? { lat: 12.9415, lng: 77.5742 },
          adminDirective: effectiveDirective || undefined,
          climateContext: liveClimate ?? undefined,
          supplySummary: {
            totalFreeServings: totalFreeSupply,
            hubFreeServings: totalHubFree,
            kitchenFreeServings: totalKitchenFree,
            batchCount: supplyBatches.length,
            tightestSafeLeftMinutes: tightestSafeLeftMin,
          },
          demandSummary: {
            totalOpenDemandServings: totalOpenDemand,
            openRequestCount: openRequests.length,
            supplyDemandShortfallServings: supplyDemandGap,
          },
          nearestCentreMatrix,
          hubAndKitchenSupply: supplyBatches.map((s) => ({
            batchId: s.batch.id,
            source: s.batch.restaurantName,
            stage: s.batch.stage,
            atHub: s.batch.stage === 'At hub',
            diet: s.batch.diet,
            dishSummary: s.batch.dishSummary,
            freeServings: s.freeServings,
            safeTimeLeftMinutes: s.spoilage.safeTimeLeftMinutes,
            allergens: s.batch.allergens,
          })),
          openRequests: openRequests.map((r) => ({
            requestId: r.request.id,
            centreName: r.request.centreName,
            centreType: r.request.centreType,
            dietNeed: r.request.dietNeed,
            urgency: r.request.urgency,
            neededByLabel: r.request.neededByLabel,
            remainingNeed: r.remainingNeed,
            allergies: r.request.allergies,
          })),
          eligiblePairs,
          kitchens: areaRestaurants.map((k) => ({
            restaurantId: k.id,
            name: k.name,
            neighbourhood: k.neighbourhood,
            cuisine: k.cuisine,
            closingTime: k.closingTime,
          })),
          drivers: driverStats.enriched,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        setAiError(
          data.error ||
            'AI Allocation Brain could not generate a plan right now.',
        );
        return;
      }

      // Cross-check and hydrate allocations with exact client-side safety metrics
      const batchMap = new Map(supplyBatches.map((s) => [s.batch.id, s]));
      const reqMap = new Map(openRequests.map((r) => [r.request.id, r]));
      const remBatch = new Map(supplyBatches.map((s) => [s.batch.id, s.freeServings]));
      const remReq = new Map(openRequests.map((r) => [r.request.id, r.remainingNeed]));

      const rawAllocs = Array.isArray(data.allocations) ? data.allocations : [];
      const validatedAllocs: ProposedBrainAllocation[] = [];

      rawAllocs.forEach((raw: Record<string, unknown>, idx: number) => {
        const batchId = String(raw.batchId ?? '');
        const requestId = String(raw.requestId ?? '');
        const supply = batchMap.get(batchId);
        const reqWrap = reqMap.get(requestId);
        if (!supply || !reqWrap || !reqWrap.centre) return;

        const rest = state.restaurants.find(
          (r) => r.id === supply.batch.restaurantId,
        );
        if (!rest) return;

        const avail = remBatch.get(batchId) ?? 0;
        const need = remReq.get(requestId) ?? 0;
        const take = Math.min(Math.max(1, Math.round(Number(raw.servings) || 1)), avail, need);
        if (take <= 0) return;

        const hard = evaluateHardRules(
          supply.batch,
          reqWrap.request,
          rest,
          reqWrap.centre,
          activeHub,
          referenceTimeMs,
        );
        if (!hard.allowed) return;

        remBatch.set(batchId, avail - take);
        remReq.set(requestId, need - take);

        const isAtHub = supply.batch.stage === 'At hub';
        const requestedRoute = raw.routeMode === 'via-hub' ? 'via-hub' : 'direct';
        const routeMode: 'via-hub' | 'direct' = isAtHub
          ? 'via-hub'
          : hard.routeMode === 'via-hub'
            ? requestedRoute
            : 'direct';
        const validDriverId = areaDrivers.some((d) => d.id === String(raw.driverId ?? ''))
          ? String(raw.driverId)
          : areaDrivers.find((d) => d.status === 'Available')?.id ?? areaDrivers[0]?.id;

        const score = computeMatchScore(
          reqWrap.request,
          avail,
          need,
          hard.currentSafeTimeLeft,
          hard.estimatedDistanceKm,
        );

        const prioRaw = String(raw.priority ?? '');
        const priority: ProposedBrainAllocation['priority'] =
          prioRaw === 'critical' || prioRaw === 'high' ? prioRaw : 'standard';

        const routeSteps = String(raw.routeSteps || '').trim();
        const climateAndSafetyNote = String(raw.climateAndSafetyNote || '').trim();

        validatedAllocs.push({
          id: `PROP-A-${idx + 1}`,
          batchId,
          requestId,
          servings: take,
          routeMode,
          driverId: validDriverId,
          priority,
          reason: String(
            raw.reason || 'Safety-verified match prioritizing freshness and shelter urgency.',
          ),
          routeSteps: routeSteps || undefined,
          climateAndSafetyNote: climateAndSafetyNote || undefined,
          estimatedDistanceKm: hard.estimatedDistanceKm,
          estimatedArrivalMinutes: hard.estimatedArrivalMinutes,
          projectedDangerAtArrival: hard.projectedDangerAtArrival,
          scoreTotal: score.total,
          selected: true,
        });
      });

      const rawKReqs = Array.isArray(data.kitchenRequests) ? data.kitchenRequests : [];
      const validatedKReqs: ProposedKitchenRequest[] = [];
      rawKReqs.forEach((raw: Record<string, unknown>, idx: number) => {
        const rest = areaRestaurants.find((r) => r.id === String(raw.restaurantId ?? ''));
        if (!rest) return;
        const targetReq = openRequests.find(
          (r) => r.request.id === String(raw.targetRequestId ?? ''),
        );
        const dietRaw = String(raw.diet ?? 'veg');
        const diet: DietType =
          dietRaw === 'non-veg' || dietRaw === 'mixed' ? dietRaw : 'veg';
        const dispatchMode =
          raw.dispatchMode === 'direct-to-centre'
            ? 'direct-to-centre'
            : 'collect-at-hub';

        validatedKReqs.push({
          id: `PROP-K-${idx + 1}`,
          restaurantId: rest.id,
          restaurantName: rest.name,
          servings: Math.max(5, Math.min(400, Math.round(Number(raw.servings) || 40))),
          diet,
          targetRequestId: targetReq?.request.id,
          targetCentreName: targetReq?.request.centreName,
          dispatchMode,
          dishPreference: String(
            raw.dishPreference || 'Steamed Rice, Sambar, Dal & Chapati',
          ),
          reason: String(
            raw.reason || 'Covers remaining open shelter demand in this zone.',
          ),
          selected: true,
        });
      });

      const parameterFactors: AdminBrainParameterFactor[] = Array.isArray(
        data.parameterFactors,
      )
        ? (data.parameterFactors as unknown[])
            .filter(
              (f: unknown): f is Record<string, unknown> =>
                Boolean(f) && typeof f === 'object',
            )
            .map((f: Record<string, unknown>, idx: number) => ({
              key: String(f.key || `param-${idx + 1}`),
              label: String(f.label || `Parameter ${idx + 1}`),
              summary: String(f.summary || ''),
            }))
            .filter((f: AdminBrainParameterFactor) => f.summary.length > 0)
        : [];

      const responseClimate =
        data.climateContext && typeof data.climateContext === 'object'
          ? (data.climateContext as AdminBrainClimateContext)
          : liveClimate ?? undefined;

      setAiProposal({
        generatedAt: new Date().toISOString(),
        strategySummary: String(
          data.strategySummary ||
            'Safety-checked Hub + Kitchen allocation plan ready for Admin confirmation.',
        ),
        unmetNotes: String(data.unmetNotes || ''),
        climateContext: responseClimate,
        parameterFactors,
        allocations: validatedAllocs,
        kitchenRequests: validatedKReqs,
      });
    } catch {
      setAiError(
        'Network error reaching the AI Allocation Brain service. Manual Admin controls remain active.',
      );
    } finally {
      setPlanningAi(false);
    }
  };

  const handleConfirmAiProposal = () => {
    if (!aiProposal) return;
    setAiError('');
    const result = executeAdminBrainPlan({
      allocations: aiProposal.allocations,
      kitchenRequests: aiProposal.kitchenRequests,
      strategySummary: aiProposal.strategySummary,
    });
    if (result.allocationsExecuted > 0 || result.kitchenRequestsSent > 0) {
      setAiProposal(null);
      if (result.allocationsExecuted > 0 && result.skippedReasons.length === 0) onJumpToMap(true);
    }
    if (result.skippedReasons.length) setAiError(result.skippedReasons.join(' '));
  };

  const handleManualAllocateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setManualError('');
    if (!resolvedBatchId || !resolvedRequestId) {
      setManualError('Select an available stock batch and an open shelter request.');
      return;
    }
    const res = adminManualAllocate({
      batchId: resolvedBatchId,
      requestId: resolvedRequestId,
      servings: Math.max(1, Number(manualServings) || 1),
      routePreference: manualRoutePref,
      driverId: manualDriverId || undefined,
      reason: manualNote.trim() || undefined,
    });
    if (!res.ok) {
      setManualError(res.error || 'Allocation blocked by safety rules.');
    } else {
      setManualNote('');
    }
  };

  const handleDirectKitchenRequestSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const targetRestId = reqKitchenId || areaRestaurants[0]?.id;
    if (!targetRestId) return;
    const res = adminRequestKitchenFood({
      restaurantId: targetRestId,
      servingsRequested: Math.max(5, Number(reqServings) || 40),
      diet: reqDiet,
      dishPreference: reqDishPref,
      dispatchMode: reqDispatchMode,
      targetRequestId: reqTargetRequestId || undefined,
      note: reqNote.trim() || undefined,
      source: 'admin-manual',
    });
    if (res.ok) {
      setReqNote('');
    }
  };

  const selectedProposalAllocCount =
    aiProposal?.allocations.filter((a) => a.selected).length ?? 0;
  const selectedProposalKitchenCount =
    aiProposal?.kitchenRequests.filter((kr) => kr.selected).length ?? 0;

  return (
    <div className="space-y-5">
      {/* 1. Command Summary Bar */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white border border-[#EAE6DD] rounded-xl p-3.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[#525E58]">
            <Warehouse className="w-3.5 h-3.5 text-[#139A78]" />
            <span>Collected at Hub (Unallocated)</span>
          </div>
          <div className="font-mono text-2xl font-bold text-[#154334] mt-1 tabular-nums">
            {totalHubFree}
          </div>
          <div className="text-[11px] text-[#6B7280] tabular-nums">
            {hubStockBatches.length} verified batch(es) ready to dispatch
          </div>
        </div>

        <div className="bg-white border border-[#EAE6DD] rounded-xl p-3.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[#525E58]">
            <ChefHat className="w-3.5 h-3.5 text-[#154334]" />
            <span>Kitchen &amp; Event Surplus</span>
          </div>
          <div className="font-mono text-2xl font-bold text-[#139A78] mt-1 tabular-nums">
            {totalKitchenFree}
          </div>
          <div className="text-[11px] text-[#6B7280] tabular-nums">
            {kitchenSupplyBatches.length} batch(es) ready for pickup
          </div>
        </div>

        <div className="bg-white border border-[#EAE6DD] rounded-xl p-3.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[#525E58]">
            <HeartHandshake className="w-3.5 h-3.5 text-[#EA6C53]" />
            <span>Open Shelter Demand</span>
          </div>
          <div className="font-mono text-2xl font-bold text-[#EA6C53] mt-1 tabular-nums">
            {totalOpenDemand}
          </div>
          <div className="text-[11px] text-[#6B7280] tabular-nums">
            {openRequests.length} active request(s) awaiting meals
          </div>
        </div>

        <div className="bg-white border border-[#EAE6DD] rounded-xl p-3.5 flex flex-col justify-between">
          <div>
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[#525E58]">
              <Send className="w-3.5 h-3.5 text-[#154334]" />
              <span>Direct Kitchen Requests</span>
            </div>
            <div className="font-mono text-2xl font-bold text-[#2A2F38] mt-1 tabular-nums">
              {pendingKitchenReqCount}
            </div>
          </div>
          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              onClick={onOpenRoutePlanner}
              className="text-[11px] font-semibold text-[#154334] hover:underline inline-flex items-center gap-1 cursor-pointer"
            >
              <RouteIcon className="w-3 h-3" />
              <span>VRP Planner</span>
            </button>
            <span className="text-[#D4CFC4]">·</span>
            <button
              type="button"
              onClick={() => onJumpToMap()}
              className="text-[11px] font-semibold text-[#139A78] hover:underline inline-flex items-center gap-1 cursor-pointer"
            >
              <MapIcon className="w-3 h-3" />
              <span>Live Map</span>
            </button>
          </div>
        </div>
      </div>

      {/* 2. Dual Mode Selector: One AI Option vs One Manual Option */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <button
          type="button"
          onClick={() => setControlMode('ai')}
          className={`text-left rounded-2xl border p-4 transition-all cursor-pointer flex items-start justify-between gap-3 ${
            controlMode === 'ai'
              ? 'bg-[#F4FBF8] border-[#139A78] shadow-xs'
              : 'bg-white border-[#EAE6DD] hover:border-[#C6E6DA]'
          }`}
        >
          <div className="flex items-start gap-3 min-w-0">
            <span
              className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                controlMode === 'ai'
                  ? 'bg-[#154334] text-[#84E1C5]'
                  : 'bg-[#EFF7F4] text-[#154334]'
              }`}
            >
              <Sparkles className="w-4.5 h-4.5" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-display text-sm sm:text-base font-bold text-[#17231D]">
                  AI Option · AI Match &amp; Route It
                </span>
                <span className="px-2 py-0.5 rounded bg-[#EFF7F4] border border-[#C6E6DA] text-[10px] font-bold text-[#154334]">
                  6-Parameter AI
                </span>
              </div>
              <p className="text-xs text-[#525E58] mt-1 leading-snug">
                AI matches batches, picks rain-safe drivers, and plans full routes automatically—you review and confirm.
              </p>
            </div>
          </div>
          <span
            className={`w-4 h-4 rounded-full border-2 shrink-0 mt-1 flex items-center justify-center ${
              controlMode === 'ai' ? 'border-[#139A78]' : 'border-[#D4CFC4]'
            }`}
          >
            {controlMode === 'ai' && (
              <span className="w-2 h-2 rounded-full bg-[#139A78]" />
            )}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setControlMode('manual')}
          className={`text-left rounded-2xl border p-4 transition-all cursor-pointer flex items-start justify-between gap-3 ${
            controlMode === 'manual'
              ? 'bg-[#FAF8F3] border-[#154334] shadow-xs'
              : 'bg-white border-[#EAE6DD] hover:border-[#D4CFC4]'
          }`}
        >
          <div className="flex items-start gap-3 min-w-0">
            <span
              className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                controlMode === 'manual'
                  ? 'bg-[#154334] text-white'
                  : 'bg-[#FAF8F3] border border-[#EAE6DD] text-[#154334]'
              }`}
            >
              <SlidersHorizontal className="w-4.5 h-4.5" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-display text-sm sm:text-base font-bold text-[#17231D]">
                  Manual Option · Manual Match &amp; Route
                </span>
                <span className="px-2 py-0.5 rounded bg-white border border-[#EAE6DD] text-[10px] font-bold text-[#525E58]">
                  Direct Control
                </span>
              </div>
              <p className="text-xs text-[#525E58] mt-1 leading-snug">
                Manually select any Hub or Kitchen batch, target shelter, route mode, and driver—or request fresh kitchen prep.
              </p>
            </div>
          </div>
          <span
            className={`w-4 h-4 rounded-full border-2 shrink-0 mt-1 flex items-center justify-center ${
              controlMode === 'manual' ? 'border-[#154334]' : 'border-[#D4CFC4]'
            }`}
          >
            {controlMode === 'manual' && (
              <span className="w-2 h-2 rounded-full bg-[#154334]" />
            )}
          </span>
        </button>
      </div>

      {/* 3. Live 6-Parameter Platform Situation Strip (Shared Context for AI & Manual) */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-2.5">
        <div className="rounded-xl border border-[#EAE6DD] bg-white px-3 py-2.5">
          <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-[#525E58]">
            <Warehouse className="w-3 h-3 text-[#139A78]" />
            <span>1. Food Supply</span>
          </div>
          <div className="font-mono text-sm font-bold text-[#154334] mt-1 tabular-nums">
            {totalFreeSupply} serv
          </div>
          <div className="text-[11px] text-[#6B7280] truncate tabular-nums">
            {totalHubFree} Hub · {totalKitchenFree} Kitchen
          </div>
        </div>

        <div className="rounded-xl border border-[#EAE6DD] bg-white px-3 py-2.5">
          <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-[#525E58]">
            <HeartHandshake className="w-3 h-3 text-[#EA6C53]" />
            <span>2. Shelter Demand</span>
          </div>
          <div className="font-mono text-sm font-bold text-[#EA6C53] mt-1 tabular-nums">
            {totalOpenDemand} needed
          </div>
          <div className="text-[11px] text-[#6B7280] truncate tabular-nums">
            {openRequests.length} req ·{' '}
            {supplyDemandGap > 0 ? `${supplyDemandGap} shortfall` : 'Covered'}
          </div>
        </div>

        <div className="rounded-xl border border-[#EAE6DD] bg-white px-3 py-2.5">
          <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-[#525E58]">
            <Navigation className="w-3 h-3 text-[#154334]" />
            <span>3. Nearest Centre</span>
          </div>
          <div className="font-mono text-sm font-bold text-[#17231D] mt-1 tabular-nums truncate">
            {nearestCentreHeadline.label}
          </div>
          <div className="text-[11px] text-[#6B7280] truncate">
            {nearestCentreHeadline.detail}
          </div>
        </div>

        <div className="rounded-xl border border-[#EAE6DD] bg-white px-3 py-2.5">
          <div className="flex items-center justify-between gap-1">
            <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-[#525E58]">
              {liveClimate && liveClimate.rainMm >= 1 ? (
                <CloudRain className="w-3 h-3 text-[#2563EB]" />
              ) : (
                <Thermometer className="w-3 h-3 text-[#D97706]" />
              )}
              <span>4. Live Climate</span>
            </div>
            <button
              type="button"
              onClick={fetchLiveClimate}
              title="Refresh live Bengaluru weather"
              className="text-[#6B7280] hover:text-[#154334] cursor-pointer"
            >
              <RefreshCw
                className={`w-3 h-3 ${climateLoading ? 'animate-spin' : ''}`}
              />
            </button>
          </div>
          <div className="font-mono text-sm font-bold text-[#17231D] mt-1 tabular-nums truncate">
            {liveClimate
              ? `${liveClimate.temperatureC}°C · ${liveClimate.rainMm} mm`
              : climateLoading
                ? 'Syncing...'
                : 'Sync ready'}
          </div>
          <div className="text-[11px] text-[#6B7280] truncate">
            {liveClimate
              ? `${liveClimate.conditionLabel} · ${liveClimate.trafficDelayFactor}x ETA`
              : climateError || 'Open-Meteo Bengaluru'}
          </div>
        </div>

        <div className="rounded-xl border border-[#EAE6DD] bg-white px-3 py-2.5">
          <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-[#525E58]">
            <Clock className="w-3 h-3 text-[#D97706]" />
            <span>5. Safety Window</span>
          </div>
          <div className="font-mono text-sm font-bold text-[#17231D] mt-1 tabular-nums">
            {tightestSafeLeftMin !== null ? `${tightestSafeLeftMin}m tightest` : 'No active'}
          </div>
          <div className="text-[11px] text-[#6B7280] truncate">
            &lt;240m arrival limit
          </div>
        </div>

        <div className="rounded-xl border border-[#EAE6DD] bg-white px-3 py-2.5">
          <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-[#525E58]">
            <Truck className="w-3 h-3 text-[#139A78]" />
            <span>6. Delivery Fleet</span>
          </div>
          <div className="font-mono text-sm font-bold text-[#154334] mt-1 tabular-nums">
            {driverStats.availableCount}/{driverStats.totalCount} ready
          </div>
          <div className="text-[11px] text-[#6B7280] truncate">
            Van · Auto · EV fleet
          </div>
        </div>
      </div>

      {/* OPTION 1: AI Match & Route Workspace */}
      {controlMode === 'ai' && (
      <div className="bg-white border border-[#C6E6DA] rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#139A78]">
              <Bot className="w-4 h-4" />
              <span>AI Match &amp; Route · Confirm Before Execution</span>
            </div>
            <h3 className="font-display text-base sm:text-lg font-bold text-[#17231D]">
              Let AI Match Batches, Select Drivers &amp; Route All Deliveries
            </h3>
            <p className="text-xs text-[#525E58]">
              Evaluates supply, shelter urgency, nearest centres, live climate, safety windows, and fleet readiness—then asks you to click <strong>Confirm &amp; Execute Plan</strong>.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                setAiProposal(null);
                setAiError('');
                loadAdminStarterDemo();
              }}
              className="min-h-[42px] px-3.5 py-2 rounded-xl border border-[#EAE6DD] bg-[#FAF8F3] hover:bg-[#F3EFE6] text-[#154334] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <Database className="w-3.5 h-3.5 text-[#139A78]" />
              <span>Load Admin Demo</span>
            </button>
            <button
              type="button"
              disabled={planningAi || openRequests.length === 0}
              onClick={() => void handlePlanWithAiBrain()}
              className="min-h-[42px] px-4 py-2 rounded-xl bg-[#154334] hover:bg-[#0E3125] disabled:opacity-45 text-white text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              {planningAi ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Sparkles className="w-4 h-4 text-[#84E1C5]" />
              )}
              <span>
                {planningAi ? 'AI Routing 6 Parameters...' : 'AI Match & Route It'}
              </span>
            </button>
          </div>
        </div>

        {/* One-Click AI Strategy Presets */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-semibold text-[#6B7280]">Quick AI actions:</span>
          {[
            {
              label: 'AI Match & Route All',
              directive: 'Match all available Hub and Kitchen stock to open shelters and assign optimal routes & drivers.',
            },
            {
              label: 'AI Clear Hub Stock First',
              directive: 'Prioritize verified food already collected at the Zone Hub first, then assign nearest drivers.',
            },
            {
              label: 'AI Route Urgent Shelters',
              directive: 'Prioritize high-urgency shelters and shortest remaining shelf-life batches using Direct Express routes.',
            },
          ].map((preset) => (
            <button
              key={preset.label}
              type="button"
              disabled={planningAi || openRequests.length === 0}
              onClick={() => void handlePlanWithAiBrain(preset.directive)}
              className="min-h-[32px] px-3 py-1 rounded-lg border border-[#C6E6DA] bg-[#F4FBF8] hover:bg-[#E7F7F0] disabled:opacity-45 text-[#154334] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <Sparkles className="w-3 h-3 text-[#139A78]" />
              <span>{preset.label}</span>
            </button>
          ))}
        </div>

        <div className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            value={adminDirective}
            onChange={(e) => setAdminDirective(e.target.value)}
            placeholder="Optional AI instruction (e.g. Clear Hub stock first, prioritize old-age homes, use covered van if raining)"
            className="flex-1 min-h-[40px] px-3.5 py-2 rounded-xl border border-[#EAE6DD] bg-[#FAF8F3] text-xs sm:text-sm text-[#2A2F38] placeholder:text-[#9CA3AF] focus:outline-none focus:border-[#139A78]"
          />
          <button
            type="button"
            onClick={() => setControlMode('manual')}
            className="min-h-[40px] px-3.5 py-2 rounded-xl border border-[#EAE6DD] bg-[#FAF8F3] hover:bg-[#F3EFE6] text-xs font-semibold text-[#154334] inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>Switch to Manual</span>
          </button>
        </div>

        {aiError && (
          <div className="rounded-xl bg-[#FEF2F2] border border-[#FCA5A5] p-3 text-xs font-medium text-[#B91C1C] flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{aiError}</span>
          </div>
        )}

        {/* Interactive AI Proposal Review & Confirmation Gate */}
        {aiProposal && (
          <div className="rounded-xl border border-[#139A78]/50 bg-[#F4FBF8] p-4 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 pb-3 border-b border-[#DCECE5]">
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-bold text-[#154334] inline-flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 text-[#139A78]" />
                    <span>6-Parameter AI Plan Ready for Admin Confirmation</span>
                  </span>
                  {aiProposal.climateContext && (
                    <span className="px-2 py-0.5 rounded bg-white border border-[#C6E6DA] text-[10px] font-mono font-semibold text-[#154334] tabular-nums">
                      {aiProposal.climateContext.temperatureC}°C ·{' '}
                      {aiProposal.climateContext.rainMm} mm ·{' '}
                      {aiProposal.climateContext.trafficDelayFactor}x ETA
                    </span>
                  )}
                </div>
                <p className="text-xs text-[#2A2F38] leading-relaxed">
                  {aiProposal.strategySummary}
                </p>
                {aiProposal.unmetNotes && (
                  <p className="text-[11px] text-[#B45309] font-medium">
                    Note: {aiProposal.unmetNotes}
                  </p>
                )}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setAiProposal(null)}
                  className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[#EAE6DD] bg-white hover:bg-[#FAF8F3] text-xs font-semibold text-[#52525B] inline-flex items-center gap-1 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>Discard</span>
                </button>
                <button
                  type="button"
                  onClick={handleConfirmAiProposal}
                  disabled={
                    selectedProposalAllocCount === 0 &&
                    selectedProposalKitchenCount === 0
                  }
                  className="min-h-[38px] px-4 py-1.5 rounded-lg bg-[#157A4C] hover:bg-[#11633E] disabled:opacity-45 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Check className="w-4 h-4" />
                  <span>
                    Confirm &amp; Execute Plan ({selectedProposalAllocCount + selectedProposalKitchenCount})
                  </span>
                </button>
              </div>
            </div>

            {aiProposal.parameterFactors && aiProposal.parameterFactors.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {aiProposal.parameterFactors.map((pf) => (
                  <div
                    key={pf.key}
                    className="rounded-lg border border-[#DCECE5] bg-white px-3 py-2 text-[11px]"
                  >
                    <div className="font-bold text-[#154334] uppercase tracking-wide text-[10px]">
                      {pf.label}
                    </div>
                    <div className="text-[#4B5563] mt-0.5 leading-snug">
                      {pf.summary}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Proposed Allocations */}
            {aiProposal.allocations.length > 0 && (
              <div className="space-y-2">
                <div className="text-xs font-bold text-[#154334]">
                  Proposed Stock Allocations &amp; Routes ({selectedProposalAllocCount}/{aiProposal.allocations.length} selected)
                </div>
                <div className="space-y-2">
                  {aiProposal.allocations.map((alloc) => {
                    const b = state.batches.find((x) => x.id === alloc.batchId);
                    const req = state.requests.find((x) => x.id === alloc.requestId);
                    const isAtHub = b?.stage === 'At hub';
                    return (
                      <div
                        key={alloc.id}
                        className={`rounded-xl border p-3 transition-colors space-y-2 ${
                          alloc.selected
                            ? 'bg-white border-[#C6E6DA]'
                            : 'bg-[#FAF8F3] border-[#EAE6DD] opacity-65'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <label className="inline-flex items-center gap-2 cursor-pointer min-w-0">
                            <input
                              type="checkbox"
                              checked={alloc.selected}
                              onChange={(e) =>
                                setAiProposal((curr) =>
                                  curr
                                    ? {
                                        ...curr,
                                        allocations: curr.allocations.map((a) =>
                                          a.id === alloc.id
                                            ? { ...a, selected: e.target.checked }
                                            : a,
                                        ),
                                      }
                                    : null,
                                )
                              }
                              className="w-4 h-4 accent-[#157A4C]"
                            />
                            <span className="font-mono text-xs font-bold text-[#154334]">
                              {alloc.batchId}
                            </span>
                            {isAtHub && (
                              <span className="px-1.5 py-0.5 rounded bg-[#EFF7F4] border border-[#C6E6DA] text-[10px] font-bold text-[#154334]">
                                At Hub
                              </span>
                            )}
                            <ArrowRight className="w-3.5 h-3.5 text-[#6B7280] shrink-0" />
                            <span className="text-xs font-bold text-[#2A2F38] truncate">
                              {req?.centreName ?? alloc.requestId}
                            </span>
                          </label>

                          <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono tabular-nums">
                            <span className="px-2 py-0.5 rounded bg-[#FAF8F3] border border-[#EAE6DD] text-[#154334] font-semibold">
                              {alloc.estimatedDistanceKm} km · {alloc.estimatedArrivalMinutes}m
                            </span>
                            <span className="px-2 py-0.5 rounded bg-[#EFF7F4] border border-[#C6E6DA] text-[#139A78] font-semibold">
                              Arrival {alloc.projectedDangerAtArrival}/240m
                            </span>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                          <div>
                            <span className="block text-[10px] font-semibold text-[#6B7280] mb-0.5">
                              Servings
                            </span>
                            <input
                              type="number"
                              min={1}
                              max={500}
                              value={alloc.servings}
                              onChange={(e) => {
                                const val = Math.max(1, Number(e.target.value) || 1);
                                setAiProposal((curr) =>
                                  curr
                                    ? {
                                        ...curr,
                                        allocations: curr.allocations.map((a) =>
                                          a.id === alloc.id ? { ...a, servings: val } : a,
                                        ),
                                      }
                                    : null,
                                );
                              }}
                              className="w-full min-h-[34px] px-2.5 py-1 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] font-mono font-bold text-[#2A2F38]"
                            />
                          </div>

                          <div>
                            <span className="block text-[10px] font-semibold text-[#6B7280] mb-0.5">
                              Route Mode
                            </span>
                            <select
                              value={alloc.routeMode}
                              disabled={isAtHub}
                              onChange={(e) => {
                                const mode =
                                  e.target.value === 'via-hub' ? 'via-hub' : 'direct';
                                setAiProposal((curr) =>
                                  curr
                                    ? {
                                        ...curr,
                                        allocations: curr.allocations.map((a) =>
                                          a.id === alloc.id ? { ...a, routeMode: mode } : a,
                                        ),
                                      }
                                    : null,
                                );
                              }}
                              className="w-full min-h-[34px] px-2.5 py-1 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs font-semibold text-[#2A2F38] disabled:opacity-65"
                            >
                              {isAtHub ? (
                                <option value="via-hub">Hub Stock Outbound (Leg 2)</option>
                              ) : (
                                <>
                                  <option value="direct">Direct Express</option>
                                  <option value="via-hub">Via Zone Hub</option>
                                </>
                              )}
                            </select>
                          </div>

                          <div>
                            <span className="block text-[10px] font-semibold text-[#6B7280] mb-0.5">
                              Assigned Driver
                            </span>
                            <select
                              value={alloc.driverId ?? ''}
                              onChange={(e) =>
                                setAiProposal((curr) =>
                                  curr
                                    ? {
                                        ...curr,
                                        allocations: curr.allocations.map((a) =>
                                          a.id === alloc.id
                                            ? { ...a, driverId: e.target.value }
                                            : a,
                                        ),
                                      }
                                    : null,
                                )
                              }
                              className="w-full min-h-[34px] px-2.5 py-1 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs font-semibold text-[#2A2F38]"
                            >
                              <option value="">Auto Nearest Driver</option>
                              {areaDrivers.map((d) => (
                                <option key={d.id} value={d.id}>
                                  {d.name} ({d.vehicle})
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>

                        {alloc.routeSteps && (
                          <div className="text-[11px] font-medium text-[#154334] bg-[#F4FBF8] border border-[#DCECE5] rounded-lg px-2.5 py-1.5 flex items-start gap-1.5">
                            <RouteIcon className="w-3.5 h-3.5 text-[#139A78] shrink-0 mt-0.5" />
                            <span>{alloc.routeSteps}</span>
                          </div>
                        )}
                        {alloc.climateAndSafetyNote && (
                          <div className="text-[11px] text-[#4B5563] flex items-center gap-1.5">
                            <ShieldCheck className="w-3.5 h-3.5 text-[#139A78] shrink-0" />
                            <span>{alloc.climateAndSafetyNote}</span>
                          </div>
                        )}
                        <p className="text-[11px] text-[#525E58]">{alloc.reason}</p>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Proposed Direct Kitchen Requests */}
            {aiProposal.kitchenRequests.length > 0 && (
              <div className="space-y-2 pt-2 border-t border-[#DCECE5]">
                <div className="text-xs font-bold text-[#154334]">
                  Proposed Direct Requests to Kitchens ({selectedProposalKitchenCount}/{aiProposal.kitchenRequests.length} selected)
                </div>
                <div className="space-y-2">
                  {aiProposal.kitchenRequests.map((kr) => (
                    <div
                      key={kr.id}
                      className={`rounded-xl border p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs ${
                        kr.selected
                          ? 'bg-white border-[#C6E6DA]'
                          : 'bg-[#FAF8F3] border-[#EAE6DD] opacity-65'
                      }`}
                    >
                      <label className="flex items-start gap-2.5 cursor-pointer min-w-0">
                        <input
                          type="checkbox"
                          checked={kr.selected}
                          onChange={(e) =>
                            setAiProposal((curr) =>
                              curr
                                ? {
                                    ...curr,
                                    kitchenRequests: curr.kitchenRequests.map((item) =>
                                      item.id === kr.id
                                        ? { ...item, selected: e.target.checked }
                                        : item,
                                    ),
                                  }
                                : null,
                            )
                          }
                          className="w-4 h-4 mt-0.5 accent-[#157A4C]"
                        />
                        <div className="min-w-0">
                          <div className="font-bold text-[#17231D]">
                            {kr.restaurantName} · {kr.servings} {localizeDiet(kr.diet, lang)} servings
                          </div>
                          <div className="text-[#525E58]">
                            {kr.dishPreference} ·{' '}
                            <strong>
                              {kr.dispatchMode === 'collect-at-hub'
                                ? 'Collect at Zone Hub'
                                : 'Direct to Shelter'}
                            </strong>
                            {kr.targetCentreName ? ` -> ${kr.targetCentreName}` : ''}
                          </div>
                          <div className="text-[11px] text-[#6B7280] mt-0.5">{kr.reason}</div>
                        </div>
                      </label>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {aiProposal.allocations.length === 0 &&
              aiProposal.kitchenRequests.length === 0 && (
                <div className="rounded-lg bg-white border border-[#EAE6DD] p-3 text-xs text-[#6B7280]">
                  No safe allocations or kitchen requests could be matched cleanly from the current pool. Try requesting directly from a kitchen below.
                </div>
              )}
          </div>
        )}
      </div>
      )}

      {/* OPTION 2: Manual Match & Route Workspace (Live Situation Board + Manual Controls) */}
      {controlMode === 'manual' && (
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left 7 cols: Everything at Hub, Kitchens & Shelter Requests */}
        <div className="lg:col-span-7 space-y-4">
          {/* Collected at Hub Stock */}
          <div className="bg-white border border-[#EAE6DD] rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#EAE6DD]">
              <div>
                <h4 className="font-display text-sm sm:text-base font-bold text-[#17231D] inline-flex items-center gap-2">
                  <Warehouse className="w-4 h-4 text-[#139A78]" />
                  <span>Collected &amp; Verified Hub Stock ({hubStockBatches.length})</span>
                </h4>
                <p className="text-[11px] text-[#6B7280]">
                  Click any Hub batch to load it into the Manual Allocator.
                </p>
              </div>
              <span className="font-mono text-xs font-bold text-[#154334] tabular-nums">
                {totalHubFree} {t.common.servShort}
              </span>
            </div>

            {hubStockBatches.length === 0 ? (
              <p className="text-xs text-[#6B7280] py-3">
                No unallocated batches waiting at the Zone Hub right now.
              </p>
            ) : (
              <div className="space-y-2">
                {hubStockBatches.map(({ batch, spoilage, freeServings }) => (
                  <div
                    key={batch.id}
                    className={`rounded-xl border p-3 flex flex-wrap items-center justify-between gap-2 transition-colors ${
                      resolvedBatchId === batch.id
                        ? 'bg-[#EFF7F4] border-[#139A78]'
                        : 'bg-[#FAF8F3] border-[#EAE6DD]'
                    }`}
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2 text-xs font-mono">
                        <span className="font-bold text-[#154334]">{batch.id}</span>
                        <span className="px-1.5 py-0.5 rounded bg-white border border-[#C6E6DA] text-[10px] font-bold text-[#154334]">
                          {localizeStage(batch.stage, lang)}
                        </span>
                        <StatusIndicator status={spoilage.status} compact />
                      </div>
                      <div className="text-xs font-semibold text-[#2A2F38] truncate">
                        {batch.restaurantName} — {batch.dishSummary}
                      </div>
                      <div className="text-[11px] text-[#6B7280] tabular-nums">
                        {freeServings} {t.common.free} · {localizeDiet(batch.diet, lang)} · {spoilage.safeTimeLeftMinutes}m safe left
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          openBatchTwin(batch.id);
                          onOpenTwin(batch.id);
                        }}
                        className="min-h-[32px] px-2.5 py-1 rounded-lg border border-[#EAE6DD] bg-white hover:bg-[#FAF8F3] text-[11px] font-semibold text-[#154334] inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Box className="w-3.5 h-3.5" />
                        <span>3D</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setManualBatchId(batch.id);
                          setManualServings(freeServings);
                        }}
                        className="min-h-[32px] px-3 py-1 rounded-lg bg-[#154334] hover:bg-[#0E3125] text-white text-[11px] font-semibold cursor-pointer"
                      >
                        Select
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Ready at Kitchens / Events */}
          <div className="bg-white border border-[#EAE6DD] rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#EAE6DD]">
              <h4 className="font-display text-sm sm:text-base font-bold text-[#17231D] inline-flex items-center gap-2">
                <ChefHat className="w-4 h-4 text-[#154334]" />
                <span>Confirmed at Kitchens &amp; Events ({kitchenSupplyBatches.length})</span>
              </h4>
              <span className="font-mono text-xs font-bold text-[#139A78] tabular-nums">
                {totalKitchenFree} {t.common.servShort}
              </span>
            </div>

            {kitchenSupplyBatches.length === 0 ? (
              <p className="text-xs text-[#6B7280] py-3">
                No unallocated batches waiting at kitchens right now.
              </p>
            ) : (
              <div className="space-y-2">
                {kitchenSupplyBatches.map(({ batch, spoilage, freeServings }) => (
                  <div
                    key={batch.id}
                    className={`rounded-xl border p-3 flex flex-wrap items-center justify-between gap-2 transition-colors ${
                      resolvedBatchId === batch.id
                        ? 'bg-[#EFF7F4] border-[#139A78]'
                        : 'bg-[#FAF8F3] border-[#EAE6DD]'
                    }`}
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2 text-xs font-mono">
                        <span className="font-bold text-[#154334]">{batch.id}</span>
                        <span className="text-[#6B7280]">
                          {localizeStage(batch.stage, lang)}
                        </span>
                        <StatusIndicator status={spoilage.status} compact />
                      </div>
                      <div className="text-xs font-semibold text-[#2A2F38] truncate">
                        {batch.restaurantName} — {batch.dishSummary}
                      </div>
                      <div className="text-[11px] text-[#6B7280] tabular-nums">
                        {freeServings} {t.common.free} · {localizeDiet(batch.diet, lang)} · {spoilage.safeTimeLeftMinutes}m safe left
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setManualBatchId(batch.id);
                        setManualServings(freeServings);
                      }}
                      className="min-h-[32px] px-3 py-1 rounded-lg bg-[#154334] hover:bg-[#0E3125] text-white text-[11px] font-semibold cursor-pointer"
                    >
                      Select
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* All Open Shelter / Centre Requests */}
          <div className="bg-white border border-[#EAE6DD] rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#EAE6DD]">
              <h4 className="font-display text-sm sm:text-base font-bold text-[#17231D] inline-flex items-center gap-2">
                <HeartHandshake className="w-4 h-4 text-[#EA6C53]" />
                <span>All Open Shelter &amp; Centre Requests ({openRequests.length})</span>
              </h4>
              <span className="font-mono text-xs font-bold text-[#EA6C53] tabular-nums">
                {totalOpenDemand} needed
              </span>
            </div>

            {openRequests.length === 0 ? (
              <p className="text-xs text-[#6B7280] py-3">
                All shelter requests in this area are currently matched or delivered.
              </p>
            ) : (
              <div className="space-y-2">
                {openRequests.map(({ request, remainingNeed }) => (
                  <div
                    key={request.id}
                    className={`rounded-xl border p-3 flex flex-wrap items-center justify-between gap-2 transition-colors ${
                      resolvedRequestId === request.id
                        ? 'bg-[#FFF7F5] border-[#EA6C53]'
                        : 'bg-[#FAF8F3] border-[#EAE6DD]'
                    }`}
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2 text-xs">
                        <span className="font-mono font-bold text-[#154334]">
                          {request.id}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${
                            request.urgency === 'high'
                              ? 'bg-[#FEF2F2] text-[#B91C1C] border border-[#FCA5A5]'
                              : request.urgency === 'medium'
                                ? 'bg-[#FFFBEB] text-[#B45309] border border-[#FDE68A]'
                                : 'bg-white text-[#525E58] border border-[#EAE6DD]'
                          }`}
                        >
                          {request.urgency}
                        </span>
                        <span className="text-[11px] text-[#6B7280] inline-flex items-center gap-1">
                          <Clock className="w-3 h-3" />
                          {request.neededByLabel}
                        </span>
                      </div>
                      <div className="text-xs font-bold text-[#2A2F38] truncate">
                        {request.centreName}
                      </div>
                      <div className="text-[11px] text-[#6B7280] tabular-nums">
                        {remainingNeed} {t.areaPool.openLabel} · {localizeDietNeed(request.dietNeed, lang)}
                        {request.allergies.length > 0
                          ? ` · No ${request.allergies.join(', ')}`
                          : ''}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          void handlePlanWithAiBrain(
                            `Prioritize ${request.centreName} (${remainingNeed} servings, ${request.urgency} urgency) and choose the safest fastest batch & driver.`,
                          )
                        }
                        className="min-h-[32px] px-2.5 py-1 rounded-lg border border-[#C6E6DA] bg-[#F4FBF8] hover:bg-[#E7F7F0] text-[11px] font-semibold text-[#154334] inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Sparkles className="w-3 h-3 text-[#139A78]" />
                        <span>AI Route It</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setReqTargetRequestId(request.id);
                          setReqServings(remainingNeed);
                          setReqDiet(
                            request.dietNeed === 'non-veg-ok' ? 'mixed' : 'veg',
                          );
                        }}
                        className="min-h-[32px] px-2.5 py-1 rounded-lg border border-[#EAE6DD] bg-white hover:bg-[#FAF8F3] text-[11px] font-semibold text-[#154334] cursor-pointer"
                      >
                        Ask Kitchen
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setManualRequestId(request.id);
                          setManualServings(remainingNeed);
                        }}
                        className="min-h-[32px] px-3 py-1 rounded-lg bg-[#EA6C53] hover:bg-[#D85840] text-white text-[11px] font-semibold cursor-pointer"
                      >
                        Manual
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Right 5 cols: Admin Manual Allocator + Direct Request to Kitchen */}
        <div className="lg:col-span-5 space-y-4">
          {/* Manual Route & Driver Allocation Card */}
          <form
            onSubmit={handleManualAllocateSubmit}
            className="bg-white border border-[#EAE6DD] rounded-2xl p-4 space-y-3"
          >
            <div className="pb-2 border-b border-[#EAE6DD] flex flex-wrap items-start justify-between gap-2">
              <div>
                <h4 className="font-display text-sm sm:text-base font-bold text-[#17231D] inline-flex items-center gap-2">
                  <GitBranch className="w-4 h-4 text-[#139A78]" />
                  <span>Manual Allocation &amp; Route Control</span>
                </h4>
                <p className="text-[11px] text-[#6B7280] mt-0.5">
                  Allocate Hub stock or kitchen surplus directly to any shelter with route &amp; driver control.
                </p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {supplyBatches.length === 0 && openRequests.length === 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setAiProposal(null);
                      setAiError('');
                      loadAdminStarterDemo();
                    }}
                    className="min-h-[30px] px-2.5 py-1 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] hover:bg-[#F3EFE6] text-[11px] font-semibold text-[#154334] inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Database className="w-3 h-3 text-[#139A78]" />
                    <span>Load Demo</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={planningAi || openRequests.length === 0}
                  onClick={() => void handlePlanWithAiBrain()}
                  className="min-h-[30px] px-2.5 py-1 rounded-lg border border-[#C6E6DA] bg-[#F4FBF8] hover:bg-[#E7F7F0] disabled:opacity-45 text-[11px] font-semibold text-[#154334] inline-flex items-center gap-1 cursor-pointer"
                >
                  <Sparkles className="w-3 h-3 text-[#139A78]" />
                  <span>AI Route It</span>
                </button>
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-[#525E58] mb-1">
                Source Batch (Hub Stock or Kitchen)
              </label>
              <select
                value={resolvedBatchId}
                onChange={(e) => setManualBatchId(e.target.value)}
                className="w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs font-medium text-[#2A2F38]"
              >
                {supplyBatches.length === 0 ? (
                  <option value="">No unallocated batches available</option>
                ) : (
                  supplyBatches.map(({ batch, freeServings }) => (
                    <option key={batch.id} value={batch.id}>
                      {batch.id} · {batch.stage === 'At hub' ? '[AT HUB] ' : ''}
                      {batch.restaurantName} ({freeServings} {t.common.free},{' '}
                      {localizeDiet(batch.diet, lang)})
                    </option>
                  ))
                )}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-[#525E58] mb-1">
                Target Shelter Request
              </label>
              <select
                value={resolvedRequestId}
                onChange={(e) => setManualRequestId(e.target.value)}
                className="w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs font-medium text-[#2A2F38]"
              >
                {openRequests.length === 0 ? (
                  <option value="">No open shelter requests</option>
                ) : (
                  openRequests.map(({ request, remainingNeed }) => (
                    <option key={request.id} value={request.id}>
                      {request.id} · {request.centreName} ({remainingNeed} open ·{' '}
                      {localizeDietNeed(request.dietNeed, lang)})
                    </option>
                  ))
                )}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] font-semibold text-[#525E58] mb-1">
                  Servings
                </label>
                <input
                  type="number"
                  min={1}
                  max={500}
                  value={manualServings}
                  onChange={(e) => setManualServings(Number(e.target.value))}
                  className="w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs font-mono font-bold text-[#2A2F38]"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-[#525E58] mb-1">
                  Route Mode
                </label>
                <select
                  value={manualRoutePref}
                  onChange={(e) =>
                    setManualRoutePref(
                      e.target.value as 'auto' | 'direct' | 'via-hub',
                    )
                  }
                  disabled={manualSafetyPreview?.isAtHub}
                  className="w-full min-h-[38px] px-2.5 py-1.5 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs font-medium text-[#2A2F38] disabled:opacity-60"
                >
                  {manualSafetyPreview?.isAtHub ? (
                    <option value="via-hub">Hub Outbound (Leg 2)</option>
                  ) : (
                    <>
                      <option value="auto">Auto Safe Choice</option>
                      <option value="direct">Direct Express</option>
                      <option value="via-hub">Via Zone Hub</option>
                    </>
                  )}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-[#525E58] mb-1">
                Assign Driver (Optional)
              </label>
              <select
                value={manualDriverId}
                onChange={(e) => setManualDriverId(e.target.value)}
                className="w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs font-medium text-[#2A2F38]"
              >
                <option value="">Auto-assign nearest available driver</option>
                {areaDrivers.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} · {d.vehicle} ({d.status})
                  </option>
                ))}
              </select>
            </div>

            <input
              type="text"
              value={manualNote}
              onChange={(e) => setManualNote(e.target.value)}
              placeholder="Optional dispatch note..."
              className="w-full min-h-[36px] px-3 py-1.5 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs text-[#2A2F38]"
            />

            {manualSafetyPreview && (
              <div
                className={`rounded-xl border px-3 py-2 text-[11px] font-semibold flex items-start gap-2 ${
                  manualSafetyPreview.allowed
                    ? 'bg-[#EFF7F4] border-[#C6E6DA] text-[#154334]'
                    : 'bg-[#FEF2F2] border-[#FCA5A5] text-[#B91C1C]'
                }`}
              >
                {manualSafetyPreview.allowed ? (
                  <CheckCircle2 className="w-4 h-4 text-[#139A78] shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-[#B91C1C] shrink-0 mt-0.5" />
                )}
                <span>
                  {manualSafetyPreview.allowed
                    ? `Safe: ${manualSafetyPreview.modeLabel} · ${manualSafetyPreview.distKm} km · ${manualSafetyPreview.etaMin}m ETA · Arrival ${manualSafetyPreview.dangerAtArrival}/240m`
                    : manualSafetyPreview.reason}
                </span>
              </div>
            )}

            {manualError && (
              <div className="rounded-lg bg-[#FEF2F2] border border-[#FCA5A5] p-2.5 text-xs font-semibold text-[#B91C1C]">
                {manualError}
              </div>
            )}

            <button
              type="submit"
              disabled={!manualSafetyPreview?.allowed}
              className="w-full min-h-[42px] px-4 py-2 rounded-xl bg-[#154334] hover:bg-[#0E3125] disabled:opacity-45 text-white text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
            >
              <Truck className="w-4 h-4" />
              <span>Allocate &amp; Dispatch Driver</span>
            </button>
          </form>

          {/* Direct Request to Kitchen Card */}
          <form
            onSubmit={handleDirectKitchenRequestSubmit}
            className="bg-white border border-[#EAE6DD] rounded-2xl p-4 space-y-3"
          >
            <div className="pb-2 border-b border-[#EAE6DD]">
              <h4 className="font-display text-sm sm:text-base font-bold text-[#17231D] inline-flex items-center gap-2">
                <Send className="w-4 h-4 text-[#EA6C53]" />
                <span>Direct Request to Kitchen</span>
              </h4>
              <p className="text-[11px] text-[#6B7280] mt-0.5">
                Ask any Bengaluru partner kitchen to prepare or spare meals for Hub collection or direct shelter drop.
              </p>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-[#525E58] mb-1">
                Select Partner Kitchen
              </label>
              <select
                value={reqKitchenId}
                onChange={(e) => setReqKitchenId(e.target.value)}
                className="w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs font-medium text-[#2A2F38]"
              >
                {areaRestaurants.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} · {r.neighbourhood}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] font-semibold text-[#525E58] mb-1">
                  Servings Needed
                </label>
                <input
                  type="number"
                  min={5}
                  max={500}
                  value={reqServings}
                  onChange={(e) => setReqServings(Number(e.target.value))}
                  className="w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs font-mono font-bold text-[#2A2F38]"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-[#525E58] mb-1">
                  Diet
                </label>
                <select
                  value={reqDiet}
                  onChange={(e) => setReqDiet(e.target.value as DietType)}
                  className="w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs font-medium text-[#2A2F38]"
                >
                  <option value="veg">{localizeDiet('veg', lang)}</option>
                  <option value="non-veg">{localizeDiet('non-veg', lang)}</option>
                  <option value="mixed">{localizeDiet('mixed', lang)}</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-[#525E58] mb-1">
                Dish / Meal Preference
              </label>
              <input
                type="text"
                value={reqDishPref}
                onChange={(e) => setReqDishPref(e.target.value)}
                className="w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs text-[#2A2F38]"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] font-semibold text-[#525E58] mb-1">
                  Handoff Mode
                </label>
                <select
                  value={reqDispatchMode}
                  onChange={(e) =>
                    setReqDispatchMode(
                      e.target.value as 'direct-to-centre' | 'collect-at-hub',
                    )
                  }
                  className="w-full min-h-[38px] px-2.5 py-1.5 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs font-medium text-[#2A2F38]"
                >
                  <option value="collect-at-hub">Collect at Zone Hub</option>
                  <option value="direct-to-centre">Direct to Shelter</option>
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-[#525E58] mb-1">
                  For Shelter (Optional)
                </label>
                <select
                  value={reqTargetRequestId}
                  onChange={(e) => setReqTargetRequestId(e.target.value)}
                  className="w-full min-h-[38px] px-2.5 py-1.5 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs font-medium text-[#2A2F38]"
                >
                  <option value="">General Zone Hub Pool</option>
                  {openRequests.map(({ request, remainingNeed }) => (
                    <option key={request.id} value={request.id}>
                      {request.centreName} ({remainingNeed} open)
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <input
              type="text"
              value={reqNote}
              onChange={(e) => setReqNote(e.target.value)}
              placeholder="Note to kitchen chef (e.g. Low spice for senior residents)"
              className="w-full min-h-[36px] px-3 py-1.5 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs text-[#2A2F38]"
            />

            <button
              type="submit"
              className="w-full min-h-[40px] px-4 py-2 rounded-xl bg-[#EA6C53] hover:bg-[#D85840] text-white text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
              <span>Send Request to Kitchen</span>
            </button>

            {kitchenRequests.length > 0 && (
              <div className="pt-2 border-t border-[#EAE6DD] space-y-1.5">
                <div className="text-[11px] font-bold text-[#154334]">
                  Sent Kitchen Requests ({kitchenRequests.length})
                </div>
                <div className="space-y-1.5 max-h-[180px] overflow-y-auto pr-0.5">
                  {kitchenRequests.map((kr) => (
                    <div
                      key={kr.id}
                      className="rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] px-2.5 py-2 text-[11px] flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-[#2A2F38] truncate">
                          {kr.restaurantName} · {kr.servingsRequested}{' '}
                          {localizeDiet(kr.diet, lang)}
                        </div>
                        <div className="text-[#6B7280] truncate">
                          {kr.dispatchMode === 'collect-at-hub'
                            ? 'Collect at Hub'
                            : 'Direct to Shelter'}
                          {kr.targetCentreName ? ` · ${kr.targetCentreName}` : ''}
                        </div>
                      </div>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${
                          kr.status === 'Confirmed'
                            ? 'bg-[#EFF7F4] text-[#157A4C] border border-[#C6E6DA]'
                            : 'bg-[#FFFBEB] text-[#B45309] border border-[#FDE68A]'
                        }`}
                      >
                        {kr.status === 'Confirmed'
                          ? kr.fulfilledBatchId || 'Confirmed'
                          : 'Awaiting Kitchen'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </form>
        </div>
      </div>
      )}
    </div>
  );
};
