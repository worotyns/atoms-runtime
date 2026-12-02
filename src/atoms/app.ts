import { Atom, PropertiesOnly } from 'atoms';

export type VersionStatus = 'queued' | 'building' | 'ready' | 'failed';
export type DeploymentStatus = 'starting' | 'running' | 'stopped' | 'failed';

export interface RuntimeManifest {
  description: string;
  methods: string[];
}

export class RuntimeApp extends Atom<RuntimeApp> {
  static readonly type = 'runtime-app';

  public name = '';
  public description = '';
  public latestVersion = 0;
  public activeVersion?: number;
  public forkedFrom?: string;
  public sourceVersion?: number;
  public dataMode?: 'copy' | 'empty' | 'none';
  public createdAt: Date = new Date();
  public updatedAt: Date = new Date();

  static deserialize(value: PropertiesOnly<RuntimeApp>): RuntimeApp {
    return Object.assign(new RuntimeApp(), value);
  }
}

export class RuntimeAppVersion extends Atom<RuntimeAppVersion> {
  static readonly type = 'runtime-app-version';

  public app = '';
  public version = 0;
  public prompt = '';
  public files: Record<string, string> = {};
  public manifest: RuntimeManifest = { description: '', methods: [] };
  public atomsRef = '';
  public model = '';
  public status: VersionStatus = 'building';
  public image?: string;
  public error?: string;
  public parentVersion?: number;
  public sourceApp?: string;
  public sourceVersion?: number;
  public usage?: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
    cost?: number;
  };
  public createdAt: Date = new Date();
  public updatedAt: Date = new Date();

  static deserialize(
    value: PropertiesOnly<RuntimeAppVersion>,
  ): RuntimeAppVersion {
    return Object.assign(new RuntimeAppVersion(), value);
  }
}

export class RuntimeDeployment extends Atom<RuntimeDeployment> {
  static readonly type = 'runtime-deployment';

  public app = '';
  public version = 0;
  public containerName = '';
  public containerId = '';
  public hostPort = 0;
  public image = '';
  public status: DeploymentStatus = 'starting';
  public createdAt: Date = new Date();
  public updatedAt: Date = new Date();
  public stoppedAt?: Date;

  static deserialize(
    value: PropertiesOnly<RuntimeDeployment>,
  ): RuntimeDeployment {
    return Object.assign(new RuntimeDeployment(), value);
  }
}
