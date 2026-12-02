(function(root,factory){const api=factory();if(typeof module==='object' && module.exports)module.exports=api;else root.PlannerActivity=api;})(typeof globalThis==='object'?globalThis:this,function(){
 'use strict';
 const labels={'wish.create':'添加了愿望','wish.update':'修改了愿望','wish.delete':'删除了愿望','wish.restore':'恢复了愿望','schedule.offer':'提出了安排','schedule.adjust':'调整了共同时间','schedule.edit':'修改了事项内容','schedule.confirm':'同意了提议','schedule.decline':'拒绝了本次安排','schedule.defer':'标为待定','schedule.intent':'回应了事项','schedule.withdraw':'撤回了本次安排','schedule.cancel':'取消了安排','round.promote':'放入本周','personal.create':'新增了个人安排','personal.update':'修改了个人安排','personal.move':'调整了个人时间','personal.delete':'删除了个人安排'};
 function who(actor){return actor==='A'?'Liza':actor==='B'?'Leon':'历史记录未记操作者';}
 function stamp(at){if(!at)return '时间未记录';const d=new Date(Date.parse(at)+8*3600000);return Number.isFinite(d.getTime())?d.toISOString().slice(0,16).replace('T',' '):'时间未记录';}
 function item(event){return {...event,person:who(event.actor),label:labels[event.kind] || event.label || '更新了事项',timeText:stamp(event.at),slotText:event.time?event.time.date+' '+event.time.start+'–'+event.time.end:'',previousSlotText:event.previousTime?event.previousTime.date+' '+event.previousTime.start+'–'+event.previousTime.end:''};}
 function history(model,wishId){
   const stored=(model.activity || []).filter(e=>e.wishId===wishId);
   const wish=model.wishes.find(w=>w.id===wishId);const logs=stored.slice();let incomplete=false;
   if(wish && !stored.some(e=>e.kind==='wish.create')){logs.push({id:'legacy-created:'+wish.id,kind:'wish.create',actor:wish.owner,at:wish.createdAt,title:wish.title,legacy:true});incomplete=true;}
   for(const round of model.rounds.filter(r=>r.wishId===wishId)){
     const title=round.wishSnapshot?.title || wish?.title || '愿望';
     if(!stored.some(e=>e.roundId===round.id && (e.kind==='schedule.offer' || e.kind==='round.promote') && Date.parse(e.at)===Date.parse(round.createdAt))){
       logs.push({id:'legacy-round:'+round.id,label:'加入本周（历史记录）',actor:null,at:round.createdAt,title,legacy:true});incomplete=true;
       for(const actor of ['A','B'])if(['no','talk'].includes(round.intent?.[actor]))logs.push({id:'legacy-intent:'+round.id+actor,kind:round.intent[actor]==='no'?'schedule.decline':'schedule.defer',actor,at:null,title,legacy:true});
     }
     if(round.confirmed && !stored.some(e=>e.roundId===round.id && e.kind==='schedule.confirm')){logs.push({id:'legacy-confirmed:'+round.id,label:'已确认安排（历史状态）',actor:null,at:null,title,time:round.confirmed,legacy:true});incomplete=true;}
     if(round.proposal && !stored.some(e=>e.roundId===round.id && ['schedule.offer','schedule.adjust'].includes(e.kind))){logs.push({id:'legacy-proposal:'+round.id,label:'提出时间（历史状态）',actor:round.proposal.votes?.A?'A':round.proposal.votes?.B?'B':null,at:null,title,time:round.proposal,legacy:true});incomplete=true;}
     for(const [index,entry] of (round.cancellations || []).entries())if(!stored.some(e=>e.roundId===round.id && e.actor===entry.actor && e.at===entry.at && ['schedule.cancel','schedule.withdraw','schedule.decline'].includes(e.kind))){logs.push({id:'legacy-cancel:'+round.id+index,label:'取消/撤回安排（历史记录）',actor:entry.actor,at:entry.at,title:entry.wishSnapshot?.title || title,legacy:true});incomplete=true;}
     for(const [index,entry] of (round.timeHistory || []).entries())if(!stored.some(e=>e.roundId===round.id && e.actor===entry.actor && e.at===entry.at)){logs.push({id:'legacy-time:'+round.id+index,kind:'schedule.adjust',actor:entry.actor,at:entry.at,title,legacy:true});incomplete=true;}
   }
   return {logs:logs.map(item).sort((a,b)=>(b.at || '').localeCompare(a.at || '') || (b.sequence || 0)-(a.sequence || 0)),incomplete};
 }
 function notifications(model,actor){const through=model.activityRead?.[actor] || 0;const events=(model.activity || []).filter(e=>e.actor!==actor && (e.kind.startsWith('schedule.') || e.kind==='round.promote')).map(e=>({...item(e),unread:e.sequence>through})).reverse();return {events,unread:events.filter(e=>e.unread).length,through:Math.max(0,...events.map(e=>e.sequence))};}
 return {history,notifications,who};
});
