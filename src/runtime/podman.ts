import {
  BuildOptions,
  ContainerRuntime,
  RunningContainer,
  RunOptions,
} from './container.ts';

interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

async function exec(binary: string, args: string[]): Promise<CommandResult> {
  const command = new Deno.Command(binary, {
    args,
    stdout: 'piped',
    stderr: 'piped',
  });
  const result = await command.output();
  const decoder = new TextDecoder();

  return {
    code: result.code,
    stdout: decoder.decode(result.stdout).trim(),
    stderr: decoder.decode(result.stderr).trim(),
  };
}

function failure(what: string, result: CommandResult): Error {
  const output = [result.stderr, result.stdout].filter(Boolean).join('\n');
  return new Error(`${what} failed (${result.code}):\n${output.slice(-4000)}`);
}

export class CliContainerRuntime implements ContainerRuntime {
  constructor(public readonly name: 'podman' | 'docker') {}

  async available(): Promise<boolean> {
    try {
      const result = await exec(this.name, ['info']);
      return result.code === 0;
    } catch {
      return false;
    }
  }

  async build(options: BuildOptions): Promise<void> {
    const result = await exec(this.name, [
      'build',
      '--tag',
      options.image,
      options.directory,
    ]);

    if (result.code !== 0) throw failure('Container build', result);
  }

  async run(options: RunOptions): Promise<RunningContainer> {
    const result = await exec(this.name, [
      'run',
      '--detach',
      '--rm',
      '--name',
      options.name,
      '--publish',
      `127.0.0.1::${options.appPort}`,
      '--volume',
      `${options.dataDir}:/data`,
      '--memory',
      options.memory,
      '--cpus',
      options.cpus,
      '--security-opt',
      'no-new-privileges',
      '--cap-drop',
      'ALL',
      '--init',
      ...Object.entries(options.env ?? {}).flatMap(([key, value]) => [
        '--env',
        `${key}=${value}`,
      ]),
      options.image,
    ]);

    if (result.code !== 0) throw failure('Container run', result);

    const portResult = await exec(this.name, [
      'port',
      options.name,
      `${options.appPort}/tcp`,
    ]);

    if (portResult.code !== 0) {
      await this.stop(options.name);
      throw failure('Container port lookup', portResult);
    }

    const portLine = portResult.stdout.split('\n')[0] ?? '';
    const hostPort = Number(portLine.slice(portLine.lastIndexOf(':') + 1));

    if (!Number.isInteger(hostPort) || hostPort <= 0) {
      await this.stop(options.name);
      throw new Error(`Cannot parse container port from "${portLine}"`);
    }

    const inspect = await exec(this.name, [
      'inspect',
      '--format',
      '{{.Id}}',
      options.name,
    ]);

    return {
      id: inspect.stdout,
      name: options.name,
      hostPort,
    };
  }

  async stop(name: string): Promise<void> {
    await exec(this.name, ['stop', '--time', '2', name]).catch(() => {});
    await exec(this.name, ['rm', '--force', name]).catch(() => {});
  }

  async logs(name: string, tail = 200): Promise<string> {
    const result = await exec(this.name, [
      'logs',
      '--tail',
      String(tail),
      name,
    ]);

    return [result.stdout, result.stderr].filter(Boolean).join('\n');
  }
}

export function createContainerRuntime(
  name: 'podman' | 'docker',
): ContainerRuntime {
  return new CliContainerRuntime(name);
}
