(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PlannerView = api;
})(typeof globalThis === 'object' ? globalThis : this, function () {
  'use strict';
  function addDays(date, count) { const value = new Date(date + 'T12:00:00Z'); value.setUTCDate(value.getUTCDate() + count); return value.toISOString().slice(0, 10); }
  function weekOf(date) { return addDays(date, -((new Date(date + 'T12:00:00Z').getUTCDay() + 6) % 7)); }
  function includesDate(week, date) { return Boolean(date && date >= week && date <= addDays(week, 6)); }
  function inWeek(round, week) { return !round.withdrawn && (round.proposal ? includesDate(week, round.proposal.date) : round.confirmed ? includesDate(week, round.confirmed.date) : round.weekStart === week); }
  function roundForWish(model, wishId, week) {
    return model.rounds.find(round => round.wishId === wishId && inWeek(round, week)) || null;
  }
  function roundsForWish(model, wishId) {
    return model.rounds.filter(round => round.wishId === wishId && !round.withdrawn)
      .sort((left, right) => right.weekStart.localeCompare(left.weekStart));
  }
  function roundContent(wish, round) {
    const snapshot = round?.wishSnapshot;
    return {title:snapshot?.title ?? wish.title, note:snapshot?.note ?? wish.note, duration:snapshot?.duration ?? wish.duration};
  }
  function wishCard(wish, round, lastRound, useSnapshot = false) {
    return {...wish, ...(useSnapshot ? roundContent(wish, round) : {}), libraryTitle:wish.title, libraryNote:wish.note, libraryDuration:wish.duration, wishSnapshot:round?.wishSnapshot || null, roundId: round?.id || null, lastRound, inWeek: Boolean(round), planningWeek: round?.weekStart || null, intent: round?.intent || {A:null,B:null}, proposal: round?.proposal || null, confirmed: round?.confirmed || null};
  }
  // The library spans all weeks. The selected week only supplies an explicit
  // selectedRound for its promotion button; it never chooses the archive state.
  function projectLibrary(model, actor, selectedWeek) {
    return model.wishes.filter(wish => !wish.deletedAt).map(wish => {
      const history = roundsForWish(model, wish.id);
      const latest = history[0] || null;
      return {...wishCard(wish, latest, latest), selectedRound: roundForWish(model, wish.id, selectedWeek), history};
    });
  }
  function projectModel(model, actor, weekStart, tab) {
    return {
      actor, weekStart, tab, revision: model.revision,
      wishes: model.wishes.flatMap(wish => {
        const round = roundForWish(model, wish.id, weekStart);
        if (wish.deletedAt && !round) return [];
        const lastRound = roundsForWish(model, wish.id)[0] || null;
        return [wishCard(wish, round, lastRound, true)];
      }),
      personal: model.personal.filter(event=>!event.deletedAt),
      workdays: model.workdays,
      memories: model.memories
    };
  }
  function reportSchedule(model, actor, date, { includeSourceId = false } = {}) {
    const schedule = model.personal.filter(event => event.owner === actor && !event.deletedAt && event.date === date)
      .map(({ id, title, start, end }) => ({ title, start, end, kind: 'personal', ...(includeSourceId ? { sourceId: id } : {}) }));
    const wishes = new Map(model.wishes.map(wish => [wish.id, wish]));
    for (const round of model.rounds) {
      if (round.withdrawn || !round.confirmed || round.confirmed.date !== date) continue;
      const { start, end, content } = round.confirmed;
      const title = content?.title ?? roundContent(wishes.get(round.wishId), round).title;
      schedule.push({ title, start, end, kind: 'shared', ...(includeSourceId ? { sourceId: round.id } : {}) });
    }
    return schedule.sort((left, right) => left.start.localeCompare(right.start) || left.end.localeCompare(right.end));
  }
  function shanghaiToday(now = new Date()) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now).map(part=>[part.type,part.value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  }
  function calendarLanes(events) {
    const minute=time=>Number(time.slice(0,2))*60+Number(time.slice(3));
    // Minimum visible labels occupy up to one half-hour slot. Use that
    // footprint only for layout; recorded start/end remain untouched.
    const visibleEnd=event=>Math.max(minute(event.end),minute(event.start)+30);
    const sorted=events.slice().sort((a,b)=>minute(a.start)-minute(b.start) || minute(a.end)-minute(b.end));
    const result=[];let group=[],groupEnd=-1;
    function flush(){
      const lanes=[];
      const placed=group.map(event=>{
        let lane=lanes.findIndex(end=>end<=minute(event.start));
        if(lane<0)lane=lanes.length;
        lanes[lane]=visibleEnd(event);return {...event,lane};
      });
      placed.forEach(event=>result.push({...event,laneCount:lanes.length}));group=[];
    }
    sorted.forEach(event=>{
      if(group.length && minute(event.start)>=groupEnd){flush();groupEnd=-1;}
      group.push(event);groupEnd=Math.max(groupEnd,visibleEnd(event));
    });
    if(group.length)flush();return result;
  }
  return {addDays, weekOf, includesDate, inWeek, roundForWish, projectLibrary, projectModel, reportSchedule, shanghaiToday, calendarLanes};
});
