const dates = require('../../utils/dates');
const view = require('../../utils/view');
const page = require('../../utils/page');
Page({
  data: { status: 'loading', busy: false, error: '', localError: '', memories: [], pageIndex: 0, pageCount: 1, totalCount: 0, formOpen: false, today: '', participants: ['我们俩', '我自己', '另一半自己'], participantIndex: 0, draft: { title: '', date: '', start: '12:00', note: '' } },
  onLoad() { const now = dates.chinaNow(); this.setData({ today: now.date, 'draft.date': now.date, 'draft.start': now.time }); },
  onShow() { this.setData({ today: dates.chinaNow().date }); page.watch(this, this.render); },
  onHide() { page.unwatch(this); },
  onUnload() { page.unwatch(this); },
  onPullDownRefresh() { page.refresh(); },
  retry() { page.refresh(); },
  retryPending() { return page.retryPending(this); },
  onPendingConfirmed(command) {
    if (!this._state || !this.data.formOpen || command.type !== 'memory.create') return;
    const draft = this.data.draft;
    const participants = ['both', this._state.actor, view.other(this._state.actor)][this.data.participantIndex];
    if (page.samePayload(command.payload, { title: draft.title.trim(), date: draft.date, start: draft.start, participants, note: draft.note.trim() })) this.setData({ formOpen: false, participantIndex: 0, draft: { title: '', date: dates.chinaNow().date, start: dates.chinaNow().time, note: '' } });
  },
  render(state) { this._state = state; const sorted = state.model.memories.slice().sort((a, b) => (b.date + b.start).localeCompare(a.date + a.start)); const pageCount = Math.max(1, Math.ceil(sorted.length / 20)); const pageIndex = Math.max(0, Math.min(this.data.pageIndex, pageCount - 1)); const selected = sorted.slice(pageIndex * 20, (pageIndex + 1) * 20); const memories = selected.map((item, index) => Object.assign({}, item, { dateLabel: item.date.replace(/-/g, '.'), showDate: !index || selected[index - 1].date !== item.date, participantLabel: view.participant(item.participants, state.actor) })); this.setData({ memories, pageCount, pageIndex, totalCount: sorted.length }); },
  changePage(event) { const next = this.data.pageIndex + Number(event.currentTarget.dataset.step); if (next < 0 || next >= this.data.pageCount) return; this.setData({ pageIndex: next }); if (this._state) this.render(this._state); wx.pageScrollTo({ scrollTop: 0, duration: 150 }); },
  newMemory() { if (!this.data.busy) this.setData({ formOpen: true, localError: '' }); },
  closeForm() { if (!this.data.busy) this.setData({ formOpen: false, localError: '' }); },
  backdropForm() { if (this.data.busy) return; if (this.data.draft.title.trim() || this.data.draft.note.trim()) { this.setData({ localError: '内容还在，记好后点“记下来”；也可以关闭，稍后继续。' }); return; } this.closeForm(); },
  stopSheetTouch() {},
  draftInput(event) { if (this.data.busy) return; const field = event.currentTarget.dataset.field; if (['title', 'date', 'start', 'note'].includes(field)) this.setData({ ['draft.' + field]: event.detail.value }); },
  participantsChange(event) { if (!this.data.busy) this.setData({ participantIndex: Number(event.detail.value) }); },
  async saveMemory() {
    if (this.data.busy) return;
    const draft = this.data.draft;
    const now = dates.chinaNow();
    if (!draft.title.trim()) { this.setData({ localError: '请写下真正做过的事。' }); return; }
    if (!dates.validDate(draft.date) || !draft.start || draft.date + ' ' + draft.start > now.date + ' ' + now.time) { this.setData({ localError: '记事不能晚于现在，请检查日期和时间。' }); return; }
    if (!this._state) return;
    const actor = this._state.actor;
    const participants = ['both', actor, view.other(actor)][this.data.participantIndex];
    if (await page.mutate(this, 'memory.create', { title: draft.title.trim(), date: draft.date, start: draft.start, participants, note: draft.note.trim() })) { this.setData({ formOpen: false, participantIndex: 0, pageIndex: 0, draft: { title: '', date: now.date, start: now.time, note: '' } }); if (this._state) this.render(this._state); }
  }
});
