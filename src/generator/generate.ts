import { RuntimeManifest } from '../atoms/app.ts';
import { LlmClient, LlmUsage, parseJsonObject } from './llm.ts';
import {
  buildCreateUserPrompt,
  buildIterateUserPrompt,
  SYSTEM_PROMPT,
} from './prompt.ts';
import { GeneratedOutput, validateGeneratedOutput } from './validate.ts';
import {
  renderDenoJson,
  renderDockerfile,
  renderFallbackReadme,
} from './templates.ts';

export interface PreviousApp {
  mod: string;
  readme: string;
  manifest: RuntimeManifest;
}

export interface GenerateAppOptions {
  name: string;
  request: string;
  atomsRef: string;
  llm: LlmClient;
  previous?: PreviousApp;
  maxRepairs?: number;
}

export interface GeneratedApp {
  files: Record<string, string>;
  manifest: RuntimeManifest;
  summary: string;
  model: string;
  usage?: LlmUsage;
}

function normalizeOutput(
  parsed: GeneratedOutput,
  name: string,
): GeneratedOutput {
  const rawManifest = parsed.manifest as
    | { description?: unknown; methods?: unknown }
    | undefined;

  const methods = Array.isArray(rawManifest?.methods)
    ? rawManifest.methods
      .map((method) => {
        if (typeof method === 'string') return method;
        if (
          typeof method === 'object' && method !== null &&
          typeof (method as { name?: unknown }).name === 'string'
        ) {
          return (method as { name: string }).name;
        }
        return undefined;
      })
      .filter((method): method is string => typeof method === 'string')
    : [];

  return {
    summary: typeof parsed.summary === 'string' ? parsed.summary : '',
    manifest: {
      description: typeof rawManifest?.description === 'string'
        ? rawManifest.description
        : name,
      methods,
    },
    files: Object.fromEntries(
      Object.entries(parsed.files ?? {})
        .filter((entry): entry is [string, string] =>
          typeof entry[1] === 'string'
        ),
    ),
  };
}

export async function generateApp(
  options: GenerateAppOptions,
): Promise<GeneratedApp> {
  const maxRepairs = options.maxRepairs ?? 2;
  const initialPrompt = options.previous
    ? buildIterateUserPrompt({
      name: options.name,
      request: options.request,
      atomsRef: options.atomsRef,
      currentMod: options.previous.mod,
      currentReadme: options.previous.readme,
      currentManifest: options.previous.manifest,
    })
    : buildCreateUserPrompt({
      name: options.name,
      request: options.request,
      atomsRef: options.atomsRef,
    });

  let userPrompt = initialPrompt;
  let lastErrors: string[] = [];

  for (let attempt = 0; attempt <= maxRepairs; attempt++) {
    const result = await options.llm.generate({
      system: SYSTEM_PROMPT,
      user: userPrompt,
    });

    let parsed: GeneratedOutput;

    try {
      parsed = parseJsonObject<GeneratedOutput>(result.content);
    } catch (error) {
      lastErrors = [
        `${
          error instanceof Error ? error.message : 'Invalid JSON response'
        }; response starts: ${result.content.slice(0, 300)}`,
      ];
      userPrompt = `${initialPrompt}

Your previous response was not valid JSON. Return ONLY the JSON object.

Errors:
${lastErrors.join('\n')}`;
      continue;
    }

    const output = normalizeOutput(parsed, options.name);
    const validation = validateGeneratedOutput(output);

    if (!validation.ok) {
      lastErrors = validation.errors;
      userPrompt = `${initialPrompt}

Your previous response was rejected by the atoms-runtime validator.

Errors:
${lastErrors.map((error) => `- ${error}`).join('\n')}

Return a corrected JSON object. Do not add files other than mod.ts and
README.md. Remember: only imports from 'atoms', 'atoms/app' and
'atoms/stream' are allowed.`;
      continue;
    }

    const files: Record<string, string> = {
      ...output.files,
      'deno.json': renderDenoJson(options.atomsRef),
      Dockerfile: renderDockerfile(),
    };

    if (!files['README.md']) {
      files['README.md'] = renderFallbackReadme(
        options.name,
        output.manifest.methods,
      );
    }

    return {
      files,
      manifest: output.manifest,
      summary: output.summary || output.manifest.description,
      model: result.model ?? '',
      usage: result.usage,
    };
  }

  throw new Error(
    `LLM did not produce a valid app after ${maxRepairs + 1} attempts:\n` +
      lastErrors.map((error) => `- ${error}`).join('\n'),
  );
}
