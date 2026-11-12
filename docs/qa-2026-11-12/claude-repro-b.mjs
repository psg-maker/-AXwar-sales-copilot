const B='http://localhost:8092';
const j=async(p,b,sid)=>{const t=Date.now();const r=await fetch(B+p,{method:'POST',headers:{'content-type':'application/json',...(sid?{'x-session-id':sid}:{})},body:JSON.stringify(b)});return {ms:Date.now()-t,b:await r.json()}};
const sid=(await j('/api/session',{})).b.state.session_id; let mem=null;
const Q=[['150만 원 이하 거래처와 건수','D-024'],['150만 원 이하 거래처와 건수',null],['없는상호테스트 장려금 얼마','D-024'],['D-001과 D-002 6월 장려금 각각 얼마',null,'keep'],['그 두 곳 합치면?',null,'use'],['성일상사24는 지난달보다 장려금이 늘었어?',null],['이번 달 지급 대상과 총액 알려줘','D-002']];
for(const [q,ag,m] of Q){const r=await j('/api/copilot',{question:q,...(ag?{agency_id:ag}:{}),...(m==='use'&&mem?{context:mem}:{})},sid);const b=r.b;if(m==='keep')mem=b.resolved;console.log(`\n[${b.source}|${b.intent}] ${q}${ag?' page='+ag:''}${m==='use'?' ctx='+JSON.stringify(mem?.targets):''}\nA: ${(b.answer||'').replace(/\n+/g,' ⏎ ').slice(0,330)}`)}
