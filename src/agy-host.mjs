#!/usr/bin/env node
import { mkdirSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ElectronBridge, isRecord } from '../dist/bridge.js';
import { chatRequest } from '../web/chat-contract.js';
import { AcpClient } from './acp-client.mjs';
import { PetState } from './pet-state.mjs';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_CWD = resolve(ROOT_DIR, 'pet-workspace');

function printHelp() {
  console.log(`agy-coopanion - Antigravity (agy acp) 桌面宠物

用法:
  node src/agy-host.mjs [选项]

选项:
  --cwd <dir>                     Agent 工作目录 (默认: ./pet-workspace)
  --model <id>                    指定模型 (例如: gemini-4-carbon, gemini-4-neon, claude-sonnet-5-5)
  --thought <level>               思考深度 (low|medium|high|xhigh, 默认: low)
  --mode <mode>                   执行模式 (default|accept-edits|auto|plan, 默认: auto)
  --size <px>                     桌宠尺寸像素 (默认: 160)
  --companionship <mode>          陪伴模式 (off|quiet|lively, 默认: lively)
  --no-roam                       关闭桌宠自动巡逻走动
  --with-history                  加载最近 5 条 Antigravity 历史会话
  --dangerously-skip-permissions  透传给 agy acp 自动批准工具权限
  --agy-path <path>               自定义 agy 可执行文件路径
  --no-pet                        不启动 Electron 窗口（无头运行）
  --smoke-test                    运行一次 ACP 端到端冒烟测试后退出
  -h, --help                      显示帮助
`);
}

function parseCliArgs(argv) {
  const { values } = parseArgs({
    args: argv,
    allowNegative: true,
    strict: true,
    options: {
      cwd: { type: 'string' },
      model: { type: 'string' },
      thought: { type: 'string', default: 'low' },
      mode: { type: 'string', default: 'auto' },
      size: { type: 'string', default: '160' },
      companionship: { type: 'string', default: 'lively' },
      roam: { type: 'boolean', default: true },
      'with-history': { type: 'boolean', default: false },
      'dangerously-skip-permissions': { type: 'boolean', default: false },
      'agy-path': { type: 'string' },
      pet: { type: 'boolean', default: true },
      'smoke-test': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  const sizeNum = Number(values.size);
  const size = Number.isFinite(sizeNum) && sizeNum >= 64 && sizeNum <= 512 ? Math.round(sizeNum) : 160;
  const companionship = ['off', 'quiet', 'lively'].includes(values.companionship) ? values.companionship : 'lively';

  return {
    cwd: resolve(values.cwd || DEFAULT_CWD),
    isDefaultCwd: !values.cwd,
    model: values.model,
    thought: values.thought,
    mode: values.mode,
    size,
    companionship,
    roam: values.roam,
    withHistory: values['with-history'],
    skipPermissions: values['dangerously-skip-permissions'],
    agyPath: values['agy-path'],
    launchPet: values.pet && !values['smoke-test'],
    smokeTest: values['smoke-test'],
    help: values.help,
  };
}

async function askPermissionInConsole(summary, options) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(`\n[权限请求] ${summary}\n是否允许本次操作？(y/N): `);
    const allow = /^y(es)?$/i.test(answer.trim());
    if (allow) {
      const opt = options.find(o => o.kind === 'allow_once') ?? options.find(o => o.kind?.startsWith('allow')) ?? options[0];
      return opt ? { outcome: { outcome: 'selected', optionId: opt.optionId } } : { outcome: { outcome: 'cancelled' } };
    }
    const rejectOpt = options.find(o => o.kind === 'reject_once') ?? options.find(o => o.kind?.startsWith('reject'));
    return rejectOpt ? { outcome: { outcome: 'selected', optionId: rejectOpt.optionId } } : { outcome: { outcome: 'cancelled' } };
  } finally {
    rl.close();
  }
}

async function applyConfigOption(acp, sessionId, configId, value) {
  if (!value) return;
  try {
    await acp.setConfigOption(sessionId, configId, value);
  } catch (err) {
    console.warn(`[agy-coopanion] 设置 ${configId}=${value} 失败（已忽略）: ${err.message}`);
  }
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  mkdirSync(opts.cwd, { recursive: true });

  const extraFlags = opts.skipPermissions ? ['--dangerously-skip-permissions'] : [];
  const acp = new AcpClient({ agyPath: opts.agyPath, extraFlags });
  const state = new PetState();
  const bridge = opts.launchPet ? new ElectronBridge() : null;

  const desktopOptions = {
    size: opts.size,
    roam: opts.roam,
    companionship: opts.companionship,
    notifications: true,
    bubbleDurationMs: 6000,
    locale: 'zh',
    systemNotifications: false,
    reminders: false,
  };

  let streamTimer;
  let celebrateTimers = new Map();
  let shuttingDown = false;

  const pushSnapshot = () => {
    if (!bridge) return;
    bridge.update(state.snapshot());
  };

  const scheduleStreamSnapshot = () => {
    if (!bridge || streamTimer) return;
    streamTimer = setTimeout(() => {
      streamTimer = undefined;
      pushSnapshot();
    }, 40);
  };

  const clearCelebrate = sessionId => {
    const t = celebrateTimers.get(sessionId);
    if (t) {
      clearTimeout(t);
      celebrateTimers.delete(sessionId);
    }
  };

  const shutdown = async (code = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (streamTimer) clearTimeout(streamTimer);
    for (const t of celebrateTimers.values()) clearTimeout(t);
    celebrateTimers.clear();
    await Promise.allSettled([
      bridge ? bridge.dispose() : Promise.resolve(),
      acp.dispose(),
    ]);
    process.exitCode = code;
  };

  process.once('SIGINT', () => void shutdown(0));
  process.once('SIGTERM', () => void shutdown(0));

  acp.on('stderr', chunk => {
    const trimmed = chunk.trim();
    if (trimmed && !opts.smokeTest) {
      console.error(`[agy stderr] ${trimmed}`);
    }
  });

  acp.on('update', params => {
    if (!params?.sessionId || !params?.update) return;
    if (state.onUpdate(params.sessionId, params.update)) {
      scheduleStreamSnapshot();
    }
  });

  acp.on('request', async req => {
    if (req.method !== 'session/request_permission') {
      req.reject(-32601, `Unsupported client method: ${req.method}`);
      return;
    }
    const params = req.params || {};
    const sessionId = params.sessionId;
    const toolTitle = params.toolCall?.title || params.toolCall?.name || '执行工具';
    const summary = `需要确认：${toolTitle}`;
    const notice = sessionId ? state.onPermissionRequest(sessionId, summary) : undefined;
    pushSnapshot();
    if (bridge && notice) bridge.notify(notice);

    const options = Array.isArray(params.options) ? params.options : [];
    if (process.stdin.isTTY && !opts.smokeTest) {
      try {
        const outcome = await askPermissionInConsole(summary, options);
        req.respond(outcome);
        return;
      } catch {}
    }
    const rejectOpt = options.find(o => o.kind === 'reject_once') ?? options.find(o => o.kind?.startsWith('reject'));
    req.respond(
      rejectOpt
        ? { outcome: { outcome: 'selected', optionId: rejectOpt.optionId } }
        : { outcome: { outcome: 'cancelled' } },
    );
  });

  acp.on('exit', ({ code, signal }) => {
    if (!shuttingDown) {
      console.error(`[agy-coopanion] agy acp 意外退出 (code=${code}, signal=${signal})`);
      void shutdown(1);
    }
  });

  console.log(`[agy-coopanion] 正在初始化 agy acp (cwd: ${opts.cwd})...`);
  await acp.initialize();

  const created = await acp.newSession(opts.cwd, []);
  const primaryId = created.sessionId;
  const primaryLabel = opts.isDefaultCwd ? '大肥鱼 · Antigravity' : `桌宠 · ${basename(opts.cwd)}`;
  state.ensureSession({ id: primaryId, label: primaryLabel, cwd: opts.cwd, loaded: true });
  state.select(primaryId);

  await applyConfigOption(acp, primaryId, 'model', opts.model);
  await applyConfigOption(acp, primaryId, 'thought_level', opts.thought);
  await applyConfigOption(acp, primaryId, 'mode', opts.mode);

  if (opts.withHistory) {
    try {
      const list = await acp.listSessions();
      const recent = (list?.sessions || []).filter(s => s.sessionId !== primaryId).slice(0, 5);
      for (const s of recent) {
        state.ensureSession({
          id: s.sessionId,
          label: s.title && s.title !== '.' ? s.title : undefined,
          cwd: s.cwd || opts.cwd,
          updatedAt: s.updatedAt,
          loaded: false,
        });
      }
    } catch (err) {
      console.warn(`[agy-coopanion] 获取历史会话失败（已忽略）: ${err.message}`);
    }
  }

  // Per-session prompt queue and requestId deduplication
  const sessionQueues = new Map();
  const seenRequests = new Map();

  const runPrompt = async (sessionId, text) => {
    const session = state.sessions.get(sessionId);
    if (!session) throw new Error('session/not-found');
    if (!state.isLoaded(sessionId)) {
      await acp.resumeSession(sessionId, session.cwd || opts.cwd);
      state.markLoaded(sessionId);
      await applyConfigOption(acp, sessionId, 'model', opts.model);
      await applyConfigOption(acp, sessionId, 'thought_level', opts.thought);
      await applyConfigOption(acp, sessionId, 'mode', opts.mode);
    }

    clearCelebrate(sessionId);
    state.startTurn(sessionId, text);
    pushSnapshot();

    let stopReason;
    let errMsg;
    try {
      const res = await acp.prompt(sessionId, text);
      stopReason = res?.stopReason || 'end_turn';
    } catch (err) {
      errMsg = err?.message || String(err);
    }

    if (streamTimer) {
      clearTimeout(streamTimer);
      streamTimer = undefined;
    }

    const outcome = state.finishTurn(sessionId, stopReason, errMsg);
    pushSnapshot();
    if (bridge && outcome.notice) {
      bridge.notify(outcome.notice);
    }
    if (outcome.celebrate) {
      const timer = setTimeout(() => {
        celebrateTimers.delete(sessionId);
        if (state.settleCelebrate(sessionId)) {
          pushSnapshot();
        }
      }, 2500);
      celebrateTimers.set(sessionId, timer);
    }
    return outcome;
  };

  if (opts.smokeTest) {
    console.log(`[smoke-test] 会话已创建: ${primaryId}`);
    const seenMoods = new Set();
    const recordMood = () => {
      const snap = state.snapshot();
      seenMoods.add(snap.mood);
    };
    acp.on('update', recordMood);

    state.startTurn(primaryId, '用一句话打个招呼');
    recordMood();
    const res = await acp.prompt(primaryId, '用一句话打个招呼');
    const outcome = state.finishTurn(primaryId, res?.stopReason || 'end_turn');
    recordMood();
    const snap = state.snapshot();
    console.log(`[smoke-test] stopReason=${res?.stopReason}, moods=[${[...seenMoods].join(' -> ')}], reply=${JSON.stringify(snap.sessions[0]?.reply)}`);
    console.log(`[smoke-test] results=${snap.results.length}, notice=${JSON.stringify(outcome.notice?.body)}`);
    await shutdown(0);
    return;
  }

  if (bridge) {
    bridge.on('failure', err => {
      console.error(`[agy-coopanion] Electron 桌宠错误: ${err.message}`);
    });

    bridge.onLifecycle(lifecycle => {
      if (!lifecycle.running && !shuttingDown) {
        console.log('[agy-coopanion] 桌宠窗口已关闭，正在退出...');
        void shutdown(lifecycle.unexpected ? 1 : 0);
      }
    });

    bridge.onAction(action => {
      if (!isRecord(action)) return;

      if (action.type === 'select' && typeof action.sessionId === 'string') {
        if (state.select(action.sessionId)) pushSnapshot();
        return;
      }

      if (action.type === 'read' && typeof action.resultId === 'string') {
        if (state.markRead(action.resultId)) pushSnapshot();
        return;
      }

      if (action.type === 'open-session' && typeof action.sessionId === 'string') {
        console.log(`[agy-coopanion] 请求定位会话: ${action.sessionId} (可使用 agy -r ${action.sessionId} 恢复)`);
        if (state.select(action.sessionId)) pushSnapshot();
        return;
      }

      if (action.type === 'preference') {
        if (action.field === 'roam' && typeof action.value === 'boolean') {
          desktopOptions.roam = action.value;
          bridge.configure(desktopOptions);
        } else if (action.field === 'notifications' && typeof action.value === 'boolean') {
          desktopOptions.notifications = action.value;
          bridge.configure(desktopOptions);
        } else if (action.field === 'companionship' && ['off', 'quiet', 'lively'].includes(action.value)) {
          desktopOptions.companionship = action.value;
          bridge.configure(desktopOptions);
        }
        return;
      }

      if (action.type !== 'chat') return;
      const req = chatRequest(action);
      if (!req) return;

      const identity = JSON.stringify(req);
      if (seenRequests.has(req.requestId) && seenRequests.get(req.requestId) !== identity) {
        bridge.chatResult({
          type: 'chat-result',
          sessionId: req.sessionId,
          requestId: req.requestId,
          status: 'failed',
          code: 'coopanion/request-conflict',
        });
        return;
      }
      if (seenRequests.has(req.requestId)) {
        bridge.chatResult({ type: 'chat-result', sessionId: req.sessionId, requestId: req.requestId, status: 'accepted' });
        return;
      }
      seenRequests.set(req.requestId, identity);
      if (seenRequests.size > 512) {
        seenRequests.delete(seenRequests.keys().next().value);
      }

      if (!state.sessions.has(req.sessionId)) {
        bridge.chatResult({
          type: 'chat-result',
          sessionId: req.sessionId,
          requestId: req.requestId,
          status: 'failed',
          code: 'session/not-found',
        });
        return;
      }

      bridge.chatResult({ type: 'chat-result', sessionId: req.sessionId, requestId: req.requestId, status: 'accepted' });

      const prev = sessionQueues.get(req.sessionId) ?? Promise.resolve();
      const task = prev
        .catch(() => {})
        .then(() => runPrompt(req.sessionId, req.text));
      sessionQueues.set(req.sessionId, task);
      void task.finally(() => {
        if (sessionQueues.get(req.sessionId) === task) {
          sessionQueues.delete(req.sessionId);
        }
      });
    });

    console.log('[agy-coopanion] 正在启动 Electron 桌宠窗口...');
    await bridge.start(desktopOptions);
    pushSnapshot();
    console.log(`[agy-coopanion] 桌宠已就绪！当前会话: ${primaryId}`);
  } else {
    console.log(`[agy-coopanion] 无头模式已就绪，会话: ${primaryId}（按 Ctrl+C 退出）`);
  }
}

main().catch(err => {
  console.error('[agy-coopanion] 启动失败:', err);
  process.exit(1);
});
