'use strict';

const crypto = require('node:crypto');

const BINDING_TTL_MS = 10 * 60 * 1000;
const REQUEST_LIMIT = 128;
const ACTORS = ['A', 'B'];

class ServiceError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
function fail(code, message) { throw new ServiceError(code, message); }
function plain(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function copy(value) { return JSON.parse(JSON.stringify(value)); }
function sha256(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function equalHash(left, right) {
  return typeof left === 'string' && typeof right === 'string' && /^[a-f0-9]{64}$/.test(left)
    && /^[a-f0-9]{64}$/.test(right)
    && crypto.timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
}
function stableJSON(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableJSON).join(',') + ']';
  return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + stableJSON(value[key])).join(',') + '}';
}
function diagnosticToken(value, fallback) {
  const token = typeof value === 'number' && Number.isFinite(value) ? String(value) : value;
  return typeof token === 'string' && /^(?:-?\d{1,10}|[A-Za-z][A-Za-z0-9_.]{0,63})$/.test(token) ? token : fallback;
}
function personalShape(record) {
  const personal = record && record.model && record.model.personal;
  if (personal === undefined) return 'missing';
  if (personal === null) return 'null';
  if (!Array.isArray(personal)) return 'not-array';
  if (personal.some(item => item === null)) return 'contains-null';
  if (personal.some(item => typeof item !== 'object' || Array.isArray(item))) return 'contains-non-object';
  return 'array';
}
function publicResult(record, actor, principal) {
  const model=copy(record.model);
  // Hide soft-deleted appointments at the service boundary as well, so older
  // installed clients cannot keep displaying them as active calendar blocks.
  model.personal=model.personal.filter(event=>!event.deletedAt);
  // Preserve shared wish history, while older clients also receive no partner
  // personal-operation audits for their notification feed.
  if (Array.isArray(model.activity)) model.activity=model.activity.filter(event=>event.actor===actor || !event.kind.startsWith('personal.'));
  // Filter the response copy only. Transactions keep the complete shared model
  // so saving one member's record cannot erase the other member's history.
  for (const field of ['workoutEntries','workoutDays','workoutTemplates','workoutPlans','calendarSports','materialWishes','todos','reflections','todoEvents','todoBreaks','todoMeetings']) {
    if (model[field] === undefined) continue;
    if (!Array.isArray(model[field])) throw new TypeError('Private collections must be arrays');
    model[field]=model[field].filter(entry=>entry && entry.owner===actor);
  }
  // Focus is private just like the selected todo. Filter only the response;
  // commands and retries still transact against both members' persisted state.
  if (model.todoFocus !== undefined) model.todoFocus = { [actor]: model.todoFocus[actor] || null };
  if (model.todoSlots !== undefined) {
    if (!plain(model.todoSlots)) throw new TypeError('Todo slots must be a member map');
    // Missing member slots stay missing so clients can derive slot 0 from the
    // legacy focus until that member first writes the four-slot state.
    model.todoSlots = Object.hasOwn(model.todoSlots, actor) ? { [actor]: model.todoSlots[actor] } : {};
  }
  if (model.todoOffDuty !== undefined) {
    if (!plain(model.todoOffDuty)) throw new TypeError('Off duty status must be a member map');
    if (Object.hasOwn(model.todoOffDuty, actor)) model.todoOffDuty = { [actor]: model.todoOffDuty[actor] };
    else delete model.todoOffDuty;
  }
  return { ok: true, data: { actor, model, identity: principal.kind==='web' ? {kind:'web',subject:sha256(principal.uid)} : {kind:'wechat'} } };
}
function assertPrincipal(principal, appId) {
  if (!plain(principal)) fail('UNAUTHENTICATED', '请先登录。');
  if (principal.kind === 'web' && typeof principal.uid === 'string' && principal.uid.length > 0 && principal.uid.length <= 256 && principal.isAnonymous !== true) return;
  if (principal.kind === 'wechat' && typeof principal.openId === 'string' && principal.openId.length > 0 && principal.openId.length <= 256) {
    if (principal.appId !== appId) fail('FORBIDDEN', '小程序身份与当前应用不匹配。');
    return;
  }
  fail('UNAUTHENTICATED', '请先登录。');
}
function assertRecord(record, appId) {
  if (!plain(record) || !plain(record.members) || !plain(record.model)) fail('NOT_CONFIGURED', '双人空间尚未初始化。');
  if (record.wechatAppId !== appId) fail('NOT_CONFIGURED', '服务端应用配置需要检查。');
  const a = record.members.A;
  const b = record.members.B;
  if (!plain(a) || !plain(b) || typeof a.cloudbaseUid !== 'string' || !a.cloudbaseUid || typeof b.cloudbaseUid !== 'string' || !b.cloudbaseUid || a.cloudbaseUid === b.cloudbaseUid) fail('NOT_CONFIGURED', '双人空间成员配置需要检查。');
  if (a.wechatOpenId && a.wechatOpenId === b.wechatOpenId) fail('NOT_CONFIGURED', '双人空间成员配置需要检查。');
  if (!Number.isSafeInteger(record.model.revision) || record.model.revision < 0) fail('NOT_CONFIGURED', '双人空间数据需要检查。');
}
function memberFor(record, principal) {
  return ACTORS.find(actor => principal.kind === 'web'
    ? record.members[actor].cloudbaseUid === principal.uid
    : record.members[actor].wechatOpenId === principal.openId);
}
function requireMember(record, principal) {
  const actor = memberFor(record, principal);
  if (!actor) fail(principal.kind === 'wechat' ? 'BINDING_REQUIRED' : 'FORBIDDEN', principal.kind === 'wechat' ? '请先使用网页生成的绑定码绑定。' : '此账号不在双人成员中。');
  return actor;
}

/**
 * store.transact runs its callback under a database transaction. The callback
 * returns { next?, result }; next is written atomically only on success.
 * principal is a server-derived value, never a field from the request body.
 */
function createPlannerService({ store, applyCommand, clock = () => new Date(), randomBytes = crypto.randomBytes, wechatAppId, logger = entry => console.error(JSON.stringify(entry)) }) {
  if (!store || typeof store.transact !== 'function' || typeof applyCommand !== 'function') throw new TypeError('store and applyCommand are required');
  if (!/^wx[a-zA-Z0-9]{16}$/.test(wechatAppId || '')) throw new TypeError('WECHAT_APP_ID must be configured');

  return async function handle(event, principal) {
    let action = 'invalid', stage = 'authenticate', shape = 'unavailable';
    const resultFor = (record, actor) => {
      stage = 'public-result';
      shape = personalShape(record);
      const result = publicResult(record, actor, principal);
      stage = 'transaction-complete';
      return result;
    };
    try {
      assertPrincipal(principal, wechatAppId);
      stage = 'request-check';
      if (!plain(event) || !['bootstrap', 'command', 'createBinding', 'claimBinding'].includes(event.action)) fail('INVALID_REQUEST', '请求格式不正确。');
      action = event.action;
      stage = 'clock';
      const instant = new Date(clock());
      if (!Number.isFinite(instant.getTime())) throw new TypeError('Invalid server clock');
      const now = instant.toISOString();
      // Generated outside the transaction: retries return the same secret.
      const bindingCode = event.action === 'createBinding' ? randomBytes(32).toString('base64url') : null;
      stage = 'transaction-read';
      return await store.transact(async current => {
        stage = 'record-check';
        shape = personalShape(current);
        assertRecord(current, wechatAppId);
        if (event.action === 'claimBinding') {
          stage = 'binding-claim';
          if (principal.kind !== 'wechat') fail('FORBIDDEN', '请在小程序内使用绑定码。');
          if (memberFor(current, principal)) fail('ALREADY_BOUND', '当前微信已经绑定，无需再次绑定。');
          if (typeof event.code !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(event.code)) fail('INVALID_BINDING', '绑定码无效或已过期，请重新生成。');
          const hash = sha256(event.code);
          const actor = ACTORS.find(key => {
            const entry = current.bindings && current.bindings[key];
            return entry && equalHash(entry.hash, hash) && Number.isFinite(Date.parse(entry.expiresAt)) && Date.parse(entry.expiresAt) > instant.getTime();
          });
          if (!actor || current.members[actor].wechatOpenId) fail('INVALID_BINDING', '绑定码无效或已过期，请重新生成。');
          const next = copy(current);
          next.members[actor].wechatOpenId = principal.openId;
          next.bindings[actor] = null;
          next.updatedAt = now;
          return { next, result: resultFor(next, actor) };
        }

        stage = 'member-resolution';
        const actor = requireMember(current, principal);
        if (event.action === 'bootstrap') return { result: resultFor(current, actor) };
        if (event.action === 'createBinding') {
          stage = 'binding-create';
          if (principal.kind !== 'web') fail('FORBIDDEN', '请在网页端生成小程序绑定码。');
          if (current.members[actor].wechatOpenId) fail('ALREADY_BOUND', '此成员已经绑定微信。');
          const next = copy(current);
          const expiresAt = new Date(instant.getTime() + BINDING_TTL_MS).toISOString();
          next.bindings = next.bindings || { A: null, B: null };
          next.bindings[actor] = { hash: sha256(bindingCode), createdAt: now, expiresAt };
          next.updatedAt = now;
          stage = 'transaction-complete';
          return { next, result: { ok: true, data: { code: bindingCode, expiresAt } } };
        }

        stage = 'command-check';
        if (!Number.isSafeInteger(event.expectedRevision) || event.expectedRevision < 0 || !plain(event.command)
          || typeof event.command.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{7,119}$/.test(event.command.id)) fail('INVALID_REQUEST', '请求编号或数据版本不正确。');
        let serialized;
        try { serialized = stableJSON(event.command); } catch { fail('INVALID_REQUEST', '请求格式不正确。'); }
        if (typeof serialized !== 'string' || Buffer.byteLength(serialized, 'utf8') > 65536) fail('INVALID_REQUEST', '单次提交内容过多。');
        const hash = sha256(serialized);
        const requests = Array.isArray(current.requests) ? current.requests : [];
        const previous = requests.find(entry => entry.id === event.command.id);
        if (previous) {
          if (previous.actor !== actor || previous.expectedRevision !== event.expectedRevision || !equalHash(previous.hash, hash)) fail('REQUEST_ID_REUSED', '请求编号已被使用，请刷新后重试。');
          return { result: resultFor(current, actor) };
        }
        // Evicting old IDs never makes stale requests applicable again: an
        // uncached request must still match the exact current revision.
        if (event.expectedRevision !== current.model.revision) fail('CONFLICT', '对方已更新内容，请刷新后重试。');
        const scheduleRound=current.model.rounds.find(item=>item.id===event.command.payload?.roundId);
        if((event.command.type==='schedule.offer' || event.command.type==='round.update' || (scheduleRound?.flowVersion===2 && ['time.propose','time.confirm','time.withdraw','round.respond','round.return','round.cancel'].includes(event.command.type))) && event.scheduleProtocol!==2)fail('CLIENT_UPDATE_REQUIRED','日程流程已更新，请刷新网页或重新打开最新版小程序。');
        if(['time.propose','time.confirm'].includes(event.command.type)){
          const round=current.model.rounds.find(item=>item.id===event.command.payload?.roundId);
          if((event.command.payload?.content || round?.proposal?.content) && event.contentProtocol!==1)fail('CLIENT_UPDATE_REQUIRED','日程内容已有修改，请刷新网页或更新小程序后再操作。');
        }
        let model;
        stage = 'command-apply';
        try { model = applyCommand(copy(current.model), actor, copy(event.command), { now: instant }); }
        catch (error) {
          if (typeof error.code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(error.code)) throw new ServiceError(error.code, String(error.message).slice(0,240));
          throw error;
        }
        if (!plain(model) || model.revision !== current.model.revision + 1) throw new TypeError('Domain must increment revision exactly once');
        const next = copy(current);
        next.model = model;
        next.requests = [...requests, { id: event.command.id, actor, hash, expectedRevision: event.expectedRevision, revision: model.revision }].slice(-REQUEST_LIMIT);
        next.updatedAt = now;
        return { next, result: resultFor(next, actor) };
      });
    } catch (error) {
      if (error instanceof ServiceError) return { ok: false, error: { code: error.code, message: error.message } };
      // The platform retries conflicting transactions; on exhaustion surface a
      // refreshable conflict, never database internals or server credentials.
      if (error && /TRANSACTION_CONFLICT|TransactionConflict/.test(String(error.code))) return { ok: false, error: { code: 'CONFLICT', message: '内容正在更新，请刷新后重试。' } };
      // Log only bounded machine identifiers and fixed stage/shape labels.
      // Messages, stacks, requests, identities and model contents stay private.
      try {
        const logged = logger({ event: 'planner.unexpected', action, stage,
          errorName: diagnosticToken(error && error.name, 'UnknownError'),
          errorCode: diagnosticToken(error && error.code, 'UNKNOWN'), personalShape: shape });
        if (logged && typeof logged.catch === 'function') logged.catch(() => {});
      } catch { /* Diagnostics must never change the client result. */ }
      return { ok: false, error: { code: 'INTERNAL_ERROR', message: '暂时无法完成，请稍后重试。' } };
    }
  };
}

module.exports = { createPlannerService, ServiceError, BINDING_TTL_MS, REQUEST_LIMIT };
