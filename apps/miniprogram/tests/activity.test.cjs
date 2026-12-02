const test=require('node:test');const assert=require('node:assert/strict');const {createEmptyModel,applyCommand}=require('../../../packages/domain/index.cjs');
test('mobile notification page reads the same durable cursor and opens wish history',async t=>{
 let model=applyCommand(createEmptyModel(),'B',{id:'mini-activity-create',type:'schedule.offer',payload:{title:'看展',date:'2026-11-08',start:'10:00',end:'11:00'}},{now:'2026-11-06T05:00:00Z'});let definition;const previousPage=global.Page,previousWx=global.wx;const navigations=[];global.Page=v=>definition=v;global.wx={setNavigationBarTitle(){},navigateTo:v=>navigations.push(v.url)};
 const file=require.resolve('../pages/activity/index');delete require.cache[file];require(file);global.Page=previousPage;
 const p={...definition,data:structuredClone(definition.data),setData(v){Object.assign(this.data,v);}};const page=require('../utils/page');const mutate=page.mutate;page.mutate=async(target,type,payload)=>{model=applyCommand(model,'A',{id:'mini-activity-read',type,payload});target.render({model,actor:'A'});return true;};t.after(()=>{global.Page=previousPage;global.wx=previousWx;page.mutate=mutate;delete require.cache[file];});
 p.onLoad({});p.render({model,actor:'A'});assert.equal(p.data.unread,1);assert.equal(p.data.logs[0].person,'Leon');await p.markRead();assert.equal(model.activityRead.A,1);assert.equal(p.data.unread,0);assert.equal(model.activity.length,2);
 p.openWish({currentTarget:{dataset:{id:model.wishes[0].id}}});assert.match(navigations[0],/wishId=wish%3Amini-activity-create/);
 p.onLoad({wishId:model.wishes[0].id});p.render({model,actor:'A'});assert.equal(p.data.wish.creator,'Leon');assert.ok(p.data.logs.some(log=>log.label==='添加了愿望'));
});
