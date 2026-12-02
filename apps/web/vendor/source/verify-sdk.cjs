const fs=require('node:fs'), vm=require('node:vm'), path=require('node:path');
const values=new Map();const storage={getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,String(v)),removeItem:k=>values.delete(k),clear:()=>values.clear()};
let networkRequests=0;
const sandbox={console,TextEncoder,TextDecoder,URL,URLSearchParams,AbortController,ArrayBuffer,Blob,FormData,Headers,Request,Response,Uint8Array,setTimeout,clearTimeout,setInterval,clearInterval,crypto:require('node:crypto').webcrypto,location:{href:'https://sdk-verification.invalid/',origin:'https://sdk-verification.invalid',protocol:'https:',host:'sdk-verification.invalid',hostname:'sdk-verification.invalid',search:'',hash:''},navigator:{userAgent:'SDK build source verification',language:'zh-CN'},document:{referrer:'',cookie:'',getElementsByTagName:()=>[],addEventListener:()=>{},removeEventListener:()=>{}},localStorage:storage,sessionStorage:storage,fetch:async()=>{networkRequests++;throw new Error('Network disabled');},addEventListener:()=>{},removeEventListener:()=>{},WebSocket:class{},XMLHttpRequest:class{}};
sandbox.window=sandbox;sandbox.self=sandbox;sandbox.globalThis=sandbox;
try{vm.createContext(sandbox);vm.runInContext(fs.readFileSync(path.join(__dirname,'../cloudbase-3.0.1.js'),'utf8'),sandbox,{timeout:10000});
console.log('global',typeof sandbox.cloudbase,'init',typeof sandbox.cloudbase?.init,'version',sandbox.cloudbase?.version);
const app=sandbox.cloudbase.init({env:'sdk-build-verification',region:'ap-shanghai'});
console.log('app.auth',typeof app.auth,'getSession',typeof app.auth?.getSession,'signInWithPassword',typeof app.auth?.signInWithPassword,'signOut',typeof app.auth?.signOut,'callFunction',typeof app.callFunction);
for(const key of ['getSession','signInWithPassword','signOut'])if(typeof app.auth?.[key]!=='function')throw new Error(key+' missing');
if(typeof app.callFunction!=='function')throw new Error('callFunction missing');
}catch(e){console.log('ERROR',e.message);process.exitCode=1;}
setTimeout(()=>{console.log('networkRequests',networkRequests);process.exit(process.exitCode || (networkRequests ? 1 : 0));},50);
