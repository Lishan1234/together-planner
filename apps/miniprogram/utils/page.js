const store = require('./store');
function watch(page, render) {
  if (page._unsubscribe) page._unsubscribe();
  page._unsubscribe = store.subscribe(state => {
    page.setData({ status: state.status, busy: state.busy, refreshing: state.refreshing, pendingSave: state.pendingSave, error: state.error, errorCode: state.errorCode });
    if (state.status === 'binding' && !page._bindingRedirect) { page._bindingRedirect = true; wx.reLaunch({ url: '/pages/binding/index' }); return; }
    if (state.status === 'ready') { page._bindingRedirect = false; render.call(page, state); }
  });
  store.startPolling();
  store.refresh().catch(() => {});
}
function unwatch(page) { if (page._unsubscribe) page._unsubscribe(); page._unsubscribe = null; store.stopPolling(); }
async function mutate(page, type, payload) {
  page.setData({ localError: '' });
  try { await store.command(type, payload); wx.showToast({ title: '已保存', icon: 'success' }); return true; }
  catch (error) { page.setData({ localError: error.message }); if (error.code === 'BINDING_REQUIRED') wx.reLaunch({ url: '/pages/binding/index' }); return false; }
}
function refresh() { return store.refresh().catch(() => {}).finally(() => wx.stopPullDownRefresh()); }
async function retryPending(page) {
  const command = store.getPendingCommand();
  if (!command) return;
  page.setData({ localError: '' });
  try { await store.retryPending(); if (typeof page.onPendingConfirmed === 'function') page.onPendingConfirmed(command); wx.showToast({ title: '上次保存已核对', icon: 'success' }); }
  catch (error) { page.setData({ localError: error.message }); }
}
function samePayload(left, right) { const stable = value => value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + stable(value[key])).join(',') + '}' : JSON.stringify(value); return stable(left) === stable(right); }
module.exports = { watch, unwatch, mutate, refresh, retryPending, samePayload };
