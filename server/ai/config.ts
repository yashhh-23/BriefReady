import type { ProviderName } from '../../shared/analysis.js';

export interface ProviderConfig {
  provider: ProviderName;
  apiKey: string;
  model: string;
  enabled: boolean;
}

export interface ServerAiConfig {
  providers: Record<ProviderName, ProviderConfig>;
  allowedOrigins: string[];
  dailyRequestCap: number;
}

/**
 * Load server-only provider configuration from environment variables.
 * Never logs, prints, or returns API key values outside server adapters.
 */
export function loadServerAiConfig(env: NodeJS.ProcessEnv = process.env): ServerAiConfig {
  const groqKey = (env.GROQ_API_KEY ?? '').trim();
  const groqModel = (env.GROQ_MODEL ?? 'openai/gpt-oss-20b').trim();

  const geminiKey = (env.GEMINI_API_KEY ?? '').trim();
  const geminiModel = (env.GEMINI_MODEL ?? 'gemini-2.5-flash').trim();

  const openrouterKey = (env.OPENROUTER_API_KEY ?? '').trim();
  const openrouterModel = (env.OPENROUTER_MODEL ?? '').trim();

  const allowedOrigins = (env.ALLOWED_ORIGIN ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const parsedCap = Number.parseInt(env.DAILY_AI_REQUEST_CAP ?? '200', 10);
  const dailyRequestCap = Number.isFinite(parsedCap) && parsedCap > 0 ? parsedCap : 200;

  return {
    providers: {
      groq: {
        provider: 'groq',
        apiKey: groqKey,
        model: groqModel,
        enabled: groqKey.length > 0 && groqModel.length > 0,
      },
      gemini: {
        provider: 'gemini',
        apiKey: geminiKey,
        model: geminiModel,
        enabled: geminiKey.length > 0 && geminiModel.length > 0,
      },
      openrouter: {
        provider: 'openrouter',
        apiKey: openrouterKey,
        model: openrouterModel,
        enabled: openrouterKey.length > 0 && openrouterModel.length > 0,
      },
    },
    allowedOrigins,
    dailyRequestCap,
  };
}
