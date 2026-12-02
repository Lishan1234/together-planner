'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {JSDOM} = require('jsdom');
const {webUI, seed, WEEK} = require('./helpers/web-ui.cjs');

const slot = (date,start) => `[data-action="time-slot"][data-date="${date}"][data-start="${start}"]`;
const field = name => `#tw-new-form [name="${name}"]`;
const ownAction = (action,id) => `[data-action="${action}"][data-id="${id}"]`;

test('opening the HTML file explains how to enter the local preview before initializing cloud sign-in', t => {
  const web = join(__dirname, '../apps/web');
  const {window} = new JSDOM(readFileSync(join(web, 'index.html'), 'utf8'), {
    url: 'file:///together-planner/apps/web/index.html', runScripts: 'outside-only',
  });
  t.after(() => window.close());
  window.eval(readFileSync(join(web, 'planner.js'), 'utf8'));
  assert.equal(window.document.querySelector('#tw-login-form').hidden, true);
  assert.equal(window.document.querySelector('#tw-file-preview').hidden, false);
  assert.equal(window.document.querySelector('#tw-file-preview a').href, 'http://127.0.0.1:4173/');
  assert.match(window.document.querySelector('#tw-login-message').textContent, /本地预览/);
});

function agreedWish(fixture) {
  fixture.run('A','wish.create',{title:'最初的散步',note:'原始想法',duration:1});
  const wishId = fixture.model.wishes[0].id;
  fixture.run('A','round.promote',{wishId,weekStart:WEEK});
  const roundId = fixture.model.rounds[0].id;
  fixture.run('B','round.respond',{roundId,value:'yes'});
  return {wishId,roundId};
}

test('clicking a gray work-hour cell opens a personal draft; only one save writes one appointment', async t => {
  const ui = await webUI(t);
  await ui.click(slot('2026-11-05',600));
  assert.equal(ui.commands().length,0,'selecting time must not save an unnamed appointment');
  assert.equal(ui.query('#tw-editor').hidden,false);
  assert.equal(ui.element(field('kind')).value,'personal');
  assert.equal(ui.element(field('date')).value,'2026-11-05');
  assert.equal(ui.element(field('start')).value,'10:00');
  ui.value(field('title'),'自己读书');
  await ui.click('[data-action="save-new"]');
  assert.deepEqual(ui.commands().map(command=>command.type),['personal.create']);
  assert.equal(ui.model().personal.length,1);
  assert.equal(ui.model().personal[0].owner,'A');
  assert.equal(ui.model().personal[0].title,'自己读书');
  assert.equal(ui.model().wishes.length,0);
  assert.ok(ui.query('.tw-cal-event.personal-a'));
  assert.equal(ui.query('#tw-editor').hidden,true);
});

test('closing an unsaved calendar draft and canceling pointer selection write nothing', async t => {
  const ui = await webUI(t);
  await ui.click(slot('2026-11-05',600));
  ui.value(field('title'),'还没确定');
  await ui.click('[data-action="close"]');
  assert.equal(ui.query('#tw-editor').hidden,true);
  const {point} = ui.calendarGeometry();
  const start = point(3,660), end = point(3,720);
  ui.pointer(slot('2026-11-05',660),'pointerdown',start);
  ui.pointer('#together-weekend','pointermove',end);
  ui.pointer('#together-weekend','pointercancel',end);
  ui.pointer('#together-weekend','pointerup',end);
  await ui.settle();
  assert.equal(ui.query('#tw-editor').hidden,true);
  assert.equal(ui.commands().length,0);
  assert.equal(ui.model().personal.length,0);
});

test('dragging across time cells opens the selected personal range without an immediate write', async t => {
  const ui = await webUI(t);
  ui.popupGeometry();
  const {point} = ui.calendarGeometry();
  const start = point(3,600), end = point(3,690);
  ui.pointer(slot('2026-11-05',600),'pointerdown',start);
  ui.pointer('#together-weekend','pointermove',end);
  ui.pointer('#together-weekend','pointerup',end);
  // Browsers dispatch a click after pointerup even when a drag used pointer
  // capture. It reaches the document outside-click handler before the root.
  ui.element(slot('2026-11-05',600)).dispatchEvent(new ui.window.MouseEvent('click',{
    bubbles:true,cancelable:true,detail:1,clientX:end.x,clientY:end.y
  }));
  await ui.settle();
  assert.equal(ui.commands().length,0);
  assert.equal(ui.query('#tw-editor').hidden,false,'the drag-release click must not dismiss the new popup');
  assert.equal(ui.element(field('kind')).value,'personal');
  assert.equal(ui.element(field('date')).value,'2026-11-05');
  assert.equal(ui.element(field('start')).value,'10:00');
  assert.equal(ui.element(field('end')).value,'12:00','the ending half-hour cell is included');
  assert.equal(ui.query('#tw-editor').getAttribute('role'),'dialog');
  assert.equal(ui.scrollCalls().length,0,'dragging a time range must keep the calendar at its current scroll position');
});

test('a calendar popup is labelled, focuses the title, and opens without scrolling the page', async t => {
  const ui = await webUI(t);
  ui.popupGeometry();
  ui.calendarGeometry();
  const cell = ui.element(slot('2026-11-05',600));
  cell.focus();
  const initialScrollCalls = ui.scrollCalls().length;
  await ui.click(cell);
  const panel = ui.element('#tw-editor');
  assert.equal(panel.hidden,false);
  assert.equal(panel.getAttribute('role'),'dialog');
  const labelId = panel.getAttribute('aria-labelledby');
  assert.ok(labelId,'the popup needs an accessible title');
  assert.ok(ui.window.document.getElementById(labelId)?.textContent.trim());
  assert.equal(ui.window.document.activeElement,ui.element(field('title')));
  assert.equal(ui.focusCalls().at(-1).options?.preventScroll,true,'autofocus must prevent browser focus scrolling');
  assert.equal(ui.scrollCalls().length,initialScrollCalls,'opening the popup must not call scrolling APIs');
  assert.equal(ui.commands().length,0);
});

test('Escape closes a calendar popup and returns focus to its originating time cell without scrolling', async t => {
  const ui = await webUI(t);
  ui.popupGeometry();
  ui.calendarGeometry();
  const cell = ui.element(slot('2026-11-05',600));
  cell.focus();
  await ui.click(cell);
  ui.element(field('title')).dispatchEvent(new ui.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  await ui.settle();
  assert.equal(ui.query('#tw-editor').hidden,true);
  assert.equal(ui.window.document.activeElement,cell);
  assert.equal(ui.focusCalls().at(-1).options?.preventScroll,true,'returning focus must preserve the calendar scroll position');
  assert.equal(ui.scrollCalls().length,0);
  assert.equal(ui.commands().length,0);
});

test('popup positioning keeps the measured dialog inside the viewport near edge anchors', async t => {
  const cases = [
    {name:'right and bottom',width:900,height:600,calendar:{left:180,top:-20,width:100},date:'2026-11-08',start:1290},
    {name:'top and left',width:520,height:420,calendar:{left:2,top:2,width:50},date:'2026-11-02',start:480}
  ];
  for (const scenario of cases) {
    await t.test(scenario.name,async subtest => {
      const ui = await webUI(subtest);
      ui.popupGeometry(scenario);
      ui.calendarGeometry(scenario.calendar);
      const anchor = ui.element(slot(scenario.date,scenario.start));
      await ui.click(anchor);
      const panel = ui.element('#tw-editor');
      assert.ok(Number.isFinite(Number.parseFloat(panel.style.left)),'the popup needs a positioned horizontal coordinate');
      assert.ok(Number.isFinite(Number.parseFloat(panel.style.top)),'the popup needs a positioned vertical coordinate');
      const rect = panel.getBoundingClientRect();
      assert.ok(rect.left>=12 && rect.top>=12,`popup crosses the top/left viewport margin: ${JSON.stringify(rect)}`);
      assert.ok(rect.right<=scenario.width-12 && rect.bottom<=scenario.height-12,`popup crosses the right/bottom viewport margin: ${JSON.stringify(rect)}`);
      const origin = anchor.getBoundingClientRect();
      const gap = Math.max(rect.left-origin.right,origin.left-rect.right,0);
      assert.ok(gap<=24,'the popup should remain next to the selected time rather than opening in a distant page region');
      assert.equal(ui.scrollCalls().length,0);
    });
  }
});

test('outside clicks may dismiss an empty popup but preserve a non-empty personal draft', async t => {
  const ui = await webUI(t);
  ui.popupGeometry();
  ui.calendarGeometry();
  await ui.click(slot('2026-11-05',600));
  ui.pointer('#tw-title','pointerdown',{x:20,y:20});
  await ui.click('#tw-title');
  assert.equal(ui.query('#tw-editor').hidden,true,'an empty draft can be dismissed outside');
  await ui.click(slot('2026-11-05',600));
  ui.value(field('title'),'尚未保存的读书安排');
  ui.pointer('#tw-title','pointerdown',{x:20,y:20});
  await ui.click('#tw-title');
  assert.equal(ui.query('#tw-editor').hidden,false);
  assert.equal(ui.element(field('title')).value,'尚未保存的读书安排');
  await ui.click(slot('2026-11-06',900));
  assert.equal(ui.element(field('date')).value,'2026-11-05');
  assert.equal(ui.element(field('start')).value,'10:00');
  assert.equal(ui.element(field('title')).value,'尚未保存的读书安排');
  const notice = ui.element('#tw-editor-notice[role="status"]');
  assert.equal(notice.hidden,false);
  assert.match(notice.textContent,/保存|取消/);
  assert.equal(ui.scrollCalls().length,0);
  assert.equal(ui.commands().length,0);
});

test('crossing into another day cancels a drag range instead of creating a multi-day draft', async t => {
  const ui = await webUI(t);
  const {point} = ui.calendarGeometry();
  ui.pointer(slot('2026-11-05',600),'pointerdown',point(3,600));
  ui.pointer('#together-weekend','pointermove',point(4,690));
  ui.pointer('#together-weekend','pointerup',point(4,690));
  await ui.settle();
  assert.equal(ui.query('#tw-editor').hidden,true);
  assert.equal(ui.commands().length,0);
});

test('Escape during drag cancels the range and suppresses the release click', async t => {
  const ui = await webUI(t);
  const {point} = ui.calendarGeometry();
  const end = point(3,690);
  const startingCell = ui.element(slot('2026-11-05',600));
  ui.pointer(startingCell,'pointerdown',point(3,600));
  ui.pointer('#together-weekend','pointermove',end);
  ui.element('#together-weekend').dispatchEvent(new ui.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  ui.pointer('#together-weekend','pointerup',end);
  startingCell.dispatchEvent(new ui.window.MouseEvent('click',{
    bubbles:true,cancelable:true,detail:1,clientX:end.x,clientY:end.y
  }));
  await ui.settle();
  assert.equal(ui.query('#tw-editor').hidden,true);
  assert.equal(ui.commands().length,0);
});

test('the last visible half-hour opens a valid same-day draft rather than overflowing the calendar', async t => {
  const ui = await webUI(t);
  await ui.click(slot('2026-11-05',1290));
  assert.equal(ui.element(field('start')).value,'21:30');
  assert.equal(ui.element(field('end')).value,'22:00');
  assert.equal(ui.commands().length,0);
});

test('choosing a wish then a slot submits one atomic shared offer',async t=>{
 const f=seed();const {wishId}=agreedWish(f);const ui=await webUI(t,{model:f.model});
 await ui.click('[data-tab="wishes"]');await ui.click(`[data-action="promote-week"][data-id="${wishId}"]`);
 assert.equal(ui.commands().length,0);
 await ui.click(slot('2026-11-07',600));
 assert.equal(ui.element(field('participants')).value,'both');
 await ui.click('[data-action="save-new"]');
 assert.deepEqual(ui.commands().map(c=>c.type),['schedule.offer']);
 assert.equal(ui.model().personal.length,0);assert.equal(ui.model().rounds[0].proposal.start,'10:00');
});

test('clicking an existing personal calendar event opens a read-only popup without saving or scrolling', async t => {
  const fixture = seed();
  fixture.run('A','personal.create',{title:'已经排好的读书',date:'2026-11-05',start:'10:00',end:'11:00'});
  const personalId = fixture.model.personal[0].id;
  const ui = await webUI(t,{model:fixture.model});
  ui.popupGeometry();
  ui.calendarGeometry();
  const event = ui.element(`[data-event-key="personal:${personalId}"]`);
  event.focus();
  await ui.click(event);
  const panel = ui.element('#tw-editor');
  assert.equal(panel.hidden,false);
  assert.equal(panel.dataset.kind,'detail');
  assert.equal(panel.getAttribute('role'),'dialog');
  assert.match(panel.textContent,/已经排好的读书/);
  assert.match(panel.textContent,/11\.05/);
  assert.match(panel.textContent,/10:00/);
  assert.match(panel.textContent,/11:00/);
  assert.equal(panel.querySelector('input,textarea,select'),null,'opening details should not create an editable draft');
  assert.ok(panel.querySelector(`[data-action="pick"][data-source="p:${personalId}"]`),'the owner can choose to adjust their time');
  assert.equal(ui.commands().length,0);
  assert.equal(ui.scrollCalls().length,0);
  await ui.click('#tw-editor [data-action="close"]');
  assert.equal(panel.hidden,true);
  assert.equal(ui.window.document.activeElement,event);
  assert.equal(ui.commands().length,0);
  assert.equal(ui.scrollCalls().length,0);
});

test('a partner can confirm the selected-week proposal popup while viewing the wishes tab', async t => {
  const fixture = seed();
  const {wishId,roundId} = agreedWish(fixture);
  fixture.run('A','time.propose',{roundId,date:'2026-11-07',start:'15:00',end:'16:00'});
  const proposalId = fixture.model.rounds.find(round=>round.id===roundId).proposal.id;
  // A later library round deliberately differs from the calendar's selected
  // week. The popup must use its calendar round, not the library's latest one.
  fixture.run('A','round.promote',{wishId,weekStart:'2026-11-09'});
  const laterRoundId = fixture.model.rounds.find(round=>round.weekStart==='2026-11-09').id;
  fixture.run('B','round.respond',{roundId:laterRoundId,value:'yes'});
  fixture.run('A','time.propose',{roundId:laterRoundId,date:'2026-11-14',start:'17:00',end:'18:00'});
  const originalLaterRound = fixture.model.rounds.find(round=>round.id===laterRoundId);
  const ui = await webUI(t,{model:fixture.model,actor:'B'});
  ui.popupGeometry();
  ui.calendarGeometry();
  await ui.click('[data-tab="wishes"]');
  assert.equal(ui.element('[data-tab="wishes"]').getAttribute('aria-selected'),'true');
  await ui.click(`[data-event-key="proposal:${wishId}"]`);
  assert.equal(ui.query('#tw-editor').hidden,false);
  assert.equal(ui.query('#tw-editor').dataset.kind,'detail');
  assert.equal(ui.commands().length,0);
  await ui.click(`#tw-editor [data-action="confirm"][data-id="${wishId}"]`);
  assert.deepEqual(ui.commands().map(command=>command.type),['time.confirm']);
  assert.deepEqual(ui.commands()[0].payload,{roundId,proposalId});
  const confirmed = ui.model().rounds.find(round=>round.id===roundId);
  assert.equal(confirmed.proposal,null);
  assert.equal(confirmed.confirmed.date,'2026-11-07');
  assert.equal(confirmed.confirmed.start,'15:00');
  assert.equal(confirmed.confirmed.end,'16:00');
  assert.deepEqual(ui.model().rounds.find(round=>round.id===laterRoundId),originalLaterRound,'the unrelated later-week proposal must remain untouched');
  assert.equal(ui.query('#tw-editor').hidden,true);
  assert.equal(ui.scrollCalls().length,0);
});

test('personal creation rejects own conflicts but permits overlap with the partner', async t => {
  const fixture = seed();
  fixture.run('A','personal.create',{title:'自己的约会',date:'2026-11-05',start:'10:00',end:'11:00'});
  fixture.run('B','personal.create',{title:'对方的约会',date:'2026-11-05',start:'13:00',end:'14:00'});
  const ui = await webUI(t,{model:fixture.model});
  await ui.click(slot('2026-11-05',630));
  ui.value(field('title'),'重叠草稿');
  await ui.click('[data-action="save-new"]');
  assert.equal(ui.commands().length,0);
  assert.equal(ui.query('#tw-editor').hidden,false);
  assert.match(ui.element('#tw-form-error').textContent,/冲突/);
  ui.value(field('start'),'13:00');
  ui.value(field('end'),'14:00');
  await ui.click('[data-action="save-new"]');
  assert.equal(ui.commands().length,1);
  assert.equal(ui.model().personal.length,3);
});

test('the separate wish entry creates a long-term wish without a personal appointment or weekly round', async t => {
  const ui = await webUI(t);
  await ui.click('[data-action="new"]');
  assert.equal(ui.element(field('kind')).value,'shared');
  assert.equal(ui.query(field('date')),null);
  ui.value(field('title'),'下次一起露营');
  ui.value(field('note'),'先收进愿望清单');
  await ui.click('[data-action="save-new"]');
  assert.deepEqual(ui.commands().map(command=>command.type),['wish.create']);
  assert.equal(ui.model().wishes[0].title,'下次一起露营');
  assert.equal(ui.model().personal.length,0);
  assert.equal(ui.model().rounds.length,0);
});

test('scheduled wishes stay out of the library while the calendar retains the original snapshot', async t => {
  const fixture = seed();
  const {wishId,roundId} = agreedWish(fixture);
  fixture.run('A','time.propose',{roundId,date:'2026-11-07',start:'15:00',end:'16:00'});
  fixture.run('B','time.confirm',{roundId,proposalId:fixture.model.rounds[0].proposal.id});
  const originalRound = fixture.model.rounds[0];
  const ui = await webUI(t,{model:fixture.model});
  await ui.click('[data-tab="wishes"]');
  assert.equal(ui.query(`[data-wish="${wishId}"]`),null);
  assert.equal(ui.commands().length,0);
  assert.deepEqual(ui.model().rounds[0],originalRound);
  await ui.click('[data-tab="weekend"]');
  assert.match(ui.element('.tw-cal-event.shared').textContent,/最初的散步/);
  assert.doesNotMatch(ui.element('.tw-cal-event.shared').textContent,/改为一起骑车/);
});

test('wish deletion requires confirmation and hides the record without exposing an archive', async t => {
  const fixture = seed();
  const {wishId} = agreedWish(fixture);
  const originalRounds = fixture.model.rounds;
  const ui = await webUI(t,{model:fixture.model});
  await ui.click('[data-tab="wishes"]');
  await ui.click(ownAction('delete-wish',wishId));
  assert.equal(ui.commands().length,0,'opening delete confirmation must not mutate cloud data');
  assert.ok(ui.query('#tw-delete-form'));
  await ui.click('[data-action="close"]');
  assert.equal(ui.commands().length,0);
  await ui.click(ownAction('delete-wish',wishId));
  await ui.click('#tw-delete-form [data-action="confirm-delete"]');
  assert.ok(ui.model().wishes[0].deletedAt);
  assert.deepEqual(ui.model().rounds,originalRounds);
  assert.equal(ui.query(ownAction('edit-wish',wishId)),null);
  assert.equal(ui.query(ownAction('restore-wish',wishId)),null);
  assert.equal(ui.query('[data-library-group="deleted"]'),null);
  assert.deepEqual(ui.commands().map(command=>command.type),['wish.delete']);
});

test('partner wishes and deleted partner wishes expose no editing, deletion, or restore controls', async t => {
  const fixture = seed();
  fixture.run('B','wish.create',{title:'对方的愿望',note:'',duration:1});
  const partnerId = fixture.model.wishes[0].id;
  fixture.run('B','wish.create',{title:'对方已删除',note:'',duration:1});
  const deletedId = fixture.model.wishes[1].id;
  fixture.run('B','wish.delete',{wishId:deletedId});
  const ui = await webUI(t,{model:fixture.model});
  await ui.click('[data-tab="wishes"]');
  assert.equal(ui.query(ownAction('edit-wish',partnerId)),null);
  assert.equal(ui.query(ownAction('delete-wish',partnerId)),null);
  assert.equal(ui.query(ownAction('restore-wish',deletedId)),null);
  assert.equal(ui.commands().length,0);
});

test('one wishlist hides scheduled/deleted wishes and keeps deferred wishes inline on both clients', async t => {
  const f = seed();
  const make = title => { f.run('A','wish.create',{title,note:'',duration:1}); return f.model.wishes.at(-1).id; };
  const normal=make('普通愿望'), deferred=make('放下以后再做'), scheduled=make('已经排好'), deleted=make('已删掉');
  f.run('A','round.promote',{wishId:deferred,weekStart:WEEK});
  f.run('B','round.respond',{roundId:f.model.rounds.at(-1).id,value:'no'});
  f.run('A','round.promote',{wishId:scheduled,weekStart:WEEK});
  const roundId=f.model.rounds.at(-1).id;
  f.run('B','round.respond',{roundId,value:'yes'});
  f.run('A','time.propose',{roundId,date:'2026-11-07',start:'10:00',end:'11:00'});
  f.run('A','wish.delete',{wishId:deleted});
  const before=JSON.stringify(f.model);
  const ui=await webUI(t,{model:f.model});
  await ui.click('[data-tab="wishes"]');
  for(const id of [normal,deferred])assert.ok(ui.query(`[data-wish="${id}"]`));
  for(const id of [scheduled,deleted])assert.equal(ui.query(`[data-wish="${id}"]`),null);
  assert.equal(ui.query('.tw-library-archive'),null);
  const mini=require('../apps/miniprogram/utils/view');
  for(const week of [WEEK,'2026-12-07'])assert.deepEqual(mini.wishList(f.model,'B',week,{}).wishes.map(w=>w.id),[normal,deferred]);
  assert.equal(JSON.stringify(f.model),before);
});
