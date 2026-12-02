'use strict';

const cloudbase = require('@cloudbase/node-sdk');
const wx = require('wx-server-sdk');
const { applyCommand } = require('./lib/domain.cjs');
const { createPlannerService } = require('./service.cjs');
const { runtimePrincipal, createCloudStore } = require('./runtime.cjs');

let runtime;
function getRuntime() {
  if (!runtime) {
    const app = cloudbase.init({ env: process.env.CLOUDBASE_ENV_ID || cloudbase.SYMBOL_CURRENT_ENV });
    wx.init({ env: wx.DYNAMIC_CURRENT_ENV });
    const service = createPlannerService({
      store: createCloudStore(app.database(), { spaceId: process.env.PLANNER_SPACE_ID }),
      applyCommand,
      wechatAppId: process.env.WECHAT_APP_ID
    });
    runtime = { app, service };
  }
  return runtime;
}

exports.main = async (event, context) => {
  try {
    // This function is called through authenticated SDK callFunction only.
    // Do not expose it as an HTTP function or parse identity from HTTP headers.
    if (event && (event.httpMethod || event.headers || event.requestContext)) return { ok: false, error: { code: 'UNAUTHENTICATED', message: '请通过应用登录后访问。' } };
    const { app, service } = getRuntime();
    // The second argument is supplied by the cloud runtime, never by event data.
    // New runtimes can put authenticated identity in context.environment.
    const runtimeContext = cloudbase.getCloudbaseContext(context);
    return await service(event, runtimePrincipal(app, wx, runtimeContext, event?.client==='web'?'web':undefined));
  } catch {
    return { ok: false, error: { code: 'UNAUTHENTICATED', message: '登录或服务端配置不可用，请重新登录后重试。' } };
  }
};
