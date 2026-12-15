/* 시험지 PDF — 굿노트(아이패드)로 풀고 답만 앱에 입력한다.
   · 오늘의 10문제(앱과 같은 세트) 또는 영역·단원·문항 수를 골라 A4 2단 시험지를 만든다.
   · PDF는 이 기기에서 그린다(html2canvas로 쪽마다 그림 → JPEG를 담은 PDF). 서버로 보내지 않는다.
   · 시험지 목록(PAPERS)은 동기화된다: 아이패드에서 만들고 아이폰에서 답을 넣어도 된다.
   · 답을 넣으면 앱에서 푼 것과 똑같이 기록(record)되어 통계·오답·쿨다운에 들어간다. */
'use strict';

const PAPER_NS = [5, 10, 15, 20, 25];
const PDF_CACHE = new Map();          // 시험지 id → File (이번 실행 동안만)
let PDRAFT = store.get('pdraft', {}); // 답 입력 중인 것 {paperId: {ans: {qid: n}, min}} — 이 기기에만

const paperList = key => Object.values(PAPERS).filter(p => p.s === key && !p.del).sort((a, b) => b.t - a.t);
const pendingPapers = key => paperList(key).filter(p => !p.done);
function savePaper(p) {
  p.m = Date.now();
  PAPERS[p.id] = p; store.set('papers', PAPERS);
  emit({ k: 'pp', d: p, t: p.m });
}
const ymd = t => { const d = new Date(t); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const md = t => { const d = new Date(t); return (d.getMonth() + 1) + '.' + d.getDate(); };

// 시험지 문항 순서: 실제 시험처럼 영역(BLUEPRINT 순) → 단원 순
function paperOrder(key, ids) {
  const d = DATA[key], areas = Object.keys(d.conf.blueprint), units = Object.keys(d.conf.units);
  const rank = id => { const q = d.byId.get(id); const a = areas.indexOf(q.area), u = units.indexOf(q.code); return (a < 0 ? 99 : a) * 1000 + (u < 0 ? 999 : u); };
  return ids.slice().sort((x, y) => rank(x) - rank(y));
}

/* ── 출제 ─────────────────────────────────────────────── */
// 단원을 고르지 않으면 전 범위에서 실제 출제 비율(쿨다운 포함), 고르면 단원별 문항 수에 비례해 나누고
// 단원 안에서는 안 푼 것·틀린 것 먼저(단원별 화면과 같다).
function pickPaper(key, codes, n, only9) {
  const d = DATA[key], ex = new Set(), ids = [];
  const items = d.items.filter(q => !only9 || q.lv === '9급');
  const last = lastById(key), er = errRate(key);
  if (!codes.length) {
    const conf = only9 ? { ...d.conf, levelMix: null } : d.conf;
    for (let i = 0; i < n; i++) { const q = pickMix(items, conf, er, ex, last); if (!q) break; ex.add(q.id); ids.push(q.id); }
    return ids;
  }
  const by = {};
  for (const q of items) if (codes.includes(q.code)) (by[q.code] || (by[q.code] = [])).push(q);
  const cs = Object.keys(by), tot = cs.reduce((a, c) => a + by[c].length, 0);
  if (!tot) return ids;
  // 문항 수 비례 배분(최대 나머지 방식)
  const want = Math.min(n, tot), quota = {}, frac = [];
  let given = 0;
  for (const c of cs) { const x = want * by[c].length / tot; quota[c] = Math.min(by[c].length, Math.floor(x)); given += quota[c]; frac.push([x - Math.floor(x), c]); }
  frac.sort((a, b) => b[0] - a[0]);
  for (let i = 0; given < want && i < frac.length * 3; i++) { const c = frac[i % frac.length][1]; if (quota[c] < by[c].length) { quota[c]++; given++; } }
  for (const c of cs) {
    const pool = by[c].slice();
    for (let k = 0; k < quota[c] && pool.length; k++) {
      const q = wpick(pool, pool.map(q => { const h = last.get(q.id); return (h && h.ok ? .25 : 1) * wq(er, q); }));
      pool.splice(pool.indexOf(q), 1); ex.add(q.id); ids.push(q.id);
    }
  }
  return ids;
}

/* ── 시험지 목록 ─────────────────────────────────────────── */
async function showPapers(key) {
  onSyncRefresh = () => showPapers(key); setDock('');
  await load(key);
  const s = SUBJ[key], list = paperList(key);
  const pend = list.filter(p => !p.done), done = list.filter(p => p.done).slice(0, 15);
  const ds = dailyState(key, 'q');
  const dLeft = ds ? ds.ids.filter(id => !ds.done.has(id)).length : DAILY_N;
  const row = p => {
    const n = p.ids.length;
    if (!p.done) return `<li class="unit"><div class="un"><span class="unm">${esc(p.title)}</span>
        <span class="ust">${md(p.t)} 만듦 · ${n}문항</span></div>
      <div class="ubtn"><button class="chip" data-del="${p.id}" type="button" aria-label="지우기">✕</button><button class="chip" data-pdf="${p.id}" type="button">PDF</button><button class="chip con" data-ans="${p.id}" type="button">답 입력</button></div></li>`;
    const ok = p.ids.filter(id => p.ans && p.ans[id] && DATA[key].byId.get(id) && p.ans[id] === DATA[key].byId.get(id).a).length;
    const tried = p.ids.filter(id => p.ans && p.ans[id]).length;
    return `<li><button class="rrow" data-res="${p.id}" type="button"><span class="rk ${ok / Math.max(1, tried) >= .7 ? 'ok' : 'no'}">${ok}</span>
      <span class="rt"><span class="rl">${esc(p.title)}</span><span class="rs">${md(p.at || p.t)} · ${ok}/${n} 맞음${p.min ? ` · ${p.min}분` : ''}${tried < n ? ` · 안 푼 것 ${n - tried}` : ''}</span></span></button></li>`;
  };
  $app.innerHTML = bar(back('← ' + s.name), '시험지 PDF') + `
    <p class="note">A4 2단 시험지를 PDF로 만들어 굿노트에서 풀고, 다 풀면 여기서 번호별 답만 넣어요. 채점·기록은 앱에서 푼 것과 똑같이 남아요.</p>
    <div class="modes">
      <button class="mode primary" data-p="daily" type="button"><span class="mt">오늘의 10문제 시험지</span>
        <span class="ms">${dLeft ? `앱의 오늘의 10문제와 같은 문제 · ${dLeft === DAILY_N ? '10문제' : `안 푼 ${dLeft}문제`}` : '오늘의 10문제를 이미 다 풀었어요'}</span></button>
      <button class="mode" data-p="pick" type="button"><span class="mt">골라서 만들기</span><span class="ms">영역·단원과 문항 수를 골라서</span></button>
    </div>
    ${pend.length ? `<p class="sec-h">답 입력 기다리는 시험지</p><ul class="units">${pend.map(row).join('')}</ul>` : ''}
    ${done.length ? `<p class="sec-h">채점한 시험지</p><ol class="results">${done.map(row).join('')}</ol>` : ''}`;
  on('[data-back]', () => showSubject(key));
  on('[data-p]', async b => {
    if (b.dataset.p === 'pick') { showPaperPick(key); return; }
    b.disabled = true;
    await ensureDaily(key, 'q');
    const st = dailyState(key, 'q'), left = st.ids.filter(id => !st.done.has(id));
    if (!left.length) { toast('오늘의 10문제를 이미 다 풀었어요'); showPapers(key); return; }
    const today = dateKey();
    const same = pendingPapers(key).find(p => p.kind === 'daily' && ymd(p.t) === today);
    if (same) { toast('오늘 만든 시험지를 다시 열어요'); makePaperPdf(same); return; }
    const p = { id: uid(), s: key, kind: 'daily', title: '오늘의 10문제', ids: paperOrder(key, left), t: Date.now() };
    savePaper(p); makePaperPdf(p);
  });
  on('[data-pdf]', b => makePaperPdf(PAPERS[b.dataset.pdf]));
  on('[data-del]', b => {
    const p = PAPERS[b.dataset.del];
    if (!p || !confirm(`‘${p.title}’ 시험지를 지울까요? 아직 답을 넣지 않은 시험지예요.`)) return;
    p.del = true; savePaper(p); delete PDRAFT[p.id]; store.set('pdraft', PDRAFT); showPapers(key);
  });
  on('[data-ans]', b => showPaperAnswer(b.dataset.ans));
  on('[data-res]', b => openPaperResults(PAPERS[b.dataset.res]));
  window.scrollTo(0, 0);
}

/* ── 골라서 만들기 ─────────────────────────────────────── */
let PP = null;   // {key, codes:Set, n, only9}
function showPaperPick(key, keepScroll) {
  if (!PP || PP.key !== key) PP = { key, codes: new Set(), n: DAILY_N, only9: key === 'law' || key === 'adm' };
  onSyncRefresh = null;
  const d = DATA[key], conf = d.conf, last = lastById(key), has7 = d.items.some(q => q.lv === '7급');
  const cnt = {}, cnt9 = {}, solved = {}, areaOf = {};
  for (const q of d.items) {
    cnt[q.code] = (cnt[q.code] || 0) + 1; if (q.lv === '9급') cnt9[q.code] = (cnt9[q.code] || 0) + 1;
    if (last.has(q.id)) solved[q.code] = (solved[q.code] || 0) + 1;
    areaOf[q.code] = q.area;
  }
  const units = Object.keys(conf.units);
  const codes = Object.keys(cnt).sort((a, b) => { const ka = units.indexOf(a), kb = units.indexOf(b); return (ka < 0 ? 1e9 : ka) - (kb < 0 ? 1e9 : kb) || a.localeCompare(b); });
  const avail = c => PP.only9 ? (cnt9[c] || 0) : cnt[c];
  const groups = Object.keys(conf.blueprint).map(area => {
    const cs = codes.filter(c => areaOf[c] === area && avail(c));
    if (!cs.length) return '';
    const all = cs.every(c => PP.codes.has(c));
    const rows = cs.map(c => `<li><button class="pk${PP.codes.has(c) ? ' on' : ''}" data-c="${esc(c)}" type="button" aria-pressed="${PP.codes.has(c)}">
        <span class="bx2" aria-hidden="true"></span><span class="pkn">${esc(conf.units[c] || c)}</span>
        <span class="pks">${avail(c)}문항${has7 && !PP.only9 ? ` (9급 ${cnt9[c] || 0})` : ''}${solved[c] ? ` · 푼 것 ${solved[c]}` : ''}</span></button></li>`).join('');
    return `<div class="pkg"><div class="pkh"><span>${esc(area)}</span><button class="chip${all ? ' on' : ''}" data-area="${esc(area)}" type="button">${all ? '영역 해제' : '영역 전체'}</button></div><ul class="pkl">${rows}</ul></div>`;
  }).join('');
  const sel = [...PP.codes].filter(c => avail(c));
  const pool = sel.length ? sel.reduce((a, c) => a + avail(c), 0) : d.items.filter(q => !PP.only9 || q.lv === '9급').length;
  const y = window.scrollY;
  $app.innerHTML = bar(back('← 시험지'), '골라서 만들기') + `
    <div class="card">
      <p class="sec-h" style="margin:0">문항 수</p>
      <div class="seg n5" role="group" aria-label="문항 수">${PAPER_NS.map(n => `<button type="button" data-n="${n}" aria-pressed="${PP.n === n}">${n}</button>`).join('')}</div>
      ${has7 ? `<label class="tg"><input type="checkbox" id="only9" ${PP.only9 ? 'checked' : ''}> 9급 기출만 <span class="note">(1회독 플랜은 9급만)</span></label>` : ''}
      <p class="note">${sel.length ? `고른 단원 ${sel.length}개 · ${pool}문항에서 단원별 문항 수에 맞춰 나눠 뽑아요. 안 푼 것·틀린 것이 먼저 나와요.` : `단원을 안 고르면 전 범위에서 실제 출제 비율로 뽑아요 (최근에 푼 문제는 쉬는 중).`}</p>
    </div>
    ${groups}`;
  setDock(`<button class="btn" id="clr" type="button" ${sel.length ? '' : 'disabled'}>선택 지우기</button><button class="btn primary" id="mk" type="button">시험지 만들기 · ${Math.min(PP.n, pool)}문제</button>`);
  if (keepScroll) window.scrollTo(0, y); else window.scrollTo(0, 0);
  const again = () => showPaperPick(key, true);
  on('[data-back]', () => showPapers(key));
  on('[data-n]', b => { PP.n = +b.dataset.n; again(); });
  on('[data-c]', b => { const c = b.dataset.c; PP.codes.has(c) ? PP.codes.delete(c) : PP.codes.add(c); again(); });
  on('[data-area]', b => {
    const cs = codes.filter(c => areaOf[c] === b.dataset.area && avail(c)), all = cs.every(c => PP.codes.has(c));
    for (const c of cs) all ? PP.codes.delete(c) : PP.codes.add(c);
    again();
  });
  const o9 = document.getElementById('only9');
  if (o9) o9.onchange = () => { PP.only9 = o9.checked; again(); };
  document.getElementById('clr').onclick = () => { PP.codes.clear(); again(); };
  document.getElementById('mk').onclick = () => {
    const ids = pickPaper(key, sel, PP.n, PP.only9);
    if (!ids.length) { toast('뽑을 문제가 없어요'); return; }
    if (ids.length < PP.n) toast(`고른 범위에 문제가 ${ids.length}개뿐이라 ${ids.length}문제로 만들어요`);
    const p = { id: uid(), s: key, kind: 'pick', title: pickTitle(key, sel, PP.only9 && has7), ids: paperOrder(key, ids), t: Date.now() };
    savePaper(p); makePaperPdf(p);
  };
}
function pickTitle(key, sel, only9) {
  const d = DATA[key], conf = d.conf, tag = only9 ? ' (9급)' : '';
  if (!sel.length) return '전 범위' + tag;
  // 영역을 통째로 고른 것은 영역 이름으로
  const parts = [], rest = new Set(sel);
  for (const area of Object.keys(conf.blueprint)) {
    const cs = [...new Set(d.items.filter(q => q.area === area && (!only9 || q.lv === '9급')).map(q => q.code))];
    if (cs.length && cs.every(c => rest.has(c))) { parts.push(area); cs.forEach(c => rest.delete(c)); }
  }
  for (const c of sel) if (rest.has(c)) parts.push((conf.units[c] || c).replace(/\s*\(.*\)$/, ''));
  return (parts.length > 2 ? parts.slice(0, 2).join(' · ') + ` 외 ${parts.length - 2}` : parts.join(' · ')) + tag;
}

/* ── PDF 만들기 ────────────────────────────────────────── */
function loadScript(src) {
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src; s.onload = res; s.onerror = () => rej(new Error('PDF 도구를 불러오지 못했어요. 인터넷 연결을 확인해 주세요'));
    document.head.appendChild(s);
  });
}
const paperFileName = p => `${SUBJ[p.s].name}_${p.title.replace(/[\\/:*?"<>|·()\s]+/g, '').slice(0, 24)}_${ymd(p.t)}.pdf`;

async function makePaperPdf(p) {
  const key = p.s;
  await load(key);
  if (PDF_CACHE.has(p.id)) { showPdfReady(p); return; }
  setDock('');
  // 조판 중인 쪽이 화면에 비치지 않게 덮개를 씌운다(html2canvas는 대상 요소만 그리므로 덮개는 PDF에 안 들어간다)
  const cover = document.createElement('div');
  cover.className = 'pcover';
  cover.innerHTML = `<div class="card"><h2 id="pg-msg">문제를 배치하는 중…</h2><p class="note">${esc(SUBJ[key].name)} · ${esc(p.title)} · ${p.ids.length}문항. 화면을 끄지 말고 잠깐 기다려 주세요.</p></div>`;
  document.body.appendChild(cover);
  window.scrollTo(0, 0);
  const msg = t => { const el = document.getElementById('pg-msg'); if (el) el.textContent = t; };
  let stage;
  try {
    if (!window.html2canvas) await loadScript('vendor/html2canvas.min.js');
    stage = document.createElement('div');
    stage.className = 'pstage';
    document.body.appendChild(stage);
    const pages = await layoutPaper(stage, p);
    const imgs = [];
    for (let i = 0; i < pages.length; i++) {
      msg(`PDF 그리는 중… ${i + 1} / ${pages.length}쪽`);
      const cv = await window.html2canvas(pages[i], { scale: 2.5, backgroundColor: '#ffffff', logging: false, useCORS: true, windowWidth: 900 });
      const blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.85));
      imgs.push({ bytes: new Uint8Array(await blob.arrayBuffer()), w: cv.width, h: cv.height });
      cv.width = cv.height = 0;
    }
    const pdf = jpegPdf(imgs, `${SUBJ[key].name} ${p.title} ${ymd(p.t)}`);
    PDF_CACHE.set(p.id, new File([pdf], paperFileName(p), { type: 'application/pdf' }));
    showPdfReady(p, pages.length);
  } catch (e) {
    $app.innerHTML = bar(back('← 시험지'), '시험지 PDF') + `<div class="card"><h2>PDF를 만들지 못했어요</h2><p class="note">${esc(e.message || String(e))}</p></div>`;
    on('[data-back]', () => showPapers(key));
  } finally {
    if (stage) stage.remove();
    cover.remove();
  }
}

function showPdfReady(p, nPages) {
  const key = p.s, f = PDF_CACHE.get(p.id);
  onSyncRefresh = null;
  // 아이패드·아이폰은 공유 시트로 넘긴다(홈 화면 앱에서 파일 링크를 열면 앱 화면이 PDF로 바뀌어 돌아올 수 없다)
  const canShare = !!(navigator.canShare && navigator.canShare({ files: [f] }));
  $app.innerHTML = bar(back('← 시험지'), '시험지 PDF') + `
    <div class="card"><h2>${esc(f.name)}</h2>
      <p class="note">${p.ids.length}문항${nPages ? ` · ${nPages}쪽` : ''} · ${(f.size / 1024 / 1024).toFixed(1)}MB</p>
      <div class="row-btns">${canShare ? '<button class="chip con" id="share" type="button">굿노트로 보내기</button>' : '<button class="chip con" id="save" type="button">PDF 저장</button>'}</div>
      <p class="note">${canShare ? '공유 목록에서 GoodNotes를 고르세요(‘파일에 저장’도 있어요). ' : ''}다 풀면 ‘답 입력’에서 번호별 답과 걸린 시간을 넣어요.</p>
    </div>`;
  setDock(`<button class="btn" id="lst" type="button">시험지 목록</button><button class="btn primary" id="ans" type="button">답 입력</button>`);
  on('[data-back]', () => showPapers(key));
  const g = id => document.getElementById(id);
  if (g('share')) g('share').onclick = () => navigator.share({ files: [f], title: f.name }).catch(() => {});
  if (g('save')) g('save').onclick = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(f); a.download = f.name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  };
  g('lst').onclick = () => showPapers(key);
  g('ans').onclick = () => showPaperAnswer(p.id);
  window.scrollTo(0, 0);
}

/* 시험지 조판: A4(794×1123px @96dpi) 2단. 문항을 차례로 단에 넣고, 넘치면 다음 단으로.
   한 단보다 긴 문항만 지문·선지 단위로 나눈다. */
const PW = 794, PH = 1123;
function qHtml(key, q, no) {
  const d = DATA[key], unit = d.conf.units[q.code] || q.code;
  const parts = [`<div class="pq-tag">${esc(unit)} · ${esc(q.src)}${q.lv === '7급' ? ' · 7급' : ''}</div>`,
    `<div class="pq-stem"><b>${no}.</b> ${esc(q.stem)}</div>`];
  for (const b of q.blocks) {
    if (b.t === 'text') {
      if (/^<표>/.test(b.v) && !b.v.includes('\n')) parts.push(`<div class="pq-cap">${esc(b.v)}</div>`);
      else parts.push(`<div class="pq-box">${esc(b.v)}</div>`);
    } else if (b.t === 'grid') {
      const sp = new Map(), cov = new Set();
      for (const [r, c, rs, cs] of b.span || []) {
        sp.set(r + ',' + c, [rs, cs]);
        for (let i = r; i < r + rs; i++) for (let j = c; j < c + cs; j++) if (i !== r || j !== c) cov.add(i + ',' + j);
      }
      const td = (x, i, j) => { if (cov.has(i + ',' + j)) return ''; const [rs, cs] = sp.get(i + ',' + j) || [1, 1]; return `<td${rs > 1 ? ` rowspan="${rs}"` : ''}${cs > 1 ? ` colspan="${cs}"` : ''}>${esc(x)}</td>`; };
      parts.push(`<table class="pq-grid">${b.v.map((r, i) => '<tr>' + r.map((x, j) => td(x, i, j)).join('') + '</tr>').join('')}</table>`);
    } else {
      const inner = b.v.map(x => x.t === 'img' ? `<img src="data/img/${encodeURIComponent(x.v)}" alt="">` : `<div>${esc(x.v)}</div>`).join('');
      parts.push(`<div class="pq-box">${inner}</div>`);
    }
  }
  const n = q.n || 4;
  if (q.ch.length && Array.isArray(q.ch[0])) {
    const hdr = q.hdr ? `<tr><th></th>${q.hdr.map(h => `<th>${esc(h)}</th>`).join('')}</tr>` : '';
    parts.push(`<table class="pq-ctbl">${hdr}${q.ch.slice(0, n).map((r, i) => `<tr><td class="cn">${CIRC[i]}</td>${r.map(x => `<td>${esc(x)}</td>`).join('')}</tr>`).join('')}</table>`);
  } else if (q.ch.length) {
    parts.push(`<div class="pq-chs">${q.ch.slice(0, n).map((c, i) => `<div class="pq-c"><span class="cn">${CIRC[i]}</span>${esc(c ?? '')}</div>`).join('')}</div>`);
  }
  return parts;
}

// 지문 상자(그림 없는 것)를 높이 avail 안에 들어가는 줄까지와 나머지로 가른다. 글자 단위로 줄 시작을 찾는다.
const canSplit = el => el.classList.contains('pq-box') && !el.querySelector('img');
function splitBox(box, avail) {
  const cs = getComputedStyle(box);
  const limit = box.getBoundingClientRect().top + avail - parseFloat(cs.paddingBottom) - parseFloat(cs.borderBottomWidth) - 3;
  const pos = [], w = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) for (let i = 0; i < n.data.length; i++) if (!/\s/.test(n.data[i])) pos.push([n, i]);
  if (pos.length < 2) return null;
  const r = document.createRange();
  const bottom = j => { const [n, i] = pos[j]; r.setStart(n, i); r.setEnd(n, i + 1); const rc = r.getClientRects(); return (rc.length ? rc[rc.length - 1] : r.getBoundingClientRect()).bottom; };
  // 읽는 순서대로 아래로만 내려가므로 이분 탐색: limit를 넘는 첫 글자 = 넘치는 줄의 첫 글자
  let lo = 0, hi = pos.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (bottom(m) > limit) hi = m; else lo = m + 1; }
  if (lo <= 0 || lo >= pos.length) return null;
  const [cn, ci] = pos[lo];
  const head = document.createRange(); head.setStart(box, 0); head.setEnd(cn, ci);
  const tail = document.createRange(); tail.setStart(cn, ci); tail.setEnd(box, box.childNodes.length);
  const a = box.cloneNode(false), b = box.cloneNode(false);
  a.appendChild(head.cloneContents()); b.appendChild(tail.cloneContents());
  trimEdge(a, true); trimEdge(b, false);
  if (!a.textContent.trim() || !b.textContent.trim()) return null;
  a.classList.add('cut-b'); b.classList.add('cut-t');
  return [a, b];
}
function trimEdge(el, end) {
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), ns = [];
  for (let n = w.nextNode(); n; n = w.nextNode()) ns.push(n);
  if (end) ns.reverse();
  for (const n of ns) { n.data = end ? n.data.replace(/\s+$/, '') : n.data.replace(/^\s+/, ''); if (n.data) break; }
  // 잘리면서 비어 버린 문단(div)은 지운다
  el.querySelectorAll('div').forEach(d => { if (!d.textContent.trim() && !d.querySelector('img')) d.remove(); });
}

async function layoutPaper(stage, p) {
  const key = p.s, d = DATA[key], name = SUBJ[key].name, N = p.ids.length;
  const mkPage = first => {
    const pg = document.createElement('div');
    pg.className = 'ppg ' + key;
    pg.innerHTML = (first
      ? `<div class="ph1"><div class="ttl">${[...name].join(' ')}</div><div class="meta">${esc(p.title)} · ${ymd(p.t)}<br>${N}문항 · 걸린 시간 ______분</div></div>`
      : `<div class="ph2"><span>${esc(name)} · ${esc(p.title)}</span><span>${ymd(p.t)}</span></div>`)
      + '<div class="pcols"><div class="pcol"></div><div class="pcol"></div></div><div class="pft"></div>';
    stage.appendChild(pg);
    return pg;
  };
  const pages = [];
  let pg = mkPage(true), ci = 0;
  pages.push(pg);
  let col = pg.querySelectorAll('.pcol')[0];
  const nextCol = () => { ci++; if (ci > 1) { pg = mkPage(false); pages.push(pg); ci = 0; } col = pg.querySelectorAll('.pcol')[ci]; };
  // 마지막 요소의 아래 끝으로 잰다(scrollHeight는 끝 요소의 아래 여백까지 넣어서 실제보다 일찍 '넘침'이 된다)
  const fits = () => { const l = col.lastElementChild; return !l || l.getBoundingClientRect().bottom <= col.getBoundingClientRect().top + col.clientHeight + 0.5; };
  const put = el => {
    col.appendChild(el);
    if (fits()) return true;
    if (col.children.length > 1) { col.removeChild(el); nextCol(); col.appendChild(el); if (fits()) return true; }
    return false;
  };
  const els = p.ids.map((id, i) => {
    const el = document.createElement('div');
    el.className = 'pq';
    el.innerHTML = qHtml(key, d.byId.get(id), i + 1).join('');
    return el;
  });
  // 그림이 다 들어온 뒤에 높이를 잰다
  const probe = document.createElement('div');
  probe.className = 'pprobe ' + key;
  els.forEach(el => probe.appendChild(el));
  stage.appendChild(probe);
  await Promise.all([...probe.querySelectorAll('img')].map(im => im.decode ? im.decode().catch(() => {}) : null));
  // 웹 글꼴(고운바탕·프리텐다드)은 쓰는 글자 조각만 받아 오므로, 시험지 글자를 미리 받아 둔다
  if (document.fonts && document.fonts.load) {
    const txt = probe.textContent + ' ①②③④⑤ 0123456789 답안걸린시간분문항' + name + p.title;
    const loads = ['400 13px "Gowun Batang"', '700 13px "Gowun Batang"', '400 11px "Pretendard Variable"', '700 11px "Pretendard Variable"']
      .map(f => document.fonts.load(f, txt).catch(() => {}));
    await Promise.race([Promise.all(loads), new Promise(r => setTimeout(r, 8000))]);
    void probe.offsetHeight;
    await Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 4000))]);
  }
  probe.remove();
  const colBottom = () => col.getBoundingClientRect().top + col.clientHeight;
  const mkCont = () => { const x = document.createElement('div'); x.className = 'pq cont'; return x; };
  // 한 단보다 긴 문항은 지문 상자를 줄 단위로 잘라 다음 단으로 이어 간다(실제 시험지처럼).
  // 발문(출처·문제)만 단 끝에 혼자 남기지 않고, 그림·표·선지처럼 못 자르는 것은 통째로 다음 단으로.
  const flow = el => {
    const kids = [...el.children];
    let box = document.createElement('div'); box.className = 'pq';
    col.appendChild(box);
    let fresh = col.firstElementChild === box;
    const newCol = () => { nextCol(); box = mkCont(); col.appendChild(box); fresh = true; };
    let guard = 0;
    while (kids.length && guard++ < 400) {
      const k = kids.shift();
      box.appendChild(k);
      if (fits()) continue;
      if (canSplit(k)) {
        const avail = colBottom() - k.getBoundingClientRect().top;
        const parts = avail > 64 ? splitBox(k, avail) : null;
        if (parts) {
          box.replaceChild(parts[0], k);
          if (fits()) { kids.unshift(parts[1]); newCol(); continue; }
          box.replaceChild(k, parts[0]);
        }
      }
      box.removeChild(k);
      const headOnly = box.children.length > 0 && [...box.children].every(c => c.matches('.pq-tag,.pq-stem'));
      if (!box.children.length && fresh) { box.appendChild(k); k.classList.add('tight'); continue; }   // 빈 단에도 안 들어가는 그림 등
      if (headOnly && fresh) { box.appendChild(k); k.classList.add('tight'); continue; }
      if (headOnly) { box.remove(); nextCol(); col.appendChild(box); fresh = true; kids.unshift(k); continue; }
      newCol(); kids.unshift(k);
    }
    if (!box.children.length) box.remove();
  };
  for (const el of els) {
    col.appendChild(el);
    if (fits()) continue;
    const h = el.offsetHeight, full = col.clientHeight, room = colBottom() - el.getBoundingClientRect().top;
    col.removeChild(el);
    if (h <= full) { nextCol(); col.appendChild(el); if (fits()) continue; col.removeChild(el); }
    else if (room < full * 0.25 && col.children.length) nextCol();   // 남은 자리가 적으면 새 단에서 시작
    flow(el);
  }
  // 마지막에 답안 칸
  const ak = document.createElement('div');
  ak.className = 'pkey';
  ak.innerHTML = `<div class="pkt">답안 <span>— 다 풀면 앱 › 시험지 PDF › 답 입력</span></div><div class="pkg2">${p.ids.map((_, i) => `<span><b>${i + 1}</b><i></i></span>`).join('')}</div>`;
  put(ak);
  pages.forEach((x, i) => { x.querySelector('.pft').textContent = `${i + 1} / ${pages.length}`; });
  return pages;
}

// JPEG 쪽 그림들을 A4 PDF로 묶는다 (외부 라이브러리 없이).
function jpegPdf(imgs, title) {
  const enc = new TextEncoder(), chunks = [], offs = [];
  let len = 0;
  const push = x => { const b = typeof x === 'string' ? enc.encode(x) : x; chunks.push(b); len += b.length; };
  const obj = (n, body) => { offs[n] = len; push(`${n} 0 obj\n`); if (Array.isArray(body)) body.forEach(push); else push(body); push('\nendobj\n'); };
  const W = 595.28, H = 841.89, n = imgs.length;
  const utf16 = s => { let h = 'FEFF'; for (const ch of s) { const c = ch.codePointAt(0); if (c > 0xffff) { const v = c - 0x10000; h += (0xd800 + (v >> 10)).toString(16).padStart(4, '0') + (0xdc00 + (v & 0x3ff)).toString(16).padStart(4, '0'); } else h += c.toString(16).padStart(4, '0'); } return '<' + h.toUpperCase() + '>'; };
  push('%PDF-1.4\n'); push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));
  // 1 카탈로그, 2 쪽 목록, 3 정보, 그다음 쪽마다 (쪽, 그림, 내용) 3개
  const pageNo = i => 4 + i * 3;
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Count ${n} /Kids [${imgs.map((_, i) => pageNo(i) + ' 0 R').join(' ')}] >>`);
  obj(3, `<< /Title ${utf16(title)} /Producer (gongsi-bank) >>`);
  imgs.forEach((im, i) => {
    const p = pageNo(i), x = p + 1, c = p + 2;
    obj(p, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /XObject << /Im${i} ${x} 0 R >> >> /Contents ${c} 0 R >>`);
    obj(x, [`<< /Type /XObject /Subtype /Image /Width ${im.w} /Height ${im.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${im.bytes.length} >>\nstream\n`, im.bytes, '\nendstream']);
    const cs = `q ${W} 0 0 ${H} 0 0 cm /Im${i} Do Q`;
    obj(c, `<< /Length ${cs.length} >>\nstream\n${cs}\nendstream`);
  });
  const total = 4 + n * 3, xref = len;
  push(`xref\n0 ${total}\n0000000000 65535 f \n`);
  for (let i = 1; i < total; i++) push(String(offs[i]).padStart(10, '0') + ' 00000 n \n');
  push(`trailer\n<< /Size ${total} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(chunks, { type: 'application/pdf' });
}

/* ── 답 입력 ──────────────────────────────────────────── */
async function showPaperAnswer(pid) {
  const p = PAPERS[pid];
  if (!p) { toast('시험지를 찾지 못했어요'); return; }
  const key = p.s; await load(key);
  if (p.done) { openPaperResults(p); return; }
  onSyncRefresh = null;
  const d = DATA[key], dr = PDRAFT[pid] || (PDRAFT[pid] = { ans: {}, min: '' });
  const rows = p.ids.map((id, i) => {
    const q = d.byId.get(id), n = q.n || 4, v = dr.ans[id];
    const hint = q.stem.replace(/[\x02-\x05]/g, '');
    return `<li class="arow"><div class="ah"><b>${i + 1}</b><span>${esc(hint.length > 46 ? hint.slice(0, 46) + '…' : hint)}</span></div>
      <div class="abtns">${Array.from({ length: n }, (_, j) => `<button type="button" class="ab${v === j + 1 ? ' on' : ''}" data-q="${esc(id)}" data-v="${j + 1}" aria-pressed="${v === j + 1}">${CIRC[j]}</button>`).join('')}</div></li>`;
  }).join('');
  const filled = () => p.ids.filter(id => dr.ans[id]).length;
  $app.innerHTML = bar(back('← 시험지'), '답 입력', esc(p.title.length > 18 ? p.title.slice(0, 18) + '…' : p.title)) + `
    <p class="note">굿노트에서 고른 답을 번호대로 눌러 주세요. 다시 누르면 지워져요. 안 푼 문제는 비워 두면 기록하지 않아요.</p>
    <ol class="arows">${rows}</ol>
    <div class="card"><label class="tmin" for="tmin">걸린 시간 <input id="tmin" class="field" type="number" inputmode="numeric" min="0" max="600" step="1" value="${esc(dr.min)}" placeholder="0"> 분</label>
      <p class="note">전체 시간을 문항 수로 나눠 문항별 시간으로 기록해요. 모르면 비워 둬도 돼요.</p></div>`;
  const dockHtml = () => `<button class="btn primary" id="grade" type="button">채점하기 · ${filled()} / ${p.ids.length}</button>`;
  setDock(dockHtml());
  const saveDraft = () => { store.set('pdraft', PDRAFT); };
  on('[data-back]', () => showPapers(key));
  on('.ab', b => {
    const id = b.dataset.q, v = +b.dataset.v;
    dr.ans[id] = dr.ans[id] === v ? 0 : v; if (!dr.ans[id]) delete dr.ans[id];
    b.parentElement.querySelectorAll('.ab').forEach(x => { const onn = +x.dataset.v === dr.ans[id]; x.classList.toggle('on', onn); x.setAttribute('aria-pressed', onn); });
    saveDraft(); setDock(dockHtml()); document.getElementById('grade').onclick = grade;
  });
  const tm = document.getElementById('tmin');
  tm.oninput = () => { dr.min = tm.value; saveDraft(); };
  const grade = () => {
    const ids = p.ids.filter(id => dr.ans[id]);
    if (!ids.length) { toast('답을 하나 이상 골라 주세요'); return; }
    const min = Math.max(0, Math.round(+tm.value || 0));
    const ms = min ? min * 60000 / ids.length : 0;
    const ans = {};
    for (const id of ids) {
      const q = d.byId.get(id), v = dr.ans[id];
      record(key, q, v, v === q.a, ms);
      ans[id] = v;
    }
    p.done = true; p.at = Date.now(); p.ans = ans; if (min) p.min = min;
    savePaper(p);
    delete PDRAFT[pid]; saveDraft();
    openPaperResults(p);
  };
  document.getElementById('grade').onclick = grade;
  window.scrollTo(0, 0);
}

// 채점 결과는 앱의 결과 화면을 그대로 쓴다(문항을 누르면 해설).
async function openPaperResults(p) {
  const key = p.s; await load(key);
  const d = DATA[key], res = new Map();
  for (const id of p.ids) {
    const q = d.byId.get(id), v = p.ans && p.ans[id];
    if (q && v) res.set(id, { id, ok: v === q.a, p: v, t: p.at || p.t });
  }
  const list = p.ids.filter(id => d.byId.has(id));
  S = { key, mode: 'paper', ox: false, list, res, ret: () => showPapers(key), retLabel: '시험지', title: p.title, seen: new Set(), n: res.size, ok: [...res.values()].filter(h => h.ok).length };
  showResults();
}
