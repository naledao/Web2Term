// A local wallpaper gives the glass a visible backdrop even in a file:// preview.
function paintDesktop(theme){
  const canvas=document.getElementById('desktop');
  if(canvas.dataset.painted===theme)return;
  canvas.dataset.painted=theme;
  const colors={
    orbit:['#06162b','#164f68','#55b5c1','#183c63','#0b1934','#164c68','#458887'],
    mist:['#9dbde6','#e4dcec','#ffdecf','#9db6e4','#587cb2','#afc8ef','#f3e7e5'],
    forge:['#232427','#706365','#de8063','#79342a','#26262d','#603d3d','#ef966e'],
    pulse:['#130e23','#49385c','#a388c9','#4d455c','#28233a','#584571','#64784d']
  }[theme];
  const w=1680,h=1080;
  canvas.width=w;canvas.height=h;
  const ctx=canvas.getContext('2d');
  const fill=(gradient,palette)=>{
    palette.forEach((c,i)=>gradient.addColorStop(i/(palette.length-1),c));
    ctx.fillStyle=gradient;
  };
  fill(ctx.createLinearGradient(0,0,w,h),colors);
  ctx.fillRect(0,0,w,h);
  for(let i=0;i<6;i++){
    const x=i*337-570;
    ctx.beginPath();ctx.moveTo(x,-10);
    ctx.bezierCurveTo(x+470,303,x+800,188,x+385,h+10);
    ctx.lineTo(w+50,h+10);ctx.lineTo(w+50,-10);ctx.closePath();
    fill(ctx.createLinearGradient(x,0,x+760,900),[colors[(i+2)%7],colors[i],colors[(i+4)%7],colors[i+1]]);
    ctx.fill();
  }
}

// Static sample telemetry. The route is a schematic, not a network measurement.
function routeArt(canvas) {
  const c=canvas.getContext('2d');
  const W=560,H=202;
  canvas.width=W*2;canvas.height=H*2;c.scale(2,2);
  let seed=284;
  const rand=()=>((seed=seed*16807%2147483647)/2147483647);
  const stroke=(color,width=1)=>{c.strokeStyle=color;c.lineWidth=width;c.stroke()};
  const line=(x,y,u,v,col)=>{c.beginPath();c.moveTo(x,y);c.lineTo(u,v);stroke(col,.7)};
  const dot=(x,y,r,col)=>{c.beginPath();c.arc(x,y,r,0,Math.PI*2);c.fillStyle=col;c.fill()};
  for(let i=0;i<320;i++)dot(rand()*W,rand()*H,rand()*.85,`rgba(127,211,244,${rand()*.54})`);
  for(let x=0;x<=W;x+=26)for(let y=9;y<H;y+=26)dot(x,y,.6,'#48606d');
  const cx=395,cy=192,R=173;
  const light=c.createRadialGradient(cx,cy,70,cx,cy,R+35);
  [[0,'#0a151d'],[.66,'#103142'],[.868,'#205266'],[.882,'#3c7887'],[.91,'#133545'],[1,'#0b151e00']].forEach(([t,col])=>light.addColorStop(t,col));
  c.fillStyle=light;c.fillRect(0,0,W,H);
  c.save();c.beginPath();c.arc(cx,cy,R,0,7);stroke('#7fcddb',1);c.clip();
  c.translate(cx,cy);c.rotate(-.25);
  for(let i=-6;i<7;i++){
    c.beginPath();c.ellipse(0,0,Math.abs(Math.sin(i*Math.PI/13))*R+.01,R,0,0,Math.PI*2);stroke('#62c4dd45',.65);
    c.beginPath();c.ellipse(0,(i/7)*R,R,21,0,0,Math.PI*2);stroke('#65dce02b',.75);
  }
  c.restore();c.save();c.beginPath();c.arc(cx,cy,R-.7,0,7);c.clip();
  // Pacific coast silhouettes, dot-screened at a fixed physical pitch.
  const land=new Path2D('M208 0H523L530 22 510 29 519 42 500 48 493 44 482 53 493 56 476 74 471 88 465 79 472 63 463 59 442 66 430 63 426 72 406 75 400 83 416 88 408 107 399 119 394 115 397 101 390 109 380 112 378 123 389 132 382 141 371 132 371 120 359 113 357 120 340 124 352 130 344 136 347 146 351 151 344 165 329 178 303 179 301 192 289 200 290 215H268L259 196 245 168 223 159 195 169Z M436 91L447 95 442 102 429 101Z M435 104L432 122 414 130 404 143 393 149 390 141 407 132 424 122Z M382 149L390 151 386 159 380 155Z M349 174L355 166 357 179 352 183Z M368 198L375 185 382 199 379 209Z');
  for(let y=8;y<H+3;y+=3)for(let x=212+(y%2)*1.5;x<560;x+=3){
    if(c.isPointInPath(land,2*x,2*y))dot(x,y,rand()*.58+.55,`rgba(94,219,235,${.21+rand()*.56})`);
  }
  c.restore();
  c.beginPath();c.ellipse(392,178,225,56,-.39,Math.PI*.89,Math.PI*2.08);stroke('#62d7e065',.8);
  c.beginPath();c.ellipse(392,178,232,60,-.39,Math.PI*.89,Math.PI*2.08);c.setLineDash([3,5]);stroke('#8bd1f476',.8);c.setLineDash([]);
  c.beginPath();c.moveTo(347,146);c.quadraticCurveTo(376,56,430,122);c.shadowBlur=7;c.shadowColor='#43ffe3';stroke('#90fff2',1.65);c.shadowBlur=0;
  for(const [x,y,name,dx,dy] of [[347,146,'SHA',-38,8],[430,122,'TYO',15,-9]]){
    dot(x,y,11,'#03f4e124');c.beginPath();c.arc(x,y,8,0,7);stroke('#66fff3aa');dot(x,y,3.4,'#bffffa');
    c.font='bold 11px Menlo,monospace';c.fillStyle='#0b1b24';c.fillRect(x+dx-4,y+dy-11,30,15);c.fillStyle='#c0f6fe';c.fillText(name,x+dx,y+dy);
  }
  for(let n=0;n<=27;n++)line(221+n*12,201,221+n*12,n%5?197:193,'#75bfcc88');
}

function ridgeArt(canvas){
  const c=canvas.getContext('2d'),w=620,h=910;canvas.width=w;canvas.height=h;
  let seed=75;const r=()=>((seed=seed*16807%2147483647)/2147483647);
  const fill=(start,end,a,b)=>{let g=c.createLinearGradient(0,a,0,b);g.addColorStop(0,start);g.addColorStop(1,end);return g};
  c.fillStyle=fill('#edf2ff','#ffded0',110,545);c.fillRect(0,0,w,h);
  c.beginPath();c.arc(431,377,47,0,7);c.fillStyle='#fffcf0';c.fill();
  const layers=[['#b2b9db','#e9d4db',402,95],['#9eacd3','#d6d6ea',475,-65],['#889fc7','#c6d8e7',550,68],['#6188b4','#b6cee0',650,-110],['#496fa0','#86a9c3',735,80],['#345581','#6d8caf',822,-115]];
  for(let i=0;i<layers.length;i++){
    let [a,b,y0,k]=layers[i];c.beginPath();c.moveTo(-10,h);let d=0;
    for(let x=-6;x<=w+6;x++){
      d=d*.962+(r()-.5)*4.3;
      const y=y0+k*(x/w-.5)+Math.sin(x/122+i*4.7)*41+Math.cos(x/64-i*1.63)*22+Math.cos(x/19+5*i)*5+d;
      c.lineTo(x,y);
      if(i>=3&&r()>.7){let z=(i-2)*r()*9;c.lineTo(x+2,y-z);c.lineTo(x+3,y)}
    }
    c.lineTo(w+5,h);c.fillStyle=fill(a,b,y0-58,y0+100);c.fill();
  }
  const p=c.getImageData(0,0,w,h);for(let i=0;i<p.data.length;i+=4){const n=(r()-.5)*16;for(let j=0;j<3;j++)p.data[i+j]+=n}c.putImageData(p,0,0);
}

function chart(series,colors,width=460,height=90,grid=false){
  const id='g'+Math.random().toString(36).slice(2);
  return `<svg class="plot" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true">${grid?[.1,.5,.9].map(t=>`<path d="M0 ${height*t}H${width}" stroke="currentColor" stroke-opacity=".18" stroke-dasharray="3 4"/>`).join(''):''}${series.map((arr,j)=>{
    const d=arr.map((n,i)=>`${i?'L':'M'}${i*width/(arr.length-1)},${(1-n/100)*height}`).join(' ');
    return `<defs><linearGradient id="${id+j}" x1="0" y1="0" x2="0" y2="1"><stop stop-color="${colors[j]}" stop-opacity=".23"/><stop offset="1" stop-color="${colors[j]}" stop-opacity="0"/></linearGradient></defs><path d="${d}V${height}H0Z" fill="url(#${id+j})"/><path d="${d}" fill="none" stroke="${colors[j]}" stroke-width="1.6" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>`
  }).join('')}</svg>`;
}
