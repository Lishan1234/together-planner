# 共享服务

云函数仅通过已登录 SDK 的 `callFunction` 调用。不要启用 HTTP 访问或将网页传入的 UID / actor / OPENID 用作身份。网页身份从 `app.auth().getUserInfo()` 的运行时 UID 取得；小程序身份从 SDK 运行时 OPENID 与 APPID 取得，并与 `WECHAT_APP_ID` 核对。

服务端环境变量：

- `CLOUDBASE_ENV_ID`：同一个 CloudBase 环境。
- `PLANNER_SPACE_ID`：管理员手动初始化的固定空间 ID。
- `WECHAT_APP_ID`：已注册小程序的 AppID。

`planner_spaces` 必须为 **ADMINONLY**；网页和小程序均不能直接读写集合。函数在事务中先检查固定双人成员，再读写同一空间文档。不要向客户端暴露成员 UID、微信 OpenID、绑定码哈希或请求账本。

从 `1.4.0_fitness_location` 起，返回模型中的 `workoutEntries` 和 `workoutDays` 仅包含可信登录成员本人的训练及日地点，包括重量、次数和地点；首次读取、命令回执、请求重放及绑定返回共用同一过滤边界。动作库和饮食仍按原规则共享。仅过滤响应副本，数据库事务始终读写完整的双人模型。

地点按本人和日期存入可选 `workoutDays`，通过 `workout.day.set` 一次设置或清空，并原子同步本人当天所有训练的兼容 `location` 快照。地点为单行文字（去除首尾空白后最多 80 字）。新增或修改动作继承目标日期地点，不能单条覆盖已设的日地点。旧记录无需迁移，无日地点元数据时仍兼容旧客户端。发布本版应先更新此函数，再发布网页；不要重新初始化空间。

已对 npm 官方发布包源码核对：`@cloudbase/manager-node` 5.10.0 使用 CommonJS 构造器、`commonService().call({Action,Param})` 并直接返回云 API Response 内容；`@cloudbase/node-sdk` 3.18.1 的精确数据库依赖为 1.4.3，事务 `doc.get()` 返回单对象或 null，`doc.set()` 接收文档对象，`runTransaction()` 返回回调值。适配层同时检查 SDK 返回的错误码与写入计数，未得到更新或插入确认时不会向客户端报告保存成功。此核对不代表已连接或验证真实云资源。

管理员只运行一次 `scripts/setup-space.cjs`。需在本机环境变量提供上述三个配置、`MEMBER_A_UID`、`MEMBER_B_UID` 和管理凭据 `TENCENTCLOUD_SECRETID` / `TENCENTCLOUD_SECRETKEY`（临时凭据可加 `TENCENTCLOUD_SESSIONTOKEN`）。两个 UID 从已创建的普通账号中取得。脚本先创建专用集合、设置并确认 ADMINONLY，再在事务中创建空空间。已有空间始终拒绝覆写。失败后若留下空集合，先在控制台核查其 ADMINONLY 权限，再显式加 `--use-existing-private-collection` 恢复；该选项仍拒绝覆写空间。

网页成员各自生成 10 分钟有效的随机绑定码，在自己的微信小程序中粘贴。数据库仅存 SHA-256 哈希，认领与消费发生在同一事务中。绑定后不允许用码改绑到另一个成员；遗失设备或解绑需要管理员审查处理。

业务提交包含 `expectedRevision` 和唯一 `command.id`。最近 128 个成功请求用于幂等返回；命中同一编号但内容、成员或起始版本不同会拒绝。账本之外的旧请求仍须匹配当前 revision，所以不会因账本清理而再次执行。网络重试请原样重发；`CONFLICT` 应先刷新，让用户检查后重新提交。

官方依据：[服务端事务](https://docs.cloudbase.net/database/transaction)、[运行时身份源码](https://github.com/TencentCloudBase/node-sdk/blob/master/src/auth/index.ts)、[创建集合](https://github.com/TencentCloudBase/node-sdk/blob/master/docs/database/database.md#createcollection)、[管理端 ACL](https://docs.cloudbase.net/en/api-reference/manager/node/rule)。
