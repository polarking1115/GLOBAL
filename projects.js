(() => {
  'use strict';
  const el=id=>document.getElementById(id);
  const vault='moa.managedProjects.v1';
  const amount=n=>Number(n || 0).toLocaleString('ko-KR')+'원';
  const uuid=/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i, token=/^[\w-]{43}$/;
  let records=[], active=null, detail=null, editing=null, deleting=null, revision=0;
  const valid=r=>r && uuid.test(r.projectId) && token.test(r.adminToken) && token.test(r.inviteToken);
  function readDirectory() {
    try {
      const stored=JSON.parse(localStorage.getItem(vault)||'[]');
      if (Array.isArray(stored)) return stored.filter(valid);
    } catch {}
    return records;
  }
  records=readDirectory();
  function say(message,error=false) {
    el('status').classList.toggle('error',error); el('status').textContent=message;
  }
  function storeDirectory(next) {
    records=next;
    try {localStorage.setItem(vault,JSON.stringify(records));} catch { say('이 브라우저에서 링크를 저장할 수 없습니다. 내 관리 링크를 따로 보관하세요.',true); }
  }
  function remember(rec,{activityName,country}) {
    const {projectId,adminToken,inviteToken}=rec;
    const current=readDirectory(), old=current.find(r=>r.projectId===projectId);
    if (old?.adminToken===adminToken && old.inviteToken===inviteToken && old.activityName===activityName && old.country===country) {records=current;return;}
    storeDirectory([{projectId,adminToken,inviteToken,activityName,country},...current.filter(r=>r.projectId!==projectId)]);
  }
  function forget(rec) {
    storeDirectory(readDirectory().filter(r=>r.projectId!==rec.projectId || r.adminToken!==rec.adminToken));
  }
  async function api(record,path='',method='GET',body) {
    const r=await fetch('/api/projects'+(record?'/'+record.projectId:'')+path,{
      method,cache:'no-store',headers:{...(record?{Authorization:'Bearer '+record.adminToken}:{}),...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined
    });
    const json=await r.json().catch(()=>({}));
    if(!r.ok)throw Object.assign(Error(json.error || '서버에 연결하지 못했습니다. 다시 시도해 주세요.'),{status:r.status});
    return json;
  }
  const report=e=>say(e?.message || '요청을 처리하지 못했습니다.',true);
  function setRowText(button,title,subtitle) {
    button.querySelector('strong').textContent=title;
    const sub=button.querySelector('small');
    sub.textContent=subtitle;
    sub.hidden=!subtitle;
  }
  function row(container,title,action,subtitle='',reviewed) {
    const button=el('directoryRow').content.firstElementChild.cloneNode(true);
    setRowText(button,title,subtitle);
    if(typeof reviewed==='boolean') {
      const state=button.querySelector('.row-state');
      state.hidden=false;state.textContent=reviewed?'검토 완료':'검토 대기';
      state.classList.toggle('reviewed',reviewed);
      button.querySelector('use').setAttribute('href','#i-receipt');
    }
    button.onclick=()=>Promise.resolve(action()).catch(report); container.append(button);
    return button;
  }
  function panels(...shown) {
    for(const id of ['directory','createPanel','projectPanel','submissionsPanel','reviewPanel']) el(id).hidden=!shown.includes(id);
    el('manualCopy').hidden=true;
  }
  function directory() {
    revision++; active=editing=deleting=null; clearReview(); panels('directory'); say('');
    if(el('deleteDialog').open) el('deleteDialog').close();
    el('manualCopy').firstElementChild.value='';el('submissionList').replaceChildren();
    history.replaceState(null,'','projects.html');
    const list=el('projectList');list.replaceChildren();
    el('projectCount').textContent=records.length+'개';
    el('directoryHint').textContent=records.length?'이 브라우저에 저장된 사업입니다.':'';
    el('directoryEmpty').hidden=records.length>0;
    const items=records.map(rec=>({
      rec, button:row(list,rec.activityName||'사업 열기',()=>openProject(rec),countryLine(rec))
    }));
    refreshDirectoryCountries(items,revision);
  }
  const countryLine=project=>project.country ? '활동 국가 · '+project.country : '';
  async function refreshDirectoryCountries(items,view) {
    const updates=new Map();
    for(const {rec,button} of items) {
      if(revision!==view)return;
      let project;
      try {({project}=await api(rec));} catch {continue;}
      if(revision!==view)return;
      if(project?.id!==rec.projectId || typeof project.country!=='string')continue;
      setRowText(button,project.activityName,countryLine(project));
      if(rec.country!==project.country || rec.activityName!==project.activityName)
        updates.set(rec.projectId,{rec,project});
    }
    if(!updates.size || view!==revision)return;
    const current=readDirectory();
    const next=current.map(record=>{
      const change=updates.get(record.projectId);
      if(!change || record.adminToken!==change.rec.adminToken ||
        record.activityName!==change.rec.activityName || record.country!==change.rec.country)return record;
      return {...record,activityName:change.project.activityName,country:change.project.country};
    });
    if(next.some((record,i)=>record!==current[i]))storeDirectory(next);
  }
  function lostAccess(rec,error) {
    if(error.status!==403 && error.status!==404) return false;
    if(active===rec) {
      forget(rec);directory();say('이 사업은 삭제되었거나 관리 링크가 만료되었습니다.',true);
    }
    return true;
  }
  function shareUrl(manager) {
    const url=new URL(manager?'projects.html':'./',location.href);url.searchParams.set('project',active.projectId);
    const hash=new URLSearchParams({invite:active.inviteToken});
    if(manager) hash.set('admin',active.adminToken);
    url.hash=hash;return url.href;
  }
  async function copy(manager) {
    const url=shareUrl(manager);
    el('manualCopy').hidden=true;el('manualCopy').firstElementChild.value='';
    try {await navigator.clipboard.writeText(url);say(manager?'내 관리 링크를 복사했습니다.':'참여자에게 보낼 제출 링크를 복사했습니다.');}
    catch {const box=el('manualCopy');box.hidden=false;box.firstElementChild.value=url;box.firstElementChild.select();}
  }
  function clearReview() {
    detail=null;el('reviewPanel').hidden=true;el('reviewRows').replaceChildren();el('reviewMeta').replaceChildren();el('signaturePreview').removeAttribute('src');
  }
  async function openProject(rec) {
    const action=++revision;active=rec;clearReview();panels('directory');say('사업을 불러오는 중입니다.');
    let project,submissions;
    try {
      const [metadata,inbox]=await Promise.all([api(rec),api(rec,'/submissions')]);
      project=metadata.project;submissions=inbox.submissions;
    }
    catch(error) {
      if(action!==revision || lostAccess(rec,error))return;
      directory();report(error);return;
    }
    if(action!==revision)return;
    await displayProject(rec,project,submissions);
  }
  async function displayProject(rec,project,submissions) {
    editing=null;
    remember(rec,project);active={...rec,...project};
    history.replaceState(null,'','projects.html?project='+rec.projectId);
    panels('projectPanel','submissionsPanel');el('projectTitle').textContent=project.activityName;
    el('details').textContent=[project.country,project.supportAmount!==''?'지원금 '+amount(project.supportAmount):''].filter(Boolean).join(' · ');
    el('submissionList').replaceChildren();el('count').textContent='';el('empty').textContent='';
    say('');if(submissions)renderSubmissions(submissions);else await refresh();
  }
  async function refresh() {
    const rec=active, action=++revision;
    let submissions;
    try {({submissions}=await api(rec,'/submissions'));}
    catch(error){if(action!==revision || lostAccess(rec,error))return;throw error;}
    if(action!==revision || rec!==active)return;
    renderSubmissions(submissions);
  }
  function renderSubmissions(submissions) {
    el('count').textContent=submissions.length+'건';el('empty').textContent=submissions.length?'':'아직 제출된 정산서가 없습니다.';
    const list=el('submissionList');list.replaceChildren();
    for(const s of submissions) row(list,s.author+' · '+amount(s.total),()=>showSubmission(s.id),
      ['영수증 '+s.count+'건',new Date(s.submittedAt).toLocaleString('ko-KR')].join(' · '),s.reviewed);
  }
  async function showSubmission(id) {
    const rec=active, action=++revision;clearReview();say('정산서를 불러오는 중입니다.');
    const s=await api(rec,'/submissions/'+id);
    if(action!==revision || rec!==active)return;
    say('');detail=s;const facts=el('reviewMeta');
    for(const [k,v] of Object.entries({'정산자':s.meta.author,'총 사용금액':amount(s.entries.reduce((n,e)=>n+Number(e.amount),0)),'예금주':s.meta.accountHolder,'지급 계좌':[s.meta.bankName,s.meta.accountNumber].join(' ')})){
      const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=k;dd.textContent=v;facts.append(dt,dd);
    }
    el('reviewTitle').textContent=s.meta.author+' 정산서';
    for(const [i,r] of s.entries.entries()){
      const d=document.createElement('details'), summary=document.createElement('summary'), img=document.createElement('img');
      summary.textContent=[r.date,r.category,r.description,amount(r.amount)].join(' · ');img.alt='증빙 영수증 '+(i+1);img.loading='lazy';img.src=r.imageDataUrl;
      d.append(summary);if(r.note){const p=document.createElement('p');p.textContent=r.note;d.append(p);}d.append(img);el('reviewRows').append(d);
    }
    el('signaturePreview').src=s.signature;el('review').textContent=s.reviewed?'검토 대기로 변경':'검토 완료로 표시';
    el('reviewPanel').hidden=false;el('reviewTitle').focus();
  }
  async function exportFile(pdf) {
    const s=detail;if(!s)return;
    const doc=SettlementExport.buildHwpx({...s.meta,receipts:s.entries,signatureDataUrl:s.signature});
    const blob=pdf?await SettlementPDF.buildPdf(doc):doc;
    if(detail!==s)return;
    const link=document.createElement('a'),url=URL.createObjectURL(blob);
    const name=[s.meta.activityName,s.meta.author].join('_').replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,100);
    link.href=url;link.download='활동지원비 정산서_'+name+(pdf?'.pdf':'.hwpx');document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
  }
  function bind(id,fn) {
    const b=el(id);b.onclick=async()=>{b.disabled=true;try{await fn();}catch(e){report(e);}finally{b.disabled=false;}};
  }
  const basicFields=['activityName','country','supportAmount'];
  function projectForm(rec=null) {
    revision++;editing=rec;clearReview();panels('createPanel');say('');
    const form=el('createForm');form.reset();
    if(rec) for (const key of basicFields) form.elements[key].value=rec[key]??'';
    el('formTitle').textContent=rec?'사업 정보 수정':'새 사업';
    el('saveProject').textContent=rec?'변경 저장':'사업 생성';
    form.elements.activityName.focus();
  }
  bind('newProject',()=>projectForm());bind('editProject',()=>projectForm(active));
  bind('cancelCreate',()=>editing?openProject(editing):directory());
  bind('backList',directory);bind('refresh',refresh);
  bind('inviteCopy',()=>copy(false));bind('adminCopy',()=>copy(true));
  bind('closeReview',()=>{revision++;clearReview();});bind('pdf',()=>exportFile(true));bind('hwpx',()=>exportFile(false));
  bind('review',async()=>{
    const s=detail,rec=active;if(!s)return;const reviewed=!s.reviewed;
    await api(rec,'/submissions/'+s.id,'PATCH',{reviewed});if(detail!==s || active!==rec)return;
    s.reviewed=reviewed;el('review').textContent=reviewed?'검토 대기로 변경':'검토 완료로 표시';await refresh();say('검토 상태를 저장했습니다.');
  });
  const dialog=el('deleteDialog'), confirmDelete=el('confirmDelete'), cancelDelete=el('cancelDelete');
  async function loadDeleteCount(state,changed=false) {
    state.count=null;confirmDelete.disabled=true;confirmDelete.textContent='사업 삭제';
    el('deleteSummary').textContent=state.rec.activityName+' · 제출 건수를 확인하고 있습니다.';
    el('deleteNotice').textContent=changed?'확인하는 동안 새 정산서가 접수됐습니다. 변경된 건수를 다시 확인하세요.':'';
    try {
      const {submissions}=await api(state.rec,'/submissions');
      if(deleting!==state)return;
      state.count=submissions.length;
      el('deleteSummary').textContent=state.rec.activityName+' · 제출된 정산서 '+state.count+'건';
    } catch(error) {
      if(deleting!==state || lostAccess(state.rec,error))return;
      el('deleteSummary').textContent=state.rec.activityName;
      el('deleteNotice').textContent='제출 건수를 확인하지 못했습니다. 다시 시도해 주세요.';
      confirmDelete.textContent='건수 다시 확인';
    } finally { if(deleting===state)confirmDelete.disabled=false; }
  }
  el('deleteProject').onclick=async()=>{
    if(deleting || !active)return;
    const state={rec:active,count:null,sending:false};deleting=state;
    cancelDelete.disabled=false;
    dialog.showModal();cancelDelete.focus();
    await loadDeleteCount(state);
  };
  function cancelDeletion() {
    if(deleting?.sending)return;
    deleting=null;dialog.close();el('deleteProject').focus();
  }
  cancelDelete.onclick=cancelDeletion;
  dialog.oncancel=e=>{e.preventDefault();cancelDeletion();};
  confirmDelete.onclick=async()=>{
    const state=deleting;
    if(!state || state.sending || confirmDelete.disabled)return;
    if(state.count===null){await loadDeleteCount(state);return;}
    state.sending=true;confirmDelete.disabled=cancelDelete.disabled=true;
    el('deleteNotice').textContent='사업을 삭제하고 있습니다.';
    try {
      const result=await api(state.rec,'','DELETE',{submissionCount:state.count});
      if(result.deleted!==true || result.id!==state.rec.projectId)throw Error('삭제 결과를 확인할 수 없습니다.');
      forget(state.rec);
      if(deleting!==state)return;
      directory();say(state.rec.activityName+' 사업을 삭제했습니다.');el('newProject').focus();
    } catch(error) {
      if(deleting!==state || lostAccess(state.rec,error))return;
      if(error.status===409) {
        state.sending=false;cancelDelete.disabled=false;cancelDelete.focus();
        await loadDeleteCount(state,true);
      } else {
        el('deleteNotice').textContent=error.message || '삭제 결과를 확인할 수 없습니다. 다시 시도해 주세요.';
      }
    } finally {
      if(deleting===state){state.sending=false;confirmDelete.disabled=cancelDelete.disabled=false;}
    }
  };
  el('createForm').onsubmit=async e=>{
    e.preventDefault();const form=e.currentTarget, submit=form.querySelector('[type=submit]');
    if(submit.disabled)return; submit.disabled=el('cancelCreate').disabled=true;
    const rec=editing;
    try{
      const payload=Object.fromEntries(new FormData(form));
      if(rec){
        payload.previous=Object.fromEntries(basicFields.map(key=>[key,rec[key]]));
        const {project}=await api(rec,'','PATCH',payload);if(editing!==rec)return;
        await displayProject(rec,project);if(active?.projectId===rec.projectId)say('사업 정보를 수정했습니다.');return;
      }
      const record=await api(null,'','POST',payload);if(!valid(record))throw Error('사업 관리 정보를 받을 수 없습니다.');
      remember(record,payload);form.reset();await openProject(record);if(active?.projectId===record.projectId)say('사업을 만들었습니다. 참여자 제출 링크를 공유하세요.');
    }catch(error){
      if(rec && (editing!==rec || lostAccess(rec,error)))return;
      if(rec && error.status===409){
        try{
          const {project}=await api(rec);if(editing!==rec)return;
          active={...rec,...project};remember(active,project);projectForm(active);
          say('다른 곳에서 사업 정보가 변경되었습니다. 최신 정보를 확인하고 다시 수정해 주세요.',true);
        }catch(reloadError){if(!lostAccess(rec,reloadError))report(reloadError);}
      }else report(error);
    }finally{submit.disabled=el('cancelCreate').disabled=false;}
  };
  window.addEventListener('storage',event=>{
    if(event.key!==vault && event.key!==null)return;
    const previous=records;records=readDirectory();
    if(active && previous.some(r=>r.projectId===active.projectId) && !records.some(r=>r.projectId===active.projectId)){
      directory();say('다른 탭에서 이 사업의 관리 링크가 제거되었습니다.');
    } else if(!active && !el('directory').hidden)directory();
  });
  const initial=new URL(location.href), projectId=initial.searchParams.get('project'), hash=new URLSearchParams(initial.hash.slice(1));
  const linked={projectId,adminToken:hash.get('admin'),inviteToken:hash.get('invite')};
  if(initial.hash)history.replaceState(null,'',initial.pathname+initial.search);
  const selected=valid(linked)?linked:records.find(r=>r.projectId===projectId);
  if(selected)openProject(selected).catch(report);
  else {directory();if(projectId)say('이 사업을 열려면 담당자 전용 관리 링크를 사용하세요.',true);}
})();
