import type { CallContext, ErrorClass, IREvent, IRRequest, IRUsage, ProviderQuotaSnapshot } from '@omni/provider-sdk';
import type { BudgetEngine, ReserveResult } from '../budget/budget-engine.ts';
import { parseRateLimitHeaders } from '../budget/rate-limit-headers.ts';
import type { PacerTarget, RequestPacer } from '../budget/request-pacer.ts';
import type { OmniEventBus } from '../events/event-bus.ts';
import { sanitizeForProvider } from '../ir/sanitizer.ts';
import { estimateInputTokens } from '../ir/tokenizer.ts';
import type { PluginRegistry } from '../plugins/registry.ts';
import type { CircuitBreakerMap } from '../router/circuit-breaker.ts';
import type { RouteCandidate, RoutePlanner } from '../router/plan-builder.ts';
import { AtomicToolBuffer } from './tool-buffer.ts';

export interface AttemptRecord {
  ord: number;
  connectionId: string;
  providerId: string;
  model: string;
  status: 'ok' | 'error';
  errorClass?: ErrorClass;
  errorMessage?: string;
  ttftMs?: number;
  queuedMs?: number;
  durationMs: number;
  continuation?: boolean;
}

export interface ExecutionSummary {
  servedProvider: string | null;
  servedConnectionId: string | null;
  servedModel: string | null;
  usage: IRUsage;
  ttftMs: number | null;
  totalMs: number;
  status: 'ok' | 'failover_ok' | 'error';
  errorClass: ErrorClass | null;
  attempts: AttemptRecord[];
}

/**
 * Trims overlapping prefix of `nextText` that repeats the suffix of `soFar` (up to 300 chars).
 */
export function trimContinuationOverlap(soFar: string, nextText: string): string {
  if (!soFar || !nextText) return nextText;
  const maxOverlap = Math.min(300, soFar.length, nextText.length);
  for (let len = maxOverlap; len >= 8; len--) {
    if (soFar.endsWith(nextText.slice(0, len))) {
      return nextText.slice(len);
    }
  }
  return nextText;
}

export function isQuotaExhaustionSignal(errorClass: ErrorClass, message: string): boolean {
  if (errorClass === 'quota_exhausted') return true;
  if (errorClass !== 'rate_limit') return false;
  return /\b(daily|day|monthly|quota|exhausted|insufficient|credit|balance|free[- ]?tier|token limit|exceeded your current quota|billing)\b/i.test(
    message
  );
}

const MAX_SHORT_RATE_PAUSE_MS = 5 * 60_000;

export async function* executePlan(params: {
  request: IRRequest;
  candidates: RouteCandidate[];
  planSkipped?: Array<{ connectionId: string; providerId: string; model: string; reason: string }>;
  continuationMode: 'off' | 'text-only' | 'full';
  registry: PluginRegistry;
  budget: BudgetEngine;
  pacer?: RequestPacer;
  breakers: CircuitBreakerMap;
  planner: RoutePlanner;
  eventBus?: OmniEventBus;
  fetchImpl?: typeof globalThis.fetch;
  resolveFetch?: (candidate: RouteCandidate) => typeof globalThis.fetch;
  signal?: AbortSignal;
  onRateLimitSnapshots?: (connectionId: string, providerId: string, snapshots: ProviderQuotaSnapshot[]) => void;
  onBudgetExhausted?: (connectionId: string, until: number, reason: string) => void;
  onSummary?: (summary: ExecutionSummary) => void;
}): AsyncIterable<IREvent> {
  const tStart = Date.now();
  const attempts: AttemptRecord[] = [];
  const totalUsage: IRUsage = { input: 0, output: 0 };
  let firstTokenAt: number | null = null;
  let emittedStart = false;
  let accumulatedText = '';
  let servedCandidate: RouteCandidate | null = null;
  let lastError: Extract<IREvent, { type: 'error' }> | null = null;
  let lastBudgetError: Extract<IREvent, { type: 'error' }> | null = null;
  let prevCandidate: RouteCandidate | null = null;

  params.eventBus?.emit({
    type: 'request.start',
    requestId: params.request.metadata.requestId,
    ts: tStart,
    endpointId: params.request.metadata.endpointId,
    requestedModel: params.request.model,
  });

  if (params.candidates.length === 0) {
    const hardCapSkipped = (params.planSkipped ?? []).find((s) => s.reason.startsWith('Hard limit reached'));
    const errEv: Extract<IREvent, { type: 'error' }> = hardCapSkipped
      ? {
          type: 'error',
          errorClass: 'quota_exhausted',
          message: `All eligible accounts reached their hard limit (${hardCapSkipped.reason}).`,
          status: 429,
          retryable: false,
        }
      : {
          type: 'error',
          errorClass: 'quota_exhausted',
          message: 'No healthy or within-budget provider accounts available for this model/combo.',
          status: 503,
          retryable: false,
        };
    yield errEv;
    params.onSummary?.({
      servedProvider: null,
      servedConnectionId: null,
      servedModel: null,
      usage: totalUsage,
      ttftMs: null,
      totalMs: Date.now() - tStart,
      status: 'error',
      errorClass: errEv.errorClass,
      attempts,
    });
    return;
  }

  // Group candidates by combo stepIndex so failover_then_queue spreads across all accounts in a step
  // before queueing, and falls over to the next combo step only if the step's queue times out or fails.
  const stepGroups: RouteCandidate[][] = [];
  for (const c of params.candidates) {
    const lastGroup = stepGroups[stepGroups.length - 1];
    if (lastGroup && lastGroup[0]!.stepIndex === c.stepIndex) {
      lastGroup.push(c);
    } else {
      stepGroups.push([c]);
    }
  }

  const buildCandidatePrep = (cand: RouteCandidate, isContinuation: boolean) => {
    const mod = params.registry.get(cand.providerId);
    if (!mod) return null;

    let attemptReq: IRRequest = {
      ...params.request,
      model: cand.model,
    };
    if (isContinuation) {
      attemptReq = {
        ...attemptReq,
        messages: [
          ...params.request.messages,
          { role: 'assistant', content: [{ type: 'text', text: accumulatedText }] },
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text: 'Continue your previous response seamlessly from the exact point it stopped. Do not repeat anything already written.',
              },
            ],
          },
        ],
      };
    }

    attemptReq = sanitizeForProvider(attemptReq, cand.providerId, mod.manifest.capabilities);
    const estIn = estimateInputTokens(attemptReq);
    const reqMaxOut = attemptReq.maxOutputTokens ?? 4096;
    const scopeKeys = [
      `account:${cand.connection.id}`,
      `account_model:${cand.connection.id}::${cand.model}`,
      `provider:${cand.providerId}`,
      `model:${cand.providerId}/${cand.model}`,
      'global:*',
    ];
    if (params.request.metadata.apiKeyId) scopeKeys.push(`apikey:${params.request.metadata.apiKeyId}`);
    if (params.request.metadata.endpointId) scopeKeys.push(`endpoint:${params.request.metadata.endpointId}`);

    return { cand, mod, attemptReq, estIn, reqMaxOut, scopeKeys };
  };

  let stopAll = false;

  for (let groupIdx = 0; groupIdx < stepGroups.length && !stopAll; groupIdx++) {
    const remainingInStep = [...stepGroups[groupIdx]!];

    while (remainingInStep.length > 0 && !stopAll) {
      const isContinuation = accumulatedText.length > 0;
      if (isContinuation && params.continuationMode === 'off') {
        stopAll = true;
        break;
      }

      // Prepare valid candidates remaining in this step
      const preppedList = remainingInStep
        .map((c) => buildCandidatePrep(c, isContinuation))
        .filter((x): x is NonNullable<typeof x> => x !== null);

      if (preppedList.length === 0) break;

      let chosenPrep: NonNullable<ReturnType<typeof buildCandidatePrep>> | null = null;
      let reservation: ReserveResult | null = null;
      let queuedMs = 0;

      if (params.pacer) {
        const firstPrep = preppedList[0]!;
        const strictQueueFirst = firstPrep.cand.overflow === 'queue';
        const batchPreps = strictQueueFirst ? [firstPrep] : preppedList;
        const targets: PacerTarget[] = batchPreps.map((p, i) => ({
          id: String(i),
          scopeKeys: p.scopeKeys,
          estInputTokens: p.estIn,
          requestedMaxOutputTokens: p.reqMaxOut,
        }));

        const acquired = await params.pacer.acquire({
          targets,
          signal: params.signal,
          onQueued: (info) => {
            const qPrep = batchPreps[Number(info.targetId)] ?? batchPreps[0]!;
            params.eventBus?.emit({
              type: 'request.queued',
              requestId: params.request.metadata.requestId,
              ts: Date.now(),
              connectionId: qPrep.cand.connection.id,
              providerId: qPrep.cand.providerId,
              model: qPrep.cand.model,
              waitMs: info.waitMs,
              queueDepth: info.queueDepth,
              reason: info.reason,
            });
          },
        });

        if (acquired.ok) {
          chosenPrep = batchPreps[Number(acquired.targetId)] ?? batchPreps[0]!;
          reservation = acquired.reservation;
          queuedMs = acquired.waitedMs;
          const idxToRemove = remainingInStep.indexOf(chosenPrep.cand);
          if (idxToRemove >= 0) remainingInStep.splice(idxToRemove, 1);
        } else if (acquired.reason === 'aborted') {
          lastError = {
            type: 'error',
            errorClass: 'timeout',
            message: acquired.message,
            status: 499,
            retryable: false,
          };
          stopAll = true;
          break;
        } else {
          // Record failure for the blocked/timed-out batch and move on (either next candidate in strict-queue mode or next combo step)
          const refCand = batchPreps[0]!.cand;
          const isRateErr = acquired.reason === 'timeout' || acquired.reason === 'queue_full';
          lastBudgetError = {
            type: 'error',
            errorClass: isRateErr ? 'rate_limit' : 'quota_exhausted',
            message: `Hard limit reached (${acquired.blockedBy?.scopeKey ?? 'budget'}): ${acquired.message}`,
            status: 429,
            retryable: false,
            retryAfterMs: acquired.retryAfterMs,
          };
          attempts.push({
            ord: attempts.length + 1,
            connectionId: refCand.connection.id,
            providerId: refCand.providerId,
            model: refCand.model,
            status: 'error',
            errorClass: isRateErr ? 'rate_limit' : 'quota_exhausted',
            errorMessage: acquired.message,
            queuedMs: acquired.waitedMs > 0 ? acquired.waitedMs : undefined,
            durationMs: acquired.waitedMs,
            continuation: isContinuation,
          });
          if (prevCandidate && prevCandidate.connection.id !== refCand.connection.id) {
            params.eventBus?.emit({
              type: 'request.failover',
              requestId: params.request.metadata.requestId,
              ts: Date.now(),
              fromConnectionId: prevCandidate.connection.id,
              fromProviderId: prevCandidate.providerId,
              toConnectionId: refCand.connection.id,
              toProviderId: refCand.providerId,
              reason: acquired.message,
              midStream: isContinuation,
            });
          }
          prevCandidate = refCand;
          for (const bp of batchPreps) {
            const rIdx = remainingInStep.indexOf(bp.cand);
            if (rIdx >= 0) remainingInStep.splice(rIdx, 1);
          }
          continue;
        }
      } else {
        // Legacy synchronous path when no RequestPacer is passed
        const nextPrep = preppedList[0]!;
        remainingInStep.splice(remainingInStep.indexOf(nextPrep.cand), 1);
        const res = params.budget.reserve({
          scopeKeys: nextPrep.scopeKeys,
          estInputTokens: nextPrep.estIn,
          requestedMaxOutputTokens: nextPrep.reqMaxOut,
        });
        if (!res.granted) {
          const reason = res.blockedBy?.reason ?? 'Budget exceeded';
          lastBudgetError = {
            type: 'error',
            errorClass: 'quota_exhausted',
            message: `Hard limit reached (${res.blockedBy?.scopeKey ?? 'budget'}): ${reason}`,
            status: 429,
            retryable: false,
            retryAfterMs: res.retryAfterMs,
          };
          attempts.push({
            ord: attempts.length + 1,
            connectionId: nextPrep.cand.connection.id,
            providerId: nextPrep.cand.providerId,
            model: nextPrep.cand.model,
            status: 'error',
            errorClass: 'quota_exhausted',
            errorMessage: reason,
            durationMs: 0,
            continuation: isContinuation,
          });
          if (prevCandidate) {
            params.eventBus?.emit({
              type: 'request.failover',
              requestId: params.request.metadata.requestId,
              ts: Date.now(),
              fromConnectionId: prevCandidate.connection.id,
              fromProviderId: prevCandidate.providerId,
              toConnectionId: nextPrep.cand.connection.id,
              toProviderId: nextPrep.cand.providerId,
              reason,
              midStream: isContinuation,
            });
          }
          prevCandidate = nextPrep.cand;
          continue;
        }
        chosenPrep = nextPrep;
        reservation = res;
      }

      if (!chosenPrep || !reservation || !reservation.granted) continue;

      const { cand, mod, estIn, reqMaxOut } = chosenPrep;
      let attemptReq = chosenPrep.attemptReq;

      const wasClamped =
        reservation.clampedMaxOutputTokens != null &&
        reservation.clampedMaxOutputTokens < reqMaxOut;
      if (wasClamped) {
        attemptReq = { ...attemptReq, maxOutputTokens: reservation.clampedMaxOutputTokens };
      }

      if (prevCandidate) {
        params.eventBus?.emit({
          type: 'request.failover',
          requestId: params.request.metadata.requestId,
          ts: Date.now(),
          fromConnectionId: prevCandidate.connection.id,
          fromProviderId: prevCandidate.providerId,
          toConnectionId: cand.connection.id,
          toProviderId: cand.providerId,
          reason: isContinuation ? 'mid-stream continuation' : lastError?.errorClass ?? 'failover',
          midStream: isContinuation,
        });
      }

      const ctx: CallContext = {
        connectionId: cand.connection.id,
        providerId: cand.providerId,
        credential: cand.connection.credential,
        settings: cand.connection.settings,
        signal: params.signal,
        fetch: params.resolveFetch ? params.resolveFetch(cand) : (params.fetchImpl ?? globalThis.fetch),
        onRateLimitHeaders: (headers: Headers) => {
          const snaps = parseRateLimitHeaders(headers);
          if (snaps.length > 0) {
            // Sync short request-limit exhaustion headers back into the pacer automatically
            const now = Date.now();
            for (const snap of snaps) {
              if (
                snap.unit === 'requests' &&
                snap.limitVal > 0 &&
                snap.used >= snap.limitVal &&
                snap.resetAt &&
                snap.resetAt > now &&
                snap.resetAt - now <= MAX_SHORT_RATE_PAUSE_MS
              ) {
                params.budget.pauseRateUntil(
                  `account:${cand.connection.id}`,
                  snap.resetAt,
                  'Upstream request rate-limit header exhausted',
                  now
                );
              }
            }
            params.onRateLimitSnapshots?.(cand.connection.id, cand.providerId, snaps);
          }
        },
      };

      const attemptStart = Date.now();
      let attemptTtft: number | undefined;
      let attemptFailed = false;
      let attemptErr: Extract<IREvent, { type: 'error' }> | null = null;
      let attemptUsage: IRUsage = { input: 0, output: 0 };
      let finishReason: 'stop' | 'length' | 'tool_calls' | 'content_filter' = 'stop';
      let trimmedFirstChunk = !isContinuation;
      const toolBuffer = new AtomicToolBuffer();

      try {
        for await (const ev of mod.chat(attemptReq, ctx)) {
          if (ev.type === 'error') {
            attemptFailed = true;
            attemptErr = ev;
            lastError = ev;
            toolBuffer.discardAll();
            break;
          }
          if (ev.type === 'start') {
            if (!emittedStart) {
              emittedStart = true;
              yield ev;
            }
            continue;
          }
          if (ev.type === 'text.delta') {
            if (attemptTtft == null) {
              attemptTtft = Date.now() - attemptStart;
              params.planner.recordLatency(cand.connection.id, attemptTtft);
            }
            if (firstTokenAt == null) firstTokenAt = Date.now() - tStart;
            let text = ev.text;
            if (!trimmedFirstChunk) {
              text = trimContinuationOverlap(accumulatedText, text);
              trimmedFirstChunk = true;
            }
            if (text.length > 0) {
              accumulatedText += text;
              yield { ...ev, text };
            }
            continue;
          }
          if (ev.type === 'usage') {
            attemptUsage = {
              input: ev.usage.input || attemptUsage.input,
              output: ev.usage.output || attemptUsage.output,
            };
            continue;
          }
          if (ev.type === 'finish') {
            finishReason = ev.reason;
            continue;
          }
          if (ev.type === 'tool.start' || ev.type === 'tool.delta' || ev.type === 'tool.end') {
            if (attemptTtft == null) attemptTtft = Date.now() - attemptStart;
            if (firstTokenAt == null) firstTokenAt = Date.now() - tStart;
            if (params.continuationMode === 'full') {
              for (const flushed of toolBuffer.push(ev)) {
                yield flushed;
              }
            } else {
              yield ev;
            }
            continue;
          }
          // reasoning.delta
          if (attemptTtft == null) attemptTtft = Date.now() - attemptStart;
          if (firstTokenAt == null) firstTokenAt = Date.now() - tStart;
          yield ev;
        }
      } catch (e) {
        toolBuffer.discardAll();
        attemptFailed = true;
        attemptErr = {
          type: 'error',
          errorClass: 'network',
          message: e instanceof Error ? e.message : String(e),
          retryable: true,
        };
        lastError = attemptErr;
      }

      const durationMs = Date.now() - attemptStart;
      if (attemptFailed && attemptErr) {
        if (attemptUsage.input > 0 || attemptUsage.output > 0) {
          params.budget.commit(reservation.reservationId!, {
            inputTokens: attemptUsage.input,
            outputTokens: attemptUsage.output,
          });
          totalUsage.input += attemptUsage.input;
          totalUsage.output += attemptUsage.output;
        } else {
          params.budget.release(reservation.reservationId!);
        }
        params.breakers.recordFailure(
          cand.connection.id,
          cand.model,
          attemptErr.errorClass,
          attemptErr.message,
          attemptErr.retryAfterMs
        );
        if (attemptErr.errorClass === 'rate_limit' || attemptErr.errorClass === 'quota_exhausted') {
          const acctScope = `account:${cand.connection.id}`;
          const now = Date.now();
          params.budget.recordInferredExhaustion(acctScope, now);

          if (isQuotaExhaustionSignal(attemptErr.errorClass, attemptErr.message)) {
            const nextReset = params.budget.resolveNextResetAt(acctScope, now);
            const longRetryUntil =
              attemptErr.retryAfterMs && attemptErr.retryAfterMs >= 10 * 60_000
                ? now + attemptErr.retryAfterMs
                : null;
            const exhaustedUntil = nextReset ?? longRetryUntil;
            if (exhaustedUntil && exhaustedUntil > now) {
              const reason = 'Quota exhausted until reset';
              params.budget.markExhaustedUntil(acctScope, exhaustedUntil, reason, now);
              params.onBudgetExhausted?.(cand.connection.id, exhaustedUntil, reason);
            }
          } else if (
            attemptErr.errorClass === 'rate_limit' &&
            attemptErr.retryAfterMs &&
            attemptErr.retryAfterMs > 0
          ) {
            const pauseMs = Math.min(attemptErr.retryAfterMs, MAX_SHORT_RATE_PAUSE_MS);
            params.budget.pauseRateUntil(
              acctScope,
              now + pauseMs,
              `Upstream Retry-After (${Math.ceil(pauseMs / 1000)}s)`,
              now
            );
          }

          params.eventBus?.emit({
            type: 'quota.update',
            ts: now,
            connectionId: cand.connection.id,
            providerId: cand.providerId,
            utilization: Math.min(1, params.budget.getMaxUtilization(acctScope, now)),
            isDraining: true,
          });
        }
        attempts.push({
          ord: attempts.length + 1,
          connectionId: cand.connection.id,
          providerId: cand.providerId,
          model: cand.model,
          status: 'error',
          errorClass: attemptErr.errorClass,
          errorMessage: attemptErr.message,
          ttftMs: attemptTtft,
          queuedMs: queuedMs > 0 ? queuedMs : undefined,
          durationMs,
          continuation: isContinuation,
        });
        prevCandidate = cand;
        if (!attemptErr.retryable) {
          yield attemptErr;
          stopAll = true;
          break;
        }
        continue;
      }

      // Attempt succeeded
      const committedIn = attemptUsage.input || estIn;
      const committedOut = attemptUsage.output || Math.max(1, Math.ceil(accumulatedText.length / 4));
      params.budget.commit(reservation.reservationId!, {
        inputTokens: committedIn,
        outputTokens: committedOut,
      });
      totalUsage.input += committedIn;
      totalUsage.output += committedOut;
      params.breakers.recordSuccess(cand.connection.id, cand.model);
      servedCandidate = cand;
      if (params.request.metadata.sessionId) {
        params.planner.pinSession(params.request.metadata.sessionId, cand.connection.id);
      }

      attempts.push({
        ord: attempts.length + 1,
        connectionId: cand.connection.id,
        providerId: cand.providerId,
        model: cand.model,
        status: 'ok',
        ttftMs: attemptTtft,
        queuedMs: queuedMs > 0 ? queuedMs : undefined,
        durationMs,
        continuation: isContinuation,
      });

      // If we hit finish=length ONLY because hard-limit clamped max_tokens and another candidate exists, continue seamlessly!
      const hasNextCandidate = remainingInStep.length > 0 || groupIdx + 1 < stepGroups.length;
      if (wasClamped && finishReason === 'length' && hasNextCandidate && params.continuationMode !== 'off') {
        prevCandidate = cand;
        continue;
      }

      yield { type: 'usage', usage: totalUsage };
      yield { type: 'finish', reason: finishReason };

      const status = attempts.length > 1 ? 'failover_ok' : 'ok';
      const summary: ExecutionSummary = {
        servedProvider: servedCandidate.providerId,
        servedConnectionId: servedCandidate.connection.id,
        servedModel: servedCandidate.model,
        usage: totalUsage,
        ttftMs: firstTokenAt,
        totalMs: Date.now() - tStart,
        status,
        errorClass: null,
        attempts,
      };
      params.eventBus?.emit({
        type: 'request.finish',
        requestId: params.request.metadata.requestId,
        ts: Date.now(),
        endpointId: params.request.metadata.endpointId,
        requestedModel: params.request.model,
        servedProvider: summary.servedProvider,
        servedConnectionId: summary.servedConnectionId,
        servedModel: summary.servedModel,
        inputTokens: totalUsage.input,
        outputTokens: totalUsage.output,
        savedTokens: 0,
        ttftMs: summary.ttftMs,
        totalMs: summary.totalMs,
        status,
      });
      params.onSummary?.(summary);
      return;
    }
  }

  // All candidates failed
  const finalErr =
    lastError ??
    lastBudgetError ?? {
      type: 'error' as const,
      errorClass: 'server_error' as const,
      message: 'All fallback candidates failed.',
      status: 502,
      retryable: false,
    };
  yield finalErr;

  const summary: ExecutionSummary = {
    servedProvider: servedCandidate?.providerId ?? null,
    servedConnectionId: servedCandidate?.connection.id ?? null,
    servedModel: servedCandidate?.model ?? null,
    usage: totalUsage,
    ttftMs: firstTokenAt,
    totalMs: Date.now() - tStart,
    status: 'error',
    errorClass: finalErr.errorClass,
    attempts,
  };
  params.eventBus?.emit({
    type: 'request.finish',
    requestId: params.request.metadata.requestId,
    ts: Date.now(),
    endpointId: params.request.metadata.endpointId,
    requestedModel: params.request.model,
    servedProvider: summary.servedProvider,
    servedConnectionId: summary.servedConnectionId,
    servedModel: summary.servedModel,
    inputTokens: totalUsage.input,
    outputTokens: totalUsage.output,
    savedTokens: 0,
    ttftMs: summary.ttftMs,
    totalMs: summary.totalMs,
    status: 'error',
    errorClass: finalErr.errorClass,
  });
  params.onSummary?.(summary);
}
