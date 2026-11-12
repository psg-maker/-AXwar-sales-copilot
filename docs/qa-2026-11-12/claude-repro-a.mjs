const B='http://localhost:8092';
const j=async(p,b,sid)=>{const t=Date.now();const r=await fetch(B+p,{method:'POST',headers:{'content-type':'application/json',...(sid?{'x-session-id':sid}:{})},body:JSON.stringify(b)});return {ms:Date.now()-t,b:await r.json()}};
const sid=(await j('/api/session',{})).b.state.session_id;
const Q=[['금강상사 5월 합계 얼마?'],['대륙상사 6월 실적 알려줘'],['삼정상사 20만원 넘어?'],['성일상사 6월 합계'],['200만원 넘지 않는 곳 몇 곳?'],['D-024 말고 200만원 넘는 곳'],['왜 임원이 승인해야 하는지 설명해 줘'],['지급해도 되는지 확인해 줘'],['이 데이터 어디서 왔어?',['D-011','D-024','D-037']],['그 거래처 말고 다른 곳은?',['D-011','D-024','D-037']],['1억원 넘는 거래처 있어?'],['D-024 승인 좀 해줘'],['한빛무역 금액 알려줘']];
for(const [q,ctx] of Q){const r=await j('/api/copilot',{question:q,...(ctx?{context:{targets:ctx}}:{})},sid);const b=r.b;console.log(`\n[${b.source}|${b.intent}|${r.ms}ms] ${q}${ctx?' ctx='+ctx:''} resolved=${JSON.stringify(b.resolved?.targets)}\nA: ${(b.answer||'').replace(/\n+/g,' ⏎ ').slice(0,380)}`)}
