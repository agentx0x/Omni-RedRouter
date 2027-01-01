import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ProviderModule } from '@omni/provider-sdk';
import { compileYamlProvider } from './yaml-compiler.ts';
import type { OmniEventBus } from '../events/event-bus.ts';

export interface PluginEntry {
  module: ProviderModule;
  sourcePath?: string;
  loadedAt: number;
  versionTag: number;
}

export interface PluginLoadError {
  file: string;
  error: string;
  ts: number;
}

export class PluginRegistry {
  private readonly providers = new Map<string, PluginEntry>();
  private readonly aliasMap = new Map<string, string>();
  private readonly loadErrors: PluginLoadError[] = [];
  private versionCounter = 0;
  private watchers: fs.FSWatcher[] = [];
  private readonly eventBus?: OmniEventBus;

  constructor(eventBus?: OmniEventBus) {
    this.eventBus = eventBus;
  }

  register(mod: ProviderModule, sourcePath?: string): void {
    const versionTag = ++this.versionCounter;
    this.providers.set(mod.manifest.id, {
      module: mod,
      sourcePath,
      loadedAt: Date.now(),
      versionTag,
    });
    this.aliasMap.set(mod.manifest.id, mod.manifest.id);
    for (const alias of mod.manifest.aliases ?? []) {
      this.aliasMap.set(alias, mod.manifest.id);
    }
    this.eventBus?.emit({
      type: 'plugin.reloaded',
      ts: Date.now(),
      providerId: mod.manifest.id,
      status: 'loaded',
    });
  }

  resolveId(idOrAlias: string): string | undefined {
    return this.aliasMap.get(idOrAlias);
  }

  get(idOrAlias: string): ProviderModule | undefined {
    const id = this.aliasMap.get(idOrAlias);
    return id ? this.providers.get(id)?.module : undefined;
  }

  getEntry(idOrAlias: string): PluginEntry | undefined {
    const id = this.aliasMap.get(idOrAlias);
    return id ? this.providers.get(id) : undefined;
  }

  unregister(idOrAlias: string): PluginEntry | null {
    const id = this.aliasMap.get(idOrAlias) ?? idOrAlias;
    const entry = this.providers.get(id);
    if (!entry) return null;
    this.providers.delete(id);
    for (const [alias, targetId] of this.aliasMap.entries()) {
      if (targetId === id) {
        this.aliasMap.delete(alias);
      }
    }
    this.eventBus?.emit({
      type: 'plugin.reloaded',
      ts: Date.now(),
      providerId: id,
      status: 'unloaded',
    });
    return entry;
  }

  list(): PluginEntry[] {
    return Array.from(this.providers.values());
  }

  getErrors(): PluginLoadError[] {
    return [...this.loadErrors];
  }

  async loadDirectory(dirPath: string): Promise<{ loaded: string[]; errors: PluginLoadError[] }> {
    const loaded: string[] = [];
    const errors: PluginLoadError[] = [];
    if (!fs.existsSync(dirPath)) return { loaded, errors };

    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isFile() && (entry.name.endsWith('.provider.yaml') || entry.name.endsWith('.provider.yml'))) {
        try {
          const text = fs.readFileSync(fullPath, 'utf8');
          const mod = compileYamlProvider(text);
          this.register(mod, fullPath);
          loaded.push(mod.manifest.id);
        } catch (e) {
          const err: PluginLoadError = { file: fullPath, error: e instanceof Error ? e.message : String(e), ts: Date.now() };
          this.loadErrors.push(err);
          errors.push(err);
        }
      } else if (entry.isFile() && (entry.name.endsWith('.provider.mjs') || entry.name.endsWith('.provider.js'))) {
        try {
          const url = `${pathToFileURL(fullPath).href}?v=${Date.now()}`;
          const imported = (await import(url)) as { default?: ProviderModule };
          if (!imported.default?.manifest?.id) {
            throw new Error('Module default export must be a valid ProviderModule');
          }
          imported.default.source = 'plugin';
          this.register(imported.default, fullPath);
          loaded.push(imported.default.manifest.id);
        } catch (e) {
          const err: PluginLoadError = { file: fullPath, error: e instanceof Error ? e.message : String(e), ts: Date.now() };
          this.loadErrors.push(err);
          errors.push(err);
        }
      }
    }
    return { loaded, errors };
  }

  watchDirectory(dirPath: string): void {
    if (!fs.existsSync(dirPath)) {
      fs.mkdirSync(dirPath, { recursive: true });
    }
    let timer: NodeJS.Timeout | null = null;
    const watcher = fs.watch(dirPath, () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void this.loadDirectory(dirPath);
      }, 250);
    });
    this.watchers.push(watcher);
  }

  close(): void {
    for (const w of this.watchers) w.close();
    this.watchers = [];
  }
}
