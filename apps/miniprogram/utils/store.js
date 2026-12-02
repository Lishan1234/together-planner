const api = require('./api');
const config = require('../config');
let state = { status: 'loading', actor: null, model: null, refreshing: false, busy: false, pendingSave: null, error: '', errorCode: '' };
let listeners = [];
let fetching = null;
let timer = null;
let pending = null;
const pendingKey = () => 'together.pending.' + config.cloudEnv;
const copy = value => JSON.parse(JSON.stringify(value));
function stable(value) { if (value === null || typeof value !== 'object') return JSON.stringify(value); if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']'; return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + stable(value[key])).join(',') + '}'; }
function pendingSummary() {
  if (!pending || !pending.uncertain || pending.actor !== state.actor) return null;
  if (pending.request.command.type === 'requirement.create') return { label: '需求' };
  const labels = { 'activity.read':'动态已读状态', 'schedule.offer':'共同安排', 'round.update':'日程修改', 'wish.create': '愿望', 'wish.update': '愿望修改', 'wish.delete': '愿望删除', 'wish.restore': '愿望恢复', 'memory.create': '记事', 'round.promote': '本周提议', 'round.respond': '意愿回应', 'round.return': '本周安排', 'time.propose': '时间提议', 'time.confirm': '时间确认', 'time.withdraw': '时间提议', 'personal.create': '个人安排', 'personal.move': '个人安排', 'personal.update':'日程修改', 'personal.delete':'日程删除', 'round.cancel':'日程取消', 'workday.set': '工作日设置' };
  return { label: labels[pending.request.command.type] || '操作' };
}
function savePending() { try { if (typeof wx.setStorageSync === 'function') wx.setStorageSync(pendingKey(), pending ? copy(pending) : null); } catch (_) { /* The in-memory request still protects retries in this session. */ } }
function clearPending() { pending = null; try { if (typeof wx.removeStorageSync === 'function') wx.removeStorageSync(pendingKey()); } catch (_) {} publish({ pendingSave: null }); }
function loadPending() {
  try {
    const saved = typeof wx.getStorageSync === 'function' && wx.getStorageSync(pendingKey());
    const request = saved && saved.request;
    if (saved && ['A', 'B'].includes(saved.actor) && request && request.action === 'command' && Number.isSafeInteger(request.expectedRevision) && request.expectedRevision >= 0 && request.command && typeof request.command.id === 'string' && typeof request.command.type === 'string' && request.command.payload && typeof request.command.payload === 'object' && !Array.isArray(request.command.payload)) pending = { actor: saved.actor, request: { action: 'command', expectedRevision: request.expectedRevision, command: { id: request.command.id, type: request.command.type, payload: copy(request.command.payload) } }, uncertain: true };
  } catch (_) { pending = null; }
}
function publish(patch) { state = Object.assign({}, state, patch); listeners.slice().forEach(listener => listener(state)); }
function receive(value) {
  if (state.actor && state.actor !== value.actor) throw api.error('IDENTITY_CHANGED', '成员身份发生变化，请重新打开小程序。');
  if (pending && pending.actor !== value.actor) clearPending();
  if (state.model && value.model.revision < state.model.revision) return;
  publish({ status: 'ready', actor: value.actor, model: value.model, error: '', errorCode: '' });
  publish({ pendingSave: pendingSummary() });
}
function failed(error) {
  if (error.code === 'BINDING_REQUIRED') publish({ status: 'binding', actor: null, model: null, error: '', errorCode: error.code });
  else publish({ status: error.code === 'SETUP_REQUIRED' ? 'setup' : state.model ? 'ready' : 'error', error: error.message, errorCode: error.code || 'UNKNOWN' });
}
function initialize() { try { api.initialize(); loadPending(); } catch (error) { failed(error); } }
function refresh() {
  if (!api.isConfigured()) return Promise.resolve(null);
  if (fetching) return fetching;
  const observedActor = state.actor;
  const observedModel = state.model;
  publish({ refreshing: true });
  fetching = api.call({ action: 'bootstrap' }).then(value => { receive(value); return value; }).catch(error => {
    // A read started before a binding or save may finish afterwards. Its old
    // failure must not erase the member or data that the write just confirmed.
    if (!state.busy && state.actor === observedActor && state.model === observedModel) failed(error);
    throw error;
  }).finally(() => { fetching = null; publish({ refreshing: false }); });
  return fetching;
}
async function command(type, payload) {
  if (state.busy) throw api.error('BUSY', '上一项操作还在保存，请稍等。');
  if (!state.actor || !state.model) throw api.error('BINDING_REQUIRED', '请先绑定你的成员身份。');
  const snapshot = copy(payload);
  if (pending && (pending.actor !== state.actor || pending.request.command.type !== type || stable(pending.request.command.payload) !== stable(snapshot))) throw api.error('PENDING_SAVE', '还有一项保存没有确认结果。请先点“核对上次保存”，确认完成后再提交新的内容。');
  publish({ busy: true, error: '', errorCode: '' });
  const request = pending ? pending.request : { action: 'command', expectedRevision: state.model.revision, command: { id: 'mp-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12), type, payload: snapshot } };
  if (!pending) { pending = { actor: state.actor, request, uncertain: false }; savePending(); }
  try { const value = await api.call(request); receive(value); clearPending(); return value; }
  catch (error) {
    if (['NETWORK', 'PROTOCOL', 'INTERNAL_ERROR', 'IDENTITY_CHANGED'].includes(error.code)) { pending.uncertain = true; savePending(); publish({ pendingSave: pendingSummary() }); }
    else clearPending();
    if (error.code === 'CONFLICT') {
      try { if (fetching) await fetching.catch(() => {}); await refresh(); } catch (_) { /* Keep the last confirmed snapshot. */ }
      const conflict = api.error('CONFLICT', '另一半刚刚更新了安排，已尝试刷新最新内容。请检查后重新操作。');
      failed(conflict); throw conflict;
    }
    failed(error); throw error;
  } finally { publish({ busy: false }); }
}
function retryPending() {
  if (!pending) return Promise.resolve(null);
  return command(pending.request.command.type, copy(pending.request.command.payload));
}
async function claimBinding(code) {
  if (!api.isConfigured()) throw api.error('SETUP_REQUIRED', state.error || '小程序尚未完成配置。');
  if (state.busy) throw api.error('BUSY', '正在绑定，请稍等。');
  publish({ busy: true, error: '', errorCode: '' });
  try { const value = await api.call({ action: 'claimBinding', code }); receive(value); return value; }
  catch (error) { failed(error); throw error; }
  finally { publish({ busy: false }); }
}
function subscribe(listener) { listeners.push(listener); listener(state); return () => { listeners = listeners.filter(item => item !== listener); }; }
function stopPolling() { if (timer) clearInterval(timer); timer = null; }
function startPolling() { stopPolling(); if (api.isConfigured()) timer = setInterval(() => refresh().catch(() => {}), config.pollInterval); }
module.exports = { initialize, refresh, command, retryPending, getPendingCommand: () => pending ? copy(pending.request.command) : null, claimBinding, subscribe, startPolling, stopPolling, getState: () => state, isConfigured: api.isConfigured };
