const app=document.querySelector('#app'), dialog=document.querySelector('dialog');
const themes={orbit:'Orbit',mist:'Mist',forge:'Forge',pulse:'Pulse'};
// Existing deep links select a layout and its original demo task. The theme is independent.
const layouts={orbit:'对话与终端',mist:'专注对话',forge:'代码审查',pulse:'双终端'};
const tasks={
  orbit:['排查东京节点延迟','atlas-api','tokyo-02','/srv/atlas-api','tail -n 80 logs/checkout.log','checkout   db=244ms   handler=28ms   total=272ms','慢请求主要耗时在数据库查询，建议对比索引变更。','Claude'],
  mist:['优化会话恢复体验','Web2Term','本机 Mac','~/Projects/Web2Term','git diff --stat','3 files changed, 42 insertions(+), 12 deletions(-)','本次变更限于会话恢复、侧栏和对应测试。','ChatGPT'],
  forge:['审查缓存失效逻辑','atlas-web','本机 Mac','~/Code/atlas-web','git diff -- src/cache.ts','src/cache.ts  |  14 ++++++++++----','缓存写入和读取都使用同一时钟，建议补充到期边界用例。','Claude'],
  pulse:['对比两端构建产物','nova-client','build-03','/opt/nova','du -sh dist','2.4M    dist','远程产物与本机大小一致，均为 2.4 MB。','Gemini']
};
const historyRows=[['跨区延迟基线','tokyo-02','今天 09:18','对比两次发布的延迟分位数，保存了过去七天的基线。'],['梳理请求日志','tokyo-02','昨天 18:02','已定位日志目录。按小时聚合后，夜间请求量较稳定。'],['支付接口重试策略','本机 Mac','昨天 16:45','整理了支付结果核对流程与接口变更清单。'],['导出交接记录','本机 Mac','周三 14:32','项目说明、修改范围和未处理事项已加入交接记录。'],['项目说明同步','本机 Mac','今天 10:24','两处说明已合并，原文和合并后的版本均已保留。'],['顶部导航细节','本机 Mac','昨天 17:52','调整侧栏折叠后的工具位置，保留当前项目名。'],['整理快捷键','本机 Mac','周二 11:18','整理了全局搜索、跳转和终端切换的常用操作。']];
let mode='orbit',state,t,noticeTimer;
const sessions={};
const icon=(name,size=16)=>`<svg class="ico" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${symbols[name]}</svg>`;
const safe=x=>String(x).replaceAll('&','&amp;').replaceAll('>','&gt;').replaceAll('<','&lt;').replaceAll('"','&quot;');
const B=(action,label,body,cl='')=>`<button class="${cl}" data-a="${action}" title="${label}" aria-label="${label}">${body}</button>`;
const I=(a,label,name,cl='')=>B(a,label,icon(name),'square '+cl);
const model=(name,size=18)=>`<img width="${size}" height="${size}" class="vendor ${name}" alt="" src="../../src/renderer/src/assets/${name}.svg">`;
const status=(txt,type='ok')=>`<span class="status ${type}"><i></i>${txt}</span>`;
const spaces='<i class="grow"></i>';
const lights='<span class="lights" aria-hidden="true"><i></i><i></i><i></i></span>';
const key=(x)=>`<kbd>${x}</kbd>`;
const mark=`<span class="mark" aria-hidden="true"><i></i><i></i><i></i></span>`;
const brand=`<span class="brand">${mark}Web2Term</span>`;
const chevron=icon('ChevronDown',13);
const div=(s)=>`<span class="muted">${s}</span>`;
const tick=icon('Check',14);
function toolbar(){
  const reviewing=mode==='forge',dual=mode==='pulse';
  const heading=reviewing?B('branch','分支详情',icon('GitBranch',15)+'feat/cache-ttl'+icon('ArrowRight',14)+'main','branch'):
    `<b class="windowName">${t[0]}</b>`;
  const pane=dual?I('togglezoom','切换并排视图',state.zoom===-1?'Columns2':'SquareTerminal'):
    I('right',reviewing?'切换审查面板':'切换终端面板',mode==='mist'?'PanelBottom':'PanelRight');
  const switcher=`<button type="button" class="switcher" data-a="appearance" aria-controls="appearance" aria-haspopup="dialog" aria-expanded="${!appearance.hidden}" aria-label="外观与布局" title="外观与布局"><i></i><span>${themes[theme]}</span>${chevron}</button>`;
  return `<header class="top">${lights}${dual?'':I('nav','切换侧栏','PanelLeft')}${brand}
    <span class="slashSep">/</span>${B('project','切换项目',t[1]+chevron,'plain')}
    <div class="titleSpace">${heading}</div>
    ${dual||reviewing?'':B('views','切换会话视图',icon('MessageSquare',15)+state.view+chevron,'viewSelect')}
    <div class="toolset">${I('find','搜索项目','Search')}${pane}${I('more','会话操作','Ellipsis')}</div>${switcher}</header>`;
}
const picker=()=>B('model','模型与账号',`${model(state.model,17)} ${state.model} ${chevron}`,'picker');
const statusbar=()=>`<footer><span>${icon(t[2]==='本机 Mac'?'Laptop':'Radio',14)} ${t[2]}</span><span>${icon('Folder',13)} ${t[3]}</span>${spaces}<span>${icon('GitBranch',13)} ${mode==='forge'?'feat/cache-ttl':mode==='mist'?'feat/session-restore':'main'}</span><span>${icon('CloudCheck',14)} ${state.phase==='done'?'结果已回传':state.phase==='hold'?'等待核对':'已同步'}</span>${B('demo','离线演示数据 · 重置当前方案',`${icon('RotateCcw',12)} 离线原型`,'reset')}</footer>`;
const navItem=(a,name,label,after='')=>B(a,label,`${icon(name,16)}<span>${label}</span>${spaces}${after}`,'navItem');
const row=(j)=>B('record:'+j,historyRows[j][0],`<span>${historyRows[j][0]}</span>${spaces}<small>${historyRows[j][2].split(' ')[0]}</small>`,'sessionRow');
function sidebar(mist=false){
  return `<aside class="sidebar ${state.nav?'':'hiddenNav'}"><canvas id="ridges" aria-hidden="true"></canvas>
    <div class="navMain">
    <div class="navOps">${navItem('new','SquarePen','新建对话',key('⌘N'))}${navItem('find','Search','搜索',key('⌘K'))}${navItem('jobs','Clock3','定时任务','<small>2</small>')}</div>
    <div class="category">项目${spaces}${I('project','项目列表','FolderPlus')}</div>
    ${B('collapse','展开或折叠项目',`${icon(state.collapse?'ChevronRight':'ChevronDown',13)}${icon('FolderOpen',16)}<b>${t[1]}</b>${spaces}`,'project')}
    ${state.collapse?'':`<div class="sessionGroup">${B('current',t[0],`<i class="led"></i><span>${t[0]}</span>${spaces}${icon('Ellipsis',14)}`,'sessionRow current')}${[0,1,2].map(j=>row(j+(mist?4:0))).join('')}</div>`}
    ${['nova-client',mist?'Atlas API':'Web2Term'].map((label,i)=>B('project:'+(i+1),label,`${icon('ChevronRight',13)}${icon('Folder',16)}${label}${spaces}<small>${i?5:3}</small>`,'project')).join('')}
    <div class="category">本电脑${spaces}${I('new','新建本机对话','Plus')}</div>${navItem('record:3','MessageSquare','导出交接记录')}</div>
    <div class="navFoot">${mist?'':`<div class="smallSignal"><span>${icon('Radio',15)} 远程连接</span>${spaces}${status('2 在线')}</div>`}
    <div class="profile"><span class="av">Q</span><div><b>Query</b><small>个人工作区</small></div>${spaces}${I('prefs','偏好设置','Settings')}</div></div></aside>`;
}
function messageHead(time){return `<div class="aihead">${model(state.model,23)}<b>${state.model}</b> <time>${time}</time>${spaces}${I('copy','复制摘要','Copy')}</div>`}
const user=(str)=>`<div class="question"><div>${str}</div></div>`;
function composer(){return `<div class="editorWrap"><div class="composer">
  ${state.file?`<div class="attach">${icon('FileText',14)} ${safe(state.file)} ${I('unattach','取消附加','X')}</div>`:''}
  <textarea id="draft" aria-label="输入消息" rows="2" placeholder="${mode==='forge'?'继续追问这次变更…':mode==='pulse'?'询问两个终端的输出…':'继续对话…'}">${safe(state.draft)}</textarea>
  <div class="row compOps">${I('attach','附加工作区文件','Paperclip')}${I('skills','技能','Sparkles')}${mode!=='forge'?B('skills','选择技能','//','slash'):''}${spaces}${picker()}${B('send','发送到演示对话',icon('ArrowUp',19),'send')}</div></div></div>`}
const extras=()=>state.messages.map(msg=>`<div class="extra">${safe(msg)}</div>`).join('');
function command(){
  const labels={ready:'等待批准',done:'已回传',hold:'执行成功 · 回传待确认',skip:'已跳过'};
  return `<div class="approval ${state.phase}"><div class="row">${icon('SquareTerminal',16)}<b>${t[2]}</b><code>${t[3]}</code>${spaces}<span>${labels[state.phase]}</span></div><div class="cmdline"><code><em>$</em> ${t[4]}</code>${I('copycmd','复制命令','Copy')}</div>
  ${state.phase==='ready'?`<div class="row approveFooter">${B('manual','执行设置',`${icon('ShieldCheck',15)} 手动执行 ${chevron}`,'manual')}${spaces}${B('skip','跳过命令','跳过','quiet')}${B('run','仅模拟本次命令',`${icon('Play',14)} 运行一次`,'primary')}</div>`:`${state.phase==='skip'?'':`<samp>${t[5]}</samp>`}<div class="row approveFooter"><span>${state.phase==='skip'?'未执行命令':'exit 0'}</span>${spaces}${state.phase==='hold'?B('ack','确认回执','核对回传','primary'):B('again','重新演示',icon('RotateCcw',14)+' 重置','quiet')}</div>`}</div>`;
}
function toolsBar(labels,chosen,action='tool'){
  return labels.map(([n,txt,sym])=>B(action+':'+n,txt,`${sym?icon(sym,15):''}${txt}`,chosen===n?'tab chosen':'tab')).join('');
}
const trend=[22,23,25,22,22,26,25,24,30,26,24,31,29,31,27,34,29,32,35,37,33,33,37,78,65,83,71,87,82,76,81,73,79,91,75,87,80,82];
const trend2=[17,15,18,16,13,15,17,20,15,15,13,17,12,14,16,18,17,15,17,14,13,15,18,15,19,18,16,18,17,17,20,18,20,17,18,19,16,17];
function timeline(){return `<div class="trace">${[['读取最近的请求日志','logs/api.log','0.3s'],['对比连接和接口耗时','3 个时间段','1.2s']].map(([title,info,time],i)=>B('trace:'+i,title,`<span class="traceCheck">${tick}</span>${title}<small>${info}</small>${spaces}<time>${time}</time>${icon('ChevronRight',13)}`,'traceStep')).join('')}</div>`}
function reportChart(){return `<div class="latency"><div class="row"><b>请求耗时</b>${spaces}<span class="legend"><i></i>P95</span><span class="legend second"><i></i>RTT</span></div><div class="chartArea"><div class="axis"><span>400 ms</span><span>200 ms</span><span>0</span></div>${chart([trend,trend2],['var(--a)','var(--alt)'],510,88,true)}<i class="eventLine"></i></div><div class="xaxis"><span>13:45</span><span>14:00</span><span>14:15</span><span>14:30</span></div></div>`}
function orbitThread(){return `${user('东京节点的请求又变慢了，帮我查一下原因，先别改配置。')}${messageHead('14:32')}${timeline()}<p>问题集中在 <code>/checkout</code>。14:12 之后，P95 从 86 ms 升到 <strong>312 ms</strong>，同期网络往返耗时稳定在 34 ms 左右。</p>${reportChart()}<p>下一步查看慢请求中数据库和业务处理各占多少时间。</p>${command()}${state.phase==='done'?`<p>${t[6]}</p>`:''}`}
const fileNames=['cache.ts','client.ts','cache.test.ts','README.md'];
const nameIcon=(n)=>`<span class="fileicon ${n===3?'md':''}">${n===3?'M↓':'TS'}</span>`;
function toolList(kind){
  const rows={files:['src','config','logs','package.json','README.md'],git:['main · 工作区','src/routes/checkout.ts','src/db/pool.ts','CHANGELOG.md'],jobs:['api-server · 运行中','metrics-worker · 运行中','build · 已结束'],notes:['仅在预发布环境操作','变更前先确认执行目标','记录关键命令与退出码']};
  return `<div class="listPane"><h3>${({files:'文件',git:'Git 变更',jobs:'后台进程',notes:'项目说明'})[kind]}</h3><small>${t[3]}</small>${rows[kind].map((f,i)=>B('inspect:'+i,f,`${icon(({git:'GitBranch',jobs:'Activity',files:i<3?'Folder':'File',notes:'Check'})[kind])}${f}${spaces}${icon('ChevronRight',14)}`,'menuRow')).join('')}</div>`;
}
const prompt=(cmd,host='tokyo-02',dir='/srv/atlas-api')=>`<div class="termCmd"><em>❯</em> ${cmd}</div>`;
function termLog(){return `<div class="terminal"><div class="termTitle">${status('SSH')}<b>dev@tokyo-02</b>${spaces}${div('zsh')}</div><div class="block">${prompt('tail -n 4 logs/api.log')}<pre><i>14:30:07</i>  GET   /health      <em>200</em>    12ms
<i>14:30:09</i>  POST  /checkout    <em>200</em>   <b>308ms</b>
<i>14:30:10</i>  GET   /products    <em>200</em>    48ms
<i>14:30:11</i>  POST  /checkout    <em>200</em>   <b>316ms</b></pre>${exit('0.3s')}</div><div class="block">${prompt('cat reports/latency.tsv')}<pre><i>WINDOW     P50      P95      RTT</i>
13:45      36ms     86ms     35ms
14:00      39ms     88ms     33ms
14:15      91ms    <b>312ms</b>     34ms</pre>${exit('1.2s')}</div>${result()}<div class="lineprompt">${icon('Folder',14)} /srv/atlas-api</div><span class="cursor">❯ <i></i></span></div>`}
const result=()=>['done','hold'].includes(state.phase)?`<div class="block">${prompt(t[4])}<pre>${t[5]}</pre>${exit('0.2s',state.phase==='hold')}</div>`:'';
const exit=(s,waiting=false)=>`<div class="exit"><span>${tick} exit 0</span><span>${s}</span>${spaces}${waiting?'待核对':`${icon('CheckCheck',14)} 已回传`}</div>`;
function route(){return `<section class="route"><canvas id="globe" aria-label="上海至东京的示意连接路径"></canvas><div class="routeText"><small>${icon('Satellite',14)} SSH / TOKYO</small><h2>tokyo-02</h2>${status('已连接')}<div class="readout"><span>RTT</span> 34 <small>ms</small></div></div></section>`}
function orbit(){return `${toolbar()}
  <div class="rootrow">${sidebar()}<section class="dialogue">
  <div class="scroll conversation">${thread(orbitThread)}${extras()}</div>${composer()}</section>
  ${state.right?`<section class="orbitRight">${route()}<div class="tabs">${toolsBar([['terminal','终端','Terminal'],['files','文件','Folder'],['git','Git','GitBranch'],['jobs','进程','Cpu']],state.tool)}${spaces}${I('fullterm','放大工具面板','Maximize2')}</div><div class="scroll">${state.tool==='terminal'?termLog():toolList(state.tool)}</div></section>`:''}</div>${statusbar()}`}

function thread(normal){
  if(state.view==='会话摘要')return `<div class="summary"><h2>${t[0]}</h2><p>${t[1]} · ${t[2]}</p><h3>执行记录</h3><p>${state.phase==='ready'?'有 1 条命令等待批准。':state.phase==='skip'?'已跳过本轮。':t[5]}</p><h3>当前上下文</h3><p>${t[3]}</p>${B('view:专注对话','返回专注对话','返回专注对话','primary')}</div>`;
  return normal();
}
const mistFiles=['WorkspaceApp.tsx','WorkspaceNavigation.tsx','session-restore.test.mjs'];
function mistThread(){return `${user('重启后经常要重新找上次的会话。能不能回到原来的位置？')}${messageHead('10:42')}<p>我会保留上次的项目、对话和滚动位置。先确认一下关闭窗口时的保存流程。</p>
  <div class="mistSteps">${B('trace:0','查看读取记录',icon('CircleCheck',16)+' 已读取 3 个文件'+icon('ChevronRight',13),'plain')}${B('trace:1','查看修改记录',icon('GitBranch',15)+' 已修改 3 个文件'+icon('ChevronRight',13),'plain')}</div>
  <h2>会话恢复已调整</h2><p>重新打开应用时会回到上次阅读的位置。如果会话已移除，就留在原项目的对话列表，不会误开其他对话。</p>
  <div class="changes"><div class="row"><b>本次变更</b>${spaces}<span class="plus">+42</span><span class="minus">−12</span>${B('diff','打开差异',icon('GitCompare',15)+' 查看差异','link')}</div>${mistFiles.map((f,n)=>B('mistfile:'+n,f,`${nameIcon(n)}${f}${spaces}<small class="plus">+${[24,12,6][n]}</small><small class="minus">−${[8,4,0][n]}</small><span class="segments">${Array.from({length:7},(_,i)=>`<i class="${i<[5,4,2][n]?'green':i<[7,5,2][n]?'red':''}"></i>`).join('')}</span>${icon('ChevronRight',13)}`,'change')).join('')}</div>
  <p>补充了三种恢复场景。需要我再核对一下改动范围吗？</p>
  ${state.phase==='ready'?B('run','模拟核对范围',icon('Terminal',15)+' 核对改动范围'+icon('ArrowRight',14),'outline'):command()}`}
function mistDock(){return `<div class="dock"><div class="tabs">${toolsBar([['terminal','终端','SquareTerminal'],['files','文件','Folder'],['git','Git','GitBranch'],['notes','项目说明','FileText']],state.tool)}${spaces}${div('本机 Mac · zsh')}${I('fullterm','展开面板','Maximize2')}${I('right','收起面板','X')}</div><div class="scroll">${state.tool==='terminal'?macLog():toolList(state.tool)}</div></div>`}
function macLog(){return `<div class="macTerm"><div class="termCmd"><em>➜</em> Web2Term <b>git:(feat/session-restore)</b> git status --short</div><pre> <b>M</b> src/renderer/src/WorkspaceApp.tsx
 <b>M</b> src/renderer/src/components/WorkspaceNavigation.tsx
<em>??</em> tests/session-restore.test.mjs</pre>${result()}<span class="cursor">❯ <i></i></span></div>`}
function mist(){return `${toolbar()}<div class="rootrow mistMain">${sidebar(true)}<section class="dialogue">
  <div class="scroll conversation">${thread(mistThread)}${extras()}</div>${composer()}${state.right?mistDock():''}</section></div>${statusbar()}`}

const snippets=[
[' export type CacheEntry = {','   value: string;','-  ttl: number;','+  expiresAt: number;',' };',' ',' const store = new Map<string, CacheEntry>();',' ',' export function get(key: string) {','   const entry = store.get(key);','-  return entry?.value;','+  if (!entry) return null;','+  if (Date.now() > entry.expiresAt) {','+    store.delete(key);','+    return null;','+  }','+  return entry.value;',' }',' ',' export function put(key: string, value: string) {','-  store.set(key, { value, ttl: 60000 });','+  const expiresAt = Date.now() + 60_000;','+  store.set(key, { value, expiresAt });',' }'],
[' export async function load(key: string) {','-  return api.fetch(key);','+  const value = get(key);','+  if (value !== null) return value;','+  const next = await api.fetch(key);','+  put(key, next);','+  return next;',' }'],
[' describe("cache", () => {','+  it("drops stale entries", () => {','+    put("id", "atlas");','+    clock.advanceBy(60_001);','+    expect(get("id")).toBeNull();','+  });',' });'],
[' # Atlas',' ','+默认缓存时长为 60 秒。','+到期后首次访问会移除旧值。']
];
const mistDiff=[[' function restoreWorkspace(saved) {','-  return sessions[0];','+  return sessions.find(s => s.id === saved.id)','+    ?? projectOverview(saved.projectId);',' }'],[' function openSession(id) {','+  rememberScroll(activeId);','   selectSession(id);','+  restoreScroll(id);',' }'],['+it("restores the last session", () => {','+  expect(reopen().id).toBe(previous.id);','+});']];
function diffLines(lines,review=false){
  let old=review?8:1,now=old;
  return lines.map((line,i)=>{
    const type=line[0],source=safe(line.slice(1)).replace(/\b(const|type|export|function|return|if|async|await|new|number|string|undefined|null)\b/g,'<em>$1</em>').replace(/(\b\w+)(?=\()/g,'<strong>$1</strong>');
    return `<div class="dline ${type==='+'?'add':type==='-'?'sub':''}"><span>${type==='+'?'':old++}</span><span>${type==='-'?'':now++}</span><span>${type}</span><code>${source}</code></div>${review&&i===12?B('issue','查看审查建议',`${icon('MessageSquare',15)}<b>边界条件</b> 到期时刻仍会命中缓存。${spaces}${state.fixed===1?tick:icon('ArrowRight',15)}`,'inlineNote'):''}`;
  }).join('');
}
const reviewNotes=[['到期判断晚了一个时钟刻度','当前条件使用严格大于。当两个时间戳相等时，仍会返回已经到期的值。','Date.now() >= entry.expiresAt'],['缓存键缺少作用域','多个工作区使用相同的键时，需要判断它们是否共享数据。','get(workspaceKey)'],['补上恰好到期的用例','现有用例只覆盖超过 60 秒的情况，还应包含恰好 60 秒的边界。','clock.advanceBy(60_000)'],['文档与代码的约定','这里把到期时刻定义成了失效起点，建议让代码与文字保持一致。','expiresAt <= now']];
function patchView(){const n=state.fileIndex,lines=snippets[n],add=lines.filter(x=>x[0]==='+').length,minus=lines.filter(x=>x[0]==='-').length,start=n===0?8:1;
  return `<div class="diffTitle">${nameIcon(n)}<b>${fileNames[n]}</b>${spaces}<span class="plus">+${add}</span><span class="minus">−${minus}</span>${I('prev','上一文件','ChevronUp')}${I('next','下一文件','ChevronDown')}</div><div class="hunk">@@ -${start},${lines.length-add} +${start},${lines.length-minus} @@</div><div class="codeGrid">${diffLines(lines,n===0)}</div>`}
function forge(){let n=state.fileIndex,issue=reviewNotes[n];return `${toolbar()}
  <div class="rootrow"><nav class="rail">${[['nav','变更','GitCompare'],['find','文件','Files'],['history','提交历史','History'],['fullterm','终端','SquareTerminal'],['right','对话','MessagesSquare']].map(([a,l,i],n)=>I(a,l,i,n===0?'active':'')).join('')}${spaces}${I('prefs','设置','Settings')}</nav>
  ${state.nav?`<aside class="tree"><div class="treeTitle"><small>变更集  /  04</small><h2>缓存过期策略</h2><span>9d1af03 · 12 分钟前</span></div><div class="treeLabel">${icon('ChevronDown',14)} 变更文件 ${spaces}<b>4</b></div><div class="filetree">${fileNames.map((f,j)=>B('file:'+j,f,`${nameIcon(j)}${f}${spaces}<small>${state.checked.includes(j)?tick:j===2?'A':'M'}</small>`,n===j?'selected':'')).join('')}</div><div class="treeLabel">${icon('ChevronDown',14)} 提交记录</div><div class="commits">${['调整缓存失效判断','加入读取缓存','初始化客户端'].map((s,j)=>B('commit:'+j,s,`<i></i><span>${s}<small>${['9d1af03','45f2ebb','cde485c'][j]}</small></span>`)).join('')}</div>${spaces}<div class="reviewCount"><div class="row">已查看${spaces}${state.checked.length} / 4</div><span><i style="width:${state.checked.length*25}%"></i></span></div></aside>`:''}
  <main class="diffMain"><div class="sectionBar"><b>${icon('FileDiff',17)} ${n<2?'src / ':n===2?'tests / ':''}${fileNames[n]}</b>${spaces}${B('reviewed','切换文件查看状态',`${icon(state.checked.includes(n)?'CheckCheck':'Check',15)} ${state.checked.includes(n)?'已查看':'标为已查看'}`,'outline')}</div><div class="scroll">${patchView()}</div><div class="diffFooter">${icon('GitCommitHorizontal',15)} 9d1af03 ${spaces}${B('fullterm','显示终端',icon('Terminal',14)+' 终端','plain')}${B('next','下一文件','下一文件'+icon('ArrowRight',14),'plain')}</div></main>
  ${state.right?`<section class="forgeReview"><div class="sectionBar">${icon('ScanLine',17)}<b>提交审查</b>${spaces}${I('more','更多操作','Ellipsis')}</div><div class="scroll conversation">${user('检查这次提交，重点看缓存失效的边界。')}${messageHead('16:08')}<div class="reviewLead">${icon('CheckCheck',16)} 已审查 4 个文件</div><div class="issueMeta">${icon('TriangleAlert',15)} ${n===0?'建议修复':'建议核对'}</div><h2>${issue[0]}</h2><p>${issue[1]}</p><pre class="quote">${safe(issue[2])}</pre>${B('issue','查看建议修改',`${icon('FileDiff',15)} ${state.fixed===n+1?'已记录建议':'查看修改建议'}`,'primary full')}<div class="separate"></div>${B('fullterm','查看终端',icon('Terminal',16)+' git diff --stat'+spaces+icon('ChevronRight',14),'plain full')}${extras()}</div>${composer()}</section>`:''}</div>${statusbar()}`}

const hosts=[['Mac Studio','本机','~/Code/nova','arm64','01','var(--a)'],['build-03','SSH','/opt/nova','x86_64','02','var(--alt)']];
function pulseTerm(i){let [host,type,cwd,arch,no,col]=hosts[i];const isPaused=state.paused.includes(i);
  return `<section class="pulseTerm ${state.focus===i?'hot':''}" style="--local:${col}"><div class="hostTop">${B('focus:'+i,host,`<span class="hostnum">${no}</span><span><b>${host}</b><small>${type} · ${arch}</small></span>`,'hostbtn')}${spaces}${status(isPaused?'已暂停':'已连接',isPaused?'warn':'ok')}${I('pause:'+i,isPaused?'恢复输出':'暂停输出',isPaused?'Play':'Pause')}${I('zoom:'+i,'切换单栏',state.zoom===i?'Minimize2':'Maximize2')}</div>
  <div class="scroll termBody"><div class="machine"><span>${icon('Folder',14)} ${cwd}</span><span>${icon('GitBranch',14)} main</span></div>
  <div class="block">${prompt('git log -1 --oneline')}<pre><b>7f21eb8</b>  refine assets loading</pre>${exit('0.1s')}</div>
  <div class="block">${prompt('pnpm build')}<pre><em>vite</em>  building for production…
<em>✓</em> 1,264 modules transformed.

<i>dist/</i>index.html                  <b>0.81 kB</b>
<i>dist/</i>assets/index-D42.css       <b>38.27 kB</b>
<i>dist/</i>assets/app-7F3.js         <b>164.85 kB</b>
<i>dist/</i>assets/vendor-B02.js      <b>462.09 kB</b>

<em>✓ built in ${i?'6.41':'4.86'}s</em></pre>${exit(i?'6.4s':'4.9s')}</div>${state.phase==='hold'||state.phase==='done'?`<div class="block">${prompt(t[4])}<pre>${t[5]}</pre>${exit('0.1s',state.phase==='hold')}</div>`:''}<span class="cursor">${isPaused?'已暂停输出':'❯ <i></i>'}</span></div>
  <div class="loadRibbon"><div><span>CPU</span><b>${i?34:18}%</b></div>${chart([i?[14,12,17,20,18,24,22,30,49,78,60,87,81,30,56,45,25,31,44,37,32,34]:[11,17,13,15,8,28,18,23,38,78,68,83,43,36,17,13,20,18,27,12,15,18]],[col],280,39)}<div><span>内存</span><b>${i?'5.6 / 16':'12.4 / 32'} GB</b></div></div></section>`}
function pulse(){return `${toolbar()}
  <div class="pulseTabs">${B('both','构建任务',icon('Columns2',15)+' 构建对比','on')}${B('jobs','后台任务',icon('Cpu',15)+' 后台进程')}${B('history','最近会话',icon('History',15)+' 最近会话')}${I('new','新建会话','Plus')}${spaces}${status('2 个会话')}</div>
  <div class="duo">${hosts.map((_,i)=>state.zoom===-1||state.zoom===i?pulseTerm(i):'').join('')}</div>
  <div class="pulseAI"><div class="pulseAnswer">${messageHead('17:46')}<p>${state.phase==='skip'?'已取消后续命令，保留两端的构建记录。':state.phase==='done'?'构建结果已回传。两端产物各占 2.4 MB，文件内容是否相同仍需校验。':'两端都基于提交 <code>7f21eb8</code>，远端构建慢了 1.55 秒。再比较一下产物体积？'}</p>
  <div class="dualAction">${icon('Terminal',15)}<code>du -sh dist</code><small>两端分别运行</small>${spaces}${state.phase==='ready'?B('pair','确认两个目标',`确认目标 ${icon('ArrowRight',14)}`,'primary'):state.phase==='hold'?B('ack','回传确认','核对回传','primary'):B('again','重新演示','重置','outline')}</div></div><div class="pulseCompose">${extras()}${composer()}</div></div><footer>${icon('Radio',14)} 已选终端：${hosts[state.focus][0]}${spaces}<span>手动执行</span>${B('demo','还原原型',icon('RotateCcw',13)+' 离线原型','reset')}</footer>`}
