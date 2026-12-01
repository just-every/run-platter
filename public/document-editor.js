import { mapOffset, mergeDraft, same, textFields, withMissingBlocks } from './draft-merge.js';

// Small native-control editor. Server owns validation, scope, locks and revisions.
(() => {
 const names={table:'Text table',cover:'Cover page',heading:'Heading',text:'Text',columns:'Columns',pricing:'Pricing table',quote:'Quote or testimonial',bio:'Team bio',case_study:'Case study',image:'Image',video:'Video',gallery:'Image gallery',embed:'External embed',terms:'Terms',field:'Form field',signature:'Signature block',page_break:'Page break'};
 for(const form of document.querySelectorAll('[data-document-editor]')){
  const payload=form.elements.document,container=form.querySelector('[data-document-blocks]'),status=form.querySelector('[data-document-status]'),error=form.querySelector('[data-document-error]'),undo=form.querySelector('[data-block-undo]');
  const presence=form.querySelector('[data-draft-presence]'),conflictPanel=form.querySelector('[data-draft-conflicts]'),id=form.elements.id.value;
  const live=Boolean(presence),saveDelay=live?150:800,conflicts=new Map();
  let peers=[],version=Number(form.elements.version.value),base=JSON.parse(payload.value),lastPresence='',lastHeartbeat=0,polling=false,closed=false,composing=false,remoteRevision=false;
  let blockLocks=JSON.parse(form.dataset.blockLocks??'[]'),recipientSlots=JSON.parse(form.dataset.recipientSlots??'[]');
  const showError=message=>{error.textContent=message;error.hidden=!message;};
  let doc=JSON.parse(payload.value),options=JSON.parse(form.dataset.options),media=JSON.parse(form.dataset.media??'[]'),history=[],saved=JSON.stringify(doc),pending=false,timer,halted=false,dragged,savePromise;
  const element=(tag,attrs={},text)=>{const node=document.createElement(tag);for(const [key,value] of Object.entries(attrs))node.setAttribute(key,value);if(text!==undefined)node.textContent=text;return node;};
  const checkpoint=()=>{const value=JSON.stringify(doc);if(history.at(-1)!==value)history.push(value);if(history.length>20)history.shift();undo.disabled=!history.length;};
  const dirty=()=>live?!same(doc,base):JSON.stringify(doc)!==saved;
  function showSaved(message,reload=remoteRevision){
   form.dataset.saveState='saved';
   status.textContent=message;
   if(reload)status.append(' ',element('a',{href:'/app/proposal?id='+encodeURIComponent(id)},'Reload proposal to review and approve'));
  }
  function schedule(localChange=true){
   if(closed)return;
   if(live&&localChange&&halted){halted=false;showError('');}
   payload.value=JSON.stringify(doc);
   if(!dirty()&&!pending){showSaved('Revision '+form.dataset.revision+' saved. No unsaved document changes.');return;}
   if(halted)return;
   form.dataset.saveState='unsaved';status.textContent='Unsaved document changes.';
   if(!live)clearTimeout(timer);
   if(!live||!timer)timer=setTimeout(save,saveDelay);
  }
  const control=(label,key,value,oninput,tag='input')=>{
   const wrap=element('label',{},label),node=element(tag,{'data-block-field':key,'aria-label':label});
   if(tag==='textarea'){node.rows=4;node.maxLength=10000;}else node.maxLength=['url','alt'].includes(key)?1000:200;
   node.value=value??'';node.addEventListener('input',()=>{checkpoint();oninput(node.value);schedule();});wrap.append(node);return wrap;
  };
  const button=(label,symbol,action)=>{const tip=element('span',{class:'document-tool'}),node=element('button',{type:'button',class:'secondary','aria-label':label},symbol),tooltip=element('span',{role:'tooltip',class:'document-tooltip'},label);tooltip.id='tip-'+crypto.randomUUID();node.setAttribute('aria-describedby',tooltip.id);node.addEventListener('click',action);tip.append(node,tooltip);return {tip,node};};
  const renumber=(first,last)=>{for(let i=first;i<=last;i++){const card=container.children[i];const label=(i+1)+'. '+names[doc.blocks[i].type],heading=card.querySelector('h3');if(heading.textContent!==label)heading.textContent=label;const aria=names[doc.blocks[i].type]+' block '+(i+1);if(card.getAttribute('aria-label')!==aria)card.setAttribute('aria-label',aria);for(const direction of [-1,1])card.querySelector(`[data-move="${direction}"]`).disabled=i+direction<0||i+direction>=doc.blocks.length;}};
  const place=(id,index)=>{const from=doc.blocks.findIndex(b=>b.id===id);if(from<0||from===index)return;checkpoint();const [block]=doc.blocks.splice(from,1);doc.blocks.splice(index,0,block);const node=container.querySelector(`[data-block-id="${id}"]`);node.remove();container.insertBefore(node,container.children[index]??null);renumber(Math.min(from,index),Math.max(from,index));schedule();};
  const moved=(id,direction)=>{const at=doc.blocks.findIndex(b=>b.id===id),next=at+direction;if(next<0||next>=doc.blocks.length)return;place(id,next);const control=container.querySelector(`[data-block-id="${id}"] [data-move="${direction}"]`);(control.disabled?container.querySelector(`[data-block-id="${id}"] [data-block-drag]`):control).focus();};
  function render(){
   container.replaceChildren();
   if(!doc.blocks.length)container.append(element('p',{class:'empty-document'},'No blocks yet. Choose a block type and add your first section.'));
   for(const [index,block] of doc.blocks.entries()){
    const locked=blockLocks.includes('block:'+block.id)||(blockLocks.includes('terms')&&block.type==='terms')||(block.type==='embed'&&form.dataset.externalEdit!=='yes');
    const card=element('section',{class:'document-editor-block','data-block-id':block.id,'aria-label':names[block.type]+' block '+(index+1)}),bar=element('div',{class:'document-block-bar'}),title=element('h3',{},(index+1)+'. '+names[block.type]);
    bar.append(title);
    const drag=button('Drag block','⠿',()=>{status.textContent='Drag this handle onto another block, or use Move up and Move down.';});drag.node.draggable=true;drag.node.dataset.blockDrag='';
    drag.node.addEventListener('keydown',event=>{if(event.altKey&&['ArrowUp','ArrowDown'].includes(event.key)){event.preventDefault();moved(block.id,event.key==='ArrowUp'?-1:1);}});
    drag.node.addEventListener('dragstart',event=>{dragged=block.id;event.dataTransfer.setData('text/plain',block.id);event.dataTransfer.effectAllowed='move';card.classList.add('document-dragging');});
    drag.node.addEventListener('dragend',()=>{dragged=undefined;card.classList.remove('document-dragging');});bar.append(drag.tip);
    for(const [label,symbol,direction] of [['Move up','↑',-1],['Move down','↓',1]]){const b=button(label,symbol,()=>moved(block.id,direction));b.node.dataset.move=String(direction);b.node.disabled=index+direction<0||index+direction>=doc.blocks.length;bar.append(b.tip);}
    const duplicate=button('Duplicate block','⧉',()=>{checkpoint();doc.blocks.splice(doc.blocks.findIndex(b=>b.id===block.id)+1,0,{...structuredClone(block),id:crypto.randomUUID()});render();schedule();});duplicate.node.disabled=locked;bar.append(duplicate.tip);
    const remove=button('Delete block','×',()=>{checkpoint();const position=doc.blocks.findIndex(b=>b.id===block.id);doc.blocks.splice(position,1);render();const next=container.querySelectorAll('[data-block-id]')[Math.min(position,doc.blocks.length-1)];(next?.querySelector('input,textarea,button')??form.querySelector('[data-block-add]')).focus();schedule();});remove.node.disabled=locked;bar.append(remove.tip);card.append(bar);
    card.addEventListener('dragover',event=>{if(dragged&&dragged!==block.id){event.preventDefault();event.dataTransfer.dropEffect='move';}});
    card.addEventListener('drop',event=>{if(!dragged||dragged===block.id)return;event.preventDefault();const from=doc.blocks.findIndex(b=>b.id===dragged);if(from<0)return;const target=doc.blocks.findIndex(b=>b.id===block.id),bounds=card.getBoundingClientRect(),after=event.clientY>bounds.top+bounds.height/2,to=target+(after?1:0)-(from<target+(after?1:0)?1:0),id=dragged;dragged=undefined;place(id,to);});
    if(block.type!=='page_break'){
     card.append(control('Block heading','title',block.title,v=>block.title=v));
     if(['field','signature'].includes(block.type)){
      const label=element('label',{},'Assigned recipient'),select=element('select',{'aria-label':'Assigned recipient'});select.append(element('option',{value:'client'},'Client recipient'));
      for(const r of recipientSlots.filter(r=>['signer','approver','countersigner'].includes(r.role)))select.append(element('option',{value:'slot:'+r.id},r.name+' · '+r.role));
      select.value=block.recipientRole==='slot'?'slot:'+block.recipientId:'client';
      select.addEventListener('change',()=>{checkpoint();if(select.value==='client'){block.recipientRole='client';delete block.recipientId;}else{block.recipientRole='slot';block.recipientId=select.value.slice(5);}schedule();});
      label.append(select);card.append(label);
      if(block.type==='field'){const wrap=element('label',{},'Field type'),kind=element('select',{'aria-label':'Field type'});for(const [id,name] of [['text','Text'],['date','Date'],['checkbox','Checkbox']]){const option=element('option',{value:id},name);option.selected=block.fieldKind===id;kind.append(option);}kind.addEventListener('change',()=>{checkpoint();block.fieldKind=kind.value;schedule();});wrap.append(kind);card.append(wrap);const required=element('label',{class:'choice'},'Required field'),check=element('input',{type:'checkbox','aria-label':'Required field'});check.checked=block.required;check.addEventListener('change',()=>{checkpoint();block.required=check.checked;schedule();});required.prepend(check);card.append(required);}
      if(doc.fixedPdf){card.append(control('Fixed PDF page (blank for appended field)','page',block.page??'',v=>{if(v){block.page=Number(v);block.x??=48;block.y??=100;}else delete block.page;}),control('Position from left in PDF points','x',block.x??48,v=>block.x=Number(v)),control('Position from bottom in PDF points','y',block.y??100,v=>block.y=Number(v)));}
      card.append(control('Instructions','text',block.text,v=>block.text=v,'textarea'));
     }else if(['image','video'].includes(block.type)){
      const choice=(label,key,files)=>{const wrap=element('label',{},label),select=element('select',{'aria-label':label});for(const file of files){const option=element('option',{value:file.id},file.filename);option.selected=block[key]===file.id;select.append(option);}select.addEventListener('change',()=>{checkpoint();block[key]=select.value;schedule();});wrap.append(select);return wrap;};
      card.append(choice('Media file','assetId',media.filter(f=>f.mediaType.startsWith(block.type==='image'?'image/':'video/'))),control('Media description','alt',block.alt,v=>block.alt=v));
      if(block.type==='video')card.append(choice('Video poster','posterId',media.filter(f=>f.mediaType.startsWith('image/'))));
      card.append(control('Caption','text',block.text,v=>block.text=v,'textarea'));
     }else if(block.type==='gallery'){
      for(const file of media.filter(f=>f.mediaType.startsWith('image/'))){const wrap=element('label',{class:'choice'},file.filename),check=element('input',{type:'checkbox','aria-label':'Include '+file.filename});check.checked=block.images.some(i=>i.assetId===file.id);check.addEventListener('change',()=>{checkpoint();block.images=block.images.filter(i=>i.assetId!==file.id);if(check.checked)block.images.push({assetId:file.id,alt:file.filename});render();schedule();});wrap.prepend(check);card.append(wrap);}
      for(const image of block.images)card.append(control('Description for '+media.find(f=>f.id===image.assetId)?.filename,'alt',image.alt,v=>image.alt=v));
      card.append(control('Gallery caption','text',block.text,v=>block.text=v,'textarea'));
     }else if(block.type==='embed'){
      card.append(control('External content URL','url',block.url,v=>block.url=v));
      const wrap=element('label',{},'Embed poster'),select=element('select',{'aria-label':'Embed poster'});for(const file of media.filter(f=>f.mediaType.startsWith('image/'))){const option=element('option',{value:file.id},file.filename);option.selected=block.posterId===file.id;select.append(option);}select.addEventListener('change',()=>{checkpoint();block.posterId=select.value;schedule();});wrap.append(select);card.append(wrap,control('External content description','alt',block.alt,v=>block.alt=v));
      const label=element('label',{class:'choice'},'I authorize this external content for proposal recipients. Each viewer chooses whether to load the provider.'),check=element('input',{type:'checkbox','aria-label':'Authorize external content'});check.checked=block.consent===true;check.addEventListener('change',()=>{checkpoint();block.consent=check.checked;schedule();});label.prepend(check);card.append(label,control('Caption','text',block.text,v=>block.text=v,'textarea'));
     }else if(block.type==='pricing'){
      const wrap=element('label',{},'Placed pricing table'),select=element('select',{'aria-label':'Placed pricing table'});select.append(element('option',{value:''},'Choose a saved pricing table'));
      for(const o of options)for(const [i,t] of (o.tables??[]).entries()){const opt=element('option',{value:o.id+':'+i},o.label+' · '+t.name);opt.selected=block.optionId===o.id&&block.tableIndex===i;select.append(opt);}
      select.addEventListener('change',()=>{checkpoint();const split=select.value.lastIndexOf(':');block.optionId=select.value.slice(0,split);block.tableIndex=Number(select.value.slice(split+1));schedule();});wrap.append(select);card.append(wrap,element('p',{class:'muted'},'Create and save itemised pricing in the proposal composer first. This block places that exact table in the document.'));
     }else if(block.type!=='heading')card.append(control(block.type==='columns'?'First column':'Block text','text',block.text,v=>block.text=v,'textarea'));
     if(block.type==='columns')card.append(control('Second column','second',block.second,v=>block.second=v,'textarea'));
     const wrap=element('label',{},'Block visibility'),select=element('select',{'aria-label':'Block visibility'});select.append(element('option',{value:''},'Every package'));
     const conditions=new Map();for(const o of options){conditions.set(o.id,'Only '+o.label);for(const i of o.optionalItems??[])conditions.set('item:'+i.id,'Only with '+i.label);}
     for(const [id,label] of conditions){const opt=element('option',{value:id},label);opt.selected=block.condition===id;select.append(opt);}select.addEventListener('change',()=>{checkpoint();if(select.value)block.condition=select.value;else delete block.condition;schedule();});wrap.append(select);card.append(wrap);
    }
    if(!['field','signature'].includes(block.type)){const match=/^variable:([^=]+)=(.*)$/.exec(block.condition??'');let variable=match?.[1]??'',expected=match?.[2]??'';const update=()=>{if(variable)block.condition='variable:'+variable+'='+expected;else delete block.condition;};card.append(control('Visibility variable (optional)','visibilityVariable',variable,v=>{variable=v;update();}),control('Required variable value','visibilityValue',expected,v=>{expected=v;update();}));}
    if(locked){card.append(element('p',{class:'muted'},block.type==='embed'?'Only the owner or an admin changes external content.':'This section is locked. You can move this section; ask an owner, admin or team manager to unlock it before changing its content.'));for(const node of card.querySelectorAll('input,textarea,select'))node.disabled=true;}
    container.append(card);
   }
   undo.disabled=!history.length;
   if(live)drawCursors();
  }
  const brandDefaults={name:'',accent:'#7c144a',ink:'#1c1c24',paper:'#ffffff',font:'serif',cover:''};
  const fillBrand=()=>{for(const node of form.querySelectorAll('[data-brand]'))node.value=(doc.brand??brandDefaults)[node.dataset.brand]??'';};
  fillBrand();render();form.dataset.saveState='saved';
  form.querySelector('[data-block-add]').addEventListener('click',()=>{if(doc.blocks.length>=400){showError('A document supports up to 400 blocks.');return;}checkpoint();const type=form.querySelector('[data-block-type]').value,block={id:crypto.randomUUID(),type,title:type==='cover'?doc.brand?.cover??'':'',text:''};if(['field','signature'].includes(type)){block.recipientRole='client';block.title=type==='field'?'Client detail':'Client signature';if(type==='field'){block.fieldKind='text';block.required=false;}}if(['image','video'].includes(type)){const file=media.find(f=>f.mediaType.startsWith(type==='image'?'image/':'video/')),poster=media.find(f=>f.mediaType.startsWith('image/'));if(!file||(type==='video'&&!poster)){showError('Upload the display media and, for video, an image poster first.');return;}block.assetId=file.id;block.alt=file.filename;if(type==='video')block.posterId=poster.id;}if(['gallery','embed'].includes(type)){const image=media.find(f=>f.mediaType.startsWith('image/'));if(!image){showError('Upload an image for this gallery or external poster first.');return;}if(type==='gallery')block.images=[{assetId:image.id,alt:image.filename}];else{block.posterId=image.id;block.alt='External content';block.url='';block.consent=false;}}if(type==='columns')block.second='';if(type==='pricing'){const o=options.find(o=>o.tables?.length);if(!o){showError('Create and save an itemised pricing table in the composer before placing it.');return;}block.optionId=o.id;block.tableIndex=0;}doc.blocks.push(block);render();container.lastElementChild.querySelector('input,textarea,button')?.focus();schedule();});
  undo.addEventListener('click',()=>{const previous=history.pop();if(!previous)return;doc=JSON.parse(previous);render();fillBrand();schedule();});
  form.querySelector('[data-brand-apply]').addEventListener('click',()=>{const fields=Array.from(form.querySelectorAll('[data-brand]'));if(fields.some(f=>!f.reportValidity()))return;checkpoint();doc.brand=Object.fromEntries(fields.filter(node=>node.dataset.brand!=='logoId'||node.value).map(node=>[node.dataset.brand,node.value]));schedule();});
  function activeText(){
   const node=document.activeElement;
   return container.contains(node)&&textFields.includes(node.dataset.blockField)?node:null;
  }
  function selectionIn(node){
   return {
    block:node.closest('[data-block-id]').dataset.blockId,
    field:node.dataset.blockField,
    offset:node.selectionDirection==='backward'?node.selectionStart:node.selectionEnd
   };
  }
  function textControl(block,field){
   return container.querySelector(`[data-block-id="${block}"] [data-block-field="${field}"]`);
  }
  function replaceDocument(next,refreshControls=false){
   next=structuredClone(next);
   const focused=document.activeElement;
   const focusedCard=focused?.closest('[data-block-id]');
   const active=activeText(),cursor=active&&selectionIn(active);
   const selection=active&&[active.selectionStart,active.selectionEnd,active.selectionDirection];
   const previousValue=active?.value,brandChanged=!same(doc.brand,next.brand);
   const withoutText=block=>Object.fromEntries(Object.entries(block).filter(([key])=>!textFields.includes(key)));
   const canReuse=!refreshControls&&same(doc.fixedPdf,next.fixedPdf)&&same(doc.blocks.map(withoutText),next.blocks.map(withoutText));
   if(canReuse){
    // Native controls close over these block objects. Keep them and the active caret.
    next.blocks=next.blocks.map((block,index)=>{
     const current=doc.blocks[index];
     for(const key of textFields){
      if(current[key]===block[key])continue;
      if(Object.hasOwn(block,key))current[key]=block[key];
      else delete current[key];
      const node=textControl(block.id,key);
      if(node)node.value=block[key]??'';
     }
     return current;
    });
   }
   doc=next;
   if(!canReuse){
    render();
    if(!cursor&&focusedCard){
     const card=container.querySelector(`[data-block-id="${focusedCard.dataset.blockId}"]`);
     const label=focused.getAttribute('aria-label');
     if(card&&label){
      const replacement=Array.from(card.querySelectorAll('button,input,textarea,select')).find(node=>node.tagName===focused.tagName&&node.getAttribute('aria-label')===label);
      replacement?.focus({preventScroll:true});
     }
    }
   }
   if(brandChanged)fillBrand();
   if(cursor){
    const control=textControl(cursor.block,cursor.field);
    if(control){
     if(control!==active)control.focus({preventScroll:true});
     if(control!==active||previousValue!==control.value){
      control.setSelectionRange(mapOffset(previousValue,control.value,selection[0]),mapOffset(previousValue,control.value,selection[1]),selection[2]);
     }
    }
   }
   payload.value=JSON.stringify(doc);
  }
  function drawCursors(){
   container.querySelectorAll('[data-draft-caret]').forEach(node=>node.remove());
   for(const {name,cursor} of peers){
    if(!cursor||cursor.version!==version)continue;
    const field=textControl(cursor.block,cursor.field);
    const original=base.blocks.find(block=>block.id===cursor.block)?.[cursor.field];
    if(!field||typeof original!=='string'||cursor.offset>original.length)continue;
    const offset=mapOffset(original,field.value,cursor.offset),label=field.parentElement;
    const rect=field.getBoundingClientRect(),parent=label.getBoundingClientRect(),style=getComputedStyle(field);
    if(!rect.width||!rect.height)continue;
    const mirror=element('div',{class:'draft-caret-mirror','data-draft-caret':'','aria-hidden':'true'});
    for(const prop of ['font','letterSpacing','wordSpacing','lineHeight','textTransform','textIndent','padding','borderWidth','direction','textAlign'])mirror.style[prop]=style[prop];
    Object.assign(mirror.style,{width:field.clientWidth+'px',left:(rect.left-parent.left+field.clientLeft)+'px',top:(rect.top-parent.top+field.clientTop)+'px'});
    mirror.style.whiteSpace=field.tagName==='TEXTAREA'?'pre-wrap':'pre';
    const marker=element('span',{},'\u200b');
    mirror.append(document.createTextNode(field.value.slice(0,offset)),marker,document.createTextNode(field.value.slice(offset)||' '));
    label.append(mirror);
    const point=marker.getBoundingClientRect();
    const x=point.left-field.scrollLeft,y=point.top-field.scrollTop;
    mirror.remove();
    if(x<rect.left||x>rect.right||y<rect.top||y>=rect.bottom)continue;
    const caret=element('span',{class:'draft-caret','data-draft-caret':'','aria-hidden':'true'});
    caret.style.left=Math.min(x-parent.left,rect.right-parent.left-2)+'px';
    caret.style.top=(y-parent.top)+'px';
    caret.append(element('span',{},name));label.append(caret);
   }
  }
  function showPresence(next){
   peers=next;
   const people=peers.map(peer=>peer.name).join(', ');
   const message=people?'Editing with '+people:'Live draft · Only you here';
   if(presence.textContent!==message)presence.textContent=message;
   drawCursors();
  }
  function resolveConflict(key,keepMine){
   const conflict=conflicts.get(key);
   if(keepMine){
    checkpoint();
    if(conflict.kind==='delete')doc.blocks=doc.blocks.filter(block=>block.id!==conflict.block.id);
    else if(conflict.kind==='order'||conflict.kind==='restore'){
     const blocks=new Map(doc.blocks.map(block=>[block.id,block]));
     const order=[...doc.blocks.map(block=>block.id)];
     let preferred=conflict.order;
     if(conflict.kind==='restore'){
      const block={...conflict.block};
      if(blocks.has(block.id)){
       block.id=crypto.randomUUID();
       preferred=preferred.flatMap(id=>id===conflict.block.id?[id,block.id]:[id]);
      }
      blocks.set(block.id,block);
     }
     const ids=conflict.kind==='restore'?withMissingBlocks(order,preferred,blocks):withMissingBlocks(preferred,order,blocks);
     doc.blocks=ids.map(id=>blocks.get(id));
    }else{
     const target=conflict.block?doc.blocks.find(block=>block.id===conflict.block.id):doc;
     if(target)for(const [field,value] of Object.entries(conflict.fields)){
      if(value===undefined)delete target[field];
      else target[field]=value;
     }
    }
    render();fillBrand();schedule();
   }
   conflicts.delete(key);showConflicts();
  }
  function showConflicts(){
   conflictPanel.replaceChildren();
   for(const [key,conflict] of conflicts){
    const title=conflict.block?conflict.block.title||names[conflict.block.type]:'the document';
    const alreadyRestored=conflict.kind==='restore'&&doc.blocks.some(block=>block.id===conflict.block.id);
    const [message,action]={
     restore:alreadyRestored?['“'+title+'” is back in the draft. You can restore your edits as a separate copy.','Restore as copy']:['A teammate deleted “'+title+'” while you were editing it. Restore the block to keep your copy.','Restore block'],
     delete:['A teammate edited “'+title+'” when you deleted it. The edited block is still here.','Delete edited block'],
     field:['You and a teammate changed the same setting for '+title+'. Their change is shown.','Use my change'],
     order:['You and a teammate changed the block order. Their order is shown.','Use my order']
    }[conflict.kind];
    const row=element('div',{class:'draft-conflict'});
    const apply=element('button',{type:'button',class:'secondary'},action);
    const dismiss=element('button',{type:'button',class:'secondary'},conflict.kind==='restore'&&!alreadyRestored?'Keep deleted':'Keep teammate’s change');
    apply.addEventListener('click',()=>resolveConflict(key,true));
    dismiss.addEventListener('click',()=>resolveConflict(key,false));
    row.append(element('p',{role:'alert'},message),apply,dismiss);conflictPanel.append(row);
   }
  }
  function acceptRemote(result){
   const active=activeText(),focusedBlock=active&&selectionIn(active).block;
   const merged=mergeDraft(base,doc,result.document,focusedBlock);
   // Other proposal controls continue to require the exact revision they show.
   remoteRevision||=form.elements.version.value!==String(result.version);
   if(!same(base,result.document)){
    history=history.map(entry=>JSON.stringify(mergeDraft(base,JSON.parse(entry),result.document).document));
   }
   base=result.document;version=result.version;
   const optionChoices=values=>values.map(option=>[option.id,option.label,option.tables?.map(table=>table.name),option.optionalItems?.map(item=>[item.id,item.label])]);
   const settingsChanged=!same(optionChoices(options),optionChoices(result.options))||!same(media,result.media)||!same(blockLocks,result.lockedSections)||!same(recipientSlots,result.recipientSlots);
   options=result.options;media=result.media;blockLocks=result.lockedSections;recipientSlots=result.recipientSlots;
   form.elements.version.value=String(version);form.dataset.revision=String(result.revision);
   for(const [key,conflict] of merged.conflicts)conflicts.set(key,conflict);
   if(!same(doc,merged.document)||settingsChanged)replaceDocument(merged.document,settingsChanged);
   if(conflicts.size)showConflicts();
   schedule(false);
  }
  async function exchange(){
   const active=activeText(),cursor=active?selectionIn(active):null;
   const original=cursor&&base.blocks.find(block=>block.id===cursor.block)?.[cursor.field];
   const position=typeof original==='string'?{...cursor,offset:mapOffset(active.value,original,cursor.offset)}:null;
   const heartbeat=JSON.stringify([version,position]),now=Date.now(),input={id,version};
   if(heartbeat!==lastPresence||now-lastHeartbeat>=3000)input.cursor=position;
   const response=await fetch('/api/platter/draft-sync',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(input),signal:AbortSignal.timeout(5000)});
   const result=await response.json();
   if(!response.ok){
    const reason=new Error(result.error??'Live draft connection interrupted.');
    reason.status=response.status;
    throw reason;
   }
   lastPresence=heartbeat;if(Object.hasOwn(input,'cursor'))lastHeartbeat=now;
   return result;
  }
  function stopSync(reason){
   if(closed)return;
   closed=true;halted=true;showPresence([]);
   presence.textContent=reason.message;
   form.dataset.saveState='error';
   status.textContent='Live editing ended. Reload to review the latest proposal.';
   for(const control of form.querySelectorAll('input:not([type=hidden]),textarea,select,button')){
    if(control.tagName==='TEXTAREA'||control.type==='text')control.readOnly=true;
    else control.disabled=true;
    if(control.draggable)control.draggable=false;
   }
   if(dirty())showError('Your unsaved edits remain in this tab. Copy them before leaving.');
  }
  async function poll(){
   if(closed)return;
   if(!pending&&!polling&&!composing&&!dragged&&!document.hidden){
    polling=true;
    try{
     const result=await exchange();
     if(!pending&&!composing&&!dragged&&!closed&&result.version>=version){
      if(result.document&&result.version>version)acceptRemote(result);
      showPresence(result.presence);
     }
    }catch(reason){
     if([401,403,404,409].includes(reason.status))stopSync(reason);
     else presence.textContent='Reconnecting to live draft…';
    }finally{polling=false;}
   }
   if(!closed)setTimeout(poll,240);
  }
  if(live){
   form.addEventListener('compositionstart',()=>{composing=true;});
   form.addEventListener('compositionend',()=>{composing=false;schedule();});
   container.addEventListener('scroll',drawCursors,true);
   poll();
  }
  async function save(){
   clearTimeout(timer);timer=undefined;
   if(pending)return savePromise;
   if(closed||composing)return;
   if(!dirty()){showSaved('Revision '+form.dataset.revision+' saved. No unsaved document changes.');return;}
   pending=true;form.dataset.saveState='saving';halted=false;showError('');status.textContent='Saving document changes…';
   savePromise=(async()=>{
    let writing;
    try{await window.platterWithSaveLock(id,async()=>{
     if(closed)return;
     const previous=live?version:form.elements.version.value;
     writing=structuredClone(doc);
     const response=await fetch('/api/platter/command',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:'proposal.document',input:{id,version:previous,document:writing,liveDraft:live}})});
     const result=await response.json();
     if(closed)return;
     if(response.status===409&&live){
      const remote=await exchange();
      if(remote.document&&remote.version>version){
       acceptRemote(remote);showPresence(remote.presence);
       return;
      }
     }
     if(!response.ok)throw Object.assign(new Error(result.error??'Could not save the document.'),{status:response.status});
     window.platterRevisionSaved?.(id,previous,result);form.elements.version.value=String(result.version);form.dataset.revision=String(result.revision);
     if(live){
      base=result.document;version=result.version;
      // The response canonicalizes the submitted document. Keep any edits typed
      // while it was in flight and let the next save canonicalize those too.
      if(same(doc,writing)&&!same(doc,base))replaceDocument(base);
     }else saved=JSON.stringify(writing);
     if(!dirty()){
      payload.value=JSON.stringify(doc);
      showSaved('Saved revision '+result.revision+'.',true);
     }else{
      form.dataset.saveState='unsaved';
      status.textContent='Saving latest document changes…';
     }
     form.dispatchEvent(new Event('platter:document-saved'));
    });}catch(reason){
     if(closed)return;
     if(live&&[401,404].includes(reason.status)){stopSync(reason);return;}
     if(live&&writing&&dirty()&&!same(doc,writing))return;
     halted=true;form.dataset.saveState='error';
     showError(reason.message+(live?' Correct the fields or choose Save document to try again.':' Your edits remain here. Reload only after copying any changes you need to keep.'));
     status.textContent='Document not saved. Automatic saving paused.';
    }finally{pending=false;if(dirty()&&!halted&&!timer)timer=setTimeout(save,saveDelay);}
   })();return savePromise;
  }
  form.addEventListener('submit',event=>{event.preventDefault();save();});
  window.addEventListener('beforeunload',event=>{if(dirty()||pending||conflicts.size){event.preventDefault();event.returnValue='';}});
 }
})();
