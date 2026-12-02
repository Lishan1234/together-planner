const config = require('../config');
let configured = false;
let environment = '';
let functionName = '';
function error(code, message) { const value = new Error(message); value.code = code; return value; }
function initialize() {
  configured = false;
  if (!config.cloudEnv || typeof config.cloudEnv !== 'string' || !config.cloudEnv.trim()) throw error('SETUP_REQUIRED', '小程序尚未配置云环境，请联系创建者完成配置。');
  if (!config.functionName || typeof config.functionName !== 'string' || !config.functionName.trim()) throw error('SETUP_REQUIRED', '小程序尚未配置共享服务，请联系创建者完成配置。');
  if (typeof wx === 'undefined' || !wx.cloud || typeof wx.cloud.init !== 'function' || typeof wx.cloud.callFunction !== 'function') throw error('SETUP_REQUIRED', '当前微信版本不支持云开发，请更新微信后重试。');
  environment = config.cloudEnv.trim();
  functionName = config.functionName.trim();
  try { wx.cloud.init({ env: environment, traceUser: true }); }
  catch (_) { throw error('SETUP_REQUIRED', '暂时无法初始化云环境，请重新打开小程序后重试。'); }
  configured = true;
}
async function call(data) {
  if (!configured) throw error('SETUP_REQUIRED', '小程序尚未完成云环境配置。');
  let response;
  // Pin this private space even if another module changes the SDK default env.
  // Identity is attached by WeChat; never send a selectable member or OpenID.
  try { response = await wx.cloud.callFunction({ name: functionName, config: { env: environment }, data: {...data,...(data.action==='command'?{scheduleProtocol:2}:{}),...(data.action==='command' && ['time.propose','time.confirm'].includes(data.command?.type)?{contentProtocol:1}:{})} }); }
  catch (_) { throw error('NETWORK', '暂时无法连接。此次操作没有得到保存确认，请刷新后再检查。'); }
  const result = response && response.result;
  if (!result || typeof result.ok !== 'boolean') throw error('PROTOCOL', '服务返回的数据无法识别，请联系创建者检查云函数部署。');
  if (!result.ok) throw error(result.error && result.error.code || 'SERVER', result.error && result.error.message || '操作未完成，请稍后重试。');
  const value = result.data;
  if (!value || !['A', 'B'].includes(value.actor) || !value.model || value.model.schemaVersion !== 2 || !Number.isSafeInteger(value.model.revision) || !['wishes', 'rounds', 'personal', 'memories'].every(key => Array.isArray(value.model[key])) || !value.model.workdays || typeof value.model.workdays !== 'object') throw error('PROTOCOL', '服务返回的空间数据不完整，请刷新或联系创建者。');
  return value;
}
module.exports = { initialize, call, error, isConfigured: () => configured };
