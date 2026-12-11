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

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);

  // Signed-in members only: Supabase Auth confirms the session token.
  const who = await fetch(`${Deno.env.get('SUPABASE_URL')}/auth/v1/user`, {
    headers: { Authorization: req.headers.get('Authorization') ?? '', apikey: Deno.env.get('SUPABASE_ANON_KEY') ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '' },
  }).catch(() => null);
  if (!who || !who.ok) return json({ error: 'sign in required' }, 401);

  const { prompt } = await req.json().catch(() => ({}));
  if (typeof prompt !== 'string' || prompt.length === 0 || prompt.length > MAX_PROMPT) {
    return json({ error: `prompt (1-${MAX_PROMPT} chars) required` }, 400);
  }

  const failures: { provider: string; status: number }[] = [];
  for (const ask of [askGemini, askOpenRouter]) {
    const text = await ask(prompt, failures).catch(() => null);
    if (text) return json({ text });
  }
  return json({ error: 'Live writing is temporarily unavailable.', code: 'AI_PROVIDER_UNAVAILABLE', failures }, 502);
});
