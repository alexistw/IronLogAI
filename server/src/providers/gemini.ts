import {
  ChatRequest,
  ChatResult,
  ProviderAdapter,
  ProviderConfig,
  ProviderError,
  postJson,
} from './types';

const API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

/**
 * Gemini 4 ignores temperature / top_p / top_k and defaults to HIGH thinking,
 * whose reasoning tokens count against maxOutputTokens. Pinning MEDIUM keeps
 * latency in line with what 3.8 Flash's default gave us.
 * (thinkingBudget and MINIMAL are 400s on this generation.)
 */
const GEMINI_4 = /^gemini-4-/;

/**
 * Extra output tokens reserved for Gemini 4's reasoning. Even at MEDIUM it can
 * spend the task's whole cap thinking and return an empty MAX_TOKENS answer.
 * The visible reply is still bounded by the prompt's word limit.
 */
const GEMINI_4_THINKING_HEADROOM = 8192;

export const geminiAdapter: ProviderAdapter = {
  name: 'gemini',
  // Use a stable production model; preview endpoints are more prone to capacity errors.
  defaultModel: 'gemini-4-hydrogen',
  apiKeyEnvVar: 'GEMINI_API_KEY',

  async complete(request: ChatRequest, config: ProviderConfig): Promise<ChatResult> {
    const model = config.model;
    const isGemini4 = GEMINI_4.test(model);

    const body: Record<string, unknown> = {
      // Gemini calls the assistant turn "model".
      contents: request.messages.map(m => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      })),
      generationConfig: {
        maxOutputTokens: isGemini4 ? request.maxTokens + GEMINI_4_THINKING_HEADROOM : request.maxTokens,
        ...(isGemini4
          ? { thinkingConfig: { thinkingLevel: 'MEDIUM' } }
          : request.temperature !== undefined
            ? { temperature: request.temperature }
            : {}),
      },
    };

    if (request.system) {
      body.systemInstruction = { parts: [{ text: request.system }] };
    }

    const url = config.baseUrl ?? `${API_BASE}/${encodeURIComponent(model)}:generateContent`;

    const data = await postJson('gemini', url, { 'x-goog-api-key': config.apiKey }, body, {
      deadline: request.deadline,
    });

    if (data?.promptFeedback?.blockReason) {
      throw new ProviderError(
        `Request blocked (${data.promptFeedback.blockReason})`,
        'gemini',
        422,
        false
      );
    }

    const candidate = data?.candidates?.[0];
    const text = Array.isArray(candidate?.content?.parts)
      ? candidate.content.parts
          .map((part: any) => (typeof part?.text === 'string' ? part.text : ''))
          .join('')
      : '';

    if (!text.trim()) {
      // An empty body with one of these finish reasons is a deterministic
      // outcome, not a blip — retrying it just pays for the same answer again.
      const finish = candidate?.finishReason;
      const deterministic = finish === 'MAX_TOKENS' || finish === 'SAFETY' || finish === 'RECITATION';
      // MAX_TOKENS is specific to this model's token use, though, so a
      // different model in the chain may still answer.
      throw new ProviderError(
        `Empty response from Gemini${finish ? ` (${finish})` : ''}`,
        'gemini',
        deterministic ? 422 : 502,
        !deterministic,
        undefined,
        'EMPTY_RESPONSE',
        finish === 'MAX_TOKENS'
      );
    }

    return { text, provider: 'gemini', model };
  },
};
