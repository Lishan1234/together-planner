#!/usr/bin/env node
'use strict';

// Run manually with service credentials. This script is never included in a
// browser, a mini program, or an automatically executed deployment hook.
const COLLECTION = 'planner_spaces';
const { documentData, confirmWrite } = require('../cloudfunctions/planner/runtime.cjs');

function validateConfig(config) {
  if (!config || typeof config.envId !== 'string' || !config.envId.trim()) throw new Error('缺少 CLOUDBASE_ENV_ID。');
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(config.spaceId || '')) throw new Error('PLANNER_SPACE_ID 格式不正确。');
  if (!/^wx[a-zA-Z0-9]{16}$/.test(config.wechatAppId || '')) throw new Error('WECHAT_APP_ID 格式不正确。');
  if (typeof config.uidA !== 'string' || !config.uidA.trim() || typeof config.uidB !== 'string' || !config.uidB.trim() || config.uidA === config.uidB) throw new Error('请配置两个不同的正式账号 UID：MEMBER_A_UID 与 MEMBER_B_UID。');
  if (config.uidA.length > 256 || config.uidB.length > 256) throw new Error('成员 UID 格式不正确。');
}

async function setupSpace({ db, management, createEmptyModel, config, now = new Date(), useExistingPrivateCollection = false }) {
  validateConfig(config);
  const parameter = { EnvId: config.envId, CollectionName: COLLECTION };
  if (useExistingPrivateCollection) {
    // Recovery is opt-in and only permitted for a collection already closed to
    // all client identities. Never weaken or silently repurpose another table.
    const acl = await management.call({ Action: 'DescribeDatabaseACL', Param: parameter });
    if (!acl || acl.AclTag !== 'ADMINONLY') throw new Error('现有集合必须先在控制台设为仅管理员可读写（ADMINONLY）。');
  } else {
    const created = await db.createCollection(COLLECTION);
    if (created && created.code) throw new Error('创建专用集合失败；若集合已存在，请先检查，不会覆盖。');
    await management.call({ Action: 'ModifyDatabaseACL', Param: { ...parameter, AclTag: 'ADMINONLY' } });
  }
  const acl = await management.call({ Action: 'DescribeDatabaseACL', Param: parameter });
  if (!acl || acl.AclTag !== 'ADMINONLY') throw new Error('未能确认集合为 ADMINONLY，已停止，不写入成员或业务数据。');
  const timestamp = new Date(now).toISOString();
  await db.runTransaction(async transaction => {
    const ref = transaction.collection(COLLECTION).doc(config.spaceId);
    const existing = documentData(await ref.get());
    if (existing) throw new Error('双人空间已存在，初始化已停止，不会覆盖。');
    confirmWrite(await ref.set({
      schemaVersion: 1,
      wechatAppId: config.wechatAppId,
      model: createEmptyModel(),
      members: { A: { cloudbaseUid: config.uidA, wechatOpenId: null }, B: { cloudbaseUid: config.uidB, wechatOpenId: null } },
      bindings: { A: null, B: null },
      requests: [],
      createdAt: timestamp,
      updatedAt: timestamp
    }));
  });
  return { collection: COLLECTION, spaceId: config.spaceId };
}

async function main() {
  const config = {
    envId: process.env.CLOUDBASE_ENV_ID,
    spaceId: process.env.PLANNER_SPACE_ID,
    wechatAppId: process.env.WECHAT_APP_ID,
    uidA: process.env.MEMBER_A_UID,
    uidB: process.env.MEMBER_B_UID
  };
  validateConfig(config);
  if (!process.env.TENCENTCLOUD_SECRETID || !process.env.TENCENTCLOUD_SECRETKEY) throw new Error('请在本机环境变量中提供腾讯云管理凭据，不要写入源码或聊天。');
  const cloudbase = require('@cloudbase/node-sdk');
  const managerModule = require('@cloudbase/manager-node');
  const CloudBase = managerModule.default || managerModule;
  const { createEmptyModel } = require('../packages/domain/index.cjs');
  const credentials = {
    secretId: process.env.TENCENTCLOUD_SECRETID,
    secretKey: process.env.TENCENTCLOUD_SECRETKEY,
  };
  const token = process.env.TENCENTCLOUD_SESSIONTOKEN;
  const app = cloudbase.init({ env: config.envId, ...credentials, ...(token ? { sessionToken: token } : {}) });
  const manager = new CloudBase({ envId: config.envId, ...credentials, ...(token ? { token } : {}) });
  await setupSpace({
    db: app.database(), management: typeof manager.commonService === 'function' ? manager.commonService() : manager.commonService, createEmptyModel, config,
    useExistingPrivateCollection: process.argv.includes('--use-existing-private-collection')
  });
  process.stdout.write('双人空间已初始化，集合已限制为仅管理员可读写。\n');
}

if (require.main === module) main().catch(() => {
  // SDK errors may contain request details. Do not print raw errors or env vars.
  process.stderr.write('初始化未完成。请检查必填配置、管理权限及空间是否已存在；未覆盖现有空间。详细排查请在云控制台进行。\n');
  process.exitCode = 1;
});

module.exports = { setupSpace, validateConfig, COLLECTION };
