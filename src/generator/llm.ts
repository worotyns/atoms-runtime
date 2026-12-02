import { LlmConfig } from '../config.ts';

export interface LlmRequest {
  system: string;
  user: string;
}

export interface LlmUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  /** OpenRouter returns this in USD. */
  cost?: number;
}

export interface LlmResult {
  content: string;
  usage?: LlmUsage;
  model?: string;
}

export interface LlmClient {
  generate(request: LlmRequest): Promise<LlmResult>;
}

export class OpenRouterClient implements LlmClient {
  constructor(private readonly config: LlmConfig) {}

  async generate(request: LlmRequest): Promise<LlmResult> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.config.apiKey}`,
      'content-type': 'application/json',
    };

    if (this.config.referer) {
      headers['http-referer'] = this.config.referer;
    }
    if (this.config.title) {
      headers['x-title'] = this.config.title;
    }

    const response = await fetch(this.config.apiUrl, {
      method: 'POST',
      headers,
      signal: AbortSignal.timeout(this.config.timeoutMs),
      body: JSON.stringify({
        model: this.config.model,
        temperature: this.config.temperature,
        max_tokens: this.config.maxTokens,
        messages: [
          { role: 'system', content: request.system },
          { role: 'user', content: request.user },
        ],
      }),
    });

    const raw = await response.text();

    if (!response.ok) {
      throw new Error(
        `LLM request failed (${response.status}): ${raw.slice(0, 1000)}`,
      );
    }

    const body = JSON.parse(raw) as {
      choices?: Array<{
        message?: {
          content?: unknown;
          reasoning?: string;
        };
      }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
        cost?: number;
      };
      model?: string;
    };

    const message = body.choices?.[0]?.message;
    const content = typeof message?.content === 'string'
      ? message.content
      : Array.isArray(message?.content)
      ? message.content
        .map((part) =>
          typeof part === 'object' && part !== null &&
            typeof (part as { text?: unknown }).text === 'string'
            ? (part as { text: string }).text
            : ''
        )
        .join('')
      : '';

    if (!content.trim()) {
      throw new Error(
        `LLM returned an empty response. Raw response: ${raw.slice(0, 1500)}`,
      );
    }

    return {
      content,
      model: body.model,
      usage: {
        promptTokens: body.usage?.prompt_tokens,
        completionTokens: body.usage?.completion_tokens,
        totalTokens: body.usage?.total_tokens,
        cost: body.usage?.cost,
      },
    };
  }
}

export function parseJsonObject<T>(content: string): T {
  const cleaned = content
    .replace(/^\uFEFF/, '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    .trim();

  try {
    return JSON.parse(cleaned) as T;
  } catch {
    // The model may wrap the whole JSON in a single Markdown fence. Anchor the
    // match to the beginning/end: JSON strings may legitimately contain
    // ```bash blocks in README examples, and a non-anchored regex would cut
    // into the middle of a string.
    const fenced = cleaned.match(
      /^```(?:json)?\s*([\s\S]*?)```\s*$/i,
    );
    const text = fenced ? fenced[1].trim() : cleaned;
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');

    if (start === -1 || end === -1 || end <= start) {
      throw new Error('LLM response does not contain a JSON object');
    }

    return JSON.parse(text.slice(start, end + 1)) as T;
  }
}
