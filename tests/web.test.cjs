'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {createCloudClient} = require('../apps/web/cloud-client.js');
const view = require('../apps/web/view-model.js');
const {createEmptyModel, applyCommand} = require('../packages/domain/index.cjs');
const {createPlannerService} = require('../cloudfunctions/planner/service.cjs');

function sdkFixture() {
  const calls = [];
  const snapshot = {actor:'B', model:createEmptyModel()};
  const auth = {
    getSession: async () => ({data:{session:{access_token:'test-session'}},error:null}),
    signInWithPassword: async value => {calls.push(['signIn', value]);return {error:null};},
    signOut: async () => {calls.push(['signOut']);return {error:null};}
  };
  const app = {auth, callFunction:async value => {calls.push(['callFunction',value]);return {result:{ok:true,data:snapshot}};}};
  const sdk = {init:value => {calls.push(['init',value]);return app;}};
  const client = createCloudClient({envId:'test-env',region:'ap-shanghai',publishableKey:'test-public-key'},sdk);
  return {client,calls,snapshot,auth,app};
}

test('web adapter uses v3 auth object and email/username password credentials; server decides actor', async () => {
  const fixture = sdkFixture();
  assert.ok(await fixture.client.session());
  assert.equal((await fixture.client.signIn('person@example.test','test-password')).actor,'B');
  await fixture.client.signIn('person-two','second-password');
  assert.deepEqual(fixture.calls[0],['init',{env:'test-env',region:'ap-shanghai',accessKey:'test-public-key'}]);
  assert.deepEqual(fixture.calls.filter(call=>call[0]==='signIn'),[
    ['signIn',{email:'person@example.test',password:'test-password'}],
    ['signIn',{username:'person-two',password:'second-password'}]
  ]);
  assert.deepEqual(fixture.calls.filter(call=>call[0]==='callFunction').map(call=>call[1]),[
    {name:'planner',data:{action:'bootstrap',client:'web'}}, {name:'planner',data:{action:'bootstrap',client:'web'}}
  ]);
});

test('web mutations send expected revision and command ID; never send a mutable model or selected actor', async () => {
  const {client,calls} = sdkFixture();
  const command = {id:'request-1',type:'workday.set',payload:{date:'2026-11-06',isWorkday:false}};
  await client.command(command,9);await client.createBinding();await client.signOut();
  assert.deepEqual(calls.filter(call=>call[0]==='callFunction').map(call=>call[1].data),[
    {action:'command',command,expectedRevision:9,client:'web',scheduleProtocol:2}, {action:'createBinding',client:'web'}
  ]);
  assert.equal(calls.at(-1)[0],'signOut');
});

test('web refuses WeChat principals and a cloud identity belonging to a different logged-in user', async () => {
  const fixture=sdkFixture();
  fixture.auth.getSession=async()=>({data:{session:{sub:'member-b'}},error:null});
  await fixture.client.session();
  fixture.snapshot.identity={kind:'wechat'};
  await assert.rejects(()=>fixture.client.bootstrap(),{code:'IDENTITY_MISMATCH'});
  fixture.snapshot.identity={kind:'web',subject:require('node:crypto').createHash('sha256').update('member-a').digest('hex')};
  await assert.rejects(()=>fixture.client.bootstrap(),{code:'IDENTITY_MISMATCH'});
  fixture.snapshot.identity.subject=require('node:crypto').createHash('sha256').update('member-b').digest('hex');
  assert.equal((await fixture.client.bootstrap()).actor,'B');
});

test('displayed account follows authenticated user data through account switches and sign-out', async () => {
  const fixture = sdkFixture();
  fixture.auth.getSession = async () => ({data:{session:{user:{user_metadata:{username:'Liza'}}}},error:null});
  await fixture.client.session();
  assert.equal(fixture.client.accountName(),'Liza');
  fixture.auth.signInWithPassword = async () => ({data:{user:{user_metadata:{username:'Leon'}}},error:null});
  await fixture.client.signIn('typed-name-is-not-the-display-name','test-password');
  assert.equal(fixture.client.accountName(),'Leon');
  await fixture.client.signOut();
  assert.equal(fixture.client.accountName(),'');
});

test('missing configuration, auth failures, server conflicts and network failures cannot become successful saves', async () => {
  assert.throws(()=>createCloudClient({},null),{code:'CONFIG_REQUIRED'});
  assert.throws(()=>createCloudClient({envId:'env',publishableKey:'public'},null),{code:'CONFIG_REQUIRED'});
  assert.throws(()=>createCloudClient({envId:'env',region:'ap-shanghai',publishableKey:'public'},null),{code:'SDK_UNAVAILABLE'});
  const {client,auth,app,calls} = sdkFixture();
  auth.signInWithPassword=async()=>({error:{code:'INVALID_CREDENTIALS'}});
  await assert.rejects(()=>client.signIn('someone','wrong'),{code:'INVALID_CREDENTIALS'});
  assert.equal(calls.some(call=>call[0]==='callFunction'),false);
  app.callFunction=async()=>({result:{ok:false,error:{code:'CONFLICT',message:'请刷新'}}});
  await assert.rejects(()=>client.command({id:'request-1'},3),{code:'CONFLICT',message:'请刷新'});
  app.callFunction=async()=>{throw new Error('upstream secret detail');};
  await assert.rejects(()=>client.bootstrap(),error=>error.code==='NETWORK'&&!error.message.includes('secret'));
  app.callFunction=async()=>({result:{}});
  await assert.rejects(()=>client.bootstrap(),{code:'SERVER_ERROR'});
});

test('a committed save with a lost response is retried with its original ID and revision after polling', async () => {
  let record={schemaVersion:1,wechatAppId:'wx0123456789abcdef',model:createEmptyModel(),members:{A:{cloudbaseUid:'member-a'},B:{cloudbaseUid:'member-b'}},bindings:{A:null,B:null},requests:[]};
  const service=createPlannerService({store:{async transact(callback){const result=await callback(structuredClone(record));if(result.next)record=result.next;return result.result;}},applyCommand,wechatAppId:record.wechatAppId,clock:()=>new Date('2026-11-04T04:00:00Z')});
  const fixture=sdkFixture();const requests=[];let dropResponse=true;
  fixture.app.callFunction=async request=>{
    requests.push(structuredClone(request.data));
    const result=await service(request.data,{kind:'web',uid:'member-a'});
    if(request.data.action==='command' && dropResponse){dropResponse=false;assert.equal(result.ok,true);throw new Error('response lost');}
    return {result};
  };
  const payload={title:'一起散步',date:'2026-11-03',start:'19:00',participants:'both',note:''};
  await assert.rejects(()=>fixture.client.command({id:'request-first',type:'memory.create',payload},0),{code:'NETWORK'});
  assert.equal(record.model.memories.length,1);
  assert.equal(fixture.client.pendingCommand().id,'request-first');
  await assert.rejects(()=>fixture.client.command({id:'request-other',type:'workday.set',payload:{date:'2026-11-04',isWorkday:false}},1),{code:'PENDING_SAVE'});
  assert.equal(record.model.revision,1,'unrelated saves wait until the uncertain result is resolved');
  const polled=await fixture.client.bootstrap();assert.equal(polled.model.revision,1);
  const retried=await fixture.client.command({id:'request-new-id',type:'memory.create',payload:{...payload}},polled.model.revision);
  assert.equal(retried.model.memories.length,1);assert.equal(record.model.revision,1);
  assert.equal(fixture.client.pendingCommand(),null);
  assert.deepEqual(requests.filter(item=>item.action==='command').map(item=>[item.command.id,item.expectedRevision]),[['request-first',0],['request-first',0]]);
  await fixture.client.command({id:'request-intentional-second',type:'memory.create',payload},1);
  assert.equal(record.model.memories.length,2,'a new deliberate save after acknowledged success is allowed');
});

test('same wish in a later week starts with independent intent; history and earlier confirmed slot remain', () => {
  let model=createEmptyModel();let serial=0;
  const run=(actor,type,payload)=>{model=applyCommand(model,actor,{id:`request-${++serial}`,type,payload},{now:'2026-11-04T04:00:00Z'});};
  run('A','wish.create',{title:'一起散步',duration:1,note:''});const wishId=model.wishes[0].id;
  run('A','round.promote',{wishId,weekStart:'2026-11-02'});const roundId=model.rounds[0].id;
  run('B','round.respond',{roundId,value:'yes'});
  run('A','time.propose',{roundId,date:'2026-11-07',start:'15:00',end:'16:00'});
  run('B','time.confirm',{roundId,proposalId:model.rounds[0].proposal.id});
  run('B','round.promote',{wishId,weekStart:'2026-11-09'});
  const original=JSON.stringify(model);
  const previous=view.projectModel(model,'A','2026-11-02','weekend');
  const next=view.projectModel(model,'B','2026-11-09','wishes');
  assert.equal(previous.wishes[0].confirmed.date,'2026-11-07');
  assert.deepEqual(next.wishes[0].intent,{A:null,B:'yes'});
  assert.equal(next.wishes[0].proposal,null);assert.equal(next.wishes[0].confirmed,null);
  assert.notEqual(previous.wishes[0].roundId,next.wishes[0].roundId);
  assert.equal(next.actor,'B');assert.equal(next.tab,'wishes');assert.equal(next.weekStart,'2026-11-09');
  assert.equal(JSON.stringify(model),original,'view preferences do not rewrite shared records');
  const unplanned=view.projectModel(model,'B','2026-11-16','notebook').wishes[0];
  assert.equal(unplanned.inWeek,false);assert.deepEqual(unplanned.intent,{A:null,B:null});
  assert.equal(unplanned.lastRound.weekStart,'2026-11-09');
});

test('withdrawn week is excluded from active projection and history; re-promotion does not reuse old consent', () => {
  let model=createEmptyModel();let serial=0;
  const run=(actor,type,payload)=>{model=applyCommand(model,actor,{id:`request-${++serial}`,type,payload},{now:'2026-11-04T04:00:00Z'});};
  run('A','wish.create',{title:'一起做饭',duration:2,note:''});const wishId=model.wishes[0].id;
  run('A','round.promote',{wishId,weekStart:'2026-11-02'});const roundId=model.rounds[0].id;
  run('B','round.respond',{roundId,value:'yes'});run('A','round.return',{roundId});
  assert.equal(view.projectModel(model,'B','2026-11-02','wishes').wishes[0].inWeek,false);
  assert.equal(view.projectModel(model,'B','2026-11-02','wishes').wishes[0].lastRound,null);
  run('B','round.promote',{wishId,weekStart:'2026-11-02'});
  assert.deepEqual(view.projectModel(model,'B','2026-11-02','wishes').wishes[0].intent,{A:null,B:'yes'});
});

test('week boundaries and today use Shanghai calendar dates across UTC midnight and year boundaries', () => {
  assert.equal(view.shanghaiToday(new Date('2026-11-03T16:10:00Z')),'2026-11-04');
  assert.equal(view.weekOf('2027-01-01'),'2026-12-28');
  assert.equal(view.includesDate('2026-12-28','2027-01-03'),true);
  assert.equal(view.includesDate('2026-12-28','2027-01-04'),false);
  assert.equal(view.weekOf('2026-11-08'),'2026-11-02');
});

test('adjacent short calendar labels have separate visible lanes without changing their recorded times', () => {
  const events=[{id:'one',start:'14:00',end:'14:01'},{id:'two',start:'14:01',end:'14:02'},{id:'later',start:'14:31',end:'15:31'}];
  const before=structuredClone(events);const placed=view.calendarLanes(events);
  assert.deepEqual(events,before);
  assert.equal(placed[0].laneCount,2);assert.equal(placed[1].laneCount,2);
  assert.notEqual(placed[0].lane,placed[1].lane);
  assert.equal(placed[2].laneCount,1);
  assert.deepEqual(placed.map(({id,start,end})=>({id,start,end})),before);
});
