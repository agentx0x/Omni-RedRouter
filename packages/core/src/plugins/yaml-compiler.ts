import YAML from 'yaml';
import { z } from 'zod';
import {
  anthropicCompatible,
  defineProvider,
  openAICompatible,
  type ProviderModule,
} from '@omni/provider-sdk';

const YamlProviderSchema = z.object({
  id: z.string().min(1).regex(/^[a-z0-9-]+$/),
  name: z.string().min(1),
  aliases: z.array(z.string()).optional(),
  version: z.string().default('1.0.0'),
  description: z.string().optional(),
  extends: z.enum(['openai-compatible', 'anthropic-compatible']).default('openai-compatible'),
  baseUrl: z.string().url(),
  chatPath: z.string().optional(),
  modelsPath: z.string().optional(),
  tier: z.enum(['subscription', 'cheap', 'free', 'selfhosted', 'cloud']).default('cloud'),
  category: z.enum(['apikey', 'oauth', 'free', 'freeTier', 'selfhosted']).default('apikey'),
  color: z.string().optional(),
  website: z.string().optional(),
  signupUrl: z.string().optional(),
  capabilities: z
    .array(
      z.enum([
        'chat',
        'stream',
        'tools',
        'vision',
        'reasoning',
        'prompt_cache',
        'json_schema',
        'embeddings',
        'images',
        'tts',
        'stt',
        'video',
        'web_search',
      ])
    )
    .default(['chat', 'stream', 'tools']),
  auth: z
    .object({
      kind: z.enum(['apiKey', 'none']).default('apiKey'),
      header: z.string().optional(),
      prefix: z.string().optional(),
    })
    .default({ kind: 'apiKey' }),
  headers: z.record(z.string()).optional(),
  models: z
    .array(
      z.object({
        id: z.string(),
        name: z.string().optional(),
        family: z.string().optional(),
        contextWindow: z.number().optional(),
        maxOutputTokens: z.number().optional(),
        free: z.boolean().optional(),
        pricing: z
          .object({
            inputPerM: z.number(),
            outputPerM: z.number(),
          })
          .optional(),
      })
    )
    .default([]),
  defaultBudgets: z.array(z.any()).optional(),
});

export function compileYamlProvider(yamlText: string): ProviderModule {
  const parsed = YamlProviderSchema.parse(YAML.parse(yamlText));
  const authFields =
    parsed.auth.kind === 'none'
      ? [{ name: 'baseUrl', label: 'Base URL (optional override)', type: 'url' as const, default: parsed.baseUrl }]
      : [
          { name: 'apiKey', label: 'API Key', type: 'secret' as const, required: true, placeholder: 'sk-...' },
          { name: 'baseUrl', label: 'Base URL', type: 'url' as const, default: parsed.baseUrl },
        ];

  const baseUrlFn = (ctx: { credential: Record<string, unknown> }) =>
    String(ctx.credential.baseUrl || parsed.baseUrl);

  const adapter =
    parsed.extends === 'anthropic-compatible'
      ? anthropicCompatible({
          baseUrl: baseUrlFn,
          messagesPath: parsed.chatPath,
          authHeader: parsed.auth.header,
          authPrefix: parsed.auth.prefix,
          headers: parsed.headers ? () => parsed.headers! : undefined,
        })
      : openAICompatible({
          baseUrl: baseUrlFn,
          chatPath: parsed.chatPath,
          modelsPath: parsed.modelsPath,
          authHeader: parsed.auth.header,
          authPrefix: parsed.auth.prefix,
          headers: parsed.headers ? () => parsed.headers! : undefined,
        });

  return defineProvider({
    manifest: {
      id: parsed.id,
      name: parsed.name,
      aliases: parsed.aliases,
      version: parsed.version,
      description: parsed.description,
      tier: parsed.tier,
      category: parsed.category,
      color: parsed.color,
      website: parsed.website,
      signupUrl: parsed.signupUrl,
      capabilities: parsed.capabilities,
      authModes: [parsed.auth.kind],
      authFields,
      defaultBudgets: parsed.defaultBudgets,
    },
    source: 'yaml',
    staticModels: parsed.models,
    ...adapter,
  });
}
