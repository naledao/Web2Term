const appearance = document.getElementById('appearance');
const darkSystem = matchMedia('(prefers-color-scheme: dark)');
const lessGlass = matchMedia('(prefers-reduced-transparency: reduce)');
let theme = 'orbit';
let followSystem = false;
let solid = false;

function themeTiles(){
  return `<div class="themeGrid">${Object.entries(themes).map(([name,label],i)=>`
    <button data-a="theme:${name}" data-sample="${name}" aria-pressed="${theme===name}" title="${label} · ⌥${i+1}">
      <span class="mini" aria-hidden="true"><i class="miniTools"></i><i class="miniLeft"></i><i class="miniText"></i><i class="miniRight"></i><i class="sampleTick">${tick}</i></span>
      <span class="miniCaption">${label}</span>
    </button>`).join('')}</div>`;
}

function placePicker(){
  if(appearance.hidden)return;
  const anchor=app.querySelector('.switcher').getBoundingClientRect();
  appearance.style.top=`${anchor.bottom+10}px`;
  appearance.style.right=`${Math.max(8,innerWidth-anchor.right)}px`;
}
function openPicker(){
  dialog.close();
  const anchor=app.querySelector('.switcher');
  anchor.setAttribute('aria-expanded','true');
  appearance.innerHTML=`<div class="pickerHeading">外观主题${spaces}${I('closePicker','关闭外观面板','X')}</div>
    ${themeTiles()}
    <label class="layoutRow">${icon('LayoutTemplate',16)} 工作区布局 ${spaces}
      <span class="layoutSelect"><select aria-label="工作区布局" id="chooseLayout">${Object.entries(layouts).map(([k,name])=>`<option value="${k}" ${mode===k?'selected':''}>${name}</option>`).join('')}</select>${icon('ChevronsUpDown',14)}</span>
    </label>
    ${B('prefs','外观设置',`${icon('Settings2',16)} 外观设置…${spaces}${icon('ChevronRight',14)}`,'appearanceSettings')}`;
  appearance.hidden=false;
  placePicker();
  appearance.querySelector('[aria-pressed=true]').focus({preventScroll:true});
}
function closePicker(focus=false){
  if(appearance.hidden)return;
  appearance.hidden=true;
  const anchor=app.querySelector('.switcher');
  anchor.setAttribute('aria-expanded','false');
  if(focus)anchor.focus({preventScroll:true});
}
function material(){
  document.body.classList.toggle('solid',solid||lessGlass.matches);
  const input=document.getElementById('solid');
  if(input){input.disabled=lessGlass.matches;input.checked=solid||lessGlass.matches}
}
function systemTheme(){return darkSystem.matches?'orbit':'mist'}
function applyTheme(name){
  // Change only the palette, never replace the editor, log or the task tree.
  theme=name;
  document.body.dataset.theme=theme;
  document.title=`Web2Term · ${themes[theme]} · ${layouts[mode]}`;
  const chip=app.querySelector('.switcher span');
  if(chip)chip.textContent=themes[theme];
  document.querySelectorAll('[data-sample]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.sample===theme)));
  const follow=document.getElementById('systemTheme');
  if(follow)follow.checked=followSystem;
  paintDesktop(theme);
  material();
}
function chooseTheme(name){
  followSystem=false;
  applyTheme(name);
  rememberAppearance();
}
function rememberAppearance(){
  // The fragment is the shareable design reference; no conversation data goes in it.
  const target=`#${mode}/${followSystem?'system':theme}`;
  if(location.hash!==target)history.replaceState(null,'',target);
}
function appearancePrefs(){
  const flag=(id,label,checked,iconName)=>`<label class="optionRow">${icon(iconName,17)} ${label}${spaces}<input type="checkbox" role="switch" id="${id}" ${checked?'checked':''}></label>`;
  modal('外观设置',`<div class="prefs">${themeTiles()}
    ${flag('systemTheme','跟随系统外观',followSystem,'Sun')}
    ${flag('solid','降低透明度',solid,'Layers')}
    ${flag('big','放大正文和终端字体',document.body.classList.contains('large'),'TextAlignStart')}
    ${menu('appearance','工作区布局','LayoutTemplate',layouts[mode])}
    ${menu('manual','命令确认方式','ShieldCheck','手动')}
    ${menu('model','当前模型','Sparkles',state.model)}</div>`);
  material();
}
document.addEventListener('change',e=>{
  switch(e.target.id){
    case 'chooseLayout':layout(e.target.value);break;
    case 'systemTheme':followSystem=e.target.checked;if(followSystem)applyTheme(systemTheme());rememberAppearance();break;
    case 'solid':solid=e.target.checked;material();break;
  }
});
document.addEventListener('pointerdown',e=>{
  if(!appearance.hidden&&!e.target.closest('#appearance,.switcher'))closePicker();
});
document.addEventListener('focusin',e=>{
  if(!appearance.hidden&&!e.target.closest('#appearance,.switcher'))closePicker();
});
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&!appearance.hidden){closePicker(true);e.preventDefault()}
});
window.addEventListener('resize',placePicker);
darkSystem.addEventListener('change',()=>{if(followSystem)applyTheme(systemTheme())});
lessGlass.addEventListener('change',material);
