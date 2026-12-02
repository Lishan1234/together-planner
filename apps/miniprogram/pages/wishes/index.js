const dates = require('../../utils/dates');
const view = require('../../utils/view');
const page = require('../../utils/page');
const defaultDurations = [1, 1.5, 2, 3, 4];
const emptyDraft = () => ({ title: '', note: '', duration: 2 });
function content(wish) { return wish ? { title: wish.title, note: wish.note || '', duration: wish.duration, deletedAt: wish.deletedAt || null } : null; }
function valuesFor(duration) { return defaultDurations.includes(duration) ? defaultDurations.slice() : defaultDurations.concat(duration).sort((a, b) => a - b); }
function durationLabel(value) { const minutes = Math.round(value * 60); return minutes % 60 === 0 ? minutes / 60 + ' 小时' : minutes < 60 ? minutes + ' 分钟' : Math.floor(minutes / 60) + ' 小时 ' + minutes % 60 + ' 分钟'; }
Page({
  data: { status: 'loading', busy: false, error: '', localError: '', week: '', weekLabel: '', wishes: [], search: '', pageIndex: 0, pageCount: 1, historyPage: 0, formOpen: false, formMode: 'create', editingId: '', deleteTarget: null, formStale: false, draft: emptyDraft(), durationValues: defaultDurations, durations: defaultDurations.map(durationLabel), durationIndex: 2, expandedId: '', deletedOpen: false, deletedWishes: [], deletedCount: 0, deletedPageIndex: 0, deletedPageCount: 1 },
  onLoad() { this.setData({ week: dates.savedWeek() }); },
  onShow() { this.setData({ week: dates.savedWeek() }); page.watch(this, this.render); },
  onHide() { page.unwatch(this); },
  onUnload() { page.unwatch(this); },
  onPullDownRefresh() { return page.refresh(); },
  retry() { return page.refresh(); },
  retryPending() { return page.retryPending(this); },
  formCommand() {
    if (this.data.formMode === 'delete') return { type: 'wish.delete', payload: { wishId: this.data.deleteTarget && this.data.deleteTarget.id } };
    const draft = this.data.draft;
    const payload = { title: draft.title.trim(), note: draft.note.trim(), duration: draft.duration };
    if (this.data.formMode === 'edit') payload.wishId = this.data.editingId;
    return { type: this.data.formMode === 'edit' ? 'wish.update' : 'wish.create', payload };
  },
  resetForm() {
    this._editBaseline = null;
    this._deleteBaseline = null;
    this.setData({ formOpen: false, formMode: 'create', editingId: '', deleteTarget: null, formStale: false, draft: emptyDraft(), durationValues: defaultDurations, durations: defaultDurations.map(durationLabel), durationIndex: 2, localError: '' });
  },
  onPendingConfirmed(command) {
    if (!this.data.formOpen) return;
    const current = this.formCommand();
    if (command.type === current.type && page.samePayload(command.payload, current.payload)) this.resetForm();
  },
  render(state) {
    this._state = state;
    let formStale = false;
    if (this.data.formOpen && this.data.formMode !== 'create') {
      const id = this.data.formMode === 'edit' ? this.data.editingId : this.data.deleteTarget && this.data.deleteTarget.id;
      const wish = state.model.wishes.find(item => item.id === id);
      const baseline = this.data.formMode === 'edit' ? this._editBaseline : this._deleteBaseline;
      formStale = !wish || wish.owner !== state.actor || Boolean(wish.deletedAt) || !page.samePayload(content(wish), baseline);
    }
    this.setData(Object.assign(view.wishList(state.model, state.actor, this.data.week, this.data), { formStale, weekLabel: this.data.week.replace(/-/g, '.') + ' 起这一周' }));
  },
  openWishDetail(event){wx.navigateTo({url:'/pages/activity/index?wishId='+encodeURIComponent(event.currentTarget.dataset.id)});},
  openRequirements() { if (!this.data.busy) wx.navigateTo({ url: '/pages/requirements/index' }); },
  selectWeek(event) {
    if (this.data.busy) return;
    const value = event.detail.value;
    if (!dates.validDate(value)) return;
    const week = dates.weekOf(value);
    if (!dates.validDate(week) || !dates.validDate(dates.addDays(week, 6))) { this.setData({ localError: '这一周超出了支持的日期范围。' }); return; }
    dates.saveWeek(week); this.setData({ week, localError: '' }); if (this._state) this.render(this._state);
  },
  searchInput(event) { if (this.data.busy) return; this.setData({ search: event.detail.value, pageIndex: 0, expandedId: '', historyPage: 0 }); if (this._state) this.render(this._state); },
  changePage(event) { if (this.data.busy) return; const next = this.data.pageIndex + Number(event.currentTarget.dataset.step); if (next < 0 || next >= this.data.pageCount) return; this.setData({ pageIndex: next, expandedId: '', historyPage: 0 }); if (this._state) this.render(this._state); wx.pageScrollTo({ scrollTop: 0, duration: 150 }); },
  changeHistoryPage(event) { if (this.data.busy) return; this.setData({ historyPage: Math.max(0, this.data.historyPage + Number(event.currentTarget.dataset.step)) }); if (this._state) this.render(this._state); },
  newWish() {
    if (this.data.busy || this.data.formOpen) return;
    if (this.data.formMode !== 'create') this.resetForm();
    this.setData({ formOpen: true, formMode: 'create', formStale: false, localError: '' });
  },
  ownWish(id, deleted) {
    const state = this._state;
    const wish = state && state.model.wishes.find(item => item.id === id);
    if (!wish || wish.owner !== state.actor || Boolean(wish.deletedAt) !== Boolean(deleted)) {
      this.setData({ localError: deleted ? '只能恢复自己已删除的愿望，请刷新后重试。' : '只能修改自己的有效愿望，请刷新后重试。' });
      return null;
    }
    return wish;
  },
  editWish(event) {
    if (this.data.busy || this.data.formOpen) return;
    const wish = this.ownWish(event.currentTarget.dataset.id, false);
    if (!wish) return;
    const durationValues = valuesFor(wish.duration);
    this._editBaseline = content(wish);
    this.setData({ formOpen: true, formMode: 'edit', editingId: wish.id, deleteTarget: null, formStale: false, draft: { title: wish.title, note: wish.note || '', duration: wish.duration }, durationValues, durations: durationValues.map(durationLabel), durationIndex: durationValues.indexOf(wish.duration), localError: '' });
  },
  deleteWish(event) {
    if (this.data.busy || this.data.formOpen) return;
    const wish = this.ownWish(event.currentTarget.dataset.id, false);
    if (!wish) return;
    this._deleteBaseline = content(wish);
    this.setData({ formOpen: true, formMode: 'delete', deleteTarget: { id: wish.id, title: wish.title }, formStale: false, localError: '' });
  },
  async confirmDelete() {
    if (this.data.busy || this.data.formMode !== 'delete' || !this.data.deleteTarget) return;
    const wish = this.ownWish(this.data.deleteTarget.id, false);
    if (!wish) return;
    if (!page.samePayload(content(wish), this._deleteBaseline)) { this.setData({ formStale: true, localError: '这条愿望刚刚更新了，请关闭后重新确认要删除的内容。' }); return; }
    if (await page.mutate(this, 'wish.delete', { wishId: wish.id })) this.resetForm();
  },
  async restoreWish(event) {
    if (this.data.busy) return;
    const wish = this.ownWish(event.currentTarget.dataset.id, true);
    if (wish) await page.mutate(this, 'wish.restore', { wishId: wish.id });
  },
  toggleDeleted() { if (this.data.busy) return; this.setData({ deletedOpen: !this.data.deletedOpen }); if (this._state) this.render(this._state); },
  changeDeletedPage(event) { if (this.data.busy) return; const next = this.data.deletedPageIndex + Number(event.currentTarget.dataset.step); if (next < 0 || next >= this.data.deletedPageCount) return; this.setData({ deletedPageIndex: next }); if (this._state) this.render(this._state); },
  closeForm() { if (!this.data.busy) this.setData({ formOpen: false, localError: '' }); },
  backdropForm() {
    if (this.data.busy) return;
    if (this.data.formMode === 'delete') { this.closeForm(); return; }
    const dirty = this.data.formMode === 'edit' ? !page.samePayload({ title: this.data.draft.title, note: this.data.draft.note, duration: this.data.draft.duration, deletedAt: null }, this._editBaseline) : Boolean(this.data.draft.title || this.data.draft.note || this.data.draft.duration !== 2);
    if (dirty || this.data.pendingSave) { this.setData({ localError: '填写的内容还在这里。完成后保存，或点右上角 × 收起。' }); return; }
    this.closeForm();
  },
  stopSheetTouch() {},
  draftInput(event) { if (this.data.busy) return; const field = event.currentTarget.dataset.field; if (['title', 'note'].includes(field)) this.setData({ ['draft.' + field]: event.detail.value }); },
  durationChange(event) { if (this.data.busy) return; const index = Number(event.detail.value); if (!Number.isInteger(index) || index < 0 || index >= this.data.durationValues.length) return; this.setData({ durationIndex: index, 'draft.duration': this.data.durationValues[index] }); },
  async saveWish() {
    if (this.data.busy || this.data.formMode === 'delete') return;
    const draft = this.data.draft;
    if (!draft.title.trim()) { this.setData({ localError: '请给愿望起个名字。' }); return; }
    if (draft.title.trim().length > 120 || draft.note.trim().length > 2000) { this.setData({ localError: '标题最多 120 字，补充想法最多 2000 字。' }); return; }
    if (this.data.formMode === 'edit') {
      const wish = this.ownWish(this.data.editingId, false);
      if (!wish) return;
      if (!page.samePayload(content(wish), this._editBaseline)) { this.setData({ formStale: true, localError: '这条愿望刚刚更新了，草稿已保留。请关闭后重新打开编辑，核对最新内容。' }); return; }
    }
    const command = this.formCommand();
    if (await page.mutate(this, command.type, command.payload)) this.resetForm();
  },
  toggleHistory(event) { if (this.data.busy) return; const id = event.currentTarget.dataset.id; this.setData({ expandedId: this.data.expandedId === id ? '' : id, historyPage: 0 }); if (this._state) this.render(this._state); },
  async promote(event) {
    if (this.data.busy) return;
    const wishId = event.currentTarget.dataset.id;
    const wish = this._state && this._state.model.wishes.find(item => item.id === wishId);
    if (!wish || wish.deletedAt) { this.setData({ localError: '这个愿望已从长期清单移除，请刷新后再选择。' }); return; }
    wx.setStorageSync('together.offerWish',{id:wish.id,title:wish.title,duration:wish.duration});
    wx.switchTab({url:'/pages/week/index'});
  },
  openWeek(event) { if (this.data.busy) return; const week = event.currentTarget.dataset.week || this.data.week; dates.saveWeek(week); wx.switchTab({ url: '/pages/week/index' }); }
});
