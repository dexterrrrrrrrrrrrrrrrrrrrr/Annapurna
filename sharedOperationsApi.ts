import { createHash, timingSafeEqual } from 'node:crypto';
import type { Request, Response } from 'express';

export async function sharedOperationsHandler(req:Request,res:Response) {
  res.set('Cache-Control','no-store');
  const token = req.get('x-annapurna-workspace') || '';
  const expected = process.env.ANNAPURNA_WORKSPACE_HASH || '';
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key || !/^[a-f0-9]{64}$/.test(expected)) return res.status(503).json({error:'Shared workspace not configured'});
  const digest = createHash('sha256').update(token).digest('hex');
  if (!/^[a-f0-9]{64}$/.test(token) || !timingSafeEqual(Buffer.from(expected),Buffer.from(digest))) return res.status(403).json({error:'Private workspace required'});
  const revision = Number(req.method === 'PUT' ? req.body?.revision : req.query.revision ?? -1);
  if (!Number.isSafeInteger(revision) || revision < (req.method === 'PUT' ? 0 : -1)) return res.status(400).json({error:'Invalid revision'});
  const endpoint = new URL('/rest/v1/annapurna_operations',url);
  endpoint.searchParams.set('workspace_id','eq.'+digest);
  endpoint.searchParams.set('select','revision,snapshot');
  endpoint.searchParams.set('revision',(req.method==='PUT' ? 'eq.' : 'neq.')+revision);
  const headers: Record<string,string> = {apikey:key,'x-annapurna-workspace':token,'Content-Type':'application/json',Prefer:'return=representation'};
  try {
    let body: string|undefined;
    if (req.method==='PUT') {
      const snap = req.body?.snapshot;
      if (!snap || !['restaurants','hubs','centres','drivers','batches','requests','matches','deliveries','logs','alarms'].every(k=>Array.isArray(snap[k])) || Buffer.byteLength(JSON.stringify(snap)) > 1300000) return res.status(400).json({error:'Invalid or oversized operations snapshot'});
      body=JSON.stringify({revision:revision+1,snapshot:snap});
    }
    const response=await fetch(endpoint,{method:req.method==='PUT'?'PATCH':'GET',headers,body,signal:AbortSignal.timeout(10000)});
    if (!response.ok) return res.status(502).json({error:'Workspace database unavailable'});
    const rows=await response.json() as unknown[];
    if (!rows.length) return res.status(req.method==='PUT'?409:204).end();
    return res.json(rows[0]);
  }catch {return res.status(503).json({error:'Workspace database unavailable'});}
}
