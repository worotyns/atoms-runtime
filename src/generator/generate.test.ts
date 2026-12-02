import { assert, assertEquals, assertRejects } from 'asserts';
import { generateApp } from './generate.ts';
import { LlmClient, LlmRequest, parseJsonObject } from './llm.ts';
import { validModSource, validOutput } from './fixtures.ts';

class MockLlm implements LlmClient {
  calls: LlmRequest[] = [];

  constructor(private readonly responses: string[]) {}

  generate(request: LlmRequest) {
    this.calls.push(request);
    const content = this.responses.shift();
    if (!content) throw new Error('No mock response left');

    return Promise.resolve({
      content,
      model: 'mock-model',
      usage: { totalTokens: 10 },
    });
  }
}

Deno.test('parseJsonObject tolerates markdown fences inside a README string', () => {
  const content = JSON.stringify({
    files: {
      'README.md': 'Run this:\n\n```bash\ncurl ...\n```\n',
    },
  });
  const parsed = parseJsonObject<{ files: { 'README.md': string } }>(content);

  assert(parsed.files['README.md'].includes('```bash'));
});

Deno.test('generateApp composes runtime files from valid output', async () => {
  const llm = new MockLlm([JSON.stringify(validOutput())]);

  const generated = await generateApp({
    name: 'notes',
    request: 'A notes app with a ping method',
    atomsRef: 'deadbeef',
    llm,
    maxRepairs: 0,
  });

  assertEquals(generated.manifest.methods, ['ping']);
  assertEquals(generated.model, 'mock-model');
  assert(generated.files['mod.ts'].includes("createFs('/data')"));
  assert(generated.files['deno.json'].includes('deadbeef'));
  assert(generated.files['Dockerfile'].includes('denoland/deno'));
  assertEquals(llm.calls.length, 1);
});

Deno.test('generateApp repairs a rejected response', async () => {
  const invalid = {
    ...validOutput(),
    files: {
      'mod.ts': `${validModSource}\nimport x from 'https://evil.test/x.ts';`,
      'README.md': '# Notes',
    },
  };
  const llm = new MockLlm([
    JSON.stringify(invalid),
    JSON.stringify(validOutput()),
  ]);

  const generated = await generateApp({
    name: 'notes',
    request: 'A notes app',
    atomsRef: 'deadbeef',
    llm,
    maxRepairs: 1,
  });

  assertEquals(generated.manifest.methods, ['ping']);
  assertEquals(llm.calls.length, 2);
  assert(llm.calls[1].user.includes('rejected'));
});

Deno.test('generateApp fails after repair budget is exhausted', async () => {
  const invalid = {
    ...validOutput(),
    files: {
      'mod.ts': `${validModSource}\nimport x from 'npm:left-pad';`,
      'README.md': '# Notes',
    },
  };
  const llm = new MockLlm([JSON.stringify(invalid)]);

  await assertRejects(
    () =>
      generateApp({
        name: 'notes',
        request: 'A notes app',
        atomsRef: 'deadbeef',
        llm,
        maxRepairs: 0,
      }),
    Error,
    'did not produce a valid app',
  );
});
