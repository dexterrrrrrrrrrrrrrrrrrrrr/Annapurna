import test from 'node:test';
import assert from 'node:assert/strict';
import { parseKitchenCsv, mergeKitchenHistory, exportKitchenCsv } from './kitchenHistory';
const header = 'day,prepared,consumed,footfall,rain_mm,event_scale,holiday';
test('CSV accepts quoted values and BOM and rejects invalid dates, blank values and negative footfall', () => {
  const parsed = parseKitchenCsv('\uFEFF' + header + '\n"2026-12-10","100","80","90","0","1","false"\n2026-02-30,100,80,90,0,1,0\n2026-12-11,100,80,-1,0,1,0\n2026-12-12,100,,90,0,1,0');
  assert.equal(parsed.rows.length,1);
  assert.equal(parsed.errors.length,3);
  assert.equal(parsed.rows[0].consumed,80);
  assert.equal(parsed.rows[0].holiday,false);
});
test('actual CSV replaces synthetic rows, preserves actual dates and deduplicates updates', () => {
  const samples = parseKitchenCsv(header+'\n2026-12-01,100,80,90,0,1,0',true).rows;
  const actual = parseKitchenCsv(header+'\n2026-12-10,120,90,100,0,1,0').rows;
  const next = mergeKitchenHistory(samples, actual);
  assert.deepEqual(next,actual);
  const corrected = parseKitchenCsv(header+'\n2026-12-10,125,95,100,0,1,0\n2026-12-11,110,90,100,0,1,0').rows;
  const merged = mergeKitchenHistory(next,corrected);
  assert.equal(merged.length,2);
  assert.equal(merged[0].prepared,125);
  assert.deepEqual(parseKitchenCsv(exportKitchenCsv(merged)).rows,merged);
});
