const dates = require('../../utils/dates');
const view = require('../../utils/view');
const page = require('../../utils/page');
const activity=require('../../utils/activity');
const roundStamp = round => JSON.stringify({ intent: round.intent, withdrawn: round.withdrawn, proposal: round.proposal, confirmed: round.confirmed, wishSnapshot:round.wishSnapshot });
const personalStamp = item => JSON.stringify({ title:item.title,deletedAt:item.deletedAt || null,date: item.date, start: item.start, end: item.end });
const validTime = value => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
Page({
  data: { status: 'loading', busy: false, error: '', localError: '', week: '', weekLabel: '', selectedDay: '', days: [], activeTab: 'schedule', calendarMode: 'week', weekTimeline: { days: [], slots: [], height: 450 }, weekSummary: '', responseCount: 0, daySummary: '', groups: { mine: [], ready: [], waiting: [], undecided: [], deferred: [] }, waitingOpen: false, extraOpen: false, deferredOpen: false, selectedSource: null, form: null, detail: null, timeline: { events: [], slots: [] }, legend: [{ label: '我的事项', className: '' }, { label: '对方事项', className: '' }, { label: '双方已确认', className: 'shared' }, { label: '待确认提议', className: 'proposal' }] },
  openNotifications(){wx.navigateTo({url:'/pages/activity/index'});},
  openWishDetail(){const detail=this.data.detail;const round=detail && this._state.model.rounds.find(r=>r.id===detail.roundId);if(round)wx.navigateTo({url:'/pages/activity/index?wishId='+encodeURIComponent(round.wishId)});},
  openReleases() { wx.navigateTo({url:'/pages/releases/index'}); },
  onLoad() { const week = dates.savedWeek(); const today = dates.chinaNow().date; this.setData({ week, selectedDay: today >= week && today <= dates.addDays(week, 6) ? today : week }); },
  onShow() {
    const preferred = dates.savedWeek();
    if (preferred !== this.data.week) this.setData({ week: preferred, selectedDay: preferred, selectedSource: null, detail: null, form: null, localError: '' });
    const draft=wx.getStorageSync('together.offerWish');
    if(draft){wx.removeStorageSync('together.offerWish');this.setData({selectedSource:{wishId:draft.id,title:draft.title,duration:draft.duration*60},activeTab:'schedule',form:null,detail:null});}
    page.watch(this, this.render);
  },
  onHide() { page.unwatch(this); },
  onUnload() { page.unwatch(this); },
  onPullDownRefresh() { page.refresh(); },
  retry() { page.refresh(); },
  retryPending() { return page.retryPending(this); },
  onPendingConfirmed(command) {
    const form=this.data.form;
    if(this._submittedForm && JSON.stringify(form)===this._submittedForm.form && command.type===this._submittedForm.type && page.samePayload(command.payload,this._submittedForm.payload)){this.setData({form:null,selectedSource:null,detail:null});return;}
    if(!form){const detail=this.data.detail;if(detail && ((command.type==='personal.delete' && command.payload.id===detail.id) || (command.type==='round.cancel' && command.payload.roundId===detail.roundId)))this.setData({detail:null});return;}
    let type,payload;
    if(form.kind==='time'){
      type='time.propose';payload={roundId:form.roundId,date:form.date,start:form.start,end:form.end};
      if(form.editContent)payload.content={title:form.title.trim(),note:form.note || '',duration:(dates.minutes(form.end)-dates.minutes(form.start))/60};
      else if(command.payload.content)payload.content=command.payload.content;
    }else{
      type=form.id?(command.type==='personal.update'?'personal.update':'personal.move'):'personal.create';
      payload=form.id?{id:form.id,date:form.date,start:form.start,end:form.end,...(type==='personal.update'?{title:form.title.trim()}:{})}:{title:form.title.trim(),date:form.date,start:form.start,end:form.end};
    }
    if(command.type===type && page.samePayload(command.payload,payload))this.setData({form:null,selectedSource:null,detail:null});
  },
  render(state) {
    this._state = state;
    const week = this.data.week || dates.savedWeek();
    const day = this.data.selectedDay || week;
    const days = Array.from({ length: 7 }, (_, index) => { const date = dates.addDays(week, index); return { date, weekday: '周' + dates.weekday(date), short: date.slice(8), selected: date === day, work: dates.workday(state.model, date) }; });
    const events = view.dailyEvents(state.model, state.actor, day);
    const work = dates.workday(state.model, day);
    const legend = [{ label: '我的事项', className: 'personal-' + state.actor.toLowerCase() }, { label: '对方事项', className: 'personal-' + view.other(state.actor).toLowerCase() }, { label: '双方已确认', className: 'shared' }, { label: '待确认提议', className: 'proposal' }];
    const groups = view.groups(state.model, state.actor, week);
    const counts = ['personal', 'confirmed', 'proposal'].map(type => events.filter(item => item.type === type).length);
    const daySummary = events.length ? '个人 ' + counts[0] + ' · 已约定 ' + counts[1] + ' · 候选 ' + counts[2] : '这天还没有安排，点空白时间记一件事。';
    const weekTimeline = view.weeklyTimeline(state.model, state.actor, week, day);
    const weekEvents = weekTimeline.days.flatMap(item => item.events);
    const weekCounts = ['personal', 'confirmed', 'proposal'].map(type => weekEvents.filter(item => item.type === type).length);
    const weekSummary = weekEvents.length ? '个人 ' + weekCounts[0] + ' · 已约定 ' + weekCounts[1] + ' · 候选 ' + weekCounts[2] : '这一周还没有排定时间。';
    this.setData({activityUnread:activity.notifications(state.model,state.actor).unread,offerWishes:view.wishList(state.model,state.actor,week,{}).wishes,offerWishTitles:view.wishList(state.model,state.actor,week,{}).wishes.map(w=>w.title), week, weekLabel: week.replace(/-/g, '.') + ' — ' + dates.addDays(week, 6).slice(5).replace('-', '.'), days, selectedDay: day, dayLabel: dates.label(day), isWorkday: work, groups, responseCount: groups.mine.length, daySummary, timeline: view.timeline(events, work), weekTimeline, weekSummary, legend });
    if (this.data.detail) {
      const next = weekEvents.find(item => item.key === this.data.detail.key);
      const previous = this.data.detail;
      const unchanged = next && next.proposalId === previous.proposalId && next.date === previous.date && next.start === previous.start && next.end === previous.end;
      this.setData({ detail: unchanged ? next : null });
    }
    if (this.data.selectedSource && !this.data.selectedSource.wishId) {
      const round = this.eligibleRound(this.data.selectedSource.roundId);
      if (!round) this.setData({ selectedSource: null });
      else this.setData({ selectedSource: this.roundSource(round) });
    }
  },
  setWeek(value) {
    if (this.data.busy) return;
    if (!dates.validDate(value)) { this.setData({ localError: '请选择有效日期。' }); return; }
    const week = dates.weekOf(value);
    if (!dates.validDate(week) || !dates.validDate(dates.addDays(week, 6))) { this.setData({ localError: '这一周超出了支持的日期范围。' }); return; }
    dates.saveWeek(week);
    this.setData({ week, selectedDay: week, selectedSource: null, detail: null, form: null, localError: '', waitingOpen: false, extraOpen: false, deferredOpen: false });
    if (this._state) this.render(this._state);
  },
  previousWeek() { this.setWeek(dates.addDays(this.data.week, -7)); },
  nextWeek() { this.setWeek(dates.addDays(this.data.week, 7)); },
  currentWeek() { this.setWeek(dates.chinaNow().date); },
  chooseWeek(event) { this.setWeek(event.detail.value); },
  selectDay(event) { if (this.data.busy) return; const date = event.currentTarget.dataset.date; if (!dates.validDate(date) || dates.weekOf(date) !== this.data.week) return; this.setData({ selectedDay: date, detail: null, localError: '' }); if (this._state) this.render(this._state); },
  selectCalendarMode(event) { if (this.data.busy || this.data.form) return; const mode = event.currentTarget.dataset.mode; if (!['week', 'day'].includes(mode)) return; this.setData({ calendarMode: mode, detail: null, localError: '' }); },
  showDay(event) { if (this.data.busy || this.data.form) return; const date = event.currentTarget.dataset.date; if (!dates.validDate(date) || dates.weekOf(date) !== this.data.week) return; this.selectDay(event); this.setData({ calendarMode: 'day' }); },
  selectTab(event) { if (this.data.busy) return; const tab = event.currentTarget.dataset.tab; if (tab === 'schedule' || tab === 'discussion') this.setData({ activeTab: tab, detail: null, localError: '' }); },
  toggleWaiting() { this.setData({ waitingOpen: !this.data.waitingOpen }); },
  toggleExtra() { this.setData({ extraOpen: !this.data.extraOpen }); },
  toggleDeferred() { this.setData({ deferredOpen: !this.data.deferredOpen }); },
  async toggleWorkday() { if (!this.data.busy) await page.mutate(this, 'workday.set', { date: this.data.selectedDay, isWorkday: !this.data.isWorkday }); },
  openWishes() { wx.switchTab({ url: '/pages/wishes/index' }); },
  cancelPick() { if (!this.data.busy) this.setData({ selectedSource: null }); },
  async onTaskAction(event) {
    if (this.data.busy) return;
    const data = event.detail;
    if (data.action === 'pick') { this.pickRound(data.roundid); return; }
    const round = this._state && this._state.model.rounds.find(item => item.id === data.roundid && item.weekStart === this.data.week && !item.withdrawn);
    if (!round) { this.setData({ localError: '这件事已不在本周商量中，请重新选择。' }); return; }
    if (['confirm', 'withdraw'].includes(data.action) && (!round.proposal || round.proposal.id !== data.proposalid)) { this.setData({ localError: '时间提议已更新，请查看新的提议后再回应。' }); return; }
    const commands = { respond: ['round.respond', { roundId: data.roundid, value: data.value }], confirm: ['time.confirm', { roundId: data.roundid, proposalId: data.proposalid }], withdraw: ['time.withdraw', { roundId: data.roundid, proposalId: data.proposalid }], return: ['round.return', { roundId: data.roundid }] };
    const command = commands[data.action];
    if (command) await page.mutate(this, command[0], command[1]);
  },
  pickRound(roundId) {
    if (this.data.busy) return;
    if (!this._state) return;
    const round = this.eligibleRound(roundId);
    if (!round) { this.setData({ localError: '请先在这一周达成双方意愿共识。' }); return; }
    this.setData({ selectedSource: this.roundSource(round), activeTab: 'schedule', detail: null, form: null, localError: '' }, () => wx.pageScrollTo({ selector: '#calendar-day', duration: 180 }));
    wx.showToast({ title: '点选时间轴空白时间', icon: 'none' });
  },
  eligibleRound(roundId) { return this._state && this._state.model.rounds.find(item => item.id === roundId && item.weekStart === this.data.week && !item.withdrawn ); },
  roundSource(round) {
    const wish = this._state.model.wishes.find(item => item.id === round.wishId);
    const content = round.proposal?.content || view.roundContent(round, wish);
    const slot = round.proposal || round.confirmed;
    return { roundId: round.id, title: content.title, duration: slot ? dates.minutes(slot.end) - dates.minutes(slot.start) : content.duration * 60 };
  },
  tapSlot(event) {
    if (this.data.busy) return;
    const targetDate = event.currentTarget.dataset.date;
    const date = targetDate === undefined ? this.data.selectedDay : targetDate;
    if (!dates.validDate(date) || dates.weekOf(date) !== this.data.week) return;
    const start = Number(event.currentTarget.dataset.minute);
    if (!Number.isInteger(start) || start < 0 || start >= 1439) return;
    if(this.data.selectedSource?.wishId){
      const wish=this._state.model.wishes.find(w=>w.id===this.data.selectedSource.wishId && !w.deletedAt);
      if(!wish){this.setData({selectedSource:null,localError:'愿望已变化，请重新选择。'});return;}
      this.openPersonal(date,dates.time(start));this.setData({'form.participants':'both','form.wishId':wish.id,'form.title':wish.title,'form.end':dates.time(Math.min(start+wish.duration*60,1439))});return;
    }
    if (this.data.selectedSource) {
      const round = this.eligibleRound(this.data.selectedSource.roundId);
      if (!round) { this.setData({ selectedSource: null, localError: '这件事的意愿已变化，请回到本周商量重新选择。' }); return; }
      const source = this.roundSource(round);
      this._formRoundStamp = roundStamp(round);
      this.setData({ form: { kind: 'time', confirmed: Boolean(round.confirmed && !round.proposal), roundId: source.roundId, title: source.title, date, start: dates.time(start), end: dates.time(Math.min(start + source.duration, 1439)), hint: start + source.duration > 1439 ? '预计时长超过当天剩余时间，请调整开始与结束时间；跨天活动请分别安排。' : '' }, detail: null, localError: '' });
    } else this.openPersonal(date, dates.time(start));
  },
  selectParticipants(event){if(this.data.busy || !this.data.form)return;const value=event.currentTarget.dataset.value;if(!['personal','both'].includes(value))return;wx.setStorageSync('together.participants',value);this.setData({'form.participants':value});},
  chooseWish(event){if(this.data.busy)return;const wish=this.data.offerWishes[Number(event.detail.value)];if(wish)this.setData({'form.wishId':wish.id,'form.title':wish.title,'form.participants':'both'});},
  addPersonal() { this.openPersonal(this.data.selectedDay, '12:00'); },
  openPersonal(date, start) { if (this.data.busy) return; this.setData({ activeTab: 'schedule', form: { kind: 'personal',participants:wx.getStorageSync('together.participants') || 'personal',wishId:'', id: '', title: '', date, start, end: dates.time(Math.min(dates.minutes(start) + 60, 1439)) }, detail: null, localError: '' }); },
  closeForm() { if (!this.data.busy) this.setData({ form: null, detail: null, localError: '' }); },
  closeSheet() { if (!this.data.busy) this.setData({ form: null, detail: null, localError: '' }); },
  stopSheetTouch() {},
  formInput(event) { if (this.data.busy || !this.data.form) return; const field = event.currentTarget.dataset.field; if (!['title', 'note', 'date', 'start', 'end'].includes(field)) return; if (field === 'title' && this.data.form.kind === 'time' && !this.data.form.editContent) return; this.setData({ ['form.' + field]: event.detail.value }); },
  async saveForm() {
    const form = this.data.form;
    if (!form || this.data.busy) return;
    if (!dates.validDate(form.date) || dates.weekOf(form.date) !== this.data.week) { this.setData({ localError: '请在当前这一周选择日期。' }); return; }
    if (!validTime(form.start) || !validTime(form.end) || dates.minutes(form.start) >= dates.minutes(form.end)) { this.setData({ localError: '请选择有效的起止时间，结束需要晚于开始。' }); return; }
    let type, payload;
    if (form.kind === 'time') {
      const round = this.eligibleRound(form.roundId);
      if (!round || this._formRoundStamp && roundStamp(round) !== this._formRoundStamp) { this.setData({ localError: '这件事的提议或意愿已变化，请关闭后重新选择时间。' }); return; }
      type = form.editContent?'round.update':'time.propose'; payload = { roundId: form.roundId, date: form.date, start: form.start, end: form.end };
      if(form.editContent){if(!form.title.trim()){this.setData({localError:'请填写事项名称。'});return;}payload.content={title:form.title.trim(),note:form.note || '',duration:(dates.minutes(form.end)-dates.minutes(form.start))/60};}
      else if(round.proposal?.content)payload.content=round.proposal.content;
    }
    else {
      if (!form.title.trim()) { this.setData({ localError: '请填写安排名称。' }); return; }
      if (form.id) {
        const item = this._state && this._state.model.personal.find(value => value.id === form.id && value.owner === this._state.actor);
        if (!item || this._personalFormStamp && personalStamp(item) !== this._personalFormStamp) { this.setData({ localError: '这条安排已变化，请关闭后查看最新时间再调整。' }); return; }
      }
      type = form.id ? (this._state.model.personal.find(item=>item.id===form.id)?.title!==form.title.trim()?'personal.update':'personal.move') : 'personal.create'; payload = form.id ? { id: form.id, date: form.date, start: form.start, end: form.end, ...(type==='personal.update'?{title:form.title.trim()}:{}) } : { title: form.title.trim(), date: form.date, start: form.start, end: form.end };
    }
    if(form.kind==='personal' && !form.id && form.participants==='both'){
      type='schedule.offer';payload={date:form.date,start:form.start,end:form.end,...(form.wishId?{wishId:form.wishId,title:form.title.trim()}:{title:form.title.trim(),note:form.note || ''})};
    }
    this._submittedForm={form:JSON.stringify(form),type,payload};
    if (await page.mutate(this, type, payload)) this.setData({ form: null, selectedSource: null, detail: null });
  },
  showEvent(event) {
    if (this.data.busy || !this._state) return;
    const data = event.currentTarget.dataset;
    const date = data.date === undefined ? this.data.selectedDay : data.date;
    if (!dates.validDate(date) || dates.weekOf(date) !== this.data.week) return;
    const item = view.dailyEvents(this._state.model, this._state.actor, date).find(value => value.key === data.key);
    if (item) this.setData({ detail: item, form: null, localError: '' });
  },
  closeDetail() { if (!this.data.busy) this.setData({ detail: null }); },
  movePersonal() { if (this.data.busy) return; const item = this.data.detail; if (!item || !item.canMove) return; this._personalFormStamp = personalStamp(item); this.setData({ form: { kind: 'personal', id: item.id, title: item.title, date: item.date, start: item.start, end: item.end }, detail: null, localError: '' }); },
  editDetail() {
    if(this.data.busy)return;
    const item=this.data.detail;if(!item)return;
    if(item.type==='personal'){this.movePersonal();return;}
    const round=this.eligibleRound(item.roundId);if(!round)return;
    this._formRoundStamp=roundStamp(round);
    this.setData({form:{kind:'time',confirmed:Boolean(round.confirmed && !round.proposal),roundId:round.id,title:item.title,note:round.proposal?.content?.note || round.wishSnapshot?.note || '',date:item.date,start:item.start,end:item.end,editContent:true},detail:null,localError:''});
  },
  deleteDetail() {
    if(this.data.busy || this.data.pendingSave)return;
    const item=this.data.detail;if(!item || (item.type==='personal' && !item.canMove))return;
    const personal=item.type==='personal';
    wx.showModal({title:personal?'删除这条日程？':'取消共同日程？',content:personal?'日程将从日历移除，保留删除记录。':'双方的时间块将移除，愿望保留，取消前的记录会留存。',confirmText:personal?'删除':'取消日程',success:async result=>{
      if(!result.confirm || this.data.busy)return;
      const current=view.dailyEvents(this._state.model,this._state.actor,item.date).find(event=>event.key===item.key);
      if(!current || ['title','date','start','end','proposalId'].some(key=>current[key]!==item[key])){this.setData({localError:'日程已变化，请重新打开后确认。'});return;}
      if(await page.mutate(this,personal?'personal.delete':'round.cancel',personal?{id:item.id}:{roundId:item.roundId}))this.setData({detail:null,form:null});
    }});
  },
  changeTime() { const item = this.data.detail; if (item) this.pickRound(item.roundId); },
  async confirmDetail() { if (this.data.busy) return; const item = this.data.detail; if (item && item.canConfirm) await this.onTaskAction({ detail: { action: 'confirm', roundid: item.roundId, proposalid: item.proposalId } }); },
  async withdrawDetail() { if (this.data.busy) return; const item = this.data.detail; if (item && item.canWithdraw) await this.onTaskAction({ detail: { action: 'withdraw', roundid: item.roundId, proposalid: item.proposalId } }); }
});
