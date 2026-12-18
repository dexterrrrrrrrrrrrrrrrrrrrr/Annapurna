import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  Centre,
  CentreRequest,
  Driver,
  FoodBatch,
  Hub,
  Restaurant,
} from '../types';
import { optimizeStopOrderWith2Opt, solveShelterRoutePlan } from './routePlannerEngine';

const REF_MS = new Date('2026-12-17T08:00:00Z').getTime();

function makeRestaurant(id = 'R-1'): Restaurant {
  return {
    id,
    areaId: 'indiranagar',
    name: 'MTR Indiranagar',
    neighbourhood: 'Indiranagar',
    location: { lat: 12.9716, lng: 77.6412 },
    closingTime: '22:30',
    cuisine: 'South Indian',
    contactName: 'Ramesh',
    phone: '9999999999',
  };
}

function makeBatch(overrides: Partial<FoodBatch> = {}): FoodBatch {
  return {
    id: 'B-201',
    areaId: 'indiranagar',
    restaurantId: 'R-1',
    restaurantName: 'MTR Indiranagar',
    dishSummary: 'Rice, Sambar & Chapati',
    dishes: ['Rice', 'Sambar'],
    foodCategory: 'Rice & Sambar',
    diet: 'veg',
    allergens: [],
    expectedServings: 90,
    confirmedServings: 90,
    allocatedServings: 0,
    stage: 'Confirmed',
    cookedAt: new Date(REF_MS - 30 * 60000).toISOString(),
    startTempC: 74,
    roomTempC: 27,
    humidity: 60,
    storageMethod: 'insulated-hotbox',
    covered: true,
    reheatEvents: [],
    pickupWindowStart: '20:00',
    pickupWindowEnd: '22:00',
    sensorMode: 'simulated',
    history: [],
    createdAt: new Date(REF_MS).toISOString(),
    isDemoData: true,
    ...overrides,
  };
}

function makeCentre(id: string, name: string, lat: number, lng: number): Centre {
  return {
    id,
    areaId: 'indiranagar',
    name,
    type: 'anathashram',
    neighbourhood: 'Indiranagar',
    location: { lat, lng },
    capacity: 120,
    isOpen: true,
    openUntil: '23:00',
    hasPhoneUser: true,
    dietPreference: 'veg',
    excludedAllergens: [],
    contactName: 'Caretaker',
  };
}

function makeReq(
  id: string,
  centre: Centre,
  needed: number,
  neededByMinutes = 90,
  overrides: Partial<CentreRequest> = {},
): CentreRequest {
  return {
    id,
    areaId: 'indiranagar',
    centreId: centre.id,
    centreName: centre.name,
    centreType: centre.type,
    requestedBy: 'Coordinator',
    isVolunteerAssisted: false,
    servingsNeeded: needed,
    servingsAllocated: 0,
    servingsReceived: 0,
    dietNeed: 'veg',
    allergies: [],
    neededByMinutes,
    neededByLabel: '21:30',
    urgency: 'high',
    status: 'Open',
    createdAt: new Date(REF_MS).toISOString(),
    ...overrides,
  };
}

const HUB: Hub = {
  id: 'H-1',
  areaId: 'indiranagar',
  name: 'Indiranagar Hub',
  neighbourhood: 'HAL 2nd Stage',
  location: { lat: 12.976, lng: 77.646 },
  capacityServings: 400,
  managerName: 'Suresh',
};

const DRIVERS: Driver[] = [
  {
    id: 'D-01',
    areaId: 'indiranagar',
    name: 'Karthik',
    partnerType: 'NGO Volunteer',
    vehicle: 'EV Van',
    location: { lat: 12.972, lng: 77.64 },
    status: 'Available',
    completedDeliveries: 5,
  },
];

test('solveShelterRoutePlan consolidates multiple nearby shelters into one multi-stop route', () => {
  const rest = makeRestaurant();
  const c1 = makeCentre('C-1', 'Sneha Ashram', 12.974, 77.645);
  const c2 = makeCentre('C-2', 'Karuna Vriddhashram', 12.981, 77.651);
  const c3 = makeCentre('C-3', 'Ganapati Annadana', 12.985, 77.654);

  const plan = solveShelterRoutePlan({
    batches: [makeBatch()],
    requests: [
      makeReq('REQ-1', c1, 30, 80),
      makeReq('REQ-2', c2, 25, 95),
      makeReq('REQ-3', c3, 25, 110),
    ],
    restaurants: [rest],
    centres: [c1, c2, c3],
    hubs: [HUB],
    drivers: DRIVERS,
    referenceTimeMs: REF_MS,
    options: {
      areaId: 'indiranagar',
      objective: 'balanced',
      maxStopsPerRoute: 3,
      vehicleCapacityServings: 120,
    },
  });

  assert.equal(plan.routes.length, 1);
  assert.equal(plan.summary.sheltersCovered, 3);
  assert.equal(plan.summary.totalServings, 80);
  const dropStops = plan.routes[0].stops.filter((s) => s.kind === 'dropoff-centre');
  assert.equal(dropStops.length, 3);
  assert.ok(plan.routes[0].peakDangerMinutes < 240);
});

test('optimizeStopOrderWith2Opt eliminates backtracking crossing legs', () => {
  const origin = { lat: 12.97, lng: 77.64 };
  const cFar = makeCentre('C-FAR', 'Far Shelter', 13.02, 77.69);
  const cMid = makeCentre('C-MID', 'Mid Shelter', 12.99, 77.66);
  const cNear = makeCentre('C-NEAR', 'Near Shelter', 12.975, 77.645);

  const batch = makeBatch();
  // Intentionally scrambled tour: Far -> Near -> Mid (huge backtracking)
  const scrambled = [
    {
      request: makeReq('R1', cFar, 20),
      centre: cFar,
      servings: 20,
      batchId: batch.id,
      score: { urgencyScore: 30, safeTimeScore: 25, distanceScore: 15, quantityFitScore: 12, total: 82 },
    },
    {
      request: makeReq('R2', cNear, 20),
      centre: cNear,
      servings: 20,
      batchId: batch.id,
      score: { urgencyScore: 30, safeTimeScore: 25, distanceScore: 18, quantityFitScore: 12, total: 85 },
    },
    {
      request: makeReq('R3', cMid, 20),
      centre: cMid,
      servings: 20,
      batchId: batch.id,
      score: { urgencyScore: 30, safeTimeScore: 25, distanceScore: 16, quantityFitScore: 12, total: 83 },
    },
  ];

  const res = optimizeStopOrderWith2Opt({
    origin,
    items: scrambled,
    batch,
    baseOffsetMinutes: 6,
    referenceTimeMs: REF_MS,
  });

  assert.ok(
    res.optimizedKm < res.baselineKm,
    `Expected optimizedKm (${res.optimizedKm}) < baselineKm (${res.baselineKm})`,
  );
});

test('solveShelterRoutePlan enforces diet constraints and reports diagnostics for unmatched shelters', () => {
  const rest = makeRestaurant();
  const cVeg = makeCentre('C-VEG', 'Jain Ashram', 12.975, 77.644);
  const cAny = makeCentre('C-ANY', 'Community Shelter', 12.978, 77.648);

  const plan = solveShelterRoutePlan({
    batches: [makeBatch({ diet: 'non-veg', dishSummary: 'Chicken Biryani', confirmedServings: 40 })],
    requests: [
      makeReq('REQ-JAIN', cVeg, 30, 80, { dietNeed: 'jain' }),
      makeReq('REQ-OPEN', cAny, 30, 80, { dietNeed: 'non-veg-ok' }),
    ],
    restaurants: [rest],
    centres: [cVeg, cAny],
    hubs: [HUB],
    drivers: DRIVERS,
    referenceTimeMs: REF_MS,
    options: {
      areaId: 'indiranagar',
      objective: 'min-spoilage',
      maxStopsPerRoute: 3,
      vehicleCapacityServings: 100,
    },
  });

  assert.equal(plan.summary.sheltersCovered, 1);
  assert.equal(plan.unmatchedDiagnostics.length, 1);
  assert.equal(plan.unmatchedDiagnostics[0].centreName, 'Jain Ashram');
  assert.match(plan.unmatchedDiagnostics[0].reason, /jain/i);
});

test('solveShelterRoutePlan originates At hub batches directly from pickup-hub without redundant restaurant return', () => {
  const rest = makeRestaurant();
  const c1 = makeCentre('C-1', 'Sneha Ashram', 12.978, 77.649);
  const c2 = makeCentre('C-2', 'Karuna Ashram', 12.982, 77.652);

  const plan = solveShelterRoutePlan({
    batches: [makeBatch({ id: 'B-HUB-1', stage: 'At hub', hubRecheck: {checkedAt: '2026-12-17T06:00:00Z', measuredTempC:65, visualOk:true,packagingOk:true,decision:'accepted',notes:'Test verified stock'}, confirmedServings: 60 })],
    requests: [
      makeReq('REQ-1', c1, 30, 90),
      makeReq('REQ-2', c2, 30, 100),
    ],
    restaurants: [rest],
    centres: [c1, c2],
    hubs: [HUB],
    drivers: DRIVERS,
    referenceTimeMs: REF_MS,
    options: {
      areaId: 'indiranagar',
      objective: 'balanced',
      maxStopsPerRoute: 3,
      vehicleCapacityServings: 120,
    },
  });

  assert.equal(plan.routes.length, 1);
  assert.equal(plan.routes[0].isHubOrigin, true);
  assert.equal(plan.routes[0].stops[0].kind, 'pickup-hub');
  assert.ok(!plan.routes[0].stops.some((s) => s.kind === 'dropoff-hub'));
  assert.ok(!plan.routes[0].stops.some((s) => s.kind === 'pickup-restaurant'));
});

test('solveShelterRoutePlan consolidates nearby compatible batches and re-optimizes awaiting-pickup matched batches', () => {
  const rest1 = makeRestaurant('R-1');
  const rest2: Restaurant = {
    ...makeRestaurant('R-2'),
    name: 'Udupi Sagar',
    location: { lat: 12.973, lng: 77.643 },
  };
  const c1 = makeCentre('C-1', 'Shelter One', 12.976, 77.647);
  const c2 = makeCentre('C-2', 'Shelter Two', 12.981, 77.651);

  const plan = solveShelterRoutePlan({
    batches: [
      makeBatch({ id: 'B-M1', restaurantId: 'R-1', restaurantName: 'MTR Indiranagar', stage: 'Matched', confirmedServings: 45, allocatedServings: 45 }),
      makeBatch({ id: 'B-C2', restaurantId: 'R-2', restaurantName: 'Udupi Sagar', stage: 'Confirmed', confirmedServings: 45, allocatedServings: 0 }),
    ],
    requests: [
      makeReq('REQ-1', c1, 45, 95, { servingsAllocated: 45, status: 'Matched' }),
      makeReq('REQ-2', c2, 45, 110, { servingsAllocated: 0, status: 'Open' }),
    ],
    restaurants: [rest1, rest2],
    centres: [c1, c2],
    hubs: [HUB],
    drivers: [
      ...DRIVERS,
      {
        id: 'D-FAR',
        areaId: 'indiranagar',
        name: 'Far Driver',
        partnerType: 'Simulated Cab Partner',
        vehicle: 'EV Van',
        location: { lat: 13.05, lng: 77.72 },
        status: 'Available',
        completedDeliveries: 2,
      },
    ],
    referenceTimeMs: REF_MS,
    options: {
      areaId: 'indiranagar',
      objective: 'balanced',
      maxStopsPerRoute: 3,
      vehicleCapacityServings: 120,
      includeMatchedQueued: true,
      activeDeliveries: [
        {
          id: 'JOB-OLD-1',
          matchId: 'M-OLD',
          batchId: 'B-M1',
          requestId: 'REQ-1',
          restaurantId: 'R-1',
          restaurantName: 'MTR Indiranagar',
          centreId: 'C-1',
          centreName: 'Shelter One',
          servings: 45,
          routeMode: 'direct',
          leg: 1,
          driverId: 'D-FAR',
          driverName: 'Far Driver',
          driverPartnerType: 'Simulated Cab Partner',
          declinedDriverIds: [],
          status: 'Awaiting Driver',
          alertedAtMs: REF_MS,
          responseDeadlineMs: REF_MS + 180000,
          estimatedDistanceKm: 1.5,
          estimatedMinutes: 8,
          progress: 0,
          stops: [
            {
              id: 'S1',
              kind: 'pickup-restaurant',
              label: 'Pickup',
              location: rest1.location,
              batchId: 'B-M1',
              targetId: 'R-1',
              completed: false,
              qrScanned: false,
            },
            {
              id: 'S2',
              kind: 'dropoff-centre',
              label: 'Drop',
              location: c1.location,
              batchId: 'B-M1',
              targetId: 'C-1',
              requestId: 'REQ-1',
              servings: 45,
              completed: false,
              qrScanned: false,
            },
          ],
        },
      ],
    },
  });

  assert.deepEqual(plan.supersededBatchIds, ['B-M1']);
  assert.equal(plan.routes.length, 1);
  assert.equal(plan.routes[0].consolidatedPickupsCount, 2);
  assert.equal(plan.routes[0].totalServings, 90);
  // Nearest driver D-01 must beat Far Driver D-FAR
  assert.equal(plan.routes[0].driverId, 'D-01');
});

test('solveShelterRoutePlan consolidates partially matched & At-hub batches with top-level job.requestId/servings', () => {
  const rest1 = makeRestaurant('R-1');
  const c1 = makeCentre('C-1', 'Shelter Alpha', 12.976, 77.647);
  const c2 = makeCentre('C-2', 'Shelter Beta', 12.981, 77.651);

  const plan = solveShelterRoutePlan({
    batches: [
      makeBatch({
        id: 'B-HUB',
        restaurantId: 'R-1',
        stage: 'At hub', hubRecheck: {checkedAt: '2026-12-17T06:00:00Z', measuredTempC:65, visualOk:true,packagingOk:true,decision:'accepted',notes:'Test verified stock'},
        confirmedServings: 30,
        allocatedServings: 30,
      }),
      makeBatch({
        id: 'B-PARTIAL',
        restaurantId: 'R-1',
        stage: 'Matched',
        confirmedServings: 120,
        allocatedServings: 25,
      }),
    ],
    requests: [
      makeReq('REQ-1', c1, 30, 95, { servingsAllocated: 30, status: 'Matched' }),
      makeReq('REQ-2', c2, 25, 105, { servingsAllocated: 25, status: 'Matched' }),
    ],
    restaurants: [rest1],
    centres: [c1, c2],
    hubs: [HUB],
    drivers: DRIVERS,
    referenceTimeMs: REF_MS,
    options: {
      areaId: 'indiranagar',
      objective: 'balanced',
      maxStopsPerRoute: 3,
      vehicleCapacityServings: 120,
      includeMatchedQueued: true,
      activeDeliveries: [
        {
          id: 'JOB-1',
          matchId: 'M-1',
          batchId: 'B-HUB',
          requestId: 'REQ-1',
          restaurantId: 'R-1',
          restaurantName: 'MTR Indiranagar',
          centreId: 'C-1',
          centreName: 'Shelter Alpha',
          servings: 30,
          routeMode: 'via-hub',
          leg: 1,
          driverId: 'D-01',
          driverName: 'Ravi',
          driverPartnerType: 'NGO Volunteer',
          declinedDriverIds: [],
          status: 'Awaiting Driver',
          alertedAtMs: REF_MS,
          responseDeadlineMs: REF_MS + 180000,
          estimatedDistanceKm: 1.5,
          estimatedMinutes: 8,
          progress: 0,
          stops: [
            {
              id: 'S1',
              kind: 'dropoff-centre',
              label: 'Leg 2 Deliver · Shelter Alpha',
              location: c1.location,
              batchId: 'B-HUB',
              targetId: 'C-1',
              completed: false,
              qrScanned: false,
            },
          ],
        },
        {
          id: 'JOB-2',
          matchId: 'M-2',
          batchId: 'B-PARTIAL',
          requestId: 'REQ-2',
          restaurantId: 'R-1',
          restaurantName: 'MTR Indiranagar',
          centreId: 'C-2',
          centreName: 'Shelter Beta',
          servings: 25,
          routeMode: 'direct',
          leg: 1,
          driverId: 'D-02',
          driverName: 'Anita',
          driverPartnerType: 'Simulated Cab Partner',
          declinedDriverIds: [],
          status: 'Awaiting Driver',
          alertedAtMs: REF_MS,
          responseDeadlineMs: REF_MS + 180000,
          estimatedDistanceKm: 1.8,
          estimatedMinutes: 10,
          progress: 0,
          stops: [
            {
              id: 'S2',
              kind: 'dropoff-centre',
              label: 'Direct Deliver · Shelter Beta',
              location: c2.location,
              batchId: 'B-PARTIAL',
              targetId: 'C-2',
              completed: false,
              qrScanned: false,
            },
          ],
        },
      ],
    },
  });

  assert.deepEqual(plan.supersededBatchIds, ['B-HUB', 'B-PARTIAL']);
  assert.ok(plan.routes.length >= 1);
  assert.equal(plan.summary.totalServings, 55);
  assert.equal(plan.summary.sheltersCovered, 2);
});


test('multi-stop manifest preserves per-batch drop quantities and never invents a driver', () => {
  const rest = makeRestaurant();
  const c1 = makeCentre('C-1', 'Shelter one', 12.974, 77.645);
  const c2 = makeCentre('C-2', 'Shelter two', 12.981, 77.651);
  const params = {
    batches:[makeBatch({id:'B-1',confirmedServings:40}),makeBatch({id:'B-2',confirmedServings:40})],
    requests:[makeReq('REQ-1',c1,50),makeReq('REQ-2',c2,30)],
    restaurants:[rest],centres:[c1,c2],hubs:[HUB],drivers:DRIVERS,referenceTimeMs:REF_MS,
    options:{areaId:'indiranagar',objective:'balanced' as const,maxStopsPerRoute:4,vehicleCapacityServings:120}
  };
  const plan=solveShelterRoutePlan(params);
  assert.ok(plan.routes.length > 0);
  assert.equal(plan.summary.totalServings,80);
  for (const batch of params.batches) assert.ok(plan.routes.flatMap(r=>r.allocations).filter(a=>a.batchId===batch.id).reduce((n,a)=>n+a.servings,0)<=batch.confirmedServings);
  for (const route of plan.routes) {
    for (const alloc of route.allocations) {
      assert.ok(route.stops.some(s=>s.kind==='dropoff-centre' && s.batchId===alloc.batchId && s.requestId===alloc.requestId && s.servings===alloc.servings));
    }
    for (const pickup of route.stops.filter(s=>s.kind==='pickup-restaurant'||s.kind==='pickup-hub')) {
      assert.equal(pickup.servings,route.allocations.filter(a=>a.batchId===pickup.batchId).reduce((n,a)=>n+a.servings,0));
    }
  }
  assert.equal(solveShelterRoutePlan({...params,drivers:[]}).routes.length,0);
});
