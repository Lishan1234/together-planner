// A loopback-only preview with an in-memory space. Never uses CloudBase credentials.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

const require=createRequire(import.meta.url);
const {createEmptyModel,applyCommand}=require('../packages/domain/index.cjs');
const {createPlannerService}=require('../cloudfunctions/planner/service.cjs');
const webRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../apps/web');
const port=Number(process.env.PLANNER_PREVIEW_PORT || 4173);
const demo=process.argv.includes('--demo');
function demoModel(){
  const now=new Date();
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
  let model=createEmptyModel(),sequence=0;
  const run=(actor,type,payload)=>{const id=`preview-demo-${++sequence}`;model=applyCommand(model,actor,{id,type,payload},{now});return id;};
  const weights=[62.8,62.65,62.75,62.5,62.55,62.4,62.3];
  weights.forEach((kg,index)=>{const date=new Date(`${today}T12:00:00Z`);date.setUTCDate(date.getUTCDate()+index-6);run('A','weight.save',{date:date.toISOString().slice(0,10),kg});});
  for(const [title,note,weight] of [['读十页喜欢的书','找一本手边的书，安静读一会儿。',2],['出门散步二十分钟','换个环境，看看附近的街道。',3],['整理一小块桌面','只整理桌面一角，轻松完成。',1],['写两段随手记','把刚刚的想法记下来。',5]])run('A','todo.create',{title,note,weight});
  const completed=run('A','todo.create',{title:'给绿植浇水',note:'示例：这件事已经完成，不会参与随机抽取。'});
  run('A','todo.setCompleted',{todoId:`todo:${completed}`,completed:true});
  run('A','personal.create',{title:'个人阅读时间 · 示例',date:today,start:'09:00',end:'10:00'});
  run('A','personal.create',{title:'EasyRun · 示例',date:today,start:'12:30',end:'13:15'});
  const swim=run('A','personal.create',{title:'游泳 · 示例',date:today,start:'14:00',end:'15:00'});
  const swimMark=run('A','calendarSport.mark',{sourceType:'personal',sourceId:`personal:${swim}`,kind:'swim'});
  run('A','calendarSport.save',{id:`calendarsport:${swimMark}`,durationMinutes:35,distanceKm:1.2,note:'今天换气更顺了。'});
  const strength=run('A','personal.create',{title:'上肢训练 · 示例',date:today,start:'17:00',end:'18:00'});
  const strengthMark=run('A','calendarSport.mark',{sourceType:'personal',sourceId:`personal:${strength}`,kind:'strength'});
  const exercise=run('A','exercise.create',{name:'哑铃划船 · 示例'});
  run('A','workout.create',{date:today,exerciseId:`exercise:${exercise}`,sets:[{weight:15,reps:10},{weight:15,reps:10}]});
  run('A','calendarSport.save',{id:`calendarsport:${strengthMark}`,note:'最后一组放慢下放。'});
  const invitation=run('A','schedule.offer',{title:'一起吃晚饭 · 示例',note:'已确认的共同日程，修改时间只会通知对方。',date:today,start:'19:00',end:'20:00'});
  run('B','time.confirm',{roundId:`round:${invitation}`,proposalId:`proposal:${invitation}`});
  run('A','materialWish.create',{title:'桌面收纳盒 · 示例',price:59,note:'先量一下桌面，再决定需不需要。'});
  model.releaseSeen={A:'1.5.2_fitness_plan',B:'1.5.2_fitness_plan'};
  return model;
}
let record={schemaVersion:1,wechatAppId:'wx0123456789abcdef',members:{A:{cloudbaseUid:'preview-a'},B:{cloudbaseUid:'preview-b'}},bindings:{A:null,B:null},requests:[],model:demo?demoModel():{...createEmptyModel(),releaseSeen:{A:'1.0.1',B:'1.0.1'}}};
let transaction=Promise.resolve();
const handle=createPlannerService({applyCommand,wechatAppId:record.wechatAppId,store:{transact(callback){
  const next=transaction.then(async()=>{const result=await callback(structuredClone(record));if(result.next)record=result.next;return result.result;});
  transaction=next.catch(()=>{});return next;
}}});
const runtime=`window.PLANNER_CONFIG={envId:'local-preview',region:'ap-shanghai',publishableKey:'preview'};
window.cloudbase={init:()=>({auth:{getSession:async()=>({data:{session:{access_token:'preview'}}}),signInWithPassword:async()=>({error:null}),signOut:async()=>({error:null})},callFunction:async request=>({result:await fetch('/__preview/rpc',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(request.data)}).then(response=>response.json())})})};`;
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.txt':'text/plain; charset=utf-8','.svg':'image/svg+xml'};
const server=http.createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  try{
    const url=new URL(req.url,'http://127.0.0.1');
    if(req.method==='POST' && url.pathname==='/__preview/rpc'){
      if(req.headers.origin && req.headers.origin!==`http://127.0.0.1:${port}`){res.writeHead(403).end();return;}
      let bytes=0;const chunks=[];
      for await(const chunk of req){bytes+=chunk.length;if(bytes>65536){res.writeHead(413).end();return;}chunks.push(chunk);}
      const event=JSON.parse(Buffer.concat(chunks).toString());
      res.setHeader('Content-Type','application/json');res.end(JSON.stringify(await handle(event,{kind:'web',uid:'preview-a'})));return;
    }
    if(req.method!=='GET'){res.writeHead(405).end();return;}
    if(url.pathname==='/__preview/runtime.js'){res.setHeader('Content-Type',mime['.js']);res.end(runtime);return;}
    const filename=path.resolve(webRoot,'.'+decodeURIComponent(url.pathname==='/'?'/index.html':url.pathname));
    if(!filename.startsWith(webRoot+path.sep) || /(?:^|\/)\.|\/vendor\/source\//.test(url.pathname)){res.writeHead(404).end();return;}
    let data=await fs.readFile(filename);
    if(filename===path.join(webRoot,'index.html')){
      const banner=demo?'示例数据预览 · 体重、Todo、日程和运动均为虚构示例，仅保存在内存中，不读取或写入云端。':'本地预览 · 演示记录仅保存在内存中，关闭预览服务后清空。';
      data=data.toString().replace('<script src="vendor/cloudbase-3.0.1.js" defer></script>','').replace('<script src="config.js" defer></script>','<script src="/__preview/runtime.js" defer></script>').replace('<body>',`<body><p style="max-width:1440px;margin:0 auto 12px;color:#78592e;font:13px system-ui">${banner}</p>`);
    }
    res.setHeader('Content-Type',mime[path.extname(filename)] || 'application/octet-stream');res.end(data);
  }catch{res.writeHead(404).end('Not found');}
});
server.listen(port,'127.0.0.1',()=>process.stdout.write(`本地隔离预览${demo?' · 示例数据':''}：http://127.0.0.1:${port}（无云端连接，无生产数据）\n`));
