'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const assert = require('node:assert/strict');
const {JSDOM, VirtualConsole} = require('jsdom');
const {createEmptyModel, applyCommand} = require('../../packages/domain/index.cjs');
const {createPlannerService} = require('../../cloudfunctions/planner/service.cjs');

const NOW = '2026-11-05T04:00:00Z';
const WEEK = '2026-11-02';
const root = path.resolve(__dirname, '../..');

function seed() {
  let model = createEmptyModel();
  let serial = 0;
  return {
    get model() { return structuredClone(model); },
    run(actor, type, payload) {
      model = applyCommand(model, actor, {id:`seed-command-${++serial}`, type, payload}, {now:NOW});
      return structuredClone(model);
    }
  };
}

async function webUI(t, {model = createEmptyModel(), actor = 'A', interceptRpc = null, url='https://planner.example.test/together/', browserNow} = {}) {
  let record = {
    schemaVersion:1, wechatAppId:'wx0123456789abcdef', model:structuredClone(model),
    members:{A:{cloudbaseUid:'member-a'}, B:{cloudbaseUid:'member-b'}},
    bindings:{A:null, B:null}, requests:[]
  };
  const requests = [];
  const domErrors = [];
  const scrollCalls = [];
  const focusCalls = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', error => domErrors.push(error));
  const dom = new JSDOM(fs.readFileSync(path.join(root, 'apps/web/index.html'), 'utf8'), {
    url, runScripts:'outside-only',
    pretendToBeVisual:true, virtualConsole
  });
  const {window} = dom;
  if (browserNow) window.Date.now = browserNow;
  t.after(() => {
    dom.window.close();
    assert.deepEqual(domErrors.map(error => error.message), [], 'the UI must not throw DOM errors');
  });
  const service = createPlannerService({
    wechatAppId:record.wechatAppId, applyCommand, clock:() => new Date(NOW),
    store:{async transact(callback) {
      const result = await callback(structuredClone(record));
      if (result.next) record = result.next;
      return result.result;
    }}
  });
  window.PLANNER_CONFIG = {envId:'test-env', region:'ap-shanghai', publishableKey:'test-public-key'};
  window.cloudbase = {init:() => ({
    auth:{
      getSession:async () => ({data:{session:{access_token:'test-session'}}, error:null}),
      signInWithPassword:async () => ({error:null}), signOut:async () => ({error:null})
    },
    callFunction:async request => {
      requests.push(structuredClone(request.data));
      const invoke=() => service(request.data, {kind:'web', uid:actor === 'A' ? 'member-a' : 'member-b'});
      const result=await (interceptRpc ? interceptRpc(request.data,invoke) : invoke());
      return {result};
    }
  })};
  // The test controls refresh explicitly; it never starts timers or contacts a cloud service.
  window.setInterval = () => 1;
  window.clearInterval = () => {};
  Object.defineProperty(window.crypto, 'randomUUID', {value:randomUUID});
  window.HTMLElement.prototype.scrollIntoView = function (...args) { scrollCalls.push({method:'scrollIntoView',element:this,args}); };
  window.scrollTo = (...args) => scrollCalls.push({method:'scrollTo',args});
  window.scrollBy = (...args) => scrollCalls.push({method:'scrollBy',args});
  const nativeFocus = window.HTMLElement.prototype.focus;
  window.HTMLElement.prototype.focus = function (options) {
    focusCalls.push({element:this,options});
    return nativeFocus.call(this,options);
  };
  const captures = new WeakMap();
  window.HTMLElement.prototype.setPointerCapture = function (id) { captures.set(this,id); };
  window.HTMLElement.prototype.hasPointerCapture = function (id) { return captures.get(this) === id; };
  window.HTMLElement.prototype.releasePointerCapture = function () { captures.delete(this); };
  window.localStorage.setItem(`together-planner.ui.${actor}`, JSON.stringify({weekStart:WEEK, tab:'weekend'}));
  for (const file of ['cloud-client.js', 'view-model.js','activity.js','searchable-select.js','diet.js','calendar-sports.js','fitness.js','weight.js','todos.js','todo-events.js','weekly-report.js','material-wishes.js']) {
    window.eval(fs.readFileSync(path.join(root,'apps/web',file),'utf8'));
  }
  window.PlannerView.shanghaiToday = () => '2026-11-05';
  window.eval(fs.readFileSync(path.join(root, 'apps/web/planner.js'), 'utf8'));

  const query = selector => window.document.querySelector(selector);
  async function settle(predicate = () => !query('.tw-app').getAttribute('aria-busy')) {
    for (let attempt = 0; attempt < 40; attempt++) {
      await new Promise(resolve => setImmediate(resolve));
      if (predicate()) return;
    }
    assert.fail(`UI did not settle: ${query('#tw-login-message').textContent}; ${query('#tw-feedback').textContent}`);
  }
  function element(selector) {
    const found = typeof selector === 'string' ? query(selector) : selector;
    assert.ok(found, `missing element ${selector}`);
    return found;
  }
  async function click(selector) {
    const target = element(selector);
    const disclosures = [];
    for (let ancestor = target.parentElement; ancestor; ancestor = ancestor.parentElement) {
      if (ancestor.tagName === 'DETAILS') disclosures.unshift(ancestor);
    }
    for (const detail of disclosures) {
      if (!detail.open) detail.querySelector(':scope > summary').click();
    }
    target.click();
    await settle();
  }
  function value(selector, next) {
    const found = element(selector);
    found.value = next;
    found.dispatchEvent(new window.Event('change', {bubbles:true}));
  }
  function pointer(target, type, {x, y, pointerId=1, pointerType='mouse'} = {}) {
    const event = new window.MouseEvent(type, {bubbles:true,cancelable:true,button:0,clientX:x,clientY:y});
    Object.defineProperties(event, {pointerId:{value:pointerId},pointerType:{value:pointerType}});
    element(target).dispatchEvent(event);
  }
  // jsdom has no layout. Only hit testing and column rectangles are supplied;
  // all events, forms, handlers, rendering, adapter, service, and domain are real.
  function calendarGeometry({top=100,left=100,width=100,halfHour=20} = {}) {
    const columns = [...window.document.querySelectorAll('[data-day-column]')];
    const rangeStart = Math.min(...[...window.document.querySelectorAll('[data-action="time-slot"]')].map(el=>Number(el.dataset.start)));
    const slotCount = columns[0].querySelectorAll('[data-action="time-slot"]').length;
    const height = slotCount*halfHour;
    columns.forEach((column,index) => {
      column.getBoundingClientRect = () => ({x:left+index*width,y:top,left:left+index*width,right:left+(index+1)*width,top,bottom:top+height,width,height});
      for (const cell of column.querySelectorAll('[data-action="time-slot"]')) {
        const cellTop = top+(Number(cell.dataset.start)-rangeStart)/30*halfHour;
        cell.getBoundingClientRect = () => ({x:left+index*width,y:cellTop,left:left+index*width,right:left+(index+1)*width,top:cellTop,bottom:cellTop+halfHour,width,height:halfHour});
      }
    });
    window.document.elementFromPoint = (x,y) => {
      const index = Math.floor((x-left)/width);
      if (index < 0 || index >= columns.length || y < top || y >= top+height) return null;
      const start = rangeStart+Math.floor((y-top)/halfHour)*30;
      return columns[index].querySelector(`[data-start="${start}"]`) || columns[index];
    };
    const point = (dayIndex, minutes) => ({x:left+(dayIndex+.5)*width,y:top+(minutes-rangeStart)/30*halfHour+1});
    return {point};
  }
  function popupGeometry({width=1024,height=768,panelWidth=360,panelHeight=340} = {}) {
    Object.defineProperty(window,'innerWidth',{configurable:true,value:width});
    Object.defineProperty(window,'innerHeight',{configurable:true,value:height});
    const panel = element('#tw-editor');
    const measuredWidth = () => Number.parseFloat(panel.style.width) || panelWidth;
    const measuredHeight = () => Math.min(panelHeight,Number.parseFloat(panel.style.maxHeight) || panelHeight);
    Object.defineProperty(panel,'offsetWidth',{configurable:true,get:measuredWidth});
    Object.defineProperty(panel,'offsetHeight',{configurable:true,get:measuredHeight});
    panel.getBoundingClientRect = () => {
      const left = Number.parseFloat(panel.style.left) || 0;
      const top = Number.parseFloat(panel.style.top) || 0;
      const measured = {width:measuredWidth(),height:measuredHeight()};
      return {x:left,y:top,left,top,right:left+measured.width,bottom:top+measured.height,...measured};
    };
    return {panel};
  }
  await settle(() => !query('.tw-app').hidden && (query('[data-action="time-slot"],.tw-todo-draw,#tw-todo-events-heading,[data-weekly-section],#tw-material-wishes')));
  return {
    window, query, element, click, value, pointer, settle, calendarGeometry, popupGeometry,
    scrollCalls:() => [...scrollCalls],
    focusCalls:() => [...focusCalls],
    commands:() => requests.filter(request=>request.action === 'command').map(request=>request.command),
    remoteCommand:async (type,payload) => {
      const result=await service({action:'command',expectedRevision:record.model.revision,command:{id:randomUUID(),type,payload}},{kind:'web',uid:actor==='A'?'member-a':'member-b'});
      assert.equal(result.ok,true,JSON.stringify(result));return result;
    },
    model:() => structuredClone(record.model)
  };
}

module.exports = {webUI, seed, NOW, WEEK};
