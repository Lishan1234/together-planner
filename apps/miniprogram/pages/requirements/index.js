const requirements = require('../../utils/requirements');
const page = require('../../utils/page');
Page({
  data: { status: 'loading', busy: false, error: '', localError: '', draft: '', requirements: [], pageIndex: 0, pageCount: 1 },
  onShow() { page.watch(this, this.render); },
  onHide() { page.unwatch(this); },
  onUnload() { page.unwatch(this); },
  onPullDownRefresh() { return page.refresh(); },
  retry() { return page.refresh(); },
  retryPending() { return page.retryPending(this); },
  render(state) { this._state = state; this.setData(requirements.list(state.model, this.data.pageIndex)); },
  draftInput(event) { if (!this.data.busy) this.setData({ draft: event.detail.value, localError: '' }); },
  onPendingConfirmed(command) {
    if (command.type === 'requirement.create' && page.samePayload(command.payload, { content: this.data.draft.trim() })) this.setData({ draft: '', localError: '', pageIndex: 0 });
    if (this._state) this.render(this._state);
  },
  async collectRequirement() {
    if (this.data.busy) return;
    const content = this.data.draft.trim();
    if (!content) { this.setData({ localError: '写下一句话或一段想法吧。' }); return; }
    if (content.length > 2000) { this.setData({ localError: '需求内容最多 2000 字。' }); return; }
    if (await page.mutate(this, 'requirement.create', { content })) {
      this.setData({ draft: '', localError: '', pageIndex: 0 });
      if (this._state) this.render(this._state);
    }
  },
  changePage(event) {
    if (this.data.busy) return;
    const next = this.data.pageIndex + Number(event.currentTarget.dataset.step);
    if (next < 0 || next >= this.data.pageCount) return;
    this.setData({ pageIndex: next });
    if (this._state) this.render(this._state);
  }
});
