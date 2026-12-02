const activity=require('../../utils/activity');
const page=require('../../utils/page');
Page({
 data:{status:'loading',busy:false,error:'',localError:'',mode:'notifications',wishId:'',title:'对方动态',logs:[],limit:20,hasMore:false,unread:0,through:0,incomplete:false,wish:null},
 onLoad(options){const wishId=options.wishId || '';this.setData({wishId,mode:wishId?'history':'notifications',title:wishId?'愿望详情':'对方动态'});if(wx.setNavigationBarTitle)wx.setNavigationBarTitle({title:this.data.title});},
 onShow(){page.watch(this,this.render);},onHide(){page.unwatch(this);},onUnload(){page.unwatch(this);},onPullDownRefresh(){return page.refresh();},retry(){return page.refresh();},retryPending(){return page.retryPending(this);},
 render(state){this._state=state;const history=this.data.mode==='history'?activity.history(state.model,this.data.wishId):null;const feed=activity.notifications(state.model,state.actor);const logs=history?history.logs:feed.events;const wish=history?state.model.wishes.find(w=>w.id===this.data.wishId):null;this.setData({logs:logs.slice(0,this.data.limit),hasMore:logs.length>this.data.limit,unread:feed.unread,through:feed.through,incomplete:history?.incomplete || false,wish:wish?{title:wish.title,note:wish.note,creator:activity.who(wish.owner),deleted:Boolean(wish.deletedAt)}:null});},
 more(){this.setData({limit:this.data.limit+20});if(this._state)this.render(this._state);},
 async markRead(){if(this.data.busy || !this.data.unread)return;await page.mutate(this,'activity.read',{through:this.data.through});},
 openWish(event){const wishId=event.currentTarget.dataset.id;if(wishId)wx.navigateTo({url:'/pages/activity/index?wishId='+encodeURIComponent(wishId)});}
});
