import type { RateOverflowAction } from '@omni/provider-sdk';
import type { BudgetEngine } from '../budget/budget-engine.ts';
import type { PluginRegistry } from '../plugins/registry.ts';
import type { CircuitBreakerMap } from './circuit-breaker.ts';

export type RoutingStrategy =
  | 'priority'
  | 'round-robin'
  | 'weighted'
  | 'least-used'
  | 'quota-aware'
  | 'fill-first'
  | 'latency-aware'
  | 'cost-optimized';

export interface RouteConnection {
  id: string;
  providerId: string;
  label: string;
  priority: number;
  enabled: boolean;
  status: string;
  credential: Record<string, unknown>;
  settings: Record<string, unknown>;
  disabledModels?: string[];
}

export interface RouteComboStep {
  id: string;
  target: string; // "provider/model" or "provider:*"
  strategy?: string;
  failoverOn?: string[];
}

export interface RouteCombo {
  id: string;
  name: string;
  strategy: string;
  stickySession: boolean;
  continuationMode: 'off' | 'text-only' | 'full';
  steps: RouteComboStep[];
}

export interface RouteCandidate {
  connection: RouteConnection;
  providerId: string;
  model: string;
  stepIndex: number;
  reason?: string;
  queuedWaitMs?: number;
  overflow?: RateOverflowAction;
}

export interface PlanResult {
  candidates: RouteCandidate[];
  skipped: Array<{ connectionId: string; providerId: string; model: string; reason: string }>;
  continuationMode: 'off' | 'text-only' | 'full';
}

export class RoutePlanner {
  private readonly rrIndex = new Map<string, number>();
  private readonly sessionPins = new Map<string, { connectionId: string; lastSeen: number }>();
  private readonly latencyEwma = new Map<string, number>();

  recordLatency(connectionId: string, ttftMs: number): void {
    const prev = this.latencyEwma.get(connectionId);
    this.latencyEwma.set(connectionId, prev == null ? ttftMs : prev * 0.7 + ttftMs * 0.3);
  }

  pinSession(sessionId: string, connectionId: string): void {
    this.sessionPins.set(sessionId, { connectionId, lastSeen: Date.now() });
    if (this.sessionPins.size > 5000) {
      const oldest = this.sessionPins.keys().next().value;
      if (oldest) this.sessionPins.delete(oldest);
    }
  }

  buildPlan(params: {
    requestedModel: string;
    connections: RouteConnection[];
    combos: RouteCombo[];
    aliases?: Record<string, string>;
    registry: PluginRegistry;
    budget: BudgetEngine;
    breakers: CircuitBreakerMap;
    sessionId?: string;
    apiKeyId?: string;
    endpointId?: string;
    disabledAccountModels?: Set<string>;
    now?: number;
  }): PlanResult {
    const now = params.now ?? Date.now();
    const resolvedName = params.aliases?.[params.requestedModel] ?? params.requestedModel;

    // Check if resolvedName is a combo ("combo/name" or direct combo name)
    const comboName = resolvedName.startsWith('combo/') ? resolvedName.slice(6) : resolvedName;
    const combo = params.combos.find((c) => c.name === comboName || c.id === comboName);

    const steps: RouteComboStep[] = combo
      ? combo.steps
      : [{ id: 'direct', target: resolvedName, strategy: 'priority' }];

    const continuationMode = combo?.continuationMode ?? 'full';
    const candidates: RouteCandidate[] = [];
    const skipped: PlanResult['skipped'] = [];
    const seenKeys = new Set<string>();

    for (let stepIdx = 0; stepIdx < steps.length; stepIdx++) {
      const step = steps[stepIdx]!;
      const { providerId, model } = this.parseTarget(step.target, params.registry);
      const matchingConns = params.connections.filter((c) => c.providerId === providerId);
      const strategy = (step.strategy ?? combo?.strategy ?? 'priority') as RoutingStrategy;
      const ordered = this.orderConnections(matchingConns, `${providerId}:${model}`, model, strategy, params.budget, now);
      const stepCandidates: RouteCandidate[] = [];

      for (const conn of ordered) {
        const dedupKey = `${conn.id}::${model}`;
        if (seenKeys.has(dedupKey)) continue;
        seenKeys.add(dedupKey);

        if (!conn.enabled || conn.status === 'disabled') {
          skipped.push({ connectionId: conn.id, providerId, model, reason: 'Disabled' });
          continue;
        }
        const modelDisabledOnAccount =
          (conn.disabledModels && conn.disabledModels.includes(model)) ||
          Boolean(params.disabledAccountModels?.has(`${conn.id}::${model}`));
        if (modelDisabledOnAccount) {
          skipped.push({
            connectionId: conn.id,
            providerId,
            model,
            reason: 'Model disabled on account',
          });
          continue;
        }
        if (!params.breakers.canExecute(conn.id, model, now)) {
          const st = params.breakers.getState(conn.id, model);
          skipped.push({
            connectionId: conn.id,
            providerId,
            model,
            reason: `Circuit open (${st?.lastErrorClass ?? 'cooldown'})`,
          });
          continue;
        }
        const candidateScopes = [
          `account:${conn.id}`,
          `account_model:${conn.id}::${model}`,
          `provider:${providerId}`,
          `model:${providerId}/${model}`,
          'global:*',
        ];
        if (params.apiKeyId) candidateScopes.push(`apikey:${params.apiKeyId}`);
        if (params.endpointId) candidateScopes.push(`endpoint:${params.endpointId}`);
        const capCheck = params.budget.isHardCapped(candidateScopes, now, { allowQueued: true });
        if (capCheck.capped) {
          skipped.push({
            connectionId: conn.id,
            providerId,
            model,
            reason: `Hard limit reached: ${capCheck.reason ?? capCheck.scopeKey ?? 'budget'}`,
          });
          continue;
        }
        stepCandidates.push({
          connection: conn,
          providerId,
          model,
          stepIndex: stepIdx,
          queuedWaitMs: capCheck.queuedWaitMs ?? 0,
          overflow: capCheck.overflow,
        });
      }

      // Within the same step, prefer immediately ready accounts over temporarily paced failover_then_queue accounts
      // (while preserving strict order for `overflow: 'queue'` accounts).
      if (stepCandidates.length > 1) {
        const readyOrStrict: RouteCandidate[] = [];
        const pacedFailover: RouteCandidate[] = [];
        for (const c of stepCandidates) {
          if ((c.queuedWaitMs ?? 0) > 0 && c.overflow !== 'queue') {
            pacedFailover.push(c);
          } else {
            readyOrStrict.push(c);
          }
        }
        pacedFailover.sort((a, b) => (a.queuedWaitMs ?? 0) - (b.queuedWaitMs ?? 0));
        candidates.push(...readyOrStrict, ...pacedFailover);
      } else {
        candidates.push(...stepCandidates);
      }
    }

    // Apply sticky session affinity if enabled (skip pinning if the pinned account is currently paced while an immediate slot exists)
    if (params.sessionId && (combo?.stickySession ?? true)) {
      const pin = this.sessionPins.get(params.sessionId);
      if (pin) {
        const idx = candidates.findIndex((c) => c.connection.id === pin.connectionId);
        const pinnedCand = idx > 0 ? candidates[idx] : undefined;
        const firstCand = candidates[0];
        const canPin =
          pinnedCand &&
          ((pinnedCand.queuedWaitMs ?? 0) === 0 ||
            pinnedCand.overflow === 'queue' ||
            (firstCand && (firstCand.queuedWaitMs ?? 0) > 0));
        if (canPin && idx > 0) {
          const [pinned] = candidates.splice(idx, 1);
          if (pinned) candidates.unshift(pinned);
        }
      }
    }

    return { candidates, skipped, continuationMode };
  }

  private parseTarget(target: string, registry: PluginRegistry): { providerId: string; model: string } {
    const slash = target.indexOf('/');
    if (slash > 0) {
      const prefix = target.slice(0, slash);
      const rest = target.slice(slash + 1);
      const resolved = registry.resolveId(prefix);
      if (resolved) {
        return { providerId: resolved, model: rest };
      }
    }
    // Fallback: guess provider by model name prefix
    const lower = target.toLowerCase();
    if (lower.startsWith('claude')) return { providerId: 'anthropic', model: target };
    if (lower.startsWith('gemini')) return { providerId: 'gemini', model: target };
    if (lower.startsWith('glm')) return { providerId: 'glm', model: target };
    if (lower.startsWith('deepseek')) return { providerId: 'deepseek', model: target };
    return { providerId: 'openai', model: target };
  }

  private orderConnections(
    conns: RouteConnection[],
    poolKey: string,
    model: string,
    strategy: RoutingStrategy,
    budget: BudgetEngine,
    now: number
  ): RouteConnection[] {
    const list = [...conns];
    if (list.length <= 1) return list;

    const effectiveUtil = (connId: string) =>
      Math.max(
        budget.getMaxUtilization(`account:${connId}`, now),
        budget.getMaxUtilization(`account_model:${connId}::${model}`, now)
      );

    switch (strategy) {
      case 'round-robin': {
        const idx = (this.rrIndex.get(poolKey) ?? 0) % list.length;
        this.rrIndex.set(poolKey, idx + 1);
        return [...list.slice(idx), ...list.slice(0, idx)];
      }
      case 'quota-aware':
      case 'least-used':
        return list.sort((a, b) => effectiveUtil(a.id) - effectiveUtil(b.id));
      case 'fill-first':
        // Drain most-used non-exhausted account first to maximize subscription utilization before reset
        return list.sort((a, b) => effectiveUtil(b.id) - effectiveUtil(a.id));
      case 'latency-aware':
        return list.sort(
          (a, b) => (this.latencyEwma.get(a.id) ?? 500) - (this.latencyEwma.get(b.id) ?? 500)
        );
      case 'priority':
      default:
        return list.sort((a, b) => a.priority - b.priority);
    }
  }
}
