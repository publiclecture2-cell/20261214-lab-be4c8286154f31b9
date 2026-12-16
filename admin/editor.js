'use strict';
const $ = id => document.getElementById(id);
const WIDTH=1080, HEIGHT=1350;
const fields=['text','font','size','color','weight','align'];
const fonts={
  'sans-serif':'"Noto Sans CJK KR","Apple SD Gothic Neo","Malgun Gothic",sans-serif',
  serif:'"Noto Serif CJK KR","AppleMyungjo",Batang,serif',
  monospace:'"D2Coding","Courier New",monospace',
};
const originalTitle='20%대 지지율에도 민심 진단 못하는 ‘고장난 여당’…당내서도 “망해가고 있다”';
const originalUrl='https://n.news.naver.com/article/032/0003489450?cds=news_media_pc';
const canvas=$('preview');
const context=canvas.getContext('2d');
const images=new Map();
const history=[];
let project, page=0, selected=-1, gesture=null, busy=false;
const activeCard=()=>project.cards[page];
const activeLayer=()=>activeCard().layers[selected];
const tell=message=>{$('status').textContent=message;};
const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
const clone=value=>structuredClone(value);
const labelLayer=layer=>layer.type==='text' ? (layer.text.split('\n')[0].trim().slice(0,35)||'빈 글자 상자') : '이미지';
function textLayer(text,x,y,w,h,size,color='#fff8ed',weight=700) {
  return {type:'text',text,x,y,w,h,size,color,weight,font:'sans-serif',align:'left'};
}
function blank() {
  return {title:'',url:'',cards:Array.from({length:4},()=>({
    color:'#28131e',flat:false,
    layers:[textLayer('제목',65,105,950,270,100),textLayer('본문',65,400,950,420,58,'#fff8ed',400)],
  }))};
}
function pick(card,index=-1) {page=card;selected=index;render();}
function remember() {
  history.push({project:clone(project),page,selected});
  if(history.length>50) history.shift();
  $('undo').disabled=false;
}
async function api(path,{method='GET',body,type}={}) {
  const headers={'X-Newsroom-Editor':'1'};
  if(type) headers['Content-Type']=type;
  const response=await fetch(path,{method,body,headers,cache:'no-store'});
  if(response.status===401) location.replace('/admin/login');
  if(!response.ok) throw new Error((await response.json()).error);
  return response.json();
}
async function upload(blob,path='/admin-api/upload') {
  return (await api(path,{method:'POST',body:blob,type:blob.type})).url;
}
async function task(action) {
  if(busy) return;
  busy=true;
  try {await action();}
  catch(error){tell(error.message);}
  finally {busy=false;}
}
function getImage(src) {
  if(!images.has(src)) {
    const image=new Image();
    image.src=src;
    const result={image,ready:image.decode()};
    result.ready.then(()=>{if(project) draw(context,activeCard());},()=>tell('이미지를 읽을 수 없습니다.'));
    images.set(src,result);
  }
  return images.get(src);
}
function breakLines(ctx,text,maxWidth) {
  const result=[];
  for(const paragraph of text.split('\n')) {
    let line='';
    for(const token of paragraph.match(/\S+\s*|\s+/gu)||[]) {
      if(ctx.measureText((line+token).trimEnd()).width<=maxWidth){line+=token;continue;}
      if(line.trim()) result.push(line.trimEnd());
      line='';
      for(const part of Array.from(token.trimStart())) {
        if(line && ctx.measureText((line+part).trimEnd()).width>maxWidth) {
          result.push(line.trimEnd());line='';
        }
        line+=part;
      }
    }
    result.push(line.trimEnd());
  }
  return result;
}
function drawText(ctx,layer) {
  const fontAt=size=>layer.weight+' '+size+'px '+fonts[layer.font];
  let size=layer.size;
  ctx.font=fontAt(size);
  let lines=breakLines(ctx,layer.text,layer.w);
  if(lines.length*size*1.2>layer.h) {
    let low=layer.h/(1.2*(layer.text.length+1)), high=size;
    for(let i=0;i<12;i++) {
      const candidate=(low+high)/2;
      ctx.font=fontAt(candidate);
      const trial=breakLines(ctx,layer.text,layer.w);
      if(trial.length*candidate*1.2<=layer.h) low=candidate;
      else high=candidate;
    }
    size=low;
    ctx.font=fontAt(size);
    lines=breakLines(ctx,layer.text,layer.w);
  }
  const x=layer.x+({left:0,center:layer.w/2,right:layer.w})[layer.align];
  ctx.textAlign=layer.align;
  ctx.textBaseline='middle';
  ctx.fillStyle=layer.color;
  lines.forEach((line,index)=>ctx.fillText(line,x,layer.y+(index+.5)*size*1.2,layer.w));
}
function draw(ctx,card) {
  ctx.fillStyle=card.color;
  ctx.fillRect(0,0,WIDTH,HEIGHT);
  for(const layer of card.layers) {
    if(layer.type==='text') {drawText(ctx,layer);continue;}
    const {image}=getImage(layer.src);
    if(!image.naturalWidth) continue;
    const ratio=Math.min(layer.w/image.naturalWidth,layer.h/image.naturalHeight);
    const w=image.naturalWidth*ratio,h=image.naturalHeight*ratio;
    ctx.drawImage(image,layer.x+(layer.w-w)/2,layer.y+(layer.h-h)/2,w,h);
  }
}
function outline() {
  const layer=activeLayer(), box=$('selection');
  box.hidden=!layer;
  if(!layer) return;
  Object.assign(box.style,{left:100*layer.x/WIDTH+'%',top:100*layer.y/HEIGHT+'%',
    width:100*layer.w/WIDTH+'%',height:100*layer.h/HEIGHT+'%'});
}
function render() {
  $('title').value=project.title;
  $('url').value=project.url;
  $('background').value=activeCard().color;
  $('cards').replaceChildren(...project.cards.map((_,index)=>{
    const button=document.createElement('button');
    button.textContent=index+1+'장';
    button.setAttribute('aria-pressed',index===page);
    button.onclick=()=>pick(index);
    return button;
  }));
  const layers=activeCard().layers;
  $('layer').replaceChildren(new Option('선택 안 함',-1),
    ...layers.map((layer,index)=>new Option((index+1)+' · '+labelLayer(layer),index)));
  $('layer').value=selected;
  const layer=activeLayer();
  $('text-fields').hidden=layer?.type!=='text';
  $('replace-label').hidden=layer?.type!=='image';
  $('remove-layer').disabled=!layer;
  $('earlier').disabled=page===0;
  $('later').disabled=page===3;
  $('undo').disabled=!history.length;
  if(layer?.type==='text') for(const key of fields) $(key).value=layer[key];
  outline();
  draw(context,activeCard());
}
function moveCard(delta) {
  if(page+delta<0||page+delta>3) return;
  remember();
  const [card]=project.cards.splice(page,1);
  project.cards.splice(page+delta,0,card);
  pick(page+delta,selected);
}
function coords(event) {
  const bounds=canvas.getBoundingClientRect();
  return {x:(event.clientX-bounds.x)*WIDTH/bounds.width,y:(event.clientY-bounds.y)*HEIGHT/bounds.height};
}
function start(event,resize=false) {
  const layer=activeLayer();
  if(event.button!==0 || !layer) return;
  event.preventDefault();
  gesture={point:coords(event),initial:{...layer},layer,resize};
  event.currentTarget.setPointerCapture(event.pointerId);
}
function drag(event) {
  if(!gesture) return;
  const {point,initial,layer,resize}=gesture;
  const xy=coords(event), dx=xy.x-point.x,dy=xy.y-point.y;
  if(!gesture.moved && (Math.abs(dx)>2||Math.abs(dy)>2)){remember();gesture.moved=true;}
  if(!gesture.moved) return;
  if(resize) {
    layer.w=Math.round(clamp(initial.w+dx,35,WIDTH-layer.x));
    layer.h=Math.round(clamp(initial.h+dy,35,HEIGHT-layer.y));
  } else {
    layer.x=Math.round(clamp(initial.x+dx,0,WIDTH-layer.w));
    layer.y=Math.round(clamp(initial.y+dy,0,HEIGHT-layer.h));
  }
  outline();
  draw(context,activeCard());
}
async function addImage(file,mode) {
  const card=activeCard();
  const previous=activeLayer();
  if(mode!=='replace' && card.layers.length>=24) throw new Error('카드당 레이어는 24개까지 추가할 수 있습니다.');
  const src=await upload(file);
  const entry=getImage(src);
  await entry.ready;
  remember();
  if(mode==='replace' && previous?.type==='image') previous.src=src;
  else if(mode==='flat') {
    card.flat=true;
    card.layers=[{type:'image',src,x:0,y:0,w:WIDTH,h:HEIGHT}];
    selected=0;
  } else {
    const ratio=Math.min(720/entry.image.naturalWidth,660/entry.image.naturalHeight);
    const w=Math.max(35,Math.round(entry.image.naturalWidth*ratio));
    const h=Math.max(35,Math.round(entry.image.naturalHeight*ratio));
    card.layers.push({type:'image',src,x:(WIDTH-w)/2,y:(HEIGHT-h)/2,w,h});
    selected=card.layers.length-1;
  }
  render();
  tell(mode==='flat'?'합쳐진 PNG를 바탕으로 열었습니다. 위에 글자와 이미지를 추가할 수 있습니다.':'이미지를 불러왔습니다. 변경을 보관하려면 저장하세요.');
}
async function importCards() {
  tell('기존 카드와 이미지를 불러오는 중입니다.');
  const data=await (await fetch('/admin/seed.json')).json();
  const output=await Promise.all(data.cards.map(async (boxes,index)=>{
    const response=await fetch('/admin/seed-'+(index+1)+'.png');
    if(!response.ok) throw new Error('기존 배경을 읽을 수 없습니다.');
    const src=await upload(await response.blob());
    const layers=[{type:'image',src,x:0,y:235,w:WIDTH,h:1115}];
    for(const box of boxes) {
      const y=Math.round(box.y*HEIGHT/1920);
      const h=Math.min(HEIGHT-y,box.key==='출처'?205:box.key==='제목'?200:box.key==='본문'?230:55);
      layers.push({...textLayer(box.text,box.x,y,box.w,h,Math.round(box.size*.8),box.color,box.weight),align:box.align});
    }
    return {color:'#28131e',flat:false,layers};
  }));
  remember();
  project={title:originalTitle,url:originalUrl,cards:output};
  pick(0,2);
  tell('편집 가능한 원본 4장을 불러왔습니다. 변경을 보관하려면 저장하세요.');
}
async function exportCard() {
  const card=clone(activeCard()), number=page+1;
  await Promise.all(card.layers.filter(layer=>layer.type==='image').map(layer=>getImage(layer.src).ready));
  await document.fonts.ready;
  const output=document.createElement('canvas');
  output.width=WIDTH;output.height=HEIGHT;
  draw(output.getContext('2d'),card);
  const png=await new Promise(resolve=>output.toBlob(resolve,'image/png'));
  if(!png) throw new Error('PNG를 만들 수 없습니다.');
  const saved=await upload(png,'/admin-api/export');
  const link=document.createElement('a');
  link.href=saved;
  link.download='동네일보-카드-'+number+'.png';
  link.click();
  tell('완성 PNG를 보관하고 내려받았습니다.');
}
async function init() {
  project=(await api('/admin-api/project')).project||blank();
  render();
  for(const name of ['title','url']) {
    $(name).onfocus=()=>remember();
    $(name).oninput=()=>{project[name]=$(name).value;};
  }
  $('background').onchange=()=>{remember();activeCard().color=$('background').value;render();};
  $('layer').onchange=()=>pick(page,Number($('layer').value));
  for(const key of fields) {
    $(key).onfocus=()=>remember();
    $(key).oninput=()=>{
      if(!activeLayer() || !$(key).checkValidity() || (key==='size'&&!$(key).value)) return;
      activeLayer()[key]=['size','weight'].includes(key)?Number($(key).value):$(key).value;
      draw(context,activeCard());
    };
    $(key).onblur=()=>{
      if(activeLayer()?.type==='text') {
        $(key).value=activeLayer()[key];
        $('layer').selectedOptions[0].textContent=(selected+1)+' · '+labelLayer(activeLayer());
      }
    };
  }
  canvas.onpointerdown=event=>{
    const {x,y}=coords(event);
    const index=activeCard().layers.findLastIndex(l=>x>=l.x&&x<=l.x+l.w&&y>=l.y&&y<=l.y+l.h);
    pick(page,index);
    if(index>=0) start(event);
  };
  $('move').onpointerdown=event=>start(event);
  $('resize').onpointerdown=event=>start(event,true);
  for(const item of [canvas,$('move'),$('resize')]){
    item.onpointermove=drag;
    item.onlostpointercapture=()=>{gesture=null;};
  }
  $('add-text').onclick=()=>{
    const card=activeCard();
    if(card.layers.length>=24){tell('카드당 레이어는 24개까지 추가할 수 있습니다.');return;}
    remember();
    card.layers.push(textLayer('새 문구',85,750,910,200,64));
    pick(page,card.layers.length-1);
  };
  for(const [id,mode] of [['add-image','add'],['replace-image','replace'],['flat','flat']]) {
    $(id).onchange=()=>{
      const file=$(id).files[0];
      $(id).value='';
      if(file) task(()=>addImage(file,mode));
    };
  }
  $('remove-layer').onclick=()=>{remember();activeCard().layers.splice(selected,1);pick(page);};
  $('earlier').onclick=()=>moveCard(-1);
  $('later').onclick=()=>moveCard(1);
  $('undo').onclick=()=>{
    const previous=history.pop();
    if(previous){({project,page,selected}=previous);render();}
  };
  $('new').onclick=()=>{remember();project=blank();pick(0,0);tell('새 카드 4장을 만들었습니다.');};
  $('restore').onclick=()=>task(importCards);
  $('save').onclick=()=>task(async()=>{
    if(project.url&&!$('url').checkValidity()) throw new Error('올바른 원문 주소를 입력하세요.');
    await api('/admin-api/project',{method:'PUT',type:'application/json',body:JSON.stringify(project)});
    tell('저장했습니다.');
  });
  $('delete').onclick=()=>task(async()=>{
    if(!confirm('저장한 카드 4장과 편집 내용을 삭제할까요?')) return;
    await api('/admin-api/project',{method:'DELETE'});
    project=blank();history.length=0;pick(0);tell('저장본을 삭제했습니다.');
  });
  $('png').onclick=()=>task(exportCard);
  $('logout').onclick=()=>task(async()=>{await api('/admin-api/logout',{method:'POST'});location.replace('/admin/login');});
}
init().catch(error=>tell(error.message));
