import { describe, expect, it } from 'vitest';
import { PluginRegistry } from '@omni/core';
import { registerBuiltinProviders } from '../src/index.ts';

describe('@omni/providers-builtin', () => {
  it('registers WorkBuddy, Inferway, and all built-in 9Router providers cleanly', () => {
    const reg = new PluginRegistry();
    const count = registerBuiltinProviders(reg);
    expect(count).toBeGreaterThanOrEqual(100);
    expect(reg.get('workbuddy')?.manifest.id).toBe('workbuddy');
    expect(reg.get('inferway')?.manifest.id).toBe('inferway');
    expect(reg.get('searxng')?.manifest.id).toBe('searxng');
    expect(reg.get('cursor')?.manifest.id).toBe('cursor');
    expect(reg.get('selfhosted-stt')?.manifest.id).toBe('selfhosted-stt');
    expect(reg.get('wb')?.manifest.id).toBe('workbuddy');
    expect(reg.get('inferway')?.manifest.id).toBe('inferway');
    expect(reg.get('iw')?.manifest.id).toBe('inferway');
    expect(reg.get('openrouter')?.manifest.id).toBe('openrouter');
    expect(reg.get('amd-tokenlab')?.manifest.id).toBe('amd-tokenlab');
    expect(reg.get('tokenlab')?.manifest.id).toBe('amd-tokenlab');
    expect(reg.get('amd')?.manifest.id).toBe('amd-tokenlab');
    expect(reg.get('amd-tokenlab')?.manifest.website).toBe('https://notebooks.amd.com/tokenlab');
    expect(reg.get('selfhosted-openai')?.manifest.id).toBe('selfhosted-openai');
  });
});
