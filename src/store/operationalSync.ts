import type { AnnaSevaState, DeliveryJob } from '../types';

export const STORAGE_KEY = 'anna_seva_state_v3';

// Keep each tab on its own role, selected kitchen, and language while sharing operations.
export function mergeOperationalSnapshot(local: AnnaSevaState, incoming: AnnaSevaState): AnnaSevaState {
  return {
    ...incoming,
    activeRole: local.activeRole,
    activeAreaId: local.activeAreaId,
    activeRestaurantId: local.activeRestaurantId,
    language: local.language,
    selectedTwinBatchId: local.selectedTwinBatchId,
  };
}

export function parseOperationalSnapshot(raw: string | null): AnnaSevaState | null {
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as AnnaSevaState;
    return s && ['batches','requests','deliveries','matches','restaurants','centres','drivers','hubs','logs','alarms'].every(k =>
      Array.isArray(s[k as keyof AnnaSevaState])) ? s : null;
  } catch { return null; }
}

export function outstandingDrops(job: DeliveryJob) {
  return job.stops.filter(s => s.kind === 'dropoff-centre' && !s.completed).map(s => ({
    batchId: s.batchId || job.batchId,
    requestId: s.requestId || job.requestId,
    servings: Math.max(0, s.servings ?? job.servings),
  }));
}

// Cancelled or safety-halted routes must release only unserved portions, not already-delivered meals.
// VRP replacement has its own atomic refund and must not be refunded again.
export function releaseCancelledReservations(previous: AnnaSevaState, next: AnnaSevaState): AnnaSevaState {
  if (previous.deliveries === next.deliveries) return next;
  const oldJobs = new Map(previous.deliveries.map(j => [j.id,j]));
  const byRequest = new Map<string, number>();
  const byBatch = new Map<string, number>();
  for (const job of next.deliveries) {
    const old = oldJobs.get(job.id);
    if (!old || old.status === 'Cancelled' || old.status === 'Delivered' ||
        job.status !== 'Cancelled' || job.cancelReason === 'Superseded by VRP Multi-Stop Route') continue;
    for (const drop of outstandingDrops(old)) {
      byRequest.set(drop.requestId, (byRequest.get(drop.requestId) ?? 0) + drop.servings);
      byBatch.set(drop.batchId, (byBatch.get(drop.batchId) ?? 0) + drop.servings);
    }
  }
  if (!byRequest.size && !byBatch.size) return next;
  return {
    ...next,
    requests: next.requests.map(r => {
      const released = byRequest.get(r.id);
      if (!released) return r;
      const allocated = Math.max(r.servingsReceived, r.servingsAllocated - released);
      return {...r, servingsAllocated: allocated, status: r.servingsReceived >= r.servingsNeeded ? 'Delivered' :
        allocated >= r.servingsNeeded ? 'Matched' : allocated > 0 ? 'Partially Matched' : 'Open'};
    }),
    batches: next.batches.map(b => {
      const released = byBatch.get(b.id);
      if (!released) return b;
      const before = previous.batches.find(old => old.id === b.id);
      const allocated = Math.max(0, Math.min(b.allocatedServings, (before?.allocatedServings ?? b.allocatedServings) - released));
      return {...b, allocatedServings: allocated, stage: b.stage === 'Matched' && allocated === 0 ? 'Confirmed' : b.stage};
    }),
  };
}

// Only the next physical drop (or consecutive drops at the same request) can be received.
// This prevents a shelter receipt from closing a whole multi-stop route.
export function receiveCentrePortion(state:AnnaSevaState, input:{jobId:string;requestId:string;servingsReceived:number;issueReport?:string}, at:string):AnnaSevaState {
  const job=state.deliveries.find(j=>j.id===input.jobId);
  if (!job || job.status!=='Out for Delivery') return state;
  const first=job.stops.find(s=>!s.completed);
  if (!first || first.kind!=='dropoff-centre' || (first.requestId??job.requestId)!==input.requestId) return state;
  const request=state.requests.find(r=>r.id===input.requestId);
  if (!request || request.centreId!==first.targetId) return state;
  const batch=state.batches.find(b=>b.id===first.batchId);
  if (!batch || batch.stage==='Expired' || batch.stage==='Cancelled') return state;
  const planned=first.servings??job.servings;
  const received=Math.max(0,Math.min(planned,Math.round(input.servingsReceived)));
  if (!Number.isFinite(received)) return state;
  const stops=job.stops.map(s=>s.id===first.id?{...s,completed:true,completedAt:at,servings:received}:s);
  const done=stops.every(s=>s.completed);
  const stillHasBatch=stops.some(s=>s.batchId===batch.id && !s.completed) ||
    state.deliveries.some(j=>j.id!==job.id && j.status!=='Cancelled' && j.status!=='Delivered' && j.stops.some(s=>s.batchId===batch.id && !s.completed));
  const totalReceived=Math.min(request.servingsNeeded,request.servingsReceived+received);
  const totalAllocated=Math.max(totalReceived,request.servingsAllocated-(planned-received));
  return {...state,
    requests:state.requests.map(r=>r.id===request.id?{...r,servingsReceived:totalReceived,servingsAllocated:totalAllocated,
      receiptNote:'Confirmed '+received+' servings received.',issueReport:input.issueReport?.trim()||r.issueReport,
      status:totalReceived>=r.servingsNeeded?'Delivered':totalAllocated>=r.servingsNeeded?'Matched':totalAllocated>0?'Partially Matched':'Open'}:r),
    deliveries:state.deliveries.map(j=>j.id===job.id?{...j,stops,status:done?'Delivered':'Out for Delivery',progress:done?1:Math.min(.95,stops.filter(s=>s.completed).length/stops.length),deliveredAt:done?at:j.deliveredAt}:j),
    batches:state.batches.map(b=>b.id===batch.id?{...b,stage:stillHasBatch?'Out for delivery':'Delivered'}:b),
    drivers:state.drivers.map(d=>d.id===job.driverId && done?{...d,status:'Available',completedDeliveries:d.completedDeliveries+1}:d),
  };
}
