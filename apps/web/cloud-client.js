(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PlannerCloud = api;
})(typeof globalThis === 'object' ? globalThis : this, function () {
  'use strict';
  function failure(code, message) { return Object.assign(new Error(message), {code}); }
  function stableJSON(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(stableJSON).join(',') + ']';
    return '{' + Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+stableJSON(value[key])).join(',') + '}';
  }
  function createCloudClient(config, sdk) {
    if (!config || !config.envId || !config.region || !config.publishableKey) throw failure('CONFIG_REQUIRED', '尚未配置完整的云环境、地域和网页公开客户端 Key，请先完成部署设置。');
    if (!sdk || typeof sdk.init !== 'function') throw failure('SDK_UNAVAILABLE', '登录服务未加载，请检查网络后重试。');
    const app = sdk.init({env: config.envId, region: config.region, accessKey: config.publishableKey});
    const auth = app.auth;
    if (!auth || typeof auth.signInWithPassword !== 'function') throw failure('SDK_UNAVAILABLE', '登录服务版本不匹配。');
    let unconfirmed = null;
    let accountName = '';
    let accountUid = '';
    function rememberUser(data) {
      const user = data?.user || data?.session?.user;
      const metadata = user?.user_metadata;
      accountName = String(metadata?.username || metadata?.nickName || metadata?.name || '').slice(0,120);
      accountUid = String(user?.id || data?.session?.sub || '');
    }
    async function rpc(event) {
      let response;
      try { response = await app.callFunction({name: config.functionName || 'planner', data: {...event,client:'web',...(event.action==='command'?{scheduleProtocol:2}:{}),...(event.action==='command' && ['time.propose','time.confirm'].includes(event.command?.type)?{contentProtocol:1}:{})}}); }
      catch { throw failure('NETWORK', '暂时无法连接云端，请稍后重试；此次操作未确认保存。'); }
      const result = response && response.result;
      if (!result || result.ok !== true) throw failure(result?.error?.code || 'SERVER_ERROR', result?.error?.message || '云端没有返回有效结果。');
      const expectedSubject=accountUid && result.data?.identity ? Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(accountUid)))).map(byte=>byte.toString(16).padStart(2,'0')).join('') : '';
      if (result.data?.identity && (result.data.identity.kind!=='web' || (expectedSubject && result.data.identity.subject!==expectedSubject))) {
        throw failure('IDENTITY_MISMATCH',result.data.identity.kind!=='web'?'账号身份核对失败：网页请求被识别为微信身份，已停止进入空间。':'账号身份核对失败：登录账号与云端调用账号不一致，已停止进入空间。');
      }
      return result.data;
    }
    return {
      async session() {
        const {data, error} = await auth.getSession();
        if (error) throw failure(error.code || 'AUTH_ERROR', '无法确认登录状态，请重新登录。');
        rememberUser(data);
        return data?.session || null;
      },
      async signIn(identifier, password) {
        unconfirmed=null;
        const credentials = identifier.includes('@') ? {email: identifier, password} : {username: identifier, password};
        const {data, error} = await auth.signInWithPassword(credentials);
        if (error) throw failure(error.code || 'AUTH_ERROR', '登录失败，请检查账号和密码，或联系空间管理员。');
        rememberUser(data);
        return rpc({action: 'bootstrap'});
      },
      accountName: () => accountName,
      async signOut() { unconfirmed=null;const {error} = await auth.signOut(); if (error) throw failure(error.code || 'AUTH_ERROR', '退出登录未成功，请重试。'); accountName=''; accountUid=''; },
      bootstrap: () => rpc({action: 'bootstrap'}),
      pendingCommand: () => unconfirmed ? JSON.parse(JSON.stringify(unconfirmed.request.command)) : null,
      async command(command, expectedRevision) {
        // A lost response may already have committed. Reuse the original
        // envelope even if polling has since advanced the visible revision.
        const key=stableJSON({type:command.type,payload:command.payload});
        if(unconfirmed && unconfirmed.key!==key)throw failure('PENDING_SAVE','上一次保存的结果还未确认，请先点击“核对上次保存”，再提交新的内容。');
        const request=unconfirmed?.request || JSON.parse(JSON.stringify({action:'command',command,expectedRevision}));
        unconfirmed={key,request};
        try { const data=await rpc(request);unconfirmed=null;return data; }
        catch(error){if(!['NETWORK','INTERNAL_ERROR','SERVER_ERROR'].includes(error.code))unconfirmed=null;throw error;}
      },
      createBinding: () => rpc({action: 'createBinding'})
    };
  }
  return {createCloudClient};
});
