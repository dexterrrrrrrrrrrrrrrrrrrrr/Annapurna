import type { AnnaSevaState } from '../types';

// Shared workspace link uses a URL fragment, never a URL query/server log.
export function workspaceToken(): string | null {
  const token = new URLSearchParams(window.location.hash.slice(1)).get('workspace');
  return token && /^[a-f0-9]{64}$/.test(token) ? token : null;
}

const OPERATION_FIELDS = ['simClockOffsetMinutes','demoStarted','restaurants','hubs','centres','drivers','batches','requests','kitchenRequests','matches','deliveries','alarms','logs','custodyEvents','kitchenHistory','savedForecasts','eveningSim','hubPoolSim'] as const;
export type Operations = Pick<AnnaSevaState, typeof OPERATION_FIELDS[number]>;
export function getOperations(state: AnnaSevaState): Operations {
  return Object.fromEntries(OPERATION_FIELDS.map(k => [k, state[k]])) as Operations;
}
export function operationsChanged(a: AnnaSevaState,b: AnnaSevaState): boolean {
  return OPERATION_FIELDS.some(k => a[k] !== b[k]);
}
export function applyOperations(state: AnnaSevaState, ops: Operations): AnnaSevaState {
  const next = {...state};
  for (const key of OPERATION_FIELDS) {
    // eslint-free assignment with preserved field mapping
    Object.assign(next, {[key]:ops[key]});
  }
  return next;
}
export type RemoteOperations = {revision:number; snapshot:Operations|null};
export async function fetchOperations(token:string, revision:number): Promise<RemoteOperations|null> {
  const res = await fetch('/api/shared-operations?revision='+revision, {headers:{'x-annapurna-workspace':token},cache:'no-store',signal:AbortSignal.timeout(12000)});
  if (res.status === 204) return null;
  if (!res.ok) throw new Error('Shared workspace unavailable');
  return res.json();
}
export async function writeOperations(token:string, revision:number, snapshot:Operations): Promise<RemoteOperations|null> {
  const res = await fetch('/api/shared-operations', {method:'PUT',headers:{'Content-Type':'application/json','x-annapurna-workspace':token},body:JSON.stringify({revision,snapshot}),signal:AbortSignal.timeout(12000)});
  if (res.status === 409) return null;
  if (!res.ok) throw new Error('Shared workspace save failed');
  return res.json();
}
