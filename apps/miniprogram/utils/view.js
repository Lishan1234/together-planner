const dates = require('./dates');
const intentLabels = { yes: '想一起做', talk: '待定', no: '这次不想', pending: '未回应' };
function other(actor) { return actor === 'A' ? 'B' : 'A'; }
function participant(value, actor) { return value === 'both' ? '我们俩' : value === actor ? '我自己' : '另一半自己'; }
function slotLabel(slot) { return slot ? dates.label(slot.date) + ' ' + slot.start + '–' + slot.end : ''; }
function roundContent(round, wish) {
  const snapshot = round.wishSnapshot || {};
  const source = wish || {};
  return { title: snapshot.title ?? source.title ?? '已保存的愿望', note: snapshot.note ?? source.note ?? '', duration: snapshot.duration ?? source.duration ?? 1 };
}
function bucket(round, actor) {
  if (round.withdrawn) return 'withdrawn';
  if (round.proposal) return round.proposal.votes[actor] ? 'waiting' : 'mine';
  if (round.confirmed) return 'scheduled';
  if (Object.values(round.intent).includes('no')) return 'deferred';
  if (round.intent[actor] === null) return 'mine';
  if (round.intent[other(actor)] === null) return 'waiting';
  if (round.intent.A === 'yes' && round.intent.B === 'yes') return 'ready';
  return 'undecided';
}
function roundItem(round, wish, actor) {
  const kind = bucket(round, actor);
  const content = round.proposal?.content || roundContent(round, wish);
  const status = { mine: round.proposal ? '等你确认安排' : '等你回应意愿', waiting: round.proposal ? '等对方确认安排' : '等对方回应意愿', ready: '双方愿意 · 待排期', scheduled: '双方已确认', deferred: '这一周先放下', undecided: '待定', withdrawn: '已移回愿望清单' }[kind];
  return { id: round.id, wishId: round.wishId, title: content.title, duration: content.duration, weekStart: round.weekStart, kind, status, ownIntent: intentLabels[round.intent[actor] || 'pending'], otherIntent: intentLabels[round.intent[other(actor)] || 'pending'], intentValue: round.intent[actor], proposal: round.proposal, proposalId: round.proposal ? round.proposal.id : '', proposalLabel: slotLabel(round.proposal), confirmed: round.confirmed, confirmedLabel: slotLabel(round.confirmed), canRespond: !round.proposal && !round.confirmed && !round.withdrawn, canConfirm: Boolean(round.proposal && !round.proposal.votes[actor]), canPick: !round.withdrawn, canReturn: !round.confirmed && !round.withdrawn };
}
function wishList(model, actor, week, preferences) {
  const search = (preferences.search || '').trim().toLowerCase();
  const library = model.wishes.filter(wish => !wish.deletedAt && !model.rounds.some(round => round.wishId === wish.id && !round.withdrawn && (round.confirmed || round.proposal)));
  const filtered = library.filter(wish => !search || (wish.title + ' ' + wish.note).toLowerCase().includes(search));
  const pageCount = Math.max(1, Math.ceil(filtered.length / 20));
  const pageIndex = Math.max(0, Math.min(preferences.pageIndex || 0, pageCount - 1));
  const wishes = filtered.slice(pageIndex * 20, (pageIndex + 1) * 20).map(wish => {
    const rounds = model.rounds.filter(round => round.wishId === wish.id).sort((a, b) => b.weekStart.localeCompare(a.weekStart));
    const currentRound = rounds.find(round => round.weekStart === week && !round.withdrawn);
    const current = currentRound ? { status: roundItem(currentRound, wish, actor).status } : null;
    const expanded = preferences.expandedId === wish.id;
    const historyPageCount = Math.max(1, Math.ceil(rounds.length / 10));
    const historyPage = Math.max(0, Math.min(preferences.historyPage || 0, historyPageCount - 1));
    const history = expanded ? rounds.slice(historyPage * 10, (historyPage + 1) * 10).map(round => {
      const item = roundItem(round, wish, actor);
      return { id: item.id, title: item.title, duration: item.duration, weekStart: item.weekStart, status: item.status, confirmedLabel: item.confirmedLabel, proposalLabel: item.proposalLabel };
    }) : [];
    return { id: wish.id, title: wish.title, note: wish.note, duration: wish.duration, ownerLabel: wish.owner === actor ? '我的愿望' : '另一半的愿望', canEdit: wish.owner === actor, current, history, historyCount: rounds.length, expanded, historyPage, historyPageCount };
  });
  const deleted = model.wishes.filter(wish => wish.deletedAt).sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
  const deletedPageCount = Math.max(1, Math.ceil(deleted.length / 20));
  const deletedPageIndex = Math.max(0, Math.min(preferences.deletedPageIndex || 0, deletedPageCount - 1));
  const deletedWishes = preferences.deletedOpen ? deleted.slice(deletedPageIndex * 20, (deletedPageIndex + 1) * 20).map(wish => ({ id: wish.id, title: wish.title, duration: wish.duration, ownerLabel: wish.owner === actor ? '我的愿望' : '另一半的愿望', canRestore: wish.owner === actor, deletedDate: wish.deletedAt.slice(0, 10).replace(/-/g, '.'), historyCount: model.rounds.filter(round => round.wishId === wish.id).length })) : [];
  return { wishes, totalCount: library.length, filteredCount: filtered.length, pageIndex, pageCount, deletedWishes, deletedCount: deleted.length, deletedPageIndex, deletedPageCount };
}
function groups(model, actor, week) {
  const result = { mine: [], ready: [], waiting: [], undecided: [], deferred: [], scheduled: [] };
  model.rounds.filter(round => round.weekStart === week && !round.withdrawn && (round.proposal || round.confirmed)).forEach(round => { const item = roundItem(round, model.wishes.find(wish => wish.id === round.wishId), actor); if (result[item.kind]) result[item.kind].push(item); });
  return result;
}
function dailyEvents(model, actor, day) {
  const events = model.personal.filter(item => !item.deletedAt && item.date === day).map(item => ({ key: 'p:' + item.id, id: item.id, title: item.title, date: item.date, start: item.start, end: item.end, type: 'personal', owner: item.owner, className: 'personal-' + item.owner.toLowerCase(), subtitle: item.owner === actor ? '我的安排' : '另一半的安排', canMove: item.owner === actor }));
  model.rounds.forEach(round => { const wish = model.wishes.find(item => item.id === round.wishId); const content = roundContent(round, wish); ['confirmed', 'proposal'].forEach(type => { const slot = type==='confirmed' && round.proposal?null:round[type]; if (!round.withdrawn && slot && slot.date === day) events.push({ key: round.id + ':' + type, roundId: round.id, proposalId: round.proposal ? round.proposal.id : '', title: type === 'proposal' && slot.content ? slot.content.title : content.title, date: slot.date, start: slot.start, end: slot.end, type, className: type === 'confirmed' ? 'shared' : 'proposal', subtitle: type === 'confirmed' ? round.proposal ? '原约定仍有效' : '双方已确认' : slot.votes[actor] ? '候选 · 等对方确认' : '候选 · 等你确认', canConfirm: type === 'proposal' && !slot.votes[actor], canPick: !round.withdrawn, canWithdraw: type === 'proposal', owner: '' }); }); });
  return events.sort((a, b) => dates.minutes(a.start) - dates.minutes(b.start) || dates.minutes(a.end) - dates.minutes(b.end));
}
function timeline(events, isWorkday) {
  const start = Math.min(480, ...events.map(item => Math.floor(dates.minutes(item.start) / 60) * 60));
  const end = Math.max(1380, ...events.map(item => Math.ceil(dates.minutes(item.end) / 60) * 60));
  const scale = 1.05;
  const slots = []; for (let minute = start; minute < end; minute += 30) slots.push({ time: dates.time(minute), minute, top: (minute - start) * scale, hour: minute % 60 === 0, work: isWorkday && minute >= 540 && minute < 1260 });
  const output = events.map(item => Object.assign({}, item));
  // Short appointments keep a tappable label; their visible footprints also get separate lanes.
  const visibleEnd = item => Math.max(dates.minutes(item.end), dates.minutes(item.start) + 43 / scale);
  let cluster = [], clusterEnd = -1;
  function finish() { if (!cluster.length) return; const lanes = []; cluster.forEach(item => { let lane = lanes.findIndex(value => value <= dates.minutes(item.start)); if (lane < 0) lane = lanes.length; lanes[lane] = visibleEnd(item); item.lane = lane; }); cluster.forEach(item => { item.top = (dates.minutes(item.start) - start) * scale; item.height = Math.max(40, (dates.minutes(item.end) - dates.minutes(item.start)) * scale - 3); item.left = item.lane * 100 / lanes.length; item.width = 100 / lanes.length; }); cluster = []; clusterEnd = -1; }
  output.forEach(item => { if (dates.minutes(item.start) >= clusterEnd) finish(); cluster.push(item); clusterEnd = Math.max(clusterEnd, visibleEnd(item)); }); finish();
  return { slots, events: output, height: Math.max((end - start) * scale, ...output.map(item => item.top + item.height)), workTop: (540 - start) * scale, workHeight: 720 * scale };
}
function weeklyTimeline(model, actor, week, selectedDay) {
  const scale = 0.5;
  // Filter rounds before the day projection so a stale slot from another week cannot leak in.
  const source = { personal: model.personal, wishes: model.wishes, rounds: model.rounds.filter(round => round.weekStart === week) };
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = dates.addDays(week, index);
    const events = dailyEvents(source, actor, date);
    return { date, weekday: '周' + dates.weekday(date), short: date.slice(5).replace('-', '.'), selected: date === selectedDay, work: dates.workday(model, date), eventCount: events.length, events };
  });
  const events = days.flatMap(day => day.events);
  const start = Math.max(0, Math.min(480, ...events.map(item => Math.floor(dates.minutes(item.start) / 60) * 60)));
  const end = Math.min(1440, Math.max(1380, ...events.map(item => Math.ceil(dates.minutes(item.end) / 60) * 60)));
  const slots = []; for (let minute = start; minute < end; minute += 30) slots.push({ time: dates.time(minute), minute, top: (minute - start) * scale, hour: minute % 60 === 0 });
  let height = (end - start) * scale;
  days.forEach(day => {
    // Lanes account for the visible tap target as well as the real appointment length.
    const visibleEnd = item => Math.max(dates.minutes(item.end), dates.minutes(item.start) + 24 / scale);
    let cluster = [], clusterEnd = -1;
    function finish() {
      if (!cluster.length) return;
      const lanes = [];
      cluster.forEach(item => {
        let lane = lanes.findIndex(value => value <= dates.minutes(item.start));
        if (lane < 0) lane = lanes.length;
        lanes[lane] = visibleEnd(item);
        item.lane = lane;
      });
      cluster.forEach(item => {
        item.top = (dates.minutes(item.start) - start) * scale;
        item.height = Math.max(22, (dates.minutes(item.end) - dates.minutes(item.start)) * scale - 2);
        item.left = item.lane * 100 / lanes.length;
        item.width = 100 / lanes.length;
        height = Math.max(height, item.top + item.height);
      });
      cluster = []; clusterEnd = -1;
    }
    day.events.forEach(item => {
      if (dates.minutes(item.start) >= clusterEnd) finish();
      cluster.push(item); clusterEnd = Math.max(clusterEnd, visibleEnd(item));
    });
    finish();
  });
  return { days, slots, height, workTop: (540 - start) * scale, workHeight: 720 * scale, start, end };
}
module.exports = { other, participant, slotLabel, roundContent, bucket, roundItem, wishList, groups, dailyEvents, timeline, weeklyTimeline };
