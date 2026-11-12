-- 답변 숫자 대조(읽기 전용 SELECT)
with r as (select row->>'agency_id' a, row->>'period_ym' p, (row->>'rebate_amount_krw')::bigint amt, row->>'approval_status' s, row->>'approver' ap from src_rebates)
select 'D-001 2026-06 (반려 제외)' k, sum(amt)::text v from r where a='D-001' and p='2026-06' and s<>'반려'
union all select 'D-001 2026-05 (반려 제외)', sum(amt)::text from r where a='D-001' and p='2026-05' and s<>'반려'
union all select 'G-011 2026-06', sum(amt)::text from r where a in ('D-011','D-024','D-037') and p='2026-06' and s<>'반려'
union all select 'G-011 2026-05', sum(amt)::text from r where a in ('D-011','D-024','D-037') and p='2026-05' and s<>'반려'
union all select 'D-037 2026-06', sum(amt)::text from r where a='D-037' and p='2026-06'
union all select 'D-037 2026-05 금액/상태/승인자', string_agg(amt||'/'||s||'/'||coalesce(ap,''),',') from r where a='D-037' and p='2026-05'
union all select '2026-06 미승인(지급 대기) 건수', count(*)::text from r where p='2026-06' and s not in ('승인','반려')
union all select '2026-06 미승인 합계', sum(amt)::text from r where p='2026-06' and s not in ('승인','반려')
union all select '2026-06 상태 분포', string_agg(distinct s,',') from r where p='2026-06'
union all select 'D-005 장려금 대상 여부', (select row->>'rebate_eligible' from src_agencies where row->>'agency_id'='D-005')
union all select 'D-005 장려금 행 수(전체/6월)', (select count(*)||'/'||count(*) filter (where p='2026-06') from r where a='D-005')
union all select '장려금 대상 아님 거래처', (select string_agg(row->>'agency_id',',') from src_agencies where row->>'rebate_eligible'<>'True')
union all select 'D-024 입금 DP-00013/14', (select string_agg(row->>'deposit_id'||' '||(row->>'deposit_date')||' '||(row->>'amount_krw')||' '||(row->>'bank_account_no'),' | ') from src_deposits where row->>'deposit_id' in ('DP-00013','DP-00014'))
union all select '그룹 내 6월 200만 초과 단위 수', (select count(*)::text from (select a, sum(amt) t from r where p='2026-06' and s<>'반려' and a not in ('D-011','D-024','D-037') group by a having sum(amt)>2000000) z);
