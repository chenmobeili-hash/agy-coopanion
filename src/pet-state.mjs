import { basename } from 'node:path';

const READY_TEXT = '准备好了，随时叫我。';

/**
 * Lightweight, DSH-free PetState matching the PetSnapshot / PetSession / PetResult / PetNotice
 * shapes expected by `dist/bridge.js` and `web/pet.js`.
 */
export class PetState {
  constructor(now = Date.now) {
    this.now = now;
    /** @type {Map<string, any>} */
    this.sessions = new Map();
    /** @type {Map<string, any>} */
    this.tasks = new Map();
    /** @type {Map<string, any>} */
    this.results = new Map();
    /** @type {string | null} */
    this.selected = null;
    this.revision = 0;
    this.turnCounter = 0;
  }

  /**
   * Ensure a session entry exists and update its metadata.
   */
  ensureSession({ id, label, cwd, updatedAt, loaded = false }) {
    let item = this.sessions.get(id);
    const project = cwd ? basename(cwd) : 'Antigravity';
    const ts = typeof updatedAt === 'number' ? updatedAt : updatedAt ? Date.parse(updatedAt) || this.now() : this.now();

    if (!item) {
      if (this.sessions.size >= 100) {
        const old = [...this.sessions.keys()].find(k => k !== this.selected);
        if (old) this.#removeSession(old);
      }
      item = {
        id,
        label: label || project,
        project,
        cwd: cwd || '',
        prompt: '',
        createdAt: ts,
        updatedAt: ts,
        mood: 'idle',
        text: READY_TEXT,
        reply: '',
        replyId: '',
        unread: 0,
        revision: 0,
        active: false,
        streaming: false,
        speechId: '',
        speechRevision: 0,
        chatAvailable: true,
      };
      this.sessions.set(id, item);
      this.tasks.set(id, {
        loaded,
        textBuffer: '',
        activeTools: new Map(),
      });
      this.selected ??= id;
      this.revision++;
    } else {
      if (label && (!item.prompt || item.label === item.project)) {
        item.label = label;
      }
      if (cwd) {
        item.cwd = cwd;
        item.project = project;
      }
      if (updatedAt) item.updatedAt = ts;
      const task = this.tasks.get(id);
      if (task && loaded) task.loaded = true;
    }
    return item;
  }

  isLoaded(sessionId) {
    return this.tasks.get(sessionId)?.loaded === true;
  }

  markLoaded(sessionId) {
    const task = this.tasks.get(sessionId);
    if (task) task.loaded = true;
  }

  select(sessionId) {
    if (!this.sessions.has(sessionId)) return false;
    if (this.selected === sessionId) return false;
    this.selected = sessionId;
    this.revision++;
    return true;
  }

  markRead(resultId) {
    const result = this.results.get(resultId);
    if (!result || result.read) return false;
    result.read = true;
    const session = this.sessions.get(result.sessionId);
    if (session && session.unread > 0) {
      session.unread--;
      session.revision++;
    }
    this.revision++;
    return true;
  }

  startTurn(sessionId, promptText) {
    const session = this.sessions.get(sessionId);
    const task = this.tasks.get(sessionId);
    if (!session || !task) return;

    const clean = promptText.replace(/\s+/g, ' ').trim();
    if (clean) {
      if (!session.prompt || session.label === session.project || session.label === '大肥鱼 · Antigravity') {
        session.label = Array.from(clean).slice(0, 64).join('');
      }
      session.prompt = Array.from(clean).slice(0, 160).join('');
    }
    session.updatedAt = this.now();
    session.active = true;
    session.streaming = true;
    session.speechId = `turn-${++this.turnCounter}-${this.now()}`;
    session.speechRevision++;
    delete session.completion;

    task.textBuffer = '';
    task.activeTools.clear();

    this.#present(session, 'thinking', '正在思考…');
  }

  /**
   * Handle an ACP `session/update` payload's `update` object.
   * @returns {boolean} whether presentation state changed
   */
  onUpdate(sessionId, update) {
    const session = this.sessions.get(sessionId);
    const task = this.tasks.get(sessionId);
    if (!session || !task || !update || typeof update !== 'object') return false;

    const kind = update.sessionUpdate;
    switch (kind) {
      case 'session_info_update': {
        if (typeof update.title === 'string' && update.title.trim()) {
          session.label = Array.from(update.title.trim()).slice(0, 64).join('');
          session.revision++;
          this.revision++;
          return true;
        }
        return false;
      }

      case 'agent_thought_chunk': {
        if (!session.active) return false;
        if (!task.activeTools.size && session.mood !== 'talking') {
          this.#present(session, 'thinking', '正在思考…');
          return true;
        }
        return false;
      }

      case 'tool_call':
      case 'tool_call_update': {
        if (!session.active) return false;
        const callId = update.toolCallId || update.id || update.name || update.title || 'tool';
        const label = update.title || update.name || update.kind || '工具处理';
        const status = update.status;

        if (status === 'completed' || status === 'failed' || status === 'cancelled') {
          task.activeTools.delete(callId);
          if (task.activeTools.size > 0) {
            const nextLabel = task.activeTools.values().next().value;
            this.#present(session, 'working', `正在使用工具：${nextLabel}`);
          } else if (task.textBuffer.trim()) {
            this.#present(session, 'talking', this.#preview(task.textBuffer));
          } else {
            this.#present(session, 'thinking', status === 'failed' ? '这一步遇到了问题，正在处理…' : '这一步完成了，继续想想…');
          }
        } else {
          task.activeTools.set(callId, label);
          this.#present(session, 'working', `正在使用工具：${label}`);
        }
        return true;
      }

      case 'agent_message_chunk': {
        if (!session.active) return false;
        const text = update.content?.type === 'text' ? update.content.text : '';
        if (!text) return false;
        task.textBuffer += text;
        if (text.trim()) session.speechRevision++;
        this.#present(session, 'talking', this.#preview(task.textBuffer));
        return true;
      }

      default:
        return false;
    }
  }

  onPermissionRequest(sessionId, summary) {
    const session = this.sessions.get(sessionId);
    if (!session) return undefined;
    const text = summary || '需要你的权限确认';
    this.#present(session, 'waiting', text);
    return {
      title: `${session.label} · 等你确认`,
      body: text.slice(0, 180),
      sessionId,
      kind: 'task',
      category: 'approval',
    };
  }

  finishTurn(sessionId, stopReason, errorMessage) {
    const session = this.sessions.get(sessionId);
    const task = this.tasks.get(sessionId);
    if (!session || !task) return { celebrate: false };

    session.active = false;
    session.streaming = false;
    session.updatedAt = this.now();
    task.activeTools.clear();

    const fullText = task.textBuffer.trim();
    task.textBuffer = '';

    if (errorMessage || (stopReason && stopReason !== 'end_turn' && stopReason !== 'max_tokens')) {
      const msg = errorMessage || (stopReason === 'cancelled' ? '先停在这里，随时继续。' : `任务停止（${stopReason}）`);
      const mood = stopReason === 'cancelled' ? 'idle' : 'error';
      this.#present(session, mood, msg);
      return {
        celebrate: false,
        notice: {
          title: `${session.label} · ${stopReason === 'cancelled' ? '已停止' : '需要关注'}`,
          body: msg.slice(0, 180),
          sessionId,
          kind: 'task',
          category: stopReason === 'cancelled' ? 'stopped' : 'error',
        },
      };
    }

    if (fullText) {
      const id = `${sessionId}:${this.turnCounter}:${this.now()}`;
      this.results.set(id, { id, sessionId, text: fullText, time: this.now(), read: false });
      session.reply = fullText;
      session.replyId = id;
      session.unread++;
      if (this.results.size > 200) {
        const old = [...this.results.values()].find(r => r.read) ?? this.results.values().next().value;
        if (old) {
          this.results.delete(old.id);
          const owner = this.sessions.get(old.sessionId);
          if (owner && !old.read && owner.unread > 0) owner.unread--;
        }
      }
    }

    session.completion = 'reply';
    this.#present(session, 'happy', '完成了！');

    return {
      celebrate: true,
      notice: {
        title: `${session.label} · 完成了！`,
        body: fullText.slice(0, 180) || '完成了！',
        sessionId,
        kind: 'task',
        category: 'reply',
      },
    };
  }

  settleCelebrate(sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session || session.active || session.mood !== 'happy') return false;
    this.#present(session, 'idle', READY_TEXT);
    return true;
  }

  snapshot() {
    const selected = this.selected ? this.sessions.get(this.selected) : undefined;
    const sessions = [...this.sessions.values()].sort((a, b) => b.updatedAt - a.updatedAt);
    return {
      mood: selected?.mood ?? 'idle',
      text: selected?.text ?? READY_TEXT,
      sessionId: selected?.id ?? null,
      revision: this.revision,
      active: selected?.active ?? false,
      streaming: selected?.streaming ?? false,
      speechId: selected?.speechId ?? '',
      speechRevision: selected?.speechRevision ?? 0,
      results: [...this.results.values()],
      sessions,
    };
  }

  #preview(text) {
    if (text.length <= 1200) return text;
    return `…${text.slice(-1199)}`;
  }

  #present(session, mood, text) {
    session.mood = mood;
    session.text = text;
    session.revision++;
    this.revision++;
  }

  #removeSession(id) {
    this.sessions.delete(id);
    this.tasks.delete(id);
    for (const [rid, res] of this.results) {
      if (res.sessionId === id) this.results.delete(rid);
    }
  }
}
