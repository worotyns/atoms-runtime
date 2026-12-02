import { createRpcRouter, defineService } from 'atoms/app';
import { validModSource } from '../src/generator/fixtures.ts';
import { parseJsonObject } from '../src/generator/llm.ts';
import { validateModSource } from '../src/generator/validate.ts';

const sampleResponse = JSON.stringify({
  summary: 'bench',
  manifest: { description: 'bench', methods: ['ping'] },
  files: {
    'mod.ts': validModSource,
    'README.md': '# bench\n\n```bash\ncurl ...\n```\n',
  },
});

const service = defineService({
  name: 'bench',
  methods: {
    ping: {
      handle: () => ({ ok: true }),
    },
  },
});

const router = createRpcRouter([service]);
const context = { actor: 'bench', scopes: [] as string[] };

Deno.bench('validator: atoms-only mod.ts', () => {
  validateModSource(validModSource);
});

Deno.bench('parser: LLM JSON with README fences', () => {
  parseJsonObject(sampleResponse);
});

Deno.bench('rpc: dispatch one method', async () => {
  await router(
    { service: 'bench', method: 'ping', args: {} },
    context,
  );
});
