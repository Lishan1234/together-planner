'use strict';

/** Only SDK runtime values enter here. The third argument must be the result
 * of cloudbase.getCloudbaseContext(handlerContext), never any event fields. */
function runtimePrincipal(app, wx, cloudbaseContext = {}, client) {
  const info = app.auth().getUserInfo() || {};
  let wxContext = {};
  try { wxContext = wx.getWXContext() || {}; } catch { /* Web SDK calls have no WX context. */ }
  const trustedContext = cloudbaseContext || {};
  for (const flag of [info.isAnonymous, trustedContext.TCB_ISANONYMOUS_USER]) {
    if (flag === undefined || flag === null || flag === '' || flag === false || flag === 'false') continue;
    return null;
  }
  let invalid = false;
  function identity(...sources) {
    const values = sources.filter(value => value !== undefined && value !== null && value !== '');
    if (values.some(value => typeof value !== 'string') || new Set(values).size > 1) invalid = true;
    return values[0] || '';
  }
  const uid = identity(info.uid, trustedContext.TCB_UUID);
  // The client selects a credential channel, never a UID or member. Web
  // calls can carry environment-level WeChat metadata too; only the platform
  // authenticated UID authorizes this channel. Missing/conflicting UID fails
  // closed rather than falling back to somebody else's bound OpenID.
  if (client === 'web') return !invalid && uid ? {kind:'web',uid,isAnonymous:false} : null;
  const openId = identity(info.openId, wxContext.OPENID, trustedContext.WX_OPENID);
  const appId = identity(info.appId, wxContext.APPID, trustedContext.WX_APPID);
  if (invalid) return null;
  // An environment APPID alone does not identify a WeChat caller. Preserve
  // the authenticated web UID unless an actual OPENID selects WeChat identity.
  if (openId) return appId ? { kind: 'wechat', openId, appId } : null;
  return uid ? { kind: 'web', uid, isAnonymous: false } : null;
}

function documentData(result) {
  if (!result || typeof result !== 'object' || result.code || !Object.prototype.hasOwnProperty.call(result, 'data')) {
    const error = new Error('Database read was not confirmed');
    error.code = result && result.code ? String(result.code) : 'DATABASE_READ_UNCONFIRMED';
    throw error;
  }
  if (!result.data) return null;
  const data = Array.isArray(result.data) ? result.data[0] : result.data;
  if (!data) return null;
  const { _id, ...record } = data;
  return record;
}

function confirmWrite(result) {
  if (!result || typeof result !== 'object' || result.code) {
    const error = new Error('Database write was not confirmed');
    error.code = result && result.code ? String(result.code) : 'DATABASE_WRITE_UNCONFIRMED';
    throw error;
  }
  const upserted = result.upsertedId || (Array.isArray(result.upserted) && result.upserted.some(item => item && item._id));
  if (!(Number.isInteger(result.updated) && result.updated > 0) && !upserted) {
    const error = new Error('Database did not acknowledge a changed or inserted document');
    error.code = 'DATABASE_WRITE_UNCONFIRMED';
    throw error;
  }
}

function createCloudStore(db, { collection = 'planner_spaces', spaceId }) {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(spaceId || '')) throw new TypeError('PLANNER_SPACE_ID must be configured');
  return {
    async transact(callback) {
      const response = await db.runTransaction(async transaction => {
        const ref = transaction.collection(collection).doc(spaceId);
        const current = documentData(await ref.get());
        const outcome = await callback(current);
        if (outcome.next) confirmWrite(await ref.set(outcome.next));
        return outcome.result;
      });
      // Node SDK versions expose either the callback result or {result,errMsg}.
      return response && response.result && typeof response.result.ok === 'boolean' ? response.result : response;
    }
  };
}

module.exports = { runtimePrincipal, createCloudStore, documentData, confirmWrite };
