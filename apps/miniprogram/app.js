const store = require('./utils/store');
App({
  onLaunch() { store.initialize(); },
  onShow() { if (store.isConfigured() && !store.getState().busy) store.refresh().catch(() => {}); },
  onHide() { store.stopPolling(); }
});
