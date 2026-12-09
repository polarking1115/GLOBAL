(() => {
  'use strict';
  const el=id=>document.getElementById(id);
  const vault='moa.managedProjects.v1';
  const amount=n=>Number(n || 0).toLocaleString('ko-KR')+'원';
  const uuid=/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i, token=/^[\w-]{43}$/;
  let records=[], active=null, detail=null, revision=0;
  try { records=JSON.parse(localStorage.getItem(vault)||'[]'); } catch {}
  if (!Array.isArray(records)) records=[];
  const valid=r=>r && uuid.test(r.projectId) && token.test(r.adminToken) && token.test(r.inviteToken);
  records=records.filter(valid);
  function say(message,error=false) {
    el('status').classList.toggle('error',error); el('status').textContent=message;
  }
  function remember(item) {
    records=[item,...records.filter(p=>p.projectId!==item.projectId)];
    try {localStorage.setItem(vault,JSON.stringify(records));} catch { say('이 브라우저에서 링크를 저장할 수 없습니다. 내 관리 링크를 따로 보관하세요.',true); }
  }
  async function api(record,path='',method='GET',body) {
    const r=await fetch('/api/projects'+(record?'/'+record.projectId:'')+path,{
      method,cache:'no-store',headers:{...(record?{Authorization:'Bearer '+record.adminToken}:{}),...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined
    });
    const json=await r.json().catch(()=>({}));
    if(!r.ok)throw Error(json.error || '서버에 연결하지 못했습니다. 다시 시도해 주세요.');
    return json;
  }
  const report=e=>say(e?.message || '요청을 처리하지 못했습니다.',true);
  function row(container,title,subtitle,action) {
    const button=document.createElement('button'), name=document.createElement('strong'), sub=document.createElement('small');
    button.type='button'; name.textContent=title; sub.textContent=subtitle; button.append(name,sub);
    button.onclick=()=>Promise.resolve(action()).catch(report); container.append(button);
  }
  function panels(...shown) {
    for(const id of ['directory','createPanel','projectPanel','submissionsPanel','reviewPanel']) el(id).hidden=!shown.includes(id);
    el('manualCopy').hidden=true;
  }
  function directory() {
    revision++; active=detail=null; panels('directory'); say('');
    history.replaceState(null,'','projects.html');
    const list=el('projectList');list.replaceChildren();
    el('directoryHint').textContent=records.length?'이 브라우저에 저장된 사업입니다.':'사업을 만들면 참여자에게 보낼 제출 링크가 생깁니다.';
    for (const r of records) row(list,r.activityName||'사업 열기','제출된 정산서 확인',()=>openProject(r));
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
    const {project}=await api(rec);
    if(action!==revision)return;
    remember({...rec,activityName:project.activityName});active={...rec,activityName:project.activityName};
    history.replaceState(null,'','projects.html?project='+rec.projectId);
    panels('projectPanel','submissionsPanel');el('projectTitle').textContent=project.activityName;
    el('details').textContent=[project.country,project.supportAmount!==''?'지원금 '+amount(project.supportAmount):'',project.email].filter(Boolean).join(' · ');
    el('submissionList').replaceChildren();el('count').textContent='';el('empty').textContent='';
    say('');await refresh();
  }
  async function refresh() {
    const rec=active, action=++revision;
    const {submissions}=await api(rec,'/submissions');
    if(action!==revision || rec!==active)return;
    el('count').textContent=submissions.length+'건';el('empty').textContent=submissions.length?'':'아직 제출된 정산서가 없습니다.';
    const list=el('submissionList');list.replaceChildren();
    for(const s of submissions) row(list,s.author+' · '+amount(s.total),[s.reviewed?'검토 완료':'검토 대기','영수증 '+s.count+'건',new Date(s.submittedAt).toLocaleString('ko-KR')].join(' · '),()=>showSubmission(s.id));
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
    const link=document.createElement('a'),url=URL.createObjectURL(blob);
    const name=[s.meta.activityName,s.meta.author].join('_').replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,100);
    link.href=url;link.download='활동지원비 정산서_'+name+(pdf?'.pdf':'.hwpx');document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
  }
  function bind(id,fn) {
    const b=el(id);b.onclick=async()=>{b.disabled=true;try{await fn();}catch(e){report(e);}finally{b.disabled=false;}};
  }
  bind('newProject',()=>{panels('createPanel');say('');el('createForm').elements.activityName.focus();});
  bind('cancelCreate',directory);bind('backList',directory);bind('refresh',refresh);
  bind('inviteCopy',()=>copy(false));bind('adminCopy',()=>copy(true));
  bind('closeReview',()=>{revision++;clearReview();});bind('pdf',()=>exportFile(true));bind('hwpx',()=>exportFile(false));
  bind('review',async()=>{
    const s=detail,rec=active;if(!s)return;const reviewed=!s.reviewed;
    await api(rec,'/submissions/'+s.id,'PATCH',{reviewed});if(detail!==s || active!==rec)return;
    s.reviewed=reviewed;el('review').textContent=reviewed?'검토 대기로 변경':'검토 완료로 표시';await refresh();say('검토 상태를 저장했습니다.');
  });
  el('createForm').onsubmit=async e=>{
    e.preventDefault();const form=e.currentTarget, submit=form.querySelector('[type=submit]');
    if(submit.disabled)return; submit.disabled=true;
    try{
      const payload=Object.fromEntries(new FormData(form));
      const record=await api(null,'','POST',payload);if(!valid(record))throw Error('사업 관리 정보를 받을 수 없습니다.');
      remember({...record,activityName:payload.activityName});form.reset();await openProject(record);say('사업을 만들었습니다. 참여자 제출 링크를 공유하세요.');
    }catch(error){report(error);}finally{submit.disabled=false;}
  };
  const initial=new URL(location.href), projectId=initial.searchParams.get('project'), hash=new URLSearchParams(initial.hash.slice(1));
  const linked={projectId,adminToken:hash.get('admin'),inviteToken:hash.get('invite')};
  if(initial.hash)history.replaceState(null,'',initial.pathname+initial.search);
  const selected=valid(linked)?linked:records.find(r=>r.projectId===projectId);
  if(selected)openProject(selected).catch(report);
  else {directory();if(projectId)say('이 사업을 열려면 담당자 전용 관리 링크를 사용하세요.',true);}
})();
