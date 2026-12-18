import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { Request, Response } from 'express';

const worker = fileURLToPath(new URL('./predict.py', import.meta.url));
let active = 0;
// Avoid retraining identical requests from forecast/analytics navigation. Bounded RAM, no disk.
const recent = new Map<string, { timestamp: number; result: unknown }>();
const camelize = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(camelize);
  if (value && typeof value === 'object') return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase()), camelize(item),
    ]),
  );
  return value;
};

export function kitchenForecastHandler(req: Request, res: Response) {
  const { history, input } = req.body ?? {};
  if (!Array.isArray(history) || history.length > 730 || !input || typeof input !== 'object') {
    res.status(400).json({ error: 'Provide forecast inputs and up to 730 history rows.' });
    return;
  }
  const payload = JSON.stringify({ history, input });
  const key = createHash('sha256').update(payload).digest('hex');
  const cached = recent.get(key);
  if (cached && Date.now() - cached.timestamp < 300_000) { res.json(cached.result); return; }
  if (active >= 1) {
    res.status(503).json({ error: 'Forecast service busy. Please retry.' });
    return;
  }
  active++;
  const child = spawn(process.env.PYTHON_BIN || 'python3', [worker], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, OPENBLAS_NUM_THREADS: '1', OMP_NUM_THREADS: '1', PYTHONDONTWRITEBYTECODE: '1' },
  });
  let output = '';
  let finished = false;
  const finish = (status: number, body: unknown) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    if (!res.destroyed && !res.headersSent) res.status(status).json(body);
  };
  const timer = setTimeout(() => {
    child.kill('SIGKILL');
    finish(504, { error: 'Forecast calculation timed out. Please retry.' });
  }, 60000);
  res.on('close', () => {
    if (!finished) { finished = true; clearTimeout(timer); child.kill('SIGKILL'); }
  });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    output += chunk;
    if (output.length > 1_000_000) { child.kill('SIGKILL'); finish(502, { error: 'Forecast response exceeded limit.' }); }
  });
  child.stderr.resume();
  child.stdin.on('error', () => {}); // worker may exit before it reads stdin
  child.on('error', () => finish(503, { error: 'Gradient Boosting service unavailable. Install the ML dependencies.' }));
  child.on('close', (code) => {
    active--;
    if (finished) return;
    try {
      const raw = JSON.parse(output);
      if (code === 2 && typeof raw.error === 'string') {
        finish(400, { error: raw.error });
        return;
      }
      if (code !== 0 || typeof raw.available !== 'boolean') throw new Error('Invalid model response');
      const result = camelize(raw) as Record<string, unknown>;
      if (raw.available) {
        result.modelLabel = raw.model;
        result.model = raw.model === 'Gradient boosting' ? 'boosting-ensemble' : 'weekday-baseline';
      }
      if (recent.size >= 8) recent.delete(recent.keys().next().value!);
      recent.set(key, {timestamp: Date.now(), result});
      finish(200, result);
    } catch {
      finish(503, { error: 'Gradient Boosting service unavailable. Check Python and ML dependencies.' });
    }
  });
  child.stdin.end(payload);
}
