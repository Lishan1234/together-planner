'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createPlannerService, REQUEST_LIMIT, BINDING_TTL_MS } = require('../cloudfunctions/planner/service.cjs');
const { runtimePrincipal, createCloudStore, documentData, confirmWrite } = require('../cloudfunctions/planner/runtime.cjs');
const { setupSpace, validateConfig } = require('../scripts/setup-space.cjs');
const { createEmptyModel, applyCommand } = require('../packages/domain/index.cjs');

const APP_ID = 'wx0123456789abcdef';
const webA = { kind: 'web', uid: 'registered-member-A' };
const webB = { kind: 'web', uid: 'registered-member-B' };
const wechat = openId => ({ kind: 'wechat', openId, appId: APP_ID });
const clone = value => JSON.parse(JSON.stringify(value));

function space() {
  return {
    schemaVersion: 1, wechatAppId: APP_ID, model: createEmptyModel(),
    members: { A: { cloudbaseUid: webA.uid, wechatOpenId: null }, B: { cloudbaseUid: webB.uid, wechatOpenId: null } },
    bindings: { A: null, B: null }, requests: []
  };
}
function memoryStore(initial = space()) {
  let record = initial;
  let tail = Promise.resolve();
  let writes = 0;
  return {
    get record() { return clone(record); },
    get writes() { return writes; },
    transact(callback) {
      const pending = tail.then(async () => {
        const result = await callback(clone(record));
        if (result.next) { record = clone(result.next); writes++; }
        return clone(result.result);
      });
      tail = pending.catch(() => {});
      return pending;
    }
  };
}
function fixture(initial = space(), domain = applyCommand) {
  const store = memoryStore(initial);
  let now = new Date('2026-11-04T04:00:00.000Z');
  const service = createPlannerService({ store, applyCommand: domain, clock: () => now, wechatAppId: APP_ID });
  return { store, service, advance(ms) { now = new Date(now.getTime() + ms); } };
}
function createWish(id = crypto.randomUUID(), title = '一起散步') {
  return { action: 'command', expectedRevision: 0, command: { id, type: 'wish.create', payload: { title, note: '', duration: 1 } } };
}
function codeOf(response) { assert.equal(response.ok, false); return response.error.code; }

function trainingSpace() {
  const initial=space();let serial=0;
  const run=(actor,type,payload)=>{initial.model=applyCommand(initial.model,actor,{id:`training-privacy-${++serial}`,type,payload},{now:'2026-11-04T04:00:00.000Z'});};
  run('A','exercise.create',{name:'共享深蹲动作',note:'双方都可维护'});
  const exerciseId=initial.model.exercises[0].id;
  run('A','food.create',{name:'共享燕麦',unit:'克',baseAmount:100,servingAmount:40,carbs:60,protein:15,fat:8,note:''});
  run('A','diet.create',{date:'2026-11-04',foodId:initial.model.foods[0].id,quantity:1,note:'饮食仍共享'});
  run('B','diet.create',{date:'2026-11-04',foodId:initial.model.foods[0].id,quantity:2,note:'对方饮食仍共享'});
  run('A','workout.day.set',{date:'2026-11-04',location:'A_PRIVATE_LOCATION_CANARY'});
  run('B','workout.day.set',{date:'2026-11-04',location:'B_PRIVATE_LOCATION_CANARY'});
  run('A','workout.create',{date:'2026-11-04',exerciseId,location:'A_PRIVATE_LOCATION_CANARY',sets:[{weight:23.75,reps:11}],note:'A_PRIVATE_TRAINING_CANARY'});
  run('B','workout.create',{date:'2026-11-04',exerciseId,location:'B_PRIVATE_LOCATION_CANARY',sets:[{weight:127.125,reps:3}],note:'B_PRIVATE_TRAINING_CANARY'});
  return initial;
}

function assertOwnTraining(response,actor) {
  assert.equal(response.ok,true,JSON.stringify(response));
  assert.equal(response.data.actor,actor);
  assert.ok(response.data.model.workoutEntries.every(entry=>entry.owner===actor));
  assert.ok(response.data.model.workoutDays.every(day=>day.owner===actor));
  const opposite=actor==='A'?'B':'A';
  assert.equal(JSON.stringify(response).includes(`${opposite}_PRIVATE_LOCATION_CANARY`),false);
  assert.equal(JSON.stringify(response).includes(`${opposite}_PRIVATE_TRAINING_CANARY`),false);
}

test('only trusted members can bootstrap; public response omits member identity and binding records', async () => {
  const { service, store } = fixture();
  assert.equal(codeOf(await service({ action: 'bootstrap', uid: webA.uid, actor: 'A' }, null)), 'UNAUTHENTICATED');
  assert.equal(codeOf(await service({ action: 'bootstrap' }, { ...webA, isAnonymous: true })), 'UNAUTHENTICATED');
  assert.equal(codeOf(await service({ action: 'bootstrap' }, { kind: 'web', uid: 'other-user' })), 'FORBIDDEN');
  assert.equal(codeOf(await service({ action: 'bootstrap' }, wechat('unbound-wechat'))), 'BINDING_REQUIRED');
  assert.equal(codeOf(await service({ action: 'bootstrap' }, { ...wechat('someone'), appId: 'wxeeeeeeeeeeeeeeee' })), 'FORBIDDEN');
  const response = await service({ action: 'bootstrap', actor: 'B' }, webA);
  assert.deepEqual(Object.keys(response.data).sort(), ['actor','identity','model']);
  assert.deepEqual(response.data.identity,{kind:'web',subject:crypto.createHash('sha256').update(webA.uid).digest('hex')});
  assert.equal(response.data.actor, 'A');
  assert.equal(JSON.stringify(response).includes(webA.uid), false);
  assert.equal(store.writes, 0);
});

test('training snapshots expose only the caller workouts and locations while preserving shared exercises and diet',async()=>{
  const initial=trainingSpace(),f=fixture(initial);
  const a=await f.service({action:'bootstrap',actor:'B'},webA),b=await f.service({action:'bootstrap',actor:'A'},webB);
  assertOwnTraining(a,'A');assertOwnTraining(b,'B');
  assert.equal(a.data.model.workoutEntries.length,1);assert.equal(b.data.model.workoutEntries.length,1);
  assert.equal(a.data.model.workoutDays.length,1);assert.equal(b.data.model.workoutDays.length,1);
  assert.equal(a.data.model.workoutDays[0].location,'A_PRIVATE_LOCATION_CANARY');
  assert.equal(b.data.model.workoutDays[0].location,'B_PRIVATE_LOCATION_CANARY');
  assert.equal(a.data.model.workoutEntries[0].location,'A_PRIVATE_LOCATION_CANARY');
  assert.equal(b.data.model.workoutEntries[0].sets[0].weight,127.125);
  assert.equal(a.data.model.revision,b.data.model.revision);
  for(const response of [a,b])for(const key of ['exercises','foods','dietEntries'])assert.deepEqual(response.data.model[key],initial.model[key]);
  assert.deepEqual(f.store.record,initial);assert.equal(f.store.writes,0);
});

test('command receipts and their retries filter training without writing a filtered model back to the shared document',async()=>{
  const f=fixture(trainingSpace()),oppositeBefore=clone(f.store.record.model.workoutEntries[1]);
  const command={action:'command',expectedRevision:f.store.record.model.revision,command:{id:'training-save-shared-requirement',type:'requirement.create',payload:{content:'共享需求仍可使用'}}};
  const first=await f.service(command,webA);assertOwnTraining(first,'A');
  assert.equal(f.store.record.model.workoutEntries.length,2);assert.deepEqual(f.store.record.model.workoutEntries[1],oppositeBefore);
  assert.equal(f.store.record.model.workoutDays.length,2);
  const retried=await f.service(clone(command),webA);assertOwnTraining(retried,'A');assert.deepEqual(retried,first);assert.equal(f.store.writes,1);
  const aId=f.store.record.model.workoutEntries[0].id,revision=f.store.record.model.revision;
  const forged={action:'command',expectedRevision:revision,command:{id:'training-forged-opposite-update',type:'workout.update',payload:{entryId:aId,exerciseId:f.store.record.model.exercises[0].id,date:'2026-11-04',location:'forged',sets:[{weight:999,reps:1}],owner:'A'}}};
  assert.equal(codeOf(await f.service(forged,webB)),'FORBIDDEN');assert.equal(f.store.record.model.revision,revision);
  const own={action:'command',expectedRevision:revision,command:{id:'training-update-own-after-privacy',type:'workout.update',payload:{entryId:oppositeBefore.id,exerciseId:oppositeBefore.exerciseId,date:oppositeBefore.date,location:oppositeBefore.location,sets:[{weight:130,reps:2}],owner:'A'}}};
  const updated=await f.service(own,webB);assertOwnTraining(updated,'B');assert.equal(updated.data.model.workoutEntries[0].owner,'B');
  assert.equal(f.store.record.model.workoutEntries.length,2);assert.equal(f.store.record.model.workoutEntries[0].id,aId);
  const after=await f.service({action:'bootstrap'},webA);assertOwnTraining(after,'A');assert.equal(after.data.model.workoutEntries[0].sets[0].weight,23.75);
  const daySet={action:'command',expectedRevision:f.store.record.model.revision,command:{id:'training-update-own-day-after-privacy',type:'workout.day.set',payload:{date:'2026-11-04',location:'B_NEW_PRIVATE_LOCATION_CANARY',owner:'A'}}};
  const dayChanged=await f.service(daySet,webB);assertOwnTraining(dayChanged,'B');
  assert.equal(dayChanged.data.model.workoutDays[0].owner,'B');
  assert.equal(dayChanged.data.model.workoutDays[0].location,'B_NEW_PRIVATE_LOCATION_CANARY');
  const dayRetry=await f.service(clone(daySet),webB);assert.deepEqual(dayRetry,dayChanged);
  assert.equal(f.store.record.model.workoutDays.length,2);assert.equal(f.store.record.model.workoutEntries.length,2);
  assert.equal(f.store.record.model.workoutDays.find(day=>day.owner==='A').location,'A_PRIVATE_LOCATION_CANARY');
  const afterDaySet=await f.service({action:'bootstrap'},webA);assertOwnTraining(afterDaySet,'A');
  assert.equal(JSON.stringify(afterDaySet).includes('B_NEW_PRIVATE_LOCATION_CANARY'),false);
});

test('binding claims and native bootstraps apply the same workout privacy while old spaces keep optional fields absent',async()=>{
  const f=fixture(trainingSpace());
  for(const [principal,openId,actor] of [[webA,'privacy-wechat-a','A'],[webB,'privacy-wechat-b','B']]){
    const binding=await f.service({action:'createBinding'},principal);assert.equal(binding.ok,true);
    const claimed=await f.service({action:'claimBinding',code:binding.data.code},wechat(openId));assertOwnTraining(claimed,actor);
    assertOwnTraining(await f.service({action:'bootstrap'},wechat(openId)),actor);
  }
  assert.equal(f.store.record.model.workoutEntries.length,2);
  assert.equal(f.store.record.model.workoutDays.length,2);
  const old=fixture();for(const principal of [webA,webB]){
    const response=await old.service({action:'bootstrap'},principal);assert.equal(response.ok,true);assert.equal(Object.hasOwn(response.data.model,'workoutEntries'),false);assert.equal(Object.hasOwn(response.data.model,'workoutDays'),false);
  }
});

test('service never creates a space for first arrival and rejects mismatched server AppID config', async () => {
  const missing = fixture(null);
  assert.equal(codeOf(await missing.service({ action: 'bootstrap' }, webA)), 'NOT_CONFIGURED');
  const wrong = space(); wrong.wechatAppId = 'wxeeeeeeeeeeeeeeee';
  assert.equal(codeOf(await fixture(wrong).service({ action: 'bootstrap' }, webA)), 'NOT_CONFIGURED');
  assert.equal(missing.store.record, null);
});

test('binding codes are random, hashed, short lived, member-specific and used atomically once', async () => {
  const { service, store } = fixture();
  const created = await service({ action: 'createBinding', actor: 'B' }, webA);
  assert.equal(created.ok, true);
  assert.match(created.data.code, /^[A-Za-z0-9_-]{43}$/);
  const saved = store.record;
  assert.equal(saved.bindings.B, null);
  assert.equal(saved.bindings.A.hash, crypto.createHash('sha256').update(created.data.code).digest('hex'));
  assert.equal(JSON.stringify(saved).includes(created.data.code), false);
  assert.equal(codeOf(await service({ action: 'claimBinding', code: created.data.code }, webB)), 'FORBIDDEN');
  const results = await Promise.all([
    service({ action: 'claimBinding', code: created.data.code, actor: 'B' }, wechat('person-1')),
    service({ action: 'claimBinding', code: created.data.code }, wechat('person-2'))
  ]);
  assert.equal(results.filter(r => r.ok).length, 1);
  assert.equal(results[0].data.actor, 'A');
  assert.equal(codeOf(results[1]), 'INVALID_BINDING');
  assert.equal(store.record.members.A.wechatOpenId, 'person-1');
  assert.equal(store.record.bindings.A, null);
  assert.equal((await service({ action: 'bootstrap' }, wechat('person-1'))).data.actor, 'A');
  assert.equal(codeOf(await service({ action: 'createBinding' }, wechat('person-1'))), 'FORBIDDEN');
  assert.equal(codeOf(await service({ action: 'createBinding' }, webA)), 'ALREADY_BOUND');
  assert.equal(codeOf(await service({ action: 'claimBinding', code: created.data.code }, wechat('person-1'))), 'ALREADY_BOUND');
});

test('expired and rotated binding codes fail; a bound user cannot occupy the other member', async () => {
  const { service, store, advance } = fixture();
  const first = (await service({ action: 'createBinding' }, webA)).data.code;
  const second = (await service({ action: 'createBinding' }, webA)).data.code;
  assert.notEqual(first, second);
  assert.equal(codeOf(await service({ action: 'claimBinding', code: first }, wechat('person-1'))), 'INVALID_BINDING');
  advance(BINDING_TTL_MS);
  assert.equal(codeOf(await service({ action: 'claimBinding', code: second }, wechat('person-1'))), 'INVALID_BINDING');
  const freshA = (await service({ action: 'createBinding' }, webA)).data.code;
  await service({ action: 'claimBinding', code: freshA }, wechat('person-1'));
  const freshB = (await service({ action: 'createBinding' }, webB)).data.code;
  assert.equal(codeOf(await service({ action: 'claimBinding', code: freshB }, wechat('person-1'))), 'ALREADY_BOUND');
  assert.equal(store.record.members.B.wechatOpenId, null);
  assert.equal((await service({ action: 'claimBinding', code: freshB }, wechat('person-2'))).data.actor, 'B');
});

test('business actor is server-derived; retries are idempotent; altered reuse cannot apply', async () => {
  const { service, store } = fixture();
  const event = createWish(); event.actor = 'B'; event.command.actor = 'B'; event.command.payload.owner = 'B';
  const first = await service(event, webA);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.data.model.wishes[0].owner, 'A');
  const retry = await service(clone(event), webA);
  assert.deepEqual(retry, first);
  assert.equal(store.record.model.revision, 1);
  assert.equal(store.writes, 1);
  assert.equal(codeOf(await service({ ...event, command: { ...event.command, payload: { title: '修改内容', duration: 1 } } }, webA)), 'REQUEST_ID_REUSED');
  assert.equal(codeOf(await service(event, webB)), 'REQUEST_ID_REUSED');
  assert.equal(codeOf(await service({ ...event, expectedRevision: 1 }, webA)), 'REQUEST_ID_REUSED');
});

test('two simultaneous expected revisions serialize and stale writes never overwrite', async () => {
  const { service, store } = fixture();
  const results = await Promise.all([service(createWish(), webA), service(createWish(), webB)]);
  assert.equal(results.filter(r => r.ok).length, 1);
  assert.equal(codeOf(results.find(r => !r.ok)), 'CONFLICT');
  assert.equal(store.record.model.wishes.length, 1);
  assert.equal(store.record.model.revision, 1);
});

test('bounded request history cannot replay an evicted old operation', async () => {
  const { service, store } = fixture(space(), (model) => ({ ...model, revision: model.revision + 1 }));
  const first = createWish();
  assert.equal((await service(first, webA)).ok, true);
  for (let index = 1; index <= REQUEST_LIMIT; index++) {
    const request = createWish(); request.expectedRevision = index;
    assert.equal((await service(request, webA)).ok, true);
  }
  assert.equal(store.record.requests.length, REQUEST_LIMIT);
  assert.equal(store.record.requests.some(r => r.id === first.command.id), false);
  assert.equal(codeOf(await service(first, webA)), 'CONFLICT');
  assert.equal(store.record.model.revision, REQUEST_LIMIT + 1);
});

test('failed domain validation does not consume request id or mutate persisted state', async () => {
  const { service, store } = fixture();
  const event = createWish(); event.command.payload.duration = -1;
  assert.equal((await service(event, webA)).ok, false);
  assert.equal(store.writes, 0);
  assert.equal(store.record.model.revision, 0);
  assert.equal(store.record.requests.length, 0);
  event.command.payload.duration = 1;
  assert.equal((await service(event, webA)).ok, true);
});

test('SDK identity adapter accepts runtime UID or matching WX context, rejects anonymous and inconsistent runtime', () => {
  const app = info => ({ auth: () => ({ getUserInfo: () => info }) });
  const wx = context => ({ getWXContext: () => context });
  assert.deepEqual(runtimePrincipal(app({ uid: webA.uid }), wx({})), { ...webA, isAnonymous: false });
  assert.equal(runtimePrincipal(app({ uid: webA.uid, isAnonymous: true }), wx({})), null);
  assert.deepEqual(runtimePrincipal(app({}), wx({ OPENID: 'wx-user', APPID: APP_ID })), wechat('wx-user'));
  assert.equal(runtimePrincipal(app({ openId: 'one', appId: APP_ID }), wx({ OPENID: 'two', APPID: APP_ID })), null);
  assert.equal(runtimePrincipal(app({ openId: 'one' }), wx({})), null);
});

test('web runtime UID survives an APPID-only WX environment and context-only UID is authenticated', () => {
  const app = info => ({ auth: () => ({ getUserInfo: () => info }) });
  const wx = context => ({ getWXContext: () => context });
  const expected = { ...webA, isAnonymous: false };
  assert.deepEqual(runtimePrincipal(app({ uid: webA.uid }), wx({ APPID: APP_ID })), expected);
  assert.deepEqual(runtimePrincipal(app({ uid: webA.uid, appId: APP_ID }), wx({ APPID: APP_ID })), expected);
  assert.deepEqual(runtimePrincipal(app({}), wx({ APPID: APP_ID }), { TCB_UUID: webA.uid, TCB_ISANONYMOUS_USER: 'false' }), expected);
  assert.deepEqual(runtimePrincipal(app({ uid: webA.uid }), wx({}), { TCB_UUID: webA.uid, WX_APPID: APP_ID }), expected);
  assert.equal(runtimePrincipal(app({}), wx({ APPID: APP_ID })), null);
  assert.equal(runtimePrincipal(app({}), wx({}), { WX_APPID: APP_ID }), null);
  assert.equal(runtimePrincipal(app({}), wx({}), {}), null);
});

test('actual OPENID selects WeChat even with UID, and incomplete or conflicting runtime identities fail closed', () => {
  const app = info => ({ auth: () => ({ getUserInfo: () => info }) });
  const wx = context => ({ getWXContext: () => context });
  assert.deepEqual(runtimePrincipal(app({ uid: webA.uid }), wx({ OPENID: 'wx-user', APPID: APP_ID })), wechat('wx-user'));
  assert.deepEqual(runtimePrincipal(app({}), wx({}), { TCB_UUID: webA.uid, WX_OPENID: 'wx-user', WX_APPID: APP_ID }), wechat('wx-user'));
  assert.equal(runtimePrincipal(app({ uid: webA.uid, openId: 'wx-user' }), wx({})), null);
  const cases = [
    [{ uid: webA.uid }, {}, { TCB_UUID: webB.uid }],
    [{ openId: 'one', appId: APP_ID }, {}, { WX_OPENID: 'two' }],
    [{ appId: APP_ID }, { APPID: 'wxeeeeeeeeeeeeeeee' }, { TCB_UUID: webA.uid }],
    [{ uid: webA.uid }, { OPENID: 'one', APPID: APP_ID }, { WX_OPENID: 'two' }],
    [{ uid: webA.uid }, { OPENID: 'one', APPID: APP_ID }, { WX_APPID: 'wxeeeeeeeeeeeeeeee' }],
    [{ uid: webA.uid }, {}, { TCB_UUID: Number.MAX_SAFE_INTEGER + 1 }]
  ];
  for (const [info, wxContext, runtimeContext] of cases) assert.equal(runtimePrincipal(app(info), wx(wxContext), runtimeContext), null);
});

test('Leon web UID remains Leon when environment also contains Liza bound WeChat identity', async () => {
  const initial=space();initial.members.A.wechatOpenId='liza-wechat';
  const {service}=fixture(initial);
  const app={auth:()=>({getUserInfo:()=>({uid:webB.uid,openId:'liza-wechat',appId:APP_ID})})};
  const wx={getWXContext:()=>({OPENID:'liza-wechat',APPID:APP_ID})};
  const context={TCB_UUID:webB.uid,WX_OPENID:'liza-wechat',WX_APPID:APP_ID};
  const principal=runtimePrincipal(app,wx,context,'web');
  assert.deepEqual(principal,{...webB,isAnonymous:false});
  assert.equal((await service({action:'bootstrap'},principal)).data.actor,'B');
  assert.equal((await service({action:'bootstrap'},runtimePrincipal(app,wx,context))).data.actor,'A','native callers continue to use their bound OpenID');
  const noUid={auth:()=>({getUserInfo:()=>({})})};
  assert.equal(runtimePrincipal(noUid,wx,{},'web'),null,'web channel cannot fall back to an OpenID');
  assert.equal(runtimePrincipal(app,wx,{TCB_UUID:webA.uid},'web'),null,'inconsistent platform UIDs fail closed');
  assert.equal(runtimePrincipal(app,wx,{...context,TCB_ISANONYMOUS_USER:'true'},'web'),null);
});

test('anonymous or malformed runtime flags cannot be upgraded by another identity source', () => {
  const app = info => ({ auth: () => ({ getUserInfo: () => info }) });
  const wx = { getWXContext: () => ({}) };
  for (const flag of ['true', true, 'unknown', 1]) {
    assert.equal(runtimePrincipal(app({ uid: webA.uid, isAnonymous: false }), wx, { TCB_UUID: webA.uid, TCB_ISANONYMOUS_USER: flag }), null);
  }
  assert.equal(runtimePrincipal(app({ isAnonymous: true }), wx, { TCB_UUID: webA.uid, TCB_ISANONYMOUS_USER: 'false' }), null);
  assert.equal(runtimePrincipal(app({ isAnonymous: true }), { getWXContext: () => ({ OPENID: 'wx-user', APPID: APP_ID }) }), null);
});

test('function entry forwards only handler context to SDK identity parsing; event identity cannot authorize', async () => {
  const fs = require('node:fs');
  const vm = require('node:vm');
  const parsedContexts = [];
  const db = { runTransaction: callback => callback({ collection: () => ({ doc: () => ({ get: async () => ({ data: space() }) }) }) }) };
  const sdk = {
    init: () => ({ auth: () => ({ getUserInfo: () => ({}) }), database: () => db }),
    getCloudbaseContext(context) { parsedContexts.push(context); return context && context.environment ? JSON.parse(context.environment) : {}; }
  };
  const modules = {
    '@cloudbase/node-sdk': sdk,
    'wx-server-sdk': { init() {}, getWXContext: () => ({ APPID: APP_ID }) },
    './lib/domain.cjs': { applyCommand },
    './service.cjs': { createPlannerService },
    './runtime.cjs': { runtimePrincipal, createCloudStore }
  };
  const sandbox = {
    exports: {},
    process: { env: { CLOUDBASE_ENV_ID: 'test-environment', PLANNER_SPACE_ID: 'fixed', WECHAT_APP_ID: APP_ID } },
    require(name) { if (!Object.hasOwn(modules, name)) throw new Error('Unexpected dependency'); return modules[name]; }
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../cloudfunctions/planner/index.js'), 'utf8'), sandbox);
  const trustedContext = { environment: JSON.stringify({ TCB_UUID: webA.uid, TCB_ISANONYMOUS_USER: 'false' }) };
  const response = await sandbox.exports.main({ action: 'bootstrap', actor: 'B' }, trustedContext);
  assert.equal(response.ok, true);
  assert.equal(response.data.actor, 'A');
  assert.equal(parsedContexts[0], trustedContext);
  const forged = { action: 'bootstrap', uid: webA.uid, TCB_UUID: webA.uid, actor: 'A', context: trustedContext, environment: trustedContext.environment, env: { TCB_UUID: webA.uid } };
  assert.equal(codeOf(await sandbox.exports.main(forged, { environment: '{}' })), 'UNAUTHENTICATED');
  assert.equal(codeOf(await sandbox.exports.main(forged)), 'UNAUTHENTICATED');
  assert.equal(parsedContexts[1].environment, '{}');
  assert.equal(parsedContexts[2], undefined);
  const leonContext={environment:JSON.stringify({TCB_UUID:webB.uid,WX_OPENID:'liza-wechat',WX_APPID:APP_ID})};
  const leon=await sandbox.exports.main({action:'bootstrap',client:'web',actor:'A',uid:webA.uid},leonContext);
  assert.equal(leon.ok,true);
  assert.equal(leon.data.actor,'B','entry routes web via platform UID despite a different WX identity and forged event identity');
});

test('database adapter reads and writes same document inside transaction and excludes database _id', async () => {
  const initial = space(); let persisted;
  const calls = [];
  const db = { runTransaction: async callback => ({ result: await callback({ collection(name) {
    calls.push(name); return { doc(id) { calls.push(id); return {
      get: async () => ({ data: { _id: 'fixed', ...initial } }),
      set: async record => { persisted = record; return { updated: 1, upserted: [{ _id: undefined }] }; }
    }; } };
  } }), errMsg: 'runTransaction:ok' }) };
  const store = createCloudStore(db, { spaceId: 'fixed' });
  const result = await store.transact(async current => {
    assert.equal(current._id, undefined);
    current.model.revision++;
    return { next: current, result: { ok: true, data: { actor: 'A', model: current.model } } };
  });
  assert.deepEqual(calls, ['planner_spaces','fixed']);
  assert.equal(persisted.model.revision, 1);
  assert.equal(result.ok, true);
});

test('soft-deleted personal appointments stay stored but disappear from all client snapshots',async()=>{
  const f=fixture();
  const call=(type,payload)=>f.service({action:'command',expectedRevision:f.store.record.model.revision,command:{id:crypto.randomUUID(),type,payload}},webA);
  assert.equal((await call('personal.create',{title:'读书',date:'2026-11-05',start:'10:00',end:'11:00'})).ok,true);
  const id=f.store.record.model.personal[0].id;
  const result=await call('personal.delete',{id});
  assert.equal(result.ok,true);assert.deepEqual(result.data.model.personal,[]);assert.ok(f.store.record.model.personal[0].deletedAt);
  assert.deepEqual((await f.service({action:'bootstrap'},webB)).data.model.personal,[]);
});

test('legacy clients cannot approve or overwrite edited shared content they cannot display',async()=>{
  const f=fixture();
  const call=(type,payload,principal=webA,extra={})=>f.service({action:'command',expectedRevision:f.store.record.model.revision,command:{id:crypto.randomUUID(),type,payload},...extra},principal);
  await call('wish.create',{title:'散步',duration:1});const wishId=f.store.record.model.wishes[0].id;
  await call('round.promote',{wishId,weekStart:'2026-11-02'});const roundId=f.store.record.model.rounds[0].id;
  await call('round.respond',{roundId,value:'yes'},webB);
  const proposed=await call('time.propose',{roundId,date:'2026-11-05',start:'10:00',end:'11:00',content:{title:'爬山',note:'',duration:1}},webA,{contentProtocol:1,scheduleProtocol:2});assert.equal(proposed.ok,true);
  const proposalId=f.store.record.model.rounds[0].proposal.id;const revision=f.store.record.model.revision;
  assert.equal(codeOf(await call('time.confirm',{roundId,proposalId},webB)),'CLIENT_UPDATE_REQUIRED');
  assert.equal(codeOf(await call('time.propose',{roundId,date:'2026-11-05',start:'12:00',end:'13:00'},webB)),'CLIENT_UPDATE_REQUIRED');
  assert.equal(f.store.record.model.revision,revision);assert.equal(f.store.record.model.rounds[0].confirmed,null);
  assert.equal((await call('time.confirm',{roundId,proposalId},webB,{contentProtocol:1,scheduleProtocol:2})).ok,true);
  assert.equal(f.store.record.model.rounds[0].wishSnapshot.title,'爬山');
});

test('unexpected infrastructure errors are sanitized', async () => {
  const service = createPlannerService({ store: { transact: async () => { throw new Error('secret-id-and-token'); } }, applyCommand, wechatAppId: APP_ID });
  const response = await service({ action: 'bootstrap' }, webA);
  assert.equal(codeOf(response), 'INTERNAL_ERROR');
  assert.equal(JSON.stringify(response).includes('secret'), false);
});

test('unexpected database reads log only the bounded stage and error code, never credentials or request data', async () => {
  const logs = [];
  const secret = 'credential-canary-NEVER-LOG';
  const failure = Object.assign(new Error(`${secret} ${webA.uid}`), { code: 'DATABASE_PERMISSION_DENIED' });
  failure.stack = `${secret} raw-stack private-model`;
  const db = { runTransaction: callback => callback({ collection: () => ({ doc: () => ({
    get: async () => { throw failure; }
  }) }) }) };
  const service = createPlannerService({ store: createCloudStore(db, { spaceId: 'fixed' }), applyCommand, wechatAppId: APP_ID, logger: entry => logs.push(entry) });
  const response = await service({ action: 'bootstrap', uid: webA.uid, token: secret, model: { private: 'private-model' } }, webA);
  assert.deepEqual(response, { ok: false, error: { code: 'INTERNAL_ERROR', message: '暂时无法完成，请稍后重试。' } });
  assert.deepEqual(logs, [{ event: 'planner.unexpected', action: 'bootstrap', stage: 'transaction-read', errorName: 'Error', errorCode: 'DATABASE_PERMISSION_DENIED', personalShape: 'unavailable' }]);
  for (const forbidden of [secret, webA.uid, 'private-model', 'raw-stack', 'message', 'stack', 'token']) assert.equal(JSON.stringify(logs).includes(forbidden), false);
});

test('unexpected snapshot failures log only the personal shape category without exposing model contents', async () => {
  const cases = [
    ['missing', undefined], ['null', null], ['not-array', { private: 'model-canary-NEVER-LOG' }],
    ['contains-null', [null, { title: 'model-canary-NEVER-LOG' }]]
  ];
  for (const [expectedShape, personal] of cases) {
    const initial = space(), logs = [];
    if (personal === undefined) delete initial.model.personal;
    else initial.model.personal = personal;
    initial.model.wishes.push({ title: 'model-canary-NEVER-LOG' });
    const service = createPlannerService({ store: memoryStore(initial), applyCommand, wechatAppId: APP_ID, logger: entry => logs.push(entry) });
    const response = await service({ action: 'bootstrap', raw: 'request-canary-NEVER-LOG' }, webA);
    assert.equal(codeOf(response), 'INTERNAL_ERROR');
    assert.equal(logs.length, 1);
    assert.deepEqual(Object.keys(logs[0]).sort(), ['action', 'errorCode', 'errorName', 'event', 'personalShape', 'stage']);
    assert.equal(logs[0].action, 'bootstrap');
    assert.equal(logs[0].stage, 'public-result');
    assert.equal(logs[0].personalShape, expectedShape);
    assert.equal(logs[0].errorName, 'TypeError');
    for (const forbidden of ['model-canary-NEVER-LOG', 'request-canary-NEVER-LOG', webA.uid, 'message', 'stack']) assert.equal(JSON.stringify(logs).includes(forbidden), false);
  }
});

test('unsafe error identifiers and throwing diagnostic loggers cannot leak data or change the client error', async () => {
  const logs = [], secret = 'credential-canary-NEVER-LOG';
  const failure = { name: `Error\n${secret}`, code: `DATABASE_PERMISSION_DENIED ${secret}` };
  Object.defineProperties(failure, {
    message: { get() { throw new Error('message must never be read'); } },
    stack: { get() { throw new Error('stack must never be read'); } }
  });
  const store = { transact: async () => { throw failure; } };
  const service = createPlannerService({ store, applyCommand, wechatAppId: APP_ID, logger: entry => logs.push(entry) });
  const response = await service({ action: 'bootstrap' }, webA);
  assert.equal(codeOf(response), 'INTERNAL_ERROR');
  assert.equal(logs.length, 1);
  assert.equal(JSON.stringify(logs).includes(secret), false);
  assert.ok(String(logs[0].errorName).length <= 64);
  assert.ok(String(logs[0].errorCode).length <= 64);
  let calls = 0;
  const brokenLogger = createPlannerService({ store, applyCommand, wechatAppId: APP_ID, logger() { calls++; throw new Error(secret); } });
  assert.deepEqual(await brokenLogger({ action: 'bootstrap' }, webA), response);
  assert.equal(calls, 1);
  let asyncCalls = 0;
  const rejectedLogger = createPlannerService({ store, applyCommand, wechatAppId: APP_ID, async logger() { asyncCalls++; throw new Error(secret); } });
  assert.deepEqual(await rejectedLogger({ action: 'bootstrap' }, webA), response);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(asyncCalls, 1);
});

test('expected authentication, validation and transaction conflicts do not generate unexpected-error diagnostics', async () => {
  const logs = [], logger = entry => logs.push(entry);
  const service = createPlannerService({ store: memoryStore(), applyCommand, wechatAppId: APP_ID, logger });
  assert.equal(codeOf(await service({ action: 'bootstrap' }, null)), 'UNAUTHENTICATED');
  const invalid = createWish(); invalid.command.payload.duration = -1;
  assert.equal(codeOf(await service(invalid, webA)), 'VALIDATION');
  const conflict = createPlannerService({ store: { transact: async () => { throw Object.assign(new Error('retry exhausted'), { code: 'DATABASE_TRANSACTION_CONFLICT' }); } }, applyCommand, wechatAppId: APP_ID, logger });
  assert.equal(codeOf(await conflict({ action: 'bootstrap' }, webA)), 'CONFLICT');
  assert.deepEqual(logs, []);
});

test('SDK error-valued reads and writes cannot masquerade as absent data or successful saving', async () => {
  assert.throws(() => documentData({ code: 'DATABASE_PERMISSION_DENIED' }), { code: 'DATABASE_PERMISSION_DENIED' });
  assert.throws(() => documentData({}), { code: 'DATABASE_READ_UNCONFIRMED' });
  assert.equal(documentData({ data: null }), null);
  assert.equal(documentData({ data: [] }), null);
  assert.throws(() => confirmWrite({ code: 'DATABASE_TRANSACTION_CONFLICT' }), { code: 'DATABASE_TRANSACTION_CONFLICT' });
  assert.throws(() => confirmWrite({ updated: 0, upserted: [{ _id: undefined }] }), { code: 'DATABASE_WRITE_UNCONFIRMED' });
  assert.doesNotThrow(() => confirmWrite({ updated: 0, upserted: [{ _id: 'created-space-id' }] }));
  assert.doesNotThrow(() => confirmWrite({ updated: 1, upserted: [{ _id: undefined }] }));
  const db = { runTransaction: callback => callback({ collection: () => ({ doc: () => ({
    get: async () => ({ data: space() }),
    set: async () => ({ code: 'DATABASE_PERMISSION_DENIED' })
  }) }) }) };
  const service = createPlannerService({ store: createCloudStore(db, { spaceId: 'fixed' }), applyCommand, wechatAppId: APP_ID });
  const result = await service(createWish(), webA);
  assert.equal(codeOf(result), 'INTERNAL_ERROR');
});

test('initializer verifies ADMINONLY before writing, fixes two members and refuses existing space', async () => {
  let saved = null; let acl = 'READONLY'; const operations = [];
  const db = {
    createCollection: async name => { operations.push(['create',name]); return {}; },
    runTransaction: async callback => callback({ collection: name => ({ doc: id => ({
      get: async () => ({ data: saved }), set: async value => { operations.push(['write',name,id]); saved = value; return { updated: 0, upserted: [{ _id: id }] }; }
    }) }) })
  };
  const management = { call: async request => {
    operations.push([request.Action,request.Param.AclTag]);
    if (request.Action === 'ModifyDatabaseACL') acl = request.Param.AclTag;
    return { AclTag: acl };
  } };
  const config = { envId:'configured-env',spaceId:'together',wechatAppId:APP_ID,uidA:webA.uid,uidB:webB.uid };
  await setupSpace({ db, management, createEmptyModel, config });
  assert.deepEqual(operations.map(op => op[0]), ['create','ModifyDatabaseACL','DescribeDatabaseACL','write']);
  assert.equal(saved.members.A.cloudbaseUid, webA.uid);
  assert.equal(saved.members.B.wechatOpenId, null);
  assert.equal(saved.model.wishes.length, 0);
  const before = clone(saved);
  await assert.rejects(() => setupSpace({ db, management, createEmptyModel, config, useExistingPrivateCollection:true }), /已存在/);
  assert.deepEqual(saved, before);
  assert.throws(() => validateConfig({ ...config, uidB: webA.uid }), /两个不同/);
  acl = 'READONLY';
  await assert.rejects(() => setupSpace({ db, management, createEmptyModel, config, useExistingPrivateCollection:true }), /ADMINONLY/);
});

test('audit log and command commit once together; retry cannot duplicate partner notifications',async()=>{
 const f=fixture();const request={...createWish('activity-exact-retry'),command:{id:'activity-exact-retry',type:'wish.create',payload:{title:'看画展',duration:1,actor:'B',at:'1900-01-01'}}};
 const first=await f.service(request,webA),retry=await f.service(request,webA);assert.equal(first.ok,true);assert.equal(retry.ok,true);assert.equal(f.store.record.model.activity.length,1);assert.equal(f.store.record.model.activity[0].actor,'A');assert.equal(f.store.record.model.activity[0].at,'2026-11-04T04:00:00.000Z');assert.equal(f.store.writes,1);
 const failed=await f.service({action:'command',expectedRevision:1,command:{id:'activity-invalid-action',type:'wish.update',payload:{wishId:first.data.model.wishes[0].id,title:'bad',duration:1}}},webB);assert.equal(failed.ok,false);assert.equal(f.store.record.model.activity.length,1);assert.equal(f.store.writes,1);
 const read=await f.service({action:'command',expectedRevision:1,command:{id:'activity-member-read',type:'activity.read',payload:{through:1,actor:'A'}}},webB);assert.equal(read.ok,true);assert.equal(f.store.record.model.activityRead.B,1);assert.equal(f.store.record.model.activityRead.A,undefined);assert.equal(f.store.record.model.activity.length,1);
});

test('partner snapshots hide personal audits for old clients and confirmed changes notify exactly once',async()=>{
 const f=fixture();let serial=0;
 const call=(actor,type,payload,id='schedule-notice-'+(++serial))=>f.service({action:'command',expectedRevision:f.store.record.model.revision,scheduleProtocol:2,contentProtocol:1,command:{id,type,payload}},actor);
 const created=await call(webA,'personal.create',{title:'独处',date:'2026-11-08',start:'08:00',end:'09:00'});const id=created.data.model.personal[0].id;
 await call(webA,'personal.update',{id,title:'阅读',date:'2026-11-08',start:'08:00',end:'09:00'});
 await call(webA,'personal.move',{id,date:'2026-11-08',start:'08:30',end:'09:30'});
 await call(webA,'personal.delete',{id});
 assert.equal(f.store.record.model.activity.length,4);
 const partner=await f.service({action:'bootstrap'},webB);assert.deepEqual(partner.data.model.activity,[]);
 const own=await f.service({action:'bootstrap'},webA);assert.equal(own.data.model.activity.length,4);
 const offer=await call(webA,'schedule.offer',{title:'一起散步',date:'2026-11-08',start:'10:00',end:'11:00'});const round=offer.data.model.rounds[0];
 await call(webB,'time.confirm',{roundId:round.id,proposalId:round.proposal.id});
 const request={action:'command',expectedRevision:f.store.record.model.revision,scheduleProtocol:2,command:{id:'schedule-notice-exact-retry',type:'time.propose',payload:{roundId:round.id,date:'2026-11-08',start:'11:00',end:'12:00'}}};
 assert.equal((await f.service(request,webA)).ok,true);assert.equal((await f.service(request,webA)).ok,true);
 const updated=await f.service({action:'bootstrap'},webB);assert.equal(updated.data.model.rounds[0].proposal,null);assert.deepEqual(updated.data.model.rounds[0].confirmed.votes,{A:true,B:true});
 const notices=require('../apps/web/activity').notifications(updated.data.model,'B').events;assert.deepEqual(notices.map(e=>e.kind),['schedule.adjust','schedule.offer']);assert.equal(notices[0].time.start,'11:00');assert.equal(notices[0].previousTime.start,'10:00');
 assert.equal(f.store.record.model.activity.filter(e=>e.kind.startsWith('personal.')).length,4);
});

test('partner wish-edit audits remain available in shared history without becoming notifications',async()=>{
 const f=fixture();const created=await f.service(createWish('wish-history-kept','原愿望'),webA);const wishId=created.data.model.wishes[0].id;
 await f.service({action:'command',expectedRevision:1,command:{id:'wish-history-updated',type:'wish.update',payload:{wishId,title:'修改后的愿望',note:'共同历史',duration:1}}},webA);
 await f.service({action:'command',expectedRevision:2,command:{id:'wish-history-personal',type:'personal.create',payload:{title:'个人时间',date:'2026-11-08',start:'08:00',end:'09:00'}}},webA);
 const response=await f.service({action:'bootstrap'},webB);assert.equal(response.ok,true);
 assert.deepEqual(response.data.model.activity.map(e=>e.kind),['wish.create','wish.update']);
 const activity=require('../apps/web/activity');const history=activity.history(response.data.model,wishId);assert.ok(history.logs.some(e=>e.kind==='wish.update' && e.previousTitle==='原愿望' && e.title==='修改后的愿望'));
 assert.deepEqual(activity.notifications(response.data.model,'B').events,[]);assert.equal(activity.notifications(response.data.model,'B').unread,0);
 assert.equal(f.store.record.model.activity.length,3);
});
