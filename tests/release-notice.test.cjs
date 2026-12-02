'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const {createEmptyModel,applyCommand}=require('../packages/domain/index.cjs');
const {webUI}=require('./helpers/web-ui.cjs');
const {version}=require('../package.json');
const ack=(m,actor,version='1.0.0')=>applyCommand(m,actor,{id:'ack-'+actor+'-'+m.revision,type:'release.ack',payload:{version}},{now:'2026-11-06T08:00:00Z'});
test('release acknowledgment belongs only to the trusted actor, survives snapshots, and adds no partner activity',()=>{
 const m=ack(createEmptyModel(),'A');assert.equal(m.releaseSeen.A,'1.0.0');assert.equal(m.releaseSeen.B,undefined);assert.deepEqual(m.activity || [],[]);
 const next=ack(JSON.parse(JSON.stringify(m)),'B');assert.deepEqual(next.releaseSeen,{A:'1.0.0',B:'1.0.0'});
 assert.throws(()=>ack(m,'B','999.0.0'),{code:'VALIDATION'});
});
test('notice appears after login, saves exact button action, and stays hidden after a fresh session',async t=>{
 const ui=await webUI(t,{model:ack(createEmptyModel(),'A','1.5.3_weekly_report')});assert.equal(ui.query('#tw-release-notice').hidden,false);assert.equal(ui.query('[data-action="ack-release"]').textContent,'我知道啦，Liza好棒！');
 assert.equal(ui.query('.tw-release-link').textContent,`更新日志 · v${version}`);assert.equal(ui.commands().length,0);
 assert.match(ui.query('#tw-release-notice').textContent,/事件标签联动周报[\s\S]*子事件沿用上级标签[\s\S]*周报按标签归类/);
 assert.equal(ui.query('#tw-release-notice a').getAttribute('href'),'changelog.html');
 await ui.click('[data-action="ack-release"]');assert.equal(ui.query('#tw-release-notice').hidden,true);assert.equal(ui.model().releaseSeen.A,'1.5.4_event_tags');
 const again=await webUI(t,{model:ack(ui.model(),'A','1.5.1_task_manager'),actor:'A'});assert.equal(again.query('#tw-release-notice').hidden,true);
 const partner=await webUI(t,{model:ui.model(),actor:'B'});assert.equal(partner.query('#tw-release-notice').hidden,false);
 const widget=await webUI(t,{model:ui.model(),actor:'B',url:'https://planner.example.test/together/?view=todo-widget'});
 assert.equal(widget.query('#tw-release-notice').hidden,true);assert.equal(widget.commands().length,0);
});
