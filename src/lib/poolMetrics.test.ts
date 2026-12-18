import test from 'node:test';
import assert from 'node:assert/strict';
import type { Centre, CentreRequest, FoodBatch, Hub, Restaurant } from '../types';
import type { SpoilageMetrics } from './spoilageEngine';
import {
  filterPoolBatches,
  previewAllocationCompatibility,
  selectPoolReadyBatches,
  summarizeAreaPool,
  summarizeAreaPoolBreakdown,
  type EnrichedPoolBatch,
} from './poolMetrics';

function makeBatch(overrides: Partial<FoodBatch> = {}): FoodBatch {
  return {
    id: 'B-101',
    areaId: 'indiranagar',
    restaurantId: 'R-MTR',
    restaurantName: 'MTR Indiranagar',
    dishSummary: 'Idli Sambar',
    dishes: ['Idli Sambar'],
    diet: 'veg',
    allergens: [],
    foodCategory: 'Rice & Sambar',
    storageMethod: 'insulated-hotbox',
    covered: true,
    cookedAt: '2026-12-17T06:00:00Z',
    pickupWindowStart: '2026-12-17T06:15:00Z',
    pickupWindowEnd: '2026-12-17T09:00:00Z',
    startTempC: 68,
    roomTempC: 27,
    humidity: 60,
    reheatEvents: [],
    sensorMode: 'simulated',
    history: [],
    isDemoData: true,
    expectedServings: 40,
    confirmedServings: 40,
    allocatedServings: 15,
    stage: 'Confirmed',
    createdAt: '2026-12-17T06:10:00Z',
    ...overrides,
  };
}

function makeSpoilage(
  status: SpoilageMetrics['status'],
  safeMinutes: number,
): SpoilageMetrics {
  return {
    status,
    tempC: 63,
    humidity: 60,
    dangerMinutes: 0,
    gasIndex: 12,
    safeTimeLeftMinutes: safeMinutes,
    steamIntensity: 0.4,
    spoilageVisualProgress: 0.1,
    mouldProgress: 0,
    statusReason: 'Test',
    effectiveK: 0.01,
    scaleMode: 'kitchen',
  };
}

function makeRequest(overrides: Partial<CentreRequest> = {}): CentreRequest {
  return {
    id: 'R-1',
    areaId: 'indiranagar',
    centreId: 'C-1',
    centreName: 'Sneha Ashram',
    centreType: 'anathashram',
    requestedBy: 'Coordinator',
    isVolunteerAssisted: false,
    dietNeed: 'veg',
    allergies: [],
    servingsNeeded: 30,
    servingsAllocated: 10,
    servingsReceived: 0,
    neededByMinutes: 90,
    neededByLabel: '08:30',
    urgency: 'high',
    status: 'Partially Matched',
    createdAt: '2026-12-17T06:00:00Z',
    ...overrides,
  };
}

test('selectPoolReadyBatches excludes DO_NOT_SERVE and sorts shortest safe window first', () => {
  const input: EnrichedPoolBatch[] = [
    { batch: makeBatch({ id: 'B-1' }), spoilage: makeSpoilage('SAFE', 140) },
    { batch: makeBatch({ id: 'B-2' }), spoilage: makeSpoilage('DO_NOT_SERVE', 0) },
    { batch: makeBatch({ id: 'B-3', stage: 'At hub',hubRecheck:{checkedAt:'2026-12-17T06:00:00Z',measuredTempC:65,visualOk:true,packagingOk:true,decision:'accepted',notes:'Test verified stock'} }), spoilage: makeSpoilage('USE_NOW', 45) },
    { batch: makeBatch({ id: 'B-4', stage: 'Expected' }), spoilage: makeSpoilage('SAFE', 120) },
  ];

  const ready = selectPoolReadyBatches(input);
  assert.deepEqual(
    ready.map((x) => x.batch.id),
    ['B-3', 'B-1'],
  );
});

test('summarizeAreaPool computes confirmed, free, and open demand servings', () => {
  const pool: EnrichedPoolBatch[] = [
    {
      batch: makeBatch({ confirmedServings: 40, allocatedServings: 15 }),
      spoilage: makeSpoilage('SAFE', 90),
    },
    {
      batch: makeBatch({ id: 'B-2', confirmedServings: 20, allocatedServings: 20 }),
      spoilage: makeSpoilage('SAFE', 120),
    },
  ];
  const reqs: CentreRequest[] = [
    makeRequest({ servingsNeeded: 30, servingsAllocated: 10, status: 'Partially Matched' }),
    makeRequest({
      id: 'R-2',
      servingsNeeded: 25,
      servingsAllocated: 25,
      status: 'Delivered',
    }),
  ];

  const summary = summarizeAreaPool(pool, reqs);
  assert.deepEqual(summary, {
    confirmedServings: 60,
    allocatedServings: 35,
    freeServings: 25,
    openDemandServings: 20,
  });
});

test('filterPoolBatches filters by diet, urgent window, event venue, and search query cleanly', () => {
  const pool: EnrichedPoolBatch[] = [
    {
      batch: makeBatch({
        id: 'B-1',
        diet: 'veg',
        dishSummary: 'Bisi Bele Bath',
        sourceEventName: 'Vasavi Marriage Hall',
      }),
      spoilage: makeSpoilage('SAFE', 140),
    },
    {
      batch: makeBatch({
        id: 'B-2',
        diet: 'non-veg',
        restaurantName: 'Empire',
        dishSummary: 'Chicken Biryani',
      }),
      spoilage: makeSpoilage('USE_NOW', 55),
    },
  ];

  assert.equal(filterPoolBatches(pool, 'veg', '').length, 1);
  assert.equal(filterPoolBatches(pool, 'urgent', '').length, 1);
  assert.equal(filterPoolBatches(pool, 'non-veg', 'empire')[0]?.batch.id, 'B-2');
  assert.equal(filterPoolBatches(pool, 'all', 'vasavi')[0]?.batch.id, 'B-1');
});

test('summarizeAreaPoolBreakdown and previewAllocationCompatibility evaluate supply-demand and rule compatibility', () => {
  const pool: EnrichedPoolBatch[] = [
    {
      batch: makeBatch({ id: 'B-1', diet: 'veg', confirmedServings: 40, allocatedServings: 10, stage: 'At hub',hubRecheck:{checkedAt:'2026-12-17T06:00:00Z',measuredTempC:65,visualOk:true,packagingOk:true,decision:'accepted',notes:'Test verified stock'} }),
      spoilage: makeSpoilage('SAFE', 120),
    },
    {
      batch: makeBatch({ id: 'B-2', diet: 'non-veg', confirmedServings: 30, allocatedServings: 0 }),
      spoilage: makeSpoilage('USE_NOW', 50),
    },
  ];
  const reqs = [
    makeRequest({ servingsNeeded: 50, servingsAllocated: 0, dietNeed: 'veg' }),
    makeRequest({ id: 'R-2', servingsNeeded: 30, servingsAllocated: 0, dietNeed: 'non-veg-ok' }),
  ];

  const breakdown = summarizeAreaPoolBreakdown(pool, reqs);
  assert.equal(breakdown.vegFreeServings, 30);
  assert.equal(breakdown.nonVegFreeServings, 30);
  assert.equal(breakdown.criticalBatchesCount, 1);
  assert.equal(breakdown.atHubBatchesCount, 1);
  assert.equal(breakdown.demandCoveragePct, 75);

  const rest: Restaurant = {
    id: 'R-MTR',
    areaId: 'indiranagar',
    name: 'MTR',
    neighbourhood: 'Indiranagar',
    location: { lat: 12.9716, lng: 77.6412 },
    closingTime: '22:30',
    cuisine: 'South Indian',
    contactName: 'Ramesh',
    phone: '999',
  };
  const centre: Centre = {
    id: 'C-1',
    areaId: 'indiranagar',
    name: 'Sneha Ashram',
    type: 'anathashram',
    neighbourhood: 'Indiranagar',
    location: { lat: 12.975, lng: 77.646 },
    capacity: 100,
    isOpen: true,
    openUntil: '23:00',
    hasPhoneUser: true,
    dietPreference: 'veg',
    excludedAllergens: [],
    contactName: 'Care',
  };
  const hub: Hub = {
    id: 'H-1',
    areaId: 'indiranagar',
    name: 'Hub',
    neighbourhood: 'Indiranagar',
    location: { lat: 12.976, lng: 77.645 },
    capacityServings: 400,
    managerName: 'Mgr',
  };

  const refMs = new Date('2026-12-17T06:30:00Z').getTime();
  const okPreview = previewAllocationCompatibility({
    batch: pool[0].batch,
    request: reqs[0],
    restaurant: rest,
    centre,
    hub,
    referenceTimeMs: refMs,
  });
  assert.ok(okPreview && okPreview.hardCheck.allowed);
  assert.equal(okPreview.maxAssignableServings, 30);

  const blockedPreview = previewAllocationCompatibility({
    batch: pool[1].batch,
    request: reqs[0],
    restaurant: rest,
    centre,
    hub,
    referenceTimeMs: refMs,
  });
  assert.ok(blockedPreview && !blockedPreview.hardCheck.allowed);
});
