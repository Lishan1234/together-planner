'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {webUI,seed,WEEK}=require('./helpers/web-ui.cjs');
const {applyCommand}=require('../packages/domain/index.cjs');
function shared(f){f.run('A','wish.create',{title:'一起散步',duration:1});const wishId=f.model.wishes[0].id;f.run('A','round.promote',{wishId,weekStart:WEEK});const roundId=f.model.rounds[0].id;f.run('B','round.respond',{roundId,value:'yes'});f.run('A','time.propose',{roundId,date:'2026-11-07',start:'10:00',end:'11:00'});f.run('B','time.confirm',{roundId,proposalId:f.model.rounds[0].proposal.id});return{wishId,roundId};}
test('calendar personal edit persists title/time; soft deletion hides it and frees the slot',async t=>{
 const f=seed();f.run('A','personal.create',{title:'读书',date:'2026-11-05',start:'10:00',end:'11:00'});
 const ui=await webUI(t,{model:f.model});
 await ui.click('.tw-cal-event.personal-a');await ui.click('[data-action="edit-calendar"]');
 ui.value('#tw-calendar-form [name="title"]','写作');ui.value('#tw-calendar-form [name="end"]','11:30');await ui.click('[data-action="save-calendar"]');
 assert.equal(ui.model().personal[0].title,'写作');assert.equal(ui.model().personal[0].end,'11:30');
 await ui.click('.tw-cal-event.personal-a');await ui.click('[data-action="delete-calendar"]');await ui.click('[data-action="save-calendar"]');
 assert.ok(ui.model().personal[0].deletedAt);assert.equal(ui.query('.tw-cal-event.personal-a'),null);
 const next=applyCommand(ui.model(),'A',{id:'reuse-deleted-slot',type:'personal.create',payload:{title:'散步',date:'2026-11-05',start:'10:00',end:'11:00'}});
 assert.equal(next.personal.length,2);
});
test('partner personal events have no editing, deletion or resizing controls and server rejects forged writes',async t=>{
 const f=seed();f.run('A','personal.create',{title:'读书',date:'2026-11-05',start:'10:00',end:'11:00'});
 const ui=await webUI(t,{actor:'B',model:f.model});assert.equal(ui.query('.tw-resize-handle'),null);
 await ui.click('.tw-cal-event.personal-a');assert.equal(ui.query('[data-action="edit-calendar"]'),null);assert.equal(ui.query('[data-action="delete-calendar"]'),null);
 for(const type of ['personal.update','personal.delete'])assert.throws(()=>applyCommand(f.model,'B',{id:'forged-'+type,type,payload:{id:f.model.personal[0].id,title:'改名',date:'2026-11-05',start:'10:00',end:'11:00'}}),{code:'FORBIDDEN'});
});
test('bottom and top handles independently resize and pointercancel writes nothing',async t=>{
 const f=seed();f.run('A','personal.create',{title:'读书',date:'2026-11-05',start:'10:00',end:'11:00'});
 const ui=await webUI(t,{model:f.model});let geometry=ui.calendarGeometry();
 let from=geometry.point(3,660),to=geometry.point(3,720);
 ui.pointer('.personal-a [data-resize-edge="end"]','pointerdown',from);ui.pointer('#together-weekend','pointermove',to);ui.pointer('#together-weekend','pointerup',to);await ui.settle();
 assert.equal(ui.model().personal[0].start,'10:00');assert.equal(ui.model().personal[0].end,'12:00');
 geometry=ui.calendarGeometry();from=geometry.point(3,600);to=geometry.point(3,570);
 ui.pointer('.personal-a [data-resize-edge="start"]','pointerdown',from);ui.pointer('#together-weekend','pointermove',to);ui.pointer('#together-weekend','pointerup',to);await ui.settle();
 assert.equal(ui.model().personal[0].start,'09:30');assert.equal(ui.model().personal[0].end,'12:00');
 geometry=ui.calendarGeometry();from=geometry.point(3,720);to=geometry.point(3,750);const count=ui.commands().length;
 ui.pointer('.personal-a [data-resize-edge="end"]','pointerdown',from);ui.pointer('#together-weekend','pointermove',to);ui.pointer('#together-weekend','pointercancel',to);ui.pointer('#together-weekend','pointerup',to);await ui.settle();assert.equal(ui.commands().length,count);
});
test('confirmed shared time editing applies immediately, preserves both votes and notifies the partner once',async t=>{
 const f=seed();const ids=shared(f);const original=structuredClone(f.model.rounds[0].confirmed);
 const ui=await webUI(t,{model:f.model});await ui.click('.tw-cal-event.shared');await ui.click('[data-action="edit-calendar"]');
 ui.value('#tw-calendar-form [name="title"]','一起爬山');ui.value('#tw-calendar-form [name="end"]','12:00');await ui.click('[data-action="save-calendar"]');
 const model=ui.model();assert.equal(model.rounds[0].proposal,null);assert.deepEqual(model.rounds[0].timeHistory[0].confirmed,original);assert.equal(model.rounds[0].wishSnapshot.title,'一起爬山');assert.equal(model.rounds[0].confirmed.content.title,'一起爬山');
 assert.equal(ui.query('.tw-cal-event.proposal'),null);assert.match(ui.query('.tw-cal-event.shared').textContent,/一起爬山/);
 assert.deepEqual(model.rounds[0].confirmed.votes,{A:true,B:true});assert.equal(model.rounds[0].confirmed.end,'12:00');assert.equal(model.wishes[0].title,'一起散步');
 const notifications=require('../apps/web/activity').notifications(model,'B');assert.equal(notifications.events[0].kind,'schedule.adjust');assert.equal(notifications.events[0].previousTime.end,'11:00');assert.equal(notifications.events[0].time.end,'12:00');
});
test('resizing a shared commitment preserves confirmation, cancellation keeps history and requires fresh consent',async t=>{
 const f=seed();const ids=shared(f);const original=structuredClone(f.model.rounds[0].confirmed);const ui=await webUI(t,{model:f.model});const {point}=ui.calendarGeometry();
 const from=point(5,660),to=point(5,690);ui.pointer('.shared [data-resize-edge="end"]','pointerdown',from);ui.pointer('#together-weekend','pointermove',to);ui.pointer('#together-weekend','pointerup',to);await ui.settle();
 assert.equal(ui.model().rounds[0].proposal,null);assert.deepEqual(ui.model().rounds[0].timeHistory[0].confirmed,original);assert.equal(ui.model().rounds[0].confirmed.end,'11:30');
 await ui.click('.tw-cal-event.shared');await ui.click('[data-action="delete-calendar"]');await ui.click('[data-action="save-calendar"]');
 const model=ui.model();assert.equal(ui.query('.tw-cal-event.shared'),null);assert.equal(ui.query('.tw-cal-event.proposal'),null);assert.equal(model.rounds[0].withdrawn,true);assert.equal(model.rounds[0].cancellations[0].confirmed.end,'11:30');assert.deepEqual(model.rounds[0].timeHistory[0].confirmed,original);assert.equal(model.wishes[0].deletedAt,undefined);
 const next=applyCommand(model,'A',{id:'promote-after-cancellation',type:'round.promote',payload:{wishId:ids.wishId,weekStart:WEEK}});assert.deepEqual(next.rounds[0].intent,{A:'yes',B:null});assert.equal(next.rounds[0].proposal,null);assert.equal(next.rounds[0].confirmed,null);
});

test('resizing into another own appointment is rejected without a command',async t=>{
 const f=seed();f.run('A','personal.create',{title:'读书',date:'2026-11-05',start:'10:00',end:'11:00'});f.run('A','personal.create',{title:'开会',date:'2026-11-05',start:'11:30',end:'12:30'});
 const ui=await webUI(t,{model:f.model});const {point}=ui.calendarGeometry();const from=point(3,660),to=point(3,720);
 const event=ui.query('.tw-cal-event.personal-a');ui.pointer(event.querySelector('[data-resize-edge="end"]'),'pointerdown',from);ui.pointer('#together-weekend','pointermove',to);ui.pointer('#together-weekend','pointerup',to);await ui.settle();
 assert.equal(ui.commands().length,0);assert.equal(ui.model().personal[0].end,'11:00');assert.match(ui.query('#tw-feedback').textContent,/冲突/);
});

test('dragging blank time creates a shared offer and the partner confirms the activity and slot once',async t=>{
 const ui=await webUI(t);const {point}=ui.calendarGeometry();const from=point(5,600),to=point(5,690);
 ui.pointer('[data-action="time-slot"][data-date="2026-11-07"][data-start="600"]','pointerdown',from);ui.pointer('#together-weekend','pointermove',to);ui.pointer('#together-weekend','pointerup',to);await ui.settle();
 ui.value('#tw-new-form [name="participants"]','both');ui.value('#tw-new-form [name="title"]','一起看电影');ui.value('#tw-new-form [name="note"]','带外套');await ui.click('[data-action="save-new"]');
 assert.deepEqual(ui.commands().map(c=>c.type),['schedule.offer']);assert.equal(ui.model().revision,1);assert.equal(ui.model().rounds[0].wishSnapshot.note,'带外套');assert.equal(ui.model().personal.length,0);
 assert.equal(ui.model().rounds[0].confirmed,null);assert.deepEqual(ui.model().rounds[0].proposal.votes,{A:true,B:false});assert.equal(ui.model().rounds[0].proposal.end,'12:00');
 const partner=await webUI(t,{model:ui.model(),actor:'B'});await partner.click('.tw-cal-event.proposal');await partner.click('[data-action="confirm"]');
 assert.equal(partner.model().rounds[0].proposal,null);assert.deepEqual(partner.model().rounds[0].confirmed.votes,{A:true,B:true});
});
test('either member can edit a shared name and note without resetting confirmation',async t=>{
 const f=seed();shared(f);const ui=await webUI(t,{model:f.model,actor:'B'});const before=structuredClone(f.model.rounds[0].confirmed);
 await ui.click('.tw-cal-event.shared');await ui.click('[data-action="edit-calendar"]');ui.value('#tw-calendar-form [name="title"]','看晚场电影');ui.value('#tw-calendar-form [name="note"]','带上外套');await ui.click('[data-action="save-calendar"]');
 assert.deepEqual(ui.commands().map(c=>c.type),['round.update']);assert.equal(ui.model().rounds[0].proposal,null);assert.deepEqual(ui.model().rounds[0].confirmed,before);assert.equal(ui.model().rounds[0].wishSnapshot.note,'带上外套');assert.match(ui.query('.tw-cal-event.shared').textContent,/看晚场电影/);
});
test('declining a shared offer removes its block and returns the same wish to the list',async t=>{
 const f=seed();f.run('A','schedule.offer',{title:'一起野餐',note:'',date:'2026-11-08',start:'10:00',end:'11:00'});
 const ui=await webUI(t,{model:f.model,actor:'B'});await ui.click('.tw-cal-event.proposal');await ui.click('[data-action="decline-time"]');
 assert.equal(ui.query('.tw-cal-event.proposal'),null);assert.equal(ui.model().rounds[0].withdrawn,true);await ui.click('[data-tab="wishes"]');assert.match(ui.query('#tw-library').textContent,/一起野餐/);assert.equal(ui.model().wishes.length,1);
});
test('an invalid shared offer is atomic and an existing wish is reused without separate intent consent',()=>{
 const f=seed();f.run('A','personal.create',{title:'占用',date:'2026-11-08',start:'10:00',end:'11:00'});const before=f.model;
 assert.throws(()=>applyCommand(before,'B',{id:'conflicting-offer',type:'schedule.offer',payload:{title:'冲突',date:'2026-11-08',start:'10:00',end:'11:00'}}),{code:'SCHEDULE_CONFLICT'});assert.equal(before.wishes.length,0);assert.equal(before.rounds.length,0);
 f.run('B','wish.create',{title:'看展',note:'',duration:1});f.run('A','schedule.offer',{wishId:f.model.wishes[0].id,date:'2026-11-08',start:'12:00',end:'13:00'});
 assert.equal(f.model.wishes.length,1);assert.equal(f.model.wishes[0].owner,'B');assert.deepEqual(f.model.rounds[0].proposal.votes,{A:true,B:false});
});
