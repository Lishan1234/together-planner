# 双端共享契约

正式版使用微信云开发 / CloudBase 的同一个环境与服务端云函数。网页保留普通账号登录，小程序使用可信微信身份。首次用一次性绑定码把两种身份绑定到同一成员；始终最多两名成员。没有部署凭据时仅准备源码，不冒充已上线。

## 共享模型

```js
{
  schemaVersion: 2, revision: 0,
  wishes: [{id,title,note,duration,owner,createdAt,deletedAt:null}],
  rounds: [{id,wishId,weekStart,wishSnapshot:{title,note,duration},intent:{A:null,B:null},proposal:null,confirmed:null,withdrawn:false,createdAt}],
  personal: [{id,title,owner,date,start,end,createdAt}],
  workdays: {},
  memories: [{id,title,date,start,participants,note,author,createdAt}],
  requirements: [{id,content,author,createdAt}], // 可选；旧空间缺省时按空列表展示
  foods: [{id,name,unit,baseAmount,servingAmount,carbs,protein,fat,note,owner,createdAt,updatedAt,updatedBy,deletedAt}], // 可选
  dietGoals: [{id,owner,name,calories,carbs,protein,fat,createdAt,updatedAt,deletedAt}], // 可选
  dietDayGoals: [{id,owner,date,goalId,goalSnapshot:{name,calories,carbs,protein,fat},updatedAt}], // 可选
  dietEntries: [{id,owner,date,foodId,quantity,foodSnapshot,note,createdAt,updatedAt,deletedAt}], // 可选；旧空间缺省时按空列表展示
  exercises: [{id,name,note,owner,createdAt,updatedAt,updatedBy,deletedAt}], // 可选；共享动作库
  workoutEntries: [{id,owner,date,exerciseId,exerciseSnapshot:{name,note},sets:[{weight,reps}],location,note,createdAt,updatedAt,deletedAt}], // 可选；本人训练记录，各组独立，location 为可选兼容快照
  weightEntries: [{id,owner,date,kg,createdAt,updatedAt,deletedAt}], // 可选；本人按自然日唯一，双方可看
  todos: [{id,owner,title,note,weight,completed,completedAt,createdAt,updatedAt,deletedAt}], // 可选；仅本人可见可写；weight 缺省按 1 处理
  todoSlots: {A:[null,null,null,null],B:[null,null,null,null]}, // 可选；每项 ref={todoId,selectedAt} 或 null，响应仅本人
  todoFocus: {A:null,B:null}, // 可选；单任务焦点兼容字段
  workoutDays: [{id,owner,date,location,createdAt,updatedAt}], // 可选；每人每天一个健身地点，仅本人可见
  workoutTemplates: [{id,owner,name,exerciseIds,targets:[{sets,reps,repsBySet}|null],createdAt,updatedAt,deletedAt}], // 可选。仅本人可见，targets 可省略，与 exerciseIds 同序
  workoutPlans: [{id,owner,date,templateId,templateName,items:[{id,exerciseId,exerciseSnapshot:{name,note},target:{sets,reps,repsBySet},entryId}],createdAt,updatedAt}] // 可选。每人每天一个训练计划，target 和 repsBySet 可省略，entryId 在记录后设置
}
```

时间提议与正式时间均为 `{id,date,start,end,votes:{A:boolean,B:boolean}}`。时间提议的 ID 随修改改变，确认必须携带相同 proposalId。成员身份只从服务端认证上下文取得，客户端传入的 actor 不被采用。

愿望与每周安排轮次分离。同一愿望可在不同周建立独立轮次，重复活动保留旧记录。显示周、页签、拖拽选择属于设备本地偏好，不写入共享模型。默认周一至五为工作日，workdays 只存显式覆盖；灰底不进入冲突判断。

`deletedAt` 与 `wishSnapshot` 均为兼容旧版 schemaVersion 2 的可选字段。`deletedAt` 缺省或为 null 表示正常，时间戳表示从长期清单移除；已有每周讨论及时间安排继续保留并可正常回应、排期。删除与恢复只有创建人可操作且可重复执行；已删除愿望须恢复后才能编辑或创建、重开周安排。

每个新周轮次保存当时的 `wishSnapshot`。编辑长期愿望前，为缺少快照的旧轮次保存原内容，不改写已有轮次的意愿、时间及活动含义。重开 withdrawn 轮次会重新采用最新愿望内容并重置双方回应；已有 active 轮次不随长期愿望更新。

## 云函数调用

网页通过 CloudBase SDK `callFunction`，小程序通过 `wx.cloud.callFunction` 调用名为 `planner` 的同一个函数。

请求：

```js
{action:'bootstrap'}
{action:'command',expectedRevision:0,command:{id:'unique-request-id',type:'wish.create',payload:{title,note,duration}}}
{action:'createBinding'} // 已绑定的网页成员创建短期、一次性小程序绑定码
{action:'claimBinding',code:'...'} // 小程序用可信微信上下文认领
```

成功：`{ok:true,data:{actor:'A',model}}`。绑定码成功为 `{ok:true,data:{code,expiresAt}}`。失败为 `{ok:false,error:{code,message}}`。客户端遇到 `CONFLICT` 刷新数据并让用户重试，不盲目覆盖。未绑定小程序返回 `BINDING_REQUIRED`。无网页成员身份返回 `FORBIDDEN`。未经验证的请求返回 `UNAUTHENTICATED`。

## 业务命令

| type | payload |
| --- | --- |
| exercise.create | name, note（选填）；共享动作，可信创建人和时间 |
| exercise.update | exerciseId, name, note（选填）；双方可维护 |
| exercise.delete | exerciseId；软删除，保留训练历史 |
| workout.day.set | date, location（单行 0–80 字）；仅本人，统一设置或清空当天地点 |
| workout.template.create | name, exerciseIds（1–30 个有序动作 ID）, targets（选填，仅本人） |
| workout.template.update | templateId, name, exerciseIds, targets（选填，仅本人） |
| workout.template.delete | templateId；仅本人，软删除 |
| workout.plan.select | date, templateId；复制本人模板至当天计划 |
| workout.plan.move | date, itemId, toIndex（排序后的下标，从 0 开始）。兼容仅传 direction（-1 上移，1 下移） |
| workout.plan.replace | date, itemId, exerciseId；替换待记录的动作 |
| workout.create | date, exerciseId, sets（1–100 项数组，每项为 {weight（kg）,reps（次数）}）, note（选填）, planItemId（选填）；继承当天地点，旧客户端 location 兼容规则见下文 |
| workout.update | entryId 及完整训练字段；仅本人，继承目标日期的地点；无当天地点元数据时省略 location 保留原值 |
| workout.delete | entryId；仅本人，软删除 |
| requirement.create | content（1–2000 字，允许换行；author、createdAt 由服务端填写） |
| diet.goal.create | name, calories, carbs, protein, fat（仅本人；目标热量可独立于宏量维护） |
| diet.goal.update | goalId 及完整目标字段（仅本人） |
| diet.goal.delete | goalId（仅本人；不清除历史日目标） |
| diet.goal.select | date, goalId（本人预设；null 清除本人当天选择；服务端保存目标快照） |
| food.create | name, unit, baseAmount, servingAmount, carbs, protein, fat, note（选填）；共享食材，可信 owner/updatedBy/时间 |
| food.update | foodId 及完整食材字段（两名成员都可维护） |
| food.delete | foodId（软删除；保留已有饮食引用） |
| diet.create | date, foodId, quantity（份数）, note（选填）；owner、foodSnapshot、createdAt、updatedAt 由服务端填写 |
| diet.update | entryId 及完整的饮食字段（仅本人） |
| diet.delete | entryId（仅本人，软删除） |
| wish.create | title, note, duration |
| wish.update | wishId, title, note, duration |
| wish.delete | wishId |
| wish.restore | wishId |
| round.promote | wishId, weekStart |
| round.respond | roundId, value: yes/talk/no |
| round.return | roundId |
| time.propose | roundId, date, start, end |
| time.confirm | roundId, proposalId |
| time.withdraw | roundId, proposalId |
| personal.create | title, date, start, end |
| personal.move | id, date, start, end |
| workday.set | date, isWorkday: boolean |
| memory.create | title, date, start, participants: A/B/both, note |

服务端在同一空间的数据库事务内读取、校验并更新共享模型；最终确认时再次检查冲突。成员仅能修改自己的意愿、确认票及个人日程。本人提出的时间只计本人一票。已确认安排在改期双方同意前继续有效。保存记事不自动改变日程。日期/时间与文本均在服务端验证，记事不能晚于真实当前时间（Asia/Shanghai）。

饮食记录双方可读，仅本人可创建、修改或删除；共享食材库两名成员均可维护。食材 name 1–80 字、unit 1–12 字、note 最多 500 字，文字去除首尾空白。baseAmount、servingAmount、quantity 必须为有限数且大于 0、不超过 100000；基准 carbs/protein/fat 非负、不超过 100000 且最多 3 位小数。每份营养为基准营养 × servingAmount / baseAmount；当天记录再乘以 quantity；热量按 4 × 碳水 + 4 × 蛋白质 + 9 × 脂肪计算。先累计未舍入值再显示到 0.1，避免逐条舍入累积误差。界面不按餐次分组，也无需手工填写本条热量。

目标预设仅本人可维护，名称 1–80 字，热量为有限正数且不超过 100000，三大营养素为 0–100000 且最多 3 位小数。每天选择只允许本人的未删除预设，日期支持过去、今天及未来的有效日期（1900–2199），同一人同一天只有一份选择；服务端复制可信快照。修改／删除预设不回写日目标。可重新应用当前预设最新数值，或传 null 清除当天选择。

饮食日期支持提前安排明天及以后日期，按所选日期独立保存目标和食量，不并入今天；仅接受 1900–2199 的真实有效日期。创建／修改时，服务端从真实食材生成 foodSnapshot，不接受客户端伪造营养或归属。展示计算优先用当前食材（包括软删食材），找不到时才回退可信快照，因此修改食材会同步重算历史引用；移除食材禁止新的选择，但旧引用仍可调整数量或删除，历史记录不消失。旧版直接总热量记录仍兼容读取（缺少宏量须明确标示），不展示或要求其旧餐次。软删饮食记录在汇总中排除。旧客户端其他命令保留新字段，不需要重建空间，不产生饮食动态通知。

## 模块边界

健身动作库与训练记录为兼容 schema 2 的可选数组，不需要重新初始化数据库。动作名称 1–80 字、备注最多 500 字，文字去除首尾空白。每次动作训练的 sets 为 1–100 项数组，每组单独填写重量和次数：重量为 0–10000 kg 的有限数字，最多三位小数，0 表示自重；次数为 1–1000 的整数。训练日期为 1900–2199 的真实有效日期，不得晚于服务器上海当天；不提前保存尚未完成的训练。兼容读取早期试用的数字 sets + weight + reps 字段，新的创建与修改统一保存逐组数组。

`1.4.0_fitness_location` 按每人每天一个地点管理健身地点，用于区分器械标准。可选 `workoutDays` 集合的 ID 为 `workoutday:${actor}:${date}`，同一可信成员、日期只能有一项；地点为单行文字，去除首尾空白后允许 0–80 字，拒绝 null、非文字、控制字符和换行。`workout.day.set` 只接受今天或以前的有效日期，可信归属与时间由服务端填写，更新保留原 createdAt。命令在一次事务和一次 revision 增加中同步本人当天所有训练记录的 location 快照与 updatedAt（包括软删除记录），保留 sets、note、id、createdAt、另一人及其他日期的数据。空字符串或纯空格清空当天所有地点快照。

创建、编辑训练时，若目标日已有 workoutDays 元数据，则自动继承当天地点；旧客户端显式传入不同 location 会返回 VALIDATION，须先统一修改当天地点，不能单条覆盖。若当天尚无元数据，保留旧版逐条地点兼容行为：编辑省略 location 时保留原值，显式空字符串清空；新增省略 location 时，仅在本人当天有效训练的地点唯一一致时推导该地点，混合地点或没有参考时不擅自选择。旧记录缺少 workoutDays、location 仍合法且无需迁移；未主动按天设置的旧混合地点不会自动改写。新版界面在日期上设置地点，训练表单不再逐动作填写。不增加地点库、定位或地理信息采集。

动作库两名成员可共同维护；每人的训练记录、动作历史与健身地点仅本人可见，仅本人可创建、修改或删除。服务端在每次返回模型时按可信成员过滤 `workoutEntries`、`workoutDays`，包括首次读取、命令成功与请求重放；共享动作定义不包含另一人的训练重量、次数或地点，饮食规则不变。每条训练存当时动作的可信名称与备注快照；重命名和移除动作不改写历史。移除后禁止新记录选择该动作；既有记录仍可保持原动作修改重量、组数、次数或删除，即使动作引用缺失也使用已有快照。换动作时重新复制可信快照。客户端不传可信归属或时间；ID 为 `exercise:${command.id}` 和 `workout:${command.id}`。

网页显示本人的每日训练和完整动作历史；同一次训练的每组重量和次数均可不同，可逐组增删。新记录按本人、动作、地点与日期（不晚于所选训练日）取最近记录的全部组数值作为参考，未标记地点与已标记地点分别比较。训练量为各组负重 × 次数之和，0 kg 自重训练不计负重训练量；最高重量仅表示已记录的单组最大重量，不推算极限力量。删除记录在汇总和上次成绩中排除。新命令沿用事务、版本冲突与请求去重保护，不产生对方动态；旧客户端其他命令保留健身字段。

训练模板名称为 1–80 字的单行文字，可重复安排同一动作。网页可在「每日训练」为今天选择模板，服务端按本人及日期保存计划，记录模板名称和动作快照。模板编辑、删除只影响之后的选择。今天的计划可调整动作顺序、替换待记录的动作。已经从动作库移除的计划动作，可替换成可用动作后记录。重复选择同一模板保留调整后的计划，开始记录计划动作后不能更换整套模板。

`targets` 为与 `exerciseIds` 等长的可选数组。目标 `sets` 为 1 至 100 的整数。可用等长的 `repsBySet` 数组逐组填写 1 至 1000 的整数，`reps` 同时传第一组的次数供旧客户端读取。每组次数一致时仅保存 `sets` 和 `reps`，读取时按组重复该次数。单个动作传 `null` 表示无目标，更新时传全 `null` 清除全部目标。旧客户端省略 `targets` 时，按动作 ID 及出现顺序保留已有目标。如果旧客户端提交的组数和首组次数与原目标一致，也保留原有逐组次数。

选择模板后，目标按动作复制到当天计划。调整位置、替换动作会保留这项目标。录入训练时，会带入各组目标次数，实际组数、重量和次数按完成情况填写。

带 `planItemId` 的 `workout.create` 在同一事务中保存普通训练记录，并为该计划动作关联记录。动作、日期及归属须匹配，每个计划动作最多关联一条有效记录。删除这条记录或更改其动作、日期时解除关联，计划动作重新成为待记录。服务端按可信成员过滤 `workoutTemplates` 和 `workoutPlans`，覆盖初次读取、命令成功、请求重放与微信绑定。既有空间无需迁移。

- `packages/domain/index.cjs`：无云 SDK 的纯业务逻辑，导出 `createEmptyModel()`, `applyCommand(model,actor,command,options)`, `migrateLegacy(legacy,options)`；options 为 `{now: Date|string}`；返回新模型并增加 revision，不修改输入；业务错误带 `.code`。
- `cloudfunctions/planner/`：可信身份、成员映射、数据库事务、一次性绑定码、幂等请求。打包脚本把 domain 复制为 `lib/domain.cjs`。
- `apps/web/`：保留现有工作台的 HTML/CSS；读取云数据，发送业务命令。
- `apps/miniprogram/`：微信原生界面，手机按天排期；完整愿望/每周回应/时间确认/工作日/记事本。
- `scripts/build.mjs`：构建网页和云函数包；不上传、不自动配置外部账号。

生产初始化由操作者在服务端配置两个 CloudBase UID；数据库集合默认拒绝客户端直接读写，所有业务通过云函数成员校验。禁止先到先得地把第一个访问者设成管理员。示例数据只可通过显式导入加入，不随连接失败自动回退或写入。

## 需求池（1.0.1）

产品需求独立于愿望和排期，双人共享、跨周保留；只收集内容、提交人和服务器时间。`requirements` 为兼容 schema 2 的可选数组，首次新增时创建，无需重新初始化数据库。需求不生成对方动态；以创建时间倒序显示，时间按 Asia/Shanghai 展示。沿用相同的事务、版本冲突和请求幂等保护，未知保存结果需核对原请求。

## 1.5.0 日程、体重与 Todo

个人日程命令继续生成完整审计；服务端响应副本屏蔽对方 personal.* 日志，两端对方动态仅列出 schedule.* 与 round.promote，共同愿望历史保持可读。已经 confirmed 且无 proposal 的共同轮次修改时间直接更新 confirmed（双方 votes 均为 true），追加原时间到 timeHistory，生成一条 schedule.adjust；有待确认 proposal 的轮次继续保持单方提议。双方冲突、所属周、可信成员与版本校验仍执行。

weight.save {date,kg} 按服务端 actor+date 覆盖当天数值或恢复软删除，date 只能是上海今天或更早，kg 为正数且不超过 1000、最多两位小数；weight.delete {entryId} 仅本人软删。日期编辑固定原日期。7 天移动平均为 [当天−6 天,当天] 内已有每日值的算术平均，缺失与删除不计入，图表每点保留样本数。

todo.create {title,note,weight?}、todo.update {todoId,title,note,weight?}、todo.delete {todoId}、todo.setCompleted {todoId,completed} 全部按可信 actor 验证归属，todos 在所有服务端响应中仅保留本人记录，持久层保留另一人的数据。权重为 1–100 安全整数，创建缺省写 1，更新不带 weight 时保留原字段以兼容旧客户端；旧记录缺省按 1 抽取。

todo.slot.set {slot:0..3,todoId:string|null} 持久化四格当前任务，拒绝他人、完成或删除的事项；同任务设置到别格时移动去重。todoSlots 可选且服务端只返回本人，缺省从 legacy todoFocus 派生第一格；完成或删除清除匹配格，清格不完成任务。随机候选仅本人未完成、未删除且未被另三格占用的事项，按 weight/候选权重和独立抽样，允许连续重复；抽取延迟 2 秒，再保存目标格成功后展示。冲突、未知回执及恢复沿用既有事务协议。

桌面浮窗使用 index.html?view=todo-widget 复用认证与命令。网页按钮显式调用 togethertodo://open?url=<public same-origin widget URL>，不附带 token、actor、URL fragment 或其他输入查询；原生程序仅接受配置同源 HTTP(S) 页面。应用启动及重复打开只注册菜单栏，合法按钮 URL 请求或菜单显示才打开窗口。折叠时隐藏 WKWebView 和整个展开容器，胶囊不含任何任务标题、备注或数量。
