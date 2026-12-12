function fresh(k){return {nav:innerWidth>1000,right:innerWidth>780&&(k!=='mist'||innerHeight>=800),tool:'terminal',model:tasks[k][7],view:'专注对话',draft:'',messages:[],phase:'ready',fileIndex:0,checked:[3],focus:0,zoom:-1,paused:[],jobPaused:false}}
function show(){
  const [layoutId,skin,display]=location.hash.slice(1).split('/');
  closePicker();
  mode=Object.hasOwn(layouts,layoutId)?layoutId:'orbit';
  t=tasks[mode];state=sessions[mode]??=fresh(mode);
  document.body.dataset.layout=mode;dialog.close();
  followSystem=skin==='system';
  applyTheme(followSystem?systemTheme():Object.hasOwn(themes,skin)?skin:mode);
  render(false);
  if(display==='appearance')openPicker();
}
function render(keep=true){
  const pos=Array.from(app.querySelectorAll('.scroll')).map(x=>x.scrollTop);
  app.innerHTML=({orbit,mist,forge,pulse})[mode]();
  placePicker();
  const globe=document.getElementById('globe'),ridges=document.getElementById('ridges');
  if(globe)routeArt(globe);if(ridges)ridgeArt(ridges);
  if(keep)app.querySelectorAll('.scroll').forEach((x,i)=>x.scrollTop=pos[i]||0);
  else if(mode!=='forge')endScroll();
}
function toast(s){const n=document.getElementById('notice');n.textContent=s;n.classList.add('on');clearTimeout(noticeTimer);noticeTimer=setTimeout(()=>n.classList.remove('on'),2400)}
function modal(title,body,wide=false){closePicker();dialog.classList.toggle('wide',wide);dialog.innerHTML=`<div class="modalHead row"><b>${title}</b>${spaces}${I('dismiss','关闭','X')}</div><div class="modalBody">${body}</div>`;if(!dialog.open)dialog.showModal();dialog.scrollTop=0;dialog.querySelector('input:not([type=checkbox])')?.focus()}
function layout(k){closePicker();dialog.close();if(mode!==k)location.hash=`${k}/${followSystem?'system':theme}`}
const toggle=(arr,n)=>arr.includes(n)?arr.filter(x=>x!==n):[...arr,n];
const menu=(a,l,ic,sub='')=>B(a,l,icon(ic)+l+spaces+`<small>${sub}</small>`,'menuRow');
const resetBtn=()=>B('reset','还原当前场景',icon('RotateCcw',14)+' 还原当前场景','outline');
function endScroll(){app.querySelectorAll('.conversation,.dock>.scroll,.orbitRight>.scroll,.termBody,.pulseCompose').forEach(n=>n.scrollTop=n.scrollHeight)}
function resultFlow(stage){state.phase=stage;if(mode==='mist')state.tool='terminal';dialog.close();render();endScroll()}
function send(){if(!state.draft.trim()&&!state.file){document.getElementById('draft').focus();return}state.messages.push([state.file?'['+state.file+']':'',state.draft.trim()].filter(Boolean).join(' ')+' · 仅演示');state.draft='';state.file='';state.view='专注对话';render();endScroll();toast('消息已留在原型中，未发送到模型')}
function act(a,v){
  const j=Number(v);let body;
  switch(a){
    case 'appearance':return appearance.hidden?openPicker():closePicker(true);
    case 'closePicker':return closePicker(true);
    case 'theme':return chooseTheme(v);
    case 'layout':return layout(v);
    case 'branch':return act('commit','0');
    case 'dismiss':return dialog.close();
    case 'nav':state.nav=!state.nav;break;
    case 'collapse':state.collapse=!state.collapse;break;
    case 'right':state.right=!state.right;break;
    case 'jobs':return modal('任务与进程',`<h3>定时任务</h3><div class="optionRow">每日构建摘要 · 09:00 ${B('job','切换任务状态',state.jobPaused?'启用':'暂停','outline')}</div><div class="optionRow">变更周报 · 周五 18:00 ${status('已启用')}</div><br><h3>后台进程</h3><div class="optionRow">${t[1]} · dev ${status('运行中')}</div><div class="optionRow">${t[1]} · build ${div('已结束 · exit 0')}</div>`);
    case 'job':state.jobPaused=!state.jobPaused;return act('jobs');
    case 'demo':return modal('离线原型 · '+layouts[mode],`<p>当前为虚构项目与示例输出。操作只改变本页状态，不调用模型、不执行命令、不连接主机。</p>${resetBtn()}${menu('appearance','外观与布局','SwatchBook')}`);
    case 'reset':state=sessions[mode]=fresh(mode);dialog.close();return render(false);
    case 'current':dialog.close();state.view='专注对话';if(innerWidth<=1000)state.nav=false;return render(false);
    case 'model':return modal('模型与账号',['Claude','ChatGPT','Gemini','DeepSeek'].map(n=>B('vendor:'+n,n,`${model(n,20)} ${n} ${div('个人账号')}${spaces}${(state.model===n?tick:'')}`,'menuRow')).join(''));
    case 'vendor':if(state.phase==='hold')return modal('等待回传确认','<p>请先核对结果归属，再切换模型。</p>'+menu('ack','核对当前回传','Send'));state.model=v;break;
    case 'find':case 'history':return modal('查找工作区','<input id="search" type="search" placeholder="搜索项目、对话和文件" aria-label="搜索">'+menu('current',t[0],'MessageSquare',t[1])+historyRows.map(([name,host,time],i)=>menu('record:'+i,name,'MessageSquare',host+' · '+time)).join('')+(mode==='forge'?fileNames.map((f,i)=>menu('file:'+i,f,'FileCode')).join(''):'')+'<p hidden id="empty">没有匹配项</p>');
    case 'record':{const [name,host,time,text]=historyRows[j];return modal(name,`<p>${host} · ${time}</p><h3>会话摘要</h3><p>${text}</p>${menu('resume:'+j,'引用到当前对话','CornerDownLeft')}${menu('history','最近会话','History')}`)}
    case 'resume':state.draft='参考「'+historyRows[j][0]+'」：'+historyRows[j][3];break;
    case 'project':case 'new':return modal(a==='new'?'选择会话场景':'项目与会话',Object.entries(tasks).map(([k,[title,project,host]])=>menu('layout:'+k,project+' · '+title,host==='本机 Mac'?'Laptop':'Server',host)).join(''));
    case 'tools':case 'tool':state.tool=v;state.right=true;break;
    case 'inspect':{const texts={git:['当前分支 main','调整结算请求计时','连接池上限保持原值','更新了最近一次发布说明'],jobs:['api-server · PID 2014 · 运行 3h','metrics-worker · PID 2022 · 运行 3h','build · exit 0'],files:['routes / checkout.ts','app.config.ts','api.log · checkout.log','scripts: build, dev','项目启动与发布说明'],notes:['预发布环境：tokyo-02','运行目标以当前批准的命令为准。','交接内容包含输出和回传状态。']};return modal('项目详情',`<p>${t[1]} · ${t[2]}</p><pre>${texts[state.tool][j]}</pre>`)}
    case 'views':return modal('会话视图',menu('view:专注对话','专注对话','MessageSquare')+menu('view:会话摘要','会话摘要','FileText')+menu('web','原始网页','Globe','未连接'));
    case 'view':state.view=v;dialog.close();return render(false);
    case 'web':return modal('原始网页',`<p>${state.model} · 个人账号</p><p>离线原型不载入网站，未访问登录数据。</p>`+menu('view:专注对话','返回专注对话','MessageSquare'));
    case 'prefs':return appearancePrefs();
    case 'manual':return modal('执行控制',`<div class="optionRow">目标 ${t[2]}</div><div class="optionRow">工作目录 <code>${t[3]}</code></div><div class="optionRow">逐条手动确认 ${tick}</div><div class="optionRow">自动执行 ${div('离线演示不可用')}</div>`);
    case 'more':return modal(t[0],menu('model','切换模型','Sparkles',state.model)+menu('manual','执行设置','ShieldCheck')+menu('history','历史会话','Clock')+menu('prefs','偏好设置','Settings')+menu('demo','关于原型','Box'));
    case 'trace':return mode==='mist'?modal(j?'修改记录':'读取记录',mistFiles.map((f,i)=>menu('mistfile:'+i,f,'FileDiff')).join('')):modal(j?'对比连接和接口耗时':'读取最近的请求日志',`<pre>${j?'13:45    86ms    35ms\n14:00    88ms    33ms\n14:15   312ms    34ms':'14:30:07   /health       12ms\n14:30:09   /checkout    308ms\n14:30:10   /products     48ms\n14:30:11   /checkout    316ms'}</pre>${status('exit 0 · 已回传')}`);
    case 'skip':return resultFlow('skip');
    case 'again':return resultFlow('ready');
    case 'run':return resultFlow('hold');
    case 'ack':return modal('核对回传',`<p>${state.model} · ${t[0]}</p><pre>${t[4]}\n${t[5]}\nexit 0</pre><p>命令已执行，原对话的接收状态尚未确认。</p><div class="row">${B('dismiss','继续等待','继续等待','outline')}${spaces}${B('done','确认收到','模拟已收到回执','primary')}</div>`);
    case 'done':return resultFlow('done');
    case 'fullterm':return modal('终端与工具 · '+t[1],mode==='orbit'?(state.tool==='terminal'?termLog():toolList(state.tool)):mode==='mist'?(state.tool==='terminal'?macLog():toolList(state.tool)):'<pre>❯ git diff --stat\n src/cache.ts         | 12 +++++++++---\n src/client.ts        |  6 +++++-\n tests/cache.test.ts  |  4 ++++\n README.md            |  2 ++\n 4 files changed, 20 insertions(+), 4 deletions(-)</pre>'+status('exit 0'),true);
    case 'attach':return modal('附加工作区文件',(mode==='mist'?mistFiles:mode==='forge'?fileNames:['README.md','package.json','reports/latency.tsv']).map(f=>menu('attachFile:'+f,f,'FileText')).join(''));
    case 'attachFile':state.file=v;break;
    case 'unattach':state.file='';break;
    case 'skills':return modal('按需技能',menu('fill:生成交接文档','生成交接文档','FileText')+menu('fill:压缩当前上下文','压缩当前上下文','Minimize2')+menu('fill:审查 Git 变更','审查 Git 变更','FileDiff'));
    case 'fill':state.draft='// '+v+' ';break;
    case 'send':return send();
    case 'copy':case 'copycmd':{const text=a==='copycmd'?t[4]:app.querySelector('.conversation p,.pulseAnswer p')?.textContent||t[0];if(!navigator.clipboard)return modal('复制内容','<pre>'+safe(text)+'</pre>');return navigator.clipboard.writeText(text).then(()=>toast('已复制'),()=>modal('复制内容','<pre>'+safe(text)+'</pre>'))}
    case 'mistfile':case 'diff':body=mistFiles.map((f,n)=>a==='diff'||j===n?`<div class="diffTitle">${nameIcon(n)}<b>${f}</b></div><div class="codeGrid">${diffLines(mistDiff[n])}</div>`:'').join('');return modal('会话恢复 · 关键差异',body,true);
    case 'file':state.fileIndex=j;if(innerWidth<=1000)state.nav=false;dialog.close();return render(false);
    case 'prev':case 'next':state.fileIndex=(state.fileIndex+(a==='next'?1:3))%4;return render(false);
    case 'reviewed':state.checked=toggle(state.checked,state.fileIndex);break;
    case 'commit':return modal(['9d1af03','45f2ebb','cde485c'][j],[['cache.ts','client.ts','cache.test.ts','README.md'],['client.ts'],['README.md']][j].map(f=>menu('file:'+fileNames.indexOf(f),f,'FileDiff')).join(''));
    case 'issue':{const item=reviewNotes[state.fileIndex];return modal(item[0],`<p>${item[1]}</p><div class="codeGrid">${diffLines(state.fileIndex?['+  '+item[2]]:['-  if (Date.now() > entry.expiresAt) {','+  if (Date.now() >= entry.expiresAt) {'])}</div>${B('saveNote','记录到审查草稿',icon('PencilLine',16)+' 记录到审查草稿','primary')}`)}
    case 'saveNote':state.draft=reviewNotes[state.fileIndex][0]+'：'+reviewNotes[state.fileIndex][2];state.fixed=state.fileIndex+1;state.right=true;break;
    case 'focus':state.focus=j;break;
    case 'pause':state.paused=toggle(state.paused,j);break;
    case 'zoom':state.focus=j;state.zoom=state.zoom===j?-1:j;break;
    case 'togglezoom':state.zoom=state.zoom===-1?state.focus:-1;break;
    case 'both':state.zoom=-1;break;
    case 'pair':return modal('核对两台机器',`<p>分别读取两端的产物大小。</p>${hosts.map(([name,kind,cwd])=>`<div class="optionRow"><b>${name} · ${kind}</b><code>${cwd}</code></div>`).join('')}<pre>$ du -sh dist</pre><div class="row">${B('skip','跳过','跳过','quiet')}${spaces}${B('run','模拟两端运行','在两端各运行一次','primary')}</div>`);
  }
  if(['fill','saveNote','resume','attachFile'].includes(a)&&mode==='forge')state.right=true;
  dialog.close();render();if(['fill','saveNote','resume','attachFile'].includes(a))document.getElementById('draft').focus();
}
document.addEventListener('click',e=>{
  const btn=e.target.closest('[data-a]');if(btn){act(...btn.dataset.a.split(':'));return}
  if(e.target===dialog){const r=dialog.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dialog.close()}
});
document.addEventListener('input',e=>{
  if(e.target.id==='draft')state.draft=e.target.value;
  if(e.target.id==='big')document.body.classList.toggle('large',e.target.checked);
  if(e.target.id==='search'){const rows=Array.from(dialog.querySelectorAll('.menuRow'));for(const node of rows)node.hidden=!node.textContent.toLowerCase().includes(e.target.value.toLowerCase());dialog.querySelector('#empty').hidden=rows.some(n=>!n.hidden)}
});
document.addEventListener('keydown',e=>{
  if(e.isComposing)return;
  if(e.altKey&&/^Digit[1234]$/.test(e.code)){e.preventDefault();const i=Number(e.code.slice(-1))-1;return e.shiftKey?layout(Object.keys(layouts)[i]):chooseTheme(Object.keys(themes)[i])}
  if((e.metaKey||e.ctrlKey)&&['k','n'].includes(e.key.toLowerCase())){e.preventDefault();return act(e.key.toLowerCase()==='k'?'find':'new')}
  if(e.target.id==='draft'&&e.key==='Enter'&&!e.shiftKey){e.preventDefault();send()}
});
window.addEventListener('hashchange',show);
for(const [query,prop] of [['(max-width:1000px)','nav'],['(max-width:780px)','right']])matchMedia(query).addEventListener('change',e=>{for(const s of Object.values(sessions))s[prop]=!e.matches;render()});
show();
