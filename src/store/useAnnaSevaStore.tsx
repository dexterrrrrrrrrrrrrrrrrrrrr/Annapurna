import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ActivityLogEntry,
  AdminKitchenRequest,
  AlarmEvent,
  AllocationMatch,
  AnnaSevaState,
  BatchStage,
  Centre,
  CentreDietNeed,
  CentreType,
  DeliveryJob,
  DeliveryStop,
  DietType,
  FoodBatch,
  FoodCategory,
  GeminiPhotoAnalysis,
  IntakeDraft,
  IntakeMessage,
  KitchenHistoryRow,
  Language,
  LatLng,
  LiveSensorReading,
  ProposedBrainAllocation,
  ProposedKitchenRequest,
  SavedSurplusForecast,
  SourceBillMeta,
  StorageMethod,
  UserRole,
} from '../types';
import {
  BENGALURU_AREAS,
  createDemoSeedPayload,
  createInitialSeedState,
  createStarterAdminDemoPayload,
  loadPersistedState,
  resetPersistedState,
  savePersistedState,
} from './dataAccess';
import { workspaceToken, getOperations, operationsChanged, applyOperations, fetchOperations, writeOperations } from './sharedOperations';
import { STORAGE_KEY, mergeOperationalSnapshot, parseOperationalSnapshot, releaseCancelledReservations, receiveCentrePortion } from './operationalSync';
import { evaluateBatchSpoilage } from '../lib/spoilageEngine';
import {
  buildMatchExplanation,
  computeMatchScore,
  estimateRoadTravel,
  evaluateHardRules,
  runGreedySmartMatching,
} from '../lib/matchingEngine';
import { appendCustodyEvent } from '../lib/custodyChain';
import { canReoptimizeMatchedBatch, type RoutePlanResult } from '../lib/routePlannerEngine';
import { verifySignedBillQr } from '../lib/billQrEngine';
import { getSampleHistoryRows } from '../lib/kitchenForecast';
import { mergeKitchenHistory } from '../lib/kitchenHistory';
import {
  buildIntakeReply,
  getIntakeQuestion,
  INTAKE_FIELDS,
  parseIntakeUtterance,
} from '../lib/kitchenIntakeParser';

export interface ToastNotice {
  id: string;
  title: string;
  message: string;
  tone: 'info' | 'success' | 'warning' | 'danger';
}

interface AnnaSevaContextValue {
  state: AnnaSevaState;
  referenceTimeMs: number;
  toasts: ToastNotice[];
  dismissToast: (id: string) => void;
  pushToast: (toast: Omit<ToastNotice, 'id'>) => void;
  setActiveRole: (role: UserRole) => void;
  setActiveAreaId: (areaId: string) => void;
  setActiveRestaurantId: (restaurantId: string) => void;
  setLanguage: (lang: Language) => void;
  openBatchTwin: (batchId: string) => void;
  resetDemo: () => void;
  loadAdminStarterDemo: () => void;

  // Restaurant actions
  addExpectedSurplus: (input: {
    restaurantId: string;
    dishSummary: string;
    diet: DietType;
    expectedServings: number;
    foodCategory: FoodCategory;
  }) => FoodBatch | null;
  confirmClosingBatch: (input: {
    existingBatchId?: string;
    restaurantId: string;
    dishSummary: string;
    dishes: string[];
    foodCategory: FoodCategory;
    diet: DietType;
    allergens: string[];
    confirmedServings: number;
    cookedAt: string;
    startTempC: number;
    roomTempC: number;
    humidity: number;
    storageMethod: StorageMethod;
    pickupWindowStart: string;
    pickupWindowEnd: string;
    photoDataUrl?: string;
    geminiAnalysis?: GeminiPhotoAnalysis;
    sourceBillMeta?: SourceBillMeta;
    dispatchTarget?: 'auto' | 'hub';
    sourceKind?: FoodBatch['sourceKind'];
    sourceEventName?: string;
    targetRequestId?: string;
  }) => {
    ok: boolean;
    batch?: FoodBatch;
    driverName?: string;
    matchesCreated?: number;
    error?: string;
  };
  sendBatchToHub: (input: {
    batchId: string;
    sourceKind?: FoodBatch['sourceKind'];
    sourceEventName?: string;
    transportMode?: 'driver' | 'self-drop';
  }) => { ok: boolean; error?: string; driverName?: string };
  simulateIncomingHubEventDispatch: (sourceKind?: 'hotel' | 'marriage' | 'event') => void;

  // Twin actions
  updateBatchSensorMode: (
    batchId: string,
    mode: 'simulated' | 'live',
    reading?: LiveSensorReading,
  ) => void;
  updateBatchTwinParams: (
    batchId: string,
    updates: Partial<
      Pick<
        FoodBatch,
        | 'foodCategory'
        | 'dishSummary'
        | 'diet'
        | 'confirmedServings'
        | 'expectedServings'
        | 'cookedAt'
        | 'startTempC'
        | 'roomTempC'
        | 'humidity'
        | 'storageMethod'
        | 'covered'
        | 'reheatEvents'
      >
    >,
  ) => void;
  triggerRedAlarm: (batchId: string, reason: string) => void;
  acknowledgeAlarm: (alarmId: string) => void;

  // Centre actions
  submitCentreRequest: (input: {
    centreId: string;
    servingsNeeded: number;
    dietNeed: CentreDietNeed;
    allergies: string[];
    neededByMinutes: number;
    neededByLabel: string;
    volunteerName?: string;
  }) => { ok: boolean; matchesCreated: number };
  confirmCentreReceipt: (input: {
    requestId: string;
    jobId: string;
    servingsReceived: number;
    issueReport?: string;
  }) => void;

  // Matching, Route Planning & Admin Override
  runAutoMatching: () => number;
  commitRoutePlan: (
    plan: RoutePlanResult,
    singleRouteId?: string,
  ) => {
    routesDispatched: number;
    matchesCreated: number;
  };
  adminOverrideMatch: (input: {
    batchId: string;
    requestId: string;
    servings: number;
    reason: string;
  }) => { ok: boolean; error?: string };
  adminManualAllocate: (input: {
    batchId: string;
    requestId: string;
    servings: number;
    routePreference?: 'auto' | 'direct' | 'via-hub';
    driverId?: string;
    reason?: string;
  }) => { ok: boolean; error?: string };
  adminRequestKitchenFood: (input: {
    restaurantId: string;
    servingsRequested: number;
    diet: DietType;
    dishPreference: string;
    dispatchMode: 'direct-to-centre' | 'collect-at-hub';
    targetRequestId?: string;
    note?: string;
    source?: 'admin-manual' | 'admin-ai';
  }) => { ok: boolean; request?: AdminKitchenRequest; error?: string };
  fulfillAdminKitchenRequest: (
    kitchenRequestId: string,
    options?: { confirmedServings?: number; dishSummary?: string },
  ) => { ok: boolean; batch?: FoodBatch; error?: string };
  executeAdminBrainPlan: (input: {
    allocations: ProposedBrainAllocation[];
    kitchenRequests: ProposedKitchenRequest[];
    strategySummary?: string;
  }) => {
    allocationsExecuted: number;
    kitchenRequestsSent: number;
    skippedReasons: string[];
  };

  // Driver actions
  driverAcceptJob: (jobId: string) => void;
  driverDeclineJob: (jobId: string, reason?: string) => void;
  driverScanQrAndAdvance: (
    jobId: string,
    scannedBatchId: string,
    evidence?: { measuredTempC?: number; handoffNotes?: string; photoDataUrl?: string },
  ) => { ok: boolean; error?: string };
  simulateDriverTimeout: (jobId: string) => void;
  shareDriverLocation: (driverId: string, coords?: LatLng) => void;
  cancelDeliveryWithReason: (jobId: string, reason: string, actorRole: UserRole) => void;

  // Hub actions
  hubReceiveBatch: (batchId: string) => void;
  hubReviewBatch: (input: {
    batchId: string;
    measuredTempC: number;
    visualOk: boolean;
    packagingOk: boolean;
    decision: 'accepted' | 'rejected';
    notes: string;
    verifiedServings?: number;
    reheatedAtHub?: boolean;
  }) => void;

  // Admin verification & Centre facility settings
  verifyParticipant: (kind: 'restaurant' | 'centre' | 'driver', id: string, verified: boolean) => void;
  updateCentreProfile: (
    centreId: string,
    updates: Partial<Pick<Centre, 'isOpen' | 'capacity' | 'openUntil' | 'supportsCold' | 'supportsHot'>>,
  ) => void;

  // Kitchen History, Forecast & Conversational Intake
  importKitchenHistory: (restaurantId: string, rows: KitchenHistoryRow[], replace?: boolean) => void;
  loadSampleKitchenHistory: (restaurantId: string) => void;
  clearKitchenHistory: (restaurantId: string) => void;
  saveSurplusForecast: (forecast: Omit<SavedSurplusForecast, 'id' | 'createdAt'>) => void;
  sendIntakeMessage: (
    text: string,
    options?: {
      langOverride?: Language;
      aiUpdates?: Partial<IntakeDraft>;
      aiReply?: string;
    },
  ) => { ok: boolean; replyText: string; allReady: boolean; error?: string };
  resetIntakeConversation: (langOverride?: Language) => void;
  commitIntakeRecord: (restaurantId: string) => { ok: boolean; error?: string };

  // Evening & Pool simulation controls
  startEveningSimulation: () => void;
  triggerPickupDispatchDemo: (targetDriverId?: string) => void;
  togglePauseEveningSimulation: () => void;
  setEveningSimSpeed: (speed: 1 | 2 | 5) => void;
  resetEveningSimulation: () => void;
  advanceSimClock: (deltaMinutes: number) => void;
  startHubPoolSimulation: () => void;
  togglePauseHubPoolSim: () => void;
  submitCustomPoolRequest: (input: {
    requesterKind: 'ashram' | 'individual';
    existingCentreId?: string;
    customName?: string;
    neighbourhood?: string;
    servingsNeeded: number;
    dietNeed: CentreDietNeed;
  }) => { ok: boolean; matchesCreated: number; centreId: string; location?: LatLng };
}

const AnnaSevaContext = createContext<AnnaSevaContextValue | null>(null);

function makeLog(
  role: UserRole | 'system',
  action: string,
  detail: string,
  batchId?: string,
): ActivityLogEntry {
  return {
    id: `LOG-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
    role,
    action,
    detail,
    batchId,
  };
}

function interpolateLatLng(
  from: { lat: number; lng: number },
  to: { lat: number; lng: number },
  t: number,
) {
  const clamped = Math.max(0, Math.min(1, t));
  return {
    lat: from.lat + (to.lat - from.lat) * clamped,
    lng: from.lng + (to.lng - from.lng) * clamped,
  };
}

export const AnnaSevaProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [token] = useState(workspaceToken);
  const [state, renderState] = useState<AnnaSevaState>(() => token ? createInitialSeedState() : loadPersistedState());
  const [toasts, setToasts] = useState<ToastNotice[]>([]);
  const [nowTickMs, setNowTickMs] = useState<number>(() => Date.now());
  const stateRef = useRef(state);
  const revisionRef = useRef(-1);
  const pendingRef = useRef(false);
  const busyRef = useRef(false);
  const readyRef = useRef(!token);
  const syncErrorRef = useRef(false);
  const notifySyncRef = useRef<(message:string)=>void>(()=>{});
  const lastStorageRef = useRef<string|null>(null);
  const flushRef = useRef<()=>void>(()=>{});

  // Commit synchronously: actions that return match counts must see the actual result,
  // and the next click/tick must not operate on a stale React render.
  const setState = useCallback((update: AnnaSevaState | ((prev: AnnaSevaState) => AnnaSevaState)) => {
    if (token && !readyRef.current) {
      notifySyncRef.current('Waiting for the shared workspace. Please retry in a moment.');
      return;
    }
    let previous = stateRef.current;
    if (!token) {
      try {
        const raw=window.localStorage.getItem(STORAGE_KEY);
        if (raw && raw !== lastStorageRef.current) {
          const incoming=parseOperationalSnapshot(raw);
          if (incoming) previous=mergeOperationalSnapshot(previous,incoming);
          lastStorageRef.current=raw;
        }
      } catch { /* local browser storage unavailable */ }
    }
    const proposed = typeof update === 'function' ? update(previous) : update;
    if (proposed === previous) {
      if (previous!==stateRef.current) { stateRef.current=previous; renderState(previous); }
      return;
    }
    const reconciled = releaseCancelledReservations(previous, proposed);
    const next = { ...reconciled, lastSavedAt: new Date().toISOString() };
    stateRef.current = next;
    renderState(next);
    if (token) {
      if (operationsChanged(previous,next)) { pendingRef.current=true; flushRef.current(); }
    } else {
      if (savePersistedState(next)) lastStorageRef.current=window.localStorage.getItem(STORAGE_KEY);
    }
  }, [token]);

  const pushToast = useCallback((toast: Omit<ToastNotice, 'id'>) => {
    const id = `T-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
    setToasts((prev) => [{ ...toast, id }, ...prev].slice(0, 4));
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 5500);
  }, []);

  notifySyncRef.current = (message) => pushToast({title:'Workspace synchronization',message,tone:'warning'});
  useEffect(() => {
    if (!token) return;
    let stopped=false;
    const refresh = async () => {
      if (busyRef.current || stopped) return;
      busyRef.current=true;
      try {
        if (!readyRef.current) {
          const remote=await fetchOperations(token,-1);
          if (!remote || stopped) throw new Error('Workspace missing');
          revisionRef.current=remote.revision;
          if (remote.snapshot) {
            const next=applyOperations(stateRef.current,remote.snapshot);
            stateRef.current=next; renderState(next);
          } else pendingRef.current=true;
          readyRef.current=true;
        }
        if (pendingRef.current) {
          pendingRef.current=false;
          const outgoing=getOperations(stateRef.current);
          try {
            const result=await writeOperations(token,revisionRef.current,outgoing);
            if (stopped) return;
            if (!result) {
              // No blind overwrite of an allocation made elsewhere: load winning version.
              const remote=await fetchOperations(token,-1);
              if (!remote?.snapshot) throw new Error('Cannot resolve concurrent update');
              pendingRef.current=false;
              revisionRef.current=remote.revision;
              const next=applyOperations(stateRef.current,remote.snapshot);
              stateRef.current=next; renderState(next);
              notifySyncRef.current('Another device updated operations first. Latest data loaded; please retry your last action.');
            } else revisionRef.current=result.revision;
          } catch(error) { pendingRef.current=true; throw error; }
        } else {
          const remote=await fetchOperations(token,revisionRef.current);
          if (remote?.snapshot && !stopped && !pendingRef.current) {
            revisionRef.current=remote.revision;
            const next=applyOperations(stateRef.current,remote.snapshot);
            stateRef.current=next; renderState(next);
          }
        }
        if (syncErrorRef.current) {
          syncErrorRef.current=false;
          pushToast({title:'Workspace reconnected',message:'Operations synchronized again.',tone:'success'});
        }
      } catch {
        if (!syncErrorRef.current && !stopped) {
          syncErrorRef.current=true;
          notifySyncRef.current('Connection unavailable. Changes are pending; keep this tab open until it reconnects.');
        }
      } finally {busyRef.current=false;}
    };
    flushRef.current=()=>{void refresh();};
    void refresh();
    const timer=window.setInterval(()=>{if (!document.hidden || pendingRef.current) void refresh();},5000);
    const onFocus=()=>void refresh();
    window.addEventListener('focus',onFocus);
    return ()=>{stopped=true;window.clearInterval(timer);window.removeEventListener('focus',onFocus);flushRef.current=()=>{};};
  },[token,pushToast]);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  // Do not echo received snapshots back into storage or force another tab to switch roles.
  useEffect(() => {
    if (token) return;
    if (!window.localStorage.getItem(STORAGE_KEY)) savePersistedState(stateRef.current);
    lastStorageRef.current=window.localStorage.getItem(STORAGE_KEY);
    const onStorage = (ev: StorageEvent) => {
      if (ev.key !== STORAGE_KEY || !ev.newValue) return;
      // Read the current value, not a queued older event.
      const raw=window.localStorage.getItem(STORAGE_KEY);
      lastStorageRef.current=raw;
      const incoming = parseOperationalSnapshot(raw);
      if (!incoming) return;
      const next = mergeOperationalSnapshot(stateRef.current, incoming);
      stateRef.current = next;
      renderState(next);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [token]);

  const referenceTimeMs = nowTickMs + state.simClockOffsetMinutes * 60000;

  // Helper to create a DeliveryJob from a Match using best available or preferred driver
  const createDeliveryJobForMatch = useCallback(
    (
      match: AllocationMatch,
      currentState: AnnaSevaState,
      nowMs: number,
      excludeDriverIds: string[] = [],
      options?: { preferredDriverId?: string; isAtHub?: boolean },
    ): DeliveryJob | null => {
      const restaurant = currentState.restaurants.find(
        (r) => r.id === match.restaurantId,
      );
      const centre = currentState.centres.find((c) => c.id === match.centreId);
      const hub = currentState.hubs.find(
        (h) => h.areaId === (restaurant?.areaId ?? currentState.activeAreaId),
      );
      if (!restaurant || !centre) return null;

      const areaDrivers = currentState.drivers.filter(
        (d) =>
          (d.areaId === restaurant.areaId || currentState.drivers.length > 0) &&
          !excludeDriverIds.includes(d.id),
      );
      const preferred = options?.preferredDriverId
        ? currentState.drivers.find(
            (d) =>
              d.id === options.preferredDriverId &&
              !excludeDriverIds.includes(d.id),
          )
        : undefined;
      const candidate =
        preferred ??
        areaDrivers.find((d) => d.status === 'Available') ??
        areaDrivers[0];
      if (!candidate) return null;

      const stops: DeliveryStop[] =
        options?.isAtHub && hub
          ? [
              {
                id: `ST-${match.id}-1`,
                kind: 'pickup-hub',
                label: `Hub Pickup · ${hub.name}`,
                location: hub.location,
                batchId: match.batchId,
                targetId: hub.id,
                completed: false,
                qrScanned: false,
              },
              {
                id: `ST-${match.id}-2`,
                kind: 'dropoff-centre',
                label: `Leg 2 Deliver · ${centre.name}`,
                location: centre.location,
                batchId: match.batchId,
                targetId: centre.id,
                requestId: match.requestId,
                servings: match.servings,
                completed: false,
                qrScanned: false,
              },
            ]
          : match.routeMode === 'via-hub' && hub
            ? [
                {
                  id: `ST-${match.id}-1`,
                  kind: 'pickup-restaurant',
                  label: `Pickup · ${restaurant.name}`,
                  location: restaurant.location,
                  batchId: match.batchId,
                  targetId: restaurant.id,
                  completed: false,
                  qrScanned: false,
                },
                {
                  id: `ST-${match.id}-2`,
                  kind: 'dropoff-hub',
                  label: `Leg 1 Drop · ${hub.name}`,
                  location: hub.location,
                  batchId: match.batchId,
                  targetId: hub.id,
                  completed: false,
                  qrScanned: false,
                },
                {
                  id: `ST-${match.id}-3`,
                  kind: 'dropoff-centre',
                  label: `Leg 2 Deliver · ${centre.name}`,
                  location: centre.location,
                  batchId: match.batchId,
                  targetId: centre.id,
                  requestId: match.requestId,
                  servings: match.servings,
                  completed: false,
                  qrScanned: false,
                },
              ]
            : [
                {
                  id: `ST-${match.id}-1`,
                  kind: 'pickup-restaurant',
                  label: `Pickup · ${restaurant.name}`,
                  location: restaurant.location,
                  batchId: match.batchId,
                  targetId: restaurant.id,
                  completed: false,
                  qrScanned: false,
                },
                {
                  id: `ST-${match.id}-2`,
                  kind: 'dropoff-centre',
                  label: `Direct Deliver · ${centre.name}`,
                  location: centre.location,
                  batchId: match.batchId,
                  targetId: centre.id,
                  requestId: match.requestId,
                  servings: match.servings,
                  completed: false,
                  qrScanned: false,
                },
              ];

      return {
        id: `JOB-${nowMs.toString().slice(-4)}-${Math.floor(Math.random() * 90 + 10)}`,
        matchId: match.id,
        batchId: match.batchId,
        requestId: match.requestId,
        restaurantId: restaurant.id,
        restaurantName:
          options?.isAtHub && hub ? `${hub.name} (${restaurant.name})` : restaurant.name,
        centreId: centre.id,
        centreName: centre.name,
        servings: match.servings,
        routeMode: match.routeMode,
        leg: options?.isAtHub ? 2 : 1,
        driverId: candidate.id,
        driverName: candidate.name,
        driverPartnerType: candidate.partnerType,
        declinedDriverIds: excludeDriverIds,
        status: 'Awaiting Driver',
        alertedAtMs: nowMs,
        responseDeadlineMs: nowMs + 180000, // 3 minutes auto-reassign timer
        estimatedDistanceKm: match.estimatedDistanceKm,
        estimatedMinutes: match.estimatedArrivalMinutes,
        progress: 0,
        stops,
      };
    },
    [],
  );

  // Core periodic ticker:
  // 1) Auto-expire any batch crossing 240 danger minutes or critical gas
  // 2) Auto-reassign driver jobs with no response after 3 minutes
  // 3) Smoothly move active drivers along their route segments on the Bengaluru map
  useEffect(() => {
    const timer = window.setInterval(() => {
      const currentRealMs = Date.now();
      setNowTickMs(currentRealMs);
      // Only the visible coordinator advances the shared demo clock and driver animation.
      if (token && (!readyRef.current || document.hidden || stateRef.current.activeRole !== 'admin' || busyRef.current || pendingRef.current)) return;
      setState((prev) => {
        const refMs = currentRealMs + prev.simClockOffsetMinutes * 60000;
        let changed = false;
        const newAlarms: AlarmEvent[] = [];
        const newLogs: ActivityLogEntry[] = [];

        // 1. Auto-expire batches crossing red threshold
        const nextBatches = prev.batches.map((batch) => {
          if (
            batch.stage === 'Delivered' ||
            batch.stage === 'Expired' ||
            batch.stage === 'Cancelled'
          ) {
            return batch;
          }
          const metrics = evaluateBatchSpoilage(batch, refMs);
          if (metrics.status === 'DO_NOT_SERVE') {
            changed = true;
            newAlarms.push({
              id: `ALM-${batch.id}-${currentRealMs}`,
              batchId: batch.id,
              title: `Batch ${batch.id} Expired (DO NOT SERVE)`,
              message: `${batch.restaurantName}: ${metrics.statusReason} Automatically removed from active pool.`,
              severity: 'critical',
              timestamp: new Date(refMs).toISOString(),
              acknowledged: false,
            });
            newLogs.push(
              makeLog(
                'system',
                'Auto-Expired Batch',
                `Batch ${batch.id} (${batch.dishSummary}) removed from pool: ${metrics.statusReason}`,
                batch.id,
              ),
            );
            return {
              ...batch,
              stage: 'Expired' as BatchStage,
              history: [
                ...batch.history,
                {
                  timestamp: new Date(refMs).toISOString(),
                  stage: 'Expired' as BatchStage,
                  actor: 'Safety Watchdog',
                  note: metrics.statusReason,
                },
              ],
            };
          }
          return batch;
        });

        const expiredBatchIds = new Set(
          nextBatches.filter((b) => b.stage === 'Expired').map((b) => b.id),
        );

        // 2. Check driver 3-minute response timeout & animate active drivers
        const nextDrivers = prev.drivers.map((d) => ({ ...d }));
        const nextDeliveries = prev.deliveries.map((job) => {
          if (job.status === 'Delivered' || job.status === 'Cancelled') return job;

          // Cancel active delivery if its batch expired!
          if (expiredBatchIds.has(job.batchId) || job.stops.some(s => !s.completed && expiredBatchIds.has(s.batchId))) {
            changed = true;
            const drv = nextDrivers.find((d) => d.id === job.driverId);
            if (drv) drv.status = 'Available';
            newLogs.push(
              makeLog(
                'system',
                'Delivery Halted (Safety)',
                `Delivery ${job.id} cancelled because batch ${job.batchId} expired.`,
                job.batchId,
              ),
            );
            return { ...job, status: 'Cancelled' as const };
          }

          // Auto-reassign if no response in 3 minutes
          if (
            job.status === 'Awaiting Driver' &&
            currentRealMs >= job.responseDeadlineMs
          ) {
            const declined = [...job.declinedDriverIds, job.driverId];
            const nextDrv =
              nextDrivers.find((d) => !declined.includes(d.id) && d.status === 'Available') ??
              nextDrivers.find((d) => !declined.includes(d.id)) ??
              nextDrivers[0];
            if (nextDrv && nextDrv.id !== job.driverId) {
              changed = true;
              const oldDrv = nextDrivers.find((d) => d.id === job.driverId);
              if (oldDrv) oldDrv.status = 'Available';
              nextDrv.status = 'Alerted';
              newLogs.push(
                makeLog(
                  'driver',
                  'Auto-Reassigned (3m Timeout)',
                  `Job ${job.id} reassigned from ${job.driverName} to ${nextDrv.name} after 3-minute timeout.`,
                  job.batchId,
                ),
              );
              return {
                ...job,
                driverId: nextDrv.id,
                driverName: nextDrv.name,
                driverPartnerType: nextDrv.partnerType,
                declinedDriverIds: declined,
                alertedAtMs: currentRealMs,
                responseDeadlineMs: currentRealMs + 180000,
              };
            }
          }

          // Smoothly advance driver markers along active legs
          if (
            job.status === 'Accepted' ||
            job.status === 'Picked Up' ||
            job.status === 'Out for Delivery'
          ) {
            const drv = nextDrivers.find((d) => d.id === job.driverId);
            const activeStop = job.stops.find((s) => !s.completed);
            if (drv && activeStop) {
              changed = true;
              const stepFraction = prev.eveningSim.running
                ? 0.14 * prev.eveningSim.speed
                : 0.08;
              drv.location = interpolateLatLng(
                drv.location,
                activeStop.location,
                Math.min(0.45, stepFraction),
              );
              const nextProg = Math.min(0.95, job.progress + 0.04);
              return { ...job, progress: nextProg };
            }
          }

          return job;
        });

        if (!changed) return prev;
        return {
          ...prev,
          batches: nextBatches,
          drivers: nextDrivers,
          deliveries: nextDeliveries,
          alarms: [...newAlarms, ...prev.alarms].slice(0, 40),
          logs: [...newLogs, ...prev.logs].slice(0, 120),
        };
      });
    }, token ? 10000 : 1500);

    return () => window.clearInterval(timer);
  }, [token,setState]);

  const setActiveRole = useCallback((role: UserRole) => {
    setState((prev) => ({ ...prev, activeRole: role }));
  }, []);

  const setActiveAreaId = useCallback((areaId: string) => {
    const resolvedAreaId = BENGALURU_AREAS.some((a) => a.id === areaId)
      ? areaId
      : BENGALURU_AREAS[0].id;
    setState((prev) => {
      const firstInArea = prev.restaurants.find((r) => r.areaId === resolvedAreaId);
      return {
        ...prev,
        activeAreaId: resolvedAreaId,
        activeRestaurantId: firstInArea?.id ?? prev.activeRestaurantId,
      };
    });
  }, []);

  const setActiveRestaurantId = useCallback((restaurantId: string) => {
    setState((prev) => ({ ...prev, activeRestaurantId: restaurantId }));
  }, []);

  const setLanguage = useCallback((language: Language) => {
    setState((prev) => ({ ...prev, language }));
  }, []);

  const openBatchTwin = useCallback((batchId: string) => {
    setState((prev) => ({ ...prev, selectedTwinBatchId: batchId }));
  }, []);

  const resetDemo = useCallback(() => {
    const fresh = token ? createInitialSeedState() : resetPersistedState();
    setState(fresh);
    pushToast({
      title: 'Demo Scenario Reset',
      message: 'Restored starter Hub stock, shelter requests, active delivery, and alarm.',
      tone: 'info',
    });
  }, [pushToast,token]);

  const loadAdminStarterDemo = useCallback(() => {
    const nowMs = Date.now();
    const starter = createStarterAdminDemoPayload(nowMs);
    setState((prev) => ({
      ...prev,
      activeAreaId: 'basavanagudi-jayanagar',
      simClockOffsetMinutes: 0,
      selectedTwinBatchId: starter.selectedTwinBatchId,
      batches: starter.batches,
      requests: starter.requests,
      matches: starter.matches,
      deliveries: starter.deliveries,
      alarms: starter.alarms,
      logs: starter.logs,
      custodyEvents: starter.custodyEvents,
      kitchenRequests: starter.kitchenRequests ?? [],
      drivers: prev.drivers.map((d) => ({
        ...d,
        status:
          d.id === 'D-03'
            ? 'On Delivery'
            : d.id === 'D-02'
              ? 'Alerted'
              : 'Available',
      })),
    }));
    pushToast({
      title: 'Admin Live Demo Loaded',
      message:
        'Loaded all portal data: 175 ready servings, 55 delivered meals, 200 open shelter needs, 1 hub QC check, 1 driver alert, and 2 safety alarms.',
      tone: 'success',
    });
  }, [pushToast]);

  const addExpectedSurplus = useCallback(
    (input: {
      restaurantId: string;
      dishSummary: string;
      diet: DietType;
      expectedServings: number;
      foodCategory: FoodCategory;
    }) => {
      let created: FoodBatch | null = null;
      const refMs = Date.now() + stateRef.current.simClockOffsetMinutes * 60000;

      setState((prev) => {
        const rest = prev.restaurants.find((r) => r.id === input.restaurantId);
        if (!rest) return prev;
        const nextNum = 101 + prev.batches.length;
        const batch: FoodBatch = {
          id: `B-${nextNum}`,
          areaId: rest.areaId,
          restaurantId: rest.id,
          restaurantName: rest.name,
          dishSummary: input.dishSummary,
          dishes: input.dishSummary.split(',').map((s) => s.trim()).filter(Boolean),
          foodCategory: input.foodCategory,
          diet: input.diet,
          allergens: [],
          expectedServings: input.expectedServings,
          confirmedServings: 0,
          allocatedServings: 0,
          stage: 'Expected',
          cookedAt: new Date(refMs - 20 * 60000).toISOString(),
          startTempC: 80,
          roomTempC: 27,
          humidity: 60,
          storageMethod: 'covered',
          covered: true,
          reheatEvents: [],
          pickupWindowStart: '21:30',
          pickupWindowEnd: rest.closingTime,
          sensorMode: 'simulated',
          history: [
            {
              timestamp: new Date(refMs).toISOString(),
              stage: 'Expected',
              actor: rest.name,
              note: `Step A pre-closing surplus flagged (${input.expectedServings} servings).`,
            },
          ],
          createdAt: new Date(refMs).toISOString(),
          isDemoData: false,
        };
        created = batch;
        const nextCustody = appendCustodyEvent(prev.custodyEvents ?? [], {
          batchId: batch.id,
          timestamp: new Date(refMs).toISOString(),
          actor: rest.name,
          role: 'restaurant',
          action: 'Step A Expected Surplus Logged',
          notes: `Flagged ${input.expectedServings} expected ${input.diet} servings (${input.dishSummary}).`,
        });
        return {
          ...prev,
          custodyEvents: nextCustody,
          batches: [batch, ...prev.batches],
          logs: [
            makeLog(
              'restaurant',
              'Expected Surplus Flagged',
              `${rest.name} flagged ${input.expectedServings} expected ${input.diet} servings (${input.dishSummary}).`,
              batch.id,
            ),
            ...prev.logs,
          ],
        };
      });

      if (created) {
        pushToast({
          title: 'Expected Surplus Logged',
          message: `${input.expectedServings} expected servings added to Area Pool.`,
          tone: 'success',
        });
      }
      return created;
    },
    [pushToast],
  );

  const applyMatchesToState = useCallback(
    (prev: AnnaSevaState, newMatches: AllocationMatch[], refMs: number): AnnaSevaState => {
      if (newMatches.length === 0) return prev;

      const nextBatches = prev.batches.map((b) => ({ ...b }));
      const nextRequests = prev.requests.map((r) => ({ ...r }));
      const nextDrivers = prev.drivers.map((d) => ({ ...d }));
      const newJobs: DeliveryJob[] = [];
      const committedMatches: AllocationMatch[] = [];
      const newLogs: ActivityLogEntry[] = [];

      for (const m of newMatches) {
        const b = nextBatches.find((item) => item.id === m.batchId);
        const r = nextRequests.find((item) => item.id === m.requestId);
        if (!b || !r || r.status==='Delivered') continue;
        const take=Math.min(m.servings,b.confirmedServings-b.allocatedServings,r.servingsNeeded-r.servingsAllocated);
        if (take<=0 || !nextDrivers.length) continue;
        const actual={...m,servings:take};
        const job=createDeliveryJobForMatch(actual,{...prev,drivers:nextDrivers},Date.now(),[],{isAtHub:b.stage==='At hub'});
        if (!job) continue;
        committedMatches.push(actual);

        b.allocatedServings = Math.min(b.confirmedServings, b.allocatedServings + take);
        if (b.stage === 'Confirmed') {
          b.stage = 'Matched';
          b.history = [
            ...b.history,
            {
              timestamp: new Date(refMs).toISOString(),
              stage: 'Matched',
              actor: m.isAdminOverride ? 'Admin Override' : 'Smart Matching Engine',
              note: m.explanation,
            },
          ];
        }

        r.servingsAllocated = Math.min(r.servingsNeeded, r.servingsAllocated + take);
        r.status =
          r.servingsAllocated >= r.servingsNeeded ? 'Matched' : 'Partially Matched';

        if (job) {
          newJobs.push(job);
          const drv = nextDrivers.find((d) => d.id === job.driverId);
          if (drv && drv.status === 'Available') drv.status = 'Alerted';
          newLogs.push(
            makeLog(
              'admin',
              m.isAdminOverride ? 'Admin Override Match Created' : 'Match & Driver Alert Created',
              `${m.explanation} Dispatched to ${job.driverName} (${job.driverPartnerType}).`,
              m.batchId,
            ),
          );
        }
      }

      return {
        ...prev,
        batches: nextBatches,
        requests: nextRequests,
        drivers: nextDrivers,
        matches: [...committedMatches, ...prev.matches],
        deliveries: [...newJobs, ...prev.deliveries],
        logs: [...newLogs, ...prev.logs].slice(0, 120),
      };
    },
    [createDeliveryJobForMatch],
  );

  const confirmClosingBatch = useCallback(
    (input: {
      existingBatchId?: string;
      restaurantId: string;
      dishSummary: string;
      dishes: string[];
      foodCategory: FoodCategory;
      diet: DietType;
      allergens: string[];
      confirmedServings: number;
      cookedAt: string;
      startTempC: number;
      roomTempC: number;
      humidity: number;
      storageMethod: StorageMethod;
      pickupWindowStart: string;
      pickupWindowEnd: string;
      photoDataUrl?: string;
      geminiAnalysis?: GeminiPhotoAnalysis;
      sourceBillMeta?: SourceBillMeta;
      dispatchTarget?: 'auto' | 'hub';
      sourceKind?: FoodBatch['sourceKind'];
      sourceEventName?: string;
      targetRequestId?: string;
    }) => {
      if (!input.cookedAt) {
        return { ok: false, error: 'Cooked time is mandatory before listing a batch.' };
      }

      const refMs = Date.now() + stateRef.current.simClockOffsetMinutes * 60000;
      const covered = input.storageMethod !== 'uncovered';
      const sendDirectlyToHub = input.dispatchTarget === 'hub';
      const draftBatch: FoodBatch = {
        id: input.existingBatchId || `B-${101 + stateRef.current.batches.length}`,
        areaId:
          stateRef.current.restaurants.find((r) => r.id === input.restaurantId)?.areaId ??
          stateRef.current.activeAreaId,
        restaurantId: input.restaurantId,
        restaurantName:
          stateRef.current.restaurants.find((r) => r.id === input.restaurantId)?.name ??
          'Restaurant',
        dishSummary: input.dishSummary,
        dishes: input.dishes.length > 0 ? input.dishes : [input.dishSummary],
        foodCategory: input.foodCategory,
        diet: input.diet,
        allergens: input.allergens,
        expectedServings: input.confirmedServings,
        confirmedServings: input.confirmedServings,
        allocatedServings: 0,
        stage: 'Confirmed',
        cookedAt: input.cookedAt,
        startTempC: input.startTempC,
        roomTempC: input.roomTempC,
        humidity: input.humidity,
        storageMethod: input.storageMethod,
        covered,
        reheatEvents: [],
        pickupWindowStart: input.pickupWindowStart,
        pickupWindowEnd: input.pickupWindowEnd,
        photoDataUrl: input.photoDataUrl,
        geminiAnalysis: input.geminiAnalysis,
        sourceBillMeta: input.sourceBillMeta,
        sourceKind: input.sourceKind ?? 'restaurant',
        sourceEventName: input.sourceEventName?.trim() || undefined,
        directToHub: sendDirectlyToHub,
        sensorMode: 'simulated',
        history: [],
        createdAt: new Date(refMs).toISOString(),
        isDemoData: false,
      };

      const check = evaluateBatchSpoilage(draftBatch, refMs);
      if (check.status === 'DO_NOT_SERVE') {
        pushToast({
          title: 'Batch Blocked by Safety Engine',
          message: `Cannot list ${draftBatch.id}: ${check.statusReason}`,
          tone: 'danger',
        });
        return {
          ok: false,
          error: `Blocked: ${check.statusReason} Red batches cannot be listed.`,
        };
      }

      const snap = stateRef.current;
      const snapRest = snap.restaurants.find((r) => r.id === input.restaurantId);
      const actor = input.sourceEventName?.trim() || snapRest?.name || 'Restaurant';
      const existingSnap = input.existingBatchId
        ? snap.batches.find((b) => b.id === input.existingBatchId)
        : undefined;

      if (existingSnap && existingSnap.stage !== 'Expected') {
        return {ok:false,error:'Only an unconfirmed pre-close notice can be confirmed again.'};
      }
      const finalBatch: FoodBatch = {
        ...draftBatch,
        id: existingSnap ? existingSnap.id : `B-${101 + snap.batches.length}`,
        restaurantName: actor,
        history: [
          ...(existingSnap?.history ?? []),
          {
            timestamp: new Date(refMs).toISOString(),
            stage: 'Confirmed',
            actor,
            note: sendDirectlyToHub
              ? `Sent ${input.confirmedServings} servings directly to Zone Hub · ${check.status} (${check.safeTimeLeftMinutes}m safe left).`
              : `Confirmed ${input.confirmedServings} servings · ${check.status} (${check.safeTimeLeftMinutes} min safe window left).`,
          },
        ],
      };

      const withBatchSnap: AnnaSevaState = {
        ...snap,
        selectedTwinBatchId: finalBatch.id,
        batches: existingSnap
          ? snap.batches.map((b) => (b.id === existingSnap.id ? finalBatch : b))
          : [finalBatch, ...snap.batches],
      };

      // If not direct-to-hub, match against open requests OR alert driver for Hub Pool pickup
      const immediateMatches = sendDirectlyToHub
        ? []
        : runGreedySmartMatching({
            batches: withBatchSnap.batches,
            requests: input.targetRequestId ? withBatchSnap.requests.filter(r=>r.id===input.targetRequestId) : withBatchSnap.requests,
            restaurants: withBatchSnap.restaurants,
            centres: withBatchSnap.centres,
            hubs: withBatchSnap.hubs,
            referenceTimeMs: refMs,
          }).filter((m) => m.batchId === finalBatch.id);

      const areaHub =
        snap.hubs.find((h) => h.areaId === finalBatch.areaId) ?? snap.hubs[0];
      const areaDrivers = snap.drivers.filter(
        (d) => d.areaId === finalBatch.areaId || snap.drivers.length > 0,
      );
      const fallbackDriver =
        areaDrivers.find((d) => d.status === 'Available') ?? areaDrivers[0];

      let notifiedDriverName = fallbackDriver?.name ?? 'Delivery Partner';
      let matchesCreated = 0;

      if (immediateMatches.length > 0) {
        matchesCreated = immediateMatches.length;
        const afterMatches = applyMatchesToState(withBatchSnap, immediateMatches, refMs);
        const createdJob = afterMatches.deliveries.find(
          (j) => j.batchId === finalBatch.id,
        );
        if (createdJob) {
          notifiedDriverName = createdJob.driverName;
        }
      }

      const sourceLabel =
        input.sourceKind === 'marriage'
          ? 'Marriage / Function'
          : input.sourceKind === 'event'
            ? 'Event / Gathering'
            : input.sourceKind === 'hotel'
              ? 'Hotel Kitchen'
              : 'Kitchen';

      setState((prev) => {
        const rest = prev.restaurants.find((r) => r.id === input.restaurantId);
        const restName = input.sourceEventName?.trim() || rest?.name || actor;
        const existing = input.existingBatchId
          ? prev.batches.find((b) => b.id === input.existingBatchId)
          : undefined;

        const batchForState: FoodBatch = {
          ...finalBatch,
          id: existing ? existing.id : finalBatch.id,
          restaurantName: restName,
          history: [
            ...(existing?.history ?? []),
            {
              timestamp: new Date(refMs).toISOString(),
              stage: 'Confirmed',
              actor: restName,
              note: sendDirectlyToHub
                ? `Sent ${input.confirmedServings} servings directly to Zone Hub (${sourceLabel}).`
                : `Confirmed ${input.confirmedServings} servings · ${check.status} (${check.safeTimeLeftMinutes} min safe window left).`,
            },
          ],
        };

        const nextBatches = existing
          ? prev.batches.map((b) => (b.id === existing.id ? batchForState : b))
          : [batchForState, ...prev.batches];

        const nextCustody = appendCustodyEvent(prev.custodyEvents ?? [], {
          batchId: batchForState.id,
          timestamp: new Date(refMs).toISOString(),
          actor: restName,
          role: 'restaurant',
          action: sendDirectlyToHub ? 'Direct Hub Dispatch Initiated' : 'Batch Confirmed in Area Pool',
          notes: `Confirmed ${input.confirmedServings} servings (${check.status}, ${check.safeTimeLeftMinutes}m safe left)${sendDirectlyToHub ? ` · Sent directly to ${areaHub?.name ?? 'Zone Hub'}` : ''}${input.sourceBillMeta?.billNumber ? ` · POS Bill ${input.sourceBillMeta.billNumber}` : ''}.`,
          tempC: input.startTempC,
          photoDataUrl: input.photoDataUrl,
        });

        const baseState: AnnaSevaState = {
          ...prev,
          selectedTwinBatchId: batchForState.id,
          batches: nextBatches,
          custodyEvents: nextCustody,
          logs: [
            makeLog(
              sendDirectlyToHub ? 'hub' : 'restaurant',
              sendDirectlyToHub
                ? `Incoming Hub Dispatch (${sourceLabel})`
                : 'Batch Confirmed in Area Pool',
              `${restName} ${sendDirectlyToHub ? 'sent' : 'uploaded'} ${batchForState.id} (${batchForState.confirmedServings} ${batchForState.diet} servings · ${check.safeTimeLeftMinutes}m safe left)${sendDirectlyToHub ? ` directly to ${areaHub?.name ?? 'Zone Hub'}` : ''}.`,
              batchForState.id,
            ),
            ...prev.logs,
          ],
        };

        if (immediateMatches.length > 0) {
          return applyMatchesToState(baseState, immediateMatches, refMs);
        }

        // Send directly to Hub Pool / Zone Hub intake queue
        if (!rest || !areaHub || !fallbackDriver) {
          return baseState;
        }

        const nowRealMs = Date.now();
        const travel = estimateRoadTravel(rest.location, areaHub.location);
        const pickupJob: DeliveryJob = {
          id: `JOB-${nowRealMs.toString().slice(-4)}-${Math.floor(Math.random() * 90 + 10)}`,
          matchId: `${sendDirectlyToHub ? 'DIRECT-HUB' : 'POOL'}-${batchForState.id}`,
          batchId: batchForState.id,
          requestId: sendDirectlyToHub ? 'HUB-DIRECT' : 'HUB-POOL',
          restaurantId: rest.id,
          restaurantName: restName,
          centreId: areaHub.id,
          centreName: areaHub.name,
          servings: batchForState.confirmedServings,
          routeMode: 'via-hub',
          leg: 1,
          driverId: fallbackDriver.id,
          driverName: fallbackDriver.name,
          driverPartnerType: fallbackDriver.partnerType,
          declinedDriverIds: [],
          status: 'Awaiting Driver',
          alertedAtMs: nowRealMs,
          responseDeadlineMs: nowRealMs + 180000,
          estimatedDistanceKm: travel.distanceKm,
          estimatedMinutes: travel.minutes,
          progress: 0,
          stops: [
            {
              id: `ST-${batchForState.id}-1`,
              kind: 'pickup-restaurant',
              label: `Pickup · ${restName}`,
              location: rest.location,
              batchId: batchForState.id,
              targetId: rest.id,
              completed: false,
              qrScanned: false,
            },
            {
              id: `ST-${batchForState.id}-2`,
              kind: 'dropoff-hub',
              label: `Hub Intake · ${areaHub.name}`,
              location: areaHub.location,
              batchId: batchForState.id,
              targetId: areaHub.id,
              completed: false,
              qrScanned: false,
            },
          ],
        };

        return {
          ...baseState,
          batches:baseState.batches.map(b=>b.id===batchForState.id?{...b,directToHub:true}:b),
          drivers: baseState.drivers.map((d) =>
            d.id === fallbackDriver.id ? { ...d, status: 'Alerted' } : d,
          ),
          deliveries: [pickupJob, ...baseState.deliveries],
          logs: [
            makeLog(
              'driver',
              sendDirectlyToHub ? 'Direct-to-Hub Pickup Alert' : 'Pool & Driver Pickup Alert Sent',
              `Dispatched ${fallbackDriver.name} (${fallbackDriver.partnerType}): ${batchForState.confirmedServings} servings (${batchForState.id}) from ${restName} → ${areaHub.name}.`,
              batchForState.id,
            ),
            ...baseState.logs,
          ],
        };
      });

      pushToast({
        title: sendDirectlyToHub
          ? `Sent to Hub · ${finalBatch.id}`
          : `Batch ${finalBatch.id} Live in Area Pool`,
        message: sendDirectlyToHub
          ? `Zone Hub notified (${sourceLabel}: ${input.confirmedServings} servings) · Driver ${notifiedDriverName} assigned.`
          : `${input.confirmedServings} servings added to Pool · Pickup message sent to ${notifiedDriverName}.`,
        tone: 'success',
      });

      return {
        ok: true,
        batch: finalBatch,
        driverName: notifiedDriverName,
        matchesCreated,
      };
    },
    [applyMatchesToState, pushToast],
  );

  const sendBatchToHub = useCallback(
    (input: {
      batchId: string;
      sourceKind?: FoodBatch['sourceKind'];
      sourceEventName?: string;
      transportMode?: 'driver' | 'self-drop';
    }) => {
      const prevSnap = stateRef.current;
      const refMs = Date.now() + prevSnap.simClockOffsetMinutes * 60000;
      const batch = prevSnap.batches.find((b) => b.id === input.batchId);
      if (!batch) {
        return { ok: false, error: 'Batch not found.' };
      }
      if (batch.stage === 'Expired' || batch.stage === 'Delivered' || batch.stage === 'Cancelled') {
        return { ok: false, error: `Cannot send a ${batch.stage} batch to Hub.` };
      }
      const sp = evaluateBatchSpoilage(batch, refMs);
      if (sp.status === 'DO_NOT_SERVE') {
        return { ok: false, error: 'Batch failed safety check and cannot be sent to Hub.' };
      }

      const rest = prevSnap.restaurants.find((r) => r.id === batch.restaurantId);
      const areaHub =
        prevSnap.hubs.find((h) => h.areaId === batch.areaId) ?? prevSnap.hubs[0];
      if (!rest || !areaHub) {
        return { ok: false, error: 'Zone Hub metadata missing.' };
      }

      const isSelfDrop = input.transportMode === 'self-drop';
      const areaDrivers = prevSnap.drivers.filter((d) => d.areaId === batch.areaId);
      const driverChoices = areaDrivers.length > 0 ? areaDrivers : prevSnap.drivers;
      const chosenDriver =
        driverChoices.find((d) => d.status === 'Available') ?? driverChoices[0];
      const sourceLabel =
        input.sourceKind === 'marriage'
          ? 'Marriage / Function'
          : input.sourceKind === 'event'
            ? 'Event / Gathering'
            : input.sourceKind === 'hotel'
              ? 'Hotel Kitchen'
              : 'Kitchen';
      const actorName = input.sourceEventName?.trim() || batch.sourceEventName || batch.restaurantName;

      setState((prev) => {
        const nowRealMs = Date.now();
        const travel = estimateRoadTravel(rest.location, areaHub.location);
        const alreadyHasHubJob = prev.deliveries.some(
          (j) =>
            j.batchId === batch.id &&
            j.status !== 'Cancelled' &&
            j.status !== 'Delivered' &&
            j.stops.some((s) => s.kind === 'dropoff-hub'),
        );

        const nextBatches = prev.batches.map((b) =>
          b.id === batch.id
            ? {
                ...b,
                directToHub: true,
                sourceKind: input.sourceKind ?? b.sourceKind ?? 'restaurant',
                sourceEventName: input.sourceEventName?.trim() || b.sourceEventName,
                stage: isSelfDrop ? ('At hub' as const) : b.stage,
                history: [
                  ...b.history,
                  {
                    timestamp: new Date(refMs).toISOString(),
                    stage: isSelfDrop ? ('At hub' as const) : b.stage,
                    actor: actorName,
                    note: isSelfDrop
                      ? `Self-dropped directly at ${areaHub.name} (${sourceLabel}).`
                      : `Queued direct pickup to ${areaHub.name} (${sourceLabel}).`,
                  },
                ],
              }
            : b,
        );

        const newJobs = [...prev.deliveries];
        if (!isSelfDrop && !alreadyHasHubJob && chosenDriver) {
          const hubJob: DeliveryJob = {
            id: `JOB-HUB-${nowRealMs.toString().slice(-4)}-${Math.floor(Math.random() * 90 + 10)}`,
            matchId: `DIRECT-HUB-${batch.id}`,
            batchId: batch.id,
            requestId: 'HUB-DIRECT',
            restaurantId: rest.id,
            restaurantName: actorName,
            centreId: areaHub.id,
            centreName: areaHub.name,
            servings: Math.max(1, batch.confirmedServings - batch.allocatedServings),
            routeMode: 'via-hub',
            leg: 1,
            driverId: chosenDriver.id,
            driverName: chosenDriver.name,
            driverPartnerType: chosenDriver.partnerType,
            declinedDriverIds: [],
            status: 'Awaiting Driver',
            alertedAtMs: nowRealMs,
            responseDeadlineMs: nowRealMs + 180000,
            estimatedDistanceKm: travel.distanceKm,
            estimatedMinutes: travel.minutes,
            progress: 0,
            stops: [
              {
                id: `ST-${batch.id}-HUB-1`,
                kind: 'pickup-restaurant',
                label: `Pickup · ${actorName}`,
                location: rest.location,
                batchId: batch.id,
                targetId: rest.id,
                completed: false,
                qrScanned: false,
              },
              {
                id: `ST-${batch.id}-HUB-2`,
                kind: 'dropoff-hub',
                label: `Hub Intake · ${areaHub.name}`,
                location: areaHub.location,
                batchId: batch.id,
                targetId: areaHub.id,
                completed: false,
                qrScanned: false,
              },
            ],
          };
          newJobs.unshift(hubJob);
        }

        const nextCustody = appendCustodyEvent(prev.custodyEvents ?? [], {
          batchId: batch.id,
          timestamp: new Date(refMs).toISOString(),
          actor: actorName,
          role: 'restaurant',
          action: isSelfDrop ? 'Dropped Off Directly at Hub' : 'Sent Directly to Zone Hub',
          notes: `${batch.confirmedServings} servings (${sourceLabel}) -> ${areaHub.name}.`,
        });

        return {
          ...prev,
          batches: nextBatches,
          deliveries: newJobs,
          custodyEvents: nextCustody,
          drivers:
            !isSelfDrop && chosenDriver
              ? prev.drivers.map((d) =>
                  d.id === chosenDriver.id && d.status === 'Available'
                    ? { ...d, status: 'Alerted' }
                    : d,
                )
              : prev.drivers,
          logs: [
            makeLog(
              'hub',
              `Incoming Hub Alert (${sourceLabel})`,
              `${actorName} sent ${batch.id} (${batch.confirmedServings} serv) ${isSelfDrop ? 'via venue transport' : `with ${chosenDriver?.name ?? 'Partner'}`} to ${areaHub.name}.`,
              batch.id,
            ),
            ...prev.logs,
          ].slice(0, 120),
        };
      });

      pushToast({
        title: `Sent to Hub · ${batch.id}`,
        message: `${areaHub.name} notified (${sourceLabel} · ${batch.confirmedServings} servings).`,
        tone: 'success',
      });

      return { ok: true, driverName: chosenDriver?.name };
    },
    [pushToast],
  );

  const simulateIncomingHubEventDispatch = useCallback(
    (sourceKind: 'hotel' | 'marriage' | 'event' = 'marriage') => {
      const snap = stateRef.current;
      const areaRests = snap.restaurants.filter((r) => r.areaId === snap.activeAreaId);
      const anchorRest = areaRests[0] ?? snap.restaurants[0];
      if (!anchorRest) return;

      const presets: Record<
        'hotel' | 'marriage' | 'event',
        { eventName: string; dish: string; servings: number; category: FoodCategory }
      > = {
        hotel: {
          eventName: 'Pai Viceroy Banquet Hotel',
          dish: 'Jeera Rice, Dal Makhani, Paneer Curry & Soft Phulkas',
          servings: 95,
          category: 'South Indian Thali (Rice, Dal, Sabzi, Roti)',
        },
        marriage: {
          eventName: 'Sri Vasavi Kalyana Mantapa Marriage',
          dish: 'Karnataka Wedding Veg Feast — Bisibele Bath, Pulao, Sambar & Mysore Pak',
          servings: 240,
          category: 'South Indian Thali (Rice, Dal, Sabzi, Roti)',
        },
        event: {
          eventName: 'Jayanagar Tech & Cultural Utsav',
          dish: 'Vegetable Dum Biryani, Raita & Curd Rice Trays',
          servings: 140,
          category: 'Biryani / Pulav',
        },
      };
      const pick = presets[sourceKind];
      const refMs = Date.now() + snap.simClockOffsetMinutes * 60000;

      confirmClosingBatch({
        restaurantId: anchorRest.id,
        dishSummary: pick.dish,
        dishes: pick.dish.split(',').map((s) => s.trim()),
        foodCategory: pick.category,
        diet: 'veg',
        allergens: [],
        confirmedServings: pick.servings,
        cookedAt: new Date(refMs - 28 * 60000).toISOString(),
        startTempC: 84,
        roomTempC: 27,
        humidity: 58,
        storageMethod: 'insulated-hotbox',
        pickupWindowStart: '21:15',
        pickupWindowEnd: '22:15',
        dispatchTarget: 'hub',
        sourceKind,
        sourceEventName: pick.eventName,
      });
    },
    [confirmClosingBatch],
  );

  const updateBatchSensorMode = useCallback(
    (batchId: string, mode: 'simulated' | 'live', reading?: LiveSensorReading) => {
      setState((prev) => ({
        ...prev,
        batches: prev.batches.map((b) =>
          b.id === batchId
            ? {
                ...b,
                sensorMode: mode,
                liveSensor: reading ?? b.liveSensor,
              }
            : b,
        ),
        logs: [
          makeLog(
            'system',
            mode === 'live' ? 'Live Sensor Reading Applied' : 'Switched to Simulated Twin',
            mode === 'live' && reading
              ? `Device ${reading.deviceId} on ${batchId}: ${reading.tempC}°C, ${reading.humidity}% RH, Gas ${reading.gasIndex}/100.`
              : `Batch ${batchId} returned to physics simulation model.`,
            batchId,
          ),
          ...prev.logs,
        ],
      }));
    },
    [],
  );

  const updateBatchTwinParams = useCallback(
    (
      batchId: string,
      updates: Partial<
        Pick<
          FoodBatch,
          | 'foodCategory'
          | 'dishSummary'
          | 'diet'
          | 'confirmedServings'
          | 'expectedServings'
          | 'cookedAt'
          | 'startTempC'
          | 'roomTempC'
          | 'humidity'
          | 'storageMethod'
          | 'covered'
          | 'reheatEvents'
        >
      >,
    ) => {
      setState((prev) => ({
        ...prev,
        batches: prev.batches.map((b) => {
          if (b.id !== batchId) return b;
          const nextConfirmed =
            typeof updates.confirmedServings === 'number'
              ? Math.max(b.allocatedServings || 0, Math.round(updates.confirmedServings))
              : b.confirmedServings;
          const nextExpected =
            typeof updates.expectedServings === 'number'
              ? Math.max(1, Math.round(updates.expectedServings))
              : b.expectedServings;
          return {
            ...b,
            ...updates,
            confirmedServings: nextConfirmed,
            expectedServings: nextExpected,
          };
        }),
      }));
    },
    [],
  );

  const triggerRedAlarm = useCallback(
    (batchId: string, reason: string) => {
      const nowIso = new Date().toISOString();
      setState((prev) => {
        const recentSame = prev.alarms.find(
          (a) => a.batchId === batchId && !a.acknowledged,
        );
        if (recentSame) return prev;
        return {
          ...prev,
          alarms: [
            {
              id: `ALM-${Date.now()}`,
              batchId,
              title: `DO NOT SERVE Alarm · ${batchId}`,
              message: reason,
              severity: 'critical',
              timestamp: nowIso,
              acknowledged: false,
            },
            ...prev.alarms,
          ],
        };
      });
      pushToast({
        title: `SPOILAGE ALARM · ${batchId}`,
        message: reason,
        tone: 'danger',
      });
    },
    [pushToast],
  );

  const acknowledgeAlarm = useCallback((alarmId: string) => {
    setState((prev) => ({
      ...prev,
      alarms: prev.alarms.map((a) =>
        a.id === alarmId ? { ...a, acknowledged: true } : a,
      ),
    }));
  }, []);

  const runAutoMatching = useCallback(() => {
    let createdCount = 0;
    const refMs = Date.now() + stateRef.current.simClockOffsetMinutes * 60000;

    setState((prev) => {
      const matches = runGreedySmartMatching({
        batches: prev.batches,
        requests: prev.requests,
        restaurants: prev.restaurants,
        centres: prev.centres,
        hubs: prev.hubs,
        referenceTimeMs: refMs,
      });
      createdCount = matches.length;
      if (matches.length === 0) return prev;
      return applyMatchesToState(prev, matches, refMs);
    });

    if (createdCount > 0) {
      pushToast({
        title: `${createdCount} Smart Match${createdCount > 1 ? 'es' : ''} Created`,
        message: 'Drivers alerted and routes plotted on the Bengaluru map.',
        tone: 'success',
      });
    } else {
      pushToast({
        title: 'No Additional Safe Matches',
        message: 'All eligible servings are matched or blocked by safety/diet rules.',
        tone: 'info',
      });
    }
    return createdCount;
  }, [applyMatchesToState, pushToast]);

  const submitCentreRequest = useCallback(
    (input: {
      centreId: string;
      servingsNeeded: number;
      dietNeed: CentreDietNeed;
      allergies: string[];
      neededByMinutes: number;
      neededByLabel: string;
      volunteerName?: string;
    }) => {
      let matchesCreated = 0;
      const refMs = Date.now() + stateRef.current.simClockOffsetMinutes * 60000;

      setState((prev) => {
        const centre = prev.centres.find((c) => c.id === input.centreId);
        if (!centre) return prev;

        const reqId = `REQ-${String(prev.requests.length + 1).padStart(2, '0')}`;
        const newReq = {
          id: reqId,
          areaId: centre.areaId,
          centreId: centre.id,
          centreName: centre.name,
          centreType: centre.type,
          requestedBy: centre.hasPhoneUser
            ? centre.contactName
            : `${input.volunteerName || centre.defaultVolunteerName || 'Volunteer'} (on behalf of point)`,
          isVolunteerAssisted: !centre.hasPhoneUser,
          servingsNeeded: input.servingsNeeded,
          servingsAllocated: 0,
          servingsReceived: 0,
          dietNeed: input.dietNeed,
          allergies: input.allergies,
          neededByMinutes: input.neededByMinutes,
          neededByLabel: input.neededByLabel,
          urgency:
            input.neededByMinutes <= 50
              ? ('high' as const)
              : input.neededByMinutes <= 90
                ? ('medium' as const)
                : ('normal' as const),
          status: 'Open' as const,
          createdAt: new Date(refMs).toISOString(),
        };

        const withReq: AnnaSevaState = {
          ...prev,
          requests: [newReq, ...prev.requests],
          logs: [
            makeLog(
              'centre',
              'Meal Request Submitted',
              `${centre.name} requested ${input.servingsNeeded} ${input.dietNeed} servings (${input.neededByLabel}).`,
            ),
            ...prev.logs,
          ],
        };

        // Immediately run matching so a request creates a match, driver alert & tracked delivery!
        const matches = runGreedySmartMatching({
          batches: withReq.batches,
          requests: withReq.requests,
          restaurants: withReq.restaurants,
          centres: withReq.centres,
          hubs: withReq.hubs,
          referenceTimeMs: refMs,
        });
        matchesCreated = matches.length;
        return applyMatchesToState(withReq, matches, refMs);
      });

      pushToast({
        title: matchesCreated > 0 ? 'Request Matched & Driver Alerted' : 'Meal Request Logged',
        message:
          matchesCreated > 0
            ? `Created ${matchesCreated} safe match(es) and dispatched driver alert.`
            : 'Request saved. Waiting for matching surplus in your area.',
        tone: matchesCreated > 0 ? 'success' : 'info',
      });

      return { ok: true, matchesCreated };
    },
    [applyMatchesToState, pushToast],
  );

  const adminOverrideMatch = useCallback(
    (input: {
      batchId: string;
      requestId: string;
      servings: number;
      reason: string;
    }) => {
      const prev = stateRef.current;
      const refMs = Date.now() + prev.simClockOffsetMinutes * 60000;
      const batch = prev.batches.find((b) => b.id === input.batchId);
      const request = prev.requests.find((r) => r.id === input.requestId);
      if (!batch || !request) {
        return { ok: false, error: 'Select both a valid batch and an open request.' };
      }

      const restaurant = prev.restaurants.find((r) => r.id === batch.restaurantId);
      const centre = prev.centres.find((c) => c.id === request.centreId);
      const hub = prev.hubs.find((h) => h.areaId === batch.areaId);
      if (!restaurant || !centre) {
        return { ok: false, error: 'Restaurant or centre metadata missing.' };
      }

      // Admin can override SCORE, NEVER hard safety/diet/allergen/open rules!
      const hardCheck = evaluateHardRules(
        batch,
        request,
        restaurant,
        centre,
        hub,
        refMs,
      );
      if (!hardCheck.allowed) {
        pushToast({
          title: 'Safety Rule Cannot Be Overridden',
          message: hardCheck.reason ?? 'Blocked by hard safety check.',
          tone: 'danger',
        });
        return { ok: false, error: hardCheck.reason };
      }

      const available = batch.confirmedServings - batch.allocatedServings;
      const remainingNeed = request.servingsNeeded - request.servingsAllocated;
      const alloc = Math.min(input.servings, available, remainingNeed);
      if (alloc <= 0) {
        return { ok: false, error: 'No unallocated servings or remaining need left.' };
      }

      const score = computeMatchScore(
        request,
        available,
        remainingNeed,
        hardCheck.currentSafeTimeLeft,
        hardCheck.estimatedDistanceKm,
      );

      const overrideMatch: AllocationMatch = {
        id: `M-OVR-${Date.now().toString().slice(-4)}`,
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
        explanation: `Admin Score Override (${input.reason || 'Priority dispatch'}): ${buildMatchExplanation(batch, centre, alloc, hardCheck, score)}`,
        isAdminOverride: true,
        overrideReason: input.reason || 'Admin priority override',
        createdAt: new Date(refMs).toISOString(),
      };

      setState((curr) => applyMatchesToState(curr, [overrideMatch], refMs));
      pushToast({
        title: 'Admin Override Dispatched',
        message: `${alloc} servings from ${batch.id} matched to ${centre.name} (all hard safety checks passed).`,
        tone: 'success',
      });
      return { ok: true };
    },
    [applyMatchesToState, pushToast],
  );

  const adminManualAllocate = useCallback(
    (input: {
      batchId: string;
      requestId: string;
      servings: number;
      routePreference?: 'auto' | 'direct' | 'via-hub';
      driverId?: string;
      reason?: string;
    }) => {
      const prev = stateRef.current;
      const refMs = Date.now() + prev.simClockOffsetMinutes * 60000;
      const batch = prev.batches.find((b) => b.id === input.batchId);
      const request = prev.requests.find((r) => r.id === input.requestId);
      if (!batch || !request) {
        return { ok: false, error: 'Select both a valid batch and an open shelter request.' };
      }
      const restaurant = prev.restaurants.find((r) => r.id === batch.restaurantId);
      const centre = prev.centres.find((c) => c.id === request.centreId);
      const hub = prev.hubs.find((h) => h.areaId === batch.areaId) ?? prev.hubs[0];
      if (!restaurant || !centre) {
        return { ok: false, error: 'Restaurant or shelter metadata missing.' };
      }

      const hardCheck = evaluateHardRules(
        batch,
        request,
        restaurant,
        centre,
        hub,
        refMs,
      );
      if (!hardCheck.allowed) {
        pushToast({
          title: 'Blocked by Safety Rules',
          message: hardCheck.reason ?? 'Cannot allocate unsafe or incompatible batch.',
          tone: 'danger',
        });
        return { ok: false, error: hardCheck.reason };
      }

      const available = batch.confirmedServings - batch.allocatedServings;
      const remainingNeed = request.servingsNeeded - request.servingsAllocated;
      const alloc = Math.min(Math.max(1, input.servings), available, remainingNeed);
      if (alloc <= 0) {
        return { ok: false, error: 'No unallocated servings or remaining shelter need left.' };
      }

      const isAtHub = batch.stage === 'At hub';
      let chosenRouteMode: 'via-hub' | 'direct' = hardCheck.routeMode;
      let estDistKm = hardCheck.estimatedDistanceKm;
      let estArrivalMin = hardCheck.estimatedArrivalMinutes;
      let projDanger = hardCheck.projectedDangerAtArrival;

      if (isAtHub && hub) {
        const leg2 = estimateRoadTravel(hub.location, centre.location);
        chosenRouteMode = 'via-hub';
        estDistKm = leg2.distanceKm;
        estArrivalMin = leg2.minutes + 6;
        const hubOutMetrics = evaluateBatchSpoilage(batch, refMs, estArrivalMin);
        projDanger = hubOutMetrics.dangerMinutes;
        if (hubOutMetrics.status === 'DO_NOT_SERVE' || projDanger >= 240) {
          return {
            ok: false,
            error: `Safety block: Hub-to-shelter dispatch (${estArrivalMin}m) exceeds 240m danger limit.`,
          };
        }
      } else if (input.routePreference === 'direct') {
        const directTravel = estimateRoadTravel(restaurant.location, centre.location);
        const directArrival = directTravel.minutes + 8;
        const directMetrics = evaluateBatchSpoilage(batch, refMs, directArrival);
        if (directMetrics.status === 'DO_NOT_SERVE' || directMetrics.dangerMinutes >= 240) {
          return {
            ok: false,
            error: `Direct route arrives at ${directMetrics.dangerMinutes} danger min (>= 240m limit).`,
          };
        }
        chosenRouteMode = 'direct';
        estDistKm = directTravel.distanceKm;
        estArrivalMin = directArrival;
        projDanger = directMetrics.dangerMinutes;
      } else if (input.routePreference === 'via-hub' && hub) {
        const leg1 = estimateRoadTravel(restaurant.location, hub.location);
        const leg2 = estimateRoadTravel(hub.location, centre.location);
        const viaHubArrival = leg1.minutes + 12 + leg2.minutes + 6;
        const viaHubMetrics = evaluateBatchSpoilage(batch, refMs, viaHubArrival);
        if (viaHubMetrics.status === 'DO_NOT_SERVE' || viaHubMetrics.dangerMinutes >= 240) {
          return {
            ok: false,
            error: `Via-Hub route arrives at ${viaHubMetrics.dangerMinutes} danger min (>= 240m). Switch to Direct Express.`,
          };
        }
        chosenRouteMode = 'via-hub';
        estDistKm = Number((leg1.distanceKm + leg2.distanceKm).toFixed(2));
        estArrivalMin = viaHubArrival;
        projDanger = viaHubMetrics.dangerMinutes;
      }

      const score = computeMatchScore(
        request,
        available,
        remainingNeed,
        hardCheck.currentSafeTimeLeft,
        estDistKm,
      );

      const newMatch: AllocationMatch = {
        id: `M-ADM-${Date.now().toString().slice(-4)}`,
        batchId: batch.id,
        requestId: request.id,
        restaurantId: batch.restaurantId,
        centreId: centre.id,
        servings: alloc,
        routeMode: chosenRouteMode,
        estimatedDistanceKm: estDistKm,
        estimatedArrivalMinutes: estArrivalMin,
        projectedDangerAtArrival: projDanger,
        score,
        explanation: `Admin Brain Allocation (${isAtHub ? 'Hub Stock Outbound' : chosenRouteMode === 'direct' ? 'Direct Express' : 'Via Hub'}): ${alloc} serv -> ${centre.name}${input.reason ? ` · ${input.reason}` : ''}`,
        isAdminOverride: true,
        overrideReason: input.reason || 'Admin Allocation Brain dispatch',
        createdAt: new Date(refMs).toISOString(),
      };

      const nowMs = Date.now();
      const job = createDeliveryJobForMatch(newMatch, prev, nowMs, [], {
        preferredDriverId: input.driverId,
        isAtHub,
      });
      const dispatchedDriver = job?.driverName ?? 'Partner';

      setState((curr) => {
        const nextBatches = curr.batches.map((b) =>
          b.id === batch.id
            ? {
                ...b,
                allocatedServings: Math.min(b.confirmedServings, b.allocatedServings + alloc),
                stage: b.stage === 'Confirmed' ? ('Matched' as BatchStage) : b.stage,
                history: [
                  ...b.history,
                  {
                    timestamp: new Date(refMs).toISOString(),
                    stage: b.stage === 'Confirmed' ? ('Matched' as BatchStage) : b.stage,
                    actor: 'Admin Allocation Brain',
                    note: `Allocated ${alloc} servings to ${centre.name} (${isAtHub ? 'Hub Stock Leg 2' : chosenRouteMode}).`,
                  },
                ],
              }
            : b,
        );
        const nextRequests = curr.requests.map((r) => {
          if (r.id !== request.id) return r;
          const nextAlloc = Math.min(r.servingsNeeded, r.servingsAllocated + alloc);
          return {
            ...r,
            servingsAllocated: nextAlloc,
            status:
              nextAlloc >= r.servingsNeeded
                ? ('Matched' as const)
                : ('Partially Matched' as const),
          };
        });

        const nextCustody = appendCustodyEvent(curr.custodyEvents ?? [], {
          batchId: batch.id,
          jobId: job?.id,
          timestamp: new Date(refMs).toISOString(),
          actor: 'Admin Allocation Brain',
          role: 'admin',
          action: isAtHub ? 'Hub Stock Allocated to Shelter' : 'Admin Manual Allocation',
          notes: `${alloc} serv -> ${centre.name} via ${dispatchedDriver} (${estDistKm} km, ${estArrivalMin}m).`,
        });

        return {
          ...curr,
          batches: nextBatches,
          requests: nextRequests,
          drivers: job
            ? curr.drivers.map((d) =>
                d.id === job.driverId && d.status === 'Available'
                  ? { ...d, status: 'Alerted' }
                  : d,
              )
            : curr.drivers,
          matches: [newMatch, ...curr.matches],
          deliveries: job ? [job, ...curr.deliveries] : curr.deliveries,
          custodyEvents: nextCustody,
          logs: [
            makeLog(
              'admin',
              'Admin Brain Allocation',
              `Allocated ${alloc} serv (${batch.id}) -> ${centre.name} with ${dispatchedDriver}.`,
              batch.id,
            ),
            ...curr.logs,
          ].slice(0, 120),
        };
      });

      pushToast({
        title: `Allocated ${alloc} Servings`,
        message: `${batch.id} -> ${centre.name} assigned to ${dispatchedDriver}.`,
        tone: 'success',
      });
      return { ok: true };
    },
    [createDeliveryJobForMatch, pushToast],
  );

  const adminRequestKitchenFood = useCallback(
    (input: {
      restaurantId: string;
      servingsRequested: number;
      diet: DietType;
      dishPreference: string;
      dispatchMode: 'direct-to-centre' | 'collect-at-hub';
      targetRequestId?: string;
      note?: string;
      source?: 'admin-manual' | 'admin-ai';
    }) => {
      const snap = stateRef.current;
      const rest = snap.restaurants.find((r) => r.id === input.restaurantId);
      if (!rest) {
        return { ok: false, error: 'Selected kitchen not found.' };
      }
      const targetReq = input.targetRequestId
        ? snap.requests.find((r) => r.id === input.targetRequestId)
        : undefined;
      const refMs = Date.now() + snap.simClockOffsetMinutes * 60000;

      const newKitchenReq: AdminKitchenRequest = {
        id: `KREQ-${Date.now().toString().slice(-4)}-${Math.floor(Math.random() * 90 + 10)}`,
        areaId: rest.areaId,
        restaurantId: rest.id,
        restaurantName: rest.name,
        targetRequestId: targetReq?.id,
        targetCentreName: targetReq?.centreName,
        servingsRequested: Math.max(5, Math.min(500, Math.round(input.servingsRequested))),
        diet: input.diet,
        dishPreference: input.dishPreference.trim() || 'Fresh Rice, Dal & Sabzi',
        dispatchMode: input.dispatchMode,
        note: input.note?.trim() || 'Admin priority meal request',
        status: 'Requested',
        source: input.source ?? 'admin-manual',
        createdAt: new Date(refMs).toISOString(),
      };

      setState((prev) => ({
        ...prev,
        kitchenRequests: [newKitchenReq, ...(prev.kitchenRequests ?? [])],
        logs: [
          makeLog(
            'admin',
            'Direct Kitchen Request Sent',
            `Admin requested ${newKitchenReq.servingsRequested} ${newKitchenReq.diet} servings (${newKitchenReq.dishPreference}) from ${rest.name}${targetReq ? ` for ${targetReq.centreName}` : ''}.`,
          ),
          ...prev.logs,
        ].slice(0, 120),
      }));

      pushToast({
        title: `Request Sent to ${rest.name}`,
        message: `${newKitchenReq.servingsRequested} ${newKitchenReq.diet} servings requested (${newKitchenReq.dispatchMode === 'collect-at-hub' ? 'Collect at Hub' : 'Direct to Shelter'}).`,
        tone: 'success',
      });

      return { ok: true, request: newKitchenReq };
    },
    [pushToast],
  );

  const fulfillAdminKitchenRequest = useCallback(
    (
      kitchenRequestId: string,
      options?: { confirmedServings?: number; dishSummary?: string },
    ) => {
      const snap = stateRef.current;
      const kReq = (snap.kitchenRequests ?? []).find((kr) => kr.id === kitchenRequestId);
      if (!kReq) {
        return { ok: false, error: 'Kitchen request not found.' };
      }
      if (kReq.status === 'Confirmed') {
        return { ok: false, error: 'This kitchen request has already been fulfilled.' };
      }

      const refMs = Date.now() + snap.simClockOffsetMinutes * 60000;
      const servings = Math.max(
        1,
        Math.round(options?.confirmedServings ?? kReq.servingsRequested),
      );
      const dishSummary = options?.dishSummary?.trim() || kReq.dishPreference;
      const category: FoodCategory =
        kReq.diet === 'non-veg'
          ? 'Non-Veg Curry & Rice'
          : 'South Indian Thali (Rice, Dal, Sabzi, Roti)';

      const res = confirmClosingBatch({
        restaurantId: kReq.restaurantId,
        dishSummary,
        dishes: dishSummary.split(',').map((s) => s.trim()).filter(Boolean),
        foodCategory: category,
        diet: kReq.diet,
        allergens: [],
        confirmedServings: servings,
        cookedAt: new Date(refMs - 20 * 60000).toISOString(),
        startTempC: 84,
        roomTempC: 27,
        humidity: 58,
        storageMethod: 'insulated-hotbox',
        pickupWindowStart: '21:15',
        pickupWindowEnd: '22:15',
        dispatchTarget: kReq.dispatchMode === 'collect-at-hub' ? 'hub' : 'auto',
        targetRequestId:kReq.targetRequestId,
      });

      if (!res.ok || !res.batch) {
        return { ok: false, error: res.error ?? 'Failed to confirm requested batch.' };
      }

      const batchId = res.batch.id;
      setState((prev) => ({
        ...prev,
        kitchenRequests: (prev.kitchenRequests ?? []).map((kr) =>
          kr.id === kitchenRequestId
            ? { ...kr, status: 'Confirmed', fulfilledBatchId: batchId }
            : kr,
        ),
        logs: [
          makeLog(
            'restaurant',
            'Kitchen Fulfilled Admin Request',
            `${kReq.restaurantName} confirmed ${servings} servings (${batchId}) for Admin request ${kReq.id}.`,
            batchId,
          ),
          ...prev.logs,
        ].slice(0, 120),
      }));

      return { ok: true, batch: res.batch };
    },
    [confirmClosingBatch],
  );

  const executeAdminBrainPlan = useCallback(
    (input: {
      allocations: ProposedBrainAllocation[];
      kitchenRequests: ProposedKitchenRequest[];
      strategySummary?: string;
    }) => {
      const selectedAllocs = input.allocations.filter((a) => a.selected && a.servings > 0);
      const selectedKReqs = input.kitchenRequests.filter(
        (kr) => kr.selected && kr.servings > 0,
      );

      if (selectedAllocs.length === 0 && selectedKReqs.length === 0) {
        pushToast({
          title: 'Nothing Selected to Execute',
          message: 'Select at least one proposed allocation or kitchen request before confirming.',
          tone: 'warning',
        });
        return { allocationsExecuted: 0, kitchenRequestsSent: 0, skippedReasons: [] };
      }

      const prev = stateRef.current;
      const nowMs = Date.now();
      let allocationsExecuted = 0;
      let kitchenRequestsSent = 0;
      const skippedReasons: string[] = [];

      const refMs = nowMs + prev.simClockOffsetMinutes * 60000;
      const nextBatches = prev.batches.map((b) => ({ ...b }));
      const nextRequests = prev.requests.map((r) => ({ ...r }));
      const nextDrivers = prev.drivers.map((d) => ({ ...d }));
      const newMatches: AllocationMatch[] = [];
      const newJobs: DeliveryJob[] = [];
      const newLogs: ActivityLogEntry[] = [];
      let nextCustody = prev.custodyEvents ?? [];
      const newKitchenRequests: AdminKitchenRequest[] = [];

      selectedAllocs.forEach((prop, idx) => {
        const batch = nextBatches.find((b) => b.id === prop.batchId);
        const req = nextRequests.find((r) => r.id === prop.requestId);
        if (!batch || !req) {
          skippedReasons.push(`${prop.batchId} -> ${prop.requestId}: batch or request missing.`);
          return;
        }
        const rest = prev.restaurants.find((r) => r.id === batch.restaurantId);
        const centre = prev.centres.find((c) => c.id === req.centreId);
        const hub = prev.hubs.find((h) => h.areaId === batch.areaId) ?? prev.hubs[0];
        if (!rest || !centre) { skippedReasons.push('Missing kitchen or shelter for ' + prop.batchId); return; }

        const avail = Math.max(0, batch.confirmedServings - batch.allocatedServings);
        const need = Math.max(0, req.servingsNeeded - req.servingsAllocated);
        const take = Math.min(prop.servings, avail, need);
        if (take <= 0) {
          skippedReasons.push(`${batch.id} -> ${centre.name}: no remaining capacity.`);
          return;
        }

        const hardCheck = evaluateHardRules(batch, req, rest, centre, hub, refMs);
        if (!hardCheck.allowed) {
          skippedReasons.push(`${batch.id} -> ${centre.name}: ${hardCheck.reason}`);
          return;
        }

        const isAtHub = batch.stage === 'At hub';
        let routeMode: 'via-hub' | 'direct' =
          isAtHub ? 'via-hub' : prop.routeMode === 'via-hub' && hub ? 'via-hub' : 'direct';
        let estDistKm = hardCheck.estimatedDistanceKm;
        let estArrivalMin = hardCheck.estimatedArrivalMinutes;
        let projDanger = hardCheck.projectedDangerAtArrival;

        if (isAtHub && hub) {
          const leg2 = estimateRoadTravel(hub.location, centre.location);
          estDistKm = leg2.distanceKm;
          estArrivalMin = leg2.minutes + 6;
          const outMetrics = evaluateBatchSpoilage(batch, refMs, estArrivalMin);
          projDanger = outMetrics.dangerMinutes;
          if (outMetrics.status === 'DO_NOT_SERVE' || projDanger >= 240) {
            skippedReasons.push(`${batch.id} -> ${centre.name}: Hub outbound arrival unsafe.`);
            return;
          }
        } else if (routeMode === 'via-hub' && hub) {
          const leg1 = estimateRoadTravel(rest.location, hub.location);
          const leg2 = estimateRoadTravel(hub.location, centre.location);
          estDistKm = Number((leg1.distanceKm + leg2.distanceKm).toFixed(2));
          estArrivalMin = leg1.minutes + 12 + leg2.minutes + 6;
          const viaMetrics = evaluateBatchSpoilage(batch, refMs, estArrivalMin);
          if (viaMetrics.status === 'DO_NOT_SERVE' || viaMetrics.dangerMinutes >= 240) {
            const dTravel = estimateRoadTravel(rest.location, centre.location);
            const dMin = dTravel.minutes + 8;
            const dMetrics = evaluateBatchSpoilage(batch, refMs, dMin);
            if (dMetrics.status === 'DO_NOT_SERVE' || dMetrics.dangerMinutes >= 240) {
              skippedReasons.push(`${batch.id} -> ${centre.name}: both routes exceed 240m.`);
              return;
            }
            routeMode = 'direct';
            estDistKm = dTravel.distanceKm;
            estArrivalMin = dMin;
            projDanger = dMetrics.dangerMinutes;
          } else {
            projDanger = viaMetrics.dangerMinutes;
          }
        } else {
          const dTravel = estimateRoadTravel(rest.location, centre.location);
          estDistKm = dTravel.distanceKm;
          estArrivalMin = dTravel.minutes + 8;
          const dMetrics = evaluateBatchSpoilage(batch, refMs, estArrivalMin);
          if (dMetrics.status === 'DO_NOT_SERVE' || dMetrics.dangerMinutes >= 240) {
            skippedReasons.push(`${batch.id} -> ${centre.name}: Direct route exceeds 240m.`);
            return;
          }
          projDanger = dMetrics.dangerMinutes;
        }

        if (!nextDrivers.length) { skippedReasons.push(batch.id + ': no delivery partners available.'); return; }
        if (estArrivalMin > req.neededByMinutes || req.status === 'Delivered') { skippedReasons.push(batch.id + ': request closed or arrival window exceeded.'); return; }
        batch.allocatedServings += take;
        if (batch.stage === 'Confirmed') {
          batch.stage = 'Matched';
        }
        batch.history = [
          ...batch.history,
          {
            timestamp: new Date(refMs).toISOString(),
            stage: batch.stage,
            actor: 'AI Brain · Admin Confirmed',
            note: `${take} serv allocated -> ${centre.name} (${isAtHub ? 'Hub Outbound' : routeMode}) · ${prop.reason}`,
          },
        ];

        req.servingsAllocated = Math.min(req.servingsNeeded, req.servingsAllocated + take);
        req.status =
          req.servingsAllocated >= req.servingsNeeded ? 'Matched' : 'Partially Matched';

        const score = computeMatchScore(
          req,
          avail,
          need,
          hardCheck.currentSafeTimeLeft,
          estDistKm,
        );

        const match: AllocationMatch = {
          id: `M-AI-${nowMs.toString().slice(-4)}-${idx + 1}`,
          batchId: batch.id,
          requestId: req.id,
          restaurantId: batch.restaurantId,
          centreId: centre.id,
          servings: take,
          routeMode,
          estimatedDistanceKm: estDistKm,
          estimatedArrivalMinutes: estArrivalMin,
          projectedDangerAtArrival: projDanger,
          score,
          explanation: `AI Brain (Admin Confirmed): ${prop.reason}`,
          isAdminOverride: true,
          overrideReason: prop.reason,
          createdAt: new Date(refMs).toISOString(),
        };
        newMatches.push(match);

        const job = createDeliveryJobForMatch(
          match,
          { ...prev, drivers: nextDrivers },
          nowMs + idx,
          [],
          { preferredDriverId: prop.driverId, isAtHub },
        );
        if (job) {
          newJobs.push(job);
          const drv = nextDrivers.find((d) => d.id === job.driverId);
          if (drv && drv.status === 'Available') drv.status = 'Alerted';
        }

        nextCustody = appendCustodyEvent(nextCustody, {
          batchId: batch.id,
          jobId: job?.id,
          timestamp: new Date(refMs).toISOString(),
          actor: 'Admin Confirmed AI Brain Plan',
          role: 'admin',
          action: isAtHub ? 'AI Brain Hub Stock Dispatch Confirmed' : 'AI Brain Allocation Confirmed',
          notes: `${take} serv -> ${centre.name}${job ? ` via ${job.driverName}` : ''} (${estDistKm} km, ${estArrivalMin}m).`,
        });

        newLogs.push(
          makeLog(
            'admin',
            'AI Brain Allocation Executed',
            `${take} serv (${batch.id}) -> ${centre.name}${job ? ` with ${job.driverName}` : ''}: ${prop.reason}`,
            batch.id,
          ),
        );
        allocationsExecuted += 1;
      });

      selectedKReqs.forEach((kr, idx) => {
        const rest = prev.restaurants.find((r) => r.id === kr.restaurantId);
        if (!rest) { skippedReasons.push(kr.restaurantId + ': kitchen missing.'); return; }
        const targetReq = kr.targetRequestId
          ? prev.requests.find((r) => r.id === kr.targetRequestId)
          : undefined;
        const createdKr: AdminKitchenRequest = {
          id: `KREQ-AI-${nowMs.toString().slice(-4)}-${idx + 1}`,
          areaId: rest.areaId,
          restaurantId: rest.id,
          restaurantName: rest.name,
          targetRequestId: targetReq?.id,
          targetCentreName: kr.targetCentreName || targetReq?.centreName,
          servingsRequested: Math.max(5, Math.min(500, Math.round(kr.servings))),
          diet: kr.diet,
          dishPreference: kr.dishPreference || 'Fresh Rice, Sambar & Sabzi',
          dispatchMode: kr.dispatchMode,
          note: kr.reason,
          status: 'Requested',
          source: 'admin-ai',
          createdAt: new Date(refMs).toISOString(),
        };
        newKitchenRequests.push(createdKr);
        newLogs.push(
          makeLog(
            'admin',
            'AI Brain Kitchen Request Confirmed',
            `Admin confirmed AI request to ${rest.name} for ${createdKr.servingsRequested} ${createdKr.diet} servings (${createdKr.dishPreference}).`,
          ),
        );
        kitchenRequestsSent += 1;
      });

      if (input.strategySummary && (allocationsExecuted > 0 || kitchenRequestsSent > 0)) {
        newLogs.unshift(
          makeLog(
            'admin',
            'AI Brain Plan Executed by Admin',
            `${allocationsExecuted} allocation(s) & ${kitchenRequestsSent} kitchen request(s) confirmed. ${input.strategySummary}`,
          ),
        );
      }

      if (allocationsExecuted > 0 || kitchenRequestsSent > 0) {
        const next = {
          ...prev,
          batches: nextBatches,
          requests: nextRequests,
          drivers: nextDrivers,
          matches: [...newMatches, ...prev.matches],
          deliveries: [...newJobs, ...prev.deliveries],
          kitchenRequests: [...newKitchenRequests, ...(prev.kitchenRequests ?? [])],
          custodyEvents: nextCustody,
          logs: [...newLogs, ...prev.logs].slice(0, 120),
        };
        setState(next);

        pushToast({
          title: 'Admin Plan Confirmed & Executed',
          message: `Dispatched ${allocationsExecuted} allocation(s) and sent ${kitchenRequestsSent} kitchen request(s).`,
          tone: 'success',
        });
      }

      return { allocationsExecuted, kitchenRequestsSent, skippedReasons };
    },
    [createDeliveryJobForMatch, pushToast],
  );

  const commitRoutePlan = useCallback(
    (plan: RoutePlanResult, singleRouteId?: string) => {
      const targetRoutes = singleRouteId
        ? plan.routes.filter((r) => r.id === singleRouteId)
        : plan.routes;

      if (targetRoutes.length === 0) {
        pushToast({
          title: 'No Routes to Dispatch',
          message: 'Run solver with available stock and open shelter requests.',
          tone: 'info',
        });
        return { routesDispatched: 0, matchesCreated: 0 };
      }

      const nowMs = Date.now();
      let routesDispatched = 0;
      let matchesCreated = 0;

      const prev = stateRef.current;
      const applyPlan = (): AnnaSevaState => {
        const refMs = nowMs + prev.simClockOffsetMinutes * 60000;
        const nextBatches = prev.batches.map((b) => ({ ...b }));
        const nextRequests = prev.requests.map((r) => ({ ...r }));
        const nextDrivers = prev.drivers.map((d) => ({ ...d }));
        let nextDeliveries = prev.deliveries.map((j) => ({ ...j }));
        let nextMatches = [...prev.matches];
        const newMatches: AllocationMatch[] = [];
        const newJobs: DeliveryJob[] = [];
        const newLogs: ActivityLogEntry[] = [];
        let nextCustody = prev.custodyEvents ?? [];

        // If VRP re-optimized queued Matched batches before pickup, cancel superseded awaiting jobs & refund counts
        const batchIdsInTarget = new Set<string>();
        targetRoutes.forEach((r) => {
          (r.batchIds ?? [r.batchId]).forEach((bid) => batchIdsInTarget.add(bid));
        });
        const supersededSet = new Set(
          (plan.supersededBatchIds ?? []).filter((bid) => batchIdsInTarget.has(bid)),
        );

        if (supersededSet.size > 0) {
          for (const bid of supersededSet) {
            const b = nextBatches.find(x => x.id === bid);
            const queued = nextDeliveries.filter(j => j.batchId === bid && j.status !== 'Cancelled');
            if (!b || !canReoptimizeMatchedBatch(bid, nextDeliveries) || queued.reduce((n,j)=>n+j.servings,0) !== b.allocatedServings ||
                plan.routes.some(r => !targetRoutes.includes(r) && r.allocations.some(a=>a.batchId===bid))) return prev;
          }
          const canceledJobIds = new Set<string>();
          nextDeliveries = nextDeliveries.map((job) => {
            const touchesSuperseded =
              supersededSet.has(job.batchId) ||
              job.stops.some((s) => supersededSet.has(s.batchId));
            if (
              touchesSuperseded &&
              (job.status === 'Awaiting Driver' || job.status === 'At Hub')
            ) {
              canceledJobIds.add(job.id);
              const stopRefunds = job.stops.filter(
                (s) => s.kind === 'dropoff-centre' && s.requestId,
              );
              if (stopRefunds.length > 0) {
                for (const stop of stopRefunds) {
                  const req = nextRequests.find((r) => r.id === stop.requestId);
                  if (req) {
                    req.servingsAllocated = Math.max(
                      req.servingsReceived,
                      req.servingsAllocated - (stop.servings ?? job.servings),
                    );
                    req.status = req.servingsAllocated >= req.servingsNeeded ? 'Matched' : req.servingsAllocated > 0 ? 'Partially Matched' : 'Open';
                  }
                }
              } else if (job.requestId) {
                const req = nextRequests.find((r) => r.id === job.requestId);
                if (req) {
                  req.servingsAllocated = Math.max(
                    req.servingsReceived,
                    req.servingsAllocated - job.servings,
                  );
                  req.status = req.servingsAllocated >= req.servingsNeeded ? 'Matched' : req.servingsAllocated > 0 ? 'Partially Matched' : 'Open';
                }
              }
              return {
                ...job,
                status: 'Cancelled' as const,
                cancelReason: 'Superseded by VRP Multi-Stop Route',
              };
            }
            return job;
          });

          for (const bid of supersededSet) {
            const b = nextBatches.find((item) => item.id === bid);
            if (b) {
              b.allocatedServings = 0;
              if (b.stage === 'Matched') {
                b.stage = 'Confirmed';
              }
            }
          }

          if (canceledJobIds.size > 0) {
            nextMatches = nextMatches.filter((m) => !supersededSet.has(m.batchId));
          }
        }

        // Validate the complete selected plan before committing. Never cancel old jobs on a failed dispatch.
        for (const route of targetRoutes) {
          if (!nextDrivers.some(d => d.id === route.driverId)) return prev;
          for (const alloc of route.allocations) {
            const batch = nextBatches.find(b => b.id === alloc.batchId);
            const req = nextRequests.find(r => r.id === alloc.requestId);
            const rest = batch && prev.restaurants.find(r => r.id === batch.restaurantId);
            const centre = req && prev.centres.find(c => c.id === req.centreId);
            if (!batch || !req || !rest || !centre || req.status === 'Delivered') return prev;
            const hard = evaluateHardRules(batch, req, rest, centre, prev.hubs.find(h => h.areaId === batch.areaId), refMs);
            const arrival = evaluateBatchSpoilage(batch, refMs, alloc.estimatedArrivalMinutes);
            if (!hard.allowed || arrival.status === 'DO_NOT_SERVE' || arrival.dangerMinutes >= 240 || alloc.estimatedArrivalMinutes > req.neededByMinutes) return prev;
          }
        }
        targetRoutes.forEach((route, rIdx) => {
          const validAllocs: AllocationMatch[] = [];
          for (const alloc of route.allocations) {
            const batch = nextBatches.find((b) => b.id === alloc.batchId);
            const req = nextRequests.find((r) => r.id === alloc.requestId);
            if (!batch || !req) continue;
            const bLeft = Math.max(0, batch.confirmedServings - batch.allocatedServings);
            const rLeft = Math.max(0, req.servingsNeeded - req.servingsAllocated);
            const take = Math.min(alloc.servings, bLeft, rLeft);
            if (take <= 0) continue;

            batch.allocatedServings += take;
            req.servingsAllocated += take;
            req.status =
              req.servingsAllocated >= req.servingsNeeded ? 'Matched' : 'Partially Matched';

            validAllocs.push({
              ...alloc,
              servings: take,
            });
          }

          if (validAllocs.length === 0) return;

          const involvedBatches = Array.from(new Set(validAllocs.map((a) => a.batchId)));
          involvedBatches.forEach((bid) => {
            const b = nextBatches.find((item) => item.id === bid);
            if (b && b.stage === 'Confirmed') {
              b.stage = 'Matched';
            }
          });

          const totalRouteServings = validAllocs.reduce((s, a) => s + a.servings, 0);
          const dropStops = route.stops.filter((s) =>
            s.kind === 'dropoff-centre'
              ? validAllocs.some((a) => a.requestId === s.requestId)
              : true,
          );
          const centreStopNames = dropStops
            .filter((s) => s.kind === 'dropoff-centre')
            .map((s) => s.label.replace(/^Drop · /, ''));

          const jobId = `JOB-VRP-${nowMs}-${rIdx + 1}`;
          const jobStops: DeliveryStop[] = dropStops.map((s, sIdx) => ({
            id: `STOP-${jobId}-${sIdx + 1}`,
            kind: s.kind,
            label: s.label,
            location: s.location,
            batchId: s.batchId ?? route.batchId,
            targetId: s.targetId,
            requestId: s.requestId,
            servings: s.servings,
            completed: false,
            qrScanned: false,
          }));

          const job: DeliveryJob = {
            id: jobId,
            matchId: validAllocs[0].id,
            batchId: route.batchId,
            requestId: validAllocs[0].requestId,
            restaurantId: route.restaurantId,
            restaurantName: route.restaurantName,
            centreId: validAllocs[0].centreId,
            centreName:
              centreStopNames.length > 1
                ? `${centreStopNames[0]} (+${centreStopNames.length - 1} more)`
                : centreStopNames[0] ?? 'Shelter',
            servings: totalRouteServings,
            routeMode: route.routeMode,
            leg: route.isHubOrigin ? 2 : 1,
            driverId: route.driverId,
            driverName: route.driverName,
            driverPartnerType: route.driverPartnerType,
            declinedDriverIds: [],
            status: 'Awaiting Driver',
            alertedAtMs: nowMs,
            responseDeadlineMs: nowMs + 180000,
            estimatedDistanceKm: route.optimizedDistanceKm,
            estimatedMinutes: route.estimatedTotalMinutes,
            progress: 0,
            stops: jobStops,
          };

          newJobs.push(job);
          newMatches.push(...validAllocs);
          routesDispatched += 1;
          matchesCreated += validAllocs.length;

          const drv = nextDrivers.find((d) => d.id === route.driverId);
          if (drv && drv.status === 'Available') drv.status = 'Alerted';

          for (const bid of involvedBatches) {
          const primaryBatch = nextBatches.find((b) => b.id === bid);
          if (primaryBatch) {
            primaryBatch.history = [
              ...primaryBatch.history,
              {
                timestamp: new Date(refMs).toISOString(),
                stage: primaryBatch.stage,
                actor: 'VRP Route Planner',
                note: `Multi-stop route ${jobId} (${centreStopNames.join(' -> ')} · ${route.optimizedDistanceKm} km, saved ${route.distanceSavedKm} km).`,
              },
            ];
          }

          nextCustody = appendCustodyEvent(nextCustody, {
            batchId: bid,
            jobId,
            timestamp: new Date(refMs).toISOString(),
            actor: 'VRP Route Planner',
            role: 'admin',
            action: 'Multi-Stop Route Dispatched',
            notes: `${totalRouteServings} servings across ${involvedBatches.length} batch(es) -> ${centreStopNames.join(' -> ')} (${route.optimizedDistanceKm} km).`,
          });

          }
          newLogs.push(
            makeLog(
              'admin',
              'Multi-Stop Shelter Route Dispatched',
              `${route.driverName} (${route.driverVehicle}) assigned ${involvedBatches.join(' + ')} (${totalRouteServings} serv) -> ${centreStopNames.join(' -> ')} · ${route.optimizedDistanceKm} km (saved ${route.distanceSavedKm} km).`,
              route.batchId,
            ),
          );
        });

        if (newJobs.length !== targetRoutes.length || matchesCreated !== targetRoutes.reduce((n,r) => n+r.allocations.length, 0) || newMatches.reduce((n,m)=>n+m.servings,0) !== targetRoutes.reduce((n,r)=>n+r.totalServings,0)) return prev;

        return {
          ...prev,
          custodyEvents: nextCustody,
          batches: nextBatches,
          requests: nextRequests,
          drivers: nextDrivers,
          matches: [...newMatches, ...nextMatches],
          deliveries: [...newJobs, ...nextDeliveries],
          logs: [...newLogs, ...prev.logs].slice(0, 120),
        };
      };
      const next = applyPlan();
      if (next === prev) {
        pushToast({title: 'Dispatch not applied', message: 'Stock, route safety or demand changed. Review the current plan and retry.', tone: 'warning'});
        return { routesDispatched: 0, matchesCreated: 0 };
      }
      setState(next);

      if (routesDispatched > 0) {
        pushToast({
          title: `${routesDispatched} Multi-Stop Route${routesDispatched > 1 ? 's' : ''} Dispatched`,
          message: `${matchesCreated} shelter allocation${matchesCreated > 1 ? 's' : ''} sent to nearest drivers & plotted on map.`,
          tone: 'success',
        });
      }

      return { routesDispatched, matchesCreated };
    },
    [pushToast],
  );

  const driverAcceptJob = useCallback(
    (jobId: string) => {
      const refMs = Date.now() + stateRef.current.simClockOffsetMinutes * 60000;
      setState((prev) => {
        const job = prev.deliveries.find((j) => j.id === jobId);
        if (!job) return prev;
        const nextCustody = appendCustodyEvent(prev.custodyEvents ?? [], {
          batchId: job.batchId,
          jobId: job.id,
          timestamp: new Date(refMs).toISOString(),
          actor: job.driverName,
          role: 'driver',
          action: 'Pickup Alert Accepted',
          notes: `${job.driverName} accepted dispatch for ${job.servings} servings (${job.routeMode}).`,
        });
        return {
          ...prev,
          custodyEvents: nextCustody,
          drivers: prev.drivers.map((d) =>
            d.id === job.driverId ? { ...d, status: 'On Delivery' } : d,
          ),
          deliveries: prev.deliveries.map((j) =>
            j.id === jobId
              ? {
                  ...j,
                  status: 'Accepted',
                  startedAt: new Date(refMs).toISOString(),
                  progress: 0.15,
                }
              : j,
          ),
          logs: [
            makeLog(
              'driver',
              'Pickup Accepted',
              `${job.driverName} accepted job ${job.id} (${job.servings} servings, ${job.routeMode}).`,
              job.batchId,
            ),
            ...prev.logs,
          ],
        };
      });
      pushToast({
        title: 'Job Accepted',
        message: 'En route to pickup stop. Scan QR code on arrival.',
        tone: 'success',
      });
    },
    [pushToast],
  );

  const driverDeclineJob = useCallback(
    (jobId: string, reason = 'Driver declined') => {
      const nowMs = Date.now();
      setState((prev) => {
        const job = prev.deliveries.find((j) => j.id === jobId);
        if (!job) return prev;
        const declined = [...job.declinedDriverIds, job.driverId];
        const nextDrv =
          prev.drivers.find((d) => !declined.includes(d.id) && d.status === 'Available') ??
          prev.drivers.find((d) => !declined.includes(d.id)) ??
          prev.drivers[0];

        const nextCustody = appendCustodyEvent(prev.custodyEvents ?? [], {
          batchId: job.batchId,
          jobId: job.id,
          timestamp: new Date(nowMs).toISOString(),
          actor: job.driverName,
          role: 'driver',
          action: 'Job Reassigned',
          notes: `${reason}. Reassigned to ${nextDrv?.name ?? 'driver pool'}.`,
        });

        return {
          ...prev,
          custodyEvents: nextCustody,
          drivers: prev.drivers.map((d) => {
            if (d.id === job.driverId) return { ...d, status: 'Available' };
            if (nextDrv && d.id === nextDrv.id) return { ...d, status: 'Alerted' };
            return d;
          }),
          deliveries: prev.deliveries.map((j) =>
            j.id === jobId && nextDrv
              ? {
                  ...j,
                  driverId: nextDrv.id,
                  driverName: nextDrv.name,
                  driverPartnerType: nextDrv.partnerType,
                  declinedDriverIds: declined,
                  alertedAtMs: nowMs,
                  responseDeadlineMs: nowMs + 180000,
                }
              : j,
          ),
          logs: [
            makeLog(
              'driver',
              'Job Reassigned',
              `${reason}. Job ${job.id} reassigned from ${job.driverName} to ${nextDrv?.name ?? 'pool'}.`,
              job.batchId,
            ),
            ...prev.logs,
          ],
        };
      });
      pushToast({
        title: 'Reassigned to Next Driver',
        message: `${reason}. Alert sent to next available driver.`,
        tone: 'warning',
      });
    },
    [pushToast],
  );

  const simulateDriverTimeout = useCallback(
    (jobId: string) => {
      driverDeclineJob(jobId, 'No response in 3 minutes (timeout)');
    },
    [driverDeclineJob],
  );

  const driverScanQrAndAdvance = useCallback(
    (
      jobId: string,
      scannedBatchId: string,
      evidence?: { measuredTempC?: number; handoffNotes?: string; photoDataUrl?: string },
    ) => {
      const prev = stateRef.current;
      const refMs = Date.now() + prev.simClockOffsetMinutes * 60000;
      const job = prev.deliveries.find((j) => j.id === jobId);
      if (!job) return { ok: false, error: 'Delivery job not found.' };
      if (job.status === 'Awaiting Driver' || job.status === 'At Hub' || job.status === 'Cancelled') return { ok: false, error: 'Accept the dispatch or complete the hub safety recheck first.' };

      const activeStopIdx = job.stops.findIndex(s => !s.completed);
      if (activeStopIdx === -1) return { ok: false, error: 'All stops already completed.' };
      const stop = job.stops[activeStopIdx];
      const batch = prev.batches.find((b) => b.id === stop.batchId);
      if (!batch) return { ok: false, error: 'Batch not found.' };

      // Safety guard: never allow expired food to be picked up or delivered!
      const spoilage = evaluateBatchSpoilage(batch, refMs);
      if (batch.stage === 'Expired' || spoilage.status === 'DO_NOT_SERVE') {
        return {
          ok: false,
          error: `Safety Block: Batch ${batch.id} is DO NOT SERVE / Expired and cannot be transported.`,
        };
      }

      const qrVerification = verifySignedBillQr(
        scannedBatchId,
        prev.batches,
        prev.custodyEvents ?? [],
        refMs,
      );

      if (qrVerification.format === 'signed-bill-qr' && !qrVerification.hmacValid) {
        return {
          ok: false,
          error: 'Cryptographic QR signature invalid (tampered or forged Bill QR rejected).',
        };
      }

      if (!qrVerification.batchId) {
        return {
          ok: false,
          error: qrVerification.summaryReason || 'Unrecognized QR token or batch ID.',
        };
      }

      if (qrVerification.batchId.toUpperCase() !== stop.batchId.toUpperCase()) {
        return {
          ok: false,
          error: `QR mismatch: scanned "${qrVerification.batchId}", expected "${stop.batchId}".`,
        };
      }

      const signedPrefix =
        qrVerification.format === 'signed-bill-qr' && qrVerification.payload
          ? `Signed Bill QR (${qrVerification.payload.billNo} · HMAC ok) `
          : '';


      setState((curr) => {
        const updatedStops = job.stops.map((s, idx) =>
          idx === activeStopIdx
            ? {
                ...s,
                completed: true,
                qrScanned: true,
                completedAt: new Date(refMs).toISOString(),
              }
            : s,
        );

        let nextJobStatus = job.status;
        let nextBatchStage: BatchStage = batch.stage;
        let nextLeg = job.leg;
        let nextProgress = job.progress;
        let deliveredAt = job.deliveredAt;
        let actualDurationMinutes = job.actualDurationMinutes;

        if (stop.kind === 'pickup-restaurant') {
          nextJobStatus = job.routeMode === 'direct' ? 'Out for Delivery' : 'Picked Up';
          nextBatchStage = job.routeMode === 'direct' ? 'Out for delivery' : 'Picked up';
          nextProgress = 0.45;
        } else if (stop.kind === 'pickup-hub') {
          nextJobStatus = 'Out for Delivery';
          nextBatchStage = 'Out for delivery';
          nextProgress = 0.65;
        } else if (stop.kind === 'dropoff-hub') {
          const hasCentreStop = updatedStops.some((s) => s.kind === 'dropoff-centre');
          nextBatchStage = 'At hub';
          if (hasCentreStop) {
            nextJobStatus = 'At Hub';
            nextLeg = 2;
            nextProgress = 0.6;
          } else {
            nextJobStatus = 'Delivered';
            nextProgress = 1;
            deliveredAt = new Date(refMs).toISOString();
            const startMs = job.startedAt ? new Date(job.startedAt).getTime() : refMs - 14 * 60000;
            actualDurationMinutes = Math.max(6, Math.round((refMs - startMs) / 60000));
          }
        } else if (stop.kind === 'dropoff-centre') {
          const anyPendingDrops = updatedStops.some(
            (s) => s.kind === 'dropoff-centre' && !s.completed,
          );
          if (anyPendingDrops) {
            nextJobStatus = 'Out for Delivery';
            nextBatchStage = 'Out for delivery';
            const completedCount = updatedStops.filter((s) => s.completed).length;
            nextProgress = Math.min(
              0.92,
              Number((completedCount / Math.max(1, updatedStops.length)).toFixed(2)),
            );
          } else {
            nextJobStatus = 'Delivered';
            nextBatchStage = 'Delivered';
            nextProgress = 1;
            deliveredAt = new Date(refMs).toISOString();
            const startMs = job.startedAt ? new Date(job.startedAt).getTime() : refMs - 22 * 60000;
            actualDurationMinutes = Math.max(8, Math.round((refMs - startMs) / 60000));
          }
          const pendingForBatch = updatedStops.some(s => s.kind === 'dropoff-centre' && s.batchId === stop.batchId && !s.completed);
          nextBatchStage = pendingForBatch ? 'Out for delivery' : 'Delivered';
        }

        const tempNote =
          typeof evidence?.measuredTempC === 'number'
            ? ` · Measured ${evidence.measuredTempC}°C`
            : '';
        const extraNote = evidence?.handoffNotes ? ` · ${evidence.handoffNotes}` : '';
        const nextCustody = appendCustodyEvent(curr.custodyEvents ?? [], {
          batchId: stop.batchId,
          jobId: job.id,
          timestamp: new Date(refMs).toISOString(),
          actor: job.driverName,
          role: 'driver',
          action: stop.kind === 'dropoff-centre' ? 'Drop-Off QR Handover' : 'Pickup / Stop QR Verified',
          notes: `${signedPrefix}QR ${stop.batchId} verified at ${stop.label}${tempNote}${extraNote}`,
          tempC: evidence?.measuredTempC,
          photoDataUrl: evidence?.photoDataUrl,
        });

        return {
          ...curr,
          custodyEvents: nextCustody,
          drivers: curr.drivers.map((d) =>
            d.id === job.driverId
              ? {
                  ...d,
                  location: stop.location,
                  locationUpdatedAtMs: Date.now(),
                  status:
                    nextJobStatus === 'Delivered' || nextJobStatus === 'At Hub'
                      ? 'Available'
                      : 'On Delivery',
                  completedDeliveries:
                    nextJobStatus === 'Delivered'
                      ? d.completedDeliveries + 1
                      : d.completedDeliveries,
                }
              : d,
          ),
          deliveries: curr.deliveries.map((j) =>
            j.id === jobId
              ? {
                  ...j,
                  status: nextJobStatus,
                  leg: nextLeg,
                  progress: nextProgress,
                  stops: updatedStops,
                  deliveredAt,
                  actualDurationMinutes,
                }
              : j,
          ),
          batches: curr.batches.map((b) =>
            b.id === stop.batchId
              ? {
                  ...b,
                  stage: nextBatchStage,
                  history: [
                    ...b.history,
                    {
                      timestamp: new Date(refMs).toISOString(),
                      stage: nextBatchStage,
                      actor: job.driverName,
                      note: `QR ${stop.batchId} verified at ${stop.label}.${tempNote}${extraNote}`,
                    },
                  ],
                }
              : b,
          ),
          requests: curr.requests.map((r) => {
            if (stop.kind !== 'dropoff-centre') return r;
            const matchesStopReq = stop.requestId
              ? r.id === stop.requestId
              : r.id === job.requestId || r.centreId === stop.targetId;
            if (!matchesStopReq || r.status === 'Delivered') return r;
            const stopServings = stop.servings ?? job.servings;
            return {
              ...r,
              servingsReceived: Math.min(r.servingsNeeded, r.servingsReceived + stopServings),
              status: r.servingsReceived + stopServings >= r.servingsNeeded ? 'Delivered' : r.servingsAllocated >= r.servingsNeeded ? 'Matched' : 'Partially Matched',
            };
          }),
          logs: [
            makeLog(
              'driver',
              stop.kind === 'dropoff-centre' ? 'Delivery Completed' : 'Stop Verified (QR)',
              `${job.driverName} verified QR ${stop.batchId} at ${stop.label} -> ${nextBatchStage}.${tempNote}`,
              stop.batchId,
            ),
            ...curr.logs,
          ],
        };
      });

      pushToast({
        title: `QR Verified · ${stop.batchId}`,
        message: `${stop.label} completed.`,
        tone: 'success',
      });
      return { ok: true };
    },
    [pushToast],
  );

  const hubReceiveBatch = useCallback(
    (batchId: string) => {
      const refMs = Date.now() + stateRef.current.simClockOffsetMinutes * 60000;
      let batchTitle = batchId;

      setState((prev) => {
        const batch = prev.batches.find((b) => b.id === batchId);
        if (!batch || batch.stage === 'At hub' || batch.stage === 'Expired' || batch.stage === 'Delivered') {
          return prev;
        }
        const hub = prev.hubs.find((h) => h.areaId === batch.areaId) ?? prev.hubs[0];
        batchTitle = `${batch.id} (${batch.restaurantName})`;

        const freedDriverIds = new Set<string>();
        const nextDeliveries = prev.deliveries.map((job) => {
          if (job.batchId !== batchId || job.status === 'Cancelled' || job.status === 'Delivered') {
            return job;
          }
          const hasCentreStop = job.stops.some((s) => s.kind === 'dropoff-centre');
          const updatedStops = job.stops.map((s) =>
            s.kind === 'pickup-restaurant' || s.kind === 'dropoff-hub'
              ? {
                  ...s,
                  completed: true,
                  qrScanned: true,
                  completedAt: s.completedAt ?? new Date(refMs).toISOString(),
                }
              : s,
          );

          if (!hasCentreStop) {
            freedDriverIds.add(job.driverId);
            return {
              ...job,
              status: 'Delivered' as const,
              progress: 1,
              deliveredAt: new Date(refMs).toISOString(),
              stops: updatedStops,
            };
          }

          freedDriverIds.add(job.driverId);
          return {
            ...job,
            status: 'At Hub' as const,
            leg: 2 as const,
            progress: 0.6,
            stops: updatedStops,
          };
        });

        const nextCustody = appendCustodyEvent(prev.custodyEvents ?? [], {
          batchId: batch.id,
          timestamp: new Date(refMs).toISOString(),
          actor: hub?.name ?? 'Zone Hub',
          role: 'hub',
          action: 'Batch Checked In at Hub',
          notes: `Logged intake at ${hub?.name ?? 'Zone Hub'} — queued for safety recheck.`,
        });

        return {
          ...prev,
          custodyEvents: nextCustody,
          batches: prev.batches.map((b) =>
            b.id === batchId
              ? {
                  ...b,
                  stage: 'At hub',
                  history: [
                    ...b.history,
                    {
                      timestamp: new Date(refMs).toISOString(),
                      stage: 'At hub',
                      actor: hub?.name ?? 'Zone Hub',
                      note: `Logged intake at ${hub?.name ?? 'Zone Hub'} — queued for safety recheck.`,
                    },
                  ],
                }
              : b,
          ),
          deliveries: nextDeliveries,
          drivers: prev.drivers.map((d) =>
            freedDriverIds.has(d.id)
              ? {
                  ...d,
                  location: hub?.location ?? d.location,
                  status: 'Available',
                }
              : d,
          ),
          logs: [
            makeLog(
              'hub',
              'Batch Received at Hub',
              `${batch.id} (${batch.confirmedServings} servings from ${batch.restaurantName}) checked into ${hub?.name ?? 'Zone Hub'}.`,
              batch.id,
            ),
            ...prev.logs,
          ],
        };
      });

      pushToast({
        title: `Checked In at Hub · ${batchId}`,
        message: `${batchTitle} is now in the At-Hub Safety Recheck queue.`,
        tone: 'success',
      });
    },
    [pushToast],
  );

  const hubReviewBatch = useCallback(
    (input: {
      batchId: string;
      measuredTempC: number;
      visualOk: boolean;
      packagingOk: boolean;
      decision: 'accepted' | 'rejected';
      notes: string;
      verifiedServings?: number;
      reheatedAtHub?: boolean;
    }) => {
      const refMs = Date.now() + stateRef.current.simClockOffsetMinutes * 60000;
      const snap = stateRef.current;
      const hasMatchedCentreJob = snap.deliveries.some(
        (j) =>
          j.batchId === input.batchId &&
          j.status === 'At Hub' &&
          j.stops.some((s) => s.kind === 'dropoff-centre'),
      );

      setState((prev) => {
        const batch = prev.batches.find((b) => b.id === input.batchId);
        if (!batch) return prev;
        const hub = prev.hubs.find((h) => h.areaId === batch.areaId) ?? prev.hubs[0];
        const spoilage = evaluateBatchSpoilage(batch, refMs);
        const forceReject =
          input.decision === 'rejected' ||
          spoilage.status === 'DO_NOT_SERVE' ||
          !input.visualOk ||
          !input.packagingOk;

        const cleanServings =
          typeof input.verifiedServings === 'number' && Number.isFinite(input.verifiedServings)
            ? Math.max(1, Math.min(batch.confirmedServings || batch.expectedServings, Math.round(input.verifiedServings)))
            : batch.confirmedServings;

        const elapsedMin = Math.max(
          1,
          Math.round((refMs - new Date(batch.cookedAt).getTime()) / 60000),
        );
        const nextReheats =
          !forceReject && input.reheatedAtHub
            ? [
                ...(batch.reheatEvents ?? []),
                { atElapsedMinutes: elapsedMin, reheatedToC: Math.max(75, input.measuredTempC) },
              ]
            : batch.reheatEvents;

        const hasLeg2CentreJob = prev.deliveries.some(
          (j) =>
            j.batchId === input.batchId &&
            j.status === 'At Hub' &&
            j.stops.some((s) => s.kind === 'dropoff-centre'),
        );

        const nextStage: BatchStage = forceReject
          ? 'Expired'
          : hasLeg2CentreJob && cleanServings >= batch.allocatedServings
            ? 'Out for delivery'
            : 'At hub';

        const nextDeliveries = prev.deliveries.map((job) => {
          if (job.status === 'Delivered' || job.status === 'Cancelled' || (job.batchId !== input.batchId && !job.stops.some(s=>s.batchId===input.batchId && !s.completed))) return job;
          if (forceReject || cleanServings < batch.allocatedServings) {
            return { ...job, status: 'Cancelled' as const };
          }
          if (job.status === 'At Hub' && job.stops.some((s) => s.kind === 'dropoff-centre')) {
            return {
              ...job,
              servings: Math.min(job.servings, cleanServings),
              status: 'Out for Delivery' as const,
              leg: 2 as const,
              progress: 0.7,
            };
          }
          return job;
        });

        const activeJob = nextDeliveries.find(
          (j) => j.batchId === input.batchId && j.status === 'Out for Delivery',
        );

        const nextCustody = appendCustodyEvent(prev.custodyEvents ?? [], {
          batchId: input.batchId,
          timestamp: new Date(refMs).toISOString(),
          actor: hub?.name ?? 'Zone Hub',
          role: 'hub',
          action: forceReject
            ? 'Hub Safety Recheck Rejected'
            : hasLeg2CentreJob
              ? 'Hub Recheck Passed · Leg 2 Dispatched'
              : 'Hub Recheck Passed · Verified in Pool',
          notes: `Measured ${input.measuredTempC}°C · ${cleanServings} serv verified${input.reheatedAtHub ? ' · Reheated at hub' : ''} · Visual ${input.visualOk ? 'OK' : 'Concern'} · Seal ${input.packagingOk ? 'Intact' : 'Damaged'}${input.notes ? ` · ${input.notes}` : ''}`,
          tempC: input.measuredTempC,
        });

        return {
          ...prev,
          custodyEvents: nextCustody,
          batches: prev.batches.map((b) =>
            b.id === input.batchId
              ? {
                  ...b,
                  stage: nextStage,
                  confirmedServings: cleanServings,
                  allocatedServings: Math.min(b.allocatedServings, cleanServings),
                  reheatEvents: nextReheats,
                  hubRecheck: {
                    checkedAt: new Date(refMs).toISOString(),
                    measuredTempC: input.measuredTempC,
                    visualOk: input.visualOk,
                    packagingOk: input.packagingOk,
                    decision: forceReject ? 'rejected' : 'accepted',
                    notes: input.notes,
                  },
                  history: [
                    ...b.history,
                    {
                      timestamp: new Date(refMs).toISOString(),
                      stage: nextStage,
                      actor: hub?.name ?? 'Zone Hub',
                      note: forceReject
                        ? `Rejected at Hub safety recheck (${input.measuredTempC}°C): ${input.notes || 'Failed visual/safety check'}.`
                        : hasLeg2CentreJob
                          ? `Passed Hub recheck (${input.measuredTempC}°C · ${cleanServings} serv). Dispatched on Leg 2.`
                          : `Passed Hub recheck (${input.measuredTempC}°C · ${cleanServings} serv). Verified and ready in Hub Pool.`,
                    },
                  ],
                }
              : b,
          ),
          deliveries: nextDeliveries,
          drivers: prev.drivers.map((d) =>
            activeJob && d.id === activeJob.driverId
              ? { ...d, status: 'On Delivery' }
              : d,
          ),
          alarms: forceReject
            ? [
                {
                  id: `ALM-HUB-${Date.now()}`,
                  batchId: input.batchId,
                  title: `Hub Rejected Batch ${input.batchId}`,
                  message: `Marked Expired at ${hub?.name ?? 'Zone Hub'} (${input.measuredTempC}°C). ${input.notes}`,
                  severity: 'critical',
                  timestamp: new Date(refMs).toISOString(),
                  acknowledged: false,
                },
                ...prev.alarms,
              ]
            : prev.alarms,
          logs: [
            makeLog(
              'hub',
              forceReject
                ? 'Hub Rejected Batch'
                : hasLeg2CentreJob
                  ? 'Hub Dispatched Leg 2'
                  : 'Hub Verified & Pooled',
              forceReject
                ? `Batch ${input.batchId} rejected at Hub (${input.measuredTempC}°C) and marked Expired.`
                : hasLeg2CentreJob
                  ? `Batch ${input.batchId} cleared Hub recheck (${input.measuredTempC}°C) and dispatched to centre.`
                  : `Batch ${input.batchId} cleared Hub recheck (${input.measuredTempC}°C) and is verified in the Hub Pool.`,
              input.batchId,
            ),
            ...prev.logs,
          ],
        };
      });

      const reviewed=stateRef.current.batches.find(b=>b.id===input.batchId);
      if (reviewed?.stage==='At hub' && reviewed.hubRecheck?.decision==='accepted') runAutoMatching();

      pushToast({
        title:
          input.decision === 'rejected'
            ? `Batch ${input.batchId} Rejected`
            : hasMatchedCentreJob
              ? `Leg 2 Dispatched · ${input.batchId}`
              : `Approved in Hub Pool · ${input.batchId}`,
        message:
          input.decision === 'rejected'
            ? 'Marked Expired and logged to Admin.'
            : hasMatchedCentreJob
              ? 'Driver en route from Hub to Centre.'
              : 'Safety verified and ready for centre or individual requests.',
        tone: input.decision === 'rejected' ? 'danger' : 'success',
      });
    },
    [pushToast,runAutoMatching],
  );

  const confirmCentreReceipt = useCallback(
    (input: {
      requestId: string;
      jobId: string;
      servingsReceived: number;
      issueReport?: string;
    }) => {
      const refMs = Date.now() + stateRef.current.simClockOffsetMinutes * 60000;
      let accepted=false;
      setState((prev) => {
        const job=prev.deliveries.find(j=>j.id===input.jobId);
        const stop=job?.stops.find(s=>!s.completed);
        const batch=prev.batches.find(b=>b.id===stop?.batchId);
        if (!job || !stop || !batch || evaluateBatchSpoilage(batch,refMs).status==='DO_NOT_SERVE') return prev;
        const next=receiveCentrePortion(prev,input,new Date(refMs).toISOString());
        if (next===prev) return prev;
        accepted=true;
        return {...next,
          custodyEvents:appendCustodyEvent(prev.custodyEvents??[],{batchId:batch.id,jobId:job.id,timestamp:new Date(refMs).toISOString(),actor:stop.label,role:'centre',action:'Centre Receipt Confirmed',notes:'Confirmed receipt of '+(next.deliveries.find(j=>j.id===job.id)?.stops.find(s=>s.id===stop.id)?.servings??0)+' servings.'}),
          logs:[makeLog('centre','Receipt Confirmed','Confirmed receipt for '+input.requestId,batch.id),...prev.logs].slice(0,120)};
      });
      if (!accepted) {
        pushToast({title:'Receipt not yet available',message:'Wait for the driver to complete pickup and safety checks and reach this shelter stop.',tone:'warning'});
        return;
      }

      pushToast({
        title: 'Receipt Confirmed',
        message: `${input.servingsReceived} servings logged as served with dignity.`,
        tone: 'success',
      });
    },
    [pushToast],
  );

  // Share Driver GPS location (with explicit action)
  const shareDriverLocation = useCallback(
    (driverId: string, coords?: LatLng) => {
      const nowMs = Date.now();
      setState((prev) => ({
        ...prev,
        drivers: prev.drivers.map((d) =>
          d.id === driverId
            ? {
                ...d,
                location: coords ?? d.location,
                locationUpdatedAtMs: nowMs,
              }
            : d,
        ),
        logs: [
          makeLog(
            'driver',
            'GPS Location Shared',
            `Driver ${prev.drivers.find((d) => d.id === driverId)?.name ?? driverId} shared current GPS coordinates.`,
          ),
          ...prev.logs,
        ].slice(0, 120),
      }));
      pushToast({
        title: 'GPS Position Shared',
        message: 'Location shared with coordinator & centre delivery assistant.',
        tone: 'info',
      });
    },
    [pushToast],
  );

  // Cancel delivery with explicit issue reason + append SHA-256 custody event
  const cancelDeliveryWithReason = useCallback(
    (jobId: string, reason: string, actorRole: UserRole) => {
      const cleanReason = reason.trim() || 'Issue reported by participant';
      const refMs = Date.now() + stateRef.current.simClockOffsetMinutes * 60000;
      setState((prev) => {
        const job = prev.deliveries.find((j) => j.id === jobId);
        if (!job || job.status === 'Cancelled' || job.status === 'Delivered') return prev;
        const actorName =
          actorRole === 'driver'
            ? job.driverName
            : actorRole === 'centre'
              ? job.centreName
              : actorRole === 'hub'
                ? 'Zone Hub Coordinator'
                : 'Operations Admin';

        const nextCustody = appendCustodyEvent(prev.custodyEvents ?? [], {
          batchId: job.batchId,
          jobId: job.id,
          timestamp: new Date(refMs).toISOString(),
          actor: actorName,
          role: actorRole,
          action: 'Delivery Cancelled (Issue Reported)',
          notes: cleanReason,
        });

        return {
          ...prev,
          custodyEvents: nextCustody,
          drivers: prev.drivers.map((d) =>
            d.id === job.driverId ? { ...d, status: 'Available' } : d,
          ),
          deliveries: prev.deliveries.map((j) =>
            j.id === jobId ? { ...j, status: 'Cancelled', cancelReason: cleanReason } : j,
          ),
          batches: prev.batches.map((b) =>
            b.id === job.batchId
              ? {
                  ...b,
                  allocatedServings: Math.max(0, b.allocatedServings - job.servings),
                  stage: b.stage === 'Matched' ? 'Confirmed' : b.stage,
                  history: [
                    ...b.history,
                    {
                      timestamp: new Date(refMs).toISOString(),
                      stage: 'Cancelled',
                      actor: actorName,
                      note: `Delivery ${job.id} cancelled: ${cleanReason}`,
                    },
                  ],
                }
              : b,
          ),
          logs: [
            makeLog(actorRole, 'Delivery Cancelled', `${job.id}: ${cleanReason}`, job.batchId),
            ...prev.logs,
          ].slice(0, 120),
        };
      });
      pushToast({
        title: 'Delivery Cancelled & Logged',
        message: cleanReason,
        tone: 'warning',
      });
    },
    [pushToast],
  );

  // Admin verification toggle for restaurants, centres, drivers
  const verifyParticipant = useCallback(
    (kind: 'restaurant' | 'centre' | 'driver', id: string, verified: boolean) => {
      setState((prev) => ({
        ...prev,
        restaurants:
          kind === 'restaurant'
            ? prev.restaurants.map((r) => (r.id === id ? { ...r, verified } : r))
            : prev.restaurants,
        centres:
          kind === 'centre'
            ? prev.centres.map((c) => (c.id === id ? { ...c, verified } : c))
            : prev.centres,
        drivers:
          kind === 'driver'
            ? prev.drivers.map((d) => (d.id === id ? { ...d, verified } : d))
            : prev.drivers,
        logs: [
          makeLog(
            'admin',
            verified ? 'Participant Verified' : 'Verification Removed',
            `${kind.toUpperCase()} ${id} marked ${verified ? 'verified' : 'unverified'}.`,
          ),
          ...prev.logs,
        ].slice(0, 120),
      }));
    },
    [],
  );

  // Centre facility open/capacity/cold-hot storage settings
  const updateCentreProfile = useCallback(
    (
      centreId: string,
      updates: Partial<Pick<Centre, 'isOpen' | 'capacity' | 'openUntil' | 'supportsCold' | 'supportsHot'>>,
    ) => {
      setState((prev) => ({
        ...prev,
        centres: prev.centres.map((c) => (c.id === centreId ? { ...c, ...updates } : c)),
      }));
      pushToast({
        title: 'Centre Conditions Saved',
        message: 'Receiving capacity and storage preferences updated.',
        tone: 'success',
      });
    },
    [pushToast],
  );

  // Kitchen History, Forecast persistence, and Conversational Intake
  const importKitchenHistory = useCallback(
    (restaurantId: string, rows: KitchenHistoryRow[], replace = false) => {
      setState((prev) => {
        const merged = mergeKitchenHistory(prev.kitchenHistory?.[restaurantId] ?? [], rows, replace);
        return {
          ...prev,
          kitchenHistory: {
            ...(prev.kitchenHistory ?? {}),
            [restaurantId]: merged,
          },
        };
      });
      pushToast({
        title: 'Kitchen History Updated',
        message: `Imported ${rows.length} daily kitchen record(s).`,
        tone: 'success',
      });
    },
    [pushToast],
  );

  const loadSampleKitchenHistory = useCallback(
    (restaurantId: string) => {
      importKitchenHistory(restaurantId, getSampleHistoryRows(), true);
    },
    [importKitchenHistory],
  );

  const clearKitchenHistory = useCallback((restaurantId: string) => {
    setState((prev) => ({
      ...prev,
      kitchenHistory: {
        ...(prev.kitchenHistory ?? {}),
        [restaurantId]: [],
      },
    }));
  }, []);

  const saveSurplusForecast = useCallback(
    (forecast: Omit<SavedSurplusForecast, 'id' | 'createdAt'>) => {
      const next: SavedSurplusForecast = {
        ...forecast,
        id: `FC-${Date.now().toString().slice(-5)}`,
        createdAt: new Date().toISOString(),
      };
      setState((prev) => ({
        ...prev,
        savedForecasts: [next, ...(prev.savedForecasts ?? [])].slice(0, 120),
      }));
      pushToast({
        title: 'Surplus Forecast Saved',
        message: `Expected surplus ~${forecast.predictedSurplus} meals logged for accuracy tracking.`,
        tone: 'success',
      });
    },
    [pushToast],
  );

  const sendIntakeMessage = useCallback(
    (
      text: string,
      options?: {
        langOverride?: Language;
        aiUpdates?: Partial<IntakeDraft>;
        aiReply?: string;
      },
    ) => {
      const clean = text.trim();
      if (!clean) {
        return {
          ok: false,
          replyText: '',
          allReady: false,
          error: 'Enter a message first.',
        };
      }
      const snap = stateRef.current;
      const lang = options?.langOverride ?? snap.language;
      const draft = snap.intakeDraft ?? {};

      let updates: Partial<IntakeDraft> = {};
      let errors: string[] = [];

      if (options?.aiUpdates && Object.keys(options.aiUpdates).length > 0) {
        updates = options.aiUpdates;
      } else {
        const parsed = parseIntakeUtterance(clean, draft);
        updates = parsed.updates;
        errors = parsed.errors;
      }

      const nextDraft = errors.length === 0 ? { ...draft, ...updates } : draft;
      const assistantText =
        options?.aiReply && options.aiReply.trim()
          ? options.aiReply.trim()
          : buildIntakeReply(nextDraft, updates, errors, lang);
      const allReady = INTAKE_FIELDS.every((f) => nextDraft[f] !== undefined);
      const nowIso = new Date().toISOString();

      const userMsg: IntakeMessage = {
        id: `INU-${Date.now()}`,
        role: 'user',
        text: clean,
        timestamp: nowIso,
      };
      const botMsg: IntakeMessage = {
        id: `INB-${Date.now() + 1}`,
        role: 'assistant',
        text: assistantText,
        timestamp: nowIso,
      };

      setState((prev) => ({
        ...prev,
        intakeDraft: nextDraft,
        intakeMessages: [...(prev.intakeMessages ?? []), userMsg, botMsg].slice(-40),
      }));

      return {
        ok: errors.length === 0,
        replyText: assistantText,
        allReady,
        error: errors[0],
      };
    },
    [],
  );

  const resetIntakeConversation = useCallback((langOverride?: Language) => {
    setState((prev) => ({
      ...prev,
      intakeDraft: {},
      intakeMessages: [
        {
          id: `INB-${Date.now()}`,
          role: 'assistant' as const,
          text: getIntakeQuestion({}, langOverride ?? prev.language),
          timestamp: new Date().toISOString(),
        },
      ],
    }));
  }, []);

  const commitIntakeRecord = useCallback(
    (restaurantId: string) => {
      const snap = stateRef.current;
      const d = snap.intakeDraft ?? {};
      const missing = INTAKE_FIELDS.filter((f) => d[f] === undefined);
      if (missing.length > 0) {
        return { ok: false, error: `Missing fields: ${missing.join(', ')}` };
      }
      const row: KitchenHistoryRow = {
        day: d.day!,
        prepared: d.prepared!,
        consumed: d.consumed!,
        footfall: d.footfall!,
        rain_mm: d.rain_mm!,
        event_scale: d.event_scale!,
        holiday: Boolean(d.holiday),
        synthetic: false,
      };
      importKitchenHistory(restaurantId, [row], false);
      setState((prev) => ({
        ...prev,
        intakeDraft: {},
        intakeMessages: [
          ...(prev.intakeMessages ?? []),
          {
            id: `INB-SAVED-${Date.now()}`,
            role: 'assistant' as const,
            text: `Saved ${row.day} (${row.prepared} prepared, ${row.consumed} consumed) to Kitchen History & Analytics.`,
            timestamp: new Date().toISOString(),
          },
        ].slice(-40),
      }));
      return { ok: true };
    },
    [importKitchenHistory],
  );

  // Module 4: "Run Evening Simulation" full narrative engine
  useEffect(() => {
    if (!state.eveningSim.running || state.eveningSim.paused) return;

    const intervalMs = Math.max(900, Math.round(3200 / state.eveningSim.speed));
    const handle = window.setInterval(() => {
      const curr = stateRef.current;
      const step = curr.eveningSim.stepIndex;
      const refMs = Date.now() + curr.simClockOffsetMinutes * 60000;

      if (step === 0) {
        // Step 1: Restaurants flag additional expected surplus
        addExpectedSurplus({
          restaurantId: 'R-08',
          dishSummary: 'Bisibele Bath, Curd Rice & Vegetable Fry',
          diet: 'veg',
          expectedServings: 40,
          foodCategory: 'Rice & Sambar',
        });
        setState((prev) => ({
          ...prev,
          eveningSim: {
            ...prev.eveningSim,
            stepIndex: 1,
            clockLabel: '7:45 PM',
            narrative: 'Step 1/7 · Kaveri Kitchens flagged 40 expected servings before closing.',
          },
        }));
      } else if (step === 1) {
        // Step 2: Closing photo uploaded & Chamundi Mess confirms its 45 expected servings
        confirmClosingBatch({
          existingBatchId: 'B-106',
          restaurantId: 'R-06',
          dishSummary: 'Ragi Mudde, Sambar, Rice & Veg Palya',
          dishes: ['Ragi Mudde', 'Sambar', 'Steamed Rice', 'Veg Palya'],
          foodCategory: 'Rice & Sambar',
          diet: 'veg',
          allergens: [],
          confirmedServings: 45,
          cookedAt: new Date(refMs - 55 * 60000).toISOString(),
          startTempC: 81,
          roomTempC: 27,
          humidity: 60,
          storageMethod: 'covered',
          pickupWindowStart: '21:15',
          pickupWindowEnd: '22:15',
          photoDataUrl: '/src/assets/images/surplus_meal_sample_1797331991059.jpg',
        });
        setState((prev) => ({
          ...prev,
          eveningSim: {
            ...prev.eveningSim,
            stepIndex: 2,
            clockLabel: '8:15 PM',
            narrative:
              'Step 2/7 · Chamundi Mess uploaded closing photo & confirmed 45 servings. Area Pool grows to 215 confirmed servings.',
          },
        }));
      } else if (step === 2) {
        // Step 3: Temple volunteer submits request for Ragigudda Hill Foot Serving Point
        submitCentreRequest({
          centreId: 'C-08',
          servingsNeeded: 40,
          dietNeed: 'veg',
          allergies: [],
          neededByMinutes: 50,
          neededByLabel: 'By 9:50 PM',
          volunteerName: 'Volunteer Divya S.',
        });
        setState((prev) => ({
          ...prev,
          eveningSim: {
            ...prev.eveningSim,
            stepIndex: 3,
            clockLabel: '8:30 PM',
            narrative:
              'Step 3/7 · Volunteer Divya S. submitted 40-serving request for Ragigudda Temple Point; Smart Matching runs automatically.',
          },
        }));
      } else if (step === 3) {
        // Step 4: Run auto-matching across all remaining open requests
        runAutoMatching();
        setState((prev) => ({
          ...prev,
          eveningSim: {
            ...prev.eveningSim,
            stepIndex: 4,
            clockLabel: '8:42 PM',
            narrative:
              'Step 4/7 · Matching engine split batches across Vriddhashram, Anathashram & Temple points and alerted drivers.',
          },
        }));
      } else if (step === 4) {
        // Step 5: Drivers accept alerts and pick up meals with QR scan
        const awaiting = curr.deliveries.filter((j) => j.status === 'Awaiting Driver');
        awaiting.slice(0, 3).forEach((j) => driverAcceptJob(j.id));
        setState((prev) => ({
          ...prev,
          eveningSim: {
            ...prev.eveningSim,
            stepIndex: 5,
            clockLabel: '8:55 PM',
            narrative:
              'Step 5/7 · Volunteers & simulated bike/cab partners accepted dispatches and are moving toward restaurants on the map.',
          },
        }));
      } else if (step === 5) {
        // Step 6: Hub clears B-108 & drivers scan QR for pickups
        const accepted = curr.deliveries.filter((j) => j.status === 'Accepted');
        accepted.slice(0, 3).forEach((j) => driverScanQrAndAdvance(j.id, j.batchId));
        if (curr.batches.some((b) => b.id === 'B-108' && b.stage === 'At hub')) {
          hubReviewBatch({
            batchId: 'B-108',
            measuredTempC: 61.5,
            visualOk: true,
            packagingOk: true,
            decision: 'accepted',
            notes: 'Hot-box seal intact; aroma fresh. Cleared for Leg 2.',
          });
        }
        setState((prev) => ({
          ...prev,
          eveningSim: {
            ...prev.eveningSim,
            stepIndex: 6,
            clockLabel: '9:12 PM',
            narrative:
              'Step 6/7 · QR codes scanned at pickup; Basavanagudi Hub verified B-108 and dispatched Leg 2 while short-window batches go direct.',
          },
        }));
      } else if (step === 6) {
        // Step 7: Deliveries arrive at centres & receipts confirmed!
        const enRoute = curr.deliveries.filter(
          (j) => j.status === 'Out for Delivery' || j.status === 'Picked Up',
        );
        enRoute.forEach((j) => {
          driverScanQrAndAdvance(j.id, j.batchId);
        });
        setState((prev) => ({
          ...prev,
          eveningSim: {
            ...prev.eveningSim,
            running: false,
            stepIndex: 7,
            clockLabel: '9:35 PM',
            narrative:
              'Evening rescue complete · Warm meals delivered safely under the 240-minute danger limit across Basavanagudi–Jayanagar.',
          },
        }));
        pushToast({
          title: 'Evening Simulation Complete',
          message: 'Meals rescued, tracked, and delivered across Basavanagudi–Jayanagar.',
          tone: 'success',
        });
      }
    }, intervalMs);

    return () => window.clearInterval(handle);
  }, [
    state.eveningSim.running,
    state.eveningSim.paused,
    state.eveningSim.speed,
    addExpectedSurplus,
    confirmClosingBatch,
    submitCentreRequest,
    runAutoMatching,
    driverAcceptJob,
    driverScanQrAndAdvance,
    hubReviewBatch,
    pushToast,
  ]);

  const startEveningSimulation = useCallback(() => {
    setState((prev) => {
      const nowMs = Date.now();
      const seed = !prev.demoStarted ? createDemoSeedPayload(nowMs) : null;
      const existingBatchIds = new Set(prev.batches.map((b) => b.id));
      const existingReqIds = new Set(prev.requests.map((r) => r.id));
      const existingMatchIds = new Set(prev.matches.map((m) => m.id));
      const existingJobIds = new Set(prev.deliveries.map((j) => j.id));

      const existingCustodyIds = new Set((prev.custodyEvents ?? []).map((e) => e.id));
      const nextDeliveries = seed
        ? [...prev.deliveries, ...seed.deliveries.filter((d) => !existingJobIds.has(d.id))]
        : prev.deliveries;

      const nextDrivers = prev.drivers.map((d) => {
        const hasMoving = nextDeliveries.some(
          (j) =>
            j.driverId === d.id &&
            (j.status === 'Accepted' || j.status === 'Picked Up' || j.status === 'Out for Delivery'),
        );
        const hasAlert = nextDeliveries.some(
          (j) => j.driverId === d.id && j.status === 'Awaiting Driver',
        );
        return {
          ...d,
          status: hasMoving ? ('On Delivery' as const) : hasAlert ? ('Alerted' as const) : d.status,
        };
      });

      return {
        ...prev,
        demoStarted: true,
        activeAreaId: 'basavanagudi-jayanagar',
        selectedTwinBatchId: prev.selectedTwinBatchId ?? seed?.selectedTwinBatchId ?? null,
        batches: seed
          ? [...prev.batches, ...seed.batches.filter((b) => !existingBatchIds.has(b.id))]
          : prev.batches,
        requests: seed
          ? [...prev.requests, ...seed.requests.filter((r) => !existingReqIds.has(r.id))]
          : prev.requests,
        matches: seed
          ? [...prev.matches, ...seed.matches.filter((m) => !existingMatchIds.has(m.id))]
          : prev.matches,
        deliveries: nextDeliveries,
        drivers: nextDrivers,
        custodyEvents: seed
          ? [
              ...(prev.custodyEvents ?? []),
              ...(seed.custodyEvents ?? []).filter((e) => !existingCustodyIds.has(e.id)),
            ]
          : prev.custodyEvents,
        logs: seed ? [...seed.logs, ...prev.logs].slice(0, 120) : prev.logs,
        eveningSim: {
          ...prev.eveningSim,
          running: true,
          paused: false,
          stepIndex: prev.eveningSim.stepIndex >= 7 ? 0 : prev.eveningSim.stepIndex,
          clockLabel: '7:30 PM',
          narrative: 'Live wave active · Streaming Basavanagudi–Jayanagar surplus & rescue...',
        },
      };
    });
  }, []);

  const triggerPickupDispatchDemo = useCallback(
    (targetDriverId?: string) => {
      const nowMs = Date.now();
      setState((prev) => {
        const seed = createDemoSeedPayload(nowMs);
        const existingBatchIds = new Set(prev.batches.map((b) => b.id));
        const existingReqIds = new Set(prev.requests.map((r) => r.id));
        const existingMatchIds = new Set(prev.matches.map((m) => m.id));
        const existingCustodyIds = new Set((prev.custodyEvents ?? []).map((e) => e.id));

        const targetDriver =
          targetDriverId && targetDriverId !== '__ALL__'
            ? prev.drivers.find((d) => d.id === targetDriverId)
            : undefined;

        const seedJobIds = new Set(seed.deliveries.map((j) => j.id));
        const preservedDeliveries = prev.deliveries.filter((j) => !seedJobIds.has(j.id));

        const hydratedSeedJobs = seed.deliveries.map((job) => {
          if (job.id === 'JOB-101' && targetDriver) {
            return {
              ...job,
              driverId: targetDriver.id,
              driverName: targetDriver.name,
              driverPartnerType: targetDriver.partnerType,
              alertedAtMs: nowMs,
              responseDeadlineMs: nowMs + 180000,
            };
          }
          if (job.status === 'Awaiting Driver') {
            return {
              ...job,
              alertedAtMs: nowMs,
              responseDeadlineMs: nowMs + 180000,
            };
          }
          return job;
        });

        const nextDeliveries = [...hydratedSeedJobs, ...preservedDeliveries];
        const nextDrivers = prev.drivers.map((d) => {
          const moving = nextDeliveries.some(
            (j) =>
              j.driverId === d.id &&
              (j.status === 'Accepted' || j.status === 'Picked Up' || j.status === 'Out for Delivery'),
          );
          const awaiting = nextDeliveries.some(
            (j) => j.driverId === d.id && j.status === 'Awaiting Driver',
          );
          return {
            ...d,
            status: moving ? ('On Delivery' as const) : awaiting ? ('Alerted' as const) : ('Available' as const),
          };
        });

        return {
          ...prev,
          demoStarted: true,
          activeAreaId: targetDriver?.areaId ?? 'basavanagudi-jayanagar',
          selectedTwinBatchId: prev.selectedTwinBatchId ?? seed.selectedTwinBatchId,
          batches: [...prev.batches, ...seed.batches.filter((b) => !existingBatchIds.has(b.id))],
          requests: [...prev.requests, ...seed.requests.filter((r) => !existingReqIds.has(r.id))],
          matches: [...prev.matches, ...seed.matches.filter((m) => !existingMatchIds.has(m.id))],
          deliveries: nextDeliveries,
          drivers: nextDrivers,
          custodyEvents: [
            ...(prev.custodyEvents ?? []),
            ...(seed.custodyEvents ?? []).filter((e) => !existingCustodyIds.has(e.id)),
          ],
          logs: [
            makeLog(
              'admin',
              'Pickups Dispatched',
              'Loaded 2 incoming pickup alerts (3m countdown) and 2 live dispatches for real-time tracking.',
            ),
            ...prev.logs,
          ].slice(0, 120),
          eveningSim: {
            ...prev.eveningSim,
            clockLabel: '8:10 PM',
            narrative:
              'Live dispatches active · 2 pickup alerts awaiting acceptance + 2 routes advancing in real time.',
          },
        };
      });

      pushToast({
        title: '2 Pickups & 2 Live Routes Ready',
        message: '2 pickup alerts (3-min countdown) and 2 active routes are moving in real time.',
        tone: 'success',
      });
    },
    [pushToast],
  );

  const togglePauseEveningSimulation = useCallback(() => {
    setState((prev) => ({
      ...prev,
      eveningSim: {
        ...prev.eveningSim,
        paused: !prev.eveningSim.paused,
      },
    }));
  }, []);

  const setEveningSimSpeed = useCallback((speed: 1 | 2 | 5) => {
    setState((prev) => ({
      ...prev,
      eveningSim: {
        ...prev.eveningSim,
        speed,
      },
    }));
  }, []);

  const resetEveningSimulation = useCallback(() => {
    resetDemo();
  }, [resetDemo]);

  const advanceSimClock = useCallback((deltaMinutes: number) => {
    setState((prev) => ({
      ...prev,
      simClockOffsetMinutes: Math.max(0, prev.simClockOffsetMinutes + deltaMinutes),
    }));
  }, []);

  // Hub Pool Wave Simulation: 7 Restaurants donate 50-80 meals each -> 455 total meals at Hub
  useEffect(() => {
    const sim = state.hubPoolSim;
    if (!sim?.running || sim.paused) return;

    const waveSpec: Array<{ servings: number; dish: string; diet: DietType; category: FoodCategory }> = [
      { servings: 65, dish: 'Steamed Rice, Toor Dal Sambar & Beans Palya', diet: 'veg', category: 'South Indian Thali (Rice, Dal, Sabzi, Roti)' },
      { servings: 75, dish: 'Jeera Rice, Dal Fry & Mixed Veg Curry', diet: 'veg', category: 'South Indian Thali (Rice, Dal, Sabzi, Roti)' },
      { servings: 80, dish: 'Karnataka Veg Thali, Bisibele Bath & Chapati', diet: 'veg', category: 'Rice & Sambar' },
      { servings: 55, dish: 'Curd Rice, Vegetable Pulav & Kosambari', diet: 'veg', category: 'Biryani / Pulav' },
      { servings: 60, dish: 'Malnad Veg Curry, Steamed Rice & Roti', diet: 'veg', category: 'South Indian Thali (Rice, Dal, Sabzi, Roti)' },
      { servings: 70, dish: 'Ragi Mudde, Sambar, Rice & Veg Palya', diet: 'veg', category: 'Rice & Sambar' },
      { servings: 50, dish: 'Udupi Veg Meals, Rasam & Sabzi', diet: 'veg', category: 'South Indian Thali (Rice, Dal, Sabzi, Roti)' },
    ];

    const intervalMs = Math.max(420, Math.round(900 / state.eveningSim.speed));
    const handle = window.setInterval(() => {
      const curr = stateRef.current;
      const curSim = curr.hubPoolSim;
      if (!curSim?.running || curSim.paused) return;

      const idx = curSim.step;
      if (idx >= waveSpec.length) return;

      const spec = waveSpec[idx];
      const areaRests = curr.restaurants.filter((r) => r.areaId === curr.activeAreaId);
      const rest = areaRests[idx % Math.max(1, areaRests.length)] ?? curr.restaurants[0];
      const refMs = Date.now() + curr.simClockOffsetMinutes * 60000;
      const nextStep = idx + 1;
      const newTotal = curSim.pooledMeals + spec.servings;
      const done = nextStep >= waveSpec.length;

      const batchId = `HP-${idx + 1}0${Math.floor(Math.random() * 9 + 1)}`;
      const newBatch: FoodBatch = {
        id: batchId,
        areaId: curr.activeAreaId,
        restaurantId: rest.id,
        restaurantName: rest.name,
        dishSummary: spec.dish,
        dishes: spec.dish.split(',').map((s) => s.trim()),
        foodCategory: spec.category,
        diet: spec.diet,
        allergens: [],
        expectedServings: spec.servings,
        confirmedServings: spec.servings,
        allocatedServings: 0,
        stage: 'Confirmed',
        cookedAt: new Date(refMs - (25 + idx * 4) * 60000).toISOString(),
        startTempC: 83,
        roomTempC: 27,
        humidity: 58,
        storageMethod: 'insulated-hotbox',
        covered: true,
        reheatEvents: [],
        pickupWindowStart: '21:00',
        pickupWindowEnd: rest.closingTime,
        sensorMode: 'simulated',
        history: [
          {
            timestamp: new Date(refMs).toISOString(),
            stage: 'Confirmed',
            actor: rest.name,
            note: `Donated ${spec.servings} meals into Hub Pool (${newTotal} total meals pooled).`,
          },
        ],
        createdAt: new Date(refMs).toISOString(),
        isDemoData: false,
      };

      setState((prev) => ({
        ...prev,
        batches: [newBatch, ...prev.batches],
        hubPoolSim: {
          running: !done,
          paused: false,
          completed: done,
          step: nextStep,
          totalSteps: waveSpec.length,
          pooledMeals: newTotal,
          targetMeals: 455,
          statusLabel: done
            ? `Hub Pool ready: ${newTotal} meals from ${waveSpec.length} restaurants — Ashrams & Individuals can request now.`
            : `${rest.name} donated +${spec.servings} meals to Hub (${newTotal} / 455)...`,
        },
        eveningSim: {
          ...prev.eveningSim,
          clockLabel: `8:${String(10 + idx * 5).padStart(2, '0')} PM`,
          narrative: done
            ? `Pool Wave Complete · ${newTotal} meals live on Hub Dashboard. Ready for Ashram & Individual requests.`
            : `Hub Pool Wave ${nextStep}/7 · ${rest.name} donated +${spec.servings} meals → ${newTotal} total at Hub`,
        },
        logs: [
          makeLog(
            'restaurant',
            'Hub Pool Donation',
            `${rest.name} donated ${spec.servings} meals to Area Hub Pool (Total: ${newTotal} meals).`,
            batchId,
          ),
          ...prev.logs,
        ].slice(0, 120),
      }));

      if (done) {
        pushToast({
          title: `Hub Pool Ready · ${newTotal} Meals`,
          message: '7 restaurants pooled 50–80 meals each. Ashrams & Individuals can now request food!',
          tone: 'success',
        });
      }
    }, intervalMs);

    return () => window.clearInterval(handle);
  }, [state.hubPoolSim?.running, state.hubPoolSim?.paused, state.eveningSim.speed, pushToast]);

  const startHubPoolSimulation = useCallback(() => {
    setState((prev) => ({
      ...prev,
      demoStarted: true,
      simClockOffsetMinutes: 0,
      batches: prev.batches.filter((b) => b.areaId !== prev.activeAreaId),
      requests: prev.requests.filter((r) => r.areaId !== prev.activeAreaId),
      matches: prev.matches.filter((m) => {
        const rest = prev.restaurants.find((r) => r.id === m.restaurantId);
        return rest?.areaId !== prev.activeAreaId;
      }),
      deliveries: prev.deliveries.filter((j) => {
        const rest = prev.restaurants.find((r) => r.id === j.restaurantId);
        return rest?.areaId !== prev.activeAreaId;
      }),
      drivers: prev.drivers.map((d) =>
        d.areaId === prev.activeAreaId ? { ...d, status: 'Available' } : d,
      ),
      hubPoolSim: {
        running: true,
        paused: false,
        completed: false,
        step: 0,
        totalSteps: 7,
        pooledMeals: 0,
        targetMeals: 455,
        statusLabel: 'Starting 7-restaurant donation wave (50–80 meals each) to Hub...',
      },
      eveningSim: {
        ...prev.eveningSim,
        running: false,
        paused: false,
        stepIndex: 0,
        clockLabel: '8:05 PM',
        narrative: 'Simulating 7 restaurants donating 50–80 meals each into the Hub Pool...',
      },
    }));
  }, []);

  const togglePauseHubPoolSim = useCallback(() => {
    setState((prev) => {
      if (!prev.hubPoolSim) return prev;
      return {
        ...prev,
        hubPoolSim: {
          ...prev.hubPoolSim,
          paused: !prev.hubPoolSim.paused,
        },
      };
    });
  }, []);

  const submitCustomPoolRequest = useCallback(
    (input: {
      requesterKind: 'ashram' | 'individual';
      existingCentreId?: string;
      customName?: string;
      neighbourhood?: string;
      servingsNeeded: number;
      dietNeed: CentreDietNeed;
    }) => {
      const prev = stateRef.current;
      const refMs = Date.now() + prev.simClockOffsetMinutes * 60000;
      let nextCentres = prev.centres;
      let centre = prev.centres.find((c) => c.id === input.existingCentreId);

      if (!centre) {
        const areaHub =
          prev.hubs.find((h) => h.areaId === prev.activeAreaId) ?? prev.hubs[0];
        const existingCustomCount = prev.centres.filter(
          (c) => c.id.startsWith('IND-') || c.id.startsWith('ASH-'),
        ).length;
        const angle = (existingCustomCount * 137.5 * Math.PI) / 180;
        const dist = 0.0085 + (existingCustomCount % 3) * 0.0045;
        const newId = `${input.requesterKind === 'individual' ? 'IND' : 'ASH'}-${Date.now().toString().slice(-4)}`;
        const cType: CentreType =
          input.requesterKind === 'individual' ? 'individual' : 'vriddhashram';
        const createdName =
          input.customName?.trim() ||
          (input.requesterKind === 'individual'
            ? `Community Member #${existingCustomCount + 1}`
            : `Seva Ashram #${existingCustomCount + 1}`);

        centre = {
          id: newId,
          areaId: prev.activeAreaId,
          name: createdName,
          type: cType,
          neighbourhood: input.neighbourhood?.trim() || areaHub.neighbourhood,
          location: {
            lat: Number((areaHub.location.lat + Math.cos(angle) * dist).toFixed(5)),
            lng: Number((areaHub.location.lng + Math.sin(angle) * dist * 1.15).toFixed(5)),
          },
          capacity: Math.max(input.servingsNeeded, 10),
          isOpen: true,
          openUntil: '23:00',
          hasPhoneUser: true,
          dietPreference: input.dietNeed,
          excludedAllergens: [],
          contactName: createdName,
        };
        nextCentres = [...prev.centres, centre];
      }

      const targetCentreId = centre.id;
      const targetLocation = centre.location;
      const reqId = `REQ-${String(prev.requests.length + 1).padStart(2, '0')}`;
      const newReq = {
        id: reqId,
        areaId: centre.areaId,
        centreId: centre.id,
        centreName: centre.name,
        centreType: centre.type,
        requestedBy:
          input.requesterKind === 'individual'
            ? `${centre.name} (Individual)`
            : centre.contactName,
        isVolunteerAssisted: false,
        servingsNeeded: Math.max(1, input.servingsNeeded),
        servingsAllocated: 0,
        servingsReceived: 0,
        dietNeed: input.dietNeed,
        allergies: [],
        neededByMinutes: 45,
        neededByLabel: 'ASAP from Hub',
        urgency: 'high' as const,
        status: 'Open' as const,
        createdAt: new Date(refMs).toISOString(),
      };

      const withReq: AnnaSevaState = {
        ...prev,
        centres: nextCentres,
        requests: [newReq, ...prev.requests],
        logs: [
          makeLog(
            'centre',
            input.requesterKind === 'individual'
              ? 'Individual Food Request'
              : 'Ashram Food Request',
            `${centre.name} requested ${input.servingsNeeded} ${input.dietNeed} meals from Hub Pool.`,
          ),
          ...prev.logs,
        ],
      };

      const matches = runGreedySmartMatching({
        batches: withReq.batches,
        requests: withReq.requests,
        restaurants: withReq.restaurants,
        centres: withReq.centres,
        hubs: withReq.hubs,
        referenceTimeMs: refMs,
      });
      const matchesCreated = matches.length;
      const nextState = applyMatchesToState(withReq, matches, refMs);
      setState(nextState);

      pushToast({
        title:
          matchesCreated > 0
            ? `Dispatched ${input.servingsNeeded} Meals from Hub`
            : 'Request Logged in Queue',
        message:
          matchesCreated > 0
            ? 'Allocated from live Hub Pool and plotted outflow on the map.'
            : 'Waiting for available meals matching diet preference.',
        tone: matchesCreated > 0 ? 'success' : 'info',
      });

      return { ok: true, matchesCreated, centreId: targetCentreId, location: targetLocation };
    },
    [applyMatchesToState, pushToast],
  );

  const value = useMemo<AnnaSevaContextValue>(
    () => ({
      state,
      referenceTimeMs,
      toasts,
      dismissToast,
      pushToast,
      setActiveRole,
      setActiveAreaId,
      setActiveRestaurantId,
      setLanguage,
      openBatchTwin,
      resetDemo,
      loadAdminStarterDemo,
      addExpectedSurplus,
      confirmClosingBatch,
      sendBatchToHub,
      simulateIncomingHubEventDispatch,
      updateBatchSensorMode,
      updateBatchTwinParams,
      triggerRedAlarm,
      acknowledgeAlarm,
      submitCentreRequest,
      confirmCentreReceipt,
      runAutoMatching,
      commitRoutePlan,
      adminOverrideMatch,
      adminManualAllocate,
      adminRequestKitchenFood,
      fulfillAdminKitchenRequest,
      executeAdminBrainPlan,
      driverAcceptJob,
      driverDeclineJob,
      driverScanQrAndAdvance,
      simulateDriverTimeout,
      shareDriverLocation,
      cancelDeliveryWithReason,
      hubReceiveBatch,
      hubReviewBatch,
      verifyParticipant,
      updateCentreProfile,
      importKitchenHistory,
      loadSampleKitchenHistory,
      clearKitchenHistory,
      saveSurplusForecast,
      sendIntakeMessage,
      resetIntakeConversation,
      commitIntakeRecord,
      startEveningSimulation,
      triggerPickupDispatchDemo,
      togglePauseEveningSimulation,
      setEveningSimSpeed,
      resetEveningSimulation,
      advanceSimClock,
      startHubPoolSimulation,
      togglePauseHubPoolSim,
      submitCustomPoolRequest,
    }),
    [
      state,
      referenceTimeMs,
      toasts,
      dismissToast,
      pushToast,
      setActiveRole,
      setActiveAreaId,
      setActiveRestaurantId,
      setLanguage,
      openBatchTwin,
      resetDemo,
      loadAdminStarterDemo,
      addExpectedSurplus,
      confirmClosingBatch,
      sendBatchToHub,
      simulateIncomingHubEventDispatch,
      updateBatchSensorMode,
      updateBatchTwinParams,
      triggerRedAlarm,
      acknowledgeAlarm,
      submitCentreRequest,
      confirmCentreReceipt,
      runAutoMatching,
      commitRoutePlan,
      adminOverrideMatch,
      adminManualAllocate,
      adminRequestKitchenFood,
      fulfillAdminKitchenRequest,
      executeAdminBrainPlan,
      driverAcceptJob,
      driverDeclineJob,
      driverScanQrAndAdvance,
      simulateDriverTimeout,
      shareDriverLocation,
      cancelDeliveryWithReason,
      hubReceiveBatch,
      hubReviewBatch,
      verifyParticipant,
      updateCentreProfile,
      importKitchenHistory,
      loadSampleKitchenHistory,
      clearKitchenHistory,
      saveSurplusForecast,
      sendIntakeMessage,
      resetIntakeConversation,
      commitIntakeRecord,
      startEveningSimulation,
      triggerPickupDispatchDemo,
      togglePauseEveningSimulation,
      setEveningSimSpeed,
      resetEveningSimulation,
      advanceSimClock,
      startHubPoolSimulation,
      togglePauseHubPoolSim,
      submitCustomPoolRequest,
    ],
  );

  return (
    <AnnaSevaContext.Provider value={value}>
      {children}
    </AnnaSevaContext.Provider>
  );
};

export function useAnnaSeva(): AnnaSevaContextValue {
  const ctx = useContext(AnnaSevaContext);
  if (!ctx) {
    throw new Error('useAnnaSeva must be used inside AnnaSevaProvider');
  }
  return ctx;
}
