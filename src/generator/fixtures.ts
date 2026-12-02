import type { GeneratedOutput } from './validate.ts';

export const validModSource =
  `import { Atom, createFs, PropertiesOnly } from 'atoms';
import { createHttpHandler, defineService } from 'atoms/app';

class Note extends Atom<Note> {
  static readonly type = 'note';
  public text = '';

  static deserialize(value: PropertiesOnly<Note>): Note {
    return Object.assign(new Note(), value);
  }
}

const store = createFs('/data');
const notes = store.collection(Note);

const service = defineService({
  name: 'app',
  description: 'A tiny notes app',
  methods: {
    ping: {
      description: 'Ping',
      schema: { type: 'object', properties: {} },
      input: () => ({}),
      handle: async () => ({ ok: true, count: await notes.count() }),
    },
  },
});

const handler = createHttpHandler({ services: [service] });
Deno.serve({ port: 8000, hostname: '0.0.0.0' }, handler);
`;

export const validReadme = `# Notes

Call \`ping\` through the runtime.
`;

export function validOutput(name = 'notes'): GeneratedOutput {
  return {
    summary: 'A tiny notes app',
    manifest: {
      description: 'A tiny notes app',
      methods: ['ping'],
    },
    files: {
      'mod.ts': validModSource,
      'README.md': validReadme.replace('# Notes', `# ${name}`),
    },
  };
}
