const store = require('../../utils/store');

const INVALID_CODE = '绑定码无效、已过期或已使用。请在网页中登录你自己的账号，重新生成绑定码，并在 10 分钟内使用。';
const UNCONFIRMED = '暂未确认绑定结果。请重新检查身份；如果刚才已经绑定成功，会直接进入，无需再次使用绑定码。';

Page({
  data: { status: 'loading', busy: false, checking: false, submitting: false, code: '', error: '', serviceError: '', configured: false, navigationFailed: false },
  onShow() {
    this._active = true;
    this._leaving = false;
    if (this._unsubscribe) this._unsubscribe();
    this._unsubscribe = store.subscribe(state => {
      if (!this._active) return;
      this.syncState(state);
      if (state.status === 'ready') {
        this.setData({ code: '', serviceError: '' });
        if (!this.data.navigationFailed) this.setData({ error: '' });
        if (!this._leaving && !this.data.navigationFailed) this.enterWeek();
      }
    });
    if (store.isConfigured() && store.getState().status !== 'ready' && !store.getState().busy) this.checkIdentity();
  },
  onHide() { this.detach(); },
  onUnload() { this.detach(); this.setData({ code: '' }); },
  detach() {
    this._active = false;
    if (this._unsubscribe) this._unsubscribe();
    this._unsubscribe = null;
  },
  syncState(state) {
    const checking = Boolean(this._checking || state.refreshing);
    this.setData({
      status: state.status, checking, submitting: Boolean(this._submitting),
      busy: Boolean(state.busy || checking || this._submitting),
      configured: store.isConfigured(),
      serviceError: state.status === 'binding' ? '' : state.error || ''
    });
  },
  enterWeek() {
    if (!this._active || this._leaving) return;
    this._leaving = true;
    this.setData({ navigationFailed: false, error: '' });
    wx.switchTab({
      url: '/pages/week/index',
      fail: () => {
        this._leaving = false;
        if (this._active) this.setData({ navigationFailed: true, error: '身份已连接，但页面暂时没有打开。请点“进入这一周”重试。' });
      }
    });
  },
  codeInput(event) { if (!this.data.busy) this.setData({ code: event.detail.value, error: '', serviceError: '' }); },
  checkIdentity() {
    if (this._checkingPromise) return this._checkingPromise;
    if (!store.isConfigured() || this._submitting) return Promise.resolve(false);
    this._checking = true;
    this.setData({ error: '' });
    this.syncState(store.getState());
    this._checkingPromise = store.refresh().then(() => store.getState().status === 'ready').catch(error => {
      if (this._active) this.setData({ error: error.code === 'BINDING_REQUIRED' ? '' : error.message });
      return false;
    }).finally(() => {
      this._checking = false;
      this._checkingPromise = null;
      if (this._active) this.syncState(store.getState());
    });
    return this._checkingPromise;
  },
  async bindAccount() {
    if (this.data.busy) return;
    const code = this.data.code.trim();
    if (!/^[A-Za-z0-9_-]{43}$/.test(code)) { this.setData({ error: code ? '请完整粘贴网页生成的绑定码，不要填写邮箱、密码或账号编号。' : '请填写网页中生成的一次性绑定码。' }); return; }
    this._submitting = true;
    this.setData({ error: '', serviceError: '' });
    this.syncState(store.getState());
    try {
      await store.claimBinding(code);
      if (this._active) this.setData({ code: '' });
    } catch (error) {
      if (error.code === 'INVALID_BINDING') {
        if (this._active) this.setData({ code: '', error: INVALID_CODE });
      } else if (['ALREADY_BOUND', 'NETWORK', 'PROTOCOL', 'INTERNAL_ERROR'].includes(error.code)) {
        // A lost reply may mean the one-time code has already been consumed.
        // Check the trusted WeChat identity; do not blindly submit it again.
        let connected = false;
        try { await store.refresh(); connected = store.getState().status === 'ready'; } catch (_) {}
        if (this._active && !connected) this.setData({ error: error.code === 'ALREADY_BOUND' ? '当前微信已经绑定。暂时无法打开空间，请重新检查身份，无需再次填写绑定码。' : UNCONFIRMED });
      } else if (this._active) this.setData({ error: error.message || '暂时无法完成绑定，请稍后重试。' });
    } finally {
      this._submitting = false;
      if (this._active) this.syncState(store.getState());
    }
  },
  retry() {
    if (this.data.busy) return;
    if (store.getState().status === 'ready') this.enterWeek();
    else return this.checkIdentity();
  }
});
