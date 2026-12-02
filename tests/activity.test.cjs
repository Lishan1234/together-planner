'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');
const {createEmptyModel,applyCommand}=require('../packages/domain/index.cjs');
const activity=require('../apps/web/activity');const miniView=require('../apps/miniprogram/utils/view');const {webUI}=require('./helpers/web-ui.cjs');
let serial=0;const run=(model,actor,type,payload,now='2026-11-06T05:00:00Z')=>applyCommand(model,actor,{id:'audit-test-'+(++serial),type,payload},{now});
function offer(){return run(createEmptyModel(),'A','schedule.offer',{title:'一起看展',note:'',date:'2026-11-08',start:'10:00',end:'11:00'});}
test('successful shared creation atomically records creator and proposer with trusted actor and time',()=>{
 const m=offer();assert.deepEqual(m.activity.map(e=>e.kind),['wish.create','schedule.offer']);assert.ok(m.activity.every(e=>e.actor==='A' && e.at==='2026-11-06T05:00:00.000Z' && e.sequence===1 && e.wishId===m.wishes[0].id));assert.equal(m.activity[1].time.start,'10:00');assert.equal(Object.hasOwn(m.activity[0],'time'),false);
 const next=run(m,'B','time.withdraw',{roundId:m.rounds[0].id,proposalId:m.rounds[0].proposal.id,actor:'A'});assert.equal(next.activity.at(-1).actor,'B');assert.equal(next.activity.at(-1).kind,'schedule.decline');
 assert.equal(miniView.groups(next,'A','2026-11-02').mine.length,0);assert.equal(miniView.groups(next,'B','2026-11-02').waiting.length,0);assert.equal(miniView.dailyEvents(next,'A','2026-11-08').length,0);assert.equal(miniView.wishList(next,'A','2026-11-02',{}).wishes.length,1);
 assert.deepEqual(activity.history(next,m.wishes[0].id).logs.map(e=>e.kind).sort(),['schedule.decline','schedule.offer','wish.create']);
});
test('same-member confirmation and same-time proposals are no-ops; confirmed, edit, adjust and withdraw are distinct history events',()=>{
 let m=offer();const roundId=m.rounds[0].id;let proposalId=m.rounds[0].proposal.id;
 m=run(m,'A','time.confirm',{roundId,proposalId});assert.equal(m.activity.length,2);
 m=run(m,'B','time.confirm',{roundId,proposalId});assert.equal(m.activity.at(-1).kind,'schedule.confirm');const votes=m.rounds[0].confirmed.votes;
 m=run(m,'B','round.update',{roundId,date:'2026-11-08',start:'10:00',end:'11:00',content:{title:'一起看画展',note:'带水',duration:1}});assert.equal(m.activity.at(-1).kind,'schedule.edit');assert.deepEqual(m.rounds[0].confirmed.votes,votes);
 m=run(m,'A','time.propose',{roundId,date:'2026-11-08',start:'12:00',end:'13:00'});assert.equal(m.activity.at(-1).kind,'schedule.adjust');assert.equal(m.rounds[0].proposal,null);assert.deepEqual(m.rounds[0].confirmed.votes,{A:true,B:true});
 const count=m.activity.length;m=run(m,'B','time.propose',{roundId,date:'2026-11-08',start:'12:00',end:'13:00'});assert.equal(m.activity.length,count);
 m=run(m,'A','round.cancel',{roundId});assert.equal(m.activity.at(-1).kind,'schedule.cancel');
});
test('read positions are durable, member-scoped and monotone; reads create no notifications',()=>{
 let m=offer();const length=m.activity.length;assert.equal(activity.notifications(m,'A').unread,0);assert.equal(activity.notifications(m,'B').unread,1);
 m=run(m,'B','activity.read',{through:1,actor:'A'});assert.equal(m.activityRead.A,undefined);assert.equal(m.activityRead.B,1);assert.equal(m.activity.length,length);assert.equal(activity.notifications(m,'B').unread,0);
 m=run(m,'B','activity.read',{through:0});assert.equal(m.activityRead.B,1);
 m=run(m,'A','wish.create',{title:'看日出',note:'',duration:1});assert.equal(activity.notifications(m,'B').unread,0);
 assert.throws(()=>run(m,'B','activity.read',{through:m.revision+1}),{code:'VALIDATION'});
});
test('legacy histories show only supportable facts and do not invent a time, actor, or notification',()=>{
 const m={...createEmptyModel(),wishes:[{id:'legacy',title:'散步',owner:'A',createdAt:'2026-11-01T05:00:00Z'}],rounds:[{id:'r',wishId:'legacy',weekStart:'2026-11-02',createdAt:'2026-11-02T05:00:00Z',intent:{A:'yes',B:'talk'},withdrawn:true,proposal:null,confirmed:null}]};
 const h=activity.history(m,'legacy');assert.equal(h.incomplete,true);assert.ok(h.logs.some(e=>e.person==='Leon' && e.kind==='schedule.defer' && e.timeText==='时间未记录'));assert.ok(h.logs.some(e=>e.actor===null));assert.deepEqual(activity.notifications(m,'B').events,[]);
 assert.equal(fs.readFileSync('apps/web/activity.js','utf8'),fs.readFileSync('apps/miniprogram/utils/activity.js','utf8'));
});
test('wish history remains accessible after decline without adding a weekly record or a write',async t=>{
 let m=offer();m=run(m,'B','time.withdraw',{roundId:m.rounds[0].id,proposalId:m.rounds[0].proposal.id});const ui=await webUI(t,{model:m,actor:'A'});
 await ui.click('[data-tab="wishes"]');await ui.click('[data-action="wish-detail"]');const body=ui.query('.tw-activity-body').textContent;assert.match(body,/Leon.*拒绝了本次安排/s);assert.match(body,/Liza.*添加了愿望/s);assert.equal(ui.commands().length,0);assert.equal(ui.query('.tw-cal-event.proposal'),null);
});
test('notifications show only the partner and mark read durably without removing history',async t=>{
 let m=offer();m=run(m,'B','time.confirm',{roundId:m.rounds[0].id,proposalId:m.rounds[0].proposal.id});const ui=await webUI(t,{model:m,actor:'A'});
 assert.match(ui.query('#tw-notifications-button').textContent,/1 未读/);await ui.click('[data-action="open-notifications"]');assert.match(ui.query('.tw-activity-body').textContent,/Leon.*同意了提议/s);assert.doesNotMatch(ui.query('.tw-activity-body').textContent,/添加了愿望/);
 await ui.click('[data-action="read-notifications"]');assert.equal(ui.model().activityRead.A,m.revision);assert.doesNotMatch(ui.query('#tw-notifications-button').textContent,/未读/);assert.equal(ui.model().activity.length,m.activity.length);
 await ui.click('[data-action="wish-detail"]');assert.match(ui.query('#tw-editor').textContent,/历史操作/);
});
test('legacy defer responses are logged with the actual responder, but never become a current-week card',()=>{
 let m=run(createEmptyModel(),'A','wish.create',{title:'散步',duration:1});m=run(m,'A','round.promote',{wishId:m.wishes[0].id,weekStart:'2026-11-02'});m=run(m,'B','round.respond',{roundId:m.rounds[0].id,value:'talk'});
 assert.equal(m.activity.at(-1).kind,'schedule.defer');assert.equal(m.activity.at(-1).actor,'B');assert.equal(m.activity[1].roundId,m.rounds[0].id);assert.deepEqual(miniView.groups(m,'A','2026-11-02').undecided,[]);
});
test('notification titles are rendered as text and cannot inject HTML',async t=>{
 const m=run(createEmptyModel(),'B','schedule.offer',{title:'<img src=x onerror=alert(1)>',date:'2026-11-08',start:'10:00',end:'11:00'});const ui=await webUI(t,{model:m,actor:'A'});await ui.click('[data-action="open-notifications"]');assert.equal(ui.query('.tw-activity-row img'),null);assert.match(ui.query('.tw-activity-body').textContent,/<img src=x/);
});

test('personal creation, edits, moves and deletion remain audited without notifying the partner',()=>{
 let m=run(createEmptyModel(),'A','personal.create',{title:'读书',date:'2026-11-08',start:'10:00',end:'11:00'});const id=m.personal[0].id;
 m=run(m,'A','personal.update',{id,title:'写作',date:'2026-11-08',start:'10:00',end:'11:00'});
 m=run(m,'A','personal.move',{id,date:'2026-11-08',start:'11:00',end:'12:00'});
 m=run(m,'A','personal.delete',{id});
 assert.deepEqual(m.activity.map(e=>e.kind),['personal.create','personal.update','personal.move','personal.delete']);
 assert.deepEqual(activity.notifications(m,'B').events,[]);assert.equal(activity.notifications(m,'B').unread,0);
 const mini=require('../apps/miniprogram/utils/activity');assert.deepEqual(mini.notifications(m,'B').events,[]);
});
