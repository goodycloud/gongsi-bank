/* 오늘 할 일 — 1회독 계획을 앱 안에서 날마다 다시 나눈다.
   data/plan.json은 강의 큐다: 행정법·행정학은 강의와 (토픽·단원이 끝나는 강의 뒤에) 기출 묶음, 논리는 월·수·금 1강.
   - 체크한 것은 큐에서 빠지고, 못 한 것은 남은 날에 다시 나뉜다(강의 순서는 그대로, 날마다 시간에 비례하게).
   - 오늘 체크한 것은 오늘 계산에서 아직 남은 것으로 본다. 그래야 체크할 때마다 오늘 목록이 흔들리지 않고,
     다른 기기에서 열어도 같은 목록이 나온다.
   - 날마다 공부 시간을 바꿀 수 있다(0이면 쉬는 날). 평일만으로 모자라면 예비일(토)·여유일을 앞에서부터 쓰고,
     그래도 모자라면 끝 날짜 뒤로 평일을 늘린다.
   기록: PLAN.done {id: {on, t}}, PLAN.hrs {날짜: {h, t}} (h가 null이면 기본값). 동기화 'pd'·'ph', 마지막에 바꾼 쪽이 이긴다. */
'use strict';

let PQ = null;
async function loadPlan() {
  if (PQ) return PQ;
  const r = await fetch('data/plan.json');
  if (!r.ok) throw new Error('계획을 불러오지 못했어요 (' + r.status + ')');
  const d = await r.json();
  d.byId = new Map([...d.law, ...d.adm, ...d.lg].map(x => [x.id, x]));
  return (PQ = d);
}

/* ── 날짜 ── */
const p2 = n => String(n).padStart(2, '0');
const pdk = d => d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate());
const pdate = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const padd = (s, n) => { const d = pdate(s); d.setDate(d.getDate() + n); return pdk(d); };
const WDN = '일월화수목금토';
const pmd = s => { const d = pdate(s); return `${d.getMonth() + 1}.${d.getDate()}`; };
const pmdw = s => `${pmd(s)} (${WDN[pdate(s).getDay()]})`;
const planToday = () => window.PLAN_TODAY || dateKey();          // 테스트용으로 바꿀 수 있다
const spareName = dk => pdate(dk).getDay() === 6 ? '예비일' : '여유일';
const hm = m => { m = Math.round(m); const h = Math.floor(m / 60), r = m % 60; return h ? (r ? `${h}시간 ${r}분` : `${h}시간`) : `${r}분`; };

/* ── 기록 ── */
const pdone = id => PLAN.done[id] && PLAN.done[id].on ? PLAN.done[id].t : 0;
function setDone(id, on) {
  const t = Date.now();
  PLAN.done[id] = { on, t }; store.set('plan', PLAN);
  emit({ k: 'pd', d: { id, on }, t });
}
function setHours(dk, h) {
  const t = Date.now();
  PLAN.hrs[dk] = { h, t }; store.set('plan', PLAN);
  emit({ k: 'ph', d: { dk, h }, t });
}
// 그날 정해 둔 시간: 직접 바꾼 값 → plan.json의 미리 정한 값 → 없음(null)
function setHoursOf(dk) {
  const o = PLAN.hrs[dk];
  if (o) return o.h;
  return PQ.preset && dk in PQ.preset ? PQ.preset[dk] : null;
}
function dayKind(dk) {
  const wd = pdate(dk).getDay();
  if (wd === 0) return 'rest';
  if (wd === 6 || PQ.spare.includes(dk)) return 'spare';
  return 'reg';
}
// 하루 시간 → 하프·단어(고정) + 논리(월수금, 진도 시간이 1시간은 남을 때만) + 행정법·행정학 진도
function capOf(dk, h) {
  if (!h) return { h: 0, fixed: 0, lg: 0, main: 0 };
  const m = h * 60, wd = pdate(dk).getDay();
  const fixed = Math.min(PQ.fixed, m);
  const lg = (wd === 1 || wd === 3 || wd === 5) && m - PQ.fixed - PQ.logic >= 60 ? PQ.logic : 0;
  return { h, fixed, lg, main: Math.max(0, m - fixed - lg) };
}

/* ── 나누기 ── 연속 구간 나누기 DP: Σ(base + 구간 합 − target)²가 가장 작게 */
function partition(items, base, target) {
  const n = items.length, D = target.length, pre = [0];
  for (const it of items) pre.push(pre[pre.length - 1] + it.m);
  let prev = new Float64Array(n + 1).fill(Infinity); prev[0] = 0;
  const ch = [];
  for (let d = 0; d < D; d++) {
    const cur = new Float64Array(n + 1).fill(Infinity), c = new Int32Array(n + 1);
    for (let i = 0; i <= n; i++) for (let j = 0; j <= i; j++) {
      if (prev[j] === Infinity) continue;
      const x = base[d] + pre[i] - pre[j] - target[d], v = prev[j] + x * x;
      if (v < cur[i]) { cur[i] = v; c[i] = j; }
    }
    ch.push(c); prev = cur;
  }
  const out = new Array(D); let i = n;
  for (let d = D - 1; d >= 0; d--) { const j = ch[d][i]; out[d] = items.slice(j, i); i = j; }
  return out;
}

// 오늘부터 끝까지의 계획. 오늘 체크한 것은 남은 것으로 센다.
function buildPlan() {
  const today = planToday(), t0 = pdate(today).getTime();
  const left = x => { const t = pdone(x.id); return !t || t >= t0; };
  const law = PQ.law.filter(left), adm = PQ.adm.filter(left), lgq = PQ.lg.filter(left);
  const from = today > PQ.start ? today : PQ.start;
  const L = [...law, ...adm].reduce((s, x) => s + x.m, 0);
  // 후보 날: 정해 둔 시간이 있으면 그대로, 평일은 기본 시간, 예비·여유일은 모자랄 때만 앞에서부터.
  const days = [];
  for (let dk = from; dk <= PQ.end; dk = padd(dk, 1)) {
    const set = setHoursOf(dk), kind = dayKind(dk);
    const h = set != null ? set : kind === 'reg' ? PQ.hours : 0;
    days.push({ dk, kind, set, h, use: set != null ? set > 0 : kind === 'reg', cap: capOf(dk, h) });
  }
  const capSum = () => days.reduce((s, d) => s + (d.use ? d.cap.main : 0), 0);
  let C = capSum();
  for (const d of days) {
    if (C * 1.02 >= L) break;
    if (!d.use && d.kind === 'spare' && d.set == null) { d.h = PQ.hours; d.cap = capOf(d.dk, d.h); d.use = true; d.spareUsed = true; C += d.cap.main; }
  }
  // 그래도 모자라면 끝 날짜 뒤 평일을 늘린다
  let dk = PQ.end > from ? PQ.end : padd(from, -1);
  while (C * 1.02 < L && days.length < 120) {
    dk = padd(dk, 1);
    const set = setHoursOf(dk), kind = dayKind(dk);
    const h = set != null ? set : kind === 'reg' ? PQ.hours : 0;   // 늘린 기간에도 토요일은 예비, 일요일은 쉼
    const d = { dk, kind, set, h, use: h > 0, cap: capOf(dk, h), extra: h > 0 };
    days.push(d); if (d.use) C += d.cap.main;
  }
  // 논리: 쓰는 날 중 월수금에 순서대로 1강
  let li = 0;
  for (const d of days) d.lg = d.use && d.cap.lg && li < lgq.length ? lgq[li++] : null;
  for (const d of days) if (d.use && d.cap.lg && !d.lg) { d.cap = { ...d.cap, main: d.cap.main + d.cap.lg, lg: 0 }; }
  C = capSum();
  const act = days.filter(d => d.use && d.cap.main > 0);
  const lawM = law.reduce((s, x) => s + x.m, 0);
  if (act.length) {
    const k = C ? 1 / C : 0;
    const lp = partition(law, act.map(() => 0), act.map(d => d.cap.main * lawM * k));
    act.forEach((d, i) => { d.law = lp[i]; });
    const base = act.map(d => d.law.reduce((s, x) => s + x.m, 0));
    const ap = partition(adm, base, act.map(d => d.cap.main * L * k));
    act.forEach((d, i) => { d.adm = ap[i]; });
  }
  for (const d of days) {
    d.law = d.law || []; d.adm = d.adm || [];
    d.load = d.law.concat(d.adm).reduce((s, x) => s + x.m, 0) + (d.lg ? d.lg.m : 0) + (d.use ? d.cap.fixed : 0);
  }
  // 마지막 진도 날
  let last = null;
  for (const d of days) if (d.law.length || d.adm.length) last = d.dk;
  return { today, from, days, last, L, C, short: C * 1.02 < L, lgLeft: lgq.length - li };
}

/* ── 화면 ── */
const FIX = [['kor', '국어 하프'], ['eng', '영어 하프'], ['voc', '영단어 + 숙어']];
function vocLabel(dk) {
  if (typeof VD === 'undefined' || !VD.w) return '영단어 + 숙어';
  const n = Math.floor((pdate(dk).getTime() - VOC_START) / DAY) + 1, N = VD.w.nDays;
  const r = Math.floor((n - 1) / N) + 1;
  return n >= 1 ? `영단어 DAY ${(n - 1) % N + 1}${r > 1 ? ` (${r}회독)` : ''} + 숙어` : '영단어 + 숙어';
}
function nine(key, codes) {                 // 그 단원들의 9급 기출과 푼 수
  const d = DATA[key]; if (!d) return { ids: [], n: 0 };
  const ids = d.items.filter(q => q.lv === '9급' && codes.includes(q.code)).map(q => q.id);
  const last = lastById(key);
  return { ids, n: ids.filter(id => last.has(id)).length };
}
function itemRow(x, sub) {
  const on = !!pdone(x.id);
  let name = '', ts = '', tools = '';
  const fast = Math.round(x.min / PQ.speed);
  if (x.id[0] === 'L' && x.t === 'lec') { name = `${x.no}강 ${x.title}`; ts = `${x.min}분 → 1.5배 ${fast}분 · p.${x.pages}`; }
  else if (x.id[0] === 'A' && x.t === 'lec') { name = `${x.no}강 ${x.title}`; ts = `${x.min}분 → 1.5배 ${fast}분 · ~p.${x.endp}`; }
  else if (x.id[0] === 'G') { name = `${x.no}강 ${x.title}`; ts = `${x.min}분 → 1.5배 ${fast}분 + 문제 · 45분`; }
  else {
    const key = x.id[0] === 'L' ? 'law' : 'adm', g = nine(key, x.codes);
    name = x.title; ts = `약 ${x.m}분 · 틀린 것만 노트`;
    tools = (key === 'law' ? `<button class="chip" data-pq="${x.id}" data-ox="1" type="button">OX</button>` : '')
      + `<button class="chip${g.ids.length && g.n >= g.ids.length ? ' fin' : ''}" data-pq="${x.id}" type="button">9급 ${g.n}/${g.ids.length || x.q}</button>`;
  }
  return `<li class="ti${on ? ' on' : ''}"><button class="tck" data-pid="${x.id}" aria-pressed="${on}" type="button"><span class="box" aria-hidden="true"></span>
    <span class="tt"><span class="tn">${esc(name)}</span><span class="ts">${esc(ts)}</span></span></button>${tools ? `<span class="tb">${tools}</span>` : ''}</li>`;
}
function fixRows(dk) {
  return FIX.map(([k, nm]) => {
    const id = `F|${dk}|${k}`, on = !!pdone(id);
    return `<li class="ti${on ? ' on' : ''}"><button class="tck" data-pid="${id}" aria-pressed="${on}" type="button"><span class="box" aria-hidden="true"></span>
      <span class="tt"><span class="tn">${esc(k === 'voc' ? vocLabel(dk) : nm)}</span></span></button>${k === 'voc' ? `<span class="tb"><button class="chip" data-voc="w" type="button">단어</button><button class="chip" data-voc="i" type="button">숙어</button></span>` : ''}</li>`;
  }).join('');
}
function dayItems(d) { return [...(d.use ? FIX.map(([k]) => `F|${d.dk}|${k}`) : []), ...d.law.map(x => x.id), ...d.adm.map(x => x.id), ...(d.lg ? [d.lg.id] : [])]; }
function dayBody(d) {
  if (!d.use) return `<p class="note">${d.kind === 'spare' && d.set == null ? spareName(d.dk) + ' · 밀린 게 없어서 비워 둠' : '쉬는 날'}</p>`;
  const sec = (h, rows) => rows ? `<p class="sec-h">${h}</p><ul class="tl">${rows}</ul>` : '';
  return sec('매일', fixRows(d.dk))
    + sec('행정법 · 써니 핵심집약', d.law.map(x => itemRow(x)).join(''))
    + sec('행정학 · 패스프레소', d.adm.map(x => itemRow(x)).join(''))
    + sec('논리 · 개기문', d.lg ? itemRow(d.lg) : '');
}
function rangeTxt(xs, pre) {
  const lec = xs.filter(x => x.t === 'lec');
  if (lec.length) { const a = lec[0].no, b = lec[lec.length - 1].no; return `${pre} ${a === b ? a : a + '–' + b}강`; }
  return xs.length ? `${pre} 기출` : '';
}
function daySummary(d) {
  if (!d.use) return d.kind === 'spare' && d.set == null ? spareName(d.dk) + ' · 비워 둠' : '쉼';
  return [rangeTxt(d.law, '행법'), rangeTxt(d.adm, '행학'), d.lg ? `논리 ${d.lg.no}강` : ''].filter(Boolean).join(' · ') || '하프·단어만';
}
function hourChips(dk, cur, isSet) {
  const hs = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  return `<div class="hchips">${hs.map(h => `<button class="chip${isSet && cur === h ? ' sel' : ''}" data-hd="${dk}" data-h="${h}" type="button">${h ? h + '시간' : '쉼'}</button>`).join('')}
    <button class="chip${isSet ? '' : ' sel'}" data-hd="${dk}" data-h="" type="button">기본</button></div>`;
}
function tagOf(d, today) {
  if (d.extra) return '<span class="dtag warn">연장</span>';
  if (d.spareUsed) return `<span class="dtag">${spareName(d.dk)} 사용</span>`;
  if (!today && d.set != null && d.set !== PQ.hours) return `<span class="dtag">${d.set ? d.set + '시간' : '쉼'}</span>`;
  return '';
}

let PLAN_OPEN = new Set(), PLAN_HED = null;
async function showPlan(keepScroll) {
  onSyncRefresh = () => showPlan(true); setDock('');
  const y = window.scrollY;
  try { await Promise.all([loadPlan(), load('law'), load('adm')]); try { await loadDeck('w'); } catch (e) { } }
  catch (e) { $app.innerHTML = bar(back(), '오늘 할 일') + `<div class="loading">${esc(e.message)}</div>`; on('[data-back]', showHome); return; }
  const P = buildPlan(), today = P.today;
  const td = P.days.find(d => d.dk === today);
  let head = '';
  if (today < PQ.start) head = `<div class="card"><h2>1회독 계획은 ${pmdw(PQ.start)}부터</h2><p class="note">오늘은 지난 강의 마무리. 아래에서 내일 할 일을 미리 보고 체크해도 돼요.</p></div>`;
  else if (td) {
    const ids = dayItems(td), fin = ids.filter(pdone).length;
    const leftM = td.use ? [...td.law, ...td.adm, ...(td.lg ? [td.lg] : [])].filter(x => !pdone(x.id)).reduce((s, x) => s + x.m, 0) : 0;
    const editing = PLAN_HED === today;
    head = `<div class="card plan-today">
      <div class="dh"><h2>${pmdw(today)} · ${td.use ? hm(td.h * 60) : '쉼'}</h2>${tagOf(td, true)}<button class="icon-btn" data-hedit="${today}" type="button">${editing ? '닫기' : '시간 바꾸기'}</button></div>
      ${editing ? hourChips(today, td.set, td.set != null) + '<p class="note">오늘 시간을 바꾸면 남은 날에 다시 나눠요. 기본은 평일 8시간, 토요일은 모자랄 때만 쓰는 예비일.</p>' : ''}
      ${td.use ? `<span class="meter" aria-hidden="true"><i style="width:${ids.length ? fin / ids.length * 100 : 0}%"></i></span>
      <p class="note">${fin} / ${ids.length} 완료${leftM ? ` · 진도 남은 시간 약 ${hm(leftM)} (1.5배속)` : ''}</p>` : ''}
      ${dayBody(td)}
      ${td.use && ids.length && fin >= ids.length ? '<p class="done-msg">오늘 분량 끝. 더 하고 싶으면 아래 다음 날 것을 체크하면 그만큼 뒤 날짜가 가벼워져요.</p>' : ''}
    </div>`;
  }
  const rows = P.days.filter(d => d.dk !== today).map(d => {
    const open = PLAN_OPEN.has(d.dk), editing = PLAN_HED === d.dk;
    const ids = dayItems(d), fin = ids.filter(pdone).length;
    return `<li class="pday${d.use ? '' : ' off'}${open ? ' open' : ''}">
      <button class="prow" data-day="${d.dk}" type="button" aria-expanded="${open}"><span class="pd">${pmdw(d.dk)}</span>
        <span class="ps">${esc(daySummary(d))}</span><span class="pl">${d.use ? (fin ? `${fin}/${ids.length} · ` : '') + hm(d.load) : ''}</span></button>
      ${open ? `<div class="pbody"><div class="dh">${tagOf(d)}<span class="note">${d.use ? `${d.h}시간 · 진도 ${hm(d.load - d.cap.fixed)}` : ''}</span><button class="icon-btn" data-hedit="${d.dk}" type="button">${editing ? '닫기' : '시간 바꾸기'}</button></div>
        ${editing ? hourChips(d.dk, d.set, d.set != null) : ''}${dayBody(d)}</div>` : ''}
    </li>`;
  }).join('');
  const spareLeft = P.days.filter(d => d.kind === 'spare' && !d.use && d.set == null && !d.extra).map(d => pmd(d.dk));
  const endTxt = P.last ? `진도 끝 예상 <b>${pmdw(P.last)}</b>` : '진도를 다 끝냈어요';
  $app.innerHTML = bar(back(), '오늘 할 일', '1회독 강의판') + head + `
    <div class="card"><p class="pend">${endTxt}${P.days.some(d => d.extra) ? ' · 원래 끝(1.8)보다 늦어짐' : ''}</p>
      <p class="note">${spareLeft.length ? `남은 예비·여유일 ${spareLeft.join(' · ')}` : '예비·여유일을 다 썼어요'}${P.lgLeft ? ` · 논리 ${P.lgLeft}강은 1회독 뒤에 이어서` : ''}</p></div>
    <p class="sec-h">앞으로 · 날짜를 누르면 할 일과 시간 바꾸기</p>
    <ul class="pdays">${rows}</ul>
    <p class="note">못 한 건 그냥 두면 다음 날부터 다시 나눠요. 공부 못 하는 날은 그날 시간을 '쉼'으로 바꾸면 돼요. 강의 시간은 1.5배속 + 멈춤 10%로 계산해요.</p>`;
  on('[data-back]', showHome);
  on('[data-pid]', b => { const id = b.dataset.pid; setDone(id, !pdone(id)); showPlan(true); });
  on('[data-day]', b => { const k = b.dataset.day; PLAN_OPEN.has(k) ? PLAN_OPEN.delete(k) : PLAN_OPEN.add(k); if (PLAN_HED === k) PLAN_HED = null; showPlan(true); });
  on('[data-hedit]', b => { PLAN_HED = PLAN_HED === b.dataset.hedit ? null : b.dataset.hedit; showPlan(true); });
  on('[data-h]', b => { setHours(b.dataset.hd, b.dataset.h === '' ? null : +b.dataset.h); PLAN_HED = null; toast('남은 날에 다시 나눴어요'); showPlan(true); });
  on('[data-pq]', b => planQuiz(b.dataset.pq, !!b.dataset.ox));
  on('[data-voc]', b => showVoc(b.dataset.voc));
  window.scrollTo(0, keepScroll ? y : 0);
}

// 계획의 기출 묶음 풀기: 9급 기출 전부(안 푼 것·틀린 것 먼저) 또는 그 토픽 OX 20개
async function planQuiz(id, ox) {
  const x = PQ.byId.get(id), key = id[0] === 'L' ? 'law' : 'adm';
  await load(key);
  const last = ox ? lastById(key, true) : lastById(key);
  const rank = i => { const h = last.get(i); return !h ? 0 : h.ok ? 2 : 1; };
  let ids, title;
  if (ox) {
    await loadOx(key);
    ids = shuffle(OX[key].items.filter(o => x.codes.includes(o.code)).map(o => o.id)).sort((a, b) => rank(a) - rank(b)).slice(0, OX_N);
    title = x.codes.join('·') + ' OX';
  } else {
    ids = nine(key, x.codes).ids.sort((a, b) => rank(a) - rank(b));
    title = x.title.replace(/ ?OX \+ /, ' ').replace('앱 ', '');
  }
  if (!ids.length) { toast('풀 문제가 없어요'); return; }
  S = { key, mode: 'plan', ox, list: ids, res: new Map(), ret: () => showPlan(), retLabel: '오늘 할 일', retBtn: '오늘 할 일로', title, seen: new Set(), n: 0, ok: 0 };
  S.idx = 0; showItem();
}

// 처음 화면 카드
function planTile() {
  if (!PQ) return '';
  const P = buildPlan(), today = P.today, td = P.days.find(d => d.dk === today);
  let main, sub;
  if (today < PQ.start) { const d = P.days[0]; main = `${pmdw(d.dk)}부터 1회독`; sub = daySummary(d); }
  else if (!td) { main = '1회독 계획 끝'; sub = '수고했어요'; }
  else {
    const ids = dayItems(td), fin = ids.filter(pdone).length;
    main = `${pmdw(today)} · ${td.use ? hm(td.h * 60) : '쉼'}`;
    sub = td.use ? `${daySummary(td)} · ${fin}/${ids.length} 완료` : '쉬는 날';
  }
  return `<button class="subj plan" data-plan="1" type="button"><span class="nm">오늘 할 일</span><span class="ln">${esc(main)}</span><span class="acc">${esc(sub)}</span>
    ${P.last ? `<span class="ln">진도 끝 예상 ${pmd(P.last)}</span>` : ''}</button>`;
}
