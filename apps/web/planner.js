
(() => {
  const root = document.getElementById('together-weekend');
  if(window.location.protocol==='file:'){
    root.querySelector('#tw-login-form').hidden=true;
    root.querySelector('[data-action="retry-connection"]').hidden=true;
    root.querySelector('#tw-login-message').textContent='请从本地预览打开网页，演示空间会自动进入。';
    root.querySelector('#tw-file-preview').hidden=false;
    return;
  }
  const query = new URLSearchParams(window.location.search);
  const todoWidget = query.get('view')==='todo-widget';
  const requestedPage = query.get('page');
  const initialPage = todoWidget?'todos':['todos','weekly-report','materials'].includes(requestedPage)?requestedPage:'planner';
  const initialTodoEvents = initialPage==='todos' && query.get('view')==='todo-events';
  document.body.classList.toggle('tw-todo-widget',todoWidget);
  const desktopPageURL=new URL(window.location.pathname,window.location.origin);desktopPageURL.searchParams.set('view','todo-widget');
  const desktopScheme=['127.0.0.1','localhost','[::1]'].includes(desktopPageURL.hostname)?'togethertodo-demo':'togethertodo';
  const desktopHref=desktopScheme+'://open?url='+encodeURIComponent(desktopPageURL.href);
  const names = { A: '我', B: '另一半' };
  const labels = { yes: '想一起做', talk: '待定', no: '这次不想', pending: '未回应' };
  const clone = value => JSON.parse(JSON.stringify(value));
  let model = null;
  let state = {actor:'A',tab:'weekend',weekStart:PlannerView.weekOf(PlannerView.shanghaiToday()),wishes:[],personal:[],workdays:{},memories:[],revision:0};
  let client = null;
  let busy = false;
  let refreshTimer = null;
  let sessionEpoch = 0;
  let editor = null;
  let message = '';
  let picked = null;
  let focusedEvent = null;
  let dragKey = null;
  let dragOffset = 0;
  let lastDrop = null;
  let pointerDrag = null;
  let calendarSelection = null;
  let calendarResize = null;
  let cancelledPointer = null;
  let suppressedClick = null;
  let libraryFocus = null;
  let memoryEditor = false;
  let requirementDraft = '';
  let activePage = initialPage;
  let weeklyReportWeek = null;
  let stopWeeklyLayout = null;
  let materialWishStatus = 'waiting';
  let dietDate = PlannerView.shanghaiToday();
  let dietOwner = null;
  let dietView = 'daily';
  let foodSearch = '';
  let fitnessDate = PlannerView.shanghaiToday();
  let fitnessView = 'daily';
  let fitnessExerciseId = '';
  let fitnessLocationFilter = '';
  let exerciseSearch = '';
  let workoutDrag = null;
  let selectedTodoId = null;
  let activeTodoSlot = 0;
  let todoSlotDrag = null;
  let pendingTodoSlotAddition = null;
  let showTodoEvents = initialTodoEvents;
  let todoEventWeek = null;
  const openTodoEventIds = new Set();
  let todoReportView = 'lanes';
  let todoReportDate = null;
  let todoBreakDraft = null;
  let todoBreakDrag = null;
  let pendingTodoFollowUp = null;
  let compactTodoFollowUp = null;
  const meetingFollowUpLimit = 20;
  let reflectionDraft = '';
  let reflectionComposing = false;
  let todoDrawing = false;
  let todoDrawTimer = null;
  const currentRelease = '1.5.4_event_tags';
  let waitingOpen = false;
  let calendarRange = {start:540,end:1260};
  const $ = selector => root.querySelector(selector);
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const other = () => state.actor === 'A' ? 'B' : 'A';
  let today = PlannerView.shanghaiToday();
  const minutes = time => { const [h,m] = time.split(':').map(Number); return h*60+m; };
  const timeString = value => `${String(Math.floor(value/60)).padStart(2,'0')}:${String(value%60).padStart(2,'0')}`;
  const agreed = wish => wish.intent.A === 'yes' && wish.intent.B === 'yes';
  function validDate(value){
    if(typeof value!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value<'1900-01-01' || value>'2100-12-31')return false;
    const parsed=new Date(value+'T12:00:00Z');
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0,10)===value;
  }
  function addDays(date,count){const value=new Date(date+'T12:00:00Z');value.setUTCDate(value.getUTCDate()+count);return value.toISOString().slice(0,10);}
  function weekOf(date){const day=new Date(date+'T12:00:00Z').getUTCDay();return addDays(date,-((day+6)%7));}
  const weekDates=()=>Array.from({length:7},(_,index)=>addDays(state.weekStart,index));
  const inWindow=date=>date>=state.weekStart && date<=addDays(state.weekStart,6);
  const weekdays=['周日','周一','周二','周三','周四','周五','周六'];
  const weekday=date=>weekdays[new Date(date+'T12:00:00Z').getUTCDay()];
  const isWorkday=date=>Object.hasOwn(state.workdays,date)?state.workdays[date]:![0,6].includes(new Date(date+'T12:00:00Z').getUTCDay());
  const inSelectedWeek=wish=>Boolean(wish.inWeek && (wish.proposal?inWindow(wish.proposal.date):wish.confirmed?inWindow(wish.confirmed.date):wish.planningWeek===state.weekStart));
  const wishWeek=wish=>wish.proposal?weekOf(wish.proposal.date):wish.confirmed?weekOf(wish.confirmed.date):wish.planningWeek;
  const formatDate = date => `${weekday(date)} ${date.slice(5).replace('-','.')}`;
  const formatTime = slot => `${formatDate(slot.date)} · ${slot.start}–${slot.end}`;
  function taskBucket(wish){
    if(!wish.inWeek || (!wish.proposal && !wish.confirmed))return 'library';
    if(!inSelectedWeek(wish))return 'outside';
    if(wish.proposal)return wish.proposal.votes[state.actor]?'waiting':'mine';
    if(wish.confirmed)return 'scheduled';
    if(Object.values(wish.intent).includes('no'))return 'deferred';
    if(wish.intent[state.actor]===null)return 'mine';
    if(wish.intent[other()]===null)return 'waiting';
    if(agreed(wish))return 'ready';
    return 'undecided';
  }
  function taskGroups(){
    const groups={library:[],outside:[],mine:[],ready:[],waiting:[],undecided:[],scheduled:[],deferred:[]};
    state.wishes.forEach(wish=>groups[taskBucket(wish)].push(wish));
    return groups;
  }
  const status = wish => {
    if(!wish.inWeek)return {text:Object.values(wish.intent).includes('talk')?'待定 · 留在愿望清单':'想做 · 尚未提到所选周',tone:''};
    if(!inSelectedWeek(wish))return {text:`${wishWeek(wish)} 所在周 · ${wish.proposal?'待确认时间':wish.confirmed?'已安排':'已提出'}`,tone:''};
    if (wish.proposal) return {text: wish.confirmed?`新时间待${wish.proposal.votes[state.actor]?'对方':'你'}确认`:`待${wish.proposal.votes[state.actor]?'对方':'你'}确认时间`,tone:'attention'};
    if (wish.confirmed) return {text:'已确认安排',tone:'positive'};
    if (Object.values(wish.intent).includes('no')) return {text:'这一周先放下',tone:''};
    if(wish.intent[state.actor]===null)return {text:'等你回应意愿',tone:'attention'};
    if(wish.intent[other()]===null)return {text:'等对方回应意愿',tone:''};
    if (agreed(wish)) return {text:'已达成共识 · 待排期',tone:'positive'};
    return {text:'待定',tone:''};
  };
  function conflict(slot, owners, excludedWish = null) {
    const overlap = event => event.date === slot.date && minutes(event.start) < minutes(slot.end) && minutes(slot.start) < minutes(event.end);
    const personal = state.personal.find(event => owners.includes(event.owner) && overlap(event));
    if (personal) return `${names[personal.owner]}的“${personal.title}” ${personal.start}–${personal.end}`;
    const shared = state.wishes.find(wish => wish.id !== excludedWish && wish.confirmed && overlap(wish.confirmed));
    return shared ? `共同安排“${shared.title}” ${shared.confirmed.start}–${shared.confirmed.end}` : '';
  }
  function persist() {
    try { localStorage.setItem(`together-planner.ui.${state.actor}`,JSON.stringify({weekStart:state.weekStart,tab:state.tab})); } catch {}
  }
  function project() {
    if(model)state=PlannerView.projectModel(model,state.actor,state.weekStart,state.tab);
  }
  function applySnapshot(data,initial = false){
    if(!data || !['A','B'].includes(data.actor) || data.model?.schemaVersion!==2 || !Number.isSafeInteger(data.model.revision) || !['wishes','rounds','personal','memories'].every(key=>Array.isArray(data.model[key])) || !data.model.workdays)throw new Error('云端返回的数据格式不正确。');
    if(model && data.actor!==state.actor)throw Object.assign(new Error('账号身份已变化，请重新登录。'),{code:'UNAUTHENTICATED'});
    if(model && data.model.revision<model.revision)return false;
    const firstSnapshot=!model;
    const changed=firstSnapshot || model.revision!==data.model.revision;
    const previousSlot=activeTodoSlot,previousTodoId=selectedTodoId;
    model=clone(data.model);state.actor=data.actor;
    const slots=PlannerTodos.getSlots(model,state.actor);
    const retainedSlot=previousTodoId?slots.findIndex(ref=>ref?.todoId===previousTodoId):-1;
    activeTodoSlot=firstSnapshot?PlannerTodos.slotDisplayOrder(slots,PlannerTodos.entries(model,state.actor))[0].slot
      :retainedSlot>=0?retainedSlot:Math.min(previousSlot,slots.length-1);
    selectedTodoId=slots[activeTodoSlot]?.todoId || null;
    if(todoDrawing && (activeTodoSlot!==previousSlot || selectedTodoId!==previousTodoId))cancelTodoDraw();
    names.A=data.actor==='A'?'我':'对方';names.B=data.actor==='B'?'我':'对方';
    if(initial){
      try{const pref=JSON.parse(localStorage.getItem(`together-planner.ui.${state.actor}`));if(pref && validDate(pref.weekStart))state.weekStart=weekOf(pref.weekStart);if(pref && ['weekend','wishes','notebook'].includes(pref.tab))state.tab=pref.tab;}catch{}
    }
    project();return changed;
  }
  function connection(text){$('#tw-connection').textContent=text;}
  function gate(text){
    root.querySelector('.tw-app').hidden=true;$('#tw-login').hidden=false;$('#tw-login-message').textContent=text;
    $('#tw-release-notice').hidden=true;finishPointer();closeEditor();$('#tw-binding').hidden=true;$('#tw-binding-code').textContent='';$('#tw-binding-expiry').textContent='';
    stopWeeklyLayout?.();stopWeeklyLayout=null;
    $('#tw-content').replaceChildren();picked=null;focusedEvent=null;memoryEditor=false;requirementDraft='';activePage=initialPage;weeklyReportWeek=null;materialWishStatus='waiting';dietDate=PlannerView.shanghaiToday();dietOwner=null;dietView='daily';foodSearch='';
    fitnessDate=PlannerView.shanghaiToday();fitnessView='daily';fitnessExerciseId='';fitnessLocationFilter='';exerciseSearch='';
    cancelTodoDraw();selectedTodoId=null;activeTodoSlot=0;pendingTodoSlotAddition=null;todoReportView='lanes';todoReportDate=null;todoBreakDraft=null;pendingTodoFollowUp=null;compactTodoFollowUp=null;reflectionDraft='';reflectionComposing=false;
    showTodoEvents=initialTodoEvents;todoEventWeek=null;openTodoEventIds.clear();
    if(refreshTimer){clearInterval(refreshTimer);refreshTimer=null;}
  }
  async function refresh(force = false){
    if(!client || !model || (!force && (busy || pointerDrag || calendarSelection || calendarResize || todoSlotDrag || todoBreakDrag || workoutDrag || reflectionComposing || document.hidden)))return false;
    const epoch=sessionEpoch;
    try{
      const data=await client.bootstrap();if(epoch!==sessionEpoch || !force && (reflectionComposing || todoSlotDrag || todoBreakDrag || workoutDrag))return false;
      const changed=applySnapshot(data);
      const previousToday=today;today=PlannerView.shanghaiToday();
      if(changed || previousToday!==today){if(editor?.kind==='detail')closeEditor();picked=null;focusedEvent=null;render();}
      connection('已连接云端 · 两端共享');return true;
    }catch(error){
      if(epoch!==sessionEpoch)return false;
      if(['UNAUTHENTICATED','FORBIDDEN','IDENTITY_MISMATCH'].includes(error.code)){model=null;gate(error.message);}
      else connection('暂时未连接云端 · 请重试，勿关闭未保存的输入');
      return false;
    }
  }
  function refreshTodoRestClock(){
    const control=$('#tw-todo-clock-control');
    if(!control || !model || busy || document.hidden)return;
    const clock=PlannerTodos.restClock(model,state.actor);
    if(control.dataset.clockKey===clock.key)return;
    const focused=control.contains(document.activeElement),date=$('#tw-todo-report')?.dataset.date || clock.today;
    control.outerHTML=PlannerTodos.restClockHTML(clock,date,Boolean(todoBreakDraft));
    if(focused)$('#tw-todo-clock-control button')?.focus({preventScroll:true});
  }
  function startRefresh(){
    if(refreshTimer)clearInterval(refreshTimer);
    refreshTimer=setInterval(()=>{refreshTodoRestClock();refresh();},4000);
  }
  async function enter(data){
    applySnapshot(data,true);dietOwner=state.actor;$('#tw-login').hidden=true;root.querySelector('.tw-app').hidden=false;
    $('#tw-login-form [name="password"]').value='';message='';render();connection('已连接云端 · 两端共享');startRefresh();
  }
  async function sendCommand(type,payload,success,onSuccess){
    if(busy || !client || !model)return false;
    const epoch=sessionEpoch;busy=true;const app=root.querySelector('.tw-app');app.inert=true;$('#tw-editor').inert=true;app.setAttribute('aria-busy','true');connection('正在保存到云端…');
    try{
      const command={id:crypto.randomUUID(),type,payload};
      const actualCommand=client.pendingCommand() || command;
      const data=await client.command(command,model.revision);
      if(epoch!==sessionEpoch)return false;
      applySnapshot(data);if(onSuccess)onSuccess(data,actualCommand);project();message=success;render();persist();connection('已保存到云端');return true;
    }catch(error){
      if(epoch!==sessionEpoch)return false;
      if(['UNAUTHENTICATED','FORBIDDEN','IDENTITY_MISMATCH'].includes(error.code)){model=null;gate(error.message);return false;}
      if(error.code==='CONFLICT'){const refreshed=await refresh(true);message=refreshed?'对方刚刚更新了记录，已刷新。请核对后重新操作。':'对方刚刚更新了记录，但刷新暂未成功。连接恢复后请重新操作。';}
      else message=error.message || '保存未成功，请重试。';
      $('#tw-feedback').textContent=message;$('#tw-retry-save').hidden=!client.pendingCommand();
      if(editor){
        editorNotice(message);
        if(client.pendingCommand())$('#tw-editor-notice').insertAdjacentHTML('beforeend',' <button type="button" class="tw-button cursor-interaction" data-action="retry-save">核对上次保存</button>');
      }
      connection('此次操作尚未确认保存');return false;
    }finally{busy=false;app.inert=false;$('#tw-editor').inert=false;app.removeAttribute('aria-busy');}
  }
  async function startup(){
    const epoch=++sessionEpoch;
    try{
      client=PlannerCloud.createCloudClient(window.PLANNER_CONFIG,window.cloudbase);
      const session=await client.session();if(epoch!==sessionEpoch)return;
      if(!session){gate('请使用管理员为你开通的账号登录。');return;}
      const data=await client.bootstrap();if(epoch!==sessionEpoch)return;await enter(data);
    }catch(error){if(epoch===sessionEpoch)gate(error.message || '连接失败，请重试。');}
  }
  function responseHTML(wish, key) {
    const value = wish.intent[key];
    return `<span class="tw-response"><span class="tw-dot ${escape(value || '')}"></span>${names[key]} · ${labels[value || 'pending']}</span>`;
  }
  function wishHTML(wish, simple = false) {
    const badge = status(wish);
    const slot = wish.proposal;
    let actions = '';
    if(!wish.inWeek){
      actions=`<button type="button" class="tw-button tw-primary cursor-interaction" data-action="promote-week" data-id="${escape(wish.id)}">放入本周 · 选时间 →</button>`;
    } else if (slot) {
      actions = `<button type="button" class="tw-button tw-primary cursor-interaction" data-action="open-schedule" data-id="${escape(wish.id)}">${slot.votes[state.actor]?'查看时间提议':'去时间窗口确认'} →</button>`;
    } else if (wish.confirmed) {
      actions = `<button type="button" class="tw-button cursor-interaction" data-action="open-schedule" data-id="${escape(wish.id)}">查看时间安排 →</button>`;
    } else {
      actions=`<button type="button" class="tw-button cursor-interaction" data-action="open-week-item" data-id="${escape(wish.id)}">去对应周查看 →</button>`;
      if(Object.values(wish.intent).includes('no'))actions+=`<button type="button" class="tw-button tw-quiet cursor-interaction" data-action="return-library" data-id="${escape(wish.id)}">留待以后</button>`;
    }
    if(wish.inWeek && !inSelectedWeek(wish))actions+=wish.selectedRound?`<button type="button" class="tw-button tw-quiet cursor-interaction" data-action="open-history" data-id="${escape(wish.id)}" data-week="${escape(state.weekStart)}">查看所选周的记录 →</button>`:`<button type="button" class="tw-button cursor-interaction" data-action="promote-week" data-id="${escape(wish.id)}">放入本周 · 选时间 →</button>`;
    if(wish.history?.length>1)actions+=`<details class="tw-wish-history"><summary>查看 ${wish.history.length} 次商量记录</summary>${wish.history.map(round=>`<button type="button" class="tw-button tw-quiet cursor-interaction" data-action="open-history" data-id="${escape(wish.id)}" data-week="${escape(round.weekStart)}">${escape(round.weekStart)} 所在周 · ${escape(round.wishSnapshot?.title || wish.title)} · ${round.proposal?'待确认时间':round.confirmed?'已安排':Object.values(round.intent).includes('no')?'这次先放下':'已提出'} →</button>`).join('')}</details>`;
    if(wish.owner===state.actor)actions+=`<div class="tw-wish-manage"><button type="button" class="tw-button tw-quiet cursor-interaction" data-action="edit-wish" data-id="${escape(wish.id)}">编辑</button><button type="button" class="tw-button tw-quiet tw-danger cursor-interaction" data-action="delete-wish" data-id="${escape(wish.id)}">删除</button></div>`;
    if(simple)return `<article class="tw-card ${libraryFocus===wish.id?'is-highlighted':''}" data-wish="${escape(wish.id)}"><span class="tw-label">${names[wish.owner]}的愿望</span><h3><button type="button" class="tw-wish-title" data-action="wish-detail" data-id="${escape(wish.id)}">${escape(wish.title)}</button></h3><div class="tw-actions"><button type="button" class="tw-button tw-primary" data-action="promote-week" data-id="${escape(wish.id)}">放入本周 · 选时间 →</button>${wish.owner===state.actor?`<button type="button" class="tw-button tw-quiet" data-action="edit-wish" data-id="${escape(wish.id)}">编辑</button><button type="button" class="tw-button tw-quiet" data-action="delete-wish" data-id="${escape(wish.id)}">删除</button>`:''}</div></article>`;
    const previousVersion=wish.lastRound?.wishSnapshot;
    const versionNote=previousVersion && ['title','note','duration'].some(key=>previousVersion[key]!==wish[key])?`<p class="tw-note">日程中的“${escape(previousVersion.title)}”保留原内容；本次修改用于之后的愿望。</p>`:'';
    return `<article class="tw-card ${libraryFocus===wish.id?'is-highlighted':''}" data-wish="${escape(wish.id)}"><div class="tw-card-top"><span class="tw-label">${names[wish.owner]}的愿望 · 约 ${escape(wish.duration)} 小时</span><span class="tw-status ${badge.tone}">${badge.text}</span></div><h3>${escape(wish.title)}</h3>${wish.note?`<p class="tw-description">${escape(wish.note)}</p>`:''}${versionNote}${wish.inWeek?`<div class="tw-responses">${responseHTML(wish,'A')}${responseHTML(wish,'B')}</div>`:''}${wish.confirmed ? `<div class="tw-time-box confirmed"><div class="tw-time-caption"><span>${slot ? '原约定继续有效' : '双方已确认'}</span><span>2 / 2</span></div><span>${formatTime(wish.confirmed)}</span></div>` : ''}${slot ? `<div class="tw-time-box"><div class="tw-time-caption"><span>${wish.confirmed ? '新时间提议' : '候选时间'}</span><span>${Number(slot.votes.A)+Number(slot.votes.B)} / 2 已确认</span></div><span>${formatTime(slot)}</span></div>` : ''}<div class="tw-actions">${actions}</div></article>`;
  }
  function sourceInfo(key) {
    if(typeof key!=='string')return null;
    const separator=key.indexOf(':');if(separator<0)return null;
    const kind=key.slice(0,separator),id=key.slice(separator+1);
    if(kind==='draft'){
      const wish=model.wishes.find(w=>w.id===id && !w.deletedAt);
      return wish?{key,kind:'draft',record:wish,title:wish.title,current:null,duration:wish.duration*60}:null;
    }
    if(kind==='w'){
      const wish=state.wishes.find(w=>w.id===id);
      if(!wish || !wish.inWeek || (!wish.proposal && !wish.confirmed && !inSelectedWeek(wish)))return null;
      const current=wish.proposal || wish.confirmed;
      return {key,kind:'wish',record:wish,title:wish.proposal?.content?.title || wish.title,current,duration:current?minutes(current.end)-minutes(current.start):wish.duration*60};
    }
    if(kind==='p'){
      const personal=state.personal.find(p=>p.id===id && p.owner===state.actor);
      return personal?{key,kind:'personal',record:personal,title:personal.title,current:personal,duration:minutes(personal.end)-minutes(personal.start)}:null;
    }
    return null;
  }
  function sameTime(a,b){return a && b && ['date','start','end'].every(key=>a[key]===b[key]);}
  function slotIssue(source,slot){
    if(!source)return '这件事还不能安排时间。';
    if(!validDate(slot.date) || !inWindow(slot.date))return '请在当前查看的一周安排时间。';
    if(minutes(slot.start)<calendarRange.start || minutes(slot.end)>calendarRange.end || minutes(slot.end)>1439)return '请把整件事放在当天显示的时间范围内。';
    const hit=source.kind==='personal' ? conflict(slot,[state.actor]) : conflict(slot,['A','B'],source.record.id);
    if(source.kind==='personal'){
      const ownConflict=state.personal.find(p=>p.id!==source.record.id && p.owner===state.actor && p.date===slot.date && minutes(p.start)<minutes(slot.end) && minutes(slot.start)<minutes(p.end));
      const sharedConflict=state.wishes.find(w=>!w.proposal && w.confirmed && w.confirmed.date===slot.date && minutes(w.confirmed.start)<minutes(slot.end) && minutes(slot.start)<minutes(w.confirmed.end));
      return ownConflict?`与${names[state.actor]}的“${ownConflict.title}” ${ownConflict.start}–${ownConflict.end}冲突。`:sharedConflict?`与共同安排“${sharedConflict.title}”冲突。`:'';
    }
    return hit?`与${hit}冲突。`:'';
  }
  function placeSource(key,date,start){
    const source=sourceInfo(key);if(!source)return;
    const slot={date,start:timeString(start),end:timeString(Math.min(start+source.duration,1439))};
    if(source.kind==='draft'){newEditor(slot,null,null,{date,start,end:Math.min(start+source.duration,1439)},source.record);return;}
    if(sameTime(slot,source.current)){message='时间没有变化，保留原来的安排与确认状态。';$('#tw-feedback').textContent=message;return;}
    const issue=slotIssue(source,slot);
    if(issue){message=`没有移动：${issue}`;$('#tw-feedback').textContent=message;return;}
    state.tab='weekend';
    if(source.kind==='personal'){
      sendCommand('personal.move',{id:source.record.id,...slot},'你的个人安排已保存。',()=>{picked=null;focusedEvent=`personal:${source.record.id}`;});return;
    }
    const wish=source.record;
    const overlappingProposal=state.wishes.find(w=>w.id!==wish.id && w.proposal && w.proposal.date===slot.date && minutes(w.proposal.start)<minutes(slot.end) && minutes(slot.start)<minutes(w.proposal.end));
    const agreed=Boolean(wish.confirmed && !wish.proposal);
    sendCommand('time.propose',{roundId:wish.roundId,...slot,...(wish.proposal?.content?{content:wish.proposal.content}:{})},`${formatTime(slot)} ${agreed?'已调整，将通知'+names[other()]+'，无需再次确认。':'已提出，等待'+names[other()]+'确认。'}${overlappingProposal?`与“${overlappingProposal.title}”的候选时间重叠。`:''}`,()=>{picked=null;focusedEvent=null;closeEditor();});
  }
  function allCalendarEvents(){
    return [
      ...state.personal.map(p=>({...p,kind:'personal',eventKey:`personal:${p.id}`,sourceKey:`p:${p.id}`,subtitle:`${names[p.owner]} · 个人安排`})),
      ...state.wishes.flatMap(w=>[
        ...(w.confirmed && !w.proposal?[{...w.confirmed,id:w.id,roundId:w.roundId,title:w.title,kind:'shared',eventKey:`shared:${w.id}`,sourceKey:`w:${w.id}`,subtitle:w.proposal?'原约定 · 继续有效':'双方已确认'}]:[]),
        ...(w.proposal?[{...w.proposal,id:w.id,roundId:w.roundId,title:w.proposal.content?.title || w.title,kind:'proposal',eventKey:`proposal:${w.id}`,sourceKey:`w:${w.id}`,subtitle:`候选 · 1/2 确认 · ${w.proposal.votes[state.actor]?'等对方':'等你'}`}]:[])
      ])
    ].filter(event=>inWindow(event.date));
  }
  const assignLanes=PlannerView.calendarLanes;
  function calendarEventHTML(event){
    const range=calendarRange.end-calendarRange.start;
    const top=(minutes(event.start)-calendarRange.start)/range*100;
    const height=(minutes(event.end)-minutes(event.start))/range*100;
    const draggable=Boolean(sourceInfo(event.sourceKey));
    const sport=calendarSportForEvent(event);
    const sportLabel=sport && PlannerCalendarSports.label(sport.kind);
    const detail=`${event.title}，${formatTime(event)}，${event.subtitle}${sportLabel?`，运动：${sportLabel}`:''}`;
    return `<button type="button" class="tw-cal-event ${event.kind} ${event.kind==='personal'?'personal-'+event.owner.toLowerCase():''} ${focusedEvent===event.eventKey?'is-focused':''} cursor-interaction" data-action="event-detail" data-event-key="${escape(event.eventKey)}" ${draggable?`data-drag-key="${escape(event.sourceKey)}"`:''} draggable="${draggable}" ${sourceInfo(picked)?'disabled':''} aria-label="${escape(detail)}" title="${escape(detail)}" style="top:${top}%;height:calc(${height}% - 4px);left:calc(${event.lane/event.laneCount*100}% + 3px);width:calc(${100/event.laneCount}% - 6px)">${draggable?`<span class="tw-resize-handle top" data-resize-edge="start" role="separator" aria-label="拖动调整开始时间"></span>`:""}<span class="tw-event-name">${escape(event.title)}${sportLabel?` <small class="tw-calendar-sport-tag">${escape(sportLabel)}</small>`:''}</span>${minutes(event.end)-minutes(event.start)>=45?`<span class="tw-event-meta">${event.start}–${event.end}</span>`:''}${minutes(event.end)-minutes(event.start)>=75?`<span class="tw-event-meta">${escape(event.subtitle)}</span>`:''}${draggable?`<span class="tw-resize-handle bottom" data-resize-edge="end" role="separator" aria-label="拖动调整结束时间"></span>`:''}</button>`;
  }
  function queueHTML(wish){
    const badge=status(wish);const canSchedule=wish.inWeek;const slot=wish.proposal;
    const key=`w:${wish.id}`;
    let actions='';
    if(canSchedule){
      if(slot && !slot.votes[state.actor])actions+=`<button type="button" class="tw-button tw-primary cursor-interaction" data-action="confirm" data-id="${escape(wish.id)}">确认安排</button>`;
      actions+=`<button type="button" class="tw-button ${!slot?'tw-primary':''} cursor-interaction" data-action="pick" data-source="${escape(key)}">${slot?'改时间':'选时间'}</button>`;
      if(false)actions+=`<button type="button" class="tw-button tw-quiet cursor-interaction" data-action="respond" data-id="${escape(wish.id)}" data-value="talk">先待定</button>`;
      if(slot)actions+=`<button type="button" class="tw-button tw-quiet cursor-interaction" data-action="decline-time" data-id="${escape(wish.id)}">${slot.votes[state.actor]?'撤回提议':'不合适'}</button>`;
    }else{
      actions=['yes','talk','no'].filter(value=>value!==wish.intent[state.actor]).map(value=>`<button type="button" class="tw-button ${value==='yes'?'tw-primary':''} cursor-interaction" data-action="respond" data-id="${escape(wish.id)}" data-value="${value}">${labels[value]}</button>`).join('');
    }
    return `<article class="tw-queue-card ${slot?'has-proposal':''} ${picked===key||focusedEvent===`proposal:${wish.id}`?'is-selected':''}" data-queue-wish="${escape(wish.id)}" ${canSchedule?`data-drag-key="${escape(key)}"`:''} draggable="${canSchedule}"><div class="tw-queue-top"><span>${canSchedule?'⠿ 拖动安排':names[wish.owner]+'的愿望'}</span><span>${wish.duration} 小时</span></div><h4>${escape(wish.proposal?.content?.title || wish.title)}</h4><p>${badge.text}</p>${slot?`<p>${formatTime(slot)}</p><p>${slot.votes[state.actor]?'等'+names[other()]+'确认':'需要你确认事项与时间'}</p>`:`<p>${names.A}：${labels[wish.intent.A||'pending']} · ${names.B}：${labels[wish.intent.B||'pending']}</p>`}<div class="tw-actions">${actions}</div></article>`;
  }
  function detailHTML(events){
    if(focusedEvent && focusedEvent.startsWith('intent:')){
      const wish=state.wishes.find(w=>`intent:${w.id}`===focusedEvent && w.inWeek);
      if(!wish || ['mine','ready'].includes(taskBucket(wish)))return '';
      return `<section class="tw-selected-detail"><div class="tw-queue-top"><span>这一周 · ${status(wish).text}</span><button type="button" class="tw-button tw-quiet cursor-interaction" data-action="close-detail" aria-label="关闭事项详情">×</button></div>${queueHTML(wish)}<div class="tw-actions"><button type="button" class="tw-button tw-quiet cursor-interaction" data-action="return-library" data-id="${escape(wish.id)}">留待以后</button></div></section>`;
    }
    const event=events.find(e=>e.eventKey===focusedEvent);
    if(!event)return '';
    if(event.kind==='proposal'){
      const wish=state.wishes.find(w=>w.id===event.id);
      if(taskBucket(wish)==='mine')return '';
      return `<section class="tw-selected-detail"><div class="tw-queue-top"><span>选中的时间提议</span><button type="button" class="tw-button tw-quiet cursor-interaction" data-action="close-detail" aria-label="关闭事项详情">×</button></div>${queueHTML(wish)}</section>`;
    }
    return `<section class="tw-detail-card ${event.kind==='personal'?'personal-'+event.owner.toLowerCase():'shared'}"><div class="tw-queue-top"><span>${event.kind==='shared'?'双方已确认':names[event.owner]+'的个人安排'}</span><button type="button" class="tw-button tw-quiet cursor-interaction" data-action="close-detail" aria-label="关闭事项详情">×</button></div><h4>${escape(event.title)}</h4><p>${formatTime(event)}</p>${sourceInfo(event.sourceKey)?`<button type="button" class="tw-button cursor-interaction" data-action="pick" data-source="${escape(event.sourceKey)}">${event.kind==='shared'?'调整共同时间':'调整我的时间'}</button>`:'<p>由本人记录和调整</p>'}</section>`;
  }
  function placementHintHTML(source){
    return source?`<div class="tw-placement-hint"><span>已选“${escape(source.title)}” · 点选开始时间</span><button type="button" class="tw-button tw-quiet cursor-interaction" data-action="cancel-pick">取消</button></div>`:'';
  }
  function taskPaneHTML(events){
    const groups=taskGroups();
    const tab=(key,label)=>`<button type="button" role="tab" class="tw-task-tab cursor-interaction" id="tw-task-tab-${key}" data-tab="${key}" aria-selected="${state.tab===key}" aria-controls="tw-task-panel">${label}</button>`;
    const navigation=`<div class="tw-task-tabs" role="tablist" aria-label="安排与愿望面板"><div class="tw-horizon-tabs">${tab('weekend','这一周安排')}</div><div class="tw-horizon-tabs">${tab('wishes','愿望清单')}${tab('notebook','记事本')}</div></div>`;
    let content='';
    if(state.tab==='weekend'){
      const section=(key,title,hint)=>`<section class="tw-next-group" data-task-group="${key}" ${groups[key].length?'':'hidden'}><div class="tw-next-heading"><h3>${title}</h3><span>${groups[key].length} 件</span></div>${hint?`<p class="tw-pending-hint">${hint}</p>`:''}<div class="tw-queue-list">${groups[key].map(queueHTML).join('')}</div></section>`;
      const waitingCards=groups.waiting.map(wish=>`<article class="tw-wait-card" data-queue-wish="${escape(wish.id)}"><h4>${escape(wish.proposal?.content?.title || wish.title)}</h4><p>${wish.proposal?formatTime(wish.proposal):'你已回应，等对方确认这一周是否一起做'}</p>${wish.proposal?`<button type="button" class="tw-button tw-quiet cursor-interaction" data-action="open-schedule" data-id="${escape(wish.id)}">查看时间提议 →</button>`:`<button type="button" class="tw-button tw-quiet cursor-interaction" data-action="return-library" data-id="${escape(wish.id)}">撤回这一周，留待以后</button>`}</article>`).join('');
      content=`${editor?.kind==='detail'?'':detailHTML(events)}${section('mine','轮到我','一次确认事项与时间')}${section('ready','可以安排','双方都想这一周做 · 拖到左边提出时间')}${!groups.mine.length&&!groups.ready.length?`<div class="tw-done">你这边都处理好了<p>已确认的安排在左边日历</p></div>`:''}<details class="tw-waiting" data-task-group="waiting" ${waitingOpen?'open':''} ${groups.waiting.length?'':'hidden'}><summary class="cursor-interaction">等对方<span>${groups.waiting.length} 件 · 你已处理</span></summary><div class="tw-queue-list">${waitingCards}</div></details>${groups.undecided.length?`<button type="button" class="tw-discuss-link cursor-interaction" data-action="open-undecided"><span>这一周待定 · ${groups.undecided.length} 件</span><span>查看 →</span></button>`:''}${groups.deferred.length?`<button type="button" class="tw-discuss-link cursor-interaction" data-action="open-deferred"><span>这一周先放下 · ${groups.deferred.length} 件</span><span>查看 →</span></button>`:''}<div class="tw-actions"><button type="button" class="tw-button cursor-interaction" data-action="open-library">从愿望清单挑一件 →</button></div>`;
    }else if(state.tab==='wishes'){
      content=libraryHTML();
    }else{
      content=notebookHTML();
    }
    return `${navigation}<section id="tw-task-panel" role="tabpanel" aria-labelledby="tw-task-tab-${state.tab}">${content}</section>`;
  }
  function libraryHTML(){
    const wishes=PlannerView.projectLibrary(model,state.actor,state.weekStart).filter(wish=>!wish.history.some(round=>round.confirmed || round.proposal));
    return `<section class="tw-library" id="tw-library" aria-label="愿望清单"><div class="tw-library-top"><div><h3>一直想做的</h3><span>${wishes.length} 个愿望</span></div><button type="button" class="tw-button tw-quiet cursor-interaction" data-action="new">＋ 记一个</button></div><div class="tw-library-grid" data-library-group="active">${wishes.length?wishes.map(wish=>wishHTML(wish,true)).join(''):'<p class="tw-label">想做的事，随时记在这里</p>'}</div></section>`;
  }
  function validMemoryDate(value){
    if(typeof value!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value<'1900-01-01' || value>today)return false;
    const parsed=new Date(value+'T12:00:00Z');
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0,10)===value;
  }
  function notebookHTML(){
    const memories=state.memories.slice().sort((a,b)=>(b.date+b.start).localeCompare(a.date+a.start));
    const form=memoryEditor?`<form class="tw-memory-form" id="tw-memory-form"><label class="tw-field">做了什么<input name="title" required maxlength="45" placeholder="比如，一起去江边散了步"></label><label class="tw-field">哪一天<input name="date" type="date" min="1900-01-01" max="${today}" value="${today}" required></label><label class="tw-field">几点<input name="start" type="time" value="12:00" required></label><label class="tw-field">和谁一起<select name="participants"><option value="both">我们俩</option><option value="A">${names.A}自己</option><option value="B">${names.B}自己</option></select></label><label class="tw-field">留一句话（选填）<textarea name="note" maxlength="160" placeholder="那天有什么想记住的"></textarea></label><div class="tw-error" id="tw-memory-error" role="alert" hidden></div><div class="tw-form-actions"><button type="button" class="tw-button tw-primary cursor-interaction" data-action="save-memory">记下来</button><button type="button" class="tw-button tw-quiet cursor-interaction" data-action="cancel-memory">取消</button></div></form>`:'';
    return `<section id="tw-notebook" aria-label="生活记事本"><div class="tw-library-top"><div><h3>做过的日子</h3></div>${memoryEditor?'':'<button type="button" class="tw-button cursor-interaction" data-action="new-memory">＋ 补记一件事</button>'}</div><p class="tw-pending-hint">把真正发生过的事，留在这里</p>${form}${!memories.length&&!memoryEditor?'<div class="tw-empty">还没有记下的经历<p>哪天，和谁，做了什么</p></div>':''}<div class="tw-notebook-list">${memories.map(memory=>`<article class="tw-memory" data-memory="${escape(memory.id)}"><span class="tw-label">${escape(memory.date.replaceAll('-','.'))} · ${escape(memory.start)} · ${memory.participants==='both'?'我们俩':names[memory.participants]+'自己'}</span><h4>${escape(memory.title)}</h4>${memory.note?`<p>${escape(memory.note)}</p>`:''}</article>`).join('')}</div></section>`;
  }
  function syncCalendarSelection(){
    const area=$('.tw-planning-area');if(!area)return;
    const source=sourceInfo(picked);
    area.classList.toggle('is-placing',Boolean(source));
    const oldHint=area.querySelector('.tw-placement-hint');if(oldHint)oldHint.remove();
    if(source)area.querySelector('.tw-planner-toolbar').insertAdjacentHTML('afterend',placementHintHTML(source));
    root.querySelectorAll('.tw-cal-event').forEach(button=>{
      button.disabled=Boolean(source);
      button.classList.toggle('is-focused',button.dataset.eventKey===focusedEvent);
    });
    root.querySelectorAll('[data-action="time-slot"]').forEach(button=>{
      const start=Number(button.dataset.start),date=button.dataset.date;
      button.setAttribute('aria-label',`${formatDate(date)} ${timeString(start)}${source?'作为开始时间':'，创建我的安排'}${isWorkday(date)&&start>=540&&start<1260?'，工作时段，仍可安排':''}`);
    });
  }
  function refreshTaskPane(){
    const pane=$('.tw-pending');if(!pane){render();return;}
    pane.innerHTML=taskPaneHTML(allCalendarEvents());
    syncCalendarSelection();
    $('#tw-feedback').textContent=message;
  }
  function selectTaskTab(key,focus = true){
    if(!['weekend','wishes','notebook'].includes(key))return;
    state.tab=key;picked=null;focusedEvent=null;memoryEditor=false;libraryFocus=null;waitingOpen=false;closeEditor();message='';
    refreshTaskPane();persist();
    const button=$(`#tw-task-tab-${key}`);if(focus && button)button.focus({preventScroll:true});
  }
  function weekendHTML() {
    const events=allCalendarEvents();
    calendarRange={start:Math.min(480,...events.map(e=>Math.floor(minutes(e.start)/60)*60)),end:Math.max(1320,...events.map(e=>Math.ceil(minutes(e.end)/60)*60))};
    const range=calendarRange.end-calendarRange.start;
    const slots=range/30;
    const source=sourceInfo(picked);
    const hours=[];for(let t=calendarRange.start;t<=calendarRange.end;t+=60)hours.push(t);
    const dates=weekDates();
    const headers=dates.map(date=>`<th scope="col"><div class="tw-day-heading"><strong>${weekday(date)}</strong><span>${date.slice(5).replace('-','.')}</span><button type="button" class="tw-day-kind cursor-interaction" data-action="toggle-workday" data-date="${date}" aria-pressed="${isWorkday(date)}" aria-label="${formatDate(date)}，${isWorkday(date)?'已标为工作日，点击改为休息日':'休息日，点击标为工作日'}">${isWorkday(date)?'工作日':'休息日'}</button></div></th>`).join('');
    const columns=dates.map(date=>{
      const gray=isWorkday(date)?`<div class="tw-working-hours" aria-hidden="true" style="top:${(540-calendarRange.start)/range*100}%;height:${720/range*100}%"></div>`:'';
      const times=Array.from({length:slots},(_,i)=>{const start=calendarRange.start+i*30;return `<button type="button" class="tw-time-slot ${i%2===0?'hour':''} cursor-interaction" data-action="time-slot" data-date="${date}" data-start="${start}" data-time-label="${timeString(start)}" aria-label="${formatDate(date)} ${timeString(start)}${source?'作为开始时间':'，创建我的安排'}${isWorkday(date)&&start>=540&&start<1260?'，工作时段，仍可安排':''}" style="top:calc(var(--tw-half-hour) * ${i})"></button>`;}).join('');
      return `<td><div class="tw-time-column" data-day-column="${date}" aria-label="${formatDate(date)}的时间窗口">${gray}${times}${assignLanes(events.filter(e=>e.date===date)).map(calendarEventHTML).join('')}<div class="tw-drop-preview" aria-hidden="true" hidden></div></div></td>`;
    }).join('');
    return `<div class="tw-planner" style="--tw-slot-count:${slots}"><section class="tw-planning-area ${source?'is-placing':''}" aria-label="一周时间窗口"><div class="tw-planner-toolbar"><div class="tw-legend"><span><i class="tw-legend-mark personal-a" aria-hidden="true"></i>${names.A} · 个人</span><span><i class="tw-legend-mark personal-b" aria-hidden="true"></i>${names.B} · 个人</span><span><i class="tw-legend-mark shared" aria-hidden="true"></i>共同 · 已确认</span><span><i class="tw-legend-mark proposal" aria-hidden="true"></i>共同 · 待确认</span></div></div><p class="tw-work-caption">点击每天的工作日 / 休息日切换 · 灰色 9:00–21:00 仅提示，仍可安排</p>${placementHintHTML(source)}<div class="tw-calendar-scroll"><table class="tw-calendar-table" aria-label="${state.weekStart} 至 ${addDays(state.weekStart,6)}的时间窗口"><colgroup><col>${dates.map(()=>'<col>').join('')}</colgroup><thead><tr><th aria-label="时间"></th>${headers}</tr></thead><tbody><tr><th scope="row"><div class="tw-hour-axis" aria-hidden="true">${hours.map(t=>`<span class="tw-hour-label" style="top:${(t-calendarRange.start)/range*100}%">${timeString(t)}</span>`).join('')}</div></th>${columns}</tr></tbody></table></div><p class="tw-grid-caption">点选或拖选空白时段，记录我的安排 · 共同事项先选中，再点时间提议</p></section><aside class="tw-pending" aria-label="时间窗口的事项面板">${taskPaneHTML(events)}</aside></div>`;
  }
  function positionReleaseNotice(){
    const card=$('#tw-release-notice');if(card.hidden)return;
    const anchor=$('.tw-release-link').getBoundingClientRect();
    const width=Math.min(370,window.innerWidth-32);
    card.style.left=Math.max(16,Math.min(anchor.left,window.innerWidth-width-16))+'px';
    card.style.top=Math.max(16,anchor.bottom+12)+'px';
    card.style.maxHeight=Math.max(100,window.innerHeight-Math.max(16,anchor.bottom+12)-16)+'px';
    card.style.visibility=anchor.bottom<0?'hidden':'visible';
  }
  window.addEventListener('resize',positionReleaseNotice);
  document.addEventListener('scroll',positionReleaseNotice,true);
  function todoLaneViewport(scroll){
    const grid=scroll?.querySelector('.tw-todo-lanes-grid');
    if(!grid)return null;
    const start=Number(grid.dataset.rangeStart),end=Number(grid.dataset.rangeEnd);
    const height=parseFloat(grid.style.getPropertyValue('--lane-plot-height'));
    if(![start,end,height].every(Number.isFinite) || start>=end || height<=0)return null;
    const points=[[start,0]];
    for(const cut of grid.querySelectorAll('.tw-todo-break-cut')){
      const {cutStart,cutEnd,cutTop,cutBottom}=cut.dataset;
      const from=Number(cutStart),to=Number(cutEnd),top=Number(cutTop),bottom=Number(cutBottom);
      const [lastMinute,lastPixel]=points.at(-1);
      if(!(lastMinute<=from && from<to && to<=end && lastPixel<=top && top<bottom && bottom<=height))continue;
      points.push([from,top],[to,bottom]);
    }
    points.push([end,height]);
    function convert(value,from,to){
      if(value<=points[0][from])return points[0][to];
      for(let i=1;i<points.length;i++){
        const previous=points[i-1],next=points[i];
        if(value>next[from])continue;
        return previous[to]+(value-previous[from])/(next[from]-previous[from])*(next[to]-previous[to]);
      }
      return points.at(-1)[to];
    }
    const anchor=Number(grid.dataset.rangeAnchor);
    return {anchor:Number.isFinite(anchor)?anchor:start,geometry:JSON.stringify(points),minuteAt:top=>convert(top,1,0),topAt:minute=>convert(minute,0,1)};
  }
  function visibleWeek(){
    return activePage==='weekly-report' ? weeklyReportWeek || weekOf(today) : state.weekStart;
  }
  function weeklyReportHTML(report){
    function sectionHTML({key,title,groups}){
      const content=groups.filter(group=>group.items.length).map(group=>
        `<h4>${escape(group.title)}</h4><ul>${group.items.map(item=>`<li>${escape(item)}</li>`).join('')}</ul>`).join('');
      return `<section class="tw-card" data-weekly-section="${escape(key)}" aria-labelledby="tw-weekly-${escape(key)}"><h3 id="tw-weekly-${escape(key)}">${escape(title)}</h3>${content || '<p class="tw-note">本周暂无记录</p>'}</section>`;
    }
    const lastSection=report.sections.at(-1);
    const pending=lastSection?.key==='pending' ? lastSection : null;
    const sections=pending ? report.sections.slice(0,-1) : report.sections;
    return `<label class="tw-field tw-weekly-copy-fallback" hidden>手动复制周报<textarea id="tw-weekly-copy-text" readonly></textarea></label><div class="tw-weekly-report${pending?' tw-weekly-with-pending':''}" aria-labelledby="tw-title"><div class="tw-weekly-main">${sections.map(sectionHTML).join('')}</div>${pending?sectionHTML(pending):''}</div>`;
  }
  function watchWeeklyLayout(report){
    const cards=[...report.children];
    if(!window.ResizeObserver || !cards.length)return null;
    let frame=null;
    let previousColumns=0;
    function layout(){
      frame=null;
      const style=getComputedStyle(report);
      const columns=Number(style.getPropertyValue('--tw-weekly-columns'));
      if(columns!==previousColumns)report.classList.remove('tw-weekly-masonry');
      previousColumns=columns;
      if(columns<2 || !report.getBoundingClientRect().width){
        return;
      }
      const gap=parseFloat(style.rowGap);
      const heights=cards.map(card=>card.getBoundingClientRect().height);
      const columnEnds=Array(columns).fill(0);
      // Position each card in the shortest column while keeping the original DOM order.
      cards.forEach((card,index)=>{
        const top=Math.min(...columnEnds);
        const column=columnEnds.indexOf(top);
        card.style.setProperty('--tw-weekly-top',`${top}px`);
        card.style.setProperty('--tw-weekly-column',column+1);
        columnEnds[column]=top+heights[index]+gap;
      });
      report.style.setProperty('--tw-weekly-height',`${Math.max(...columnEnds)-gap}px`);
      report.classList.add('tw-weekly-masonry');
    }
    const observer=new window.ResizeObserver(()=>{
      if(frame===null)frame=window.requestAnimationFrame(layout);
    });
    observer.observe(report);
    cards.forEach(card=>observer.observe(card));
    layout();
    return ()=>{
      observer.disconnect();
      if(frame!==null)window.cancelAnimationFrame(frame);
    };
  }
  async function copyWeeklyReport(){
    const field=$('#tw-weekly-copy-text');
    const status=$('#tw-weekly-copy-status');
    if(!field)return;
    try{
      await navigator.clipboard.writeText(field.value);
      if(!field.isConnected)return;
      field.parentElement.hidden=true;
      status.textContent='已复制周报。';
    }catch{
      if(!field.isConnected)return;
      field.parentElement.hidden=false;
      field.focus();field.select();
      status.textContent='周报已选中，可以用复制快捷键。';
    }
  }
  function render(resetCalendarScroll = false) {
    const previousHistorySearch=$('#tw-fitness-exercise-filter-input[aria-expanded="true"]');
    const historySearchSelection=previousHistorySearch && previousHistorySearch===document.activeElement
      ? [previousHistorySearch.selectionStart,previousHistorySearch.selectionEnd] : null;
    const memoryForm=$('#tw-memory-form');
    const memoryValues=memoryForm?Object.fromEntries(new FormData(memoryForm)):null;
    const previousReflection=$('#tw-reflection-text');
    const reflectionSelection=previousReflection && document.activeElement===previousReflection
      ? [previousReflection.selectionStart,previousReflection.selectionEnd,previousReflection.selectionDirection] : null;
    const activeBreakField=document.activeElement?.matches('[data-break-field]')?document.activeElement:null;
    const breakFieldSelection=activeBreakField && [activeBreakField.selectionStart,activeBreakField.selectionEnd];
    reflectionComposing=false;
    const previousCalendar=$('.tw-calendar-scroll');
    const calendarScroll=resetCalendarScroll?0:previousCalendar?.scrollLeft || 0;
    const slotScroll=$('#tw-todo-choice')?.scrollTop || 0;
    const openCommunicationGroups=[...root.querySelectorAll('[data-todo-communication-completed][open]')].map(group=>group.dataset.todoCommunicationCompleted);
    const reportDate=todoBreakDraft?.date || todoReportDate || today;
    const previousLanes=$('.tw-todo-lanes-scroll');
    const previousViewport=previousLanes?.closest('#tw-todo-report')?.dataset.date===reportDate && todoLaneViewport(previousLanes);
    const laneScroll=previousViewport && {top:previousLanes.scrollTop,left:previousLanes.scrollLeft};
    root.querySelector('.tw-app').classList.add('tw-is-planning');
    const memberName=state.actor==='A'?'Liza':'Leon';
    const accountName=client?.accountName() || memberName;
    const activityFeed=PlannerActivity.notifications(model,state.actor);$('#tw-notifications-button').textContent='对方动态'+(activityFeed.unread?' · '+activityFeed.unread+' 未读':'');
    $('#tw-identity-name').textContent=`当前登录：${accountName}${accountName.toLowerCase()!==memberName.toLowerCase()?` · 空间成员：${memberName}`:''}`;
    const inDiet=activePage==='diet',inWeeklyReport=activePage==='weekly-report',inMaterials=activePage==='materials';
    const inFitness=activePage==='fitness',inTodos=activePage==='todos',inRecords=inDiet || inFitness || inTodos;
    root.querySelector('.tw-app').classList.toggle('tw-is-diet',inDiet);
    root.querySelector('.tw-app').classList.toggle('tw-is-fitness',inFitness);
    root.querySelector('.tw-app').classList.toggle('tw-is-todos',inTodos);
    $('.tw-page-heading').hidden=inRecords;
    root.querySelectorAll('[data-page]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.page===activePage)));
    const week=visibleWeek();
    const weekRange=`${week.replaceAll('-','.')} — ${addDays(week,6).replaceAll('-','.')}`;
    $('#tw-kicker').hidden=inMaterials;
    $('#tw-kicker').textContent = inWeeklyReport?`${weekRange} · 周一至周日 · 北京时间`:inDiet?'每一餐，慢慢记':weekRange;
    $('#tw-title').textContent = inMaterials?'物料心愿单':inWeeklyReport?'周报':inDiet?'饮食热量记录':'一周时间窗口';
    $('#tw-page-new').hidden=inRecords || inWeeklyReport || inMaterials;
    $('[data-action="material-wish-add"]').hidden=!inMaterials;
    $('#tw-weekly-copy-actions').hidden=!inWeeklyReport;
    $('#tw-weekly-copy-status').textContent='';
    $('.tw-week-picker').hidden=inRecords || inMaterials;
    $('#tw-week-date').value=week;
    const followUpTodo=compactTodoFollowUp && PlannerTodos.find(model,state.actor,compactTodoFollowUp.todoId);
    const canReopenFollowUp=Boolean(followUpTodo?.completed);
    const eventManagement=inTodos && showTodoEvents;
    const schedule=inTodos && !todoWidget && !eventManagement ? PlannerView.reportSchedule(model,state.actor,reportDate) : [];
    const breakOptions={breakSelecting:Boolean(todoBreakDraft),breakDraft:todoBreakDraft?.ranges,
      breakDirty:todoBreakDirty() && todoBreakDraft.ranges.every(PlannerTodos.validBreakRange)};
    if(todoSlotDrag)finishTodoSlotDrag();
    if(workoutDrag)finishWorkoutDrag();
    stopWeeklyLayout?.();stopWeeklyLayout=null;
    if(inMaterials){
      $('#tw-content').innerHTML=PlannerMaterialWishes.html(model,{actor:state.actor,today,status:materialWishStatus});
    }else if(inWeeklyReport){
      const report=PlannerWeeklyReport.build(model,{actor:state.actor,weekStart:week,today});
      $('#tw-content').innerHTML=weeklyReportHTML(report);
      $('#tw-weekly-copy-text').value=PlannerWeeklyReport.markdown(report);
      stopWeeklyLayout=watchWeeklyLayout($('.tw-weekly-main'));
    }else if(eventManagement){
      const weekStart=todoEventWeek || weekOf(today);
      const openCompleted=$('.tw-todo-events-completed')?.open;
      const history=$('.tw-todo-history');
      const openCompletedDays=history ? new Set([...history.querySelectorAll('[data-completed-day][open]')].map(day=>day.dataset.completedDay)) : undefined;
      const openEnded=$('.tw-todo-events-ended-list')?.open;
      const openArchived=$('.tw-todo-events-archived')?.open;
      $('#tw-content').innerHTML=PlannerTodoEvents.html(model,{actor:state.actor,weekStart,today,openEventIds:openTodoEventIds,
        openCompleted,openCompletedDays,openEnded,openArchived,stats:PlannerTodos.eventWeekStats(model,state.actor,weekStart)});
    }else{
      $('#tw-content').innerHTML = inTodos?PlannerTodos.html(model,{actor:state.actor,selectedId:selectedTodoId,slots:PlannerTodos.getSlots(model,state.actor),activeSlot:activeTodoSlot,drawing:todoDrawing,compact:todoWidget,canReopenFollowUp,desktopHref,reportDate,today,reportView:todoReportView,...breakOptions,schedule}):inFitness?PlannerFitness.html(model,{actor:state.actor,date:fitnessDate,today,view:fitnessView,exerciseId:fitnessExerciseId,location:PlannerFitness.locationFromFilterValue(fitnessLocationFilter),search:exerciseSearch}):inDiet?PlannerDiet.html(model,{actor:state.actor,owner:dietOwner || state.actor,date:dietDate,today,view:dietView,search:foodSearch})+(dietView==='daily'?PlannerWeight.html(model,{actor:state.actor,owner:dietOwner || state.actor,date:dietDate,today}):''):weekendHTML();
    }
    const content=$('#tw-content');
    PlannerSearchableSelect.refresh(content);
    const historySearch=$('#tw-fitness-exercise-filter-input');
    if(historySearch && historySearchSelection){
      historySearch.focus({preventScroll:true});
      historySearch.value=previousHistorySearch.value;
      historySearch.dispatchEvent(new Event('input',{bubbles:true}));
      historySearch.setSelectionRange(...historySearchSelection);
    }
    if(inDiet && dietView==='daily')PlannerWeight.bindChart($('#tw-content'));
    root.querySelectorAll('[data-todo-communication-completed]').forEach(group=>{group.open=openCommunicationGroups.includes(group.dataset.todoCommunicationCompleted);});
    const reflection=$('#tw-reflection-text');
    if(reflection){
      reflection.value=reflectionDraft;
      if(reflectionSelection){reflection.focus({preventScroll:true});reflection.setSelectionRange(...reflectionSelection);}
    }
    if($('.tw-calendar-scroll'))$('.tw-calendar-scroll').scrollLeft=calendarScroll;
    const slotGrid=$('#tw-todo-choice');if(slotGrid)slotGrid.scrollTop=slotScroll;
    const lanes=$('.tw-todo-lanes-scroll');
    const viewport=todoLaneViewport(lanes);
    if(viewport && (laneScroll || todoBreakDraft)){
      const minute=laneScroll?previousViewport.minuteAt(laneScroll.top):viewport.anchor;
      lanes.scrollTop=laneScroll && viewport.geometry===previousViewport.geometry?laneScroll.top:viewport.topAt(minute);
      lanes.scrollLeft=laneScroll?.left || 0;
    }
    if(activeBreakField){
      const field=$(`[data-break-field="${activeBreakField.dataset.breakField}"][data-index="${activeBreakField.dataset.index}"]`);
      field?.focus({preventScroll:true});field?.setSelectionRange(...breakFieldSelection);
    }
    if(memoryValues && $('#tw-memory-form'))Object.entries(memoryValues).forEach(([key,value])=>{const input=$(`#tw-memory-form [name="${key}"]`);if(input)input.value=value;});
    $('#tw-feedback').textContent = message;
    $('#tw-retry-save').hidden=!client?.pendingCommand();
    if(editor?.type==='wish-detail' || editor?.type==='notifications')paintActivityEditor();
    if(editor?.type==='requirements')paintRequirementsList();
    if(editor?.kind==='diet'){
      updateDietPreview();updateFoodPreview();
    }
    if(editor?.kind==='fitness')updateWorkoutPreview();
    $('#tw-release-notice').hidden=todoWidget || !model || model.releaseSeen?.[state.actor]===currentRelease;
    positionReleaseNotice();
    paintEditorSelection();positionEditor();
  }
  function update(text,resetCalendarScroll = false) { message=text;render(resetCalendarScroll);persist(); }
  function cancelTodoDraw(){
    if(todoDrawTimer!==null)clearTimeout(todoDrawTimer);
    todoDrawTimer=null;todoDrawing=false;
  }
  function focusTodoSlot(slot, reveal=false){
    const button=$(`[data-action="todo-slot"][data-slot="${slot}"]`);
    if(reveal)button?.scrollIntoView({block:'nearest',inline:'nearest'});
    button?.focus({preventScroll:true});
  }
  function selectAddedTodoSlot(slot){
    if(activePage!=='todos' || !model)return;
    const slots=PlannerTodos.getSlots(model,state.actor);
    if(slot>=slots.length)return;
    cancelTodoDraw();activeTodoSlot=slot;selectedTodoId=slots[slot]?.todoId || null;
    queueMicrotask(()=>focusTodoSlot(slot,true));
  }
  function canMoveTodoSlot(){
    if(!model || activePage!=='todos' || busy || todoDrawing || !canOpenEditor())return false;
    if(client?.pendingCommand()){update('请先核对上次保存，再调整格子顺序。');return false;}
    return true;
  }
  async function moveTodoSlot(from,to){
    if(!canMoveTodoSlot() || from===to)return;
    if(![from,to].every(Number.isSafeInteger))return;
    const source=$(`[data-slot-cell="${from}"]`),target=$(`[data-slot-cell="${to}"]`);
    if(!source || !target || source.dataset.slotGroup!==target.dataset.slotGroup)return;
    const saved=await sendCommand('todo.slot.move',{from,to},'已调整格子顺序。');
    if(saved){
      const handle=$(`[data-todo-drag-handle][data-slot="${to}"]`);
      handle?.scrollIntoView({block:'nearest',inline:'nearest'});
      handle?.focus({preventScroll:true});
    }
  }
  function finishReflectionSave(command){
    if(reflectionDraft.trim()===command.payload.content)reflectionDraft='';
  }
  function openTodoReport(){
    if(todoWidget || busy || todoBreakDrag || !canOpenEditor())return;
    render();
    const source=$('#tw-todo-report-text');
    if(!source || !source.value)return;
    const details=$('#tw-todo-report-details')?.value || '';
    const trigger=$('[data-action="todo-report-generate"]');
    editor={type:'todo-report',kind:'todo-report',trigger};
    $('#tw-editor').innerHTML=`<div class="tw-editor-top"><h3 id="tw-editor-title">日报预览</h3><button type="button" class="tw-button tw-quiet" data-action="close" aria-label="关闭日报预览">×</button></div>
      <form id="tw-todo-report-form">
        <label class="tw-field">正文<textarea id="tw-todo-report-body" name="body" required></textarea></label>
        ${details?`<label class="tw-todo-report-option"><input id="tw-todo-report-include-details" type="checkbox" aria-controls="tw-todo-report-extra">附带时间明细</label>
        <label class="tw-field" id="tw-todo-report-extra" hidden>时间明细<textarea id="tw-todo-report-appendix" name="appendix"></textarea></label>`:''}
        <div class="tw-todo-report-preview-actions"><p id="tw-todo-report-copy-status" role="status"></p><button type="submit" class="tw-button tw-primary" data-action="todo-report-copy">复制日报</button></div>
        <textarea id="tw-todo-report-copy-fallback" aria-label="手动复制内容" readonly hidden></textarea>
      </form>`;
    $('#tw-todo-report-body').value=source.value;
    const appendix=$('#tw-todo-report-appendix');if(appendix)appendix.value=details;
    revealEditor();
  }
  function updateTodoReportPreview(){
    const include=$('#tw-todo-report-include-details');
    if(include)$('#tw-todo-report-extra').hidden=!include.checked;
    $('#tw-todo-report-copy-status').textContent='';
    $('#tw-todo-report-copy-fallback').hidden=true;
  }
  async function copyTodoReport(values){
    const body=$('#tw-todo-report-body'),status=$('#tw-todo-report-copy-status'),fallback=$('#tw-todo-report-copy-fallback');
    if(!values.body.trim()){status.textContent='请填写日报正文。';body.focus();return;}
    const includeDetails=$('#tw-todo-report-include-details')?.checked;
    const details=includeDetails?values.appendix.trim():'';
    const text=details?`${values.body.trimEnd()}\n\n${details}`:values.body.trimEnd();
    try{
      await navigator.clipboard.writeText(text);
      if(!status.isConnected)return;
      editor.initialValues.body=values.body;
      if(includeDetails)editor.initialValues.appendix=values.appendix;
      fallback.hidden=true;
      status.textContent='已复制日报。';
    }catch{
      if(!fallback.isConnected)return;
      fallback.value=text;fallback.hidden=false;fallback.focus();fallback.select();
      status.textContent='内容已选中，可以用复制快捷键。';
      positionEditor();
    }
  }
  function selectWeek(date){
    if(!validDate(date)){message='请选择有效日期。';$('#tw-feedback').textContent=message;$('#tw-week-date').value=visibleWeek();return;}
    const start=weekOf(date);
    if(!validDate(start) || !validDate(addDays(start,6))){message='这个日期超出了可选择范围。';$('#tw-feedback').textContent=message;$('#tw-week-date').value=visibleWeek();return;}
    if(activePage==='weekly-report'){
      weeklyReportWeek=start===weekOf(today)?null:start;
      update('');return;
    }
    finishPointer();state.weekStart=start;project();picked=null;focusedEvent=null;waitingOpen=false;memoryEditor=false;libraryFocus=null;closeEditor();
    update('已切换查看的一周，已有安排保留在原日期。',true);
  }
  function closeEditor(restoreFocus = false) {
    if(workoutDrag?.kind==='template')finishWorkoutDrag();
    const previous=editor;editor=null;$('#tw-editor').hidden=true;$('#tw-editor').innerHTML='';
    root.querySelectorAll('.tw-editor-anchor-preview').forEach(element=>element.remove());
    if(previous?.kind==='detail'){focusedEvent=null;syncCalendarSelection();}
    if(restoreFocus && previous)queueMicrotask(()=>{
      if(previous.kind==='todo-communication'){
        const action=previous.fromSlot || previous.baseline===undefined?'todo-to-'+previous.communicationKind:'todo-communication-edit';
        const trigger=previous.trigger?.isConnected?previous.trigger:todoEventControl(action,previous.todoId);
        if(trigger){
          const details=trigger.closest('details');if(details)details.open=true;
          trigger.focus({preventScroll:true});
        }else if(previous.fromSlot)focusTodoSlot(activeTodoSlot,true);
        else todoCommunicationHeading(previous.communicationKind)?.focus();
        return;
      }
      const meetingActions={'todo-meeting':'todo-meeting-edit','todo-meeting-time':'todo-meeting-time','todo-meeting-follow-ups':'todo-meeting-next','todo-meeting-delete':'todo-meeting-delete'};
      if(Object.hasOwn(meetingActions,previous.kind)){
        const action=previous.completing?'todo-meeting-toggle':meetingActions[previous.kind];
        const trigger=previous.meetingId?todoEventControl(action,previous.meetingId):$('[data-action="todo-meeting-add"]');
        if(todoWidget && previous.fromSlot){focusTodoSlot(activeTodoSlot,true);return;}
        const inEvents=activePage==='todos' && showTodoEvents;
        const meeting=inEvents?findMeeting(previous.meetingId):null;
        const eventId=meeting?meeting.eventId:previous.baselineEventId;
        const fallback=inEvents?(todoEventControl('todo-event-open',eventId ?? PlannerTodoEvents.ungroupedId) || $('#tw-todo-events-heading')):
          previous.kind==='todo-meeting-delete' && previous.meetingCompleted?$('#tw-todo-completed-heading'):todoCommunicationHeading('meeting');
        const moved=meeting && (meeting.eventId ?? null)!==(previous.baselineEventId ?? null);
        const original=!moved && previous.kind==='todo-meeting' && previous.trigger?.isConnected &&
          previous.trigger.matches('[data-meeting-event-shortcut], [data-action="todo-source-meeting-edit"]') ? previous.trigger : null;
        const control=original || trigger;
        const target=control && !control.closest('details:not([open])')?control:fallback;
        if(moved || previous.allowSkip || previous.kind==='todo-meeting-follow-ups' && trigger)target?.scrollIntoView({block:'nearest'});
        target?.focus({preventScroll:true});
        return;
      }
      if(previous.type==='todo-delete' && activePage==='todos' && showTodoEvents){
        const target=previous.trigger?.isConnected?previous.trigger:
          todoEventControl('todo-event-open',previous.eventId ?? PlannerTodoEvents.ungroupedId) || $('#tw-todo-events-heading');
        target?.focus({preventScroll:true});
        return;
      }
      if(previous.kind==='todo-event-create'){
        const trigger=todoEventControl('todo-event-open',previous.createdId) || $('[data-action="todo-event-add"]');
        trigger?.focus();
        return;
      }
      if(previous.planItemId){
        const trigger=previous.trigger?.isConnected?previous.trigger:workoutPlanControl(previous.planItemId,previous.trigger?.dataset.action);
        (trigger || workoutPlanControl(previous.planItemId,'fitness-edit'))?.focus({preventScroll:true});
        return;
      }
      if(previous.kind==='calendar-sport' && !previous.trigger?.isConnected){
        const controls=previous.eventKey?root.querySelectorAll('[data-action="event-detail"]'):root.querySelectorAll('[data-action="calendar-sport-edit"]');
        const trigger=[...controls].find(button=>previous.eventKey?button.dataset.eventKey===previous.eventKey:button.dataset.id===previous.sportId);
        (trigger || $('#tw-fitness-date'))?.focus({preventScroll:true});
        return;
      }
      if(previous.kind==='material-wish' && !previous.trigger?.isConnected){
        const trigger=[...root.querySelectorAll('[data-action="material-wish-edit"]')].find(button=>button.dataset.id===previous.materialWishId);
        (trigger || $('[data-action="material-wish-add"]'))?.focus({preventScroll:true});
        return;
      }
      if(previous.kind==='fitness-template' && !previous.trigger?.isConnected){
        const action=previous.trigger?.dataset.action,id=previous.templateId;
        const trigger=[...root.querySelectorAll('.tw-fitness [data-action]')].find(button=>button.dataset.action===action && (!id || button.dataset.id===id));
        (trigger || $('[data-action="workout-template-new"]') || $('#tw-workout-plan-select-form select'))?.focus({preventScroll:true});
        return;
      }
      const eventEditor=['todo-event-parent','todo-event-rename','todo-event-todo-rename'].includes(previous.kind);
      const eventTrigger=eventEditor?(todoEventControl(previous.kind,previous.todoId || previous.eventId) ||
        todoEventControl('todo-event-open',previous.eventId || PlannerTodoEvents.ungroupedId) || $('#tw-todo-events-heading')):null;
      const trigger=previous.trigger?.isConnected?previous.trigger:eventEditor?eventTrigger:previous.kind==='todo-report'?$('[data-action="todo-report-generate"]'):previous.anchorSlot?root.querySelector(`[data-action="time-slot"][data-date="${previous.anchorSlot.date}"][data-start="${previous.anchorSlot.start}"]`):null;
      if(eventEditor && trigger){
        const archive=trigger.closest('.tw-todo-events-archived,.tw-todo-events-ended-list');if(archive)archive.open=true;
        trigger.scrollIntoView({block:'nearest'});
      }
      trigger?.focus({preventScroll:true});
    });
  }
  function editorError(text) { $('#tw-form-error').textContent=text;$('#tw-form-error').hidden=false;positionEditor(); }
  function weightDayBaseline(date){
    return JSON.stringify((model.weightEntries || []).find(entry=>entry.owner===state.actor && entry.date===date && !entry.deletedAt) || null);
  }
  function openWeightEditor(entry,trigger,deleting=false){
    if(!canOpenEditor() || entry && (entry.owner!==state.actor || entry.deletedAt))return;
    const date=entry?.date || (dietDate>today?today:dietDate);
    const current=entry || (model.weightEntries || []).find(item=>item.owner===state.actor && item.date===date && !item.deletedAt);
    editor={type:deleting?'weight-delete':'weight-save',kind:'weight',entryId:current?.id,date,baseline:weightDayBaseline(date),baselines:clone(model.weightEntries || []),trigger,anchor:trigger?.getBoundingClientRect()};
    $('#tw-editor').innerHTML=`<div class="tw-editor-top"><h3 id="tw-editor-title">${deleting?'删除这天的体重？':current?'修改每日体重':'记录每日体重'}</h3><button type="button" class="tw-button tw-quiet" data-action="close" aria-label="关闭体重编辑">×</button></div>${deleting?`<form id="tw-weight-delete-form"><p>删除 ${escape(date)} 的体重后，将重新计算趋势。</p><div class="tw-form-actions"><button type="submit" class="tw-button tw-danger">确认删除</button><button type="button" class="tw-button tw-quiet" data-action="close">保留记录</button></div><p class="tw-error" id="tw-form-error" role="alert" hidden></p></form>`:PlannerWeight.formHTML(current,{date,today})}`;
    revealEditor();if(!deleting)$('#tw-weight-form [name="kg"]')?.focus({preventScroll:true});
  }
  function openTodoEditor(todo,trigger,deleting=false){
    if(!canOpenEditor() || todo && (todo.owner!==state.actor || todo.deletedAt) || deleting && !PlannerTodos.canDeleteTodo(todo))return;
    editor={type:deleting?'todo-delete':todo?'todo-update':'todo-create',kind:'todo',todoId:todo?.id,eventId:todo?.eventId,baseline:todo?JSON.stringify(todo):null,trigger,anchor:trigger?.getBoundingClientRect()};
    $('#tw-editor').innerHTML=`<div class="tw-editor-top"><h3 id="tw-editor-title">${deleting?'删除这条 Todo？':todo?'编辑 Todo':'添加 Todo'}</h3><button type="button" class="tw-button tw-quiet" data-action="close" aria-label="关闭待办编辑">×</button></div>${deleting?PlannerTodos.deleteFormHTML(todo):PlannerTodos.formHTML(todo || undefined,{model,actor:state.actor})}`;
    revealEditor();if(!deleting)$('#tw-todo-form [name="title"]')?.focus({preventScroll:true});
  }
  function todoCommunicationHeading(kind){
    return $(kind==='notice'?'#tw-todo-notices-heading':'#tw-todo-meetings-heading');
  }
  function findMeeting(id){
    return PlannerTodos.findMeeting(model,state.actor,id);
  }
  function sourceTodoMeeting(todoId){
    const todo=PlannerTodos.find(model,state.actor,todoId);
    return todo?.meetingId?findMeeting(todo.meetingId):undefined;
  }
  function meetingEditorBaseline(meeting){
    return meeting?JSON.stringify([meeting.title,meeting.description,meeting.eventId ?? null]):null;
  }
  function openTodoMeetingEditor(meeting,trigger){
    editor={kind:'todo-meeting',meetingId:meeting?.id,baseline:meetingEditorBaseline(meeting),baselineEventId:meeting?.eventId,offerMeetingTime:!meeting,trigger,anchor:trigger.getBoundingClientRect()};
    $('#tw-editor').innerHTML=`<div class="tw-editor-top"><h3 id="tw-editor-title">${meeting?'编辑会议':'新建会议'}</h3><button type="button" class="tw-button tw-quiet" data-action="close" aria-label="关闭会议编辑">×</button></div>${PlannerTodos.meetingFormHTML(model,state.actor,meeting)}`;
    revealEditor();
    if(trigger.hasAttribute('data-meeting-event-shortcut') || trigger.dataset.action==='todo-source-meeting-edit'){
      $('#tw-todo-meeting-form [name="eventId"]')?.focus({preventScroll:true});
    }
  }
  function openTodoMeetingDelete(meeting,trigger){
    if(!meeting)return;
    editor={kind:'todo-meeting-delete',meetingId:meeting.id,meetingCompleted:Boolean(meeting.completedAt),baselineEventId:meeting.eventId,baseline:JSON.stringify(meeting),trigger,anchor:trigger.getBoundingClientRect()};
    $('#tw-editor').innerHTML=`<div class="tw-editor-top"><h3 id="tw-editor-title">删除会议？</h3><button type="button" class="tw-button tw-quiet" data-action="close" aria-label="关闭删除确认">×</button></div>
      <form id="tw-todo-meeting-delete-form"><p>「${escape(meeting.title)}」将从会议记录、时间线和耗时统计中移除。</p>
        <p id="tw-form-error" class="tw-error" role="alert" hidden></p>
        <div class="tw-form-actions"><button type="submit" class="tw-button tw-danger">确认删除</button><button type="button" class="tw-button tw-quiet" data-action="close">保留会议</button></div></form>`;
    revealEditor();$('#tw-todo-meeting-delete-form [data-action="close"]')?.focus({preventScroll:true});
  }
  function openTodoCommunicationEditor(todo,trigger,kind,editing){
    if(!todo || (editing?todo.communication?.kind!=='notice':Boolean(todo.communication || todo.meetingId)))return;
    const fromSlot=Boolean(trigger.closest('.tw-todo-draw-controls'));
    const notice=kind==='notice',label=notice?'周知目的或内容':'会议议程';
    editor={kind:'todo-communication',todoId:todo.id,communicationKind:kind,baseline:todo.communication?.description,offerMeetingTime:!editing && !notice,fromSlot,trigger,anchor:trigger.getBoundingClientRect()};
    $('#tw-editor').innerHTML=`<div class="tw-editor-top"><h3 id="tw-editor-title">${editing?'编辑'+label:notice?'转为周知':'转为会议'}</h3><button type="button" class="tw-button tw-quiet" data-action="close" aria-label="关闭编辑">×</button></div>
      <form id="tw-todo-communication-form">
        <p class="tw-todo-next-context">${escape(todo.title)}</p>
        ${todo.completed?'':`<p class="tw-note">执行工作将标记为已完成${fromSlot?'，并腾出这个格子':''}。</p>`}
        <label class="tw-field">${label}<textarea name="description" maxlength="2000" rows="3" placeholder="${notice?'要同步什么、希望谁知道':'记下需要对齐的问题或待确认的结论'}" required>${escape(todo.communication?.description)}</textarea></label>
        <p id="tw-form-error" class="tw-error" role="alert" hidden></p>
        <div class="tw-form-actions"><button type="submit" class="tw-button tw-primary">${editing?notice?'保存内容':'保存议程':notice?'转为周知':'转为会议'}</button><button type="button" class="tw-button tw-quiet" data-action="close">取消</button></div>
      </form>`;
    revealEditor();$('#tw-todo-communication-form [name="description"]').focus({preventScroll:true});
  }
  function openTodoMeetingTimeEditor(meeting,trigger,{anchor=trigger?.getBoundingClientRect(),allowSkip=false,fromSlot=false,completing=false}={}){
    if(!meeting)return;
    const baseline=meeting.meetingTime;
    editor={kind:'todo-meeting-time',meetingId:meeting.id,baseline,baselineCompletedAt:meeting.completedAt,trigger,anchor,allowSkip,fromSlot,completing,offerNextStep:completing};
    $('#tw-editor').innerHTML=`<div class="tw-editor-top"><h3 id="tw-editor-title">${completing?'完成会议':baseline?'调整会议时间':'标注会议时间'}</h3><button type="button" class="tw-button tw-quiet" data-action="close" aria-label="关闭会议时间编辑">×</button></div>${PlannerTodos.meetingTimeFormHTML(meeting,PlannerView.shanghaiToday(),{allowSkip,completing})}`;
    revealEditor();queueMicrotask(()=>$('#tw-todo-meeting-time-form [name="startTime"]')?.focus({preventScroll:true}));
  }
  function finishTodoCommunicationSave(){
    const saved=editor?.offerMeetingTime && sourceTodoMeeting(editor.todoId);
    if(saved){
      const {trigger,anchor,fromSlot}=editor;
      openTodoMeetingTimeEditor(saved,trigger,{anchor,fromSlot,allowSkip:true});
    }else closeEditor(true);
  }
  function finishTodoMeetingSave(command){
    if(command?.type==='todo.meeting.create')editor.meetingId=`todo-meeting:${command.id}`;
    const saved=findMeeting(editor.meetingId);
    if(editor.offerMeetingTime && saved){
      const {trigger,anchor}=editor;
      openTodoMeetingTimeEditor(saved,trigger,{anchor,allowSkip:true});
      return;
    }
    if(activePage==='todos' && showTodoEvents && saved){
      revealTodoEventBranch(saved.eventId);
    }
    closeEditor(true);
  }
  function sameMeetingTime(left,right){
    return left?.startAt===right?.startAt && left?.endAt===right?.endAt;
  }
  function finishTodoMeetingTimeSave(){
    const {meetingId,trigger,anchor,offerNextStep}=editor;
    closeEditor(!offerNextStep);
    if(offerNextStep)openTodoNextStep({meetingId,trigger,anchor});
  }
  async function saveTodoMeetingTime(form,meetingTime){
    if(busy || editor?.kind!=='todo-meeting-time' || !form)return;
    if(client?.pendingCommand()){editorNotice('请先核对上次保存，再保存会议时间。');return;}
    const meeting=findMeeting(editor.meetingId);
    if(!meeting || meeting.completedAt!==editor.baselineCompletedAt || !sameMeetingTime(meeting.meetingTime,editor.baseline)){
      editorError('会议时间已更新，请关闭后查看最新记录。');return;
    }
    if(!meetingTime && (editor.completing || meeting.completedAt))return;
    if(!editor.completing && sameMeetingTime(meeting.meetingTime,meetingTime)){finishTodoMeetingTimeSave();return;}
    const completing=editor.completing;
    const payload={meetingId:meeting.id,...(completing?{completed:true}:{}),meetingTime};
    editor.pendingPayload=JSON.stringify(payload);editor.submittedValues=JSON.stringify(Object.fromEntries(new FormData(form)));
    const endDate=form.elements.endDate.value;
    const viewedDate=todoBreakDraft?.date || todoReportDate || today;
    const dateNote=(completing || meeting.completedAt) && endDate!==viewedDate ? ` 记录在 ${endDate} 的「已完成」。` : '';
    await sendCommand(completing?'todo.meeting.setCompleted':'todo.meeting.setTime',payload,
      `${completing?'已完成会议。':meetingTime?'已保存会议时间。':'已清除会议时间。'}${dateNote}`,finishTodoMeetingTimeSave);
  }
  function findTodoEvent(id){
    return (model?.todoEvents || []).find(event=>event.owner===state.actor && event.id===id);
  }
  function inheritedTodoEventTag(eventId){
    const tags=PlannerTodos.eventTags((model?.todoEvents || []).filter(event=>event.owner===state.actor));
    return `沿用上级标签 · ${PlannerTodos.eventTagLabel(tags.get(eventId))}`;
  }
  function todoEventControl(action,id){
    return [...root.querySelectorAll(`[data-action="${action}"]`)].find(item=>item.dataset.id===id);
  }
  function revealTodoEventBranch(eventId){
    openTodoEventIds.add(eventId ?? PlannerTodoEvents.ungroupedId);
    revealTodoEventAncestors(findTodoEvent(eventId));
  }
  function revealTodoEventAncestors(event){
    if(!event)return;
    const seen=new Set([event.id]);
    for(let id=event.parentId;id && !seen.has(id);id=findTodoEvent(id)?.parentId){
      seen.add(id);openTodoEventIds.add(id);
    }
  }
  function openTodoEventParent(event,trigger){
    if(event?.deletedAt || !canOpenEditor())return;
    const title=event?'设置上级事件':'新增事件';
    editor={kind:event?'todo-event-parent':'todo-event-create',eventId:event?.id,baseline:event?.parentId ?? null,trigger,anchor:trigger.getBoundingClientRect()};
    $('#tw-editor').innerHTML=`<div class="tw-editor-top"><h3 id="tw-editor-title">${title}</h3><button type="button" class="tw-button tw-quiet" data-action="close" aria-label="关闭${title}">×</button></div>${PlannerTodos.eventParentFormHTML(model,state.actor,event)}`;
    const form=$('#tw-editor form');
    editor.parentOptions=[...form.elements.parentId.options];
    revealEditor();
    (form.elements.title || form.querySelector('[data-todo-event-parent-search]') || form.elements.parentId).focus({preventScroll:true});
  }
  function updateTodoEventCreateTag(form){
    const parentId=form.elements.parentId.value;
    const inherited=form.querySelector('[data-todo-inherited-event-tag]');
    form.querySelector('[data-todo-event-tag-field]').hidden=Boolean(parentId);
    form.elements.tag.disabled=Boolean(parentId);
    inherited.hidden=!parentId;
    inherited.textContent=parentId?inheritedTodoEventTag(parentId):'';
    positionEditor();
  }
  function filterTodoEventParents(input){
    const form=input.form,select=form.elements.parentId,current=select.value;
    const query=input.value.trim().toLocaleLowerCase();
    const matches=new Set(editor.parentOptions.filter(option=>option.value && !option.hasAttribute('data-keep-current-event') && option.textContent.toLocaleLowerCase().includes(query)));
    const options=editor.parentOptions.filter(option=>!option.value || option.value===current || option.hasAttribute('data-keep-current-event') || matches.has(option));
    select.replaceChildren(...options);select.value=current;
    select.size=query && matches.size?Math.min(5,options.length):1;
    const status=form.querySelector('[data-todo-event-parent-results]');
    status.hidden=!query;
    status.textContent=matches.size?`找到 ${matches.size} 个事件`:'没有匹配的事件';
    positionEditor();
  }
  function finishTodoEventCreate(command){
    const created=findTodoEvent(`todo-event:${command.id}`);
    if(created && !created.deletedAt){
      revealTodoEventAncestors(created);
      openTodoEventIds.add(created.id);editor.createdId=created.id;
    }
    closeEditor(true);
  }
  function openTodoMetadataEditor(record,trigger,kind){
    const isEvent=kind==='todo-event-rename';
    if(!record || record.deletedAt || !canOpenEditor())return;
    const eventId=isEvent?record.id:record.eventId;
    if(!openTodoEventIds.has(eventId ?? PlannerTodoEvents.ungroupedId))return;
    const subject=isEvent?'事件':'待办',formId=isEvent?'tw-todo-event-name-form':'tw-todo-event-rename-form';
    const eventTag=isEvent && (record.parentId
      ? `<p class="tw-label tw-full">${escape(inheritedTodoEventTag(record.parentId))}</p>`
      : PlannerTodos.eventTagFieldHTML(record.tag));
    editor={kind,todoId:isEvent?undefined:record.id,eventId,baseline:record.title,
      baselineEventId:record.eventId ?? null,baselineTag:record.tag ?? null,baselineParentId:record.parentId ?? null,trigger,anchor:trigger.getBoundingClientRect()};
    $('#tw-editor').innerHTML=`<div class="tw-editor-top"><h3 id="tw-editor-title">编辑${subject}</h3><button type="button" class="tw-button tw-quiet" data-action="close" aria-label="关闭${subject}编辑">×</button></div>
      <form id="${formId}"><div class="tw-form-grid">
      <label class="tw-field tw-full">${subject}名称<input name="title" maxlength="${isEvent?60:120}" required value="${escape(record.title)}"></label>
      ${isEvent?eventTag:PlannerTodos.eventFields(model,state.actor,eventId)}</div>
      <p id="tw-form-error" class="tw-error" role="alert" hidden></p><div class="tw-form-actions"><button type="submit" class="tw-button tw-primary">保存${subject}</button><button type="button" class="tw-button tw-quiet" data-action="close">取消</button></div></form>`;
    revealEditor();$('#'+formId+' [name="title"]').select();
  }
  function todoAssociationMatches(todo,payload,previousEventId){
    if(payload.eventTitle)return findTodoEvent(todo.eventId)?.title===payload.eventTitle;
    const expectedEventId=Object.hasOwn(payload,'eventId')?payload.eventId:previousEventId;
    return (todo.eventId ?? null)===(expectedEventId ?? null);
  }
  function openTodoEventDelete(event, trigger){
    if(!event || event.deletedAt || !canOpenEditor())return;
    editor={kind:'todo-event-delete',eventId:event.id,trigger,anchor:trigger.getBoundingClientRect()};
    $('#tw-editor').innerHTML=`<div class="tw-editor-top"><h3 id="tw-editor-title">删除事件？</h3><button type="button" class="tw-button tw-quiet" data-action="close" aria-label="关闭删除确认">×</button></div>
      <form id="tw-todo-event-delete-form"><p>「${escape(event.title)}」会从可选事件中移除。已关联的待办和历史统计会保留。</p>
      <div class="tw-form-actions"><button type="submit" class="tw-button tw-danger">确认删除</button><button type="button" class="tw-button tw-quiet" data-action="close">取消</button></div>
      <p id="tw-form-error" class="tw-error" role="alert" hidden></p></form>`;
    revealEditor();
  }
  function finishTodoEventDelete(eventId){
    openTodoEventIds.delete(eventId);
    if(editor?.kind==='todo-event-delete' && editor.eventId===eventId)closeEditor();
    queueMicrotask(()=>$('#tw-todo-events-heading')?.focus({preventScroll:true}));
  }
  function finishTodoEventStatus(eventId){
    if(!showTodoEvents || activePage!=='todos' || !openTodoEventIds.has(eventId))return;
    revealTodoEventAncestors(findTodoEvent(eventId));
    queueMicrotask(()=>{
      const target=todoEventControl('todo-event-status',eventId) || todoEventControl('todo-event-open',eventId) || $('#tw-todo-events-heading');
      target?.focus();
    });
  }
  function todoStartBaseline(todo){return JSON.stringify([todo.startedAt,todo.completedAt,todo.pausePeriods?.[0]?.startAt]);}
  function todoPauseBaseline(todo){return JSON.stringify([todo.startedAt,todo.completedAt,todo.pausePeriods]);}
  function readTodoDateTime(date,time){
    if(!validDate(date) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time))throw new Error('请填写有效的日期和时间。');
    return new Date(`${date}T${time}:00+08:00`);
  }
  function readAdjustedTodoTime(date,time,previous){
    const selected=readTodoDateTime(date,time).getTime(),exact=Date.parse(previous);
    return new Date(selected===Math.floor(exact/60000)*60000?exact:selected).toISOString();
  }
  function openTodoStartEditor(todo,trigger){
    if(!todo?.startedAt || !canOpenEditor())return;
    paintTodoTimeEditor(todo,trigger,trigger.getBoundingClientRect());
  }
  function paintTodoTimeEditor(todo,trigger,anchor,index){
    const period=todo.pausePeriods?.[index],today=PlannerView.shanghaiToday();
    const title=period?'调整暂停记录':todo.pausePeriods?.length?'调整任务时间':'调整开始时间';
    editor={kind:period?'todo-pause-time':'todo-start-time',todoId:todo.id,index,
      baseline:period?todoPauseBaseline(todo):todoStartBaseline(todo),pauseBaseline:todoPauseBaseline(todo),trigger,anchor};
    $('#tw-editor').innerHTML=`<div class="tw-editor-top"><h3 id="tw-editor-title">${title}</h3><button type="button" class="tw-button tw-quiet" data-action="close" aria-label="关闭时间调整">×</button></div>${period?PlannerTodos.pauseTimeFormHTML(todo,period,today):PlannerTodos.startTimeFormHTML(todo,today)}`;
    revealEditor();$(period?'#tw-todo-pause-time-form [name="startTime"]':'#tw-todo-start-time-form [name="time"]').focus({preventScroll:true});
  }
  function todoPauseAwaitingReceipt(){
    if(!client?.pendingCommand())return false;
    if(!$('#tw-editor-notice [data-action="retry-save"]')){
      editorNotice('请先核对上次保存，再操作暂停记录。');
      $('#tw-editor-notice').insertAdjacentHTML('beforeend',' <button type="button" class="tw-button" data-action="retry-save">核对上次保存</button>');
    }
    return true;
  }
  function openTodoPauseOperation(button,merge){
    if(busy || editor?.kind!=='todo-start-time' || todoPauseAwaitingReceipt())return;
    if(editorHasChanges()){editorNotice('时间还没保存，请先保存，或点 × 取消。');return;}
    const todo=PlannerTodos.find(model,state.actor,editor.todoId),index=Number(button.dataset.index);
    const period=todo?.pausePeriods?.[index];
    if(!period || period.startAt!==button.dataset.start || todoPauseBaseline(todo)!==editor.pauseBaseline ||
      merge && !PlannerTodos.canMergePauses(todo,index)){
      editorError('这件待办的暂停记录已更新，请关闭后查看最新记录。');return;
    }
    editor={kind:'todo-pause-operation',todoId:todo.id,index,merge,baseline:editor.pauseBaseline,
      trigger:editor.trigger,anchor:editor.anchor,showShortPauses:Boolean(button.closest('details')?.open)};
    $('#tw-editor').innerHTML=`<div class="tw-editor-top"><h3 id="tw-editor-title">${merge?'合并相邻暂停？':'删除暂停记录？'}</h3><button type="button" class="tw-button tw-quiet" data-action="close" aria-label="关闭暂停记录操作">×</button></div>${PlannerTodos.pauseOperationFormHTML(todo,index,merge)}`;
    revealEditor();$('#tw-todo-pause-operation-form [data-action="todo-time-back"]').focus({preventScroll:true});
  }
  function returnTodoPauseHistory(todo,focusOperation=false){
    if(!todo?.startedAt){closeEditor(true);return;}
    const {trigger,anchor,index,merge,showShortPauses}=editor;
    paintTodoTimeEditor(todo,trigger,anchor);
    const shortPauses=$('.tw-todo-short-pauses');
    if(showShortPauses && shortPauses)shortPauses.open=true;
    const action=merge?'todo-merge-pauses':'todo-remove-pause';
    const target=(focusOperation && $(`[data-action="${action}"][data-index="${index}"]`)) || $('#tw-todo-start-time-form [name="time"]');
    queueMicrotask(()=>{if(target?.isConnected)target.focus({preventScroll:true});});
  }
  function finishTodoPauseOperation(command){
    if(editor?.kind!=='todo-pause-operation' || command.type!==(editor.merge?'todo.mergePauses':'todo.removePause') ||
      editor.pendingPayload!==JSON.stringify(command.payload))return false;
    returnTodoPauseHistory(PlannerTodos.find(model,state.actor,editor.todoId));
    return true;
  }
  function openCompletedTodoEditor(trigger){
    if(todoWidget || !canOpenEditor())return;
    editor={type:'todo-record-completed',kind:'todo-record-completed',trigger,anchor:trigger.getBoundingClientRect()};
    const reportToday=PlannerView.shanghaiToday();
    $('#tw-editor').innerHTML=`<div class="tw-editor-top"><h3 id="tw-editor-title">补录完成事项</h3><button type="button" class="tw-button tw-quiet" data-action="close" aria-label="关闭补录">×</button></div>${PlannerTodos.completedFormHTML(reportToday,{model,actor:state.actor,date:todoReportDate || reportToday})}`;
    revealEditor();
  }
  function openTodoBreakEditor(trigger){
    if(!todoBreakDraft || !canOpenEditor())return;
    const date=todoBreakDraft.date;
    editor={type:'todo-break-add',kind:'todo-break',date,trigger,anchor:trigger.getBoundingClientRect()};
    $('#tw-editor').innerHTML=`<div class="tw-editor-top"><h3 id="tw-editor-title">输入休息时间</h3><button type="button" class="tw-button tw-quiet" data-action="close" aria-label="关闭休息时间编辑">×</button></div>
      <form id="tw-todo-break-form"><p class="tw-todo-backfill-zone">${date} · 北京时间</p>
        <div class="tw-form-grid">
          <label class="tw-field">开始时间<input name="start" type="time" required></label>
          <label class="tw-field">结束时间<input name="end" type="time" required></label>
          <label class="tw-full tw-todo-break-midnight"><input name="midnight" type="checkbox">持续到当天 24:00</label>
        </div>
        <p id="tw-form-error" class="tw-error" role="alert" hidden></p>
        <div class="tw-form-actions"><button type="submit" class="tw-button tw-primary">加入待保存</button><button type="button" class="tw-button tw-quiet" data-action="close">取消</button></div>
      </form>`;
    revealEditor();$('#tw-todo-break-form [name="start"]').focus({preventScroll:true});
  }
  function todoBreakDay(date){
    const entries=(model.todoBreaks || []).filter(item=>item.owner===state.actor && item.date===date);
    const ranges=PlannerTodos.mergeBreakTimes(entries);
    return {expectedIds:entries.map(item=>item.id).sort(),original:JSON.stringify(ranges),ranges};
  }
  function todoBreakDirty(){
    return Boolean(todoBreakDraft && todoBreakDraft.original!==JSON.stringify(todoBreakDraft.ranges));
  }
  function todoBreakNotice(text){
    const status=$('#tw-todo-break-edit-status');
    if(status){status.textContent=text;status.hidden=!text;}
  }
  function leaveTodoBreakDraft(discard=false){
    if(!todoBreakDraft)return true;
    if(!discard && todoBreakDirty()){
      todoBreakNotice('请先保存或取消待保存的休息时段。');return false;
    }
    finishTodoBreakDrag();todoBreakDraft=null;return true;
  }
  function addTodoBreakDraft(start,end){
    todoBreakDraft.ranges.push({start,end});render();
  }
  function finishTodoBreakSave(payload){
    const draft=todoBreakDraft;
    if(!draft || draft.date!==payload.date || JSON.stringify(draft.expectedIds)!==JSON.stringify(payload.expectedIds))return;
    if(JSON.stringify(draft.ranges)!==JSON.stringify(payload.ranges)){
      const {expectedIds,original}=todoBreakDay(draft.date);
      Object.assign(draft,{expectedIds,original});return;
    }
    todoReportDate=payload.date===today?null:payload.date;
    leaveTodoBreakDraft(true);
    queueMicrotask(()=> $('[data-action="todo-break-toggle"]')?.focus({preventScroll:true}));
  }
  function openTodoNextStep({todoId,meetingId,slot,slotCount,trigger,anchor}){
    if(activePage!=='todos')return;
    if(meetingId){
      const meeting=findMeeting(meetingId);
      if(meeting?.completedAt)openMeetingFollowUps(meeting,trigger,anchor);
      return;
    }
    const todo=PlannerTodos.find(model,state.actor,todoId);
    if(!todo?.completed)return;
    const slots=PlannerTodos.getSlots(model,state.actor);
    const target=slots.length<slotCount && slots[slot]!==null?slots.indexOf(null):slot;
    if(todoWidget)compactTodoFollowUp={todoId,slot:target};
    if(!$('#tw-editor').hidden)return;
    editor={type:'todo-next-step',kind:'todo-next-step',todoId,slot:target,trigger,anchor};
    $('#tw-editor').innerHTML=`<div class="tw-editor-top"><h3 id="tw-editor-title">下一步做什么？</h3><button type="button" class="tw-button tw-quiet" data-action="close" aria-label="跳过下一步">×</button></div>${PlannerTodos.nextStepFormHTML(model,state.actor,todo)}`;
    revealEditor();queueMicrotask(()=>$('#tw-todo-next-step-form [name="title"]')?.focus({preventScroll:true}));
  }
  function meetingFollowUpRows(form){
    return [...form.querySelectorAll('[data-meeting-follow-up-row]')];
  }
  function syncMeetingFollowUpControls(form){
    const rows=meetingFollowUpRows(form);
    form.querySelector('[data-action="todo-meeting-follow-up-add"]').disabled=rows.length>=meetingFollowUpLimit;
    for(const row of rows)row.querySelector('[data-action="todo-meeting-follow-up-remove"]').disabled=rows.length<=1;
  }
  function openMeetingFollowUps(meeting,trigger,anchor){
    if(!$('#tw-editor').hidden || todoWidget)return;
    editor={kind:'todo-meeting-follow-ups',meetingId:meeting.id,nextRow:1,trigger,anchor};
    $('#tw-editor').innerHTML=`<div class="tw-editor-top"><h3 id="tw-editor-title">会议下一步</h3><button type="button" class="tw-button tw-quiet" data-action="close" aria-label="跳过下一步">×</button></div>${PlannerTodos.meetingFollowUpsFormHTML(model,state.actor,meeting)}`;
    const form=$('#tw-todo-meeting-follow-ups-form');
    syncMeetingFollowUpControls(form);revealEditor();
    queueMicrotask(()=>form.querySelector('[name^="title-"]')?.focus({preventScroll:true}));
  }
  function changeMeetingFollowUpRows(button,adding){
    const form=button.closest('#tw-todo-meeting-follow-ups-form');
    if(!form || editor?.kind!=='todo-meeting-follow-ups' || busy)return;
    const rows=meetingFollowUpRows(form);
    let focusRow;
    if(adding){
      const meeting=findMeeting(editor.meetingId);
      if(rows.length>=meetingFollowUpLimit || !meeting?.completedAt)return;
      const list=form.querySelector('[data-meeting-follow-up-rows]');
      list.insertAdjacentHTML('beforeend',PlannerTodos.meetingFollowUpRowHTML(model,state.actor,meeting,editor.nextRow++));
      focusRow=list.lastElementChild;
    }else{
      const row=button.closest('[data-meeting-follow-up-row]');
      if(!row || rows.length<=1)return;
      focusRow=row.previousElementSibling || row.nextElementSibling;
      row.remove();
    }
    syncMeetingFollowUpControls(form);positionEditor();focusRow?.querySelector('[name^="title-"]')?.focus();
  }
  function recoverMeetingFollowUpDraft(form){
    const submitted=JSON.parse(editor.submittedValues);
    const current=Object.fromEntries(new FormData(form));
    for(const row of meetingFollowUpRows(form)){
      const fields=[...row.querySelectorAll('[name]:not([type="checkbox"])')];
      if(fields.every(field=>current[field.name]?.trim()===submitted[field.name]?.trim()))row.remove();
    }
    if(!meetingFollowUpRows(form).length){closeEditor(true);return;}
    editor.pendingPayload=undefined;editor.submittedValues=undefined;
    syncMeetingFollowUpControls(form);
    editorNotice('上次提交的待办已创建。这里保留了之后新增或修改的行，可继续提交。');
    queueMicrotask(()=>form.querySelector('[name^="title-"]')?.focus({preventScroll:true}));
  }
  function openTodoPicker(trigger){
    if(!canOpenEditor())return;
    const slots=PlannerTodos.getSlots(model,state.actor);
    editor={type:'todo-pick',kind:'todo-pick',slot:activeTodoSlot,baseline:JSON.stringify(slots[activeTodoSlot]),trigger,anchor:trigger?.getBoundingClientRect()};
    $('#tw-editor').innerHTML=`<div class="tw-editor-top"><h3 id="tw-editor-title">为当前格选择待办</h3><button type="button" class="tw-button tw-quiet" data-action="close" aria-label="关闭待办选择">×</button></div>${PlannerTodos.pickerHTML(model,{actor:state.actor,slots,activeSlot:activeTodoSlot})}`;
    revealEditor();$('#tw-todo-pick-form [data-searchable-select-input]')?.focus({preventScroll:true});
  }
  function todoPickerDraft(){
    return {todoId:$('#tw-todo-pick-form [name="todoId"]')?.value || '',...Object.fromEntries(new FormData($('#tw-todo-quick-create-form')))};
  }
  function recoverTodoPicker(command){
    if(editor?.kind!=='todo-pick' || editor.slot!==command.payload.slot || !['todo.slot.set','todo.create'].includes(command.type))return false;
    const saved=PlannerTodos.getSlots(model,state.actor)[editor.slot];
    const todoId=command.type==='todo.create'?`todo:${command.id}`:command.payload.todoId;
    if(saved?.todoId===todoId)editor.baseline=JSON.stringify(saved);
    if(editor.pendingPayload===JSON.stringify(command.payload) && editor.submittedValues===JSON.stringify(todoPickerDraft()))closeEditor(true);
    return true;
  }
  function workoutEditorHTML(entry,deleting=false,exerciseId='',planItem=null){
    const name=entry?.exerciseSnapshot?.name || '';
    return `<div class="tw-editor-top"><h3 id="tw-editor-title">${deleting?'删除这条训练记录？':entry?.id?'修改训练记录':'记录训练'}</h3><button type="button" class="tw-button tw-quiet" data-action="close" aria-label="关闭训练编辑">×</button></div>${deleting?`<form id="tw-workout-delete-form"><p>删除“${escape(name)}”这条记录后，将重新计算训练历史。</p><div class="tw-form-actions"><button type="submit" class="tw-button tw-danger">确认删除</button><button type="button" class="tw-button tw-quiet" data-action="close">保留记录</button></div><p class="tw-error" id="tw-form-error" role="alert" hidden></p></form>`:PlannerFitness.formHTML(entry,{date:fitnessDate,today,exercises:model.exercises || [],model,actor:state.actor,owner:state.actor,exerciseId,planItemId:planItem?.id,target:planItem?.target})}`;
  }
  function openWorkoutEditor(entry,trigger,deleting=false,exerciseId='',repeat=false,planItem=null){
    if(!canOpenEditor() || entry && (entry.owner!==state.actor || entry.deletedAt))return;
    if(repeat && !(model.exercises || []).some(item=>item.id===entry.exerciseId && !item.deletedAt))return;
    const original=repeat?null:entry;
    editor={type:deleting?'workout-delete':original?'workout-update':'workout-create',kind:'fitness',entryId:original?.id,baseline:original?JSON.stringify(original):null,trigger,anchor:trigger?.getBoundingClientRect()};
    if(planItem)Object.assign(editor,{planItemId:planItem.id,date:fitnessDate,exerciseId:planItem.exerciseId});
    let values=entry;
    if(repeat){
      const location=PlannerFitness.dayLocation(model,state.actor,fitnessDate);
      const sourceLocation=(model.workoutDays || []).find(day=>day.owner===state.actor && day.date===entry.date)?.location ?? entry.location ?? '';
      const last=PlannerFitness.latestEntry(model,state.actor,entry.exerciseId,{beforeDate:fitnessDate,location});
      values={date:fitnessDate,exerciseId:entry.exerciseId,sets:sourceLocation===location?PlannerFitness.normalizeSets(entry):last?PlannerFitness.normalizeSets(last):[{weight:'',reps:''}],note:''};
    }
    $('#tw-editor').innerHTML=workoutEditorHTML(values,deleting,exerciseId,planItem);
    revealEditor();
    if(!deleting){
      updateWorkoutPreview();
      const field=planItem?$('#tw-workout-form [name="weight0"]'):$('#tw-workout-exercise-input');
      field?.focus({preventScroll:true});
    }
    if(!entry && !(model.exercises || []).some(item=>!item.deletedAt))startQuickExercise();
  }
  function workoutDayBaseline(date){
    const day=(model.workoutDays || []).find(item=>item.owner===state.actor && item.date===date);
    return JSON.stringify({location:PlannerFitness.dayLocation(model,state.actor,date),updatedAt:day?.updatedAt || null});
  }
  function openWorkoutDayEditor(trigger){
    if(!canOpenEditor())return;
    editor={type:'workout-day-location',kind:'fitness-day',date:fitnessDate,baseline:workoutDayBaseline(fitnessDate),trigger,anchor:trigger?.getBoundingClientRect()};
    $('#tw-editor').innerHTML=`<div class="tw-editor-top"><h3 id="tw-editor-title">设置当天训练地点</h3><button type="button" class="tw-button tw-quiet" data-action="close" aria-label="关闭当天地点编辑">×</button></div>${PlannerFitness.dayFormHTML(model,{actor:state.actor,date:fitnessDate,today})}`;
    revealEditor();$('#tw-workout-day-form [name="location"]')?.focus({preventScroll:true});
  }
  function workoutPlanControl(itemId,action){
    return [...root.querySelectorAll('.tw-fitness button[data-item-id]:enabled')].find(button=>button.dataset.itemId===itemId && button.dataset.action===action);
  }
  function todayWorkoutPlanItem(itemId){
    if(fitnessView!=='daily' || fitnessDate!==today)return null;
    return PlannerFitness.planFor(model,state.actor,today)?.items.find(item=>item.id===itemId) || null;
  }
  function workoutTemplateEditorHTML(template,deleting=false,options){
    const title=deleting?'删除训练模板？':editor.templateId?'编辑训练模板':'新建训练模板';
    return `<div class="tw-editor-top"><h3 id="tw-editor-title">${title}</h3><button type="button" class="tw-button tw-quiet" data-action="close" aria-label="关闭训练模板编辑">×</button></div>${deleting?`<form id="tw-workout-template-delete-form"><p>删除“${escape(template.name)}”后，已选定的每日计划仍可查看。</p><div class="tw-form-actions"><button type="submit" class="tw-button tw-danger">确认删除</button><button type="button" class="tw-button tw-quiet" data-action="close">取消</button></div><p class="tw-error" id="tw-form-error" role="alert" hidden></p></form>`:PlannerFitness.templateFormHTML(model,template,options)}`;
  }
  function openWorkoutTemplateEditor(template,trigger,deleting=false){
    if(busy || !canOpenEditor())return;
    editor={type:deleting?'workout-template-delete':template?'workout-template-update':'workout-template-create',kind:'fitness-template',templateId:template?.id,baseline:template?JSON.stringify(template):null,trigger,anchor:trigger.getBoundingClientRect()};
    $('#tw-editor').innerHTML=workoutTemplateEditorHTML(template,deleting);
    revealEditor();$('#tw-workout-template-form [name="name"]')?.focus({preventScroll:true});
  }
  function changeWorkoutTemplateRows(action,index,toIndex){
    const form=$('#tw-workout-template-form');
    if(busy || !form || editor?.kind!=='fitness-template')return;
    const rows=PlannerFitness.templateRowsDraft(Object.fromEntries(new FormData(form)));
    let focusIndex;
    if(action==='workout-template-add'){
      if(rows.length>=PlannerFitness.templateExerciseLimit)return;
      focusIndex=rows.push({exerciseId:'',sets:'',repsBySet:[]})-1;
    }else{
      if(!Number.isInteger(index) || index<0 || index>=rows.length)return;
      if(action==='workout-template-remove'){
        if(rows.length<2)return;
        rows.splice(index,1);focusIndex=Math.min(index,rows.length-1);
      }else{
        if(!Number.isInteger(toIndex) || toIndex<0 || toIndex>=rows.length)return;
        const [row]=rows.splice(index,1);
        rows.splice(toIndex,0,row);focusIndex=toIndex;
      }
    }
    $('#tw-template-exercises').innerHTML=PlannerFitness.templateRowsHTML(model,rows.map(row=>row.exerciseId),rows);
    PlannerSearchableSelect.refresh(form);
    const addButton=form.querySelector('[data-action="workout-template-add"]');
    if(addButton)addButton.disabled=rows.length>=PlannerFitness.templateExerciseLimit;
    const focus=toIndex===undefined?form.querySelector(`#tw-workout-template-exercise-${focusIndex}-input`):
      form.querySelector(`[data-workout-drag="template"][data-index="${focusIndex}"]`);
    focus?.focus({preventScroll:true});positionEditor();
  }
  function resizeWorkoutTargetReps(field){
    const group=field.closest('[data-workout-drag-row]').querySelector('[data-template-target-reps]');
    const count=field.validity.valid?Number(field.value):0;
    let inputs=[...group.querySelectorAll('input')];
    if(count>inputs.length){
      const index=Number(field.name.slice('targetSets'.length));
      const reps=Array.from({length:count},(_,set)=>inputs[set]?.value ?? '');
      group.innerHTML=PlannerFitness.templateTargetRepsHTML(index,reps);
      inputs=[...group.querySelectorAll('input')];
    }
    group.hidden=count===0;
    inputs.forEach((input,index)=>{
      input.disabled=index>=count;
      input.closest('label').hidden=input.disabled;
    });
    positionEditor();
  }
  function openWorkoutPlanReplace(item,trigger){
    if(busy || !canOpenEditor())return;
    editor={type:'workout-plan-replace',kind:'fitness-plan',planItemId:item.id,date:today,exerciseId:item.exerciseId,trigger,anchor:trigger.getBoundingClientRect()};
    $('#tw-editor').innerHTML=`<div class="tw-editor-top"><h3 id="tw-editor-title">替换计划动作</h3><button type="button" class="tw-button tw-quiet" data-action="close" aria-label="关闭动作替换">×</button></div>${PlannerFitness.planReplaceFormHTML(model,item)}`;
    revealEditor();
    $('#tw-workout-replacement-exercise-input')?.focus({preventScroll:true});
  }
  function workoutSavePending(){
    if(!client.pendingCommand())return false;
    editorNotice('请先核对上次保存，再提交当前内容。');
    $('#tw-editor-notice').insertAdjacentHTML('beforeend',' <button type="button" class="tw-button" data-action="retry-save">核对上次保存</button>');
    return true;
  }
  function recoverWorkoutPlanEditor(command){
    const {type,payload,id}=command;
    if(editor.kind==='fitness-template' && ['workout.template.create','workout.template.update'].includes(type)){
      const template=PlannerFitness.templateFor(model,state.actor,payload.templateId || `workouttemplate:${id}`);
      if(!template || template.name!==payload.name || JSON.stringify(template.exerciseIds)!==JSON.stringify(payload.exerciseIds))return false;
      if(payload.targets && !payload.targets.every((target,index)=>{
        const saved=template.targets?.[index];
        if(saved?.sets!==target?.sets || saved?.reps!==target?.reps)return false;
        return !target || (target.repsBySet || Array(target.sets).fill(target.reps)).every((reps,set)=>(saved.repsBySet?.[set] ?? saved.reps)===reps);
      }))return false;
      Object.assign(editor,{type:'workout-template-update',templateId:template.id,baseline:JSON.stringify(template)});
      $('#tw-editor-title').textContent='编辑训练模板';
      return true;
    }
    if(editor.planItemId && type==='workout.create' && payload.planItemId===editor.planItemId){
      const item=PlannerFitness.planFor(model,state.actor,payload.date)?.items.find(item=>item.id===payload.planItemId);
      const entry=PlannerFitness.planItemEntry(model,state.actor,item);
      if(entry?.id!==`workout:${id}`)return false;
      Object.assign(editor,{type:'workout-update',entryId:entry.id,baseline:JSON.stringify(entry)});
      $('#tw-workout-form').insertAdjacentHTML('afterbegin',`<input type="hidden" name="entryId" value="${escape(entry.id)}">`);
      $('#tw-editor-title').textContent='修改训练记录';
      updateWorkoutPreview();return true;
    }
    if(editor.kind==='fitness-plan' && type==='workout.plan.replace' && payload.itemId===editor.planItemId){
      const item=todayWorkoutPlanItem(payload.itemId);
      if(item?.exerciseId!==payload.exerciseId || PlannerFitness.planItemEntry(model,state.actor,item))return false;
      editor.exerciseId=item.exerciseId;return true;
    }
    return false;
  }
  function openExerciseEditor(exercise,trigger,deleting=false,returnExercise=null){
    if(!canOpenEditor() || exercise?.deletedAt)return;
    editor={type:deleting?'exercise-delete':exercise?'exercise-update':'exercise-create',kind:'fitness',exerciseId:exercise?.id,baseline:exercise?JSON.stringify(exercise):null,trigger,anchor:trigger?.getBoundingClientRect(),...(returnExercise?{returnExercise}:{})};
    $('#tw-editor').innerHTML=`<div class="tw-editor-top"><h3 id="tw-editor-title">${deleting?'移除这个动作？':exercise?'编辑健身动作':'新增健身动作'}</h3><button type="button" class="tw-button tw-quiet" data-action="close" aria-label="关闭动作编辑">×</button></div>${deleting?`<form id="tw-exercise-delete-form"><p>“${escape(exercise.name)}”将从可选动作中移除，已有训练历史保留。</p><div class="tw-form-actions"><button type="submit" class="tw-button tw-danger">确认移除</button><button type="button" class="tw-button tw-quiet" data-action="close">保留动作</button></div><p class="tw-error" id="tw-form-error" role="alert" hidden></p></form>`:PlannerFitness.exerciseFormHTML(exercise)}`;
    if(returnExercise){
      const template=returnExercise.editor.kind==='fitness-template';
      $('#tw-exercise-form .tw-form-actions').insertAdjacentHTML('beforeend',`<button type="button" class="tw-button tw-quiet" data-action="workout-return-${template?'template':'record'}">${template?'返回训练模板':'返回训练记录'}</button>`);
      setFormValues($('#tw-exercise-form'),returnExercise.editor.quickExerciseDraft);
    }
    revealEditor();if(!deleting)$('#tw-exercise-form [name="name"]')?.focus({preventScroll:true});
  }
  function startQuickExercise(templateField=null){
    if(busy || !editor)return;
    if(templateField?editor.kind!=='fitness-template':editor.planItemId || !['workout-create','workout-update'].includes(editor.type))return;
    const form=templateField?templateField.form:$('#tw-workout-form');if(!form)return;
    if(client.pendingCommand()){editorNotice('请先核对上次保存，再添加动作。');$('#tw-editor-notice').insertAdjacentHTML('beforeend',' <button type="button" class="tw-button" data-action="retry-save">核对上次保存</button>');return;}
    const back={editor,values:Object.fromEntries(new FormData(form)),field:templateField?.name || 'exerciseId',epoch:sessionEpoch,actor:state.actor,scrollTop:$('#tw-editor').scrollTop};
    const entry=(model.workoutEntries || []).find(item=>item.id===editor.entryId);
    if(entry)back.entry=clone(entry);
    const trigger=editor.trigger;closeEditor();openExerciseEditor(null,trigger,false,back);
  }
  function resumeExerciseParent(createdExerciseId=null,keepDraft=true){
    const back=editor?.returnExercise;
    if(!back || busy && !createdExerciseId)return false;
    if(back.epoch!==sessionEpoch || back.actor!==state.actor){closeEditor();return false;}
    if(workoutSavePending())return false;
    const form=$('#tw-exercise-form');
    if(keepDraft && form && editorHasChanges())back.editor.quickExerciseDraft=Object.fromEntries(new FormData(form));
    else delete back.editor.quickExerciseDraft;
    const values={...back.values};
    if(createdExerciseId || back.createdExerciseId)values[back.field]=createdExerciseId || back.createdExerciseId;
    const initial=back.editor.initialValues;editor=back.editor;
    if(editor.kind==='fitness-template'){
      const rows=PlannerFitness.templateRowsDraft(values);
      $('#tw-editor').innerHTML=workoutTemplateEditorHTML({name:values.name},false,{exerciseIds:rows.map(row=>row.exerciseId),targets:rows});
      revealEditor();editor.initialValues=initial;
      $('#tw-editor').scrollTop=back.scrollTop;
      PlannerSearchableSelect.focus($(`#tw-workout-template-exercise-${back.field.slice('exercise'.length)}-input`));return true;
    }
    const entry={...(back.entry || {}),...values,...(editor.entryId?{id:editor.entryId}:{})};
    $('#tw-editor').innerHTML=workoutEditorHTML(entry);
    revealEditor();setFormValues($('#tw-workout-form'),values);editor.initialValues=initial;
    PlannerSearchableSelect.refresh($('#tw-workout-form'));
    updateWorkoutPreview();$('#tw-workout-form [name="weight"]')?.focus({preventScroll:true});return true;
  }
  function finishQuickExerciseCreation(command){
    if(command.type!=='exercise.create' || editor?.type!=='exercise-create' || !editor.returnExercise)return false;
    const exercise=(model.exercises || []).find(item=>item.id===`exercise:${command.id}`);if(!exercise)return false;
    const back=editor.returnExercise;back.createdExerciseId=exercise.id;
    const values=Object.fromEntries(new FormData($('#tw-exercise-form')));
    if(Object.entries(command.payload).every(([key,value])=>String(values[key] ?? '').trim()===value))resumeExerciseParent(exercise.id,false);
    else editorNotice(`动作已保存。可以继续保存当前输入，或返回${back.editor.kind==='fitness-template'?'训练模板':'训练记录'}。`);
    return true;
  }
  function updateWorkoutPreview(prefill=false){
    const form=$('#tw-workout-form');if(!form)return;
    const values=Object.fromEntries(new FormData(form));
    const location=PlannerFitness.dayLocation(model,state.actor,values.date);
    const locationOutput=$('#tw-workout-day-location');
    if(locationOutput)locationOutput.textContent=location || '未设置当天地点';
    if(prefill && editor?.type==='workout-create'){
      const last=PlannerFitness.validDate(values.date) && values.date<=today?PlannerFitness.latestEntry(model,state.actor,values.exerciseId,{beforeDate:values.date,excludeId:editor.entryId,location}):null;
      $('#tw-workout-sets').innerHTML=PlannerFitness.setRowsHTML(last?PlannerFitness.normalizeSets(last):[{weight:'',reps:''}]);
      editor.workoutSetsEdited=false;
    }
    const output=$('#tw-workout-preview');
    if(output)output.innerHTML=PlannerFitness.workoutPreviewHTML(model,Object.fromEntries(new FormData(form)),{actor:state.actor,owner:state.actor,today,excludeId:editor?.entryId});
    const addButton=form.querySelector('[data-action="workout-add-set"]');
    if(addButton)addButton.disabled=form.querySelectorAll('[data-workout-set]').length>=100;
    positionEditor();
  }
  function changeWorkoutSets(removeIndex=null){
    const form=$('#tw-workout-form');if(busy || !form || !editor?.type.startsWith('workout-'))return;
    const sets=Array.from(form.querySelectorAll('[data-workout-set]'),(row,index)=>({weight:form.elements.namedItem(`weight${index}`).value,reps:form.elements.namedItem(`reps${index}`).value}));
    if(removeIndex===null){
      if(sets.length>=100){editorError('一次训练最多记录 100 组。');return;}
      sets.push({...sets.at(-1)});
    }else{
      if(sets.length<=1 || !Number.isInteger(removeIndex) || removeIndex<0 || removeIndex>=sets.length)return;
      sets.splice(removeIndex,1);
    }
    editor.workoutSetsEdited=true;
    $('#tw-workout-sets').innerHTML=PlannerFitness.setRowsHTML(sets);
    updateWorkoutPreview();
    form.elements.namedItem(`weight${removeIndex===null?sets.length-1:Math.min(removeIndex,sets.length-1)}`)?.focus({preventScroll:true});
  }
  function selectFitnessDate(date){
    if(!PlannerFitness.validDate(date) || date>today){message='请选择今天或以前的有效日期。';$('#tw-feedback').textContent=message;const input=$('#tw-fitness-date');if(input)input.value=fitnessDate;return;}
    if(!canOpenEditor())return;
    fitnessDate=date;update('');$('#tw-fitness-date')?.focus({preventScroll:true});
  }
  function setFitnessLocationFilter(value){
    try{fitnessLocationFilter=PlannerFitness.locationFilterValue(PlannerFitness.locationFromFilterValue(value));return true;}
    catch{return false;}
  }
  function openDietEditor(entry,trigger,deleting=false){
    if(!canOpenEditor() || entry && (entry.owner!==state.actor || entry.deletedAt))return;
    const title=entry?PlannerDiet.resolveEntry(model,entry).name:'';
    editor={type:deleting?'diet-delete':entry?'diet-update':'diet-create',kind:'diet',entryId:entry?.id,baseline:entry?JSON.stringify(entry):null,trigger,anchor:trigger?.getBoundingClientRect()};
    $('#tw-editor').innerHTML=`<div class="tw-editor-top"><h3 id="tw-editor-title">${deleting?'删除这条饮食记录？':entry?'修改食量':'记录食量'}</h3><button type="button" class="tw-button tw-quiet" data-action="close" aria-label="关闭饮食编辑">×</button></div>${deleting?`<form id="tw-diet-delete-form"><input type="hidden" name="entryId" value="${escape(entry.id)}"><p>删除“${escape(title)}”后，将重新计算当天合计。</p><div class="tw-form-actions"><button type="submit" class="tw-button tw-danger">确认删除</button><button type="button" class="tw-button tw-quiet" data-action="close">保留记录</button></div><p class="tw-error" id="tw-form-error" role="alert" hidden></p></form>`:PlannerDiet.formHTML(entry,{date:dietDate,today,foods:model.foods || []})}`;
    revealEditor();if(!deleting){updateDietPreview();PlannerSearchableSelect.focus($('#tw-diet-food-select-input'));}
    if(!entry && !(model.foods || []).some(food=>!food.deletedAt))startQuickFood();
  }
  function setFormValues(form,values){
    for(const [key,value] of Object.entries(values || {})){const input=form.elements.namedItem(key);if(input)input.value=value;}
  }
  function startQuickFood(){
    if(busy || !editor || !['diet-create','diet-update'].includes(editor.type))return;
    const form=$('#tw-diet-form');if(!form)return;
    if(client.pendingCommand()){editorNotice('上一次保存的结果尚未确认，请先点击“核对上次保存”，再添加食材。');$('#tw-editor-notice').insertAdjacentHTML('beforeend',' <button type="button" class="tw-button" data-action="retry-save">核对上次保存</button>');return;}
    const returnDiet={editor,values:Object.fromEntries(new FormData(form)),epoch:sessionEpoch,actor:state.actor};
    const entry=editor.entryId?(model.dietEntries || []).find(item=>item.id===editor.entryId):null;
    returnDiet.entry=entry?clone(entry):null;
    const trigger=editor.trigger;closeEditor();openFoodEditor(null,trigger,false,returnDiet);
  }
  function resumeDietRecord(createdFoodId=null,keepFoodDraft=true){
    const previous=editor,returnDiet=previous?.returnDiet;
    if(!returnDiet || busy && !createdFoodId)return false;
    if(returnDiet.epoch!==sessionEpoch || returnDiet.actor!==state.actor){closeEditor();return false;}
    if(client.pendingCommand()){
      editorNotice('这项食材的保存结果尚未确认，请先核对上次保存，再返回饮食记录。');
      $('#tw-editor-notice').insertAdjacentHTML('beforeend',' <button type="button" class="tw-button" data-action="retry-save">核对上次保存</button>');return false;
    }
    const foodForm=$('#tw-food-form');
    if(keepFoodDraft && foodForm && editorHasChanges())returnDiet.editor.quickFoodDraft=Object.fromEntries(new FormData(foodForm));
    else delete returnDiet.editor.quickFoodDraft;
    const values={...returnDiet.values};
    if(createdFoodId || returnDiet.createdFoodId)values.foodId=createdFoodId || returnDiet.createdFoodId;
    const initialValues=returnDiet.editor.initialValues;
    editor=returnDiet.editor;
    const entry={...(returnDiet.entry || {}),...values,...(editor.entryId?{id:editor.entryId}:{})};
    $('#tw-editor').innerHTML=`<div class="tw-editor-top"><h3 id="tw-editor-title">${editor.entryId?'修改食量':'记录食量'}</h3><button type="button" class="tw-button tw-quiet" data-action="close" aria-label="关闭饮食编辑">×</button></div>${PlannerDiet.formHTML(entry,{date:values.date,today,foods:model.foods || []})}`;
    revealEditor();setFormValues($('#tw-diet-form'),values);editor.initialValues=initialValues;
    PlannerSearchableSelect.refresh($('#tw-diet-form'));
    updateDietPreview();$('#tw-diet-form [name="quantity"]')?.focus({preventScroll:true});return true;
  }
  function finishQuickFoodCreation(command){
    if(command.type!=='food.create' || editor?.type!=='food-create' || !editor.returnDiet)return false;
    const food=(model.foods || []).find(item=>item.id===`food:${command.id}`);
    if(!food){editorNotice('食材保存已确认，请刷新食材库核对后再返回记录。');return true;}
    editor.returnDiet.createdFoodId=food.id;
    const values=Object.fromEntries(new FormData($('#tw-food-form')));
    const matches=Object.entries(command.payload).every(([key,value])=>['baseAmount','servingAmount','carbs','protein','fat'].includes(key)?Number(values[key])===value:String(values[key] ?? '').trim()===value);
    if(matches)resumeDietRecord(food.id,false);
    else editorNotice('食材已保存。当前的新输入尚未保存，可以继续保存为另一项食材，或返回饮食记录；草稿会暂存。');
    return true;
  }
  function cancelEditor(){
    if(busy)return;
    if(editor?.returnExercise)resumeExerciseParent();else if(editor?.returnDiet)resumeDietRecord();else closeEditor(true);
  }
  function openFoodEditor(food,trigger,deleting=false,returnDiet=null){
    if(!canOpenEditor() || food?.deletedAt)return;
    editor={type:deleting?'food-delete':food?'food-update':'food-create',kind:'diet',foodId:food?.id,baseline:food?JSON.stringify(food):null,trigger,anchor:trigger?.getBoundingClientRect(),...(returnDiet?{returnDiet}:{})};
    $('#tw-editor').innerHTML=`<div class="tw-editor-top"><h3 id="tw-editor-title">${deleting?'移除这个食材？':food?'编辑食材':'添加食材'}</h3><button type="button" class="tw-button tw-quiet" data-action="close" aria-label="关闭食材编辑">×</button></div>${deleting?`<form id="tw-food-delete-form"><input type="hidden" name="foodId" value="${escape(food.id)}"><p>“${escape(food.name)}”将从可选食材中移除。已有饮食记录及营养计算会保留。</p><div class="tw-form-actions"><button type="submit" class="tw-button tw-danger">确认移除</button><button type="button" class="tw-button tw-quiet" data-action="close">保留食材</button></div><p class="tw-error" id="tw-form-error" role="alert" hidden></p></form>`:PlannerDiet.foodFormHTML(food)}`;
    revealEditor();
    if(returnDiet){
      $('#tw-editor-title').textContent='新建食材，继续记录';
      $('#tw-editor [data-action="close"]').setAttribute('aria-label','返回饮食记录');
      $('#tw-food-form .tw-form-actions').insertAdjacentHTML('beforeend','<button type="button" class="tw-button tw-quiet" data-action="diet-return-record">返回饮食记录</button>');
      setFormValues($('#tw-food-form'),returnDiet.editor.quickFoodDraft);
    }
    if(!deleting){updateFoodPreview();$('#tw-food-form [name="name"]')?.focus({preventScroll:true});}
  }
  function openFoodMerge(source,trigger){
    if(!source || source.deletedAt || !canOpenEditor())return;
    const targets=PlannerDiet.foodMergeTargets(model,source);
    if(!targets.length)return;
    editor={type:'food-merge',kind:'diet',foodId:source.id,baseline:JSON.stringify(source),
      targets:new Map(targets.map(food=>[food.id,JSON.stringify(food)])),trigger,anchor:trigger.getBoundingClientRect()};
    $('#tw-editor').innerHTML=`<div class="tw-editor-top"><h3 id="tw-editor-title">合并重复食材</h3><button type="button" class="tw-button tw-quiet" data-action="close" aria-label="关闭食材合并">×</button></div>${PlannerDiet.foodMergeFormHTML(source,targets)}`;
    revealEditor();$('#tw-food-merge-form select').focus({preventScroll:true});
  }
  function openGoalEditor(goal,trigger,deleting=false){
    if(!canOpenEditor() || goal && (goal.owner!==state.actor || goal.deletedAt))return;
    editor={type:deleting?'goal-delete':goal?'goal-update':'goal-create',kind:'diet',goalId:goal?.id,baseline:goal?JSON.stringify(goal):null,trigger,anchor:trigger?.getBoundingClientRect()};
    $('#tw-editor').innerHTML=`<div class="tw-editor-top"><h3 id="tw-editor-title">${deleting?'移除这套目标？':goal?'编辑目标预设':'新增目标预设'}</h3><button type="button" class="tw-button tw-quiet" data-action="close" aria-label="关闭目标编辑">×</button></div>${deleting?`<form id="tw-goal-delete-form"><input type="hidden" name="goalId" value="${escape(goal.id)}"><p>“${escape(goal.name)}”将从可选预设中移除。已经选择的每日目标会保留。</p><div class="tw-form-actions"><button type="submit" class="tw-button tw-danger">确认移除</button><button type="button" class="tw-button tw-quiet" data-action="close">保留目标</button></div><p class="tw-error" id="tw-form-error" role="alert" hidden></p></form>`:PlannerDiet.goalFormHTML(goal)}`;
    revealEditor();if(!deleting)$('#tw-goal-form [name="name"]')?.focus({preventScroll:true});
  }
  async function selectDietGoal(goalId){
    if(busy || dietOwner!==state.actor)return;
    const saved=await sendCommand('diet.goal.select',{date:dietDate,goalId:goalId || null},goalId?'当天目标已选择。':'当天目标已清除。');
    if(!saved && model)render();
  }
  function updateDietPreview(){
    const form=$('#tw-diet-form');if(!form)return;
    const values=Object.fromEntries(new FormData(form)),output=$('#tw-diet-calorie-preview');
    const original=editor?.entryId?(model.dietEntries || []).find(item=>item.id===editor.entryId):null;
    const food=(model.foods || []).find(item=>item.id===values.foodId) || (values.foodId && original?.foodId===values.foodId?original.foodSnapshot:null);
    if(!food){output.textContent='请先选择食材。';return;}
    const quantity=Number(values.quantity);
    if(!values.quantity || !Number.isFinite(quantity) || quantity<=0){output.textContent='请填写大于零的份数。';return;}
    const result=PlannerDiet.nutritionFor(food,quantity);
    output.textContent=`${Number((food.servingAmount*quantity).toFixed(3))} ${food.unit} · ${result.calories} kcal · 碳水 ${result.carbs} g · 蛋白质 ${result.protein} g · 脂肪 ${result.fat} g`;
  }
  function updateFoodLibrarySearch(input){
    foodSearch=input.value;
    const {summary,content}=PlannerDiet.foodSearchResults(model,foodSearch);
    $('#tw-food-count').textContent=summary;
    $('#tw-food-results').innerHTML=content;
  }
  function updateFoodPreview(){
    const form=$('#tw-food-form');if(!form)return;
    const values=Object.fromEntries(new FormData(form)),output=$('#tw-food-preview');
    const food={...values};for(const key of ['baseAmount','servingAmount','carbs','protein','fat'])food[key]=Number(values[key]);
    if(!food.baseAmount || !food.servingAmount || ['baseAmount','servingAmount','carbs','protein','fat'].some(key=>!Number.isFinite(food[key]) || food[key]<0)){output.textContent='填写基准用量、每份食用量与营养数据后显示计算结果。';return;}
    const result=PlannerDiet.nutritionFor(food,1);
    output.textContent=`1 份 = ${food.servingAmount} ${food.unit || '单位'} · ${result.calories} kcal · 碳水 ${result.carbs} g · 蛋白质 ${result.protein} g · 脂肪 ${result.fat} g`;
  }
  function selectDietDate(date){
    if(!PlannerDiet.validDate(date)){message='请选择有效日期。';$('#tw-feedback').textContent=message;const input=$('#tw-diet-date');if(input)input.value=dietDate;return;}
    dietDate=date;update('');$('#tw-diet-date')?.focus({preventScroll:true});
  }
  const dateOptions = () => weekDates().map(date=>`<option value="${date}">${formatDate(date)}</option>`).join('');
  function canOpenEditor() {
    if($('#tw-editor').hidden)return true;
    editorNotice('请先保存或取消正在编辑的内容。');return false;
  }
  function editorNotice(text) {
    const notice=$('#tw-editor-notice');if(notice){notice.textContent=text;notice.hidden=false;}
    positionEditor();$('#tw-editor input[name="title"]')?.focus({preventScroll:true});
  }
  function editorAnchorRect() {
    if(editor?.anchorSlot){
      const column=root.querySelector(`[data-day-column="${editor.anchorSlot.date}"]`);
      if(column){
        const rect=column.getBoundingClientRect(),range=calendarRange.end-calendarRange.start;
        return {left:rect.left,right:rect.right,top:rect.top+(editor.anchorSlot.start-calendarRange.start)/range*rect.height,bottom:rect.top+(editor.anchorSlot.end-calendarRange.start)/range*rect.height};
      }
    }
    return editor?.trigger?.isConnected?editor.trigger.getBoundingClientRect():editor?.anchor;
  }
  function positionEditor() {
    const panel=$('#tw-editor');if(!editor || panel.hidden)return;
    const viewport=window.visualViewport;
    const leftEdge=(viewport?.offsetLeft || 0)+12,topEdge=(viewport?.offsetTop || 0)+12;
    const width=viewport?.width || window.innerWidth,height=viewport?.height || window.innerHeight;
    panel.style.maxWidth=`${Math.max(0,width-24)}px`;panel.style.maxHeight=`${Math.max(0,height-24)}px`;
    const bounds=panel.getBoundingClientRect();
    const panelWidth=Math.min(bounds.width || 380,Math.max(0,width-24)),panelHeight=Math.min(bounds.height || panel.offsetHeight || 360,Math.max(0,height-24));
    const maxLeft=leftEdge+width-24-panelWidth,maxTop=topEdge+height-24-panelHeight;
    const anchor=editor.kind==='todo-report'?null:editorAnchorRect();
    let left=anchor?anchor.right+12:leftEdge+(width-24-panelWidth)/2;
    if(anchor && left>maxLeft)left=anchor.left-panelWidth-12;
    panel.style.left=`${Math.max(leftEdge,Math.min(left,maxLeft))}px`;
    panel.style.top=`${Math.max(topEdge,Math.min(anchor?anchor.top-8:topEdge+(height-24-panelHeight)/2,maxTop))}px`;
  }
  function paintEditorSelection() {
    root.querySelectorAll('.tw-editor-anchor-preview').forEach(element=>element.remove());
    if(editor?.kind!=='personal' || $('#tw-editor').hidden)return;
    const form=$('#tw-new-form');if(!form)return;
    const values=Object.fromEntries(new FormData(form));
    if(!values.start || !values.end || minutes(values.start)>=minutes(values.end))return;
    const column=root.querySelector(`[data-day-column="${values.date}"]`);if(!column)return;
    const start=Math.max(calendarRange.start,minutes(values.start)),end=Math.min(calendarRange.end,minutes(values.end));if(start>=end)return;
    const preview=document.createElement('div');preview.className=`tw-editor-anchor-preview personal-${state.actor.toLowerCase()}`;preview.setAttribute('aria-hidden','true');
    preview.style.top=`${(start-calendarRange.start)/(calendarRange.end-calendarRange.start)*100}%`;
    preview.style.height=`calc(${(end-start)/(calendarRange.end-calendarRange.start)*100}% - 4px)`;
    preview.innerHTML=`<strong>${escape(values.title.trim() || '我的安排')}</strong><span>${escape(values.start)}–${escape(values.end)}</span>`;column.append(preview);
  }
  function activityRows(events, notification=false){
    return events.map(event=>`<article class="tw-activity-row ${event.unread?'is-unread':''}"><p><strong>${escape(event.person)}</strong> ${escape(event.label)}</p><p>${escape(event.title)}</p>${event.previousTitle?`<p class="tw-label">原名称：${escape(event.previousTitle)}</p>`:''}${event.slotText?`<p class="tw-label">${escape(event.slotText)}</p>`:''}${event.previousSlotText?`<p class="tw-label">原时间：${escape(event.previousSlotText)}</p>`:''}<time>${escape(event.timeText)}${event.legacy?' · 历史记录':''}</time>${notification && event.wishId?`<button type="button" class="tw-button tw-quiet" data-action="wish-detail" data-id="${escape(event.wishId)}">查看愿望与历史 →</button>`:''}</article>`).join('');
  }
  function paintActivityEditor(){
    if(!editor || !['wish-detail','notifications'].includes(editor.type))return;
    const notification=editor.type==='notifications';
    const wish=!notification && model.wishes.find(w=>w.id===editor.wishId);
    const history=notification?null:PlannerActivity.history(model,editor.wishId);
    const feed=notification?PlannerActivity.notifications(model,state.actor):null;
    const logs=notification?feed.events:history.logs;
    const title=notification?'对方动态':'愿望详情';
    $('#tw-editor').innerHTML=`<div class="tw-editor-top"><h3 id="tw-editor-title">${title}</h3><button type="button" class="tw-button tw-quiet" data-action="close" aria-label="关闭详情">×</button></div><div class="tw-activity-body">${notification?`<p class="tw-note">对方成功保存的操作会显示在这里。</p><button type="button" class="tw-button" data-action="read-notifications" ${feed.unread?'':'disabled'}>全部标为已读${feed.unread?' · '+feed.unread:''}</button>`:`<h4>${escape(wish?.title || '已保存的愿望')}</h4><p class="tw-label">${escape(PlannerActivity.who(wish?.owner))} 创建${wish?.deletedAt?' · 已从愿望列表移除':''}</p>${wish?.note?`<p class="tw-description">${escape(wish.note)}</p>`:''}<h4>历史操作</h4>${history.incomplete?'<p class="tw-note">早期记录未保存全部操作，缺失的时间或操作者会明确标注。</p>':''}`}${logs.length?activityRows(logs.slice(0,editor.limit),notification):'<p class="tw-note">暂时没有操作动态。</p>'}${logs.length>editor.limit?'<button type="button" class="tw-button" data-action="more-activity">查看更早记录</button>':''}</div><p id="tw-editor-notice" class="tw-editor-notice" role="status" hidden></p>`;
  }
  function paintRequirementsList(){
    const list=$('#tw-requirements-list');if(!list)return;
    const entries=(model.requirements || []).slice().reverse().sort((a,b)=>Date.parse(b.createdAt)-Date.parse(a.createdAt));
    list.innerHTML=entries.length?entries.map(entry=>`<article class="tw-requirement" data-requirement="${escape(entry.id)}"><p>${escape(entry.content)}</p><div class="tw-label"><span>${escape(PlannerActivity.who(entry.author))}</span><time datetime="${escape(entry.createdAt)}">${escape(new Date(entry.createdAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}))}</time></div></article>`).join(''):'<div class="tw-empty">还没有收集到需求<p>一句话也好，一段话也好，先记下来。</p></div>';
  }
  function openRequirements(trigger){
    if(!canOpenEditor())return;
    editor={type:'requirements',kind:'requirements',trigger,anchor:trigger.getBoundingClientRect()};
    $('#tw-editor').innerHTML=`<div class="tw-editor-top"><h3 id="tw-editor-title">需求池</h3><button type="button" class="tw-button tw-quiet" data-action="close" aria-label="关闭需求池">×</button></div><p class="tw-note">关于一起安排的想法，随手记在这里。</p><form id="tw-requirement-form"><label class="tw-field">想加什么、想改哪里<textarea name="content" required maxlength="2000" placeholder="一句话或一段话都可以">${escape(requirementDraft)}</textarea></label><div class="tw-form-actions"><button type="submit" class="tw-button tw-primary">收集需求</button><span>提交人和时间会自动记下</span></div></form><p id="tw-editor-notice" class="tw-editor-notice" role="status" hidden></p><div id="tw-requirements-list" aria-label="已收集的需求"></div>`;
    paintRequirementsList();revealEditor();$('#tw-requirement-form textarea').focus({preventScroll:true});
  }
  function openActivity(type,wishId,trigger){
    if(editor && !['wish-detail','notifications','event-detail'].includes(editor.type) && !canOpenEditor())return;
    const anchor=trigger?.getBoundingClientRect();closeEditor();editor={type,kind:'activity',wishId,limit:20,trigger,anchor};paintActivityEditor();revealEditor();
  }
  const materialWishStatuses=['waiting','purchased','dismissed'];
  function materialWishById(id){
    return (model?.materialWishes || []).find(item=>item.id===id && item.owner===state.actor);
  }
  function openMaterialWishEditor(item,trigger){
    editor={kind:'material-wish',materialWishId:item?.id,baseline:item?JSON.stringify(item):null,trigger,anchor:trigger.getBoundingClientRect()};
    $('#tw-editor').innerHTML=`<div class="tw-editor-top"><h3 id="tw-editor-title">${item?'编辑物料':'加入物料心愿单'}</h3><button type="button" class="tw-button tw-quiet" data-action="close" aria-label="关闭心愿编辑">×</button></div>
      <form id="tw-material-wish-form">${PlannerMaterialWishes.formHTML(item)}<p id="tw-form-error" class="tw-error" role="alert" hidden></p><div class="tw-form-actions"><button type="submit" class="tw-button tw-primary">${item?'保存修改':'加入心愿单'}</button><button type="button" class="tw-button" data-action="close">取消</button></div></form>`;
    revealEditor();
  }
  function finishMaterialWishSave(){
    if(!editor.materialWishId)materialWishStatus='waiting';
    closeEditor(true);
  }
  async function handleMaterialWishAction(button){
    if(busy || !canOpenEditor())return;
    const {action,id,status}=button.dataset;
    if(action==='material-wish-add'){openMaterialWishEditor(null,button);return;}
    if(action==='material-wish-view' && materialWishStatuses.includes(status)){
      materialWishStatus=status;update('');
      $(`[data-action="material-wish-view"][data-status="${status}"]`)?.focus({preventScroll:true});return;
    }
    const item=materialWishById(id);
    if(!item)return;
    if(action==='material-wish-edit'){openMaterialWishEditor(item,button);return;}
    if(action==='material-wish-status' && materialWishStatuses.includes(status) && item.status!==status){
      if(client?.pendingCommand()){message='请先核对上次保存，再修改状态。';$('#tw-feedback').textContent=message;return;}
      await sendCommand('materialWish.setStatus',{id,status},'物料状态已更新。',()=>queueMicrotask(()=>{
        $(`[data-action="material-wish-view"][data-status="${materialWishStatus}"]`)?.focus({preventScroll:true});
      }));
    }
  }
  function revealEditor() {
    const panel=$('#tw-editor');panel.dataset.kind=editor.kind;panel.hidden=false;
    PlannerSearchableSelect.refresh(panel);
    if(!panel.querySelector('#tw-editor-notice'))panel.insertAdjacentHTML('beforeend','<p id="tw-editor-notice" class="tw-editor-notice" role="status" hidden></p>');
    const form=panel.querySelector('form');editor.initialValues=editor.kind==='todo-pick'?todoPickerDraft():form?Object.fromEntries(new FormData(form)):{};
    positionEditor();paintEditorSelection();
    ($('#tw-editor input[name="title"]') || panel.querySelector('button'))?.focus({preventScroll:true});
  }
  function newEditor(personalSlot = null, wish = null, trigger = null, anchorSlot = null, offerWish = null) {
    if(!canOpenEditor())return;
    const personal=Boolean(personalSlot);
    const available=PlannerView.projectLibrary(model,state.actor,state.weekStart).filter(w=>!w.history.some(r=>r.proposal || r.confirmed));
    if(wish && (wish.owner!==state.actor || wish.deletedAt))return;
    editor={scheduleWish:offerWish?.id || '',type:wish?'wish-edit':'new',kind:personal?'personal':'wish',trigger,anchor:trigger?.getBoundingClientRect(),anchorSlot,wishId:wish?.id,baseline:wish?{title:wish.title,note:wish.note,duration:wish.duration}:null};
    const durations=[...new Set([.5,1,1.5,2,3,4,6,8,wish?.duration || 2])].sort((a,b)=>a-b);
    $('#tw-editor').innerHTML=`<div class="tw-editor-top"><h3 id="tw-editor-title">${personal?'安排一件事':wish?'编辑愿望':'记一个愿望'}</h3><button class="tw-button tw-quiet cursor-interaction" type="button" data-action="close" aria-label="关闭编辑">×</button></div>
      <form id="tw-new-form"><input type="hidden" name="kind" value="${personal?'personal':'shared'}">${personal?`<label class="tw-field tw-full">参与人<select name="participants"><option value="personal">仅自己</option><option value="both" ${offerWish?'selected':''}>两个人</option></select></label><label class="tw-field tw-full">事项来源<select name="sourceWish"><option value="">新建事项</option>${available.map(w=>`<option value="${escape(w.id)}" ${w.id===offerWish?.id?'selected':''}>${escape(w.title)}</option>`).join('')}</select></label>`:''}${wish?`<input type="hidden" name="wishId" value="${escape(wish.id)}">`:''}<div class="tw-form-grid">
      <label class="tw-field tw-full tw-title-field">${personal?'要做什么':'想做什么'}<input name="title" required maxlength="120" value="${escape(wish?.title || offerWish?.title || '')}" placeholder="${personal?'添加标题':'比如，一起去爬山'}"></label>
      ${personal?`<label class="tw-field tw-full" id="tw-shared-note" hidden>备注 · 选填<textarea name="note" maxlength="2000"></textarea></label><label class="tw-field tw-full">日期<select name="date">${dateOptions()}</select></label><label class="tw-field">开始时间<input name="start" type="time" value="${escape(personalSlot.start)}" required></label><label class="tw-field">结束时间<input name="end" type="time" value="${escape(personalSlot.end)}" required></label>`:
      `<label class="tw-field">预计时长<select name="duration">${durations.map(value=>`<option value="${value}" ${value===(wish?.duration || 2)?'selected':''}>${value} 小时</option>`).join('')}</select></label><label class="tw-field tw-full">补充想法<textarea name="note" maxlength="2000" placeholder="为什么想做，有没有特别在意的地方">${escape(wish?.note || '')}</textarea></label>`}
      ${personal?`<label class="tw-full tw-calendar-sport-switch"><input type="checkbox" name="markSport" value="yes" aria-controls="tw-new-sport-kind tw-new-sport-fields">标记运动</label><label class="tw-field tw-full" id="tw-new-sport-kind" hidden>运动类型<select name="sportKind" aria-controls="tw-new-sport-fields" disabled>${calendarSportOptions('')}</select></label><fieldset class="tw-full tw-calendar-sport-entry" id="tw-new-sport-fields" aria-label="运动详情" hidden disabled></fieldset>`:''}
      </div><div class="tw-error" id="tw-form-error" role="alert" hidden></div><div class="tw-form-actions">${personal?'<button type="button" class="tw-button tw-primary" data-action="save-new-sport" hidden>保存日程和运动记录</button>':''}<button class="tw-button tw-primary cursor-interaction" type="button" data-action="save-new" id="tw-new-submit">${personal?(offerWish?'向'+names[other()]+'提议':'保存我的安排'):wish?'保存修改':'存进愿望清单'}</button><span>${personal?'个人日程直接保存；共同日程由对方确认事项与时间':wish?'已提上日程的内容与确认记录保留原样':'先存想法，提到所选周后再请对方回应'}</span></div></form>`;
    if(personal){
      $('#tw-new-form [name="date"]').value=personalSlot.date;
      const choice=$('#tw-new-form [name="participants"]');
      choice.value=offerWish?'both':sessionStorage.getItem('together.participants') || 'personal';
      $('#tw-shared-note').hidden=choice.value!=='both';
      if(offerWish)$('#tw-new-form [name="note"]').value=offerWish.note || '';
      updateNewCalendarSportFields();
    }
    revealEditor();
  }
  function personalEditor(date,start,end = Math.min(start+60,calendarRange.end,1439),trigger = null) {
    if(!validDate(date) || !inWindow(date) || start<calendarRange.start || end>calendarRange.end || start>=end)return;
    picked=null;focusedEvent=null;
    newEditor({date,start:timeString(start),end:timeString(end)},null,trigger,{date,start,end});
  }
  function deleteWishEditor(wish,trigger = null) {
    if(!canOpenEditor() || wish.owner!==state.actor || wish.deletedAt)return;
    editor={type:'wish-delete',kind:'delete',trigger,anchor:trigger?.getBoundingClientRect(),wishId:wish.id};
    $('#tw-editor').innerHTML=`<div class="tw-editor-top"><h3 id="tw-editor-title">删除这个愿望？</h3><button type="button" class="tw-button tw-quiet cursor-interaction" data-action="close" aria-label="关闭删除确认">×</button></div><form id="tw-delete-form"><input type="hidden" name="wishId" value="${escape(wish.id)}"><p>“${escape(wish.title)}”会从愿望清单隐藏，记录仍会保留。已经提到日程的讨论和安排会保留。</p><div class="tw-form-actions"><button type="button" class="tw-button tw-danger cursor-interaction" data-action="confirm-delete">确认删除</button><button type="button" class="tw-button tw-quiet cursor-interaction" data-action="close">保留愿望</button></div></form>`;
    revealEditor();$('#tw-delete-form [data-action="close"]').focus({preventScroll:true});
  }
  const calendarSportKinds=['run','strength','swim','badminton'];
  function calendarSportOptions(selected){
    return `<option value="" disabled${selected?'':' selected'}>选择运动</option>${calendarSportKinds.map(kind=>`<option value="${kind}"${selected===kind?' selected':''}>${escape(PlannerCalendarSports.label(kind))}</option>`).join('')}`;
  }
  function showCalendarSportFields(fields,kind,canRecord,message,noteName='note'){
    const selected=calendarSportKinds.includes(kind);
    const mode=canRecord?'record':message;
    fields.hidden=!selected;
    if(fields.dataset.kind===kind && fields.dataset.mode===mode)return;
    const note=fields.querySelector('textarea')?.value;
    fields.dataset.kind=kind;fields.dataset.mode=mode;
    fields.innerHTML=canRecord
      ? `${kind==='strength'?'<p class="tw-note">力量训练会关联到当天的训练明细。</p>':''}${PlannerCalendarSports.formHTML({kind,note},{noteName})}`
      : selected?`<p class="tw-note">${escape(message)}</p>`:'';
  }
  function updateNewCalendarSportFields(){
    const form=$('#tw-new-form');
    const marked=form.elements.markSport.checked;
    const choice=form.elements.sportKind;
    const fields=$('#tw-new-sport-fields');
    $('#tw-new-sport-kind').hidden=!marked;
    choice.disabled=!marked;choice.required=marked;
    const selected=marked && calendarSportKinds.includes(choice.value);
    const shared=form.elements.participants.value==='both';
    const canRecord=selected && !shared && form.elements.date.value<=today;
    fields.disabled=!canRecord;
    if(marked)showCalendarSportFields(fields,choice.value,canRecord,shared?'共同日程确认后可填写实际数据。':'现在可以先保存标记，运动当天再填写实际数据。','sportNote');
    else fields.hidden=true;
    const record=form.querySelector('[data-action="save-new-sport"]');
    const save=$('#tw-new-submit');
    record.hidden=!canRecord;record.type=canRecord?'submit':'button';
    save.classList.toggle('tw-primary',!canRecord);
    save.textContent=shared?'向'+names[other()]+'提议':selected?(canRecord?'保存日程和标记':'保存我的安排'):'保存我的安排';
  }
  function calendarSportSource(event){
    if(event?.kind==='personal' && event.owner===state.actor)return {sourceType:'personal',sourceId:event.id};
    if(event?.kind==='shared' && event.roundId)return {sourceType:'shared',sourceId:event.roundId};
    return null;
  }
  function calendarSportForEvent(event){
    const source=calendarSportSource(event) || (event?.kind==='proposal' && event.roundId?{sourceType:'shared',sourceId:event.roundId}:null);
    return source && PlannerCalendarSports.find(model,state.actor,source.sourceType,source.sourceId);
  }
  function calendarSportDetailsHTML(event){
    const canMark=Boolean(calendarSportSource(event));
    const sport=calendarSportForEvent(event);
    if(!canMark && !sport)return '';
    const mark=!canMark || sport?.recordedAt?'':`<button type="button" class="tw-button ${sport?'tw-quiet':''}" data-action="calendar-sport-mark">${sport?'修改运动类型':'标记运动'}</button>`;
    return `<section class="tw-calendar-sport" aria-label="日程运动">${sport?PlannerCalendarSports.detailHTML(sport,{today,hasSource:true}):''}${mark}</section>`;
  }
  function eventDetailsEditor(event,trigger) {
    if(!canOpenEditor())return;
    editor={type:'event-detail',kind:'detail',eventKey:event.eventKey,trigger,anchor:trigger.getBoundingClientRect()};
    const source=sourceInfo(event.sourceKey);
    const proposal=event.kind==='proposal'?state.wishes.find(wish=>wish.id===event.id):null;
    $('#tw-editor').innerHTML=`<div class="tw-editor-top"><h3 id="tw-editor-title">${event.kind==='proposal'?'时间提议':'日程详情'}</h3><button type="button" class="tw-button tw-quiet cursor-interaction" data-action="close" aria-label="关闭日程详情">×</button></div>
      ${proposal?queueHTML(proposal):`<div class="tw-event-popover"><h4>${escape(event.title)}</h4><p>${formatDate(event.date)}</p><div class="tw-event-popover-time"><span>${escape(event.start)}</span><span aria-hidden="true">→</span><span>${escape(event.end)}</span></div><p>${event.kind==='shared'?'双方已确认':names[event.owner]+'的个人安排'}</p>${source?`<button type="button" class="tw-button tw-primary cursor-interaction" data-action="pick" data-source="${escape(event.sourceKey)}">${event.kind==='shared'?'调整共同时间':'调整我的时间'}</button>`:''}</div>`}${calendarSportDetailsHTML(event)}${source?`<div class="tw-actions">${event.kind!=='personal'?`<button type="button" class="tw-button tw-quiet" data-action="wish-detail" data-id="${escape(event.id)}">愿望详情与历史</button>`:''}<button type="button" class="tw-button cursor-interaction" data-action="edit-calendar" data-event-key="${escape(event.eventKey)}">编辑日程</button><button type="button" class="tw-button tw-danger cursor-interaction" data-action="delete-calendar" data-event-key="${escape(event.eventKey)}">${event.kind==='personal'?'删除日程':'取消日程，放回愿望'}</button></div>`:''}`;
    revealEditor();
  }
  function openCalendarSportMark(event){
    const source=calendarSportSource(event);
    const sport=calendarSportForEvent(event);
    if(!source || sport?.recordedAt)return;
    const {trigger,anchor}=editor;
    closeEditor();
    editor={type:'sport-mark',kind:'calendar-sport',eventKey:event.eventKey,date:event.date,source,trigger,anchor,sportId:sport?.id,sportKind:sport?.kind};
    $('#tw-editor').innerHTML=`<div class="tw-editor-top"><h3 id="tw-editor-title">标记运动</h3><button type="button" class="tw-button tw-quiet" data-action="close" aria-label="关闭运动标记">×</button></div>
      <form id="tw-calendar-sport-mark-form"><p class="tw-sport-context">${escape(event.title)} · ${formatDate(event.date)}</p><label class="tw-field">运动类型<select name="kind" required aria-controls="tw-calendar-sport-mark-fields">${calendarSportOptions(sport?.kind)}</select></label><div class="tw-calendar-sport-entry" id="tw-calendar-sport-mark-fields" hidden></div><p id="tw-form-error" class="tw-error" role="alert" hidden></p><div class="tw-form-actions"><button type="button" class="tw-button tw-primary" data-action="calendar-sport-save-new" hidden>保存运动记录</button><button type="submit" class="tw-button tw-primary" data-action="calendar-sport-save-mark" formnovalidate>保存标记</button><button type="button" class="tw-button" data-action="close">取消</button></div></form>`;
    const kindControl=$('#tw-calendar-sport-mark-form select');
    updateCalendarSportMarkFields(kindControl.value);
    revealEditor();kindControl.focus({preventScroll:true});
  }
  function updateCalendarSportMarkFields(kind){
    const selected=calendarSportKinds.includes(kind);
    const canRecord=selected && editor.date<=today;
    const record=$('[data-action="calendar-sport-save-new"]');
    const mark=$('[data-action="calendar-sport-save-mark"]');
    showCalendarSportFields($('#tw-calendar-sport-mark-fields'),kind,canRecord,'现在可以先保存标记，运动当天再填写实际数据。');
    record.hidden=!canRecord;
    record.type=canRecord?'submit':'button';
    mark.textContent=canRecord?'仅保存标记':'保存标记';
    mark.classList.toggle('tw-primary',!canRecord);
    $('#tw-form-error').hidden=true;
    positionEditor();
  }
  function calendarSportById(id){
    return (model?.calendarSports || []).find(sport=>sport.id===id && sport.owner===state.actor && !sport.deletedAt);
  }
  function openCalendarSportRecord(id,trigger,removing){
    const raw=calendarSportById(id);
    const row=raw && PlannerCalendarSports.find(model,state.actor,raw.sourceType,raw.sourceId);
    if(!row || (!removing && row.date>today) || (editor?.kind!=='detail' && !canOpenEditor()))return;
    const eventKey=editor?.kind==='detail'?editor.eventKey:null;
    const anchor=eventKey?editor.anchor:trigger.getBoundingClientRect();
    const origin=eventKey?editor.trigger:trigger;
    closeEditor();
    editor={type:removing?'sport-remove':'sport-record',kind:'calendar-sport',sportId:id,baseline:JSON.stringify(raw),date:row.date,eventKey,trigger:origin,anchor};
    const title=removing?'移除运动':row.recordedAt?'编辑运动记录':'记录运动';
    const fields=removing?`<p>确认移除「${escape(row.title)}」的${row.recordedAt?'运动记录':'运动标记'}？</p>`:PlannerCalendarSports.formHTML(row);
    $('#tw-editor').innerHTML=`<div class="tw-editor-top"><h3 id="tw-editor-title">${title}</h3><button type="button" class="tw-button tw-quiet" data-action="close" aria-label="关闭运动编辑">×</button></div>
      <form id="${removing?'tw-calendar-sport-remove-form':'tw-calendar-sport-form'}"><p class="tw-sport-context">${escape(PlannerCalendarSports.label(row.kind))} · ${escape(row.date)}</p>${fields}<p id="tw-form-error" class="tw-error" role="alert" hidden></p><div class="tw-form-actions"><button type="submit" class="tw-button ${removing?'tw-danger':'tw-primary'}">${removing?'确认移除':'保存运动记录'}</button><button type="button" class="tw-button" data-action="close">取消</button></div></form>`;
    revealEditor();
    $(removing?'#tw-calendar-sport-remove-form [data-action="close"]':'#tw-calendar-sport-form input, #tw-calendar-sport-form textarea')?.focus({preventScroll:true});
  }
  function finishCalendarSportSave(){
    const eventKey=editor?.eventKey;
    closeEditor(!eventKey);
    if(eventKey)queueMicrotask(()=>{
      if(activePage!=='planner' || !$('#tw-editor').hidden)return;
      const event=allCalendarEvents().find(item=>item.eventKey===eventKey);
      const button=[...root.querySelectorAll('[data-action="event-detail"]')].find(item=>item.dataset.eventKey===eventKey);
      if(!event || !button)return;
      focusedEvent=eventKey;syncCalendarSelection();eventDetailsEditor(event,button);
    });
  }
  function calendarEditor(event,trigger,deleting=false) {
    const originalSource=sourceInfo(event.sourceKey);if(!originalSource)return;
    closeEditor(true);
    editor={type:deleting?'calendar-delete':'calendar-edit',kind:'calendar',event:clone(event),roundBaseline:event.kind!=='personal'?JSON.stringify(originalSource.record):null,trigger,anchor:trigger?.getBoundingClientRect()};
    const personal=event.kind==='personal';
    const action=deleting?(personal?'删除日程':'取消共同日程'):(personal?'编辑我的日程':'修改共同日程');
    $('#tw-editor').innerHTML=`<div class="tw-editor-top"><h3 id="tw-editor-title">${action}</h3><button type="button" class="tw-button tw-quiet" data-action="close" aria-label="关闭编辑">×</button></div><form id="tw-calendar-form">
      ${deleting?`<p>「${escape(event.title)}」${personal?'将从日历移除，保留删除记录。':'将从共同日历取消，愿望保留，历史安排会留存。'}</p>`:`<div class="tw-form-grid"><label class="tw-field tw-full">事项<input name="title" required maxlength="120" value="${escape(event.title)}"></label><label class="tw-field tw-full">日期<input type="date" name="date" required min="${state.weekStart}" max="${addDays(state.weekStart,6)}" value="${event.date}"></label><label class="tw-field">开始<input name="start" type="time" required value="${event.start}"></label><label class="tw-field">结束<input name="end" type="time" required value="${event.end}"></label></div>${personal?'':`<label class="tw-field tw-full">备注<textarea name="note" maxlength="2000">${escape(originalSource.record.proposal?.content?.note ?? originalSource.record.note ?? '')}</textarea></label>`}${personal?'':`<p class="tw-note">${event.kind==='shared'?'已确认的共同日程改时间直接生效，仅通知对方。':'此邀请尚未确认，改时间后仍需对方确认。'}改名称和备注直接保存。</p>`}`}
      <div id="tw-form-error" class="tw-error" role="alert" hidden></div><div class="tw-actions"><button type="button" class="tw-button ${deleting?'tw-danger':'tw-primary'}" data-action="save-calendar">${deleting?'确认'+action:personal || event.kind==='shared'?'保存修改':'提交修改提议'}</button><button type="button" class="tw-button" data-action="close">取消</button></div></form>`;
    revealEditor();
  }
  function openSchedule(wish) {
    if(!wish.inWeek || !agreed(wish))return;
    const targetWeek=wishWeek(wish);
    const changed=targetWeek && targetWeek!==state.weekStart;
    if(changed){state.weekStart=targetWeek;project();wish=state.wishes.find(item=>item.id===wish.id);render(true);}
    if(!wish.proposal && !wish.confirmed){chooseSource(`w:${wish.id}`);return;}
    closeEditor();picked=null;state.tab='weekend';
    focusedEvent=`${wish.proposal?'proposal':'shared'}:${wish.id}`;
    message=wish.proposal?'已定位时间提议，请在时间窗口查看和回应。':'已定位双方确认的时间安排。';
    refreshTaskPane();persist();
    const target=Array.from(root.querySelectorAll('[data-event-key]')).find(el=>el.dataset.eventKey===focusedEvent);
    if(target){target.focus({preventScroll:true});target.scrollIntoView({behavior:'auto',block:'nearest'});}
  }
  function chooseSource(key){
    const source=sourceInfo(key);if(!source)return;
    closeEditor();picked=key;focusedEvent=null;state.tab='weekend';
    message=`已选“${source.title}”，请在时间窗口点选开始时间。`;
    refreshTaskPane();persist();
    const slot=root.querySelector('[data-action="time-slot"]');
    if(slot)slot.focus({preventScroll:true});
  }
  function clearDragUI(final = true){
    root.querySelectorAll('.tw-drop-preview').forEach(el=>el.hidden=true);
    if(final){root.querySelectorAll('.is-dragging').forEach(el=>el.classList.remove('is-dragging'));lastDrop=null;}
  }
  function dropTarget(column,clientY){
    const source=sourceInfo(dragKey);if(!source)return null;
    const rect=column.getBoundingClientRect();
    const halfHourHeight=rect.height/((calendarRange.end-calendarRange.start)/30);
    const start=calendarRange.start+Math.round((clientY-rect.top-dragOffset)/halfHourHeight)*30;
    const end=start+source.duration;
    const slot={date:column.dataset.dayColumn,start:timeString(Math.max(0,start)),end:timeString(end)};
    const issue=start<calendarRange.start || end>calendarRange.end || end>1439?'请把整件事放在当天显示的时间范围内。':slotIssue(source,slot);
    return {key:source.key,source,slot,start,issue};
  }
  function showDragPreview(column,clientY){
    const target=dropTarget(column,clientY);if(!target)return;
    clearDragUI(false);lastDrop=target;
    const preview=column.querySelector('.tw-drop-preview');
    preview.hidden=false;preview.classList.toggle('is-conflict',Boolean(target.issue));
    preview.classList.toggle('personal-a',target.source.kind==='personal' && target.source.record.owner==='A');
    preview.classList.toggle('personal-b',target.source.kind==='personal' && target.source.record.owner==='B');
    const range=calendarRange.end-calendarRange.start;
    preview.style.top=`${Math.max(0,(target.start-calendarRange.start)/range*100)}%`;
    preview.style.height=`calc(${Math.min(target.source.duration,calendarRange.end-Math.max(calendarRange.start,target.start))/range*100}% - 4px)`;
    preview.innerHTML=`<strong>${escape(target.source.title)}</strong><span>${target.slot.start}–${target.slot.end}</span>${target.issue?`<span>${escape(target.issue)}</span>`:`<span>${target.source.kind==='personal'?'放下后保存我的安排':'放下后提出这个时间'}</span>`}`;
  }
  function resizeSlot(resize,x,y) {
    const rect=resize.column.getBoundingClientRect();
    if(x<rect.left || x>rect.right || y<rect.top || y>rect.bottom)return null;
    const minute=calendarRange.start+Math.round((y-rect.top)/rect.height*(calendarRange.end-calendarRange.start)/30)*30;
    const start=resize.edge==='start'?minute:minutes(resize.event.start);
    const end=resize.edge==='end'?minute:minutes(resize.event.end);
    if(start<0 || end>1439 || end<=start)return null;
    return {date:resize.event.date,start:timeString(start),end:timeString(end)};
  }
  function paintResize(resize,slot) {
    clearDragUI(false);if(!slot)return;
    const preview=resize.column.querySelector('.tw-drop-preview');
    const issue=slotIssue(resize.source,slot);
    preview.hidden=false;preview.classList.toggle('is-conflict',Boolean(issue));
    preview.classList.toggle('personal-a',resize.event.kind==='personal' && resize.event.owner==='A');
    preview.classList.toggle('personal-b',resize.event.kind==='personal' && resize.event.owner==='B');
    const range=calendarRange.end-calendarRange.start;
    preview.style.top=`${(minutes(slot.start)-calendarRange.start)/range*100}%`;
    preview.style.height=`calc(${(minutes(slot.end)-minutes(slot.start))/range*100}% - 4px)`;
    preview.innerHTML=`<strong>${escape(resize.event.title)}</strong><span>${slot.start}–${slot.end}</span><span>${escape(issue || (resize.event.kind==='personal'?'松开保存':'松开提出新时间，原约定继续有效'))}</span>`;
  }
  function finishPointer(){
    finishTodoBreakDrag();
    finishTodoSlotDrag();
    finishWorkoutDrag();
    if(calendarResize?.element.hasPointerCapture(calendarResize.pointerId))calendarResize.element.releasePointerCapture(calendarResize.pointerId);
    calendarResize=null;
    const drag=pointerDrag;
    if(drag){
      drag.element.draggable=true;
      if(drag.element.hasPointerCapture(drag.pointerId))drag.element.releasePointerCapture(drag.pointerId);
    }
    if(calendarSelection?.element.hasPointerCapture(calendarSelection.pointerId))calendarSelection.element.releasePointerCapture(calendarSelection.pointerId);
    calendarSelection=null;
    pointerDrag=null;clearDragUI();dragKey=null;dragOffset=0;
    root.classList.remove('tw-pointer-dragging');
  }
  root.addEventListener('dragstart',event=>event.preventDefault());
  function selectedCalendarRange(selection,clientX,clientY) {
    const hit=root.ownerDocument.elementFromPoint(clientX,clientY);
    const column=hit && hit.closest('[data-day-column]');
    if(!column || column!==selection.column)return null;
    const rect=column.getBoundingClientRect();
    if(clientY<rect.top || clientY>=rect.bottom)return null;
    const step=rect.height/((calendarRange.end-calendarRange.start)/30);
    const current=calendarRange.start+Math.floor((clientY-rect.top)/step)*30;
    return {date:selection.date,start:Math.min(selection.start,current),end:Math.min(Math.max(selection.start,current)+30,calendarRange.end,1439)};
  }
  function previewCalendarRange(selection,slot) {
    clearDragUI(false);if(!slot)return;
    const preview=selection.column.querySelector('.tw-drop-preview');
    const value={date:slot.date,start:timeString(slot.start),end:timeString(slot.end)};
    const issue=conflict(value,[state.actor]);
    preview.hidden=false;
    preview.classList.toggle('personal-a',state.actor==='A');preview.classList.toggle('personal-b',state.actor==='B');
    preview.classList.toggle('is-conflict',Boolean(issue));
    const range=calendarRange.end-calendarRange.start;
    preview.style.top=`${(slot.start-calendarRange.start)/range*100}%`;
    preview.style.height=`calc(${(slot.end-slot.start)/range*100}% - 4px)`;
    preview.innerHTML=`<strong>我的安排</strong><span>${value.start}–${value.end}</span><span>${issue?`与${escape(issue)}冲突，可在填写时调整`:'松开后填写要做的事'}</span>`;
  }
  function breakMinute(drag, y){
    const rect=drag.layer.getBoundingClientRect();
    if(rect.height<=0)return null;
    const fraction=Math.max(0,Math.min(1,(y-rect.top)/rect.height));
    return Math.round((drag.rangeStart+fraction*(drag.rangeEnd-drag.rangeStart))/5)*5;
  }
  function todoBreakRange(drag, y){
    const minute=breakMinute(drag,y);
    if(minute===null || minute===drag.start)return null;
    return {start:Math.min(drag.start,minute),end:Math.max(drag.start,minute)};
  }
  function paintTodoBreakDraft(drag, range){
    const span=drag.rangeEnd-drag.rangeStart;
    drag.draft.hidden=!range;
    if(!range)return;
    drag.draft.style.setProperty('--start',`${100*(range.start-drag.rangeStart)/span}%`);
    drag.draft.style.setProperty('--span',`${100*(range.end-range.start)/span}%`);
    drag.draft.textContent=`${timeString(range.start)} – ${timeString(range.end)}`;
  }
  function updateTodoBreakField(field){
    const key=field.dataset.breakField;
    const range=todoBreakDraft?.ranges[Number(field.dataset.index)];
    if(!range || !['start','end'].includes(key))return;
    range[key]=field.value;
    const invalid=todoBreakDraft.ranges.findIndex(item=>!PlannerTodos.validBreakRange(item));
    $('[data-action="todo-break-save"]').disabled=invalid>=0 || !todoBreakDirty();
    todoBreakNotice(invalid<0?'':`请检查第 ${invalid+1} 段，时间用 HH:mm，结束须晚于开始。`);
    const layer=$('.tw-todo-break-layer');
    const marker=layer.querySelector('.tw-todo-break-draft');
    layer.querySelectorAll('.tw-todo-lane-break').forEach(mark=>mark.remove());
    for(const {start,end} of PlannerTodos.mergeBreakTimes(todoBreakDraft.ranges)){
      const mark=document.createElement('span');mark.className='tw-todo-lane-break';
      mark.style.setProperty('--start',`${100*minutes(start)/1440}%`);
      mark.style.setProperty('--span',`${100*(minutes(end)-minutes(start))/1440}%`);
      layer.insertBefore(mark,marker);
    }
  }
  function finishTodoBreakDrag(){
    const drag=todoBreakDrag;todoBreakDrag=null;
    if(!drag)return;
    drag.draft.hidden=true;
    if(drag.grid.hasPointerCapture(drag.pointerId))drag.grid.releasePointerCapture(drag.pointerId);
  }
  function todoSlotDropCell(drag,x,y){
    const cell=document.elementFromPoint(x,y)?.closest('[data-slot-cell]');
    return cell?.parentElement===drag.grid && cell!==drag.cell && cell.dataset.slotGroup===drag.cell.dataset.slotGroup?cell:null;
  }
  function paintTodoSlotTarget(drag){
    const target=todoSlotDropCell(drag,drag.x,drag.y);
    if(drag.target===target)return;
    drag.target?.classList.remove('is-drop-target');
    target?.classList.add('is-drop-target');
    drag.target=target;
  }
  function scrollTodoSlotDrag(drag){
    drag.frame=null;
    const {top,bottom,left,right}=drag.grid.getBoundingClientRect();
    if(drag.x<left || drag.x>=right || drag.y<top || drag.y>=bottom)return;
    const step=drag.y<top+26?-8:drag.y>=bottom-26?8:0;
    const previous=drag.grid.scrollTop;
    const next=Math.max(0,Math.min(previous+step,drag.grid.scrollHeight-drag.grid.clientHeight));
    if(next===previous)return;
    drag.grid.scrollTop=next;
    paintTodoSlotTarget(drag);
    drag.frame=requestAnimationFrame(()=>scrollTodoSlotDrag(drag));
  }
  function finishTodoSlotDrag(){
    const drag=todoSlotDrag;todoSlotDrag=null;
    if(!drag)return;
    if(drag.frame!==null)cancelAnimationFrame(drag.frame);
    drag.cell.classList.remove('is-drag-source');
    drag.target?.classList.remove('is-drop-target');
    drag.grid.classList.remove('is-reordering');
    if(drag.handle.hasPointerCapture(drag.pointerId))drag.handle.releasePointerCapture(drag.pointerId);
  }
  function workoutDragStatus(kind,text){
    const status=$(`#tw-workout-${kind}-drag-status`);
    if(status)status.textContent=text;
  }
  function startWorkoutDrag(handle,pointerId,startY){
    if(busy || !model || workoutDrag || handle.disabled)return null;
    const kind=handle.dataset.workoutDrag;
    const itemId=handle.dataset.itemId;
    if(kind==='plan' && (!todayWorkoutPlanItem(itemId) || !canOpenEditor()))return null;
    if(kind==='template' && editor?.kind!=='fitness-template')return null;
    const row=handle.closest('[data-workout-drag-row]');
    const rows=[...row.parentElement.children].filter(item=>item.matches('[data-workout-drag-row]'));
    const from=rows.indexOf(row);
    if(rows.length<2 || from<0)return null;
    return workoutDrag={kind,handle,row,rows,from,to:from,itemId,date:fitnessDate,pointerId,startY,
      scroller:kind==='template'?$('#tw-editor'):document.scrollingElement,frame:null,active:false};
  }
  function activateWorkoutDrag(drag){
    drag.active=true;
    drag.row.classList.add('is-workout-dragging');
    drag.handle.setAttribute('aria-pressed','true');
  }
  function paintWorkoutDragTarget(drag,to){
    if(drag.to===to)return;
    drag.target?.classList.remove('is-workout-drop-before','is-workout-drop-after');
    drag.to=to;drag.target=to===drag.from?null:drag.rows[to];
    drag.target?.classList.add(to<drag.from?'is-workout-drop-before':'is-workout-drop-after');
  }
  function workoutDropIndex(drag,y){
    return drag.rows.reduce((position,row,index)=>{
      if(index===drag.from)return position;
      const {top,height}=row.getBoundingClientRect();
      return y>top+height/2?position+1:position;
    },0);
  }
  function scrollWorkoutDrag(drag){
    drag.frame=null;
    const scroller=drag.scroller;
    if(!scroller || !drag.active)return;
    const {top,bottom}=drag.kind==='template'?scroller.getBoundingClientRect():{top:0,bottom:window.innerHeight};
    if(drag.y<top || drag.y>bottom)return;
    const step=drag.y<top+36?-12:drag.y>bottom-36?12:0;
    if(!step)return;
    const before=scroller.scrollTop;
    scroller.scrollTop+=step;
    if(scroller.scrollTop===before)return;
    paintWorkoutDragTarget(drag,workoutDropIndex(drag,drag.y));
    drag.frame=requestAnimationFrame(()=>scrollWorkoutDrag(drag));
  }
  function finishWorkoutDrag(){
    const drag=workoutDrag;workoutDrag=null;
    if(!drag)return;
    if(drag.frame!==null)cancelAnimationFrame(drag.frame);
    drag.row.classList.remove('is-workout-dragging');
    drag.target?.classList.remove('is-workout-drop-before','is-workout-drop-after');
    drag.handle.setAttribute('aria-pressed','false');
    if(drag.pointerId!==null && drag.handle.hasPointerCapture(drag.pointerId))drag.handle.releasePointerCapture(drag.pointerId);
    workoutDragStatus(drag.kind,'');
  }
  async function commitWorkoutDrag(drag,toIndex){
    finishWorkoutDrag();
    if(drag.from===toIndex || busy || !drag.handle.isConnected)return;
    if(drag.kind==='template'){
      changeWorkoutTemplateRows('reorder',drag.from,toIndex);
      workoutDragStatus('template',`已移动到第 ${toIndex+1} 个位置。`);
      return;
    }
    if(drag.date!==today || !todayWorkoutPlanItem(drag.itemId))return;
    if(await sendCommand('workout.plan.move',{date:drag.date,itemId:drag.itemId,toIndex},'今天的训练顺序已更新。')){
      [...root.querySelectorAll('[data-workout-drag="plan"]')].find(handle=>handle.dataset.itemId===drag.itemId)?.focus({preventScroll:true});
    }
  }
  function handleWorkoutDragKey(event){
    const handle=event.target.closest('[data-workout-drag]');
    const drag=workoutDrag;
    if(event.key==='Escape' && drag){
      event.preventDefault();
      if(drag.pointerId!==null)cancelledPointer=drag.pointerId;
      finishWorkoutDrag();workoutDragStatus(drag.kind,'已取消排序。');return true;
    }
    if(!handle || handle.disabled || drag && drag.pointerId!==null)return false;
    if(event.key===' ' || event.key==='Enter'){
      event.preventDefault();
      if(event.repeat)return true;
      if(drag?.handle===handle)commitWorkoutDrag(drag,drag.to);
      else if(!drag){
        const started=startWorkoutDrag(handle,null);
        if(started){activateWorkoutDrag(started);workoutDragStatus(started.kind,`已选中第 ${started.from+1} 个动作。用方向键选择位置，再按空格放下。`);}
      }
      return true;
    }
    if(drag?.handle!==handle || !['ArrowUp','ArrowDown'].includes(event.key))return false;
    event.preventDefault();
    const to=Math.max(0,Math.min(drag.rows.length-1,drag.to+(event.key==='ArrowUp'?-1:1)));
    paintWorkoutDragTarget(drag,to);
    drag.rows[to].scrollIntoView({block:'nearest'});
    workoutDragStatus(drag.kind,`目标是第 ${to+1} 个位置，共 ${drag.rows.length} 个动作。`);
    return true;
  }
  root.addEventListener('focusout',event=>{
    if(workoutDrag?.pointerId===null && workoutDrag.handle===event.target)finishWorkoutDrag();
  });
  root.addEventListener('pointerdown',event=>{
    if(event.button!==0 || busy || !model)return;
    const workoutHandle=event.target.closest('[data-workout-drag]');
    if(workoutHandle){
      if(event.isPrimary===false)return;
      const drag=startWorkoutDrag(workoutHandle,event.pointerId,event.clientY);
      if(drag){
        cancelledPointer=null;
        workoutHandle.focus({preventScroll:true});
        workoutHandle.setPointerCapture(event.pointerId);event.preventDefault();
      }
      return;
    }
    const todoHandle=event.target.closest('[data-todo-drag-handle]');
    if(todoHandle){
      if(todoSlotDrag || todoHandle.disabled || !canMoveTodoSlot())return;
      const cell=todoHandle.closest('[data-slot-cell]');
      todoSlotDrag={handle:todoHandle,cell,grid:cell.parentElement,pointerId:event.pointerId,
        startX:event.clientX,startY:event.clientY,frame:null,active:false};
      todoHandle.focus({preventScroll:true});
      todoHandle.setPointerCapture(event.pointerId);event.preventDefault();return;
    }
    const grid=event.target.closest('.tw-todo-lanes-grid.is-break-selecting');
    if(grid && event.target.closest('.tw-todo-lane-track')){
      if(!todoBreakDraft || todoBreakDrag || !canOpenEditor())return;
      const drag={grid,layer:grid.querySelector('.tw-todo-break-layer'),draft:grid.querySelector('.tw-todo-break-draft'),
        pointerId:event.pointerId,date:grid.closest('#tw-todo-report').dataset.date,rangeStart:Number(grid.dataset.rangeStart),rangeEnd:Number(grid.dataset.rangeEnd)};
      drag.start=breakMinute(drag,event.clientY);
      if(drag.start===null)return;
      todoBreakDrag=drag;grid.setPointerCapture(event.pointerId);event.preventDefault();return;
    }
    const handle=event.target.closest('[data-resize-edge]');
    if(handle){
      if(!canOpenEditor())return;
      const element=handle.closest('[data-event-key]');
      const item=allCalendarEvents().find(item=>item.eventKey===element?.dataset.eventKey);
      const source=item && sourceInfo(item.sourceKey);if(!source)return;
      closeEditor();picked=null;
      calendarResize={element:handle,event:clone(item),source,column:element.closest('[data-day-column]'),edge:handle.dataset.resizeEdge,pointerId:event.pointerId,x:event.clientX,y:event.clientY,revision:model.revision,active:false};
      handle.setPointerCapture(event.pointerId);event.preventDefault();return;
    }
    if(event.pointerType==='touch')return;
    cancelledPointer=null;
    const slot=event.target.closest('[data-action="time-slot"]');
    if(slot && (!sourceInfo(picked) || sourceInfo(picked).kind==='draft')){
      if(!canOpenEditor())return;
      calendarSelection={element:slot,column:slot.closest('[data-day-column]'),date:slot.dataset.date,start:Number(slot.dataset.start),pointerId:event.pointerId,x:event.clientX,y:event.clientY,active:false};
      slot.setPointerCapture(event.pointerId);return;
    }
    const element=event.target.closest('[data-drag-key]');
    if(!element || !sourceInfo(element.dataset.dragKey))return;
    const button=event.target.closest('button');
    if(button && button!==element)return;
    pointerDrag={key:element.dataset.dragKey,element,pointerId:event.pointerId,x:event.clientX,y:event.clientY,offset:element.classList.contains('tw-cal-event')?event.clientY-element.getBoundingClientRect().top:0,active:false};
    element.draggable=false;
    element.setPointerCapture(event.pointerId);
  });
  root.addEventListener('pointermove',event=>{
    if(workoutDrag?.pointerId===event.pointerId){
      const drag=workoutDrag;
      if(!drag.active){
        if(Math.abs(event.clientY-drag.startY)<5)return;
        activateWorkoutDrag(drag);
      }
      drag.y=event.clientY;
      paintWorkoutDragTarget(drag,workoutDropIndex(drag,drag.y));
      if(drag.frame===null)scrollWorkoutDrag(drag);
      event.preventDefault();return;
    }
    if(todoSlotDrag?.pointerId===event.pointerId){
      const drag=todoSlotDrag;
      if(!drag.active){
        if(Math.hypot(event.clientX-drag.startX,event.clientY-drag.startY)<5)return;
        drag.active=true;
        drag.cell.classList.add('is-drag-source');
        drag.grid.classList.add('is-reordering');
      }
      drag.x=event.clientX;drag.y=event.clientY;
      paintTodoSlotTarget(drag);
      if(drag.frame===null)scrollTodoSlotDrag(drag);
      event.preventDefault();return;
    }
    if(todoBreakDrag?.pointerId===event.pointerId){
      paintTodoBreakDraft(todoBreakDrag,todoBreakRange(todoBreakDrag,event.clientY));event.preventDefault();return;
    }
    if(calendarResize && calendarResize.pointerId===event.pointerId){
      const resize=calendarResize;
      if(!resize.active && Math.hypot(event.clientX-resize.x,event.clientY-resize.y)<4)return;
      resize.active=true;event.preventDefault();root.classList.add('tw-pointer-dragging');
      paintResize(resize,resizeSlot(resize,event.clientX,event.clientY));return;
    }
    const selection=calendarSelection;
    if(selection && selection.pointerId===event.pointerId){
      if(!selection.active && Math.hypot(event.clientX-selection.x,event.clientY-selection.y)<5)return;
      selection.active=true;event.preventDefault();root.classList.add('tw-pointer-dragging');
      previewCalendarRange(selection,selectedCalendarRange(selection,event.clientX,event.clientY));return;
    }
    const drag=pointerDrag;if(!drag || drag.pointerId!==event.pointerId)return;
    if(!drag.active && Math.hypot(event.clientX-drag.x,event.clientY-drag.y)<5)return;
    drag.active=true;dragKey=drag.key;dragOffset=drag.offset;
    drag.element.classList.add('is-dragging');root.classList.add('tw-pointer-dragging');
    event.preventDefault();
    const hit=root.ownerDocument.elementFromPoint(event.clientX,event.clientY);
    const column=hit && hit.closest('[data-day-column]');
    if(column)showDragPreview(column,event.clientY);else clearDragUI(false);
  });
  root.addEventListener('pointerup',event=>{
    if(workoutDrag?.pointerId===event.pointerId){
      const drag=workoutDrag;
      if(drag.active){
        event.preventDefault();suppressedClick={x:event.clientX,y:event.clientY,expires:performance.now()+300};
        commitWorkoutDrag(drag,workoutDropIndex(drag,event.clientY));
      }else finishWorkoutDrag();
      return;
    }
    if(todoSlotDrag?.pointerId===event.pointerId){
      const drag=todoSlotDrag, target=drag.active?todoSlotDropCell(drag,event.clientX,event.clientY):null;
      finishTodoSlotDrag();
      if(drag.active){
        event.preventDefault();suppressedClick={x:event.clientX,y:event.clientY,expires:performance.now()+300};
        if(target)moveTodoSlot(Number(drag.cell.dataset.slotCell),Number(target.dataset.slotCell));
      }
      return;
    }
    if(todoBreakDrag?.pointerId===event.pointerId){
      const drag=todoBreakDrag,range=todoBreakRange(drag,event.clientY);
      event.preventDefault();suppressedClick={x:event.clientX,y:event.clientY,expires:performance.now()+300};
      finishTodoBreakDrag();
      if(range && drag.date===todoBreakDraft?.date)addTodoBreakDraft(timeString(range.start),timeString(range.end));
      return;
    }
    if(calendarResize && calendarResize.pointerId===event.pointerId){
      const resize=calendarResize;
      const slot=resize.active?resizeSlot(resize,event.clientX,event.clientY):null;
      suppressedClick={x:event.clientX,y:event.clientY,expires:performance.now()+300};event.preventDefault();finishPointer();
      if(!slot || sameTime(slot,resize.event))return;
      const issue=model.revision!==resize.revision?'内容已变化，请重新调整。':slotIssue(resize.source,slot);
      if(issue){$('#tw-feedback').textContent=`未调整：${issue}`;return;}
      if(resize.event.kind==='personal')sendCommand('personal.move',{id:resize.event.id,...slot},'日程时间已调整。');
      else sendCommand('time.propose',{roundId:resize.source.record.roundId,...slot,...(resize.event.kind==='proposal' && resize.source.record.proposal?.content?{content:resize.source.record.proposal.content}:{})},resize.event.kind==='shared'?'共同时间已调整，将通知对方，无需再次确认。':'已提出新时间，等待对方确认。');
      return;
    }
    if(cancelledPointer===event.pointerId){
      cancelledPointer=null;event.preventDefault();suppressedClick={x:event.clientX,y:event.clientY,expires:performance.now()+300};return;
    }
    const selection=calendarSelection;
    if(selection && selection.pointerId===event.pointerId){
      const selected=selection.active?selectedCalendarRange(selection,event.clientX,event.clientY):null;
      if(selection.active){event.preventDefault();suppressedClick={x:event.clientX,y:event.clientY,expires:performance.now()+300};}
      finishPointer();
      if(selected){const draft=sourceInfo(picked);if(draft?.kind==='draft')newEditor({date:selected.date,start:timeString(selected.start),end:timeString(selected.end)},null,selection.element,selected,draft.record);else personalEditor(selected.date,selected.start,selected.end,selection.element);}
      return;
    }
    const drag=pointerDrag;if(!drag || drag.pointerId!==event.pointerId)return;
    const hit=root.ownerDocument.elementFromPoint(event.clientX,event.clientY);
    const column=hit && hit.closest('[data-day-column]');
    const target=drag.active && column?dropTarget(column,event.clientY):null;
    if(drag.active){event.preventDefault();suppressedClick={x:event.clientX,y:event.clientY,expires:performance.now()+300};}
    finishPointer();
    if(!target)return;
    if(target.issue){message=`没有移动：${target.issue}`;$('#tw-feedback').textContent=message;return;}
    placeSource(target.key,target.slot.date,target.start);
  });
  root.addEventListener('pointercancel',finishPointer);
  root.addEventListener('lostpointercapture',event=>{
    if(workoutDrag?.pointerId===event.pointerId)finishWorkoutDrag();
    if(todoSlotDrag?.pointerId===event.pointerId)finishTodoSlotDrag();
    if(todoBreakDrag?.pointerId===event.pointerId)finishTodoBreakDrag();
  });
  function editorHasChanges() {
    const form=$('#tw-editor form');if(!form || !editor)return false;
    const current=editor.kind==='todo-pick'?todoPickerDraft():Object.fromEntries(new FormData(form));
    return Object.keys(current).length!==Object.keys(editor.initialValues).length || Object.keys(current).some(key=>current[key]!==editor.initialValues[key]);
  }
  function outsideEditor(event) {
    if(!editor || $('#tw-editor').hidden || $('#tw-editor').contains(event.target) || (event.type==='pointerdown' && event.button!==0))return;
    if(event.target.closest('[data-action="retry-save"]'))return;
    if(event.type==='click' && event.detail>0 && suppressedClick && performance.now()<suppressedClick.expires && Math.hypot(event.clientX-suppressedClick.x,event.clientY-suppressedClick.y)<4)return;
    if(busy || editorHasChanges()){
      event.preventDefault();event.stopImmediatePropagation();
      if(!busy)editorNotice(editor.kind==='todo-report'?'可以先复制编辑过的日报，或关闭预览。':'内容还没保存，请先保存，或点 × 取消。');
      return;
    }
    if(editor.returnExercise){event.preventDefault();event.stopImmediatePropagation();resumeExerciseParent();}
    else if(editor.returnDiet){event.preventDefault();event.stopImmediatePropagation();resumeDietRecord();}else closeEditor();
  }
  document.addEventListener('pointerdown',outsideEditor,true);
  document.addEventListener('click',outsideEditor,true);
  window.addEventListener('resize',positionEditor);
  window.visualViewport?.addEventListener('resize',positionEditor);
  window.visualViewport?.addEventListener('scroll',positionEditor);
  document.addEventListener('scroll',positionEditor,true);
  root.addEventListener('input',event=>{
    if(event.target.matches('[data-searchable-select-input]'))return;
    if(event.target.closest('#tw-todo-report-form')){updateTodoReportPreview();positionEditor();return;}
    if(event.target.matches('[data-todo-event-parent-search]')){filterTodoEventParents(event.target);return;}
    if(event.target.matches('[data-break-field]')){updateTodoBreakField(event.target);return;}
    if(event.target.matches('#tw-workout-template-form input[name^="targetSets"]')){resizeWorkoutTargetReps(event.target);return;}
    if(event.target.id==='tw-exercise-search'){const start=event.target.selectionStart;exerciseSearch=event.target.value;if(event.isComposing)return;render();const input=$('#tw-exercise-search');input?.focus({preventScroll:true});input?.setSelectionRange(start,start);return;}
    if(event.target.id==='tw-food-search'){foodSearch=event.target.value;if(!event.isComposing)updateFoodLibrarySearch(event.target);return;}
    if(event.target.matches('#tw-requirement-form textarea'))requirementDraft=event.target.value;
    if(event.target.id==='tw-reflection-text')reflectionDraft=event.target.value;
    if(event.target.closest('#tw-diet-form'))updateDietPreview();
    if(event.target.closest('#tw-food-form'))updateFoodPreview();
    if(event.target.closest('#tw-workout-form')){
      if(editor && /^(?:weight|reps)\d+$/.test(event.target.name))editor.workoutSetsEdited=true;
      updateWorkoutPreview(event.target.name==='date' && !editor?.workoutSetsEdited);
    }
    if(event.target.closest('#tw-editor')){paintEditorSelection();positionEditor();}
  });
  root.addEventListener('compositionstart',event=>{
    if(event.target.id==='tw-reflection-text')reflectionComposing=true;
  });
  root.addEventListener('compositionend',event=>{
    if(event.target.id==='tw-food-search'){updateFoodLibrarySearch(event.target);return;}
    if(event.target.id!=='tw-reflection-text')return;
    reflectionComposing=false;reflectionDraft=event.target.value;
  });
  function selectTodoReportDate(date, focusSelector='#tw-todo-report-date'){
    if(todoWidget || activePage!=='todos')return;
    const reportToday=PlannerView.shanghaiToday();
    if(!validDate(date) || date>reportToday || !leaveTodoBreakDraft()){
      $('#tw-todo-report-date').value=todoBreakDraft?.date || todoReportDate || reportToday;
      return;
    }
    todoReportDate=date===reportToday?null:date;
    today=reportToday;
    render();
    const focus=$(focusSelector);
    (focus && !focus.disabled?focus:$('#tw-todo-report-date'))?.focus({preventScroll:true});
  }
  function selectTodoEventWeek(date, focusSelector='#tw-todo-event-week-date'){
    if(!showTodoEvents || activePage!=='todos' || busy)return;
    const current=PlannerView.shanghaiToday();
    if(!validDate(date) || date>current){
      $('#tw-todo-event-week-date').value=todoEventWeek || weekOf(current);
      return;
    }
    const week=weekOf(date);
    todoEventWeek=week===weekOf(current)?null:week;
    today=current;
    update('');
    const focus=$(focusSelector);
    (focus && !focus.disabled?focus:$('#tw-todo-event-week-date'))?.focus({preventScroll:true});
  }
  root.addEventListener('change', event => {
    if(event.target.matches('#tw-calendar-sport-mark-form select[name="kind"]')){updateCalendarSportMarkFields(event.target.value);return;}
    if(event.target.matches('#tw-todo-event-create-form select[name="parentId"]')){updateTodoEventCreateTag(event.target.form);return;}
    if(event.target.matches('#tw-workout-template-form input[name^="targetSets"]')){resizeWorkoutTargetReps(event.target);return;}
    if(event.target.id==='tw-todo-report-include-details'){updateTodoReportPreview();positionEditor();return;}
    if(event.target.matches('[data-break-field]')){updateTodoBreakField(event.target);return;}
    if(event.target.matches('#tw-todo-break-form [name="midnight"]')){
      event.target.form.elements.end.disabled=event.target.checked;
      return;
    }
    if(event.target.matches('#tw-editor select[data-todo-event-select]')){
      const create=event.target.selectedOptions[0]?.hasAttribute('data-todo-new-event');
      const field=event.target.closest('.tw-todo-event-fields').querySelector('.tw-todo-event-new');
      const input=field.querySelector('input');
      field.hidden=!create;input.disabled=!create;
      positionEditor();if(create)input.focus({preventScroll:true});return;
    }
    if(event.target.id==='tw-todo-report-date'){selectTodoReportDate(event.target.value);return;}
    if(event.target.id==='tw-todo-event-week-date'){selectTodoEventWeek(event.target.value);return;}
    if(event.target.id==='tw-fitness-date'){selectFitnessDate(event.target.value);return;}
    if(event.target.id==='tw-fitness-exercise-filter'){if(!canOpenEditor())return;fitnessExerciseId=event.target.value;update('');PlannerSearchableSelect.focus($('#tw-fitness-exercise-filter-input'));return;}
    if(event.target.id==='tw-fitness-location-filter'){if(!canOpenEditor() || !setFitnessLocationFilter(event.target.value))return;update('');$('#tw-fitness-location-filter')?.focus({preventScroll:true});return;}
    if(event.target.matches('#tw-workout-template-form select[data-exercise-value]')){
      const field=event.target;
      if(field.value===PlannerFitness.templateNewExercise){
        field.value=field.dataset.exerciseValue;
        startQuickExercise(field);
      }else field.dataset.exerciseValue=field.value;
      return;
    }
    if(event.target.closest('#tw-workout-form'))updateWorkoutPreview(event.target.name==='exerciseId' || event.target.name==='date' && !editor?.workoutSetsEdited);
    if(event.target.id==='tw-diet-goal'){selectDietGoal(event.target.value);return;}
    if(event.target.id==='tw-diet-date'){selectDietDate(event.target.value);return;}
    if(event.target.closest('#tw-diet-form'))updateDietPreview();
    if(event.target.closest('#tw-food-form'))updateFoodPreview();
    if(event.target.matches('#tw-new-form [name="participants"]')){
      const both=event.target.value==='both';
      $('#tw-shared-note').hidden=!both;
      sessionStorage.setItem('together.participants',event.target.value);
    }
    if(event.target.matches('#tw-new-form [name="sourceWish"]')){
      const wish=model.wishes.find(w=>w.id===event.target.value);
      if(wish){$('#tw-new-form [name="title"]').value=wish.title;$('#tw-new-form [name="note"]').value=wish.note || '';$('#tw-shared-note').hidden=false;$('#tw-new-form [name="participants"]').value='both';}
    }
    if(event.target.matches('#tw-new-form :is([name="participants"],[name="sourceWish"],[name="markSport"],[name="sportKind"],[name="date"])'))updateNewCalendarSportFields();

    if(event.target.id==='tw-week-date'){selectWeek(event.target.value);return;}
    if(event.target.closest('#tw-editor')){paintEditorSelection();positionEditor();}
  });
  root.addEventListener('toggle',event=>{
    const detail=event.target;
    if(detail.dataset.taskGroup==='waiting')waitingOpen=detail.open;
    if(detail.classList.contains('tw-todo-short-pauses'))positionEditor();
  },true);
  root.addEventListener('click', async event => {
    const suppress=suppressedClick;suppressedClick=null;
    if(event.detail>0 && suppress && performance.now()<suppress.expires && Math.hypot(event.clientX-suppress.x,event.clientY-suppress.y)<4){event.preventDefault();return;}
    if(event.target.closest('a[data-action="todo-widget-link"]')){message='首次打开时，浏览器可能需要你允许打开“待办浮窗”。';$('#tw-feedback').textContent=message;return;}
    const button=event.target.closest('button');if(!button)return;
    if(button.dataset.page){
      if(busy || !['planner','diet','fitness','todos','weekly-report','materials'].includes(button.dataset.page) || !canOpenEditor() || !leaveTodoBreakDraft())return;
      finishPointer();cancelTodoDraw();activePage=button.dataset.page;
      if(activePage==='todos')showTodoEvents=false;
      picked=null;focusedEvent=null;update('');return;
    }
    if (button.dataset.tab) {selectTaskTab(button.dataset.tab);return;}
    const action=button.dataset.action;
    if(activePage==='materials' && action?.startsWith('material-wish-')){await handleMaterialWishAction(button);return;}
    if(action==='copy-weekly-report' && activePage==='weekly-report'){await copyWeeklyReport();return;}
    if(action==='todo-events-show' || action==='todo-event-back'){
      if(todoWidget || activePage!=='todos' || busy || !canOpenEditor() || !leaveTodoBreakDraft())return;
      cancelTodoDraw();showTodoEvents=action==='todo-events-show';update('');
      $(showTodoEvents?'#tw-todo-events-heading':'[data-action="todo-events-show"]')?.focus({preventScroll:true});
      return;
    }
    if(showTodoEvents && activePage==='todos' && !busy){
      if(action==='todo-event-week'){
        const offset=Number(button.dataset.offset);
        if(!button.disabled && [-1,1].includes(offset)&&canOpenEditor()){
          selectTodoEventWeek(addDays(todoEventWeek || weekOf(today),7*offset),`[data-action="todo-event-week"][data-offset="${offset}"]`);
        }
        return;
      }
      if(action==='todo-event-week-current'){if(!button.disabled && canOpenEditor())selectTodoEventWeek(PlannerView.shanghaiToday());return;}
      if(action==='todo-event-open'){
        const { id }=button.dataset;
        if((id!==PlannerTodoEvents.ungroupedId && !findTodoEvent(id)) || !canOpenEditor())return;
        if(openTodoEventIds.has(id))openTodoEventIds.delete(id);
        else openTodoEventIds.add(id);
        update('');
        todoEventControl(action,id)?.focus({preventScroll:true});
        return;
      }
      if(action==='todo-event-status'){
        const record=findTodoEvent(button.dataset.id);
        if(!record || record.deletedAt || !canOpenEditor())return;
        if(client?.pendingCommand()){update('请先核对上次保存，再调整事件状态。');return;}
        const ended=!record.endedAt;
        await sendCommand('todo.event.setEnded',{eventId:record.id,ended},
          ended?'事件已结束，已有记录可继续查看。':'事件已重新开启。',()=>finishTodoEventStatus(record.id));
        return;
      }
      if(action==='todo-event-add'){openTodoEventParent(null,button);return;}
      if(action==='todo-event-parent'){
        const record=findTodoEvent(button.dataset.id);
        if(record)openTodoEventParent(record,button);
        return;
      }
      if(action==='todo-event-rename'){openTodoMetadataEditor(findTodoEvent(button.dataset.id),button,action);return;}
      if(action==='todo-event-todo-rename'){openTodoMetadataEditor(PlannerTodos.find(model,state.actor,button.dataset.id),button,action);return;}
      if(action==='todo-event-delete'){openTodoEventDelete(findTodoEvent(button.dataset.id),button);return;}
    }
    if(action==='todo-record-completed'){if(!busy)openCompletedTodoEditor(button);return;}
    if(action==='todo-report-generate'){openTodoReport();return;}
    if(action==='todo-clock-out' || action==='todo-clock-in'){
      if(busy || todoBreakDraft || !canOpenEditor())return;
      if(client?.pendingCommand()){update('请先核对上次保存，再记录上下工。');return;}
      const clockingIn=action==='todo-clock-in';
      if(clockingIn!==PlannerTodos.restClock(model,state.actor).resting){refreshTodoRestClock();return;}
      const saved=await sendCommand(clockingIn?'todo.break.clockIn':'todo.break.clockOut',{},
        clockingIn?'已上工，休息计时已结束。':'已下工，正在记录休息。');
      if(saved)$(clockingIn?'[data-action="todo-clock-out"]':'[data-action="todo-clock-in"]')?.focus({preventScroll:true});
      return;
    }
    if(action==='todo-break-toggle'){
      if(todoWidget || busy || todoBreakDraft || !canOpenEditor())return;
      const date=$('#tw-todo-report').dataset.date;
      todoBreakDraft={date,...todoBreakDay(date)};todoReportView='lanes';
      render();$('.tw-todo-lanes-scroll')?.focus({preventScroll:true});return;
    }
    if(action==='todo-break-form'){if(!todoWidget && !busy)openTodoBreakEditor(button);return;}
    if(action==='todo-break-cancel'){
      if(!busy && canOpenEditor()){
        leaveTodoBreakDraft(true);render();$('[data-action="todo-break-toggle"]')?.focus({preventScroll:true});
      }
      return;
    }
    if(action==='todo-break-remove'){
      const index=Number(button.dataset.index);
      if(!busy && todoBreakDraft?.ranges[index] && canOpenEditor()){
        todoBreakDraft.ranges.splice(index,1);render();
        const next=$(`[data-action="todo-break-remove"][data-index="${index}"]`);
        (next || $('[data-action="todo-break-form"]'))?.focus({preventScroll:true});
      }
      return;
    }
    if(action==='todo-break-save'){
      if(busy || !todoBreakDirty() || !todoBreakDraft.ranges.every(PlannerTodos.validBreakRange) || !canOpenEditor())return;
      const {date,ranges,expectedIds}=todoBreakDraft;
      const payload={date,ranges:clone(ranges),expectedIds:[...expectedIds]};
      const saved=await sendCommand('todo.break.setDay',payload,'已保存当天的休息时段。',()=>finishTodoBreakSave(payload));
      if(!saved)todoBreakNotice(message);
      return;
    }
    if(action==='todo-report-day'){
      const offset=Number(button.dataset.offset);
      if(!button.disabled && [-1,1].includes(offset)){
        const date=todoBreakDraft?.date || todoReportDate || PlannerView.shanghaiToday();
        selectTodoReportDate(addDays(date,offset),`[data-action="todo-report-day"][data-offset="${offset}"]`);
      }
      return;
    }
    if(action==='todo-report-today'){if(!button.disabled)selectTodoReportDate(PlannerView.shanghaiToday());return;}
    if(action==='todo-report-view'){
      const view=button.dataset.view;
      if(!todoWidget && !busy && ['lanes','details'].includes(view) && todoReportView!==view && leaveTodoBreakDraft()){
        todoReportView=view;render();$(`[data-action="todo-report-view"][data-view="${view}"]`)?.focus({preventScroll:true});
      }
      return;
    }
    if(action==='todo-lane-detail'){
      if(todoBreakDraft)return;
      const detail=$('#tw-todo-lane-detail');
      if(detail){detail.textContent=button.getAttribute('aria-label') || '';detail.hidden=false;}
      return;
    }
    if(action==='todo-widget' || action==='todo-manage'){
      if(busy || !canOpenEditor())return;
      const url=new URL(window.location.pathname,window.location.origin);
      if(action==='todo-widget'){
        url.searchParams.set('view','todo-widget');
        window.open(desktopScheme+'://open?url='+encodeURIComponent(url.href),'_self');
        update('已请求打开桌面浮窗；首次使用时，请允许浏览器打开“待办浮窗”。');
      }else{
        url.searchParams.set('page','todos');window.open(url.href,'together-todo-manager','noopener');
      }
      return;
    }
    if(action==='todo-slot'){
      const slot=Number(button.dataset.slot),slots=PlannerTodos.getSlots(model,state.actor);
      if(busy || !Number.isSafeInteger(slot) || slot<0 || slot>=slots.length || !canOpenEditor())return;
      cancelTodoDraw();activeTodoSlot=slot;selectedTodoId=slots[slot]?.todoId || null;update('');focusTodoSlot(slot);return;
    }
    if(action==='todo-slot-add'){
      if(busy || todoDrawing || !canOpenEditor())return;
      if(client?.pendingCommand()){update('请先核对上次保存，再增加格子。');return;}
      const slot=PlannerTodos.getSlots(model,state.actor).length;
      const saved=await sendCommand('todo.slot.add',{},'已增加一个格子。',()=>selectAddedTodoSlot(slot));
      const pending=client?.pendingCommand();
      if(!saved && pending?.type==='todo.slot.add')pendingTodoSlotAddition={commandId:pending.id,slot};
      return;
    }
    if(action==='todo-pick'){if(!busy)openTodoPicker(button);return;}
    if(action==='todo-clear'){
      if(busy || !canOpenEditor())return;
      cancelTodoDraw();await sendCommand('todo.slot.set',{slot:activeTodoSlot,todoId:null},'已移出进行中，待办仍保留。');return;
    }
    if(action==='weight-add'){if((dietOwner || state.actor)===state.actor)openWeightEditor(null,button);return;}
    if(action==='weight-edit' || action==='weight-delete'){
      const entry=(model.weightEntries || []).find(item=>item.id===button.dataset.id && !item.deletedAt && item.owner===state.actor);
      if(entry)openWeightEditor(entry,button,action==='weight-delete');return;
    }
    if(action==='todo-add'){openTodoEditor(null,button);return;}
    if(action==='todo-edit' || action==='todo-delete'){
      const todo=PlannerTodos.find(model,state.actor,button.dataset.id);
      if(todo)openTodoEditor(todo,button,action==='todo-delete');return;
    }
    if(action==='todo-meeting-follow-up-add' || action==='todo-meeting-follow-up-remove'){
      changeMeetingFollowUpRows(button,action==='todo-meeting-follow-up-add');return;
    }
    if(action==='todo-meeting-time-clear'){
      await saveTodoMeetingTime(button.closest('#tw-todo-meeting-time-form'),null);return;
    }
    if(['todo-meeting-add','todo-meeting-edit','todo-source-meeting-edit','todo-meeting-time','todo-meeting-next','todo-meeting-toggle','todo-meeting-delete'].includes(action)){
      if(busy || todoDrawing || todoWidget || activePage!=='todos' || !canOpenEditor())return;
      if(client?.pendingCommand()){update('请先核对上次保存，再操作会议。');return;}
      const meeting=findMeeting(button.dataset.id);
      if(action==='todo-meeting-add'){openTodoMeetingEditor(null,button);return;}
      if(!meeting)return;
      if(action==='todo-meeting-edit' || action==='todo-source-meeting-edit'){openTodoMeetingEditor(meeting,button);return;}
      if(action==='todo-meeting-time'){openTodoMeetingTimeEditor(meeting,button);return;}
      if(action==='todo-meeting-delete'){openTodoMeetingDelete(meeting,button);return;}
      const followUp={meetingId:meeting.id,trigger:button,anchor:button.getBoundingClientRect()};
      if(action==='todo-meeting-next'){openTodoNextStep(followUp);return;}
      if(!meeting.completedAt){openTodoMeetingTimeEditor(meeting,button,{completing:true});return;}
      const saved=await sendCommand('todo.meeting.setCompleted',{meetingId:meeting.id,completed:false},'已恢复为待完成会议。');
      if(saved){
        const target=todoEventControl(action,meeting.id) || todoCommunicationHeading('meeting');
        target?.scrollIntoView({block:'nearest'});target?.focus({preventScroll:true});
      }
      return;
    }
    if(['todo-to-meeting','todo-to-notice','todo-communication-edit','todo-communication-toggle'].includes(action)){
      if(busy || todoDrawing || activePage!=='todos' || !canOpenEditor())return;
      if(client?.pendingCommand()){update('请先核对上次保存，再操作会议或周知。');return;}
      const todo=PlannerTodos.find(model,state.actor,button.dataset.id);
      if(action!=='todo-communication-toggle'){
        const editing=action==='todo-communication-edit';
        const kind=editing?todo?.communication?.kind:action==='todo-to-notice'?'notice':'meeting';
        openTodoCommunicationEditor(todo,button,kind,editing);return;
      }
      if(todo?.communication?.kind!=='notice')return;
      const completed=!todo.communication.completedAt;
      const saved=await sendCommand('todo.communication.setCompleted',{todoId:todo.id,completed},completed?'已标记为已周知。':'已恢复为待周知。');
      if(saved){
        const next=todoEventControl(action,todo.id);
        (next && !next.closest('details:not([open])')?next:todoCommunicationHeading('notice'))?.focus({preventScroll:true});
      }
      return;
    }
    if(action==='todo-random'){
      if(busy || todoDrawing || !canOpenEditor() || !PlannerTodos.entries(model,state.actor).some(todo=>!todo.completed))return;
      if(client?.pendingCommand()){update('请先核对上次保存，再随机。');return;}
      const epoch=sessionEpoch,slot=activeTodoSlot;
      todoDrawing=true;update('');
      todoDrawTimer=setTimeout(async()=>{
        todoDrawTimer=null;
        if(epoch!==sessionEpoch || !model || activePage!=='todos' || activeTodoSlot!==slot)return;
        if(busy || client?.pendingCommand()){todoDrawing=false;update('请先完成或核对当前保存，再随机。');return;}
        const excluded=PlannerTodos.getSlots(model,state.actor).filter((_,index)=>index!==slot).map(item=>item?.todoId).filter(Boolean);
        const todo=PlannerTodos.choose(model,state.actor,selectedTodoId,Math.random,excluded);
        if(!todo){todoDrawing=false;update('先添加一条未完成的 Todo。');return;}
        await sendCommand('todo.slot.set',{slot,todoId:todo.id},'这一格已选好，完成后再标记。');
        if(epoch===sessionEpoch && model){todoDrawing=false;render();}
      },2000);return;
    }
    if(action==='todo-start'){
      if(busy || todoDrawing || !canOpenEditor())return;
      await sendCommand('todo.start',{todoId:button.dataset.id},'已记录开始时间。');return;
    }
    if(action==='todo-pause' || action==='todo-resume'){
      if(busy || todoDrawing || !canOpenEditor())return;
      if(client?.pendingCommand()){update('请先核对上次保存，再更新任务状态。');return;}
      const todo=PlannerTodos.find(model,state.actor,button.dataset.id),resuming=action==='todo-resume';
      if(!todo?.startedAt || todo.completed || PlannerTodos.isPaused(todo)!==resuming)return;
      const saved=await sendCommand(resuming?'todo.resume':'todo.pause',{todoId:todo.id},resuming?'已继续计时。':'已暂停计时。');
      if(saved && selectedTodoId===todo.id)$('[data-action="'+(resuming?'todo-pause':'todo-resume')+'"]')?.focus({preventScroll:true});
      return;
    }
    if(action==='todo-next-reopen'){
      if(!busy && compactTodoFollowUp && canOpenEditor()){
        openTodoNextStep({...compactTodoFollowUp,trigger:button,anchor:button.getBoundingClientRect()});
      }
      return;
    }
    if(action==='todo-adjust-start'){
      if(!busy)openTodoStartEditor(PlannerTodos.find(model,state.actor,button.dataset.id),button);return;
    }
    if(action==='todo-remove-pause' || action==='todo-merge-pauses'){
      openTodoPauseOperation(button,action==='todo-merge-pauses');return;
    }
    if(action==='todo-time-back' && editor?.kind==='todo-pause-operation'){
      if(!busy && !todoPauseAwaitingReceipt())returnTodoPauseHistory(PlannerTodos.find(model,state.actor,editor.todoId),true);
      return;
    }
    if(action==='todo-adjust-pause' || action==='todo-time-back'){
      const editingPause=action==='todo-time-back';
      if(busy || editor?.kind!==(editingPause?'todo-pause-time':'todo-start-time'))return;
      if(editorHasChanges()){editorNotice('时间还没保存，请先保存，或点 × 取消。');return;}
      const todo=PlannerTodos.find(model,state.actor,editor.todoId);
      const index=editingPause?undefined:Number(button.dataset.index);
      if(!todo?.startedAt || !editingPause && todo.pausePeriods?.[index]?.startAt!==button.dataset.start){
        editorError('这件待办的时间已在另一窗口更新，请关闭后查看最新记录。');return;
      }
      paintTodoTimeEditor(todo,editor.trigger,editor.anchor,index);return;
    }
    if(action==='todo-toggle'){
      if(busy || !canOpenEditor())return;
      const todo=PlannerTodos.find(model,state.actor,button.dataset.id);
      if(!todo || todo.communication || todo.meetingId)return;
      const followUp=!todo.completed && button.closest('.tw-todo-draw-controls')
        ? {todoId:todo.id,slot:activeTodoSlot,slotCount:PlannerTodos.getSlots(model,state.actor).length,trigger:button,anchor:button.getBoundingClientRect()} : null;
      const applied=await sendCommand('todo.setCompleted',{todoId:todo.id,completed:!todo.completed},todo.completed?'Todo 已恢复为未完成。':'Todo 已完成。',()=>{
        if(selectedTodoId===todo.id)selectedTodoId=null;
        if(followUp){pendingTodoFollowUp=null;openTodoNextStep(followUp);}
      });
      const pending=client?.pendingCommand();
      if(!applied && followUp && pending?.type==='todo.setCompleted' && pending.payload.todoId===todo.id && pending.payload.completed===true){
        pendingTodoFollowUp={...followUp,commandId:pending.id};
      }
      return;
    }
    if(action==='workout-add-set'){changeWorkoutSets();return;}
    if(action==='workout-remove-set'){changeWorkoutSets(Number(button.dataset.index));return;}
    if(action==='workout-template-add' || action==='workout-template-remove'){
      changeWorkoutTemplateRows(action,Number(button.dataset.index));return;
    }
    if(action==='workout-template-new'){openWorkoutTemplateEditor(null,button);return;}
    if(action==='workout-template-edit' || action==='workout-template-delete'){
      const template=PlannerFitness.templateFor(model,state.actor,button.dataset.id);
      if(template)openWorkoutTemplateEditor(template,button,action==='workout-template-delete');return;
    }
    if(action==='workout-plan-replace' || action==='workout-plan-log'){
      if(busy || button.disabled || !canOpenEditor())return;
      const item=todayWorkoutPlanItem(button.dataset.itemId);
      if(!item || PlannerFitness.planItemEntry(model,state.actor,item))return;
      if(action==='workout-plan-replace')openWorkoutPlanReplace(item,button);
      else if((model.exercises || []).some(exercise=>exercise.id===item.exerciseId && !exercise.deletedAt))openWorkoutEditor(null,button,false,item.exerciseId,false,item);
      return;
    }
    if(action==='fitness-owner')return;
    if(action==='workout-day-location'){openWorkoutDayEditor(button);return;}
    if(action==='fitness-day' || action==='fitness-prev-date' || action==='fitness-next-date'){
      const offset=action==='fitness-prev-date'?-1:action==='fitness-next-date'?1:Number(button.dataset.offset);
      if([-1,1].includes(offset))selectFitnessDate(addDays(fitnessDate,offset));return;
    }
    if(action==='fitness-today'){today=PlannerView.shanghaiToday();selectFitnessDate(today);return;}
    if(action==='fitness-view'){if(!['daily','templates','exercises','history'].includes(button.dataset.view) || !canOpenEditor())return;fitnessView=button.dataset.view;update('');return;}
    if(action==='calendar-sport-strength'){
      const date=button.dataset.date;
      if(!PlannerFitness.validDate(date) || date>today || (editor?.kind!=='detail' && !canOpenEditor()))return;
      closeEditor();activePage='fitness';fitnessView='daily';fitnessDate=date;update('');$('#tw-fitness-date')?.focus({preventScroll:true});return;
    }
    if(action==='calendar-sport-mark'){
      const event=editor?.kind==='detail' && allCalendarEvents().find(item=>item.eventKey===editor.eventKey);
      if(event && !busy)openCalendarSportMark(event);
      return;
    }
    if(action==='calendar-sport-edit' || action==='calendar-sport-remove'){
      if(!busy)openCalendarSportRecord(button.dataset.id,button,action==='calendar-sport-remove');return;
    }
    if(action==='fitness-history'){if(!canOpenEditor())return;if(Object.hasOwn(button.dataset,'locationFilter') && !setFitnessLocationFilter(button.dataset.locationFilter))return;fitnessView='history';fitnessExerciseId=button.dataset.exerciseId || '';update('');return;}
    if(action==='fitness-new'){openWorkoutEditor(null,button,false,button.dataset.exerciseId || '');return;}
    if(action==='workout-new-exercise'){startQuickExercise();return;}
    if(action==='workout-return-record' || action==='workout-return-template'){cancelEditor();return;}
    if(action==='exercise-new'){if(button.closest('#tw-workout-form'))startQuickExercise();else openExerciseEditor(null,button);return;}
    if(action==='exercise-edit' || action==='exercise-delete'){const exercise=(model?.exercises || []).find(item=>item.id===button.dataset.id);if(exercise)openExerciseEditor(exercise,button,action==='exercise-delete');return;}
    if(['fitness-edit','fitness-delete','fitness-repeat'].includes(action)){
      const entry=(model?.workoutEntries || []).find(item=>item.id===button.dataset.id);
      if(entry)openWorkoutEditor(entry,button,action==='fitness-delete','',action==='fitness-repeat');return;
    }
    if(action==='diet-owner'){
      if(!['A','B'].includes(button.dataset.owner) || !canOpenEditor())return;
      dietOwner=button.dataset.owner;update('');root.querySelector(`[data-action="diet-owner"][data-owner="${dietOwner}"]`)?.focus({preventScroll:true});return;
    }
    if(action==='diet-day'){selectDietDate(addDays(dietDate,Number(button.dataset.offset)));return;}
    if(action==='diet-today'){today=PlannerView.shanghaiToday();selectDietDate(today);return;}
    if(action==='diet-view'){if(!['daily','foods','goals'].includes(button.dataset.view) || !canOpenEditor())return;dietView=button.dataset.view;update('');return;}
    if(action==='diet-add'){if(dietOwner===state.actor)openDietEditor(null,button);return;}
    if(action==='diet-new-food'){startQuickFood();return;}
    if(action==='diet-return-record'){cancelEditor();return;}
    if(action==='food-add'){if(button.closest('#tw-diet-form'))startQuickFood();else openFoodEditor(null,button);return;}
    if(action==='food-edit' || action==='food-delete'){const food=(model?.foods || []).find(item=>item.id===button.dataset.id);if(food)openFoodEditor(food,button,action==='food-delete');return;}
    if(action==='food-merge'){openFoodMerge((model?.foods || []).find(item=>item.id===button.dataset.id),button);return;}
    if(action==='goal-add'){openGoalEditor(null,button);return;}
    if(action==='goal-reapply'){if(dietOwner===state.actor)await selectDietGoal(button.dataset.id);return;}
    if(action==='goal-edit' || action==='goal-delete'){const goal=(model?.dietGoals || []).find(item=>item.id===button.dataset.id);if(goal)openGoalEditor(goal,button,action==='goal-delete');return;}
    if(action==='diet-edit' || action==='diet-delete'){
      const entry=(model?.dietEntries || []).find(item=>item.id===button.dataset.id);
      if(entry)openDietEditor(entry,button,action==='diet-delete');return;
    }
    if(action==='ack-release'){
      if(busy)return;
      button.disabled=true;$('#tw-release-error').textContent='';
      const saved=await sendCommand('release.ack',{version:currentRelease},'');
      button.disabled=false;
      if(!saved && model && model.releaseSeen?.[state.actor]!==currentRelease)$('#tw-release-error').textContent='还没记住，请稍后再点一次。';
      return;
    }
    if(action==='open-requirements'){openRequirements(button);return;}
    if(action==='open-notifications'){openActivity('notifications',null,button);return;}
    if(action==='wish-detail'){openActivity('wish-detail',button.dataset.id,button);return;}
    if(action==='more-activity' && editor){editor.limit+=20;paintActivityEditor();positionEditor();return;}
    if(action==='read-notifications'){
      const feed=PlannerActivity.notifications(model,state.actor);
      if(feed.unread)await sendCommand('activity.read',{through:feed.through},'对方动态已标为已读。',()=>paintActivityEditor());return;
    }

    if(action==='retry-save'){
      const command=client?.pendingCommand();if(!command)return;
      await sendCommand(command.type,command.payload,'上一次操作已确认保存，请核对记录。',(_data,actualCommand)=>{
        if(actualCommand.type==='todo.slot.add'){
          if(pendingTodoSlotAddition?.commandId===actualCommand.id){
            selectAddedTodoSlot(pendingTodoSlotAddition.slot);pendingTodoSlotAddition=null;
          }
          return;
        }
        if(pendingTodoFollowUp?.commandId===actualCommand.id){
          const followUp=pendingTodoFollowUp;pendingTodoFollowUp=null;openTodoNextStep(followUp);return;
        }
        if(actualCommand.type==='reflection.create'){finishReflectionSave(actualCommand);return;}
        if(actualCommand.type==='todo.break.setDay'){finishTodoBreakSave(actualCommand.payload);return;}
        if(actualCommand.type==='todo.event.delete'){finishTodoEventDelete(actualCommand.payload.eventId);return;}
        if(actualCommand.type==='todo.event.setEnded'){finishTodoEventStatus(actualCommand.payload.eventId);return;}
        if(finishTodoPauseOperation(actualCommand))return;
        if(recoverTodoPicker(actualCommand))return;
        if(finishQuickExerciseCreation(actualCommand))return;
        if(finishQuickFoodCreation(actualCommand))return;
        if(actualCommand.type==='food.merge' && editor?.type==='food-merge' && editor.foodId===actualCommand.payload.sourceFoodId){closeEditor(true);return;}
        const form=command.type==='memory.create'?$('#tw-memory-form'):command.type==='wish.delete'?$('#tw-delete-form'):$('#tw-new-form');
        const editorForm=$('#tw-material-wish-form, #tw-calendar-sport-mark-form, #tw-calendar-sport-form, #tw-calendar-sport-remove-form') || $('#tw-calendar-form') || $('#tw-new-form') || $('#tw-diet-form') || $('#tw-diet-delete-form') || $('#tw-food-form') || $('#tw-food-delete-form') || $('#tw-goal-form') || $('#tw-goal-delete-form') || $('#tw-workout-day-form') || $('#tw-workout-form') || $('#tw-workout-delete-form') || $('#tw-workout-template-form') || $('#tw-workout-template-delete-form') || $('#tw-workout-plan-replace-form') || $('#tw-exercise-form') || $('#tw-exercise-delete-form') || $('#tw-weight-form') || $('#tw-weight-delete-form') || $('#tw-todo-form') || $('#tw-todo-delete-form') || $('#tw-todo-start-time-form') || $('#tw-todo-pause-time-form') || $('#tw-todo-record-completed-form') || $('#tw-todo-next-step-form') || $('#tw-todo-meeting-follow-ups-form') || $('#tw-todo-communication-form') || $('#tw-todo-meeting-form') || $('#tw-todo-meeting-time-form') || $('#tw-todo-meeting-delete-form') || $('#tw-todo-event-parent-form') || $('#tw-todo-event-rename-form') || $('#tw-todo-event-name-form') || $('#tw-todo-event-create-form');
        if(['todo.communication.convert','todo.communication.update'].includes(command.type) && editor?.kind==='todo-communication' && editor.todoId===command.payload.todoId){
          const saved=PlannerTodos.find(model,state.actor,editor.todoId);
          if(saved?.communication?.kind===editor.communicationKind && saved.communication.description===command.payload.description){
            editor.baseline=saved.communication.description;
            if(command.type==='todo.communication.convert'){
              const notice=editor.communicationKind==='notice';
              $('#tw-editor-title').textContent=notice?'编辑周知内容':'编辑会议议程';
              $('#tw-todo-communication-form .tw-note')?.remove();
              $('#tw-todo-communication-form button[type="submit"]').textContent=notice?'保存内容':'保存议程';
            }
          }
        }
        if(editor?.kind==='todo-communication' && editor.offerMeetingTime &&
          (command.type==='todo.meeting.convert' && editor.todoId===command.payload.todoId || command.type==='todo.meeting.update' && editor.meetingId===command.payload.meetingId)){
          const saved=sourceTodoMeeting(editor.todoId);
          if(saved?.description===command.payload.description){
            editor.meetingId=saved.id;editor.baseline=saved.description;
            if(command.type==='todo.meeting.convert'){
              $('#tw-editor-title').textContent='编辑会议议程';
              $('#tw-todo-communication-form .tw-note')?.remove();
              $('#tw-todo-communication-form button[type="submit"]').textContent='保存议程';
            }
          }
        }
        if(editor?.kind==='todo-meeting' && ['todo.meeting.create','todo.meeting.update'].includes(command.type)){
          const saved=findMeeting(command.payload.meetingId || `todo-meeting:${actualCommand.id}`);
          if(saved && saved.title===command.payload.title && saved.description===command.payload.description && todoAssociationMatches(saved,command.payload,editor.baselineEventId)){
            editor.meetingId=saved.id;editor.baseline=meetingEditorBaseline(saved);editor.baselineEventId=saved.eventId;
            $('#tw-editor-title').textContent='编辑会议';
            $('#tw-todo-meeting-form button[type="submit"]').textContent='保存会议';
          }
        }
        if(['todo.meeting.setTime','todo.meeting.setCompleted'].includes(command.type) && editor?.kind==='todo-meeting-time' && editor.meetingId===command.payload.meetingId){
          const saved=findMeeting(editor.meetingId);
          if(saved && sameMeetingTime(saved.meetingTime,command.payload.meetingTime)){
            editor.baseline=saved.meetingTime;editor.baselineCompletedAt=saved.completedAt;
            if(command.type==='todo.meeting.setCompleted' && saved.completedAt){
              editor.completing=false;
              $('#tw-editor-title').textContent='调整会议时间';
              $('#tw-todo-meeting-time-form button[type="submit"]').textContent='保存时间';
            }
          }
        }
        if(command.type==='todo.event.setParent' && editor?.kind==='todo-event-parent' && editor.eventId===command.payload.eventId){
          const saved=findTodoEvent(editor.eventId);
          if(saved && !saved.deletedAt && (saved.parentId ?? null)===command.payload.parentId){
            revealTodoEventAncestors(saved);editor.baseline=command.payload.parentId;
          }
        }
        if(command.type==='todo.rename' && editor?.kind==='todo-event-todo-rename' && editor.todoId===command.payload.todoId){
          const saved=PlannerTodos.find(model,state.actor,editor.todoId);
          if(saved?.title===command.payload.title && todoAssociationMatches(saved,command.payload,editor.baselineEventId)){
            if((saved.eventId ?? null)!==editor.baselineEventId)revealTodoEventBranch(saved.eventId);
            editor.baseline=saved.title;
            editor.baselineEventId=saved.eventId ?? null;
          }
        }
        if(command.type==='todo.event.rename' && editor?.kind==='todo-event-rename' && editor.eventId===command.payload.eventId){
          const saved=findTodoEvent(editor.eventId);
          const expectedTag=Object.hasOwn(command.payload,'tag')?command.payload.tag:editor.baselineTag;
          if(saved && !saved.deletedAt && saved.title===command.payload.title && (saved.tag ?? null)===expectedTag &&
            (saved.parentId ?? null)===editor.baselineParentId){
            editor.baseline=saved.title;editor.baselineTag=expectedTag;
          }
        }
        if(command.type==='todo.adjustStart' && editor?.kind==='todo-start-time' && editor.todoId===command.payload.todoId){
          const saved=PlannerTodos.find(model,state.actor,editor.todoId);
          if(saved?.startedAt===command.payload.startedAt && saved.completedAt===JSON.parse(editor.baseline)[1])editor.baseline=todoStartBaseline(saved);
        }
        if(command.type==='todo.adjustPause' && editor?.kind==='todo-pause-time' && editor.todoId===command.payload.todoId && editor.index===command.payload.index){
          const saved=PlannerTodos.find(model,state.actor,editor.todoId),period=saved?.pausePeriods?.[editor.index];
          if(period?.startAt===command.payload.startAt && period.endAt===command.payload.endAt)editor.baseline=todoPauseBaseline(saved);
        }
        if(command.type==='weight.save' && editor?.kind==='weight'){
          const saved=(model.weightEntries || []).find(entry=>entry.owner===state.actor && entry.date===command.payload.date && !entry.deletedAt);
          if(saved && saved.kg===command.payload.kg){
            editor.baselines=editor.baselines.filter(entry=>!(entry.owner===state.actor && entry.date===saved.date));
            editor.baselines.push(clone(saved));
            if(editor.date===saved.date)editor.baseline=JSON.stringify(saved);
          }
        }
        if(command.type==='todo.update' && editor?.kind==='todo' && editor.todoId===command.payload.todoId){
          const saved=PlannerTodos.find(model,state.actor,editor.todoId);
          if(saved && saved.title===command.payload.title && saved.note===command.payload.note && (command.payload.weight===undefined || (saved.weight ?? 1)===command.payload.weight)){
            if(todoAssociationMatches(saved,command.payload,JSON.parse(editor.baseline).eventId))editor.baseline=JSON.stringify(saved);
          }
        }
        if(command.type==='workout.day.set' && editor?.type==='workout-day-location' && editor.date===command.payload.date){
          if(PlannerFitness.dayLocation(model,state.actor,editor.date)===command.payload.location)editor.baseline=workoutDayBaseline(editor.date);
        }
        if(command.type==='workout.update' && editor?.type==='workout-update' && editor.entryId===command.payload.entryId){
          const saved=(model.workoutEntries || []).find(entry=>entry.id===editor.entryId && !entry.deletedAt);
          if(saved && Object.entries(command.payload).every(([key,value])=>key==='entryId' || JSON.stringify(saved[key])===JSON.stringify(value)))editor.baseline=JSON.stringify(saved);
        }
        if(command.type==='exercise.update' && editor?.type==='exercise-update' && editor.exerciseId===command.payload.exerciseId){
          const saved=(model.exercises || []).find(item=>item.id===editor.exerciseId && !item.deletedAt);
          if(saved && Object.entries(command.payload).every(([key,value])=>key==='exerciseId' || saved[key]===value))editor.baseline=JSON.stringify(saved);
        }
        if(command.type==='diet.update' && editor?.type==='diet-update' && editor.entryId===command.payload.entryId){
          const saved=(model.dietEntries || []).find(entry=>entry.id===editor.entryId && !entry.deletedAt);
          if(saved && Object.entries(command.payload).every(([key,value])=>key==='entryId' || saved[key]===value))editor.baseline=JSON.stringify(saved);
        }
        if(command.type==='food.update' && editor?.type==='food-update' && editor.foodId===command.payload.foodId){
          const saved=(model.foods || []).find(food=>food.id===editor.foodId && !food.deletedAt);
          if(saved && Object.entries(command.payload).every(([key,value])=>key==='foodId' || saved[key]===value))editor.baseline=JSON.stringify(saved);
        }
        if(command.type==='diet.goal.update' && editor?.type==='goal-update' && editor.goalId===command.payload.goalId){
          const saved=(model.dietGoals || []).find(goal=>goal.id===editor.goalId && !goal.deletedAt);
          if(saved && Object.entries(command.payload).every(([key,value])=>key==='goalId' || saved[key]===value))editor.baseline=JSON.stringify(saved);
        }
        if(command.type==='materialWish.update' && editor?.kind==='material-wish' && editor.materialWishId===command.payload.id){
          const saved=materialWishById(editor.materialWishId);
          if(saved && Object.entries(command.payload).every(([key,value])=>saved[key]===value))editor.baseline=JSON.stringify(saved);
        }
        if(editor && editorForm && editor.pendingPayload===JSON.stringify(command.payload) && editor.submittedValues===JSON.stringify(Object.fromEntries(new FormData(editorForm)))){
          if(editor.kind==='todo-next-step')compactTodoFollowUp=null;
          if(command.type.startsWith('workout.') && !command.type.startsWith('workout.template.')){if(command.payload.date)fitnessDate=command.payload.date;fitnessView='daily';}
          if(command.type==='weight.save'){dietDate=command.payload.date;dietOwner=state.actor;dietView='daily';}
          if(command.type==='todo.event.create')finishTodoEventCreate(actualCommand);
          else if(editor.kind==='todo-communication')finishTodoCommunicationSave();
          else if(editor.kind==='todo-meeting')finishTodoMeetingSave(actualCommand);
          else if(editor.kind==='todo-meeting-time')finishTodoMeetingTimeSave();
          else if(editor.kind==='calendar-sport')finishCalendarSportSave();
          else if(editor.kind==='material-wish')finishMaterialWishSave();
          else closeEditor(true);
        }else if(actualCommand.type==='todo.meeting.createFollowUps' && editor?.kind==='todo-meeting-follow-ups' && editorForm && editor.pendingPayload===JSON.stringify(command.payload)){
          recoverMeetingFollowUpDraft(editorForm);
        }else if(editor?.pendingPayload===JSON.stringify(command.payload) && recoverWorkoutPlanEditor(actualCommand)){
          editorNotice('上次保存已确认。点击保存可提交当前修改。');
        }else if(editor?.pendingPayload===JSON.stringify(command.payload) && ['todo-communication','todo-meeting','todo-meeting-time','todo-event-create','todo-event-parent'].includes(editor.kind)){
          editorNotice('上次保存已确认。点击保存可提交当前修改。');
          $(editor.kind==='todo-meeting-time'?'#tw-todo-meeting-time-form [name="startTime"]':editor.kind==='todo-meeting'?'#tw-todo-meeting-form [name="title"]':'#tw-todo-communication-form [name="description"]')?.focus({preventScroll:true});
        }
        if(command.type==='requirement.create'){if(requirementDraft.trim()===command.payload.content){requirementDraft='';const input=$('#tw-requirement-form textarea');if(input)input.value='';}const notice=$('#tw-editor-notice');if(notice)notice.hidden=true;}
        if(form && ['memory.create','wish.create','wish.update','wish.delete','personal.create'].includes(command.type)){
          const values=Object.fromEntries(new FormData(form));
          const matches=Object.entries(command.payload).every(([key,value])=>key==='duration'?Number(values[key])===value:typeof values[key]==='string' && values[key].trim()===String(value));
          const rightKind=['memory.create','wish.delete'].includes(command.type) || values.kind===(command.type==='personal.create'?'personal':'shared');
          if(matches && rightKind){if(command.type==='memory.create')memoryEditor=false;else closeEditor();}
        }
        picked=null;focusedEvent=null;
      });return;
    }
    if(action==='retry-connection'){if(!busy)await startup();return;}
    if(action==='sign-out'){
      if(busy)return;
      sessionEpoch++;model=null;gate('正在退出登录…');busy=true;
      try{await client.signOut();gate('已退出，请使用你的账号登录。');}
      catch(error){gate(error.message || '退出未成功，请重试。');}
      finally{busy=false;}
      return;
    }
    if(action==='close-binding'){$('#tw-binding').hidden=true;$('#tw-binding-code').textContent='';$('#tw-binding-expiry').textContent='';return;}
    if(action==='create-binding'){
      if(busy || !client || !model)return;
      const epoch=sessionEpoch;busy=true;
      try{
        const data=await client.createBinding();if(epoch!==sessionEpoch)return;
        $('#tw-binding-code').textContent=data.code;
        $('#tw-binding-expiry').textContent=`有效至 ${new Date(data.expiresAt).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit'})}，限你本人使用一次；重新生成会使旧码失效。`;
        $('#tw-binding').hidden=false;$('#tw-binding').scrollIntoView({block:'nearest'});
      }catch(error){message=error.message || '绑定码生成失败，请重试。';$('#tw-feedback').textContent=message;}
      finally{busy=false;}
      return;
    }
    if(action==='export-data'){
      if(busy || !model)return;
      if(!await refresh(true))return;
      const blob=new Blob([JSON.stringify({exportedAt:new Date().toISOString(),model},null,2)],{type:'application/json'});
      const url=URL.createObjectURL(blob);const link=document.createElement('a');link.href=url;link.download=`一起安排-${today}-r${model.revision}.json`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);return;
    }
    if(action==='previous-week' || action==='next-week'){selectWeek(addDays(visibleWeek(),action==='previous-week'?-7:7));return;}
    if(action==='current-week'){selectWeek(today);return;}
    if(action==='toggle-workday'){
      const date=button.dataset.date;if(!validDate(date) || !inWindow(date))return;
      const next=!isWorkday(date);
      await sendCommand('workday.set',{date,isWorkday:next},`${formatDate(date)}已标为${next?'工作日，9:00–21:00 置灰，仍可安排事项':'休息日'}。`);
      const target=root.querySelector(`[data-action="toggle-workday"][data-date="${date}"]`);if(target)target.focus({preventScroll:true});return;
    }
    if(action==='save-new' || action==='save-memory' || action==='confirm-delete' || action==='save-calendar'){
      const form=button.closest('form');
      const markingOnly=action==='save-new' && editor?.kind==='personal' && !form.querySelector('[data-action="save-new-sport"]').hidden;
      if(markingOnly || form.reportValidity())form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
      return;
    }
    if(action==='open-library'){selectTaskTab('wishes');return;}
    if(action==='open-undecided' || action==='open-deferred'){
      const groups=taskGroups();const wish=groups[action==='open-undecided'?'undecided':'deferred'][0];
      if(wish){state.tab='wishes';picked=null;focusedEvent=null;libraryFocus=wish.id;refreshTaskPane();persist();}return;
    }
    if(action==='new-memory'){memoryEditor=true;refreshTaskPane();$('#tw-memory-form [name="title"]').focus({preventScroll:true});return;}
    if(action==='cancel-memory'){memoryEditor=false;refreshTaskPane();return;}
    if(action==='new'){newEditor(null,null,button);return;}
    if(['edit-wish','delete-wish','restore-wish'].includes(action)){
      const ownWish=model?.wishes.find(item=>item.id===button.dataset.id && item.owner===state.actor);
      if(!ownWish)return;
      if(action==='edit-wish'){newEditor(null,ownWish,button);return;}
      if(action==='delete-wish'){deleteWishEditor(ownWish,button);return;}
      if(ownWish.deletedAt)await sendCommand('wish.restore',{wishId:ownWish.id},'愿望已恢复到清单，原有日程保留。',()=>{libraryFocus=ownWish.id;});
      return;
    }
    if(action==='close'){cancelEditor();return;}
    if(action==='pick'){chooseSource(button.dataset.source);return;}
    if(action==='cancel-pick'){picked=null;message='';refreshTaskPane();return;}
    if(action==='close-detail'){focusedEvent=null;refreshTaskPane();return;}
    if(action==='edit-calendar' || action==='delete-calendar'){
      const selected=allCalendarEvents().find(item=>item.eventKey===button.dataset.eventKey);
      if(selected)calendarEditor(selected,editor?.trigger || button,action==='delete-calendar');return;
    }
    if(action==='event-detail'){
      const selected=allCalendarEvents().find(item=>item.eventKey===button.dataset.eventKey);
      if(selected && $('#tw-editor').hidden){focusedEvent=selected.eventKey;picked=null;message='';syncCalendarSelection();eventDetailsEditor(selected,button);}
      return;
    }
    if(action==='time-slot'){
      if(sourceInfo(picked))placeSource(picked,button.dataset.date,Number(button.dataset.start));
      else personalEditor(button.dataset.date,Number(button.dataset.start),undefined,button);
      return;
    }
    const inEventDetails=editor?.kind==='detail' && Boolean(button.closest('#tw-editor'));
    const wish=(!inEventDetails && state.tab==='wishes'?PlannerView.projectLibrary(model,state.actor,state.weekStart):state.wishes).find(w=>w.id===button.dataset.id);if(!wish)return;
    if(action==='promote-week'){
      state.tab='weekend';picked=`draft:${wish.id}`;focusedEvent=null;closeEditor();update('在日历上点选或拖选时间，向'+names[other()]+'提出安排。');return;
    }
    if(action==='return-library' && !wish.confirmed && !wish.proposal){
      await sendCommand('round.return',{roundId:wish.roundId},'已撤回这次商量，愿望留待以后。',()=>{picked=null;focusedEvent=null;});return;
    }
    if(action==='open-history' && wish.lastRound){
      selectWeek(button.dataset.week || wish.lastRound.weekStart);
      const historical=state.wishes.find(item=>item.id===wish.id);
      if(historical.proposal || historical.confirmed)openSchedule(historical);
      else{state.tab='weekend';focusedEvent=`intent:${wish.id}`;refreshTaskPane();persist();}
      return;
    }
    if(action==='open-week-item'){
      const targetWeek=wishWeek(wish);if(targetWeek && targetWeek!==state.weekStart){state.weekStart=targetWeek;project();render(true);}
      state.tab='weekend';picked=null;focusedEvent=`intent:${wish.id}`;
      if(taskBucket(wish)==='waiting')waitingOpen=true;
      refreshTaskPane();persist();return;
    }
    if(action==='respond' && inSelectedWeek(wish) && !wish.confirmed && !wish.proposal && ['yes','talk','no'].includes(button.dataset.value)){
      await sendCommand('round.respond',{roundId:wish.roundId,value:button.dataset.value},'已记录你的回应。双方都想做后，可以在时间窗口排期。',()=>{picked=null;focusedEvent=null;});return;
    }
    if(action==='open-schedule')openSchedule(wish);
    if(action==='decline-time' && inSelectedWeek(wish) && (state.tab==='weekend' || inEventDetails) && wish.proposal){await sendCommand('time.withdraw',{roundId:wish.roundId,proposalId:wish.proposal.id},wish.confirmed?'已撤下新时间提议，日历只保留新提议。':'已移出日历，回到愿望列表。',()=>{picked=null;focusedEvent=null;closeEditor(true);});return;}
    if(action==='confirm' && inSelectedWeek(wish) && (state.tab==='weekend' || inEventDetails) && wish.proposal){
      const hit=conflict(wish.proposal,['A','B'],wish.id);
      if(hit){update(`这个时间与${hit}冲突，请换个时间。`);return;}
      await sendCommand('time.confirm',{roundId:wish.roundId,proposalId:wish.proposal.id},'你的确认已保存；双方同意后进入共同日程。',()=>{focusedEvent=null;picked=null;closeEditor(true);});
    }
  });
  root.addEventListener('submit', async event => {
    event.preventDefault();const form=event.target;const values=Object.fromEntries(new FormData(form));
    if(form.id==='tw-material-wish-form'){
      if(busy || editor?.kind!=='material-wish' || !form.reportValidity())return;
      if(client?.pendingCommand()){editorNotice('请先核对上次保存，再保存物料。');return;}
      const id=editor.materialWishId;
      const item=id && materialWishById(id);
      if(id && (!item || JSON.stringify(item)!==editor.baseline)){editorError('这条物料已更新，请重新打开后编辑。');return;}
      let payload;
      try{payload=PlannerMaterialWishes.readForm(values);}
      catch(error){editorError(error.message);return;}
      if(id)payload.id=id;
      editor.pendingPayload=JSON.stringify(payload);editor.submittedValues=JSON.stringify(values);
      await sendCommand(id?'materialWish.update':'materialWish.create',payload,id?'物料已更新。':'已加入先放放。',finishMaterialWishSave);return;
    }
    if(form.id==='tw-calendar-sport-mark-form'){
      if(busy || editor?.type!=='sport-mark')return;
      if(client?.pendingCommand()){editorNotice('请先核对上次保存，再保存这条运动。');return;}
      const current=allCalendarEvents().find(item=>item.eventKey===editor.eventKey);
      const source=calendarSportSource(current);
      const marked=current && calendarSportForEvent(current);
      if(!source || source.sourceId!==editor.source.sourceId || current.date!==editor.date || marked?.recordedAt || marked?.id!==editor.sportId || marked?.kind!==editor.sportKind){editorError('日程或运动标记已更新，请重新打开日程。');return;}
      if(!calendarSportKinds.includes(values.kind)){editorError('请选择运动类型。');return;}
      const payload={...source,kind:values.kind};
      const recording=event.submitter?.dataset.action==='calendar-sport-save-new';
      if(recording){
        if(current.date>today){editorError('运动当天可保存实际记录。');return;}
        if(!form.reportValidity())return;
        try{payload.record=PlannerCalendarSports.readForm(values,values.kind);}
        catch(error){editorError(error.message);return;}
      }
      editor.pendingPayload=JSON.stringify(payload);editor.submittedValues=JSON.stringify(values);
      await sendCommand('calendarSport.mark',payload,recording?'运动记录已保存。':'已保存运动标记。',finishCalendarSportSave);return;
    }
    if(form.id==='tw-calendar-sport-form' || form.id==='tw-calendar-sport-remove-form'){
      const removing=form.id==='tw-calendar-sport-remove-form';
      if(busy || editor?.type!==(removing?'sport-remove':'sport-record') || !form.reportValidity())return;
      if(client?.pendingCommand()){editorNotice('请先核对上次保存，再修改这条运动。');return;}
      const raw=calendarSportById(editor.sportId);
      const row=raw && PlannerCalendarSports.find(model,state.actor,raw.sourceType,raw.sourceId);
      if(!row || JSON.stringify(raw)!==editor.baseline || row.date!==editor.date){editorError('日程或运动记录已更新，请重新打开。');return;}
      let fields={};
      if(!removing){
        try{fields=PlannerCalendarSports.readForm(values,row.kind,{recorded:Boolean(row.recordedAt),originalDurationMinutes:row.durationMinutes});}
        catch(error){editorError(error.message);return;}
      }
      const payload={id:row.id,...fields};
      editor.pendingPayload=JSON.stringify(payload);editor.submittedValues=JSON.stringify(values);
      await sendCommand(removing?'calendarSport.remove':'calendarSport.save',payload,removing?'已移除运动。':'运动记录已保存。',finishCalendarSportSave);return;
    }
    if(form.id==='tw-todo-meeting-delete-form'){
      if(busy || editor?.kind!=='todo-meeting-delete')return;
      if(client?.pendingCommand()){editorNotice('请先核对上次保存，再删除会议。');return;}
      const meeting=findMeeting(editor.meetingId);
      if(!meeting || JSON.stringify(meeting)!==editor.baseline){
        editorError('会议已更新，请关闭后查看最新内容。');return;
      }
      const payload={meetingId:meeting.id};
      editor.pendingPayload=JSON.stringify(payload);editor.submittedValues=JSON.stringify(values);
      await sendCommand('todo.meeting.delete',payload,'已删除会议。',()=>closeEditor(true));return;
    }
    if(form.id==='tw-todo-meeting-form'){
      if(busy || editor?.kind!=='todo-meeting' || !form.reportValidity())return;
      if(client?.pendingCommand()){editorNotice('请先核对上次保存，再保存会议。');return;}
      const meeting=editor.meetingId?findMeeting(editor.meetingId):null;
      if(editor.meetingId && (!meeting || meetingEditorBaseline(meeting)!==editor.baseline)){
        editorError('会议已更新，请关闭后查看最新内容。');return;
      }
      const title=values.title.trim(),description=values.description.trim();
      if(!title || title.length>120){editorError('请填写 1 至 120 字的会议名称。');return;}
      if(description.length>2000){editorError('会议议程最多填写 2000 字。');return;}
      let association;
      try{association=PlannerTodos.readEvent(values,meeting?.eventId);}
      catch(error){editorError(error.message);return;}
      if(meeting && title===meeting.title && description===meeting.description && !Object.keys(association).length){finishTodoMeetingSave();return;}
      const payload={title,description,...association,...(meeting?{meetingId:meeting.id}:{})};
      editor.pendingPayload=JSON.stringify(payload);editor.submittedValues=JSON.stringify(values);
      await sendCommand(meeting?'todo.meeting.update':'todo.meeting.create',payload,meeting?'已保存会议。':'已新建会议。',(_data,command)=>finishTodoMeetingSave(command));
      return;
    }
    if(form.id==='tw-todo-meeting-time-form'){
      if(busy || editor?.kind!=='todo-meeting-time' || !form.reportValidity())return;
      let startAt,endAt;
      try{
        startAt=readAdjustedTodoTime(values.startDate,values.startTime,editor.baseline?.startAt);
        endAt=readAdjustedTodoTime(values.endDate,values.endTime,editor.baseline?.endAt);
        if(endAt<=startAt)throw new Error('结束时间需要晚于开始时间。');
        if((editor.completing || editor.baselineCompletedAt) && Date.parse(endAt)>Date.now())throw new Error('已完成会议的结束时间不能晚于现在。');
      }catch(error){editorError(error.message);return;}
      await saveTodoMeetingTime(form,{startAt,endAt});return;
    }
    if(form.id==='tw-todo-communication-form'){
      if(busy || editor?.kind!=='todo-communication' || !form.reportValidity())return;
      if(client?.pendingCommand()){editorNotice('请先核对上次保存，再保存内容。');return;}
      const todo=PlannerTodos.find(model,state.actor,editor.todoId);
      const description=values.description.trim(),kind=editor.communicationKind;
      if(!description || description.length>2000){editorError(`请填写 1 至 2000 字的${kind==='notice'?'周知内容':'会议议程'}。`);return;}
      if(kind==='meeting'){
        const meeting=editor.meetingId?findMeeting(editor.meetingId):null;
        if(!todo || (editor.meetingId?(!meeting || meeting.description!==editor.baseline):Boolean(todo.meetingId || todo.communication))){
          editorError('这条记录已更新，请关闭后查看最新内容。');return;
        }
        if(meeting && description===meeting.description){finishTodoCommunicationSave();return;}
        const payload=meeting?{meetingId:meeting.id,title:meeting.title,description}:{todoId:todo.id,description};
        const suffix=PlannerTodos.getSlots(model,state.actor).some(ref=>ref?.todoId===todo.id)?'，格子已腾出':'';
        editor.pendingPayload=JSON.stringify(payload);editor.submittedValues=JSON.stringify(values);
        await sendCommand(meeting?'todo.meeting.update':'todo.meeting.convert',payload,meeting?'已保存内容。':`已转为会议${suffix}。`,finishTodoCommunicationSave);
        return;
      }
      if(!todo || todo.communication?.description!==editor.baseline){
        editorError('这条记录已更新，请关闭后查看最新内容。');return;
      }
      if(todo.meetingId || todo.communication && todo.communication.kind!=='notice'){editorError('这条记录已更新，请关闭后查看最新内容。');return;}
      const editing=Boolean(todo.communication);
      if(editing && description===todo.communication.description){finishTodoCommunicationSave();return;}
      const payload={todoId:todo.id,description,...(editing?{}:{kind})};
      const suffix=PlannerTodos.getSlots(model,state.actor).some(ref=>ref?.todoId===todo.id)?'，格子已腾出':'';
      editor.pendingPayload=JSON.stringify(payload);editor.submittedValues=JSON.stringify(values);
      await sendCommand(editing?'todo.communication.update':'todo.communication.convert',payload,editing?'已保存内容。':`已转为周知${suffix}。`,finishTodoCommunicationSave);
      return;
    }
    if(form.id==='tw-todo-event-parent-form'){
      if(busy || editor?.kind!=='todo-event-parent' || !form.reportValidity())return;
      if(client?.pendingCommand()){editorNotice('请先核对上次保存，再调整上级事件。');return;}
      const eventRecord=findTodoEvent(editor.eventId);
      const keepParent=form.elements.parentId.selectedOptions[0]?.hasAttribute('data-keep-current-event');
      const parentId=keepParent?editor.baseline:values.parentId || null;
      if(!eventRecord || eventRecord.deletedAt || (eventRecord.parentId ?? null)!==editor.baseline){
        editorError('这个事件的上级已更新，请关闭后查看最新记录。');return;
      }
      if(parentId===editor.baseline){closeEditor(true);return;}
      const payload={eventId:eventRecord.id,parentId};
      editor.pendingPayload=JSON.stringify(payload);editor.submittedValues=JSON.stringify(values);
      await sendCommand('todo.event.setParent',payload,parentId?'已设置上级事件。':'已移到顶层。',()=>{
        revealTodoEventAncestors(findTodoEvent(eventRecord.id));closeEditor(true);
      });
      return;
    }
    if(form.id==='tw-todo-event-create-form'){
      if(busy || editor?.kind!=='todo-event-create' || !form.reportValidity())return;
      if(client?.pendingCommand()){editorNotice('请先核对上次保存，再新增事件。');return;}
      let title;
      try{title=PlannerTodos.readEventTitle(values.title);}
      catch(error){editorError(error.message);return;}
      const payload={title,parentId:values.parentId || null};
      if(!payload.parentId && values.tag)payload.tag=values.tag;
      editor.pendingPayload=JSON.stringify(payload);editor.submittedValues=JSON.stringify(values);
      await sendCommand('todo.event.create',payload,'事件已创建。',(_data,command)=>finishTodoEventCreate(command));
      return;
    }
    if(form.id==='tw-todo-event-name-form' || form.id==='tw-todo-event-rename-form'){
      const isEvent=form.id==='tw-todo-event-name-form';
      if(busy || editor?.kind!==(isEvent?'todo-event-rename':'todo-event-todo-rename') || !form.reportValidity())return;
      if(client?.pendingCommand()){editorNotice('请先核对上次保存，再编辑。');return;}
      const record=isEvent?findTodoEvent(editor.eventId):PlannerTodos.find(model,state.actor,editor.todoId);
      const changed=record && (isEvent
        ? (record.tag ?? null)!==editor.baselineTag || (record.parentId ?? null)!==editor.baselineParentId
        : (record.eventId ?? null)!==editor.baselineEventId);
      if(!record || record.deletedAt || record.title!==editor.baseline || changed){
        editorError(isEvent?'这个事件的名称、标签或上级已更新，请关闭后查看最新记录。':'这条待办的名称或归属已更新，请关闭后查看最新记录。');return;
      }
      let title,association={};
      try{
        title=isEvent?PlannerTodos.readEventTitle(values.title):PlannerTodos.readForm(values).title;
        if(isEvent){
          const tag=values.tag || null;
          if(!record.parentId && values.tag!==undefined && tag!==editor.baselineTag)association={tag};
        }else association=PlannerTodos.readEvent(values,record.eventId);
      }
      catch(error){editorError(error.message);return;}
      if(title===record.title && !Object.keys(association).length){closeEditor(true);return;}
      const payload={...(isEvent?{eventId:record.id}:{todoId:record.id}),title,...association};
      editor.pendingPayload=JSON.stringify(payload);editor.submittedValues=JSON.stringify(values);
      await sendCommand(isEvent?'todo.event.rename':'todo.rename',payload,isEvent?'事件已保存。':'待办已保存。',()=>{
        if(!isEvent && Object.keys(association).length){
          const saved=PlannerTodos.find(model,state.actor,editor.todoId);
          if(saved)revealTodoEventBranch(saved.eventId);
        }
        closeEditor(true);
      });
      return;
    }
    if(form.id==='tw-todo-event-delete-form'){
      if(busy || editor?.kind!=='todo-event-delete')return;
      if(client?.pendingCommand()){editorNotice('请先核对上次保存，再删除事件。');return;}
      const eventId=editor.eventId;
      const eventRecord=findTodoEvent(eventId);
      if(!eventRecord || eventRecord.deletedAt){finishTodoEventDelete(eventId);update('这个事件已删除。');return;}
      await sendCommand('todo.event.delete',{eventId},'事件已删除，关联待办和历史保留。',()=>finishTodoEventDelete(eventId));
      return;
    }
    if(form.id==='tw-todo-report-form'){
      if(!busy && editor?.kind==='todo-report')await copyTodoReport(values);
      return;
    }
    if(form.id==='tw-reflection-form'){
      if(busy || reflectionComposing || !form.reportValidity())return;
      reflectionDraft=String(values.content || '');
      const content=reflectionDraft.trim();
      if(!content || content.length>1000){$('#tw-feedback').textContent='请写下 1 至 1000 字的随手记。';return;}
      await sendCommand('reflection.create',{content},'已保存随手记。',(_data,command)=>{
        finishReflectionSave(command);
        queueMicrotask(()=>$('#tw-reflection-text')?.focus({preventScroll:true}));
      });return;
    }
    if(form.id==='tw-todo-pick-form' || form.id==='tw-todo-quick-create-form'){
      if(busy || editor?.kind!=='todo-pick' || !form.reportValidity())return;
      const slot=editor.slot,slots=PlannerTodos.getSlots(model,state.actor),current=slots[slot];
      if(JSON.stringify(current)!==editor.baseline || PlannerTodos.find(model,state.actor,current?.todoId)?.startedAt){editorError('这一格已在另一窗口更新，请关闭后核对，再重新选择。');return;}
      const create=form.id==='tw-todo-quick-create-form';
      let payload;
      if(create){
        try{const {title}=PlannerTodos.readForm(values);payload={title,slot,...PlannerTodos.readEvent(values)};}
        catch(error){editorError(error.message);return;}
      }else{
        const todo=PlannerTodos.find(model,state.actor,values.todoId);
        if(!todo || todo.completed || slots.some((item,index)=>index!==slot && item?.todoId===todo.id)){editorError('这件待办已完成或已在其它格，请重新选择。');return;}
        payload={slot,todoId:todo.id};
      }
      editor.pendingPayload=JSON.stringify(payload);editor.submittedValues=JSON.stringify(todoPickerDraft());
      await sendCommand(create?'todo.create':'todo.slot.set',payload,create?'已新建待办并放入这格。':'这一格已选好待办。',()=>closeEditor(true));return;
    }
    if(form.id==='tw-todo-start-time-form'){
      if(busy || editor?.kind!=='todo-start-time' || !form.reportValidity())return;
      if(client?.pendingCommand()){editorNotice('请先核对上次保存，再修改时间。');return;}
      const todo=PlannerTodos.find(model,state.actor,editor.todoId);
      if(!todo?.startedAt || todoStartBaseline(todo)!==editor.baseline){editorError('这件待办的时间已在另一窗口更新，请关闭后查看最新记录。');return;}
      let startedAt;
      try{startedAt=readAdjustedTodoTime(values.date,values.time,todo.startedAt);}
      catch(error){editorError(error.message);return;}
      if(todo.completed && Date.parse(startedAt)>Date.parse(todo.completedAt)){editorError('开始时间不能晚于完成时间。');return;}
      if(todo.pausePeriods?.length && Date.parse(startedAt)>Date.parse(todo.pausePeriods[0].startAt)){
        editorError('开始时间不能晚于第一次暂停时间。');return;
      }
      const payload={todoId:todo.id,startedAt};
      editor.pendingPayload=JSON.stringify(payload);editor.submittedValues=JSON.stringify(values);
      await sendCommand('todo.adjustStart',payload,'开始时间已更新。',()=>closeEditor(true));return;
    }
    if(form.id==='tw-todo-pause-time-form'){
      if(busy || editor?.kind!=='todo-pause-time' || !form.reportValidity())return;
      if(client?.pendingCommand()){editorNotice('请先核对上次保存，再修改时间。');return;}
      const todo=PlannerTodos.find(model,state.actor,editor.todoId);
      const {index}=editor,period=todo?.pausePeriods?.[index];
      if(!period || todoPauseBaseline(todo)!==editor.baseline){
        editorError('这件待办的时间已在另一窗口更新，请关闭后查看最新记录。');return;
      }
      let payload;
      try{
        const startAt=readAdjustedTodoTime(values.startDate,values.startTime,period.startAt);
        const endAt=period.endAt?readAdjustedTodoTime(values.endDate,values.endTime,period.endAt):undefined;
        if(endAt && endAt<startAt)throw new Error('继续时间不能早于暂停时间。');
        payload={todoId:todo.id,index,startAt,...(endAt?{endAt}:{})};
      }catch(error){editorError(error.message);return;}
      editor.pendingPayload=JSON.stringify(payload);editor.submittedValues=JSON.stringify(values);
      await sendCommand('todo.adjustPause',payload,'暂停记录已更新。',()=>closeEditor(true));return;
    }
    if(form.id==='tw-todo-pause-operation-form'){
      if(busy || editor?.kind!=='todo-pause-operation' || todoPauseAwaitingReceipt())return;
      const {todoId,index,merge,baseline}=editor,todo=PlannerTodos.find(model,state.actor,todoId);
      if(!todo?.pausePeriods?.[index] || todoPauseBaseline(todo)!==baseline || merge && !PlannerTodos.canMergePauses(todo,index)){
        editorError('这件待办的暂停记录已更新，请返回时间记录后重新选择。');return;
      }
      const payload={todoId,index};editor.pendingPayload=JSON.stringify(payload);
      await sendCommand(merge?'todo.mergePauses':'todo.removePause',payload,merge?'相邻暂停已合并。':'暂停记录已删除。',
        (_data,command)=>finishTodoPauseOperation(command));return;
    }
    if(form.id==='tw-todo-record-completed-form'){
      if(busy || editor?.kind!=='todo-record-completed' || !form.reportValidity())return;
      let payload;
      try{
        const {title}=PlannerTodos.readForm(values),end=readTodoDateTime(values.endDate,values.endTime);
        const start=values.startTime?readTodoDateTime(values.startDate,values.startTime):null;
        if(start && start>end)throw new Error('开始时间不能晚于完成时间。');
        payload={title,completedAt:end.toISOString(),...(start?{startedAt:start.toISOString()}:{}),...PlannerTodos.readEvent(values)};
      }catch(error){editorError(error.message);return;}
      editor.pendingPayload=JSON.stringify(payload);editor.submittedValues=JSON.stringify(values);
      await sendCommand('todo.recordCompleted',payload,'已补录完成事项。',()=>closeEditor(true));return;
    }
    if(form.id==='tw-todo-break-form'){
      if(busy || editor?.kind!=='todo-break' || todoBreakDraft?.date!==editor.date || !form.reportValidity())return;
      const start=values.start,end=values.midnight?'24:00':values.end;
      if(end<=start){editorError('结束时间需要晚于开始时间。');return;}
      closeEditor();addTodoBreakDraft(start,end);
      $(`[data-break-field="start"][data-index="${todoBreakDraft.ranges.length-1}"]`)?.focus({preventScroll:true});return;
    }
    if(form.id==='tw-todo-meeting-follow-ups-form'){
      if(busy || editor?.kind!=='todo-meeting-follow-ups' || !form.reportValidity())return;
      if(client?.pendingCommand()){editorNotice('请先核对上次保存，再创建下一步待办。');return;}
      const source=findMeeting(editor.meetingId);
      if(!source?.completedAt){editorError('会议的完成状态已变更，请关闭后重新查看。');return;}
      const rows=meetingFollowUpRows(form);
      if(rows.length<1 || rows.length>meetingFollowUpLimit){editorError('请选择 1 至 20 条下一步待办。');return;}
      let tasks;
      try{
        tasks=rows.map((row,index)=>{
          const suffix=`-${row.dataset.meetingFollowUpRow}`;
          try{
            const {title}=PlannerTodos.readForm({title:values[`title${suffix}`]});
            const association=PlannerTodos.readEvent({eventId:values[`eventId${suffix}`],eventTitle:values[`eventTitle${suffix}`]});
            return {title,...association,...(values[`putInSlot${suffix}`]==='1'?{putInSlot:true}:{})};
          }catch(error){throw new Error(`第 ${index+1} 条待办：${error.message}`);}
        });
      }catch(error){editorError(error.message);return;}
      const payload={meetingId:source.id,tasks};
      editor.pendingPayload=JSON.stringify(payload);editor.submittedValues=JSON.stringify(values);
      await sendCommand('todo.meeting.createFollowUps',payload,`已新建 ${tasks.length} 条下一步待办。`,()=>closeEditor(true));return;
    }
    if(form.id==='tw-todo-next-step-form'){
      if(busy || editor?.kind!=='todo-next-step' || !form.reportValidity())return;
      const source=PlannerTodos.find(model,state.actor,editor.todoId);
      if(!source?.completed){editorError('来源事项的完成状态已变更，请关闭后重新查看。');return;}
      let payload;
      const slot=editor.slot,free=PlannerTodos.getSlots(model,state.actor)[slot]===null;
      try{const {title}=PlannerTodos.readForm(values);payload={title,followUpOf:source.id,...(free?{slot}:{}),...PlannerTodos.readEvent(values)};}
      catch(error){editorError(error.message);return;}
      editor.pendingPayload=JSON.stringify(payload);editor.submittedValues=JSON.stringify(values);
      await sendCommand('todo.create',payload,free?'已新建下一步并放入这格。':'已新建下一步待办。',()=>{compactTodoFollowUp=null;closeEditor(true);});return;
    }
    if(form.id==='tw-weight-form' || form.id==='tw-weight-delete-form'){
      if(busy || editor?.kind!=='weight')return;
      let payload;
      try{
        if(form.id==='tw-weight-delete-form'){
          if(weightDayBaseline(editor.date)!==editor.baseline)throw new Error('这天的体重已更新，请关闭后核对，再重新修改。');
          payload={entryId:editor.entryId};
        }else{
          if(!form.reportValidity())return;
          payload=PlannerWeight.readForm(values,{today});
          const original=JSON.stringify(editor.baselines.find(entry=>entry.owner===state.actor && entry.date===payload.date && !entry.deletedAt) || null);
          if(weightDayBaseline(payload.date)!==original)throw new Error('这天的体重已更新，请关闭后核对，再重新修改。');
          if(editor.entryId && payload.date!==editor.date)throw new Error('修改体重时请保留原日期，其他日期可单独录入。');
        }
      }catch(error){editorError(error.message);return;}
      const type=form.id==='tw-weight-delete-form'?'weight.delete':'weight.save';
      editor.pendingPayload=JSON.stringify(payload);editor.submittedValues=JSON.stringify(values);
      await sendCommand(type,payload,type==='weight.delete'?'体重记录已删除，趋势已更新。':'每日体重已保存，趋势已更新。',()=>{if(payload.date)dietDate=payload.date;dietOwner=state.actor;dietView='daily';closeEditor(true);});return;
    }
    if(form.id==='tw-todo-form' || form.id==='tw-todo-delete-form'){
      if(busy || editor?.kind!=='todo')return;
      const current=editor.todoId?PlannerTodos.find(model,state.actor,editor.todoId):null;
      if(editor.todoId && (!current || JSON.stringify(current)!==editor.baseline)){editorError('这条 Todo 已更新，请关闭后核对，再重新修改。');return;}
      let payload;
      try{
        if(form.id==='tw-todo-delete-form')payload={todoId:editor.todoId};
        else{
          if(!form.reportValidity())return;
          payload={...PlannerTodos.readForm(values),...PlannerTodos.readEvent(values,current?.eventId)};
          if(editor.todoId)payload.todoId=editor.todoId;
        }
      }catch(error){editorError(error.message);return;}
      const type=form.id==='tw-todo-delete-form'?'todo.delete':editor.todoId?'todo.update':'todo.create';
      editor.pendingPayload=JSON.stringify(payload);editor.submittedValues=JSON.stringify(values);
      await sendCommand(type,payload,type==='todo.delete'?'Todo 已删除。':'Todo 已保存。',()=>{if(type==='todo.delete' && selectedTodoId===editor.todoId)selectedTodoId=null;closeEditor(true);});return;
    }
    if(form.id==='tw-workout-template-form' || form.id==='tw-workout-template-delete-form'){
      if(busy || editor?.kind!=='fitness-template')return;
      if(workoutSavePending())return;
      const {templateId}=editor;
      if(templateId && JSON.stringify(PlannerFitness.templateFor(model,state.actor,templateId))!==editor.baseline){editorError('这个模板已更新，请关闭后核对最新内容。');return;}
      const deleting=form.id==='tw-workout-template-delete-form';
      let payload;
      try{
        if(!form.reportValidity())return;
        payload=deleting?{templateId}:PlannerFitness.readTemplateForm(values);
        if(templateId)payload.templateId=templateId;
      }catch(error){editorError(error.message);return;}
      const type=deleting?'workout.template.delete':templateId?'workout.template.update':'workout.template.create';
      editor.pendingPayload=JSON.stringify(payload);editor.submittedValues=JSON.stringify(values);
      await sendCommand(type,payload,deleting?'训练模板已删除。':'训练模板已保存。',()=>closeEditor(true));return;
    }
    if(form.id==='tw-workout-plan-select-form'){
      if(busy || !canOpenEditor() || fitnessView!=='daily' || fitnessDate!==today || values.date!==today || !form.reportValidity())return;
      const template=PlannerFitness.templateFor(model,state.actor,values.templateId);
      if(!template){
        const error=form.querySelector('[data-workout-plan-error]');
        if(error){error.textContent='请选择可用的训练模板。';error.hidden=false;}
        return;
      }
      if(PlannerFitness.planFor(model,state.actor,today)?.templateId===template.id)return;
      if(await sendCommand('workout.plan.select',{date:today,templateId:template.id},'今天的训练计划已设置。')){
        ($('[data-action="workout-plan-log"]') || $('[data-action="workout-plan-replace"]'))?.focus({preventScroll:true});
      }
      return;
    }
    if(form.id==='tw-workout-plan-replace-form'){
      if(busy || editor?.type!=='workout-plan-replace' || !form.reportValidity())return;
      if(workoutSavePending())return;
      const item=todayWorkoutPlanItem(editor.planItemId);
      if(!item || item.exerciseId!==editor.exerciseId || PlannerFitness.planItemEntry(model,state.actor,item)){editorError('这个计划动作已更新，请关闭后核对。');return;}
      const exerciseId=values.exerciseId;
      if(!(model.exercises || []).some(exercise=>exercise.id===exerciseId && !exercise.deletedAt)){editorError('请选择可用的健身动作。');return;}
      if(exerciseId===item.exerciseId){closeEditor(true);return;}
      const payload={date:today,itemId:item.id,exerciseId};
      editor.pendingPayload=JSON.stringify(payload);editor.submittedValues=JSON.stringify(values);
      await sendCommand('workout.plan.replace',payload,'今天的计划动作已替换。',()=>closeEditor(true));return;
    }
    if(form.id==='tw-exercise-form' || form.id==='tw-exercise-delete-form'){
      if(busy || !editor?.type.startsWith('exercise-'))return;
      const current=editor.exerciseId?(model.exercises || []).find(item=>item.id===editor.exerciseId):null;
      if(editor.exerciseId && (!current || current.deletedAt || JSON.stringify(current)!==editor.baseline)){editorError('这个动作已更新，请关闭后核对最新内容，再重新修改。');return;}
      let payload;
      try{
        if(form.id==='tw-exercise-delete-form')payload={exerciseId:editor.exerciseId};
        else{if(!form.reportValidity())return;payload=PlannerFitness.readExerciseForm(values);if(editor.exerciseId)payload.exerciseId=editor.exerciseId;}
      }catch(error){editorError(error.message);return;}
      const type=form.id==='tw-exercise-delete-form'?'exercise.delete':editor.exerciseId?'exercise.update':'exercise.create';
      editor.pendingPayload=JSON.stringify(payload);editor.submittedValues=JSON.stringify(values);
      await sendCommand(type,payload,type==='exercise.delete'?'动作已移除，训练历史保留。':'健身动作已保存。',(_data,command)=>{if(!finishQuickExerciseCreation(command))closeEditor(true);});return;
    }
    if(form.id==='tw-workout-day-form'){
      if(busy || editor?.type!=='workout-day-location')return;
      if(values.date!==editor.date || workoutDayBaseline(editor.date)!==editor.baseline){editorError('当天地点已更新，请关闭后核对最新地点，再重新修改。');return;}
      let payload;
      try{if(!form.reportValidity())return;payload=PlannerFitness.readDayForm(values,{today});}
      catch(error){editorError(error.message);return;}
      editor.pendingPayload=JSON.stringify(payload);editor.submittedValues=JSON.stringify(values);
      await sendCommand('workout.day.set',payload,'当天地点已保存，所有动作共用。',()=>{fitnessDate=payload.date;fitnessView='daily';closeEditor(true);});return;
    }
    if(form.id==='tw-workout-form' || form.id==='tw-workout-delete-form'){
      if(busy || !editor?.type.startsWith('workout-'))return;
      if(editor.planItemId && workoutSavePending())return;
      const current=editor.entryId?(model.workoutEntries || []).find(item=>item.id===editor.entryId):null;
      if(editor.entryId && (!current || current.deletedAt || current.owner!==state.actor || JSON.stringify(current)!==editor.baseline)){editorError('这条训练记录已更新，请关闭后核对最新内容，再重新修改。');return;}
      let payload;
      try{
        if(form.id==='tw-workout-delete-form')payload={entryId:editor.entryId};
        else{
          if(!form.reportValidity())return;
          payload=PlannerFitness.readForm(values,{today});
          if(payload.date>today)throw new Error('训练记录请选择今天或以前的日期。');
          if(editor.planItemId){
            const item=PlannerFitness.planFor(model,state.actor,editor.date)?.items.find(item=>item.id===editor.planItemId);
            if(!item || item.exerciseId!==editor.exerciseId || payload.date!==editor.date || payload.exerciseId!==editor.exerciseId || PlannerFitness.planItemEntry(model,state.actor,item)?.id!==editor.entryId)throw new Error('这个计划动作已更新，请关闭后核对。');
            if(!editor.entryId)payload.planItemId=item.id;
          }
          if(editor.entryId)payload.entryId=editor.entryId;
        }
      }catch(error){editorError(error.message);return;}
      const type=form.id==='tw-workout-delete-form'?'workout.delete':editor.entryId?'workout.update':'workout.create';
      editor.pendingPayload=JSON.stringify(payload);editor.submittedValues=JSON.stringify(values);
      await sendCommand(type,payload,type==='workout.delete'?'训练记录已删除。':'训练记录已保存。',()=>{if(payload.date)fitnessDate=payload.date;fitnessView='daily';closeEditor(true);});return;
    }
    if(form.id==='tw-goal-form' || form.id==='tw-goal-delete-form'){
      if(busy || !editor?.type.startsWith('goal-'))return;
      const current=editor.goalId?(model.dietGoals || []).find(goal=>goal.id===editor.goalId):null;
      if(editor.goalId && (!current || current.deletedAt || current.owner!==state.actor || JSON.stringify(current)!==editor.baseline)){editorError('这套目标已更新，请关闭后核对最新内容，再重新修改。');return;}
      let payload;
      if(form.id==='tw-goal-delete-form')payload={goalId:editor.goalId};
      else{
        if(!form.reportValidity())return;
        payload={name:values.name.trim(),calories:Number(values.calories),carbs:Number(values.carbs),protein:Number(values.protein),fat:Number(values.fat)};
        if(!payload.name || payload.calories<=0 || ['calories','carbs','protein','fat'].some(key=>!Number.isFinite(payload[key]) || payload[key]<0 || payload[key]>100000)){editorError('请填写目标名称、正数热量目标和非负的三项营养素目标。');return;}
        if(editor.goalId)payload.goalId=editor.goalId;
      }
      const type=form.id==='tw-goal-delete-form'?'diet.goal.delete':editor.goalId?'diet.goal.update':'diet.goal.create';
      editor.pendingPayload=JSON.stringify(payload);editor.submittedValues=JSON.stringify(values);
      await sendCommand(type,payload,type==='diet.goal.delete'?'目标预设已移除，已选的每日目标保留。':'目标预设已保存，可在每日记录中选择。',()=>closeEditor(true));return;
    }
    if(form.id==='tw-food-merge-form'){
      if(busy || editor?.type!=='food-merge' || !form.reportValidity())return;
      if(client?.pendingCommand()){editorNotice('请先核对上次保存，再合并食材。');return;}
      const source=(model.foods || []).find(food=>food.id===editor.foodId && !food.deletedAt);
      const target=(model.foods || []).find(food=>food.id===values.targetFoodId && !food.deletedAt);
      if(!source || !target || JSON.stringify(source)!==editor.baseline || JSON.stringify(target)!==editor.targets.get(target.id)){
        editorError('食材已更新，请关闭后重新核对合并对象。');return;
      }
      const payload={sourceFoodId:source.id,targetFoodId:target.id};
      await sendCommand('food.merge',payload,'重复食材已合并，饮食记录已迁移。',()=>closeEditor(true));return;
    }
    if(form.id==='tw-food-form' || form.id==='tw-food-delete-form'){
      if(busy || !editor?.type.startsWith('food-'))return;
      const current=editor.foodId?(model.foods || []).find(food=>food.id===editor.foodId):null;
      if(editor.foodId && (!current || current.deletedAt || JSON.stringify(current)!==editor.baseline)){editorError('这个食材已更新，请关闭后核对最新内容，再重新修改。');return;}
      let payload;
      if(form.id==='tw-food-delete-form')payload={foodId:editor.foodId};
      else{
        if(!form.reportValidity())return;
        payload={name:values.name.trim(),unit:values.unit.trim(),baseAmount:Number(values.baseAmount),servingAmount:Number(values.servingAmount),carbs:Number(values.carbs),protein:Number(values.protein),fat:Number(values.fat),note:values.note.trim()};
        if(!payload.name || !payload.unit || !payload.baseAmount || !payload.servingAmount || ['baseAmount','servingAmount','carbs','protein','fat'].some(key=>!Number.isFinite(payload[key]) || payload[key]<0 || payload[key]>100000)){editorError('请填写食材名称、单位、有效用量和非负的营养数值。');return;}
        if(editor.foodId)payload.foodId=editor.foodId;
      }
      const type=form.id==='tw-food-delete-form'?'food.delete':editor.foodId?'food.update':'food.create';
      editor.pendingPayload=JSON.stringify(payload);editor.submittedValues=JSON.stringify(values);
      await sendCommand(type,payload,type==='food.delete'?'食材已移除，已有记录保留。':'食材已保存，相关记录已重新计算。',(_data,command)=>{if(!finishQuickFoodCreation(command))closeEditor(true);});return;
    }
    if(form.id==='tw-diet-form' || form.id==='tw-diet-delete-form'){
      if(busy || !editor?.type.startsWith('diet-'))return;
      const current=editor.entryId?(model.dietEntries || []).find(item=>item.id===editor.entryId):null;
      if(editor.entryId && (!current || current.deletedAt || current.owner!==state.actor || JSON.stringify(current)!==editor.baseline)){editorError('这条记录已更新，请关闭后核对最新内容，再重新修改。');return;}
      let payload;
      if(form.id==='tw-diet-delete-form')payload={entryId:editor.entryId};
      else{
        if(!form.reportValidity())return;
        if(!PlannerDiet.validDate(values.date)){editorError('请选择有效日期。');return;}
        if(!values.foodId || !Number.isFinite(Number(values.quantity)) || Number(values.quantity)<=0 || Number(values.quantity)>100000){editorError('请选择食材，填写大于零的份数。');return;}
        payload={date:values.date,foodId:values.foodId,quantity:Number(values.quantity),note:values.note.trim()};
        if(editor.entryId)payload.entryId=editor.entryId;
      }
      const type=form.id==='tw-diet-delete-form'?'diet.delete':editor.entryId?'diet.update':'diet.create';
      editor.pendingPayload=JSON.stringify(payload);editor.submittedValues=JSON.stringify(values);
      await sendCommand(type,payload,type==='diet.delete'?'饮食记录已删除。':'食量已保存。',()=>{if(payload.date)dietDate=payload.date;dietOwner=state.actor;dietView='daily';closeEditor(true);});return;
    }
    if(form.id==='tw-login-form'){
      if(busy)return;
      const epoch=++sessionEpoch;busy=true;$('#tw-login-submit').disabled=true;$('#tw-login-message').textContent='正在登录…';
      try{
        if(!client)client=PlannerCloud.createCloudClient(window.PLANNER_CONFIG,window.cloudbase);
        const data=await client.signIn(values.identifier.trim(),values.password);
        if(epoch===sessionEpoch)await enter(data);
      }catch(error){if(epoch===sessionEpoch)gate(error.message || '登录未成功，请重试。');}
      finally{busy=false;$('#tw-login-submit').disabled=false;}
      return;
    }
    if(form.id==='tw-requirement-form'){
      const content=String(values.content || '').trim();requirementDraft=String(values.content || '');
      if(!content || content.length>2000){editorNotice('请写下一句话或一段话，最多 2000 字。');return;}
      await sendCommand('requirement.create',{content},'需求已收集。',()=>{requirementDraft='';const input=$('#tw-requirement-form textarea');if(input)input.value='';const notice=$('#tw-editor-notice');if(notice)notice.hidden=true;});return;
    }
    if(form.id==='tw-calendar-form'){
      if(!editor?.type.startsWith('calendar-'))return;
      const original=editor.event;
      const current=allCalendarEvents().find(item=>item.eventKey===original.eventKey);
      if(!current || ['title','date','start','end'].some(key=>current[key]!==original[key])){editorError('日程已变化，请关闭后重新打开。');return;}
      const source=sourceInfo(current.sourceKey);if(!source){editorError('这条日程只能由本人修改。');return;}
      if(editor.roundBaseline && JSON.stringify(source.record)!==editor.roundBaseline){editorError('共同安排已更新，请关闭后核对最新内容。');return;}
      if(editor.type==='calendar-delete'){
        await sendCommand(current.kind==='personal'?'personal.delete':'round.cancel',current.kind==='personal'?{id:current.id}:{roundId:source.record.roundId},current.kind==='personal'?'日程已删除。':'共同日程已取消，愿望已留待以后。',()=>closeEditor(true));return;
      }
      const time={date:values.date,start:values.start,end:values.end};
      if(!values.title.trim() || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time.start) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time.end) || minutes(time.start)>=minutes(time.end)){editorError('请填写事项和有效的起止时间。');return;}
      const issue=slotIssue(source,time);if(issue){editorError(issue);return;}
      const payload=current.kind==='personal'?{id:current.id,title:values.title.trim(),...time}:{roundId:source.record.roundId,...time,content:{title:values.title.trim(),note:values.note ?? source.record.note ?? '',duration:(minutes(time.end)-minutes(time.start))/60}};
      editor.submittedValues=JSON.stringify(values);editor.pendingPayload=JSON.stringify(payload);
      await sendCommand(current.kind==='personal'?'personal.update':'round.update',payload,current.kind==='personal'?'日程已修改。':sameTime(time,current)?'事项内容已保存，确认状态不变。':current.kind==='shared'?'共同时间已调整，将通知对方，无需再次确认。':'新时间已提出，等待对方确认。',()=>closeEditor(true));return;
    }
    if(form.id==='tw-memory-form'){
      const memory={title:values.title.trim(),date:values.date,start:values.start,participants:values.participants,note:values.note.trim()};
      const error=text=>{const box=$('#tw-memory-error');box.hidden=false;box.textContent=text;};
      if(!memory.title || memory.title.length>45 || memory.note.length>160){error('请写下这次实际做过的事情。');return;}
      if(!validMemoryDate(memory.date)){error('请选择已经发生过的日期。');return;}
      if(!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(memory.start) || !['A','B','both'].includes(memory.participants)){error('请补齐时间和参与人。');return;}
      await sendCommand('memory.create',memory,'这次经历已记下。',()=>{memoryEditor=false;});return;
    }
    if(form.id==='tw-delete-form'){
      if(editor?.type!=='wish-delete' || editor.wishId!==values.wishId)return;
      await sendCommand('wish.delete',{wishId:values.wishId},'愿望已从列表移除。已有日程保留。',()=>{state.tab='wishes';libraryFocus=null;closeEditor();});return;
    }
    if(form.id==='tw-new-form'){
      const title=values.title.trim();if(!title){editorError('请写下想做的事情。');return;}
      if(values.kind==='personal'){
        if(busy || client?.pendingCommand()){if(!busy)editorNotice('请先核对上次保存，再创建日程。');return;}
        if(!form.elements.title.reportValidity())return;
        if(!validDate(values.date) || !inWindow(values.date)){editorError('请选择所查看的一周里的日期。');return;}
        if(!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(values.start) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(values.end) || minutes(values.start)>=minutes(values.end)){editorError('结束时间需要晚于开始时间，且在同一天。');return;}
        const recording=event.submitter?.dataset.action==='save-new-sport';
        let sport;
        if(values.markSport==='yes'){
          if(!calendarSportKinds.includes(values.sportKind)){editorError('请选择运动类型。');return;}
          sport={kind:values.sportKind};
        }
        if(recording){
          if(!sport || values.participants==='both' || values.date>today){editorError('请选择可记录实际数据的个人运动日程。');return;}
          if(!form.reportValidity())return;
          try{sport.record=PlannerCalendarSports.readForm({...values,note:values.sportNote},sport.kind);}
          catch(error){editorError(error.message);return;}
        }
        if(values.participants==='both'){
          const hit=conflict(values,['A','B']);if(hit){editorError(`与${hit}冲突，请调整时间。`);return;}
          const payload={date:values.date,start:values.start,end:values.end,title,note:values.note || '',...(values.sourceWish?{wishId:values.sourceWish}:{}),...(sport?{sport}:{})};
          editor.pendingPayload=JSON.stringify(payload);editor.submittedValues=JSON.stringify(values);
          await sendCommand('schedule.offer',payload,'已向'+names[other()]+'提出安排，等待对方确认。',()=>{state.tab='weekend';picked=null;closeEditor(true);});return;
        }
        const hit=conflict(values,[state.actor]);if(hit){editorError(`与${hit}冲突，请调整时间。`);return;}
        const payload={title,date:values.date,start:values.start,end:values.end,...(sport?{sport}:{})};
        editor.pendingPayload=JSON.stringify(payload);editor.submittedValues=JSON.stringify(values);
        await sendCommand('personal.create',payload,recording?'日程和运动记录已保存。':sport?'日程和运动标记已保存。':'你的个人安排已记录。',()=>{state.tab='weekend';closeEditor(true);});
      }else{
        const payload={title,note:values.note.trim(),duration:Number(values.duration)};
        if(editor?.type==='wish-edit'){
          const current=model.wishes.find(wish=>wish.id===editor.wishId);
          if(!current || current.deletedAt || ['title','note','duration'].some(key=>current[key]!==editor.baseline[key])){editorError('这个愿望已发生变化，请取消后重新打开编辑，避免覆盖新的内容。');return;}
          await sendCommand('wish.update',{wishId:editor.wishId,...payload},'愿望已更新，已有日程的内容与确认记录保留原样。',()=>{state.tab='wishes';closeEditor(true);});
        }else{
          await sendCommand('wish.create',payload,'愿望已存好，想在所选周做时再提出来商量。',()=>{state.tab='wishes';closeEditor(true);});
        }
      }
    }
  });
  root.addEventListener('keydown',event=>{
    if(handleWorkoutDragKey(event))return;
    const todoHandle=event.target.closest('[data-todo-drag-handle]');
    if(todoHandle && ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)){
      event.preventDefault();
      if(todoSlotDrag || todoHandle.disabled)return;
      const cell=todoHandle.closest('[data-slot-cell]'),position=Number(cell.dataset.slotPosition);
      if(event.key==='ArrowLeft' && position%2===0 || event.key==='ArrowRight' && position%2===1)return;
      const offset={ArrowLeft:-1,ArrowRight:1,ArrowUp:-2,ArrowDown:2}[event.key];
      const target=cell.parentElement.children[position+offset];
      if(target)moveTodoSlot(Number(cell.dataset.slotCell),Number(target.dataset.slotCell));
      return;
    }
    const tab=event.target.closest('[role="tab"]');
    if(tab && ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.key)){
      const keys=['weekend','wishes','notebook'];
      const index=keys.indexOf(tab.dataset.tab);
      const next=event.key==='Home'?0:event.key==='End'?keys.length-1:(index+(['ArrowRight','ArrowDown'].includes(event.key)?1:-1)+keys.length)%keys.length;
      event.preventDefault();selectTaskTab(keys[next]);return;
    }
    if(event.key==='Escape'){
      if(calendarSelection || calendarResize || todoBreakDrag || todoSlotDrag)cancelledPointer=(calendarSelection || calendarResize || todoBreakDrag || todoSlotDrag).pointerId;
      finishPointer();
      if(picked){picked=null;message='已取消选择。';refreshTaskPane();}
      if(editor && !busy)cancelEditor();
      else if(todoBreakDraft && !busy){leaveTodoBreakDraft(true);render();$('[data-action="todo-break-toggle"]')?.focus({preventScroll:true});}
      return;
    }
    if(event.key==='Enter' && event.target.tagName==='INPUT'){
      if(event.target.matches('[data-todo-event-parent-search]') && !event.isComposing){
        event.preventDefault();event.target.form.elements.parentId.focus();return;
      }
      const form=event.target.closest('form');
      const save=event.target.closest('#tw-new-sport-fields')?$('[data-action="save-new-sport"]'):form?.querySelector('[data-action="save-new"],[data-action="save-memory"]');
      if(save){event.preventDefault();save.click();}
    }
  });
  document.addEventListener('visibilitychange',()=>{if(!document.hidden){refreshTodoRestClock();refresh();}});
  window.addEventListener('beforeunload',()=>{if(refreshTimer)clearInterval(refreshTimer);});
  PlannerSearchableSelect.bind(root);
  startup();
})();

