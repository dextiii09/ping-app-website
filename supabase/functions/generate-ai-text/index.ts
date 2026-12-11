// Edge Function: generate-ai-text
// Proxies "Ping AI" prompts to the model provider so API keys never ship to
// the browser. Only signed-in members can use it: the caller's session is
// checked with Supabase Auth below (works with this project's ES256 signing
// keys), so deploy it with "Verify JWT" OFF.
//
// Providers, tried in order (any that has a key set):
//   1. Gemini      - secret GEMINI_API_KEY, optional GEMINI_MODEL
//   2. OpenRouter  - secret OPENROUTER_API_KEY, optional OPENROUTER_MODEL
// If none answers, the app falls back to its built-in text.
// (SUPABASE_URL and SUPABASE_ANON_KEY are provided automatically.)
import { serve } from 'https://deno.land/std@0.224.0/http/server.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const MAX_PROMPT = 2000;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

async function askOpenRouter(prompt: string, failures: { provider: string; status: number }[]): Promise<string | null> {
  const key = Deno.env.get('OPENROUTER_API_KEY');
  if (!key) return null;
  const models = [...new Set([Deno.env.get('OPENROUTER_MODEL') || 'openrouter/free', 'openrouter/free'])];
  for (const model of models) {
    let res: Response;
    try {
      res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${key}`,
          'Content-Type': 'application/json',
          'HTTP-Referer': 'https://pingapp.site',
          'X-Title': 'Ping',
        },
        body: JSON.stringify({ model, max_tokens: 384, messages: [{ role: 'user', content: prompt }] }),
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      failures.push({ provider: 'openrouter', status: 504 });
      continue;
    }
    if (!res.ok) {
      failures.push({ provider: 'openrouter', status: res.status });
      console.warn('Ping AI provider request failed', { provider: 'openrouter', status: res.status });
      if ([401, 402, 403, 429].includes(res.status)) return null;
      continue;
    }
    const data = await res.json();
    // Drop reasoning tags returned by some models.
    const text = String(data?.choices?.[0]?.message?.content ?? '').replace(/<think>[\s\S]*?<\/think>/gi, '');
    if (text.trim()) return text.trim();
  }
  return null;
}

async function askGemini(prompt: string, failures: { provider: string; status: number }[]): Promise<string | null> {
  const key = Deno.env.get('GEMINI_API_KEY');
  if (!key) return null;
  const model = Deno.env.get('GEMINI_MODEL') ?? 'gemini-2.5-flash';
  // Key in a header, not the URL, so it can't end up in request logs.
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { maxOutputTokens: 384 } }), signal: AbortSignal.timeout(15000) });
  if (!res.ok) { failures.push({ provider: 'gemini', status: res.status }); return null; }
  const data = await res.json();
  return data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || null;
}

const rpc = async (name: string, body: object) => {
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const res = await fetch(`${Deno.env.get('SUPABASE_URL')}/rest/v1/rpc/ping_ai_${name}`, {
    method: 'POST',
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`Ping AI queue ${name} failed (${res.status})`);
  return res.json();
};

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

type Job = { id: string; prompt: string; lease: string; attempts: number };

async function work(job: Job) {
  const failures: { provider: string; status: number }[] = [];
  let provider = 'gemini';
  const text = await askGemini(job.prompt, failures).catch(() => {
    failures.push({ provider, status: 504 });
    return null;
  });
  const retry = failures.some(f => f.status === 429) ? 65 : failures.some(f => f.status >= 500) ? 15 : 0;
  let result = text;
  if (!result && (!retry || job.attempts >= 3)) {
    provider = 'openrouter';
    result = await askOpenRouter(job.prompt, failures).catch(() => null);
  }
  await rpc('finish', {
    p_id: job.id, p_lease: job.lease, p_text: result,
    p_provider: result ? provider : null, p_retry_seconds: retry,
  });
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);

  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') return json({ error: 'invalid request' }, 400);
    if (body.action === 'work') {
      if (typeof body.token !== 'string' || !uuid.test(body.token)) return json({ error: 'invalid dispatch' }, 401);
      const jobs: Job[] = await rpc('claim', { p_token: body.token });
      await Promise.all(jobs.map(work));
      return json({ processed: jobs.length });
    }

    const who = await fetch(`${Deno.env.get('SUPABASE_URL')}/auth/v1/user`, {
      headers: { Authorization: req.headers.get('Authorization') ?? '', apikey: Deno.env.get('SUPABASE_ANON_KEY') ?? '' },
      signal: AbortSignal.timeout(8000),
    }).catch(() => null);
    if (!who || !who.ok) return json({ error: 'sign in required' }, 401);
    const { id: owner } = await who.json();

    const legacy = body.action === undefined;
    if (legacy ? body.id !== undefined : typeof body.id !== 'string' || !uuid.test(body.id)) {
      return json({ error: 'valid job ID required' }, 400);
    }
    const params = { p_owner: owner, p_id: legacy ? crypto.randomUUID() : body.id };
    if (body.action === 'status') {
      const job = await rpc('status', params);
      return job ? json(job) : json({ error: 'job not found' }, 404);
    }
    if (!legacy && body.action !== 'enqueue') return json({ error: 'invalid action' }, 400);
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
    if (!prompt || prompt.length > MAX_PROMPT) {
      return json({ error: `prompt (1-${MAX_PROMPT} chars) required` }, 400);
    }
    let job = await rpc('enqueue', { ...params, p_prompt: prompt });
    if (!job) return json({ error: 'job ID in use' }, 409);
    if (job.status === 'full') return json({ error: 'Ping AI queue is busy. Try again shortly.' }, 429);
    if (!legacy) return json(job, job.status === 'queued' ? 202 : 200);

    // Older tabs still expect a text response to a single request.
    for (let poll = 0; poll < 9 && ['queued', 'running'].includes(job?.status); poll++) {
      await pause(2000);
      job = await rpc('status', params);
    }
    if (job?.status === 'succeeded') return json({ text: job.text });
    if (job?.status === 'failed') return json({ error: 'Live writing is temporarily unavailable.' }, 502);
    return json(job, 202);
  } catch (error) {
    console.warn('Ping AI queue error', error instanceof Error ? error.message : 'unknown error');
    return json({ error: 'Ping AI is temporarily unavailable.' }, 503);
  }
});
