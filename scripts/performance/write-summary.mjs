import {execFileSync} from 'node:child_process';
import {mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {evaluatePairedDifferences, evaluatePerformance, grantedStartupBytesAllowance, formatPerformanceTable, formatPerformanceTraceTable, PAIRED_CONFIDENCE_LEVEL, PERFORMANCE_REPEATS, TIMING_MINIMUM_EFFECTS} from './policy.mjs';
import {clientRpcIntervalUnionMs, hasFixtureHistoryCall, SERVER_RPC_TRACE_CLOCK_TOLERANCE_MS, serverRpcIntervalUnionMs, serverRpcRecordMatchesClientCall, serverRpcRecordMatchesClientCalls, serverRpcRecordsCoverClientCalls, serverRpcTraceExpectation} from './server-rpc-trace.mjs';
import {hasValidGlobalSearchStages} from './global-search-measurement.mjs';

const reportPath = resolve(process.env.PERF_REPORT_PATH || '.performance-report.json');
const historyDirectory = resolve(process.env.PERF_HISTORY_DIRECTORY || '.performance-history');
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const timingSampleScenarios = ['chatOpen', 'scrollBack2k', 'sendMessage'];
function policyReportWithMasterRepeatCount(source) {
  const report = structuredClone(source);
  for(const variant of Object.values(report.variants || {})) {
    for(const scenario of timingSampleScenarios) {
      const samples = variant?.['100x']?.[scenario];
      if(Array.isArray(samples)) {
        variant['100x'][scenario] = samples.slice(0, PERFORMANCE_REPEATS);
      }
    }
  }
  return report;
}

function formatPerformanceSamplesTable(report, scale = '100x') {
  const scenarios = [
    ['chatOpen', 'Open long-history chat'],
    ['scrollBack2k', 'Scroll back 2,000 messages'],
    ['sendMessage', 'Send a message']
  ];
  const rows = [];
  for(const [key, label] of scenarios) {
    for(const variant of ['base', 'head']) {
      const samples = report.variants?.[variant]?.[scale]?.[key];
      if(!Array.isArray(samples)) continue;
      samples.forEach((sample, index) => rows.push({label, variant, index, sample}));
    }
  }
  if(!rows.length) return '';

  const show = (value, digits = 1) => Number.isFinite(value) ? value.toFixed(digits) : '—';
  const lines = [
    `### ${scale} repeated scenario samples`,
    '',
    '| Scenario | Variant | Repeat | Time (ms) | App Enter-to-bubble (ms) | Composer ready after first bubble (ms) | First bubble to sent (ms) | preInteractionMs | Requests | DOM nodes | Long tasks >50 ms | Blocking (ms) | Dropped frames |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |'
  ];
  for(const {label, variant, index, sample} of rows) {
    lines.push(`| ${label} | ${variant} | ${index + 1} | ${show(sample.ms)} | ${show(sample.appSendUiMs)} | ${show(sample.composerReadyAfterFirstBubbleMs)} | ${show(sample.firstBubbleToSentMs)} | ${show(sample.preInteractionMs)} | ${show(sample.requests, 0)} | ${show(sample.domNodes, 0)} | ${show(sample.longTasksOver50Ms, 0)} | ${show(sample.blockingTimeMs)} | ${show(sample.droppedFramePercent)}% |`);
  }
  lines.push('', '`Send a message` is gated on `App Enter-to-bubble` (`appSendUiMs`); `Time` remains the outer automation interval in the artifact and is shown as a diagnostic. `App Enter-to-bubble` measures in-page time from Enter keydown to the matching outgoing bubble insertion.');
  return lines.join('\n');
}

function getHistoryServerRecords(sample) {
  if(!Array.isArray(sample?.serverRpcRecords)) return undefined;
  const records = sample.serverRpcRecords;
  if(!records.every((record) => (
    record?.method === 'messages.getHistory' && Number.isSafeInteger(record.duration_us) && record.duration_us >= 0 &&
    typeof record.result === 'string' && record.result.length > 0 && Number.isSafeInteger(record.end_unix_ms) && record.end_unix_ms > 0
  ))) return undefined;
  return records;
}

function formatChatOpenServerTimingTable(report, failures) {
  const rows = [];
  const variants = report.requireBase ? ['base', 'head'] : ['head'];
  const show = (value) => Number.isFinite(value) ? value.toFixed(1) : 'n/a';
  const addRows = (source, variant, samples) => {
    if(!Array.isArray(samples) || !samples.length) {
      failures.push(`100x chatOpen ${source} ${variant} server timing samples are missing`);
      return;
    }
    for(const [index, sample] of samples.entries()) {
      const serverRecords = getHistoryServerRecords(sample);
      if(!serverRecords) {
        failures.push(`100x chatOpen ${source} ${variant} sample ${index + 1} has missing or invalid messages.getHistory server durations`);
        continue;
      }
      const clientHistoryCalls = sample.serverRpcClientCalls;
      const clientHistoryCallCount = Array.isArray(clientHistoryCalls) ? clientHistoryCalls.length : undefined;
      const callIds = Array.isArray(clientHistoryCalls) ? clientHistoryCalls.map((call) => call?.callId) : [];
      if(!Array.isArray(clientHistoryCalls) || callIds.some((callId) => !Number.isSafeInteger(callId)) || new Set(callIds).size !== callIds.length) {
        failures.push(`100x chatOpen ${source} ${variant} sample ${index + 1} has missing or duplicate client RPC identities`);
        continue;
      }
      const interactionWindow = sample.serverRpcInteractionWindow;
      const gateWindow = sample.serverRpcGateWindow;
      if(!interactionWindow || !Number.isFinite(interactionWindow.startEpochMs) || !Number.isFinite(interactionWindow.endEpochMs) ||
        !gateWindow || !Number.isFinite(gateWindow.startEpochMs) || !Number.isFinite(gateWindow.endEpochMs) ||
        interactionWindow.startEpochMs > gateWindow.startEpochMs || interactionWindow.endEpochMs <= interactionWindow.startEpochMs ||
        Math.abs(interactionWindow.endEpochMs - gateWindow.endEpochMs) > 0.01) {
        failures.push(`100x chatOpen ${source} ${variant} sample ${index + 1} has a missing or invalid RPC interaction window`);
        continue;
      }
      if(clientHistoryCallCount === 0) {
        if(source === 'RPC diagnostic') {
          failures.push(`cold 100x chatOpen RPC diagnostic ${variant} sample ${index + 1} has no client messages.getHistory span`);
          continue;
        }
        if(serverRecords.length) {
          failures.push(`100x chatOpen ${source} ${variant} sample ${index + 1} has ${serverRecords.length} server records for 0 client messages.getHistory spans`);
          continue;
        }
        if(!Number.isFinite(sample.ms) || !Number.isFinite(sample.rpcWallMs) || !Number.isFinite(sample.nonRpcElapsedMs)) {
          failures.push(`100x chatOpen ${source} ${variant} sample ${index + 1} is missing total, RPC wall, or non-RPC timing`);
          continue;
        }
        if(!gateWindow || !Number.isFinite(gateWindow.startEpochMs) || !Number.isFinite(gateWindow.endEpochMs) || gateWindow.endEpochMs <= gateWindow.startEpochMs ||
          Math.abs((gateWindow.endEpochMs - gateWindow.startEpochMs) - sample.ms) > 0.01) {
          failures.push(`100x chatOpen ${source} ${variant} sample ${index + 1} has a missing or invalid RPC gate window`);
          continue;
        }
        rows.push(`| ${source} | ${variant} | ${index + 1} | ${show(sample.ms)} | ${show(sample.rpcWallMs)} | ${show(sample.nonRpcElapsedMs)} | none (no getHistory in gate window) | 0.0 |`);
        continue;
      }
      if(source === 'RPC diagnostic' && !hasFixtureHistoryCall(clientHistoryCalls, sample.serverRpcFixturePeer)) {
        failures.push(`cold 100x chatOpen RPC diagnostic ${variant} sample ${index + 1} has no fixture ${sample.serverRpcFixturePeer} messages.getHistory span`);
        continue;
      }
      const expectation = Number.isSafeInteger(clientHistoryCallCount) ? serverRpcTraceExpectation(clientHistoryCallCount) : undefined;
      if(!expectation || serverRecords.length < expectation.minimumCount || (!clientHistoryCallCount && serverRecords.length)) {
        failures.push(`100x chatOpen ${source} ${variant} sample ${index + 1} has ${serverRecords.length} server records for ${clientHistoryCallCount ?? 'unknown'} client messages.getHistory spans`);
        continue;
      }
      if(!Number.isFinite(sample.ms) || !Number.isFinite(sample.rpcWallMs) || !Number.isFinite(sample.nonRpcElapsedMs)) {
        failures.push(`100x chatOpen ${source} ${variant} sample ${index + 1} is missing total, RPC wall, or non-RPC timing`);
        continue;
      }
      if(clientHistoryCallCount && (!serverRpcRecordsCoverClientCalls(serverRecords, clientHistoryCalls) ||
        !serverRecords.every((record) => serverRpcRecordMatchesClientCalls(record, clientHistoryCalls)))) {
        failures.push(`100x chatOpen ${source} ${variant} sample ${index + 1} cannot correlate server messages.getHistory records to client spans`);
        continue;
      }
      if(!gateWindow || !Number.isFinite(gateWindow.startEpochMs) || !Number.isFinite(gateWindow.endEpochMs) || gateWindow.endEpochMs <= gateWindow.startEpochMs ||
        Math.abs((gateWindow.endEpochMs - gateWindow.startEpochMs) - sample.ms) > 0.01) {
        failures.push(`100x chatOpen ${source} ${variant} sample ${index + 1} has a missing or invalid RPC gate window`);
        continue;
      }
      const serverDurations = serverRecords.length ? serverRecords.map((record) => `${show(record.duration_us / 1000)} ms (${record.result})`).join(', ') : 'none (no getHistory in gate window)';
      const clientHistoryIntervalUnionMs = clientRpcIntervalUnionMs(clientHistoryCalls, gateWindow);
      const serverIntervalUnionMs = serverRpcIntervalUnionMs(serverRecords, gateWindow);
      if(serverIntervalUnionMs - clientHistoryIntervalUnionMs > SERVER_RPC_TRACE_CLOCK_TOLERANCE_MS) {
        failures.push(`100x chatOpen ${source} ${variant} sample ${index + 1} server messages.getHistory interval union exceeds client getHistory interval union by ${(serverIntervalUnionMs - clientHistoryIntervalUnionMs).toFixed(1)} ms (clock tolerance ${SERVER_RPC_TRACE_CLOCK_TOLERANCE_MS} ms)`);
        continue;
      }
      const rpcResidual = clientHistoryIntervalUnionMs >= serverIntervalUnionMs
        ? clientHistoryIntervalUnionMs - serverIntervalUnionMs
        : undefined;
      rows.push(`| ${source} | ${variant} | ${index + 1} | ${show(sample.ms)} | ${show(sample.rpcWallMs)} | ${show(sample.nonRpcElapsedMs)} | ${serverDurations} | ${show(rpcResidual)} |`);
    }
  };

  for(const variant of variants) {
    addRows('gate sample', variant, report.variants?.[variant]?.['100x']?.chatOpen);
  }
  for(const variant of variants) {
    addRows('RPC diagnostic', variant, report.diagnostics?.['100x']?.rpcComparison?.[variant]?.chatOpen);
  }
  if(!rows.length) return '';
  return [
    '### 100x chat-open server handling',
    '',
    'Each server entry is one correlated `messages.getHistory` handler duration; extra correlated handlers are retained. Attribution clips both the client `getHistory` interval union and server handler interval union to the click-through-first-bubble gate, then subtracts server handling from the client union.',
    '',
    '| Sample | Variant | Repeat | Time (ms) | RPC wall (ms) | Non-RPC (ms) | messages.getHistory server (ms each) | Gate-clipped getHistory client union minus server interval union (ms) |',
    '| --- | --- | ---: | ---: | ---: | ---: | --- | ---: |',
    ...rows
  ].join('\n');
}

function globalSearchServerTiming(sample) {
  const record = sample?.globalSearchServerRpcRecord;
  const clientCall = sample?.globalSearchServerRpcClientCall;
  const timeOriginMs = sample?.globalSearchTimeOriginMs;
  const stages = sample?.globalSearchStages;
  if(record?.method !== 'messages.searchGlobal' || !Number.isSafeInteger(record.duration_us) || record.duration_us < 0 ||
    record.result !== 'success' || !Number.isSafeInteger(record.end_unix_ms) || record.end_unix_ms <= 0 ||
    clientCall?.method !== 'messages.searchGlobal' || !Number.isFinite(clientCall.startedAtEpochMs) ||
    !Number.isFinite(clientCall.durationMs) || clientCall.durationMs < 0 || clientCall.outcome !== 'success' ||
    !Number.isFinite(timeOriginMs) || !Number.isFinite(stages?.debounceSettledAtMs) || !Number.isFinite(stages?.matchingSearchRpcReturnedAtMs) ||
    !serverRpcRecordMatchesClientCall(record, clientCall, 'messages.searchGlobal')) return undefined;

  const clientCallReturnedAtMs = clientCall.startedAtEpochMs - timeOriginMs + clientCall.durationMs;
  if(Math.abs(clientCallReturnedAtMs - stages.matchingSearchRpcReturnedAtMs) > 0.01) return undefined;
  const rpcWaitMs = stages.matchingSearchRpcReturnedAtMs - stages.debounceSettledAtMs;
  const serverHandlingMs = record.duration_us / 1000;
  if(serverHandlingMs - rpcWaitMs > SERVER_RPC_TRACE_CLOCK_TOLERANCE_MS) return undefined;
  return {rpcWaitMs, serverHandlingMs, clientTransportMs: Math.max(0, rpcWaitMs - serverHandlingMs)};
}

function formatGlobalSearchSamplesTable(report) {
  const rows = [];
  for(const scale of ['1x', '100x']) {
    for(const variant of ['base', 'head']) {
      const samples = report.variants?.[variant]?.[scale]?.globalSearch;
      if(!Array.isArray(samples)) continue;
      samples.forEach((sample, index) => rows.push({scale, variant, index, sample}));
    }
  }
  if(!rows.length) return '';

  const show = (value) => Number.isFinite(value) ? value.toFixed(1) : '—';
  const lines = [
    '### Global search query stages per sample',
    '',
    'Server duration is correlated to the matching client `messages.searchGlobal` span; `RPC wait minus handler` is the remaining client/transport time between debounce and RPC return.',
    '',
    '| Scale | Variant | Repeat | Query entered (page ms) | Debounce settled (page ms) | Matching search RPC returned (page ms) | Matching result visible (page ms) | Time (ms) | RPC wait (ms) | messages.searchGlobal handler (ms) | RPC wait minus handler (ms) |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |'
  ];
  for(const {scale, variant, index, sample} of rows) {
    const stages = sample.globalSearchStages || {};
    const serverTiming = globalSearchServerTiming(sample);
    lines.push(`| ${scale} | ${variant} | ${index + 1} | ${show(stages.queryEnteredAtMs)} | ${show(stages.debounceSettledAtMs)} | ${show(stages.matchingSearchRpcReturnedAtMs)} | ${show(stages.matchingResultVisibleAtMs)} | ${show(sample.ms)} | ${show(serverTiming?.rpcWaitMs)} | ${show(serverTiming?.serverHandlingMs)} | ${show(serverTiming?.clientTransportMs)} |`);
  }
  return lines.join('\n');
}

function formatScrollFrameSamplesTable(report) {
  const rows = ['base', 'head'].flatMap((variant) => {
    const samples = report.variants?.[variant]?.['100x']?.scrollBack2k;
    return Array.isArray(samples) ? samples.map((sample, index) => ({variant, sample, index})) : [];
  });
  if(!rows.length) return '';

  const show = (value, digits = 0) => Number.isFinite(value) ? value.toFixed(digits) : '—';
  const lines = [
    '### 100x scroll frame samples',
    '',
    '| Variant | Pair | RAF intervals | RAF drops | Presented frames | Presented drops | RAF drop % |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: |'
  ];
  for(const {variant, sample, index} of rows) {
    lines.push(`| ${variant} | ${index + 1} | ${show(sample.frameIntervals)} | ${show(sample.rafDropped)} | ${show(sample.presentedFrames)} | ${show(sample.presentedDropped)} | ${show(sample.droppedFramePercent, 2)}% |`);
  }
  return lines.join('\n');
}


function validateGlobalSearchSamples(report, failures) {
  const variants = report.requireBase ? ['base', 'head'] : ['head'];
  for(const scale of ['1x', '100x']) {
    for(const variant of variants) {
      const samples = report.variants?.[variant]?.[scale]?.globalSearch;
      if(!Array.isArray(samples)) continue;
      samples.forEach((sample, index) => {
        const stages = sample?.globalSearchStages;
        if(!hasValidGlobalSearchStages(stages, sample.ms)) {
          failures.push(`global search ${scale} ${variant} sample ${index + 1} has missing or invalid stage timestamps`);
          return;
        }
        if(!globalSearchServerTiming(sample)) {
          failures.push(`global search ${scale} ${variant} sample ${index + 1} has missing or invalid messages.searchGlobal server duration or matching client span`);
        }
      });
    }
  }
}

function formatSendActionDiagnosticTable(report) {
  const sendSamples = report.diagnostics?.['100x']?.sendMessage;
  const sample = Array.isArray(sendSamples) ? sendSamples[0] : sendSamples;
  if(!sample) return '';

  const show = (value, digits = 1) => Number.isFinite(value) ? value.toFixed(digits) : '—';
  const rpcCalls = (sample.rpcCalls || []).map((call) => `${call.method} (${show(call.durationMs)} ms, ${call.outcome})`).join(', ') || '—';
  const cpuFrames = (sample.cpu?.topFrames || []).slice(0, 5).map((frame) => `${frame.functionName} ${frame.script} (${show(frame.selfMs)} ms)`).join(', ') || '—';
  const lines = [
    '### 100x send action diagnostic',
    '',
    '| Automation action (ms) | App Enter-to-bubble (ms) | RPC calls | RPC wall (ms) | Non-RPC (ms) | Requests | DOM nodes | Bubble groups | Long tasks >50 ms | Blocking (ms) | RPC methods | Top CPU frames |',
    '| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |',
    `| ${show(sample.ms)} | ${show(sample.appSendUiMs)} | ${show(sample.rpcCallCount, 0)} | ${show(sample.rpcWallMs)} | ${show(sample.nonRpcElapsedMs)} | ${show(sample.requests, 0)} | ${show(sample.domNodes, 0)} | ${show(sample.domNodeCounts?.bubbleGroups, 0)} | ${show(sample.longTasksOver50Ms, 0)} | ${show(sample.blockingTimeMs)} | ${rpcCalls} | ${cpuFrames} |`
  ];
  return lines.join('\n');
}

function median(values) {
  if(!values.length) return undefined;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function sampleStandardDeviation(values) {
  if(values.length < 2) return 0;
  const center = values.reduce((total, value) => total + value, 0) / values.length;
  return Math.sqrt(values.reduce((total, value) => total + (value - center) ** 2, 0) / (values.length - 1));
}

function formatChatListMeasurementTable(report) {
  const scenarios = [
    ['coldChatList', 'Cold chat list'],
    ['warmChatList', 'Warm chat list']
  ];
  const rows = [];
  for(const [key, label] of scenarios) {
    for(const scale of ['1x', '100x']) {
      for(const variant of ['base', 'head']) {
        const samples = report.variants?.[variant]?.[scale]?.[key];
        if(!Array.isArray(samples) || !samples.length) continue;
        const values = (field, fallback) => samples.map((sample) => Number.isFinite(sample[field]) ? sample[field] : fallback(sample)).filter(Number.isFinite);
        const state = [...new Set(samples.map((sample) => sample.firstVisibleChatListSource).filter(Boolean))].join(', ') || 'unrecorded';
        rows.push({
          label,
          scale,
          variant,
          state,
          firstVisibleMs: median(values('firstVisibleChatListMs', (sample) => sample.ms)),
          liveBoundaryMs: median(values('liveBoundaryMs', (sample) => sample.ms)),
          requests: median(values('requests', () => undefined)),
          rpcCalls: median(values('rpcCallCount', () => undefined)),
          domNodes: median(values('domNodes', () => undefined)),
          longTasks: median(values('longTasksOver50Ms', () => undefined)),
          blockingTimeMs: median(values('blockingTimeMs', () => undefined)),
          bundleBytes: median(values('bundleBytes', () => undefined))
        });
      }
    }
  }
  if(!rows.length) return '';

  const show = (value, digits = 0) => Number.isFinite(value) ? value.toFixed(digits) : '—';
  const lines = [
    '### Chat-list paint and counter boundaries',
    '',
    '| Scenario | Scale | Variant | First visible (ms) | First visible state | Live boundary (ms) | Requests | RPC calls | DOM nodes | Long tasks >50 ms | Blocking (ms) | Bundle bytes |',
    '| --- | --- | --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |'
  ];
  for(const row of rows) {
    lines.push(`| ${row.label} | ${row.scale} | ${row.variant} | ${show(row.firstVisibleMs, 1)} | ${row.state} | ${show(row.liveBoundaryMs, 1)} | ${show(row.requests)} | ${show(row.rpcCalls)} | ${show(row.domNodes)} | ${show(row.longTasks)} | ${show(row.blockingTimeMs, 1)} | ${show(row.bundleBytes)} |`);
  }
  return lines.join('\n');
}

function formatFirstStickerTable(diagnostics, requireBase, failures, reportOnlyFindings) {
  if(!diagnostics || !Number.isInteger(diagnostics.repeats) || diagnostics.repeats < 3 || (requireBase && diagnostics.repeats !== PERFORMANCE_REPEATS)) {
    const finding = `first sticker timing samples are missing or do not contain ${requireBase ? PERFORMANCE_REPEATS : 'at least 3'} cold repeats`;
    failures.push(finding);
    return '';
  }

  const variants = requireBase ? ['base', 'head', 'pinned'] : ['head'];
  const temperatures = ['cold', 'warm'];
  const lines = [
    '### First animated sticker frame',
    '',
    '| Variant | Worker | Repeats | Click to worker request (ms) | Click to first frame (ms) | Click to next painted frame (ms) | Click to visible frame (ms) | First frame to next paint (ms) |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |'
  ];
  const show = (value) => Number.isFinite(value) ? value.toFixed(1) : 'n/a';

  for(const variant of variants) {
    for(const temperature of temperatures) {
      const samples = diagnostics.samples?.[variant]?.[temperature];
      const median = diagnostics.medians?.[variant]?.[temperature];
      const cold = temperature === 'cold';
      const expectedRepeats = temperature === 'cold' && variant !== 'pinned' ? diagnostics.repeats : 3;
      if(variant === 'pinned' && temperature === 'warm' && (!Array.isArray(samples) || samples.length === 0)) continue;
      if(cold && variant !== 'pinned' && Array.isArray(samples) && samples.some((sample) => sample?.workerReadyBeforeChat === true)) {
        failures.push(`first sticker ${variant} cold worker was ready before chat opened`);
      }
      const validSamples = Array.isArray(samples) && samples.every((sample) => (
        Number.isFinite(sample?.clickToFirstFrameMs) && (cold ? (
          (variant === 'pinned' || sample?.workerReadyBeforeChat === false) &&
          Number.isFinite(sample?.clickToWorkerRequestMs) &&
          Number.isFinite(sample?.clickToNextPaintMs) &&
          Number.isFinite(sample?.firstFrameToNextPaintMs) &&
          Number.isFinite(sample?.pageTimestamps?.clickAt) &&
          Number.isFinite(sample?.pageTimestamps?.workerRequestAt) &&
          Number.isFinite(sample?.pageTimestamps?.firstFrameAt) &&
          Number.isFinite(sample?.pageTimestamps?.nextPaintAt) &&
          sample.pageTimestamps.workerRequestAt <= sample.pageTimestamps.firstFrameAt &&
          sample.pageTimestamps.firstFrameAt >= sample.pageTimestamps.clickAt &&
          sample.pageTimestamps.nextPaintAt >= sample.pageTimestamps.firstFrameAt &&
          Math.abs(sample.clickToWorkerRequestMs - (sample.pageTimestamps.workerRequestAt - sample.pageTimestamps.clickAt)) < 0.01 &&
          Math.abs(sample.clickToFirstFrameMs - (sample.pageTimestamps.firstFrameAt - sample.pageTimestamps.clickAt)) < 0.01 &&
          Math.abs(sample.clickToNextPaintMs - (sample.pageTimestamps.nextPaintAt - sample.pageTimestamps.clickAt)) < 0.01 &&
          Math.abs(sample.firstFrameToNextPaintMs - (sample.pageTimestamps.nextPaintAt - sample.pageTimestamps.firstFrameAt)) < 0.01
        ) : Number.isFinite(sample?.clickToVisibleFrameMs))
      ));
      const validMedian = Number.isFinite(median?.workerFrameMs) && (cold ? (
        Number.isFinite(median?.workerRequestMs) &&
        Number.isFinite(median?.paintedFrameMs) &&
        Number.isFinite(median?.firstFrameToPaintMs)
      ) : Number.isFinite(median?.visibleFrameMs));
      if(!Array.isArray(samples) || samples.length !== expectedRepeats || !validSamples || !validMedian) {
        const finding = `first sticker ${variant} ${temperature} sample set is missing, invalid, or does not contain ${expectedRepeats} repeats`;
        failures.push(finding);
        continue;
      }
      lines.push(`| ${variant} | ${temperature} | ${samples.length} | ${cold ? show(median.workerRequestMs) : 'n/a'} | ${show(median.workerFrameMs)} | ${cold ? show(median.paintedFrameMs) : 'n/a'} | ${cold ? 'n/a' : show(median.visibleFrameMs)} | ${cold ? show(median.firstFrameToPaintMs) : 'n/a'} |`);
    }
  }

  if(requireBase) {
    const baseSamples = diagnostics.samples?.base?.cold?.map((sample) => sample.clickToNextPaintMs);
    const headSamples = diagnostics.samples?.head?.cold?.map((sample) => sample.clickToNextPaintMs);
    if(Array.isArray(baseSamples) && Array.isArray(headSamples) && baseSamples.length === PERFORMANCE_REPEATS && headSamples.length === PERFORMANCE_REPEATS) {
      const differences = headSamples.map((value, index) => value - baseSamples[index]);
      const gate = evaluatePairedDifferences(differences, TIMING_MINIMUM_EFFECTS.firstStickerVisibleFrameMs);
      const status = gate.regression ? 'failed' : 'passed';
      lines.push('', `PR base/head cold next-painted-frame gate: paired SD ${show(sampleStandardDeviation(differences))} ms; one-sided ${Math.round(PAIRED_CONFIDENCE_LEVEL * 100)}% median lower bound ${show(gate.lowerBound)} ms; minimum effect ${TIMING_MINIMUM_EFFECTS.firstStickerVisibleFrameMs} ms; ${status}.`);
      if(gate.regression) {
        failures.push(`first sticker cold next painted frame: one-sided ${Math.round(PAIRED_CONFIDENCE_LEVEL * 100)}% median lower bound ${show(gate.lowerBound)} ms exceeded minimum effect ${TIMING_MINIMUM_EFFECTS.firstStickerVisibleFrameMs} ms`);
      }
    } else {
      failures.push(`first sticker PR base/head comparison requires exactly ${PERFORMANCE_REPEATS} valid cold samples per variant`);
    }

    const pinnedSamples = diagnostics.samples?.pinned?.cold;
    const preloadedPinnedSamples = Array.isArray(pinnedSamples) ? pinnedSamples.filter((sample) => sample?.workerReadyBeforeChat === true).length : 0;
    if(preloadedPinnedSamples > 0) {
      lines.push(`Pinned baseline worker was ready before chat in ${preloadedPinnedSamples}/${pinnedSamples.length} report-only samples; excluded from cold gate pairs.`);
    }

    const pinnedMs = diagnostics.medians?.pinned?.cold?.paintedFrameMs;
    const headMs = diagnostics.medians?.head?.cold?.paintedFrameMs;
    if(Number.isFinite(pinnedMs) && Number.isFinite(headMs)) {
      const deltaMs = headMs - pinnedMs;
      const note = `Pinned pre-PR-178 cold next-painted-frame comparison: pinned ${show(pinnedMs)} ms, head ${show(headMs)} ms, increase ${show(deltaMs)} ms; report-only.`;
      lines.push(note);
      if(deltaMs > TIMING_MINIMUM_EFFECTS.firstStickerVisibleFrameMs) reportOnlyFindings.push(note);
    } else {
      failures.push('first sticker pinned-client comparison is missing a valid cold next-painted-frame median');
    }
  } else {
    lines.push('', 'Master timing is calibration only; the timing gate runs on pull requests with base/head samples.');
  }

  lines.push('', 'Cold rows record the worker request, player first frame, and next animation-frame timestamp in the page clock. Warm rows retain screenshot-observed visible-frame timing.');

  return lines.join('\n');
}

function formatWorkerRecorderTable(replay, requireBase, failures, reportOnlyFindings) {
  if(!replay || typeof replay !== 'object') {
    failures.push('worker recorder replay measurements are missing');
    return '';
  }

  const lines = [
    '### Worker recorder replay overhead',
    '',
    '| Workload | Record off (ms) | Record on (ms) | Overhead (ms) | Paired SD (ms) | 95% lower bound (ms) | Minimum effect (ms) | Iterations | Gate |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |'
  ];
  const show = (value, digits = 1) => Number.isFinite(value) ? value.toFixed(digits) : 'n/a';
  for(const name of ['peers', 'dialogs']) {
    const measurement = replay[name];
    if(!measurement || !Number.isFinite(measurement.offMs) || measurement.offMs < 0 ||
      !Number.isFinite(measurement.onMs) || measurement.onMs < 0 ||
      !Number.isFinite(measurement.pairedDeltaMs) || !Number.isInteger(measurement.iterations) || measurement.iterations < 50 ||
      !Array.isArray(measurement.pairedDeltaSamples) || measurement.pairedDeltaSamples.length !== PERFORMANCE_REPEATS || !measurement.pairedDeltaSamples.every(Number.isFinite)) {
      const finding = `worker recorder ${name} sample set is missing, invalid, or shorter than 50 iterations`;
      failures.push(finding);
      continue;
    }
    if(Math.abs(measurement.pairedDeltaMs - median(measurement.pairedDeltaSamples)) > 0.000001) {
      const finding = `worker recorder ${name} paired delta median does not match its sample set`;
      failures.push(finding);
      continue;
    }
    const minimumEffect = Math.min(TIMING_MINIMUM_EFFECTS.workerRecorder.maximumMs, measurement.offMs * TIMING_MINIMUM_EFFECTS.workerRecorder.baseMedianFraction);
    const gate = evaluatePairedDifferences(measurement.pairedDeltaSamples, minimumEffect);
    const gateStatus = requireBase ? gate.regression ? 'failed' : 'passed' : 'calibration';
    const pairedSpread = sampleStandardDeviation(measurement.pairedDeltaSamples);
    lines.push(`| ${name} | ${show(measurement.offMs)} | ${show(measurement.onMs)} | ${show(measurement.pairedDeltaMs, 3)} | ${show(pairedSpread, 3)} | ${show(gate.lowerBound, 3)} | ${show(minimumEffect, 3)} | ${measurement.iterations} | ${gateStatus} |`);
    if(gate.regression) {
      const finding = `worker recorder ${name}: one-sided ${Math.round(PAIRED_CONFIDENCE_LEVEL * 100)}% median lower bound ${show(gate.lowerBound)} ms exceeded minimum effect ${show(minimumEffect)} ms`;
      if(requireBase) failures.push(finding);
      else reportOnlyFindings.push(finding);
    }
  }
  return lines.join('\n');
}

let report = {variants: {}};
const failures = [];

try {
  report = readJson(reportPath);
} catch(error) {
  failures.push(`browser report could not be read: ${error.message}`);
}

const history = [];
try {
  for(const filename of readdirSync(historyDirectory).filter((name) => name.endsWith('.json')).sort()) {
    try {
      history.push(readJson(join(historyDirectory, filename)));
    } catch(error) {
      failures.push(`history file ${filename} is invalid: ${error.message}`);
    }
  }
} catch(error) {
  if(error.code !== 'ENOENT') failures.push(`history could not be read: ${error.message}`);
}

let recorderReplay;
try {
  recorderReplay = readJson(resolve(process.env.PERF_RECORDER_REPLAY_PATH || '.performance-recorder-replay.json'));
} catch(error) {
  failures.push(`worker recorder replay report could not be read: ${error.message}`);
}

if(process.env.PERF_RECORDER_REPLAY_OUTCOME && process.env.PERF_RECORDER_REPLAY_OUTCOME !== 'success') {
  failures.push(`worker recorder replay did not succeed (${process.env.PERF_RECORDER_REPLAY_OUTCOME || 'not run'})`);
}

validateGlobalSearchSamples(report, failures);
const startupAllowancePath = '.github/perf-startup-allowances.json';
function readStartupBytesAllowance() {
  if(!report.requireBase || !process.env.PERF_BASE_SHA) return 0;
  const parse = (text) => {
    try {
      return JSON.parse(text);
    } catch{
      return [];
    }
  };
  let headEntries = [];
  try {
    headEntries = parse(readFileSync(resolve(startupAllowancePath), 'utf8'));
  } catch{}
  let baseEntries = [];
  try {
    baseEntries = parse(execFileSync('git', ['show', `${process.env.PERF_BASE_SHA}:${startupAllowancePath}`], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}));
  } catch{}
  return grantedStartupBytesAllowance(headEntries, baseEntries);
}
const evaluation = evaluatePerformance({...policyReportWithMasterRepeatCount(report), startupBytesAllowance: readStartupBytesAllowance()}, history);
failures.push(...evaluation.blockingFailures);
if(process.env.PERF_BROWSER_OUTCOME !== 'success') {
  failures.push(`browser performance run did not succeed (${process.env.PERF_BROWSER_OUTCOME || 'not run'})`);
}

const table = formatPerformanceTable(evaluation);
const traceTable = formatPerformanceTraceTable(report.diagnostics?.['100x']);
const chatListMeasurementTable = formatChatListMeasurementTable(report);
const samplesTable = formatPerformanceSamplesTable(report);
const chatOpenServerTimingTable = formatChatOpenServerTimingTable(report, failures);
const globalSearchSamplesTable = formatGlobalSearchSamplesTable(report);
const scrollFrameSamplesTable = formatScrollFrameSamplesTable(report);
const sendActionDiagnosticTable = formatSendActionDiagnosticTable(report);
const reportOnlyFindings = [...evaluation.reportOnlyFailures];
const firstStickerTable = formatFirstStickerTable(report.diagnostics?.firstSticker, report.requireBase, failures, reportOnlyFindings);
const workerRecorderTable = formatWorkerRecorderTable(recorderReplay, report.requireBase, failures, reportOnlyFindings);
const summary = [
  '## Web performance at scale',
  '',
  `Fixture: \`${report.fixtureVersion || 'not recorded'}\`; server runtime commit: \`${report.serverCommit || 'not recorded'}\`; fixture seed commit: \`${report.fixtureServerCommit || 'not recorded'}\`.`,
  '',
  table,
  ...(traceTable ? ['', traceTable] : []),
  ...(chatListMeasurementTable ? ['', chatListMeasurementTable] : []),
  ...(globalSearchSamplesTable ? ['', globalSearchSamplesTable] : []),
  ...(samplesTable ? ['', samplesTable] : []),
  ...(chatOpenServerTimingTable ? ['', chatOpenServerTimingTable] : []),
  ...(scrollFrameSamplesTable ? ['', scrollFrameSamplesTable] : []),
  ...(sendActionDiagnosticTable ? ['', sendActionDiagnosticTable] : []),
  ...(firstStickerTable ? ['', firstStickerTable] : []),
  ...(workerRecorderTable ? ['', workerRecorderTable] : []),
  '',
  `Pull-request timing gates use interleaved base/head pairs and a one-sided ${Math.round(PAIRED_CONFIDENCE_LEVEL * 100)}% distribution-free lower confidence bound for the median. Master timing history is report-only calibration.`,
  '',
  '### Timing calibration and pinned-baseline findings',
  '',
  reportOnlyFindings.length ? reportOnlyFindings.map((finding) => `- ${finding}`).join('\n') : 'No calibration or pinned-baseline findings.',
  failures.length ? `\nBlocking findings:\n${failures.map((failure) => `- ${failure}`).join('\n')}` : '\nNo blocking performance findings.'
].join('\n');

if(process.env.PERF_SUMMARY_PATH) writeFileSync(process.env.PERF_SUMMARY_PATH, `${summary}\n`);
if(process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`, {flag: 'a'});
else process.stdout.write(`${summary}\n`);

if(
  process.env.GITHUB_EVENT_NAME === 'push' &&
  process.env.GITHUB_REF === 'refs/heads/master' &&
  failures.length === 0
) {
  mkdirSync(historyDirectory, {recursive: true});
  const historyPath = join(historyDirectory, `${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}.json`);
  writeFileSync(historyPath, `${JSON.stringify({...policyReportWithMasterRepeatCount(report), recordedAt: new Date().toISOString()}, null, 2)}\n`);
  const files = readdirSync(historyDirectory).filter((name) => name.endsWith('.json')).sort();
  for(const oldFile of files.slice(0, Math.max(0, files.length - 20))) {
    unlinkSync(join(historyDirectory, oldFile));
  }
}

if(failures.length) {
  process.stderr.write(`${failures.map((failure) => `::error::${failure}`).join('\n')}\n`);
  process.exitCode = 1;
}
