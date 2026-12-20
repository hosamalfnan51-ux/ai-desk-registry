import fs from 'node:fs/promises';
import path from 'node:path';

const REGISTRY_PATH = path.resolve(process.cwd(), 'public/registry.json');
const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';
const MAX_LIVE_OPENROUTER_MODELS = 10;
const REQUEST_TIMEOUT_MS = 10_000;
const TODAY = new Date().toISOString().slice(0, 10);

const PALETTE = ['#4F46E5', '#0284C7', '#0D9488', '#7C3AED', '#2563EB', '#059669'];

function pickAccentColor(id) {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) {
    hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  }
  return PALETTE[hash % PALETTE.length];
}

function isStrictlyFreeModel(model) {
  if (!model || typeof model.id !== 'string' || !model.id.trim()) return false;
  if (model.id.endsWith(':free')) return true;
  return model.pricing?.prompt === '0' && model.pricing?.completion === '0';
}

async function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        'User-Agent': 'AI-Desk-OS-Registry-Bot/1.0 (+https://github.com)',
        Accept: 'text/html,application/json;q=0.9,*/*;q=0.8',
        ...(options.headers || {}),
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

async function checkUrlHealth(url) {
  try {
    let res = await fetchWithTimeout(url, { method: 'HEAD', redirect: 'follow' });
    if (res.status === 405 || res.status === 501) {
      res = await fetchWithTimeout(url, { method: 'GET', redirect: 'follow' });
    }
    if (res.status === 404 || res.status === 410) {
      return { state: 'gone', code: res.status };
    }
    if (res.status >= 200 && res.status < 400) {
      return { state: 'ok', code: res.status };
    }
    return { state: 'protected_or_temp', code: res.status };
  } catch (err) {
    return { state: 'network_error', code: err?.name || 'error' };
  }
}

function buildOpenRouterTool(model) {
  const ctxK =
    typeof model.context_length === 'number' && model.context_length > 0
      ? `${Math.round(model.context_length / 1000)}k context`
      : 'OpenRouter free tier';
  const cleanName = model.name
    ? model.name.replace(/\s*\(free\)\s*/i, '').trim()
    : model.id;

  return {
    id: `or-live-${model.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`,
    name: cleanName.includes(':free') ? cleanName : `${cleanName} (:free)`,
    category: 'open_apis',
    description: `Auto-discovered live free model on OpenRouter (${ctxK}). Model ID: ${model.id}`,
    descriptionAr: `نموذج مجاني مكتشف تلقائياً من OpenRouter (${ctxK}). المعرّف: ${model.id}`,
    url: `https://openrouter.ai/${model.id.replace(':free', '')}`,
    accessType: 'open_api',
    pricingTier: 'free_tier',
    status: 'active',
    lastVerified: TODAY,
    isCustom: false,
    desktopRecommended: false,
    accentColor: pickAccentColor(model.id),
    iconName: 'Cpu',
    source: 'openrouter_live',
    modelId: model.id,
  };
}

async function main() {
  const raw = await fs.readFile(REGISTRY_PATH, 'utf8');
  const existing = JSON.parse(raw);
  if (!Array.isArray(existing)) {
    throw new Error('public/registry.json must be a JSON array.');
  }

  const staticTools = existing.filter((t) => t.source !== 'openrouter_live');
  const oldLiveTools = existing.filter((t) => t.source === 'openrouter_live');

  for (const tool of staticTools) {
    const check = await checkUrlHealth(tool.url);
    if (check.state === 'ok') {
      tool.lastVerified = TODAY;
      if (tool.status === 'paused') tool.status = 'active';
    } else if (check.state === 'gone') {
      tool.status = 'paused';
      tool.lastVerified = TODAY;
    }
  }

  let nextLiveTools = oldLiveTools;
  try {
    const res = await fetchWithTimeout(OPENROUTER_MODELS_URL, {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`OpenRouter HTTP ${res.status}`);
    const payload = await res.json();
    const freeModels = (Array.isArray(payload.data) ? payload.data : [])
      .filter(isStrictlyFreeModel)
      .sort((a, b) => (b.context_length || 0) - (a.context_length || 0))
      .slice(0, MAX_LIVE_OPENROUTER_MODELS);
    nextLiveTools = freeModels.map(buildOpenRouterTool);
  } catch (err) {
    console.warn('OpenRouter sync skipped:', err.message);
  }

  const updated = [...staticTools, ...nextLiveTools];
  await fs.writeFile(REGISTRY_PATH, `${JSON.stringify(updated, null, 2)}\n`, 'utf8');
  console.log(`Synced ${updated.length} tools on ${TODAY}`);
}

main().catch((err) => {
  console.error('Registry sync failed:', err);
  process.exit(1);
});
