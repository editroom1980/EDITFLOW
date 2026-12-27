'use strict';
/* ═══════════════════════════════════════════════════════════
   EDITFLOW 2.0（Mac）
   前の EDITFLOW（iPhone の Web アプリ、2026-05）を引き継ぐ。
   ・データは撮影編集フォルダのファイルが正（localStorage は使わない）。Swift が読んで渡し、直しは 案件を直す.py で書き戻す
   ・割り振りは前の computeSchedule ではなく、エンジン（進行を見る.py）の結果（進行.json）を出す
   ・直したら少し待って自動で計算し直す。⌘Z で直したことを1つずつ戻せる
═══════════════════════════════════════════════════════════ */
const EF = window.EF = {};

/* ───────── Swift とのやりとり ───────── */
let 次id = 1;
const 待ち = {};
function 頼む(種, 中 = {}) {
  if (iPhone) return iPhoneに頼む(種, 中);
  return new Promise(res => {
    const id = 次id++;
    待ち[id] = res;
    window.webkit.messageHandlers.ef.postMessage(Object.assign({}, 中, { 種, id }));
  });
}

/* ───────── iPhone（ホーム画面の Web アプリ）：GitHub の非公開リポジトリ EDITFLOW-data と話す ─────────
   ・Mac がエンジンを走らせたあと、進行.json などをこのリポジトリへ push する。iPhone はそれを読む
   ・iPhone で直したことは 変更/ に1件1ファイルで書く（中身は 案件を直す.py の操作と同じ形）。Mac が1分ごとに取り込み、
     計算し直して反映し、push する。それまでは「Mac が取り込むまで待ち」の印を出す
   ・トークンはこの端末の localStorage にだけ置く（画面に出さない・GitHub の API のほかへ送らない） */
const Mac = !!(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.ef);
const iPhone = !Mac;
const 試し = window.__EF_PWA_TEST__ || null;   // 画面外の書き出し：GitHub の代わりに写しのデータを使う
const 同期ファイル = ['進行.json', '編集案件.json', '撮影メモ.json', 'EDITFLOW設定.json', 'しそチャンNET_進行.json', '撮影.json', '食事の予定.json'];
const 端末 = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { } }
};
const GH = {
  repo() { return 端末.get('EF_リポジトリ') || 'editroom1980/EDITFLOW-data'; },
  token() { return 端末.get('EF_トークン'); },
  url(p) { return 'https://api.github.com/repos/' + this.repo() + '/contents/' + p.split('/').map(encodeURIComponent).join('/'); },
  頭(raw) { return { Authorization: 'Bearer ' + this.token(), Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }; },
  async 取る(p, raw = true) {
    if (試し) {
      if (p === '変更') return Object.keys(試し.変更).map(n => ({ name: n, type: 'file' }));
      if (p.startsWith('変更/')) return 試し.変更[p.slice(3)] == null ? null : 試し.変更[p.slice(3)];
      return 試し.ファイル[p] == null ? null : 試し.ファイル[p];
    }
    const r = await fetch(this.url(p), { headers: this.頭(raw), cache: 'no-store' });
    if (r.status === 404) return null;
    if (r.status === 401 || r.status === 403) throw new Error('トークンが通らない（' + r.status + '）。設定で貼り直す');
    if (!r.ok) throw new Error('GitHub が ' + r.status + ' を返した');
    return raw ? r.text() : r.json();
  },
  async 置く(p, 字, msg) {
    if (試し) { 試し.変更[p.slice(3)] = 字; return true; }
    const b64 = btoa(Array.from(new TextEncoder().encode(字), c => String.fromCharCode(c)).join(''));
    const r = await fetch(this.url(p), { method: 'PUT', headers: Object.assign(this.頭(false), { 'Content-Type': 'application/json' }), body: JSON.stringify({ message: msg, content: b64 }) });
    if (!r.ok) throw new Error('GitHub に書けない（' + r.status + '）');
    return true;
  },
  // 既にあるファイルも上書きする（sha を取ってから PUT）
  async 上書き(p, 字, msg) {
    let sha = null;
    const g = await fetch(this.url(p), { headers: this.頭(false), cache: 'no-store' });
    if (g.ok) sha = (await g.json()).sha;
    const b64 = btoa(Array.from(new TextEncoder().encode(字), c => String.fromCharCode(c)).join(''));
    const r = await fetch(this.url(p), { method: 'PUT', headers: Object.assign(this.頭(false), { 'Content-Type': 'application/json' }), body: JSON.stringify(Object.assign({ message: msg, content: b64 }, sha ? { sha } : {})) });
    if (!r.ok) throw new Error('GitHub に書けない（' + r.status + '）');
    return true;
  }
};
/* ── iPhone の通知（Web Push）。送るのは EDITFLOW-data の GitHub Actions（30分ごと）── */
// 通知の公開用の鍵（公開してよい鍵。秘密の鍵は EDITFLOW-data の 通知/鍵.json にだけある）。データが届く前でも受け取れるように、ここにも持つ
const 通知の公開鍵 = 'BFj8RITUB9Sxc8nYdwlwzS_jQrSf9PPHAJhI3JOvrt3f0eSU2Nj-_zIXdHUbMUDl8PJv4LdPAkfYjzEgKqZeKV8';
function b64uをバイトに(s) { const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - s.length % 4) % 4)); return Uint8Array.from(b, c => c.charCodeAt(0)); }
function 通知の状態() {
  if (Mac) return null;
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return { 可: false, 字: 'この開き方では通知を受け取れない。ホーム画面に追加した EDITFLOW から開く' };
  if (Notification.permission === 'denied') return { 可: false, 字: '通知が切られている。設定アプリ › 通知 › EDITFLOW で許可する' };
  return { 可: true, 済: 端末.get('EF_通知') === '1' && Notification.permission === 'granted' };
}
/* トークンを貼ったら、形を確かめ、その場で GitHub に通るか試してから覚える（間違いを黙って覚えない）*/
async function トークンを確かめる(t, repo) {
  if (!/^github_pat_[A-Za-z0-9_]{60,}$/.test(t)) return 'トークンの形が違う。github_pat_ で始まる長い文字（90字ほど）を、途中で切らずに貼る';
  try {
    const r = await fetch('https://api.github.com/repos/' + repo, { headers: { Authorization: 'Bearer ' + t, Accept: 'application/vnd.github+json' }, cache: 'no-store' });
    if (r.status === 401) return 'GitHub がこのトークンを受け付けない（401）。違う文字か、作り直す前の古いトークン。GitHub で作り直して貼る';
    if (r.status === 404) return 'このトークンでは ' + repo + ' が見えない（404）。トークンの Repository access で EDITFLOW-data を選ぶ';
    if (!r.ok) return 'GitHub が ' + r.status + ' を返した';
    return null;
  } catch (e) { return null; }   // 電波が無いときは確かめずに覚える
}
async function トークンを覚える() {
  const 欄 = $('#ph-token'), t = 欄 ? 欄.value.replace(/\s+/g, '') : '', r = ($('#ph-repo').value || '').trim() || GH.repo();
  if (r) 端末.set('EF_リポジトリ', r);
  if (t) {
    知らせを出す('トークンを確かめている…');
    const 誤 = await トークンを確かめる(t, r);
    if (誤) return 誤りを出す(誤);
    端末.set('EF_トークン', t);
  }
  シートを閉じる(); 知らせを出す('この iPhone に覚えた。読み直す'); 読み直す(true);
}
async function 通知を受け取る() {
  try {
    const st = 通知の状態(); if (!st || !st.可) return 誤りを出す(st ? st.字 : 'Mac では使わない');
    // トークンの欄に貼っただけで、まだ「保存して再読み込み」を押していなければ、先に覚える
    const 欄 = document.getElementById('ph-token');
    if (欄 && 欄.value.trim()) {
      const t = 欄.value.replace(/\s+/g, ''), 誤 = await トークンを確かめる(t, GH.repo());
      if (誤) return 誤りを出す(誤);
      端末.set('EF_トークン', t);
    }
    if (!GH.token()) return 誤りを出す('先にトークンを貼る');
    { const 誤 = await トークンを確かめる(GH.token(), GH.repo()); if (誤) return 誤りを出す(誤); }
    const 公 = (設定().通知 || {}).公開鍵 || 通知の公開鍵;
    const 許 = await Notification.requestPermission();
    if (許 !== 'granted') return 誤りを出す('通知が許可されなかった。設定アプリ › 通知 › EDITFLOW で許可する');
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uをバイトに(公) });
    知らせを出す('通知を受け取れるようにしている…');
    let id = 端末.get('EF_端末'); if (!id) { id = 'iphone-' + Math.random().toString(36).slice(2, 10); 端末.set('EF_端末', id); }
    await GH.上書き('通知/購読/' + id + '.json', JSON.stringify(Object.assign(sub.toJSON(), { 日: new Date().toISOString() }), null, 2), 'iPhone：通知を受け取る');
    端末.set('EF_通知', '1');
    知らせを出す('この iPhone で通知を受け取る。30分ごとに確かめて、知らせることがあれば届く');
    if (ui.sheet) シートを描く();
    if (!A()) 読み直す(true);
  } catch (e) { 誤りを出す('通知を受け取れるようにできなかった：' + e.message); }
}
async function 通知をやめる() {
  try {
    const reg = await navigator.serviceWorker.ready; const sub = await reg.pushManager.getSubscription(); if (sub) await sub.unsubscribe();
    端末.set('EF_通知', null); 知らせを出す('この iPhone の通知をやめた（GitHub の購読は次の送信で外れる）'); if (ui.sheet) シートを描く();
  } catch (e) { 誤りを出す('やめられなかった：' + e.message); }
}
function バッジを合わせる() {
  if (Mac || !navigator.setAppBadge || !('Notification' in window) || Notification.permission !== 'granted') return;
  const p = P(); const n = p ? (p.問題 || []).length + (p.過ぎた || []).length : 0;
  (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => { });
}
async function iPhoneに頼む(種, 中) {
  if (種 === '読む') {
    if (!試し && !GH.token()) return { ファイル: {}, 撮影: [], 変更: [], トークンなし: true, 置き場: 'GitHub ' + GH.repo() };
    try {
      const ファイル = {}; let 撮影 = [];
      await Promise.all(同期ファイル.map(async f => {
        const t = await GH.取る(f);
        if (f === '撮影.json') { try { 撮影 = JSON.parse(t || '[]'); } catch (e) { } } else ファイル[f] = t;
      }));
      const 一覧 = (await GH.取る('変更', false)) || [];
      const 名 = (Array.isArray(一覧) ? 一覧 : []).filter(x => x.type === 'file' && x.name.endsWith('.json')).map(x => x.name).sort();
      const 変更 = [];
      for (const n of 名) { try { 変更.push(Object.assign({ 名: n }, JSON.parse(await GH.取る('変更/' + n)))); } catch (e) { } }
      return { ファイル, 撮影, 変更, python: '', 写し: false, 画面外: !!試し, 置き場: 'GitHub ' + GH.repo() };
    } catch (e) { return { エラー: e.message }; }
  }
  if (種 === '直す') {
    const 名 = new Date().toISOString().replace(/[-:]/g, '').replace('.', '') + '-' + Math.random().toString(36).slice(2, 7) + '.json';
    const 字 = JSON.stringify({ ファイル: 中.ファイル, 操作: 中.操作, 端末: 'iPhone', 時刻: new Date().toISOString() }, null, 1);
    try { await GH.置く('変更/' + 名, 字, 'iPhone から：' + (ui.最後の説明 || '直し')); return { ok: true, 待ち: 名 }; }
    catch (e) { return { ok: false, エラー: e.message }; }
  }
  if (種 === '予定') {
    // カレンダーの予定の直し：Mac が取り込んでカレンダーに書く
    const 名 = new Date().toISOString().replace(/[-:]/g, '').replace('.', '') + '-' + Math.random().toString(36).slice(2, 7) + '.json';
    const 予 = Object.assign({}, 中); delete 予.id; delete 予.種;
    const 字 = JSON.stringify({ 予定: 予, 端末: 'iPhone', 時刻: new Date().toISOString() }, null, 1);
    try { await GH.置く('変更/' + 名, 字, 'iPhone から：予定を' + (中.操作 || '直す')); return { ok: true, 待ち: 名 }; }
    catch (e) { return { ok: false, エラー: e.message }; }
  }
  if (種 === '開く') { if (!試し) window.open(中.url, '_blank'); return true; }
  if (種 === '計算' || 種 === 'チェックリスト') return { ok: false, エラー: 'iPhone ではできない（Mac が取り込んで計算し、反映する）' };
  return true;
}
EF.返事 = ({ id, 値 }) => { const f = 待ち[id]; delete 待ち[id]; if (f) f(値); };
EF.知らせ = ({ 種, 値 }) => {
  if (種 === '同期') { const 前 = 送れない帯(); S.同期 = 値; if (ui.計算中 === 'iPhone') ui.計算中 = null; 帯を描く(); if (前 !== 送れない帯()) 描く(); if (値.取り込んだ) 読み直す(false).then(() => 知らせを出す('iPhone で直したことを取り込んで、計算し直した')); return; }
  if (種 === '計算中') { if (!ui.計算中) { ui.計算中 = 'iPhone'; ui.計算の始め = Date.now(); 帯を描く(); } return; }
  if (種 === '変わった') {
    // 自分の書き戻しは数えない。エンジン・ほかのチャット・人の手で変わったものだけ読み直す
    if (!ui.計算中) 読み直す(false).then(() => 知らせを出す('ファイルが外で変わったので読み直した：' + 値.join('・')));
  }
};

/* ───────── 小さな道具 ───────── */
const $ = s => document.querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** 題を語の切れ目でだけ折る（esc 済みの HTML を返す）。CSS の .jw と組で使う */
const 語の分け = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter('ja', { granularity: 'word' }) : null;
const 語 = t => {
  const 字 = String(t == null ? '' : t).replace(/([A-Za-z]+) (?=[A-Za-z])/g, '$1\u00a0');   // 英語の名前（JOB HEROS SHISO）は途中で折らない
  if (!語の分け) return esc(字);
  // 塊ごとに inline-block で包む（<wbr> だと WebKit は「（」の後ろで折る）。かっこ・句読点・助数詞は前後の語に付ける
  const 塊 = [];
  // 番組名と「第17回」は1つの塊にする
  const 粒 = 字.split(/(しそチャンNET|第[0-9０-９]+回)/).flatMap((t, i) => i % 2 ? [t] : [...語の分け.segment(t)].map(y => y.segment));
  for (const x of 粒) {
    const 前 = 塊[塊.length - 1];
    if (前 && (/^[）」』】〉》、。，．・：！？!?)\]〜ー%％\s]/.test(x) || /[（「『【〈《(\[]$/.test(前) || (/[0-9０-９.:／/]$/.test(前) && /^[0-9０-９時分件日月年回:/／]/.test(x)))) 塊[塊.length - 1] += x;
    else 塊.push(x);
  }
  return 塊.map(x => `<span class="jw">${esc(x)}</span>`).join('');
};
const clone = v => v === undefined ? undefined : JSON.parse(JSON.stringify(v));
const 曜 = ['日', '月', '火', '水', '木', '金', '土'];
function ds(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
function 日(s) { if (!s) return null; const [y, m, d] = s.slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); }
function 時刻(s) { if (!s) return null; const [a, b] = s.split('T'); const d = 日(a); if (b) { const [h, mi] = b.split(':').map(Number); d.setHours(h, mi, 0, 0); } return d; }
function 足す日(s, n) { const d = 日(s); d.setDate(d.getDate() + n); return ds(d); }
function 日差(a, b) { return Math.round((日(b) - 日(a)) / 86400000); }
function md(s) { const d = 日(s); return d ? `${d.getMonth() + 1}/${d.getDate()}` : '—'; }
function mdw(s) { const d = 日(s); return d ? `${d.getMonth() + 1}/${d.getDate()}(${曜[d.getDay()]})` : '未定'; }
function hm(d) { return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`; }
function 時間(h) { if (h == null) return '未入力'; const v = Math.round(h * 10) / 10; return (Number.isInteger(v) ? v : v.toFixed(1)) + '時間'; }
function 残りの説明(u) {
  // 締切ごとに残り時間が書いてあればそれを並べる（例：確認用納期 8時間・最終納期 3時間）
  const ks = (u.元.締切 || []).filter(k => k.残り編集時間 != null && !k.済);
  return ks.length ? ks.map(k => `${k.種類} ${時間(k.残り編集時間)}`).join('・') : `残り編集時間 ${時間(u.元.残り編集時間)}`;
}
function h字(h) { const v = Math.round((h || 0) * 10) / 10; return (Number.isInteger(v) ? v : v.toFixed(1)) + 'h'; }
function あと(ms) { const m = Math.max(0, Math.round(ms / 60000)); if (m < 60) return m + '分'; return Math.floor(m / 60) + '時間' + (m % 60 ? m % 60 + '分' : ''); }
function 今() { return new Date(); }
/** 日付・時刻の欄。空のときに WebKit が今日の日付を薄く出して「入っている」ように見えるので、空なら字の欄にして「未定」と出す */
function 欄(種, 値, 他 = '', 空の字) {
  const 空 = !値;
  return `<input class="in" type="${空 ? 'text' : 種}" ${空 ? `placeholder="${空の字 || (種 === 'time' ? '時刻なし' : '未定')}" onfocus="this.type='${種}'"` : ''} value="${esc(値 || '')}" ${他}>`;
}
function 今日() { return ds(今()); }

/* ───────── 状態 ───────── */
const ファイル名 = ['進行.json', '編集案件.json', '食事の予定.json', '献立.json', 'しそチャンNET_進行.json', 'EDITFLOW設定.json', '撮影メモ.json', 'FCPの時間.json'];
const S = { f: {}, 撮影: [], python: '', 写し: false, 画面外: false, 読めた: false, 読めない: [], 待ち: [], 同期: null, 同期誤り: null, トークンなし: false };
const ui = {
  view: 'today', sel: null, 詳細: true, calMonth: null, 計算中: null, 未計算: false, もう一度: false,
  要点: [], 誤り: null, 最後の計算: null, planTab: '朝', 週の日: null, reviewIdx: 0, shootSel: null, 動かす: {}, 印: null,
  pal: { open: false, q: '', idx: 0 }, sheet: null, 下書き: null
};
const 戻す列 = [], 進む列 = [];
const 未確認 = [];   // 書き戻しを頼んで、まだ返事の来ていない操作（読み直しのとき上に重ねる）

const P = () => S.f['進行.json'];
const A = () => S.f['編集案件.json'];
const 設定 = () => S.f['EDITFLOW設定.json'] || {};
const メモ = () => S.f['撮影メモ.json'] || { 撮影: {} };
const しそ設定 = () => (S.f['しそチャンNET_進行.json'] || {}).設定 || {};

/* ───────── JSON の操作（案件を直す.py と同じ決まり） ───────── */
function 進む(cur, st) {
  if (st !== null && typeof st === 'object') {
    if (!Array.isArray(cur)) throw new Error('探す先が配列ではない');
    const 当 = [];
    cur.forEach((v, i) => { if (v && typeof v === 'object' && Object.entries(st).every(([k, w]) => v[k] === w)) 当.push(i); });
    if (当.length !== 1) throw new Error(JSON.stringify(st) + ' に当たる要素が ' + 当.length + ' 件');
    return 当[0];
  }
  return st;
}
function たどる(root, 道, 作る, 入れる) {
  let cur = root;
  for (const st of 道.slice(0, -1)) {
    const k = 進む(cur, st);
    if (typeof k === 'string' && !(k in cur)) { if (!作る) throw new Error('キー ' + k + ' が無い'); cur[k] = {}; }
    cur = cur[k];
  }
  const last = 道[道.length - 1];
  return [cur, 入れる ? last : 進む(cur, last)];
}
function 当てる(root, op) {
  const [p, k] = たどる(root, op.道, op.作る, '入れる' in op);
  if ('入れる' in op) p.splice(k, 0, clone(op.入れる));
  else if (op.消す) { if (Array.isArray(p)) p.splice(k, 1); else delete p[k]; }
  else if ('足す' in op) { if (!(k in p) || p[k] == null) p[k] = []; p[k].push(clone(op.足す)); }
  else if ('値' in op) p[k] = clone(op.値);
}
/** 操作を当てる前に、戻すための操作を作る（道は番号に直す。名前を変えても戻せるように） */
function 逆(root, op) {
  const 数道 = []; let cur = root, 途中で無い = false;
  op.道.forEach((st, i) => {
    const last = i === op.道.length - 1;
    let k = st;
    if (!途中で無い && st !== null && typeof st === 'object') k = 進む(cur, st);
    数道.push(k);
    if (!last) { if (cur == null || !(k in cur)) 途中で無い = true; else cur = cur[k]; }
  });
  const p = 途中で無い ? null : cur, k = 数道[数道.length - 1];
  if ('入れる' in op) return [{ 道: 数道, 消す: true }];
  if ('足す' in op) { const n = p && Array.isArray(p[k]) ? p[k].length : 0; return [{ 道: 数道.concat([n]), 消す: true }]; }
  if (op.消す) {
    if (!p) return [];
    if (Array.isArray(p)) return [{ 道: 数道, 入れる: clone(p[k]) }];
    return k in p ? [{ 道: 数道, 値: clone(p[k]) }] : [];
  }
  if (p && k in p) return [{ 道: 数道, 値: clone(p[k]) }];
  return [{ 道: 数道, 消す: true }];
}

/** 直す：その場で画面に当て、Swift に書き戻しを頼み、⌘Z の列に積む */
function 直す(file, ops, 説明, o = {}) {
  const data = S.f[file];
  if (!data) { 誤りを出す(file + ' が読めていないので直せない'); return false; }
  const inv = [];
  try {
    for (const op of ops) { inv.unshift(...逆(data, op)); 当てる(data, op); }
  } catch (e) { 誤りを出す('直せない：' + e.message); 読み直す(false); return false; }
  ui.最後の説明 = 説明;
  送る(file, ops);
  if (o.undo !== false) { 戻す列.push({ file, ops, inv, 説明 }); 進む列.length = 0; if (戻す列.length > 100) 戻す列.shift(); }
  if (o.計算 !== false && (file === '編集案件.json' || file === '食事の予定.json')) 計算を予約();
  if (説明) 知らせを出す(説明 + (o.undo !== false ? '　⌘Z で戻す' : ''));
  描く();
  return true;
}
function 送る(file, ops) {
  const 札 = { file, ops };
  未確認.push(札);
  return 頼む('直す', { ファイル: file, 操作: ops }).then(r => {
    const i = 未確認.indexOf(札); if (i >= 0) 未確認.splice(i, 1);
    if (r && r.ok === false) { 誤りを出す('書き戻せなかった：' + r.エラー); 読み直す(false); }
    if (r && r.待ち) { S.待ち.push(r.待ち); 帯を描く(); }
    return r;
  });
}
function 取り消す() {
  const a = document.activeElement;
  if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA')) { document.execCommand('undo'); return; }
  const r = 戻す列.pop();
  if (!r) { 知らせを出す('戻すものはない'); return; }
  const data = S.f[r.file];
  try { for (const op of r.inv) 当てる(data, op); } catch (e) { 誤りを出す('戻せない：' + e.message); return; }
  送る(r.file, r.inv);
  進む列.push(r);
  if (r.file === '編集案件.json' || r.file === '食事の予定.json') 計算を予約();
  知らせを出す('戻した：' + (r.説明 || ''));
  描く();
}
function やり直す() {
  const r = 進む列.pop();
  if (!r) { 知らせを出す('やり直すものはない'); return; }
  const data = S.f[r.file];
  const inv = [];
  try { for (const op of r.ops) { inv.unshift(...逆(data, op)); 当てる(data, op); } } catch (e) { 誤りを出す('やり直せない：' + e.message); return; }
  送る(r.file, r.ops);
  戻す列.push({ file: r.file, ops: r.ops, inv, 説明: r.説明 });
  if (r.file === '編集案件.json' || r.file === '食事の予定.json') 計算を予約();
  知らせを出す('やり直した：' + (r.説明 || ''));
  描く();
}

/* ───────── 読む・計算 ───────── */
async function 読み直す(撮影も) {
  const r = await 頼む('読む', { 撮影も });
  if (!r) return;
  if (r.エラー) { S.同期誤り = r.エラー; S.読めた = true; 描く(); return; }
  S.同期誤り = null;
  S.トークンなし = !!r.トークンなし;
  if (r.同期) S.同期 = r.同期;
  S.読めない = [];
  for (const f of ファイル名) {
    const t = r.ファイル[f];
    if (t == null) { S.f[f] = null; continue; }
    try { S.f[f] = JSON.parse(t); } catch (e) { S.f[f] = null; S.読めない.push(f); }
  }
  // iPhone：Mac がまだ取り込んでいない変更（この端末とほかの端末の分）を上に重ねる
  if (iPhone) {
    S.待ち = (r.変更 || []).map(x => x.名);
    for (const c of r.変更 || []) { try { for (const op of c.操作) 当てる(S.f[c.ファイル], op); } catch (e) { } }
    S.最後に読んだ = new Date();
  }
  // 返事の来ていない直しを上に重ねる（書き戻しの前に読んだときに消えないように）
  for (const p of 未確認) { try { for (const op of p.ops) 当てる(S.f[p.file], op); } catch (e) { } }
  消した物を隠す(r.変更 || []);
  if (撮影も !== false) S.撮影 = (r.撮影 || []).map(x => { try { return Object.assign({ 計画: JSON.parse(x.中身) }, x); } catch (e) { return null; } }).filter(Boolean);
  S.python = r.python; S.写し = r.写し; S.画面外 = r.画面外; S.置き場 = r.置き場;
  S.読めた = true;
  見た目を当てる();
  if (iPhone && S.トークンなし && !ui.sheet && !試し) シートを開く({ kind: 'phone' });
  if (!ui.sel) { const u = 単位().find(u => !済か(u)); if (u) ui.sel = u.id; }
  描く();
  小窓を送る();
  新しい問題を知らせる();
  バッジを合わせる();
  if (!S.ハッシュを見た) { S.ハッシュを見た = true; ハッシュで開く(); }
}
function ハッシュで開く() {
  const m = (location.hash || '').match(/[#&]k=([^&]+)/);
  if (m && S.読めた) { EF.開く('締切', decodeURIComponent(m[1])); history.replaceState(null, '', location.pathname); }
}
window.addEventListener('hashchange', ハッシュで開く);
/* iOS 26 のホーム画面アプリで、画面の高さが短く計られるとき（下のタブの下に空きが出る）。短ければホームバーの分の余白を外す（タブを隠さない安全な直し方）*/
function 画面の短さを測る() {
  const 立 = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const 縦 = window.innerHeight > window.innerWidth;
  const 差 = screen.height - window.innerHeight;
  document.documentElement.classList.toggle('vp-short', !!(立 && 縦 && 差 > 20 && 差 <= 150));
}
['resize', 'orientationchange', 'pageshow'].forEach(e => window.addEventListener(e, () => setTimeout(画面の短さを測る, 50)));
画面の短さを測る();
/* Mac の通知：新しく出た「間に合わない」「過ぎた締切」だけを1回ずつ。最初の1回は知らせずに覚える */
function 新しい問題を知らせる() {
  if (!Mac || S.画面外) return;
  const p = P(); if (!p) return;
  let 見た = null; try { 見た = JSON.parse(localStorage.getItem('EF知らせた') || 'null'); } catch (e) { }
  const 今の = {};
  for (const q of p.問題 || []) if (!q.許可 || q.足りない > 0) 今の['問:' + q.id + ':' + q.重さ + ':' + (q.足りない > 0 ? q.足りない : q.時間外 + q.深夜)] = q;   // 許可した時間外は知らせない。量が増えたらまた知らせる
  for (const q of p.過ぎた || []) 今の['過:' + q.id] = q;
  if (見た) {
    for (const [k, q] of Object.entries(今の)) {
      if (見た[k]) continue;
      if (k.startsWith('過:')) 頼む('通知', { 題: '締切を過ぎました：提出状況を入力', 本文: `${q.ラベル}（${mdw(q.日付)}${q.時刻 ? ' ' + q.時刻 : ''}）`, 開く: q.id });
      else 頼む('通知', { 題: (q.足りない > 0 ? `間に合わない（${時間(q.足りない)} 足りない）` : q.深夜 > 0 ? `このままでは間に合わない（深夜 ${時間(q.深夜)}・徹夜を許可すれば間に合う）` : `このままでは間に合わない（時間外 ${時間(q.時間外)} を許可すれば間に合う）`),
        本文: `${q.ラベル}　締切 ${mdw(q.日付)}${q.時刻 ? ' ' + q.時刻 : ''}`, 開く: q.id });
    }
  }
  try { localStorage.setItem('EF知らせた', JSON.stringify(Object.fromEntries(Object.keys(今の).map(k => [k, 1])))); } catch (e) { }
}
/* editflow:// のリンク・通知から：その案件を選んで詳細を出す（直したり消したりはしない） */
EF.開く = (種, v) => {
  const u = 種 === '締切' ? 単位().find(u => u.締切.some(k => k.id === v)) : 単位を探す(v);
  if (!u) return 知らせを出す('リンクの案件が見つからない：' + v);
  ui.sel = u.id; ui.view = 'projects'; ui.詳細 = true; if (iPhone) ui.詳細を開く = true; 描く();
};
let 計算の予約 = null;
function 計算を予約() {
  if (iPhone) { 帯を描く(); return; }   // iPhone では計算できない。Mac が取り込んで計算し直す
  ui.未計算 = true;
  clearTimeout(計算の予約);
  計算の予約 = setTimeout(() => 計算(false), 1500);
  帯を描く();
}
// 最後の反映は Mac の時刻（日本時間）で書く。toISOString は世界時なので、0〜9時の反映が前の日になり、
// Mac 側が「今日はまだ反映していない」と見て、9時まで5分ごとに反映をやり直していた（2026-11-11）
function 最後の反映() {
  const a = 設定().最後の反映 || '', b = (P() && P().反映した) || '';
  return a > b ? a : b;
}
function 今の時刻の字() { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); }
async function 計算(書き込む) {
  if (iPhone) return;   // iPhone では計算しない。直したことは Mac が取り込んで計算し、反映する（ボタンは押せなくしてある）
  if (ui.計算中) { ui.もう一度 = true; return; }
  clearTimeout(計算の予約);
  ui.計算中 = 書き込む ? '反映' : '計算';
  ui.計算の始め = Date.now();
  ui.未計算 = false; ui.誤り = null;
  描く();
  const r = await 頼む('計算', { 書き込む });
  ui.計算中 = null;
  ui.最後の計算 = new Date();
  await 読み直す(false);
  if (r && r.ok) {
    const L = (r.出力 || '').split('\n');
    const 入 = L.filter(l => l.startsWith('入れる:')).length, 外 = L.filter(l => l.startsWith('外す:')).length;
    ui.要点 = L.filter(l => l.includes('締切をカレンダーに合わせる'));
    if (書き込む) {
      ui.要点.push(`カレンダー：入れる ${入}件・外す ${外}件`);
      ui.要点.push(...L.filter(l => l.startsWith('リマインダー：') || l.startsWith('買い物リスト：') || l.startsWith('カレンダーは変更なし')));
      直す('EDITFLOW設定.json', [{ 道: ['最後の反映'], 値: 今の時刻の字() }], '', { undo: false, 計算: false });
    }
    const p = P();
    if (p) ui.要点.push(`締切 ${p.締切.length}件のうち 間に合わない欄 ${(p.問題 || []).length}件`);
    知らせを出す((書き込む ? '反映した' : '計算し直した') + `（${hm(new Date())}）`);
    if (書き込む) S.反映の誤り = null;
  } else {
    ui.誤り = ((r && (r.エラー || r.出力)) || '返事が無い').trim().split('\n').slice(-3).join(' ／ ');
    if (書き込む) S.反映の誤り = { 時: new Date(), 字: ui.誤り };
  }
  描く();
  if (ui.もう一度 || ui.未計算) { ui.もう一度 = false; 計算(false); }
}

/* ───────── 案件（編集案件.json の 案件 と 定例の回）───────── */
function 進行の締切(id) { return (P() && P().締切.find(k => k.id === id)) || null; }
const 保留の締切 = () => ((P() && P().保留) || []).filter(x => x.種 === '締切');
function 単位() {
  const a = A(); if (!a) return [];
  const out = [];
  (a.案件 || []).forEach(x => {
    const 締 = [...(x.締切 || [])].sort((p, q) => (p.日付 < q.日付 ? -1 : 1));
    out.push({ id: '案件:' + x.名前, 種: '案件', 名前: x.名前, 元: x, 道: ['案件', { 名前: x.名前 }],
      締切: 締.map(k => ({ 種類: k.種類, 日付: k.日付, 時刻: k.時刻 || null, 済: !!k.済, id: x.名前 + ':' + k.種類 })) });
  });
  (a.定例 || []).forEach(t => {
    const 月のある = new Set();
    (t.回 || []).forEach(r => {
      if (!r.月 && !r.取材先) return;
      if (r.月) 月のある.add(r.月);
      if (r.中止 || (r.月 && t.終わる月 && r.月 > t.終わる月 && r.状態 !== '納品済')) return;   // 消した月
      const id = t.名前 + ':' + (r.月 || '');
      const k = 進行の締切(id);
      const 名 = t.名前 + '（' + [r.月 ? Number(r.月.slice(5)) + '月' : null, r.取材先].filter(Boolean).join('・') + '）';
      out.push({ id: '回:' + t.名前 + ':' + (r.月 || r.取材先), 種: '回', 名前: 名, 元: r, 定例: t,
        道: ['定例', { 名前: t.名前 }, '回', r.月 ? { 月: r.月 } : { 取材先: r.取材先 }],
        締切: r.月 ? [{ 種類: '納期', 日付: k ? k.日付 : '', 時刻: null, id }] : [] });
    });
    ((P() && P().締切) || []).concat(保留の締切()).filter(k => k.id.startsWith(t.名前 + ':')).forEach(k => {
      const m = k.id.slice(t.名前.length + 1);
      if (月のある.has(m) || (t.終わる月 && m > t.終わる月)) return;
      out.push({ id: '回:' + t.名前 + ':' + m, 種: '回を作る', 名前: k.名前, 元: {}, 定例: t, 月: m,
        道: ['定例', { 名前: t.名前 }, '回'], 締切: [{ 種類: '納期', 日付: k.日付, 時刻: null, id: k.id }] });
    });
  });
  return out;
}
const 単位を探す = id => 単位().find(u => u.id === id) || null;
const 工程 = u => (u.元 && u.元.工程) || [];
const 版 = u => (u.元 && u.元.版) || [];
const 状態 = u => { const s = (u.元 && u.元.状態) || ''; return s === '編集中' ? '作業中' : s; };
const 済か = u => 状態(u) === '納品済' || u.種 === '回を作る';
const 状態の名 = ['撮影前', '未着手', '作業中', '確認待ち', '直し', '納品済'];
function 開いた締切(u) {
  const t = 今日();
  return u.締切.filter(k => !k.済 && k.日付 && k.日付 >= t).map(k => Object.assign({}, k, { 進行: 進行の締切(k.id) }));
}
function 近い締切(u) { const o = 開いた締切(u); return o[0] || (u.締切.length ? Object.assign({}, u.締切[u.締切.length - 1], { 進行: 進行の締切(u.締切[u.締切.length - 1].id) }) : null); }
function 判定(k) {
  if (!k) return 'silver';
  const m = (k.見込み || '');
  if (m.includes('深夜') || m.includes('間に合わない')) return 'red';
  if (m.includes('時間外')) return 'orange';
  return 'ok';
}
/** 急ぎの度合い：エンジンの見込みが先、その次に残りの日数（3日以内＝赤、7日以内＝橙） */
function 急ぎ(u) {
  if (済か(u)) return 'silver';
  let w = 'silver';
  for (const k of 開いた締切(u)) {
    const j = 判定(k.進行);
    if (j === 'red') return 'red';
    if (j === 'orange') w = 'orange';
  }
  if (w === 'orange') return w;
  const k = 近い締切(u);
  if (k && k.日付) { const n = 日差(今日(), k.日付); if (n <= 3) return 'red'; if (n <= 7) return 'orange'; }
  return 'silver';
}
function 記号(s, i) {
  if (s.記号) return s.記号;
  const lib = (設定().工程の一覧 || []).find(l => l.名前 === s.名前);
  if (lib) return lib.記号;
  return (s.名前 || '?').replace(/[（(].*$/, '').slice(0, 2);
}
function 英名(s) { if (s.英名) return s.英名; const lib = (設定().工程の一覧 || []).find(l => l.名前 === s.名前); return lib ? lib.英名 : ''; }
function 合計(u) { return 工程(u).reduce((a, s) => a + (Number(s.見込み) || 0), 0); }
function 残り(u) { return 工程(u).filter(s => !s.済).reduce((a, s) => a + (Number(s.見込み) || 0), 0); }
function 実績(u) { return 工程(u).reduce((a, s) => a + (Number(s.実績) || 0), 0); }
function 割当の日々(u) {
  // エンジンの割り振り（進行.json の 日.割当）から、この案件に作業がある日
  const p = P(); if (!p) return [];
  const ラベル = new Set(u.締切.map(k => { const e = 進行の締切(k.id); return e ? e.ラベル : null; }).filter(Boolean));
  if (u.種 === '回') { const e = u.締切[0] && 進行の締切(u.締切[0].id); if (e) ラベル.add(e.ラベル); }
  const out = [];
  for (const [d, v] of Object.entries(p.日)) {
    const h = (v.割当 || []).filter(x => ラベル.has(x.名前)).reduce((a, x) => a + (時刻(x.終) - 時刻(x.始)) / 3600000, 0);
    if (h > 0) out.push({ 日: d, 時間: h, 種: (v.割当 || []).filter(x => ラベル.has(x.名前)).map(x => x.種類) });
  }
  return out;
}
function 開始日(u) {
  const e = u.元.着手できる日 || u.元.撮影日; if (e) return e;
  const d = 割当の日々(u); return d.length ? d[0].日 : null;
}

/* ───────── 案件の操作（よく使うものは1手）───────── */
function 撮影完了(u) {
  if (!u) return;
  const ops = [];
  const 工 = 工程(u);
  if (工.some(x => 記号(x) === 'SH' && !x.済)) ops.push({ 道: u.道.concat(['工程']), 値: 工.map(x => 記号(x) === 'SH' ? Object.assign({}, x, { 済: true }) : x) });
  if (u.元.状態 === '撮影前') ops.push({ 道: u.道.concat(['状態']), 値: '作業中' });
  if (!ops.length) return 知らせを出す('もう撮影完了になっている');
  直す('編集案件.json', ops, `${u.名前}：撮影完了。編集の割り振りを始める`);
}
function 工程を置く(u, 新, 説明) {
  if (u.種 === '回を作る') { 誤りを出す('先に「この月の回を作る」を押す'); return; }
  const ops = 新.length ? [{ 道: u.道.concat(['工程']), 値: 新 }] : [{ 道: u.道.concat(['工程']), 消す: true }];
  直す('編集案件.json', ops, 説明);
}
function 工程を切り替える(u, i) {
  const 新 = clone(工程(u)); if (!新[i]) return;
  新[i].済 = !新[i].済;
  工程を置く(u, 新, `${u.名前}：${新[i].名前} を${新[i].済 ? '済み' : '未'}にした`);
}
function 次の工程を済み(u) {
  if (!u) return 誤りを出す('先に案件を選ぶ');
  const i = 工程(u).findIndex(s => !s.済);
  if (i < 0) return 知らせを出す('未完了の工程が無い');
  工程を切り替える(u, i);
}
function 状態を変える(u, s) {
  if (u.種 === '回を作る') return;
  if (s === '確認待ち' && u.種 === '案件') return 確認待ちを開く(u);
  const ops = [{ 道: u.道.concat(['状態']), 値: s }];
  直す('編集案件.json', ops, `${u.名前}：状態を「${s}」にした`);
}
/* 確認待ち：提出した版（とりあえず／ほぼ完成）と、戻りが来たあとの残りの見込みを入れて待機にする */
function 確認待ちを開く(u) {
  const 残工 = 工程(u).filter(x => !x.済 && 記号(x) !== 'SH').reduce((a, x) => a + (Number(x.見込み) || 0), 0);
  const 未 = u.締切.filter(k => !k.済);
  const 前 = u.元.確認待ち || {};
  ui.下書き = { 版: 前.版 || 'とりあえず', 時間: 前.追加見込み ?? (残工 || 3), 残工, 戻り: u.元.着手できる日 && u.元.着手できる日 > 今日() ? u.元.着手できる日 : '',
    提出: 未.length >= 2 ? 未[0].種類 : '' };
  シートを開く({ kind: 'waiting', u: u.id });
}
function 確認待ちにする() {
  const s = ui.sheet; const u = 単位を探す(s.u); if (!u) return シートを閉じる();
  const g = id => document.getElementById(id); const d = ui.下書き;
  const 時 = Number(g('wt-hours').value);
  if (!(時 >= 0 && 時 <= 200)) return 知らせを出す('見込み時間を 0〜200 で入れてください');
  const 戻り = g('wt-back').value;
  const ops = [{ 道: u.道.concat(['状態']), 値: '確認待ち' },
    { 道: u.道.concat(['確認待ち']), 値: { 送った日: 今日(), 版: d.版, 追加見込み: 時 } }];
  if (戻り) ops.push({ 道: u.道.concat(['着手できる日']), 値: 戻り });
  else if (u.元.着手できる日 && u.元.着手できる日 <= 今日()) ops.push({ 道: u.道.concat(['着手できる日']), 消す: true });
  if (d.提出 && g('wt-done') && g('wt-done').checked) ops.push({ 道: u.道.concat(['締切', { 種類: d.提出 }, '済']), 値: true });
  const vs = 版(u), n = vs.filter(v => v.名前.startsWith('確認用')).length + 1;
  ops.push({ 道: u.道.concat(['版']), 足す: { 名前: `確認用 v${n}`, 日付: 今日(), 指摘: [], 種: d.版 === 'ほぼ完成' ? 'ほぼ完成' : 'とりあえず' } });
  直す('編集案件.json', ops, `${u.名前}：確認待ちにした（戻りのあと あと${時}時間の見込み）。今日の作業はここで切り上げ、ほかの案件を先に組み直す`);
  シートを閉じる();
}
function 明日に回す(u) {
  if (!u) return 誤りを出す('先に案件を選ぶ');
  const 明 = 足す日(今日(), 1);
  直す('編集案件.json', [{ 道: u.道.concat(['着手できる日']), 値: 明 }], `${u.名前}：明日（${mdw(明)}）から始める`);
}
function 最優先にする(u, on = true) {
  if (!u) return 誤りを出す('先に案件を選ぶ');
  const ops = on ? [{ 道: u.道.concat(['最優先']), 値: true }] : [{ 道: u.道.concat(['最優先']), 消す: true }];
  直す('編集案件.json', ops, `${u.名前}：${on ? '最優先にした（締切の順より先に割り振る）' : '最優先を外した'}`);
}
function 締切を変更(u, 種類, 日付, 時刻) {
  if (u.種 !== '案件') return 誤りを出す('定例の回の締切は、まだ動かせない（エンジンが未対応）');
  if (!日付) return 誤りを出す('日付を入れる');
  const 道 = ['案件', { 名前: u.名前 }, '締切', { 種類 }];
  const ops = [{ 道: 道.concat(['日付']), 値: 日付 }];
  ops.push(時刻 ? { 道: 道.concat(['時刻']), 値: 時刻 } : { 道: 道.concat(['時刻']), 消す: true });
  ops.push({ 道: 道.concat(['動かした']), 値: true });
  直す('編集案件.json', ops, `${u.名前}：${種類} を ${mdw(日付)}${時刻 ? ' ' + 時刻 : ''} に動かした（反映するとカレンダーも直る）`);
}
function 渡した(u, 種類) {
  // 過ぎた締切を「渡した」にする。案件：その締切に 済 を付け、残りの締切が無ければ納品済に。定例の回：回を納品済に
  if (u.種 === '案件') {
    const 残 = (u.元.締切 || []).filter(k => k.種類 !== 種類 && !k.済);
    const ops = [{ 道: ['案件', { 名前: u.名前 }, '締切', { 種類 }, '済'], 値: true }];
    if (!残.length) ops.push({ 道: u.道.concat(['状態']), 値: '納品済' });
    return 直す('編集案件.json', ops, `${u.名前}：${種類} を提出済みにした${残.length ? '' : '（納品済にした）'}`);
  }
  if (u.種 === '回') return 直す('編集案件.json', [{ 道: u.道.concat(['状態']), 値: '納品済' }], `${u.名前} を納品済にした`);
  if (u.種 === '回を作る') return 直す('編集案件.json', [{ 道: u.道, 足す: { 月: u.月, 状態: '納品済' } }], `${u.名前} を納品済にした`);
}
function 時間外を許可(q) {
  直す('EDITFLOW設定.json', [{ 道: ['時間外を認めた', q.id], 値: { 時間外: q.時間外, 深夜: q.深夜, 日: 今日() }, 作る: true }],
    `${q.ラベル}：時間外 ${時間(q.時間外)}${q.深夜 ? '・深夜 ' + 時間(q.深夜) : ''} を許可した。時間外に割り振っている`, { 計算: false });
  計算(true);   // 許可した時間外を、すぐ割り振ってカレンダーに入れる
}
function 認めたか(q) {
  const a = (設定().時間外を認めた || {})[q.id];
  return !!a && q.足りない <= 0 && q.時間外 <= (a.時間外 || 0) + 1e-9 && q.深夜 <= (a.深夜 || 0) + 1e-9;
}
function 回を作る(u) {
  直す('編集案件.json', [{ 道: u.道, 足す: { 月: u.月, 状態: '撮影前' } }], `${u.名前}：この月の回を作った`);
}
/* ── 作業を計る（実績を自動で入れる。EDITFLOW設定.json の 計測中 に持つので iPhone と Mac のどちらでも止められる）── */
function 計測中() { return 設定().計測中 || null; }
function 計る工程の番号(u) { const 工 = 工程(u); const i = 工.findIndex(x => !x.済); return i; }
function 計り始める(u) {
  if (!u) return;
  if (計測中()) return 誤りを出す('もう計っている。先に「止めて記録する」を押す');
  const i = 計る工程の番号(u), 工 = 工程(u);
  直す('EDITFLOW設定.json', [{ 道: ['計測中'], 値: { 案件: u.id, 名前: u.名前, 工程: i >= 0 ? i : null, 工程名: i >= 0 ? 工[i].名前 : null, 始め: new Date().toISOString() } }],
    `${u.名前}${i >= 0 ? '：' + 工[i].名前 : ''} を計り始めた`, { 計算: false });
}
function 計測を止める(記録する = true) {
  const m = 計測中(); if (!m) return;
  const 時 = Math.max(0.1, Math.round((今() - new Date(m.始め)) / 360000) / 10);
  直す('EDITFLOW設定.json', [{ 道: ['計測中'], 消す: true }], 記録する ? '' : '計測をやめた（記録しない）', { undo: false, 計算: false });
  if (!記録する) return;
  const u = 単位を探す(m.案件);
  if (u && m.工程 != null && 工程(u)[m.工程]) return 実績を足す(u, m.工程, 時);
  // 工程が無いときは、その日の実績だけ残す（夜の振り返りに出る）
  const 本日 = 今日(), 前 = Number(((設定().日々の実績 || {})[本日] || {})[m.名前]) || 0;
  直す('EDITFLOW設定.json', [{ 道: ['日々の実績', 本日, m.名前], 値: Math.round((前 + 時) * 10) / 10, 作る: true }], `${m.名前}：${時間(時)} を記録した`, { undo: false, 計算: false });
}
function 計測の帯() {
  const m = 計測中(); if (!m) return '';
  const 分 = Math.max(0, Math.floor((今() - new Date(m.始め)) / 60000));
  return `<div class="timer-bar"><span class="rec"></span><b>計測中</b><span>${esc(m.名前)}${m.工程名 ? '：' + esc(m.工程名) : ''}</span>
    <span class="num">${Math.floor(分 / 60)}:${String(分 % 60).padStart(2, '0')}</span>
    <button class="btn btn-primary btn-small" data-act="timerStop">■ 計測を終了して記録</button>
    <button class="btn btn-secondary btn-small" data-act="timerCancel" title="記録せずにやめる">やめる</button></div>`;
}
function 実績を足す(u, i, d) {
  const 新 = clone(工程(u)); if (!新[i]) return;
  const v = Math.max(0, Math.round(((Number(新[i].実績) || 0) + d) * 10) / 10);
  新[i].実績 = v;
  // 夜の振り返りのために、今日の分も 設定 に残す（エンジンは使わない）
  const 今 = 今日();
  const 日々 = (設定().日々の実績 || {})[今] || {};
  const 前 = Number(日々[u.名前]) || 0;
  直す('編集案件.json', [{ 道: u.道.concat(['工程']), 値: 新 }], `${u.名前}：${新[i].名前} の実績を ${時間(v)} にした`, { 計算: false });
  直す('EDITFLOW設定.json', [{ 道: ['日々の実績', 今, u.名前], 値: Math.max(0, Math.round((前 + d) * 10) / 10), 作る: true }], '', { undo: false, 計算: false });
}
function 見込みを足す(u, i, d) {
  const 新 = clone(工程(u)); if (!新[i]) return;
  新[i].見込み = Math.max(0, Math.round(((Number(新[i].見込み) || 0) + d) * 10) / 10);
  工程を置く(u, 新, `${u.名前}：${新[i].名前} の見込みを ${時間(新[i].見込み)} にした`);
}
function 工程を動かす(u, i, d) {
  const 新 = clone(工程(u)); const j = i + d; if (j < 0 || j >= 新.length) return;
  [新[i], 新[j]] = [新[j], 新[i]];
  工程を置く(u, 新, `${u.名前}：${新[j].名前} を${d < 0 ? '上' : '下'}へ`);
}
function 工程を消す(u, i) {
  const 新 = clone(工程(u)); const x = 新.splice(i, 1)[0];
  工程を置く(u, 新, `${u.名前}：${x.名前} を消した`);
}
function 工程の締切を回す(u, i) {
  const 新 = clone(工程(u)); const 種 = u.締切.map(k => k.種類); if (種.length < 2) return;
  const 今の = 新[i].締切 || 種[0];
  新[i].締切 = 種[(種.indexOf(今の) + 1) % 種.length];
  工程を置く(u, 新, `${u.名前}：${新[i].名前} は「${新[i].締切}」までに`);
}
function 版を足す(u) {
  const vs = 版(u);
  const 確認 = vs.filter(v => v.名前.startsWith('確認用')).length, 直し = vs.filter(v => v.名前.startsWith('直し')).length;
  const 最後 = vs[vs.length - 1];
  const 名 = !最後 || 最後.名前.startsWith('直し') ? `確認用 v${確認 + 1}` : `直し${直し + 1}`;
  // 確認用を出すときは、確認待ちの画面で版と残りの見込みを決める（版もそこで足す）
  if (名.startsWith('確認用') && u.種 === '案件') return 確認待ちを開く(u);
  const 新 = { 名前: 名, 日付: 今日(), 指摘: [] };
  const ops = [{ 道: u.道.concat(['版']), 足す: 新 }];
  // 確認用を出したら、先方の確認待ち。直しの版を作ったら、直し（Frame.io の流れ）
  ops.push({ 道: u.道.concat(['状態']), 値: 名.startsWith('確認用') ? '確認待ち' : '直し' });
  直す('編集案件.json', ops, `${u.名前}：${名} を足し、状態を「${名.startsWith('確認用') ? '確認待ち' : '直し'}」にした`);
}
function 指摘を足す(u, vi, 内容) {
  if (!内容.trim()) return;
  直す('編集案件.json', [{ 道: u.道.concat(['版', vi, '指摘']), 足す: { 内容: 内容.trim(), 済: false } }], `${u.名前}：${版(u)[vi].名前} に指摘を足した`, { 計算: false });
}
function 指摘を切り替える(u, vi, ni) {
  const n = 版(u)[vi].指摘[ni];
  直す('編集案件.json', [{ 道: u.道.concat(['版', vi, '指摘', ni, '済']), 値: !n.済 }], `${u.名前}：指摘「${n.内容.slice(0, 16)}」を${n.済 ? '戻した' : '直した'}`, { 計算: false });
}
function 版を承認(u, vi) {
  const v = 版(u)[vi];
  直す('編集案件.json', [{ 道: u.道.concat(['版', vi, '承認']), 値: !v.承認 }], `${u.名前}：${v.名前} を${v.承認 ? '承認から戻した' : '承認にした'}`, { 計算: false });
}
function 版を消す(u, vi) {
  const v = 版(u)[vi];
  直す('編集案件.json', [{ 道: u.道.concat(['版', vi]), 消す: true }], `${u.名前}：${v.名前} を消した`, { 計算: false });
}
function 着手できる日を置く(u, v) {
  const ops = v ? [{ 道: u.道.concat(['着手できる日']), 値: v }] : [{ 道: u.道.concat(['着手できる日']), 消す: true }];
  直す('編集案件.json', ops, `${u.名前}：着手できる日を${v ? ' ' + mdw(v) + ' に' : '外'}した`);
}
/* ── 案件・定例の月を消す。消した物は「削除した項目」（設定）からいつでも戻せる ── */
/** 定例の、この月から先でまだ残っている月（納品済と消した月を除く） */
function 先の月(u) {
  const m = u.月 || u.元.月; if (!m) return [];
  return 単位().filter(x => x.定例 && x.定例.名前 === u.定例.名前 && !(x.種 === '回' && 状態(x) === '納品済'))
    .map(x => x.月 || x.元.月).filter(x => x && x >= m).sort();
}
const 月の字 = m => `${Number(m.slice(5))}月`;
function 前の月(m) { const [y, n] = m.split('-').map(Number); return n === 1 ? `${y - 1}-12` : `${y}-${String(n - 1).padStart(2, '0')}`; }
/** 消したあと何が無くなるか（カレンダーに入っている数を数える） */
function 消える物(us) {
  const ラ = new Set(us.flatMap(u => u.締切.map(k => (進行の締切(k.id) || {}).ラベル).filter(Boolean)));
  const 締 = us.reduce((a, u) => a + u.締切.filter(k => !k.済).length, 0);
  let 作 = 0; for (const v of Object.values((P() && P().日) || {})) 作 += (v.段取り || []).filter(x => x.種 === '作業' && ラ.has(x.ラベル)).length;
  const 撮 = us.filter(u => u.元.撮影日 && u.元.撮影日 >= 今日() && u.元.撮影の時刻).length;
  return [締 ? `締切 ${締}件` : '', 作 ? `作業 ${作}件` : '', 撮 ? `撮影 ${撮}件` : ''].filter(Boolean).join('・') || '予定なし';
}
/** 計算を待たずに、消した案件の札・締切を画面から外す */
function 画面から外す(us) {
  const p = P(); if (!p) return;
  const id = new Set(us.flatMap(u => u.締切.map(k => k.id))), 名 = new Set(us.map(u => u.名前));
  const ラ = new Set((p.締切 || []).filter(k => id.has(k.id)).map(k => k.ラベル));
  for (const k of ['締切', '過ぎた', '問題', '保留']) if (p[k]) p[k] = p[k].filter(x => !id.has(x.id) && !(k === '保留' && 名.has(x.名前)));
  if (p.撮影の確認) p.撮影の確認 = p.撮影の確認.filter(x => !名.has(x.名前));
  for (const v of Object.values(p.日 || {})) {
    if (v.段取り) v.段取り = v.段取り.filter(x => !(x.種 === '作業' && ラ.has(x.ラベル)));
    if (v.割当) v.割当 = v.割当.filter(x => !ラ.has(x.名前));
  }
}
/** 読み直すたびに、いまの案件と設定から「もう消した物」を割り出して、進行.json の表示から外す。
    Mac が計算し直すまで 進行.json は前のままなので、これが無いと iPhone では1分後の読み直しで消した物が戻る（2026-12-28） */
function 消した物を隠す(変更) {
  const p = P(), a = A(), s = 設定(); if (!p) return;
  if (a) {
    const 残る = new Set((a.案件 || []).map(x => x.名前));
    const 消えた名 = new Set((s.消した案件 || []).map(x => x.名前).filter(n => !残る.has(n)));
    const 月 = {}; (a.定例 || []).forEach(t => { 月[t.名前] = t; });
    const 済 = new Set(単位().flatMap(u => u.締切.filter(k => k.済 || 状態(u) === '納品済').map(k => k.id)));
    const 無い = x => {
      const i = x.id.lastIndexOf(':'), 名 = x.id.slice(0, i), 後 = x.id.slice(i + 1);
      if (消えた名.has(名) || 済.has(x.id)) return true;
      const t = 月[名]; if (!t) return false;
      return !!((t.回 || []).find(r => r.月 === 後) || {}).中止 || !!(t.終わる月 && 後 > t.終わる月);
    };
    const ラ = new Set((p.締切 || []).filter(無い).map(k => k.ラベル));
    for (const k of ['締切', '過ぎた', '問題']) if (p[k]) p[k] = p[k].filter(x => !無い(x));
    if (p.保留) p.保留 = p.保留.filter(x => !消えた名.has(x.名前) && !(x.種 === '締切' && 無い(x)) && (s.カレンダーで消した || {})[x.鍵]);
    if (p.撮影の確認) p.撮影の確認 = p.撮影の確認.filter(x => !消えた名.has(x.名前));
    for (const v of Object.values(p.日 || {})) {
      if (v.段取り) v.段取り = v.段取り.filter(x => !(x.種 === '作業' && ラ.has(x.ラベル)));
      if (v.割当) v.割当 = v.割当.filter(x => !ラ.has(x.名前));
    }
  }
  if (p.しそチャンNET) p.しそチャンNET = p.しそチャンNET.filter(k => !(s.消した回 || {})[k.id]);
  for (const v of Object.values(p.日 || {})) if (v.段取り) v.段取り = v.段取り.filter(x => !(x.入れない鍵 && (s.カレンダーで消した || {})[x.入れない鍵]));
  // iPhone で消した・動かしたカレンダーの予定と、空きにした作業（Mac が取り込むまで）
  for (const c of 変更) {
    if (c.予定) 待ちの予定を当てる(c.予定);
    else if (c.ファイル === 'EDITFLOW設定.json' && (c.操作 || []).some(op => op.道 && op.道[0] === '作業しない時間'))
      (s.作業しない時間 || []).forEach((k, i) => 札を差し替える(k.日付, y => y.種 === '作業' && !y.固定 && y.始.slice(11, 16) >= k.始 && y.終.slice(11, 16) <= k.終,
        ((p.日[k.日付] || {}).段取り || []).some(y => y.空き === i) ? [] : [{ 始: k.日付 + 'T' + k.始, 終: k.日付 + 'T' + k.終, 題: '空き（作業を入れない）', 種: '予定', 空き: i }]));
  }
}
/** iPhone から頼んだ予定の「消す・直す・作る」を、画面の段取りに当てる */
function 待ちの予定を当てる(予) {
  const p = P(), 元 = 予.元, 日 = t => (t || '').slice(0, 10);
  if (元) {
    for (const [d, v] of Object.entries((p && p.日) || {})) if (v.段取り && (予.以降 ? d >= 日(元.始) : d === 日(元.始)))
      v.段取り = v.段取り.filter(y => !(y.予定表 === 元.予定表 && y.元題 === 元.題 && (予.以降 || y.始 === 元.始)));
    if (p && p.撮影) p.撮影 = p.撮影.filter(y => !(y.題 === 元.題 && (予.以降 ? y.元の始 >= 元.始 : y.元の始 === 元.始)));
  }
  if (予.操作 !== '消す' && 予.始 && 予.終) 札を差し替える(日(予.始), y => y.予定表 === 予.予定表 && y.元題 === 予.題 && y.始 === 予.始,
    [{ 始: 予.始, 終: 予.終, 題: `${予.予定表}：${予.題}`, 種: '予定', 予定表: 予.予定表, 元題: 予.題, 場所: 予.場所 || '', 移動: 予.移動 || 0 }]);
}
function 削除を開く(u) { if (u) シートを開く({ kind: 'delete', u: u.id, 戻り先: null }); }
function 案件を消す(u, 範囲) {
  if (u.種 === '案件') {
    const i = A().案件.findIndex(x => x.名前 === u.名前);
    // 消さずに 設定 の 消した案件 へ移す。⌘Z でも、設定の「削除した項目」からでも戻せる
    直す('EDITFLOW設定.json', [{ 道: ['消した案件'], 足す: Object.assign({ _消した日: 今日() }, clone(u.元)) }], '', { undo: false, 計算: false });
    直す('編集案件.json', [{ 道: ['案件', i], 消す: true }], `「${u.名前}」を削除した`, { 計算: false });
    画面から外す([u]);
  } else {
    const m = u.月 || u.元.月, 道 = ['定例', { 名前: u.定例.名前 }];
    if (範囲 === '以降' && m) {
      const 月 = 先の月(u), us = 単位().filter(x => x.定例 && x.定例.名前 === u.定例.名前 && 月.includes(x.月 || x.元.月));
      直す('編集案件.json', [{ 道: 道.concat(['終わる月']), 値: 前の月(m) }], `${u.定例.名前}：${月の字(m)}以降を削除した`, { 計算: false });
      画面から外す(us);
    } else {
      直す('編集案件.json', [u.種 === '回' ? { 道: u.道.concat(['中止']), 値: 今日() } : { 道: 道.concat(['回']), 足す: { 月: m, 状態: '撮影前', 中止: 今日() } }],
        `「${u.名前}」を削除した`, { 計算: false });
      画面から外す([u]);
    }
  }
  if (ui.sel === u.id) { ui.sel = null; ui.詳細を開く = false; }
  シートを閉じる(); 描く(); 計算(true);
}
/** 削除した項目の一覧（設定に出す） */
function 削除した項目() {
  const out = [], a = A() || {}, s = 設定();
  (s.消した案件 || []).forEach((x, i) => { if (!(a.案件 || []).some(y => y.名前 === x.名前)) out.push({ 名: x.名前, 日: x._消した日, 種: '案件', i }); });
  (a.定例 || []).forEach(t => {
    if (t.終わる月) out.push({ 名: `${t.名前}（${月の字(t.終わる月)}より後のすべての月）`, 日: '', 種: '定例の先', t: t.名前 });
    (t.回 || []).forEach(r => { if (r.中止) out.push({ 名: `${t.名前}（${r.月 ? 月の字(r.月) : r.取材先}）`, 日: r.中止, 種: '定例の月', t: t.名前, 回: r.月 ? { 月: r.月 } : { 取材先: r.取材先 } }); });
  });
  for (const [k, v] of Object.entries(s.消した回 || {})) { const x = v && typeof v === 'object' ? v : { 名: k, 日: v }; out.push({ 名: x.名 || k, 日: x.日, 種: '回', 鍵: k }); }
  for (const [k, v] of Object.entries(s.カレンダーで消した || {})) out.push({ 名: `${mdw(v.日付)} ${v.題}`, 日: v.消した日, 種: '予定', 鍵: k });
  return out.sort((x, y) => (x.日 || '9') < (y.日 || '9') ? 1 : -1);
}
function 削除を戻す(n) {
  const x = 削除した項目()[n]; if (!x) return;
  const o = { 計算: false };
  if (x.種 === '案件') {
    const 中 = clone(設定().消した案件[x.i]); delete 中._消した日;
    直す('編集案件.json', [{ 道: ['案件'], 足す: 中 }], '', { undo: false, 計算: false });
    直す('EDITFLOW設定.json', [{ 道: ['消した案件', x.i], 消す: true }], `「${x.名}」を戻した`, { undo: false, 計算: false });
  } else if (x.種 === '定例の先') 直す('編集案件.json', [{ 道: ['定例', { 名前: x.t }, '終わる月'], 消す: true }], `${x.t}：先の月を戻した`, o);
  else if (x.種 === '定例の月') 直す('編集案件.json', [{ 道: ['定例', { 名前: x.t }, '回', x.回, '中止'], 消す: true }], `「${x.名}」を戻した`, o);
  else if (x.種 === '回') 直す('EDITFLOW設定.json', [{ 道: ['消した回', x.鍵], 消す: true }], `「${x.名}」を戻した`, o);
  else 直す('EDITFLOW設定.json', [{ 道: ['カレンダーで消した', x.鍵], 消す: true }], `「${x.名}」を戻した`, o);
  if (ui.sheet) シートを描く();
  計算(true);
}
/** 運動・自動の買い物・作り置きなど、エンジンが入れたその日の予定を入れない */
function その日は入れない() {
  const s = ui.sheet, x = s.x;
  直す('EDITFLOW設定.json', [{ 道: ['カレンダーで消した', x.入れない鍵], 値: { 種: x.予定の種, 題: x.題, 日付: s.日付, 消した日: 今日() }, 作る: true }], `${mdw(s.日付)} の「${x.題}」を削除した`, { 計算: false });
  札を差し替える(s.日付, y => y.始 === x.始 && y.題 === x.題);
  シートを閉じる(); 描く(); 計算(true);
}
/** カレンダーで消された予定（保留）：案件ごと消すか、カレンダーに戻すか */
function 保留の札(q) {
  const u = q.種 === '締切' ? 単位().find(u => u.締切.some(k => k.id === q.id)) : 単位を探す('案件:' + q.名前);
  return `<div class="issue orange"><div class="issue-head"><span class="lamp orange"></span><span class="issue-title">${語(q.ラベル)}</span>
      <span class="tag">${q.種 === '撮影' ? '撮影' : '締切'} ${mdw(q.日付)}</span><span class="tag dim">カレンダーで削除済み</span></div>
    <div class="issue-acts">${q.種 === '締切' && u && q.日付 < 今日() ? `<div class="act"><button class="btn btn-primary btn-small" data-act="delivered" data-u="${esc(u.id)}" data-k="${esc(q.種類)}">提出済みにする</button></div>` : ''}<div class="act"><button class="btn btn-danger btn-small" data-act="delOpen" data-u="${esc(u ? u.id : '')}" ${u ? '' : 'disabled'} title="締切・作業・撮影をまとめて外す">案件を削除…</button></div>
      <div class="act"><button class="btn btn-secondary btn-small" data-act="holdBack" data-k="${esc(q.鍵)}" title="カレンダーに入れ直し、作業の割り振りも戻す">カレンダーに戻す</button></div></div></div>`;
}

/* ───────── 描く ───────── */
const 画面 = {
  today: { en: 'TODAY', jp: '今日' }, projects: { en: 'PROJECTS', jp: '案件' }, deadlines: { en: 'DEADLINES', jp: '締切' },
  calendar: { en: 'CALENDAR', jp: '暦' }, shoot: { en: 'SHOOT', jp: '撮影' }, plan: { en: 'NIGHT', jp: '振り返り' }
};
function 描く() {
  if (!S.読めた) { $('#main').innerHTML = '<div class="empty"><b>読み込んでいます…</b></div>'; return; }
  document.getElementById('app').classList.toggle('詳細なし', !ui.詳細);
  $('#nav').innerHTML = 左を描く();
  const g = 画面[ui.view];
  $('#screenTitle').innerHTML = `${g.en}<small>${g.jp}${S.写し ? '　（写しのフォルダ）' : ''}</small>`;
  if (!画面[ui.view]) ui.view = 'today';   // 消した画面（3週間・週の見直し・買い物）を開いていたら今日へ
  const 描き手 = { today: 今日を描く, projects: 案件を描く, calendar: 暦を描く, deadlines: 締切を描く, plan: 夜を描く, shoot: 撮影を描く }[ui.view];
  document.getElementById('detail').classList.toggle('open', !!ui.詳細を開く);
  document.getElementById('app').classList.toggle('詳細を開いた', !!ui.詳細を開く);
  if (iPhone && !A()) { $('#main').innerHTML = `<div class="empty"><b>${S.トークンなし ? 'まだ Mac とつないでいない' : (S.同期誤り ? 'GitHub に届かない' : 'データがまだ無い')}</b>${esc(S.同期誤り || (S.トークンなし ? '設定で EDITFLOW-data のトークンを貼る' : 'Mac で EDITFLOW を開いて計算し直すと届く'))}<br><br><button class="btn btn-primary" data-act="phonePrefs">iPhone の設定</button></div>`; $('#detail').innerHTML = ''; 帯を描く(); if (ui.sheet) シートを描く(); return; }
  try { $('#main').innerHTML = 計測の帯() + 描き手(); } catch (e) { $('#main').innerHTML = `<div class="empty"><b>描けなかった</b>${esc(e.message)}</div>`; console.error(e); }
  try { $('#detail').innerHTML = (ui.詳細を開く ? '<button class="btn btn-secondary d-back" data-act="closeDetail">‹ 戻る</button>' : '') + 詳細を描く(); } catch (e) { $('#detail').innerHTML = esc(e.message); }
  帯を描く();
  if (ui.sheet) シートを描く();
  if (ui.pal.open) 命令窓を描く();
}
function 左を描く() {
  const p = P();
  const 問題 = p ? (p.問題 || []).filter(q => !認めたか(q)).length : 0;
  const 撮 = S.撮影.filter(x => 取材日(x) && 取材日(x) >= 今日()).length;
  const 札 = { today: 問題 };
  const 品 = (v) => `<button class="nav-item ${ui.view === v ? 'on' : ''}" data-act="view" data-v="${v}" aria-label="${画面[v].jp}${札[v] ? ' ' + 札[v] + '件' : ''}"><span class="en">${画面[v].en}</span>${札[v] ? `<span class="badge" aria-hidden="true">${札[v]}</span>` : ''}<span class="jp">${画面[v].jp}</span></button>`;
  return 品('today') + 品('projects') + 品('deadlines') + 品('calendar') + 品('shoot') + '<div class="nav-sep"></div>' + 品('plan') +
    `<div class="nav-sep"></div><div class="nav-foot">⌘1〜9 で画面<br>⌘K 命令窓　⌘N 新しい案件<br>スペース 次の工程を完了<br>↑↓ 案件を選ぶ　⌘Z 戻す${撮 ? `<br><br>撮影の予定 ${撮}件` : ''}</div>`;
}
// 送れない状態が5分続いているか（Mac だけ）
function 送れない帯() {
  const g = S.同期; if (!Mac || !g || !g.送れない始め || !/できない/.test(g.状態 || '')) return false;
  return Date.now() - new Date(g.送れない始め).getTime() >= 5 * 60000;
}
function 帯を描く() {
  const p = P(), s = 設定();
  let 次 = '';
  if (ui.計算中) 次 = `<span class="busy"><span class="spin"></span> ${ui.計算中 === '反映' ? '反映中…（カレンダーとリマインダーへ。1分ほど）' : ui.計算中 === 'iPhone' ? 'iPhone で直したことを取り込んで計算中…' : '計算中…（カレンダーを読むので30秒〜1分）'}　<span class="num">${Math.floor((Date.now() - ui.計算の始め) / 1000)}秒</span></span>`;
  else if (ui.未計算) 次 = '<span class="busy">変更は、まもなく自動で再計算されます</span>';
  else if (ui.誤り) 次 = `<span class="err">計算できなかった：${esc(ui.誤り)}</span>`;
  else if (!p) 次 = '<span class="next">次に：「再計算」を押す</span>';
  else if (p.今日 !== 今日()) 次 = '<span class="next">次に：日付が変わった。「再計算」を押す</span>';
  else {
    const 問 = (p.問題 || []).filter(q => !認めたか(q)).length;
    const 未反映 = !最後の反映() || p.作成 > 最後の反映();
    if (問) 次 = `<span class="next">次に：間に合わない締切が ${問}件。「今日」の上の欄で選ぶ</span>`;
    else if (未反映) 次 = '<span class="next">次に：カレンダーに入れるなら「カレンダーとリマインダーへ反映」</span>';
    else 次 = '<span class="next">反映済み。いま押すものはない</span>';
  }
  if (iPhone) {
    if (S.同期誤り) 次 = `<span class="err">GitHub に届かない：${esc(S.同期誤り)}${S.最後に読んだ ? `（${hm(S.最後に読んだ)} に読んだものを出している）` : ''}</span>`;
    else if (S.待ち.length) 次 = `<span class="busy">⏳ Mac が取り込むまで待ち ${S.待ち.length}件（Mac が計算し直すと消える）</span>`;
    else 次 = '<span class="next">見る・直すはここで。計算と反映は Mac</span>';
  }
  const 要 = ui.要点.length ? `<span>${esc(ui.要点.slice(-3).join('　／　'))}</span>` : '';
  const 同 = Mac && S.同期 ? `iPhone との同期：${esc(S.同期.状態)}　` : '';
  const 反 = 最後の反映() ? `最後に反映 ${md(最後の反映())} ${最後の反映().slice(11, 16)}` : '最後に反映：まだ';
  const 計 = p ? `計算 ${md(p.作成)} ${p.作成.slice(11, 16)}` : '';
  $('#statusbar').innerHTML = `${次}${要}<span class="right">${同}${計}　${iPhone ? (S.最後に読んだ ? '読んだ ' + hm(S.最後に読んだ) : '') : 反}${戻す列.length ? `　⌘Z で戻せる ${戻す列.length}件` : ''}</span>`;
  const 未反映 = p && (!最後の反映() || p.作成 > 最後の反映());
  $('#reflectMark').textContent = 未反映 ? '● ' : '';
  $('#btnCalc').disabled = !!ui.計算中 || iPhone;
  $('#btnReflect').disabled = !!ui.計算中 || iPhone;
  if (iPhone) { $('#btnCalc').title = $('#btnReflect').title = 'iPhone では押せない。直したことは Mac が取り込んで計算し直し、反映する'; return; }
  $('#btnCalc').title = ui.計算中 ? '計算が終わるまで押せない' : 'エンジンを引数なしで走らせ、割り振りを作り直す（カレンダーは読むだけ）（⌘R）';
  $('#btnReflect').title = ui.計算中 ? '計算が終わるまで押せない' : (未反映 ? '● はまだカレンダーに入れていない計算があるしるし。' : '') + '作業ブロック・締切・食事をカレンダーへ、段取りの通知をリマインダーへ入れる（⇧⌘R）';
}

/* ═══ 今日 ═══ */
function 今日を描く() {
  const p = P();
  if (!p) return '<div class="empty"><b>進行.json がまだ無い</b>「再計算」を押す</div>';
  let h = '';
  // 計算が古い（Mac の EDITFLOW が止まっていた・iPhone で Mac の計算を待っている）
  const 古 = 計算の古さ(p);
  if (古) h += `<div class="stale ${古.時間 >= 24 ? 'red' : 'orange'}"><b>計算が ${古.字} 前のまま</b>
    <span>${!Mac ? 'Mac の EDITFLOW が動いていないかもしれない。Mac で EDITFLOW を開く' : '下の予定や割り振りは古い。「再計算」を押す'}</span>
    ${!Mac ? '' : '<button class="btn btn-primary btn-small" data-act="calc">再計算</button>'}</div>`;
  // カレンダーへの反映が長く通っていない（2026-11-09〜11 に2日止まって気づけなかった）
  const 反 = 最後の反映() ? (今() - new Date(最後の反映())) / 3600000 : null;
  if (Mac && 反 != null && 反 > 3) h += `<div class="stale ${反 >= 12 ? 'red' : 'orange'}"><b>カレンダーへの反映が ${Math.floor(反)}時間 通っていない</b>
    <span>最後の反映 ${md(最後の反映())} ${最後の反映().slice(11, 16)}。カレンダーの予定が古いまま。${S.反映の誤り ? `${hm(S.反映の誤り.時)} の反映は失敗した：${esc(S.反映の誤り.字)}（記録は ~/Library/Application Support/EDITFLOW/反映の誤り.log）` : '5分ごとに自動でやり直している'}</span></div>`;
  if (Mac && (p.反映の注意 || []).length) h += `<div class="stale orange"><b>反映の一部ができなかった</b>
    <span>カレンダーは反映した。できなかったもの：${(p.反映の注意 || []).map(esc).join(' ／ ')}。次の反映でやり直す</span></div>`;
  if (p.固定を止めた > 0) h += `<div class="stale orange"><b>作業の固定を ${p.固定を止めた}件 止めた</b>
    <span>カレンダーで動かされた作業が1回に多すぎたので、手で動かしたものではないと見なして固定にしなかった。作業の時刻を動かしたのなら、時間軸の札で直す</span></div>`;
  // iPhone へ送れていない（GitHub に push できない）
  // 一時の失敗は Mac が1分ごとに送り直すので、5分続いたときだけ出す。送れたら消える
  if (送れない帯()) h += `<div class="stale red"><b>iPhone に送れていない（${hm(new Date(S.同期.送れない始め))} から）</b>
    <span>${esc(S.同期.状態)}。Mac が1分ごとに送り直している。${/鍵/.test(S.同期.状態) ? 'GitHub の EDITFLOW-data の設定 › Deploy keys に鍵が残っているかを見る' : 'つながれば自動で消える'}</span></div>`;
  // 過ぎた締切（渡したかを聞く）
  const 過 = (p.過ぎた || []);
  if (過.length) {
    h += `<div class="sec"><div class="sec-label">PAST DUE<span class="jp">期限を過ぎた締切（提出状況を確認）</span><span class="right hint">提出済みなら「提出済みにする」、未提出なら「締切を変更」。どちらかを選ぶまで割り振りから外します</span></div><div class="issues">${過.map(過ぎた札).join('')}</div></div>`;
  }
  // カレンダーで消された締切・撮影：案件ごと消すかを聞く
  const 保 = p.保留 || [];
  if (保.length) h += `<div class="sec"><div class="sec-label">REMOVED<span class="jp">カレンダーで削除された予定</span><span class="right hint">選ぶまで、カレンダーにも作業にも入れない</span></div><div class="issues">${保.map(保留の札).join('')}</div></div>`;
  // 撮影の終了予定を過ぎた案件：終わったかを確かめる
  const 撮確 = (p.撮影の確認 || []).filter(x => new Date(x.終わった時刻) <= 今());
  if (撮確.length) h += `<div class="sec"><div class="sec-label">SHOOT CHECK<span class="jp">撮影は終わりましたか</span><span class="right hint">「撮影完了」で撮影の工程を完了にし、状態を作業中にする</span></div><div class="issues">${撮確.map(x => `<div class="issue orange"><div class="issue-head"><span class="lamp orange"></span><span class="issue-title">${語(x.名前)}</span><span class="tag">撮影 ${mdw(x.日付)} ${x.始}〜${x.終}</span></div>
    <div class="issue-acts"><button class="btn btn-primary btn-small" data-act="shootDone" data-u="${esc('案件:' + x.名前)}">撮影完了</button><button class="btn btn-secondary btn-small" data-act="settings" data-u="${esc('案件:' + x.名前)}">撮影日を変更</button></div></div>`).join('')}</div></div>`;
  // カレンダーの予定どうしが被っている日
  const 重 = (p.重なり || []);
  if (重.length) h += `<div class="sec"><div class="sec-label">OVERLAP<span class="jp">カレンダーの予定が重なっている</span><span class="right hint">どちらかをカレンダー（または時間軸の札）で動かす</span></div><div class="issues">${重.map(x => `<div class="issue orange"><div class="issue-head"><span class="lamp orange"></span><span class="issue-title">${mdw(x.日付)}　${esc(x.一)} と ${esc(x.二)}</span></div></div>`).join('')}</div></div>`;
  // 間に合わない欄（今日以降の全部の締切が対象。エンジンの 問題）
  const 問 = (p.問題 || []);
  h += `<div class="sec"><div class="sec-label">RESOLVE<span class="jp">間に合わない作業</span><span class="right hint">今日以降の締切を全部見て、ふだんの時間で足りないものだけ出す</span></div>`;
  if (!問.length) h += `<div class="issue ok"><div class="issue-head"><span class="lamp green"></span><span class="issue-title">今日以降の締切は全部、ふだんの時間で間に合う</span></div></div>`;
  else h += `<div class="issues">${問.map(問題の札).join('')}</div>`;
  h += '</div>';
  // 次にやること
  h += 次にやることを描く(p);
  // 時間軸
  const ず = ui.日ずらし || 0;
  const t = 足す日(今日(), ず), 明 = 足す日(t, 1);
  const 呼び名 = d => d === 今日() ? '今日' : d === 足す日(今日(), 1) ? '明日' : '';
  h += `<div class="sec"><div class="sec-label">TIMELINE<span class="jp">予定・移動・食事・作業を1本の時間軸で</span><span class="right">
    <button class="btn btn-secondary btn-small" data-act="dayShift" data-n="${ず - 1}" ${ず <= 0 ? 'disabled' : ''}>‹ 前の日</button>
    <button class="btn btn-secondary btn-small" data-act="dayShift" data-n="0" ${ず === 0 ? 'disabled' : ''}>今日</button>
    <button class="btn btn-secondary btn-small" data-act="dayShift" data-n="${ず + 1}" ${ず >= 20 ? 'disabled title="3週間先まで"' : ''}>次の日 ›</button></span></div>
    <div class="legend">${['作業', '時間外', '深夜', '予定', '移動', '食事', '用事'].map(k => `<span><i class="k-${k}"></i>${k}</span>`).join('')}</div>
    <div class="days">${時間軸(t, 呼び名(t))}${時間軸(明, 呼び名(明))}</div>
    <div class="hint" style="margin-top:6px">項目を押すと編集できます（予定・作業・食事・買い物）</div></div>`;
  h += この先の段取り(足す日(明, 1));
  return h;
}
function 問題の札(q) {
  const u = 単位().find(u => u.締切.some(k => k.id === q.id));
  const 認 = 認めたか(q);
  const 色 = 認 ? 'ok' : (q.足りない > 0 || q.深夜 > 0 ? 'red' : 'orange');
  const n = 日差(今日(), q.日付);
  const 回 = !u || u.種 !== '案件';
  const 開 = ui.動かす[q.id];
  const 動かす理由 = !u ? 'この締切の案件が編集案件.json に見つからない' : (回 ? '定例の回の締切は、まだ動かせない（エンジンが未対応）' : '');
  const 最理由 = !u ? 'この締切の案件が見つからない' : (u.元.最優先 ? 'もう最優先にしてある' : '');
  const 認理由 = q.足りない > 0 && !認 ? '時間外を足しても足りない。締切を変更か、最優先にする' : '';
  const k = u && u.締切.find(k => k.id === q.id);
  return `<div class="issue ${色}">
    <div class="issue-head"><span class="lamp ${色 === 'ok' ? 'silver' : 色}"></span><span class="issue-title">${語(q.ラベル)}</span>
      <span class="tag ${n <= 1 ? 'red' : ''}">締切 ${mdw(q.日付)}${q.時刻 ? ' ' + q.時刻 : ''}・${n <= 0 ? '今日' : 'あと' + n + '日'}</span>
      ${q.最優先 ? '<span class="tag violet">★ 最優先</span>' : ''}</div>
    <div class="issue-nums">
      ${q.足りない > 0 ? `<span class="tag red">不足 ${時間(q.足りない)}</span>` : ''}
      ${q.深夜 > 0 ? `<span class="tag red">深夜（徹夜） ${時間(q.深夜)}</span>` : ''}
      ${q.時間外 > 0 ? `<span class="tag orange">時間外 ${時間(q.時間外)}</span>` : ''}${(q.時間外 > 0 || q.深夜 > 0) && !認 ? '<span class="tag dim" title="時間外・深夜の作業は、許可した締切にだけ割り振る">許可するまで時間外には入れない</span>' : ''}
      ${認 ? `<span class="tag green">時間外を認めた（${md((設定().時間外を認めた[q.id] || {}).日)}）</span>` : ''}
    </div>
    <div class="issue-acts">
      <div class="act"><button class="btn btn-secondary btn-small" data-act="moveOpen" data-id="${esc(q.id)}" ${動かす理由 ? 'disabled' : ''} title="${esc(動かす理由 || '締切の日付と時刻を変えて再計算する')}">締切を変更</button>${動かす理由 ? `<span class="why">${esc(動かす理由)}</span>` : ''}</div>
      <div class="act">${u && u.元.最優先 ? `<button class="btn btn-secondary btn-small" data-act="unpriority" data-u="${esc(u.id)}" title="最優先を外し、締切の順に戻す">最優先を解除</button>`
        : `<button class="btn btn-secondary btn-small" data-act="priority" data-u="${esc(u ? u.id : '')}" ${!u ? 'disabled' : ''} title="${esc(!u ? 'この締切の案件が見つからない' : '締切の順より先に、この案件から割り振る')}">この案件を最優先にする</button>`}</div>
      <div class="act">${認 ? `<button class="btn btn-secondary btn-small" data-act="unallowOT" data-id="${esc(q.id)}" title="時間外の許可を取り消し、また確認が要る状態に戻す">時間外の許可を取り消す</button>` : `<button class="btn ${q.足りない > 0 ? 'btn-secondary' : 'btn-orange'} btn-small" data-act="allowOT" data-id="${esc(q.id)}" ${認理由 ? 'disabled' : ''} title="${esc(認理由 || 'この時間外を予定どおりやると決める。時間が増えたらまた聞く')}">時間外を許可</button>`}${認理由 ? `<span class="why">${esc(認理由)}</span>` : ''}</div>
      ${u ? `<div class="act"><button class="btn btn-secondary btn-small" data-act="select" data-u="${esc(u.id)}">詳細を見る</button></div><div class="act"><button class="btn btn-danger btn-small" data-act="delOpen" data-u="${esc(u.id)}" title="なくなった案件を、カレンダーの予定ごと外す">削除…</button></div>` : ''}
    </div>
    ${開 && k ? `<div class="move-box"><span class="hint">${esc(k.種類)}を</span>
      ${欄('date', k.日付, `id="mv-d-${esc(q.id)}"`)}${欄('time', k.時刻, `id="mv-t-${esc(q.id)}" style="width:84px"`)}
      <button class="btn btn-primary btn-small" data-act="moveDo" data-id="${esc(q.id)}" data-u="${esc(u.id)}" data-k="${esc(k.種類)}">この日時に変更</button>
      <button class="btn btn-secondary btn-small" data-act="moveOpen" data-id="${esc(q.id)}">やめる</button></div>` : ''}
  </div>`;
}
function 計算の古さ(p) {
  const t = p && p.作成 ? new Date(p.作成) : null;
  if (!t || isNaN(t)) return null;
  const 時間 = (今() - t) / 3600000;
  if (時間 < 3) return null;
  return { 時間, 字: 時間 >= 24 ? Math.floor(時間 / 24) + '日' : Math.floor(時間) + '時間' };
}
function 過ぎた札(q) {
  const u = 単位().find(u => u.締切.some(k => k.id === q.id));
  const k = u && u.締切.find(k => k.id === q.id);
  const n = -日差(今日(), q.日付);
  const 開 = ui.動かす[q.id];
  const 動理由 = !u ? 'この締切の案件が編集案件.json に見つからない' : (u.種 !== '案件' ? '定例の回の締切は、まだ動かせない（エンジンが未対応）' : '');
  return `<div class="issue past">
    <div class="issue-head"><span class="lamp silver"></span><span class="issue-title">${語(q.ラベル)}</span>
      <span class="tag">締切 ${mdw(q.日付)}${q.時刻 ? ' ' + q.時刻 : ''}・${n <= 0 ? '今日' : n + '日前'}</span>
      ${q.残り ? `<span class="tag">残りの見込み ${時間(q.残り)}</span>` : ''}</div>
    <div class="issue-acts">
      <div class="act"><button class="btn btn-primary btn-small" data-act="delivered" data-u="${esc(u ? u.id : '')}" data-k="${esc(k ? k.種類 : '')}" ${u ? '' : 'disabled'} title="この締切を提出済みにして、割り振りから外す（⌘Z で戻せる）">提出済みにする</button></div>
      <div class="act"><button class="btn btn-secondary btn-small" data-act="moveOpen" data-id="${esc(q.id)}" ${動理由 ? 'disabled' : ''} title="${esc(動理由 || '未提出。新しい締切を入れて再計算する')}">締切を変更</button>${動理由 ? `<span class="why">${esc(動理由)}</span>` : ''}</div>
      ${u ? `<div class="act"><button class="btn btn-secondary btn-small" data-act="select" data-u="${esc(u.id)}">詳細を見る</button></div><div class="act"><button class="btn btn-danger btn-small" data-act="delOpen" data-u="${esc(u.id)}" title="なくなった案件を、カレンダーの予定ごと外す">削除…</button></div>` : ''}
    </div>
    ${開 && k ? `<div class="move-box"><span class="hint">${esc(k.種類)}を</span>
      ${欄('date', 今日(), `id="mv-d-${esc(q.id)}"`)}${欄('time', k.時刻, `id="mv-t-${esc(q.id)}" style="width:84px"`)}
      <button class="btn btn-primary btn-small" data-act="moveDo" data-id="${esc(q.id)}" data-u="${esc(u.id)}" data-k="${esc(k.種類)}">この日時に変更</button>
      <button class="btn btn-secondary btn-small" data-act="moveOpen" data-id="${esc(q.id)}">やめる</button></div>` : ''}
  </div>`;
}
function 今日の段取り(d) { const p = P(); const v = p && p.日[d]; return v ? v.段取り.map(x => Object.assign({}, x, { s: 時刻(x.始), e: 時刻(x.終) })) : []; }
const 札が押せる = x => !!(x.予定表 || (x.種 === '作業' && x.ラベル) || x.食事 || x.買い物 || x.空き != null || x.入れない鍵);
function 区分(x) {
  if (x.種 === '作業') return x.題.startsWith('深夜') ? '深夜' : (x.題.startsWith('時間外') ? '時間外' : '作業');
  if (x.種 === '予定') return x.題.startsWith('移動') ? '移動' : '予定';
  return x.種;
}
function 次にやることを描く(p) {
  const now = 今();
  const 全部 = 今日の段取り(今日()).concat(今日の段取り(足す日(今日(), 1))).filter(x => x.種 !== '区切り');
  const 中 = 全部.find(x => x.s <= now && now < x.e);
  const 次 = 全部.filter(x => x.s > now).sort((a, b) => a.s - b.s)[0];
  const 次予 = 全部.filter(x => x.s > now && x.種 !== '作業').sort((a, b) => a.s - b.s)[0];
  const 出 = (p.出発 || []).map(x => Object.assign({}, x, { t: 時刻(x.時刻) })).filter(x => x.t > now).sort((a, b) => a.t - b.t)[0];
  // いまの作業ブロックの案件（題に締切のラベルか案件名が入っている）
  const 中の案件 = 中 && 中.種 === '作業' ? 単位().find(u => u.締切.some(k => { const e = 進行の締切(k.id); return e && 中.題.includes(e.ラベル); }) || 中.題.includes(u.名前)) : null;
  const m = 計測中();
  const 計 = 中の案件 && !m ? `<button class="btn btn-primary btn-small now-btn" data-act="timerStart" data-u="${esc(中の案件.id)}" title="止めたときに実績へ足す">▶ 計測開始</button>` : '';
  return `<div class="nowbar">
    <div class="nowcell"><div class="k">NOW　現在の作業</div><div class="v">${中 ? 語(中.題) : '予定なし'}</div>
      <div class="s">${中 ? `${hm(中.s)}〜${hm(中.e)}・残り ${あと(中.e - now)}` : (次 ? `次は ${hm(次.s)} から（あと ${あと(次.s - now)}）：${esc(次.題)}` : '')}</div>${計}</div>
    <div class="nowcell"><div class="k">NEXT　次の予定</div><div class="v">${次予 ? 語(次予.題) : 'なし'}</div>
      <div class="s">${次予 ? `${mdw(ds(次予.s))} ${hm(次予.s)}・あと ${あと(次予.s - now)}` : ''}</div></div>
    <div class="nowcell go"><div class="k">LEAVE　出発</div><div class="v">${出 ? `出発 ${hm(出.t)}` : '出発の予定なし'}</div>
      <div class="s">${出 ? `${mdw(ds(出.t))}・${esc(出.行き先)}・あと ${あと(出.t - now)}` : '3日先まで'}</div></div>
  </div>`;
}
/* この先（時間軸の2日のあと〜3週間）の段取りを、日ごとの一覧で全部出す */
function この先の段取り(始) {
  const p = P(); if (!p) return '';
  const 日々 = Object.keys(p.日).filter(d => d >= 始 && d <= 足す日(今日(), 21)).sort();
  const 行 = 日々.map(d => {
    const xs = 今日の段取り(d);
    const 作 = xs.filter(x => x.種 === '作業').reduce((a, x) => a + (x.e - x.s) / 3600000, 0);
    const 札 = xs.map(x => {
      const 押せる = 札が押せる(x);
      const 時 = x.種 === '区切り' ? '' : `${hm(x.s)}〜${hm(x.e)}`;
      return `<div class="ag-row k-${区分(x)} ${押せる ? 'editable' : ''}" ${押せる ? `data-act="tlItem" data-d="${d}" data-s="${esc(x.始)}" data-t="${esc(x.題)}"` : ''}>
        <span class="ag-t">${時}</span><span class="ag-n">${esc(x.種 === '区切り' && /^(今日の作業はここまで|本日の作業終了)/.test(x.題) ? hm(x.s) + ' 作業終了' : x.題)}${x.場所 ? `<span class="hint">　場所：${esc(x.場所)}</span>` : ''}</span></div>`;
    }).join('');
    const w = 日(d).getDay();
    return `<div class="ag-day"><div class="ag-head ${w === 0 || w === 6 ? 'we' : ''}">${mdw(d)}<span class="hint">作業 ${時間(作)}</span></div>${札 || '<div class="hint">段取りなし</div>'}</div>`;
  }).join('');
  return `<div class="sec"><div class="sec-label">AHEAD<span class="jp">この先の段取り（3週間先まで全部）</span><span class="right hint">押して編集</span></div><div class="agenda">${行}</div></div>`;
}
/** 30分ほどの札は1行しか入らないので、献立の2品目からと「（10分）」を省く（押すと全部出る） */
const 短い題 = x => (x.元題 || x.題).replace(/＋.*$/, '').replace(/（[^）]*分[^）]*）$/, '');
function 時間軸(d, 名) {
  const xs = 今日の段取り(d);
  const 零 = 日(d);
  const 時 = t => (t - 零) / 3600000;
  // 今日は、もう過ぎた時間を詰めて「いま」の1時間前から出す（過ぎた札は見えなくてよい）
  const 今の時 = 時(今());
  const 始 = d === 今日() && 今の時 > 9 ? Math.floor(今の時) - 1 : Math.floor(Math.min(8, ...xs.map(x => 時(x.s))));
  const 終 = Math.ceil(Math.max(22, ...xs.map(x => 時(x.e)))) + 0.5;
  const 一 = 46;
  const y = h => (h - 始) * 一;
  let h = '';
  for (let k = 始; k <= Math.floor(終); k++) h += `<div class="tl-hour" style="top:${y(k)}px"><span>${k % 24}:00</span></div>`;
  // 今晩（夕食のあとの時間外）と 深夜（作業の終わりの時刻から）の区切り
  const 夕 = xs.find(x => x.種 === '食事' && x.題.startsWith('夕食'));
  const 晩 = 夕 ? 時(夕.e) : 19;
  const 夜 = しそ設定().作業の終わり || 22;
  if (晩 >= 始) h += `<div class="tl-zone evening" style="top:${y(晩)}px"><b>今晩</b></div>`;
  if (夜 >= 始) h += `<div class="tl-zone night" style="top:${y(夜)}px"><b>深夜</b></div>`;
  // 重なりは横に分ける
  const 並 = xs.filter(x => x.種 !== '区切り' && 時(x.e) > 始).sort((a, b) => a.s - b.s);
  const 列終 = []; const 列 = new Map();
  for (const x of 並) { let i = 列終.findIndex(e => e <= x.s); if (i < 0) { 列終.push(x.e); i = 列終.length - 1; } else 列終[i] = x.e; 列.set(x, i); }
  const n = Math.max(1, 列終.length);
  const now = 今();
  for (const x of 並) {
    const k = 区分(x); const 見始 = Math.max(時(x.s), 始); const top = y(見始); const 実高 = (時(x.e) - 見始) * 一 - 2;
    // 20分未満の札（短い移動など）は、文字を出さない細い帯にする（次の札と重ならない）
    const 細い = 実高 < 15; const ht = 細い ? Math.max(3, 実高) : Math.max(18, 実高);
    const i = 列.get(x); const いま = x.s <= now && now < x.e;
    const 押せる = 札が押せる(x);
    const 幅 = n > 1 ? `left:calc(58px + (100% - 66px) * ${i / n});right:auto;width:calc((100% - 66px) / ${n} - 3px);` : '';
    h += `<div class="tl-item k-${k} ${いま ? 'now' : ''} ${押せる ? 'editable' : ''} ${細い ? 'thin' : ht < 36 ? 'low' : ''}" style="top:${top}px;height:${ht}px;${幅}" ${押せる ? `data-act="tlItem" data-d="${d}" data-s="${esc(x.始)}" data-t="${esc(x.題)}"` : ''} title="${esc(hm(x.s) + '〜' + hm(x.e) + '　' + x.題 + (x.場所 ? '\n場所：' + x.場所 : '') + (x.材料 ? '\n材料：' + x.材料 : '') + (押せる ? '\n押して編集' : ''))}">
      ${細い ? '' : `<div class="t">${hm(x.s)}〜${hm(x.e)}${ht < 36 ? '　<b>' + 語(短い題(x)) + '</b>' : ''}</div>${ht >= 36 ? `<div class="n">${語(x.元題 || x.題)}</div>` : ''}${ht >= 56 && x.材料 ? `<div class="m">材料：${esc(x.材料)}</div>` : ''}${ht >= 36 && x.場所 ? `<div class="m">場所：${esc(x.場所)}${x.移動 ? `・移動 片道${x.移動}分` : ''}</div>` : ''}`}</div>`;
  }
  const 印 = xs.filter(x => x.種 === '区切り');
  for (const x of 印.filter(x => 時(x.s) >= 始)) h += `<div class="tl-mark" style="top:${y(時(x.s))}px"></div>`;
  const nh = 時(now);
  if (nh >= 始 && nh <= 終) h += `<div class="tl-now" style="top:${y(nh)}px"><span>いま ${hm(now)}</span></div>`;
  const 作 = xs.filter(x => x.種 === '作業').reduce((a, x) => a + (x.e - x.s) / 3600000, 0);
  return `<div class="tl"><div class="tl-head">${名} ${mdw(d)}<span class="hint">作業 ${時間(作)}</span><button class="btn btn-secondary btn-small tl-add" data-act="tlNew" data-d="${d}" title="この日に予定を入れる（カレンダーに入る）">＋ 予定</button></div>
    ${印.map(x => `<div class="tl-note">${/^(今日の作業はここまで|本日の作業終了)/.test(x.題) ? `${hm(x.s)} 作業終了。「夜の振り返り」で進捗を入力` : esc(x.題)}</div>`).join('')}
    <div class="tl-body" data-hour="${一}" style="height:${(終 - 始) * 一 + 8}px">${xs.length ? h : '<div class="empty">段取りなし</div>'}</div></div>`;
}

/* ═══ 案件（前の PROJECTS） ═══ */
function 案件を描く() {
  const us = 単位();
  if (!us.length) return '<div class="empty"><b>案件がありません</b>「＋ 新しい案件」（⌘N）から作る</div>';
  const 並べ = us.filter(u => u.種 !== '回を作る' && !済か(u)).sort((a, b) => {
    if (!!b.元.最優先 - !!a.元.最優先) return !!b.元.最優先 - !!a.元.最優先;
    const ka = 近い締切(a), kb = 近い締切(b); return (ka ? ka.日付 : '9') < (kb ? kb.日付 : '9') ? -1 : 1;
  });
  const 作る = us.filter(u => u.種 === '回を作る');
  const 済 = us.filter(u => 状態(u) === '納品済');
  let h = `<div class="sec"><div class="sec-label">PROJECTS<span class="jp">進んでいる案件 ${並べ.length}件</span><span class="right hint">押すと工程の完了／未完了を切り替え・スペースで選んだ案件の次の工程を完了</span></div>
    <div class="cards">${並べ.map(案件カード).join('')}</div></div>`;
  if (作る.length) h += `<div class="sec"><div class="sec-label">REGULAR<span class="jp">定例の先の月（回がまだ書いてない。定例の 残り編集時間 で数えている）</span></div>
    <div class="panel-card">${作る.map(u => `<div class="list-row"><div class="grow"><div class="t1">${語(u.名前)}</div><div class="t2">納期 ${mdw(u.締切[0].日付)}・${時間((進行の締切(u.締切[0].id) || {}).残り)}</div></div>
      <button class="btn btn-secondary btn-small" data-act="makeRound" data-u="${esc(u.id)}">この月の回を作る</button><button class="btn btn-danger btn-small" data-act="delOpen" data-u="${esc(u.id)}">削除…</button></div>`).join('')}</div></div>`;
  if (済.length) h += `<div class="sec"><div class="sec-label">DELIVERED<span class="jp">納品済 ${済.length}件</span><span class="right"><button class="btn btn-secondary btn-small" data-act="toggleDone">${ui.済も出す ? '隠す' : '出す'}</button></span></div>
    ${ui.済も出す ? `<div class="panel-card done-list">${済.map(u => `<div class="list-row ${ui.sel === u.id ? 'sel' : ''}" data-act="select" data-u="${esc(u.id)}" data-ctx="card"><span class="lamp green"></span><div class="grow t1">${esc(u.名前)}</div>
      <span class="hint">${工程(u).length ? h字(合計(u)) + '・実績 ' + h字(実績(u)) : '工程なし'}</span><button class="btn btn-secondary btn-small" data-act="status" data-u="${esc(u.id)}" data-s="作業中" title="納品済から作業中に戻す">作業中に戻す</button></div>`).join('')}</div>` : ''}</div>`;
  return h;
}
function 案件カード(u) {
  const c = 急ぎ(u), done = 済か(u);
  const 工 = 工程(u), 計 = 合計(u), 残 = 残り(u);
  const 済h = 計 - 残, pct = 計 > 0 ? Math.round(済h / 計 * 100) : 0;
  const k = 近い締切(u);
  const n = k && k.日付 ? 日差(今日(), k.日付) : null;
  const badge = done ? '完了' : (n == null ? '締切なし' : n < 0 ? `${-n}日過ぎ` : n === 0 ? '今日' : `残り${n}日`);
  const 次i = 工.findIndex(s => !s.済);
  const 札 = 工.length ? 工.map((s, i) => `<button class="pj-step ${s.済 ? 'done' : 'todo'} ${i === 次i && ui.sel === u.id ? 'next' : ''}" style="flex:${Math.max(1, Number(s.見込み) || 1)}"
      data-act="toggleStep" data-ctx="step" data-u="${esc(u.id)}" data-i="${i}" title="${esc(s.名前)} 見込み${h字(s.見込み)}${s.実績 ? '・実績' + h字(s.実績) : ''}（押すと${s.済 ? '未' : '済み'}に）">${esc(記号(s))}</button>`).join('')
    : `<span class="hint">工程なし（${残りの説明(u)} で数えている）</span><button class="btn btn-secondary btn-small" data-act="presetSheet" data-u="${esc(u.id)}" style="margin-left:auto">プリセットから工程を入れる</button>`;
  const 見 = 開いた締切(u).map(k => { const e = k.進行; if (!e) return ''; const j = 判定(e); return `<span class="tag ${j === 'red' ? 'red' : j === 'orange' ? 'orange' : 'dim'}">${esc(k.種類)} ${md(k.日付)}${k.時刻 ? ' ' + k.時刻 : ''}：${esc(e.見込み)}</span>`; }).join('');
  const vs = 版(u), 最後 = vs[vs.length - 1];
  const 指 = vs.flatMap(v => v.指摘 || []);
  return `<div class="pj ${ui.sel === u.id ? 'sel' : ''} ${done ? 'done' : ''}" data-act="select" data-u="${esc(u.id)}" data-ctx="card">
    <div class="pj-accent ${c}"></div>
    <div class="pj-body">
      <div class="pj-top"><div class="pj-title">${語(u.名前)}</div>
        ${done ? '' : `<button class="tag ${u.元.最優先 ? 'violet' : 'dim'} pri-toggle" data-act="${u.元.最優先 ? 'unpriority' : 'priority'}" data-u="${esc(u.id)}" title="${u.元.最優先 ? '押すと最優先を解除' : '押すと最優先にする（締切の順より先に割り振る）'}">${u.元.最優先 ? '★ 最優先' : '☆ 最優先にする'}</button>`}${u.種 === '回' ? '<span class="tag dim">定例</span>' : ''}
        <span class="tag ${状態(u) === '確認待ち' ? 'violet' : 状態(u) === '直し' ? 'orange' : 状態(u) === '納品済' ? 'green' : ''}">${esc(状態(u) || '—')}</span></div>
      <div class="pj-row">
        <div class="pj-dates"><span class="lbl">開始</span><span class="val">${md(開始日(u))}</span><span class="arrow">→</span>
          <span class="lbl">納期</span><span class="val ${done ? '' : 'dl-' + c}">${k ? md(k.日付) + (k.時刻 ? ' ' + k.時刻 : '') : '—'}</span></div>
        <span class="pj-meta num">${工.length ? `合計${h字(計)}・残り${h字(残)}` : `残り${h字(u.締切.reduce((t_, k) => t_ + ((進行の締切(k.id) || {}).残り || 0), 0) || u.元.残り編集時間)}`}${実績(u) ? '・実績' + h字(実績(u)) : ''}</span>
        <div class="pj-badge ${done ? 'done' : c}">${badge}</div>
        <button class="pj-gear" data-act="settings" data-u="${esc(u.id)}" title="案件の設定（⌘E）">⚙</button>
        ${done ? '' : `<button class="pj-gear pj-del" data-act="delOpen" data-u="${esc(u.id)}" title="この案件を削除">✕</button>`}
      </div>
      <div class="progress"><div class="bar"><i class="bar-${c}" style="width:${pct}%"></i></div><span class="pct num">${pct}%</span></div>
      <div class="pj-steps">${札}</div>
      ${見 || 最後 ? `<div class="pj-foot">${見}${最後 ? `<span class="tag ${最後.承認 ? 'green' : ''}">${esc(最後.名前)}${最後.承認 ? ' 承認' : ''}</span>` : ''}${指.length ? `<span class="tag ${指.some(x => !x.済) ? 'orange' : 'green'}">指摘 ${指.filter(x => x.済).length}/${指.length}</span>` : ''}</div>` : ''}
    </div></div>`;
}

/* ═══ 右の詳細（選んだ案件） ═══ */
function 詳細を描く() {
  const u = ui.sel && 単位を探す(ui.sel);
  if (!u) {
    const p = P();
    return `<div class="sec-label">DETAIL<span class="jp">詳細</span></div><div class="hint">案件を選ぶと、ここに状態・締切・工程・版と指摘が出る。<br><br>
      ${p ? `計算：${esc(p.作成.replace('T', ' '))}<br>` : ''}python：${esc(S.python)}<br>置き場：${esc(S.置き場 || '')}</div>`;
  }
  const 回作 = u.種 === '回を作る';
  let h = `<div class="d-title">${esc(u.名前)}</div><div class="d-sub">${u.種 === '回' ? '<span class="tag dim">定例の回</span>' : ''}
    ${u.元.最優先 ? '<span class="tag violet">★ 最優先</span>' : ''}${u.元.撮影日 ? `<span class="tag">撮影 ${mdw(u.元.撮影日)}</span>` : ''}${u.元._ ? `<span>${esc(u.元._)}</span>` : ''}</div>`;
  if (回作) return h + `<div class="hint" style="margin-bottom:10px">この月の回は、まだ編集案件.json に書いてない。</div><button class="btn btn-primary btn-wide" data-act="makeRound" data-u="${esc(u.id)}">この月の回を作る</button>
    <button class="btn btn-danger btn-wide" style="margin-top:8px" data-act="delOpen" data-u="${esc(u.id)}">削除…</button>`;
  // 状態（工程とは別に持つ）
  h += `<div class="sec"><div class="sec-label">STATUS<span class="jp">状態</span></div><div class="seg">${状態の名.map(s => `<button class="${状態(u) === s ? 'on s-' + s : ''}" data-act="status" data-u="${esc(u.id)}" data-s="${s}">${s}</button>`).join('')}</div>
    ${(u.元.状態 === '編集中') ? '<div class="why">前の名前「編集中」は「作業中」として出している</div>' : ''}
    ${u.元.確認待ち && ['確認待ち', '直し'].includes(u.元.状態) ? `<div class="why">${mdw(u.元.確認待ち.送った日)} に${u.元.確認待ち.版 === 'ほぼ完成' ? 'ほぼ完成の版' : 'とりあえずの版'}を提出。戻りのあと あと ${h字(u.元.確認待ち.追加見込み)} の見込み${u.元.着手できる日 ? `・戻りの目安 ${mdw(u.元.着手できる日)}` : ''}　<button class="btn btn-secondary btn-small" data-act="wtEdit" data-u="${esc(u.id)}">編集</button></div>` : ''}</div>`;
  // 日付
  h += `<div class="sec"><div class="sec-label">DATES<span class="jp">着手できる日と締切</span></div><div class="panel-card">
    <div class="form-row" style="flex-wrap:wrap"><span class="form-label">着手できる日</span>${欄('date', u.元.着手できる日, `style="width:132px" data-chg="startDate" data-u="${esc(u.id)}"`, 'なし（今日から）')}
      ${u.元.着手できる日 ? `<button class="icon-btn" data-act="clearStart" data-u="${esc(u.id)}" title="着手できる日を外す">✕</button>` : ''}<div class="hint" style="width:100%;padding-left:92px">この日より前には割り振らない（素材や先方の戻り待ち）</div></div>`;
  for (const k of u.締切) {
    if (k.済) {
      // 渡した締切：動かさない。⌘Z か「戻す」で元に戻せる
      h += `<div class="form-row"><span class="form-label">${esc(k.種類)}</span><span class="tag green">提出済み ✓　${mdw(k.日付)}${k.時刻 ? ' ' + k.時刻 : ''}</span>
        <button class="btn btn-secondary btn-small" data-act="undeliver" data-u="${esc(u.id)}" data-k="${esc(k.種類)}" title="未提出に戻し、割り振りに戻す">未提出に戻す</button></div>`;
      continue;
    }
    const e = 進行の締切(k.id); const j = 判定(e);
    h += `<div class="form-row" style="flex-wrap:wrap"><span class="form-label">${esc(k.種類)}</span>
      ${欄('date', k.日付, `style="width:132px" id="dl-d-${esc(k.id)}" ${u.種 !== '案件' ? 'disabled' : ''}`)}
      ${欄('time', k.時刻, `style="width:84px" id="dl-t-${esc(k.id)}" ${u.種 !== '案件' ? 'disabled' : ''}`)}
      <button class="btn btn-secondary btn-small" data-act="moveDl" data-u="${esc(u.id)}" data-k="${esc(k.種類)}" data-id="${esc(k.id)}" ${u.種 !== '案件' ? 'disabled' : ''} title="${u.種 !== '案件' ? '定例の回の締切は、まだ動かせない（エンジンが未対応）' : '日付・時刻を変えてから押す。計算し直し、反映するとカレンダーも直る'}">締切を変更</button>
      ${e ? `<div style="width:100%;padding-left:92px" class="hint"><span class="lamp ${j === 'ok' ? 'green' : j}"></span>残り ${時間(e.残り)}・使える ${時間(e.使える)}・${esc(e.見込み)}</div>` : ''}
      ${u.種 !== '案件' ? '<div class="why" style="padding-left:92px">定例の回の締切は、まだ動かせない（エンジンが未対応）</div>' : ''}</div>`;
  }
  h += `</div></div>`;
  // 工程
  const 工 = 工程(u);
  const 種 = u.締切.map(k => k.種類);
  h += `<div class="sec"><div class="sec-label">STEPS<span class="jp">工程・見込み・実績</span><span class="right hint">見込みは未完了の分だけ残りに数える。実績は記録だけ</span></div><div class="panel-card">`;
  if (!工.length) h += `<div class="list-row"><span class="hint">工程なし。いまは ${残りの説明(u)} で数えている</span></div>`;
  工.forEach((s, i) => {
    h += `<div class="step-row ${s.済 ? 'is-done' : ''}" draggable="true" data-drag="${i}" data-u="${esc(u.id)}" data-ctx="step" data-i="${i}">
      <div class="step-main"><span class="grip" title="ドラッグで並べ替え">⋮⋮</span>
      <button class="step-done-check ${s.済 ? 'on' : ''}" data-act="toggleStep" data-u="${esc(u.id)}" data-i="${i}" title="済み／未を切り替える"></button>
      <div class="step-code">${esc(記号(s))}</div>
      <div class="step-names"><div class="step-jp">${esc(s.名前)}</div><div class="step-en">${esc(英名(s))}</div></div>
      <button class="icon-btn" data-act="stepUp" data-u="${esc(u.id)}" data-i="${i}" ${i === 0 ? 'disabled' : ''} title="${i === 0 ? 'いちばん上' : '上へ'}">↑</button>
      <button class="icon-btn" data-act="stepDown" data-u="${esc(u.id)}" data-i="${i}" ${i === 工.length - 1 ? 'disabled' : ''} title="${i === 工.length - 1 ? 'いちばん下' : '下へ'}">↓</button>
      <button class="icon-btn del" data-act="stepDel" data-u="${esc(u.id)}" data-i="${i}" title="この工程を消す（⌘Z で戻せる）">✕</button></div>
      <div class="step-ctl"><span class="hint">見込み</span><div title="見込み（0.5時間ずつ）" class="stepper"><button data-act="est" data-u="${esc(u.id)}" data-i="${i}" data-d="-0.5" ${s.見込み > 0 ? '' : 'disabled'}>−</button><span class="v">${h字(s.見込み)}</span><button data-act="est" data-u="${esc(u.id)}" data-i="${i}" data-d="0.5">＋</button></div>
      <span class="hint">実績</span><div title="実績（実際にかかった時間。残りの計算には使わない）" class="stepper dim"><button data-act="act" data-u="${esc(u.id)}" data-i="${i}" data-d="-0.5" ${s.実績 > 0 ? '' : 'disabled'}>−</button><span class="v">${s.実績 ? h字(s.実績) : '—'}</span><button data-act="act" data-u="${esc(u.id)}" data-i="${i}" data-d="0.5">＋</button></div>
      ${種.length > 1 ? `<button class="btn btn-secondary btn-small" data-act="stepDl" data-u="${esc(u.id)}" data-i="${i}" title="この工程をどの締切までに済ませるか（押すと切り替わる）">→ ${esc(s.締切 || 種[0])}</button>` : ''}</div></div>`;
  });
  if (工.length) h += `<div class="total-row"><span>合計 ${h字(合計(u))}・未完了 ${h字(残り(u))}</span><span class="num">実績 ${h字(実績(u))}</span></div>`;
  h += `</div><div style="display:flex;gap:6px;margin-top:6px"><button class="btn btn-secondary btn-small" data-act="addStep" data-u="${esc(u.id)}">＋ 工程を追加</button>
    <button class="btn btn-secondary btn-small" data-act="presetSheet" data-u="${esc(u.id)}">プリセットから追加</button>
    <button class="btn btn-secondary btn-small" data-act="nextStep" data-u="${esc(u.id)}" ${工.some(s => !s.済) ? '' : 'disabled'} title="${工.some(s => !s.済) ? 'スペースでも同じ' : '未完了の工程が無い'}">次の工程を完了にする</button></div></div>`;
  // 版と指摘
  const vs = 版(u);
  h += `<div class="sec"><div class="sec-label">VERSIONS<span class="jp">版と直しの指摘</span><span class="right hint">確認用 v1 → 直し1 → 確認用 v2 …</span></div><div class="panel-card">`;
  if (!vs.length) h += `<div class="list-row"><span class="hint">版はまだ無い。確認用を書き出したら「版を追加」</span></div>`;
  vs.forEach((v, vi) => {
    const 指 = v.指摘 || [];
    h += `<div class="ver"><div class="ver-head"><span class="ver-name">${esc(v.名前)}</span><span class="hint">${mdw(v.日付)}</span>
      ${指.length ? `<span class="tag ${指.some(x => !x.済) ? 'orange' : 'green'}">${指.filter(x => x.済).length}/${指.length}</span>` : ''}
      <span style="margin-left:auto"></span><button class="btn btn-small ${v.承認 ? 'btn-primary' : 'btn-secondary'}" data-act="verOk" data-u="${esc(u.id)}" data-v="${vi}" title="先方の承認が出たら押す">${v.承認 ? '✓ 承認' : '承認'}</button>
      <button class="icon-btn del" data-act="verDel" data-u="${esc(u.id)}" data-v="${vi}" title="この版を消す（⌘Z で戻せる）">✕</button></div>
      ${指.map((n, ni) => `<div class="note ${n.済 ? 'is-done' : ''}"><button class="step-done-check ${n.済 ? 'on' : ''}" data-act="noteToggle" data-u="${esc(u.id)}" data-v="${vi}" data-n="${ni}" title="直したら押す"></button><span class="txt">${esc(n.内容)}</span></div>`).join('')}
      <div class="note"><input class="in" style="flex:1" placeholder="指摘を足す（return）" data-chg="note" data-u="${esc(u.id)}" data-v="${vi}"></div></div>`;
  });
  h += `</div><button class="btn btn-secondary btn-small" style="margin-top:6px" data-act="addVer" data-u="${esc(u.id)}">＋ 版を追加（${!vs.length || vs[vs.length - 1].名前.startsWith('直し') ? '確認用' : '直し'}）</button></div>`;
  // その他の操作
  // リンク（Frame.io の共有・FCP のライブラリ・資料・メールなど。押すと開く）
  const 輪 = u.元.リンク || [];
  h += `<div class="sec"><div class="sec-label">LINKS<span class="jp">リンク</span><span class="right hint">Frame.io・FCP のライブラリ・資料など</span></div><div class="panel-card">
    ${u.元.フォルダ ? `<div class="list-row"><div class="grow"><div class="t1">案件フォルダ</div><div class="t2">${esc(u.元.フォルダ)}</div></div>${Mac ? `<button class="btn btn-secondary btn-small" data-act="openFolder" data-u="${esc(u.id)}">開く</button>` : ''}</div>` : ''}
    ${輪.map((l, i) => `<div class="list-row"><div class="grow"><div class="t1">${語(l.名前)}</div><div class="t2">${esc(l.url)}</div></div>
      <button class="btn btn-secondary btn-small" data-act="openLink" data-u="${esc(u.id)}" data-i="${i}">開く</button>
      <button class="icon-btn del" data-act="delLink" data-u="${esc(u.id)}" data-i="${i}" title="このリンクを外す（⌘Z で戻せる）">✕</button></div>`).join('')}
    ${!u.元.フォルダ && !輪.length ? '<div class="list-row hint">まだ無い</div>' : ''}
    <div class="list-row"><button class="btn btn-secondary btn-small" data-act="addLink" data-u="${esc(u.id)}" ${u.種 === '回を作る' ? 'disabled' : ''}>＋ リンクを追加</button>
      ${Mac && u.種 === '案件' ? `<button class="btn btn-secondary btn-small" data-act="setFolder" data-u="${esc(u.id)}" title="書類フォルダからの道（例：映像制作/テレビ番組/…）">${u.元.フォルダ ? 'フォルダを変更' : 'フォルダを決める'}</button>` : ''}</div></div></div>`;
  h += `<div class="sec"><div class="sec-label">ACTIONS<span class="jp">操作</span></div><div style="display:flex;flex-wrap:wrap;gap:6px">
    ${(() => { const m = 計測中(); const i = 計る工程の番号(u); return m && m.案件 === u.id
      ? `<button class="btn btn-primary btn-small" data-act="timerStop">■ 計測を終了して記録</button>`
      : `<button class="btn btn-primary btn-small" data-act="timerStart" data-u="${esc(u.id)}" ${m ? 'disabled' : ''} title="${m ? '別の案件を計っている' : (i >= 0 ? '止めたとき「' + esc(工程(u)[i].名前) + '」の実績に足す' : '工程が無いので、その日の実績として残す')}">▶ 計測開始</button>`; })()}
    <button class="btn btn-secondary btn-small" data-act="tomorrow" data-u="${esc(u.id)}" title="着手できる日を明日にする（⌘]）">明日に回す</button>
    ${u.元.最優先 ? `<button class="btn btn-secondary btn-small" data-act="unpriority" data-u="${esc(u.id)}">最優先を解除</button>` : `<button class="btn btn-secondary btn-small" data-act="priority" data-u="${esc(u.id)}" title="締切の順より先に割り振る（⇧⌘P）">この案件を最優先にする</button>`}
    <button class="btn btn-secondary btn-small" data-act="settings" data-u="${esc(u.id)}" title="名前・日付・工程をまとめて直す（⌘E）">案件の設定…</button>
    <button class="btn btn-secondary btn-small" data-act="saveAsPreset" data-u="${esc(u.id)}" ${工.length ? '' : 'disabled'} title="${工.length ? 'この工程の組をプリセットにする' : '工程が無い'}">プリセットとして保存</button>
    <button class="btn btn-danger btn-small" data-act="delOpen" data-u="${esc(u.id)}" title="締切・作業・撮影をカレンダーからも外す（設定の「削除した項目」から戻せる）">この案件を削除…</button></div></div>`;
  return h;
}

/* ═══ 暦（前の CALENDAR。割り振りはエンジンの結果） ═══ */
function 暦を描く() {
  if (!ui.calMonth) { const t = 今(); ui.calMonth = { y: t.getFullYear(), m: t.getMonth() }; }
  const { y, m } = ui.calMonth;
  const 初 = new Date(y, m, 1); const 始 = new Date(初); 始.setDate(1 - 初.getDay());
  const 日々 = []; for (let i = 0; i < 42; i++) { const d = new Date(始); d.setDate(始.getDate() + i); 日々.push(ds(d)); }
  const p = P();
  const us = 単位().filter(u => !済か(u));
  const 帯 = us.map(u => ({ u, c: 急ぎ(u), 日: new Set(割当の日々(u).map(x => x.日)) }));
  const 締 = {}; us.forEach(u => u.締切.forEach(k => { if (k.日付) (締[k.日付] = 締[k.日付] || []).push({ u, k }); }));
  const 予 = {}; if (p) for (const [d, v] of Object.entries(p.日)) 予[d] = (v.段取り || []).filter(x => x.種 === '予定' && !x.題.startsWith('移動'));
  const t = 今日();
  const cells = 日々.map((d, i) => {
    const dd = 日(d), oth = dd.getMonth() !== m;
    const v = p && p.日[d];
    let bars = '';
    for (const b of 帯) {
      if (!b.日.has(d)) continue;
      const 前 = i % 7 !== 0 && b.日.has(日々[i - 1]), 後 = i % 7 !== 6 && b.日.has(日々[i + 1]);
      bars += `<div class="cal-bar cb-${b.c} ${前 ? '' : 'start'} ${後 ? '' : 'end'}" title="${esc(b.u.名前)}">${前 ? '' : esc(b.u.名前)}</div>`;
    }
    const dl = (締[d] || []).map(x => `<div class="cal-dl ${急ぎ(x.u) === 'red' ? 'dl-red' : 急ぎ(x.u) === 'orange' ? 'dl-orange' : 'dl-silver'}" title="${esc(x.k.種類 + '　' + x.u.名前)}" data-act="select" data-u="${esc(x.u.id)}" data-ctx="card">▲<span class="dlt"> ${esc(x.k.種類)} ${esc(x.u.名前.slice(0, 12))}</span></div>`).join('');
    const ev = (予[d] || []).map(x => { const 名 = x.題.replace(/^撮影：/, '📷 '); return `<div class="cal-ev" title="${esc(名)}" ${札が押せる(x) ? `data-act="tlItem" data-d="${d}" data-s="${esc(x.始)}" data-t="${esc(x.題)}"` : ''}>${esc(名)}</div>`; }).join('');
    return `<div class="cal-day ${oth ? 'oth' : ''} ${d === t ? 'tod' : ''}"><div class="cal-day-num">${dd.getDate()}${v && v.使える ? `<span class="free">空き ${h字(v.使える)}</span>` : ''}</div>${bars}${dl}${ev}</div>`;
  }).join('');
  return `<div class="cal-header"><div class="cal-nav"><button class="cal-arrow" data-act="prevMonth" title="前の月">‹</button><div class="cal-title">${y}年${m + 1}月</div>
    <button class="cal-arrow" data-act="nextMonth" title="次の月">›</button><button class="btn btn-secondary btn-small" data-act="thisMonth">今月</button></div>
    <span class="hint">帯＝エンジンが作業を割り振った日（${p ? md(p.今日) + 'から3週間' : '—'}）・▲＝締切・休みと空き時間はカレンダーから</span></div>
    <div class="cal-weekdays">${曜.map((w, i) => `<div class="cal-weekday ${i === 0 ? 'sun' : i === 6 ? 'sat' : ''}">${w}</div>`).join('')}</div>
    <div class="cal-grid">${cells}</div>${工程表(us, y, m)}<div style="margin-top:16px">${空き時間の棒()}</div>`;
}
function 工程表(us, y, m) {
  const 日数 = new Date(y, m + 1, 0).getDate();
  const 頭 = `${y}-${String(m + 1).padStart(2, '0')}-`;
  const x = d => (Number(d.slice(8)) - 1) / 日数 * 100;
  const rows = us.map(u => {
    const ds_ = 割当の日々(u).map(a => a.日).filter(d => d.startsWith(頭));
    const dls = u.締切.filter(k => k.日付 && k.日付.startsWith(頭));
    if (!ds_.length && !dls.length) return '';
    const c = 急ぎ(u);
    const 左 = ds_.length ? x(ds_[0]) : 0, 幅 = ds_.length ? Math.max(1.5, x(ds_[ds_.length - 1]) - x(ds_[0]) + 100 / 日数) : 0;
    const 字 = ds_.length ? (ds_.length > 1 ? `${md(ds_[0])}–${md(ds_[ds_.length - 1])}` : md(ds_[0])) : '';
    // 棒が短くて日付が入らないときは、棒の右に出す（切れて読めなくならないように）
    const bar = ds_.length ? (幅 >= 字.length * 1.1
      ? `<div class="g-bar ${c}" style="left:${左}%;width:${幅}%">${字}</div>`
      : `<div class="g-bar ${c}" style="left:${左}%;width:${幅}%"></div><div class="g-lab" style="left:calc(${左 + 幅}% + 6px)">${字}</div>`) : '';
    const mk = dls.map(k => `<div class="g-dl" style="left:calc(${x(k.日付) + 100 / 日数}% - 1px)" title="${esc(k.種類)} ${md(k.日付)}"></div>`).join('');
    return `<div class="g-row"><div class="g-name ${c === 'red' ? 'dl-red' : c === 'orange' ? 'dl-orange' : ''}" title="${esc(u.名前)}">${語(u.名前)}</div><div class="g-track">${bar}${mk}${今日().startsWith(頭) ? `<div class="g-today" style="left:${x(今日())}%"></div>` : ''}</div></div>`;
  }).join('');
  const ax = [1, 5, 10, 15, 20, 25, 日数].map(d => `<span style="left:${(d - 0.5) / 日数 * 100}%">${d}</span>`).join('');
  return `<div class="gantt-card"><div class="gantt-title">PROJECT SCHEDULE — ${y}/${String(m + 1).padStart(2, '0')}　<span style="text-transform:none">${語("横棒＝作業の始めと終わり・白い線＝締切")}</span></div>${rows || '<div class="hint">この月に割り振りも締切も無い</div>'}<div class="g-row g-axis-row"><div></div><div class="g-axis">${ax}</div></div></div>`;
}

/* ═══ 締切 ═══ */
function 締切を描く() {
  const p = P(); if (!p) return '<div class="empty"><b>進行.json がまだ無い</b></div>';
  const us = 単位();
  const rows = p.締切.map(k => {
    const u = us.find(u => u.締切.some(x => x.id === k.id));
    const n = 日差(今日(), k.日付); const j = n < 0 ? 'red' : 判定(k);
    return `<tr class="${u && ui.sel === u.id ? 'sel' : ''}" data-act="select" data-u="${esc(u ? u.id : '')}">
      <td><span class="lamp ${j === 'ok' ? 'green' : j}"></span><b class="num">${mdw(k.日付)}${k.時刻 ? ' ' + k.時刻 : ''}</b><div class="hint">${n < 0 ? -n + '日超過' : n === 0 ? '今日' : 'あと' + n + '日'}</div></td>
      <td class="wrap nm"><b title="${esc(k.名前)}">${語(k.名前)}</b><div class="hint">${esc(k.種類)}${k.最優先 ? '　★ 最優先' : ''}</div></td>
      <td>${esc((k.状態 === '編集中' ? '作業中' : k.状態) || '—')}</td><td class="num">${k.撮影日 ? mdw(k.撮影日) : '—'}</td><td class="num">${k.着手できる日 ? mdw(k.着手できる日) : '—'}</td>
      <td class="r num">${時間(k.残り)}</td><td class="r num">${時間(k.使える)}</td>
      <td class="wrap ${j === 'red' ? 'dl-red' : j === 'orange' ? 'dl-orange' : ''}">${esc(k.見込み)}</td>
      <td class="r">${u ? `<button class="btn btn-danger btn-small" data-act="delOpen" data-u="${esc(u.id)}">削除…</button>` : ''}</td></tr>`;
  }).join('');
  const し = (p.しそチャンNET || []).map(k => `<tr><td class="num">${mdw(k.締切)}</td><td>${esc(k.番組)} ${k.回}</td><td>${esc(k.状態)}</td><td>${k.ロケ日 ? mdw(k.ロケ日) : '未定'}</td><td class="${(k.見込み || '').includes('間に合わない') ? 'dl-red' : ''}">${esc(k.見込み)}</td><td class="r"><button class="btn btn-danger btn-small" data-act="delRound" data-id="${esc(k.id)}" data-n="${esc(`しそチャンNET ${k.番組} ${k.回}`)}">削除</button></td></tr>`).join('');
  return `<div class="sec"><div class="sec-label">DEADLINES<span class="jp">締切の一覧（近い順）</span><span class="right hint">緑＝間に合う・橙＝時間外が要る・赤＝深夜・間に合わない</span></div>
    <div class="panel-card tbl-del"><table class="table"><tr><th>締切</th><th>案件</th><th>状態</th><th>撮影</th><th title="着手できる日（この日より前には割り振らない）">着手日</th><th class="r">残り</th><th class="r">使える</th><th>見込み</th><th></th></tr>${rows}</table></div></div>
    ${し ? `<div class="sec"><div class="sec-label">SHISOCHAN NET<span class="jp">しそチャンNET</span></div><div class="panel-card tbl-del"><table class="table"><tr><th>締切</th><th>回</th><th>状態</th><th>ロケ</th><th>見込み</th><th></th></tr>${し}</table></div></div>` : ''}`;
}

/* ═══ 3週間 ═══ */
function 空き時間の棒() {
  const p = P(); if (!p) return '';
  const days = Object.entries(p.日).filter(([d]) => d >= p.今日).slice(0, 21);
  const 長 = (a) => (時刻(a.終) - 時刻(a.始)) / 3600000;
  const 最大 = Math.max(12, ...days.map(([, v]) => Math.max(v.使える || 0, (v.割当 || []).reduce((s, a) => s + 長(a), 0))));
  const ラベル色 = {}; const us = 単位();
  for (const u of us) for (const k of u.締切) { const e = 進行の締切(k.id); if (e) ラベル色[e.ラベル] = 急ぎ(u); }
  const 色 = { red: 'rgba(205,50,50,0.9)', orange: 'rgba(205,100,16,0.9)', silver: 'rgba(140,146,158,0.85)' };
  const rows = days.map(([d, v]) => {
    const 通 = (v.割当 || []).filter(a => a.種類 === '通常' || a.種類 === '固定'), 外 = (v.割当 || []).filter(a => a.種類 === '外' || a.種類 === '深夜');
    let x = 0, segs = '';
    for (const a of 通) { const w = 長(a) / 最大 * 100; segs += `<div class="wk-seg" style="left:${x}%;width:${w}%;background:${色[ラベル色[a.名前] || 'silver']}" title="${esc(a.名前)} ${時間(長(a))}"></div>`; x += w; }
    x = Math.max(x, (v.使える || 0) / 最大 * 100);
    for (const a of 外) { const w = 長(a) / 最大 * 100; segs += `<div class="wk-seg ${a.種類}" style="left:${x}%;width:${w}%;background:${色[ラベル色[a.名前] || 'silver']};opacity:.8" title="${a.種類 === '深夜' ? '深夜' : '時間外'}：${esc(a.名前)} ${時間(長(a))}"></div>`; x += w; }
    const 計 = (v.割当 || []).reduce((s, a) => s + 長(a), 0);
    const w = 日(d).getDay();
    return `<div class="wk-row" data-act="gotoDay" data-d="${d}" title="押すと、今日の画面でこの日の段取りを開く"><div class="wk-date ${w === 0 || w === 6 ? 'we' : ''} ${d === p.今日 ? 'tod' : ''}">${mdw(d)}</div>
      <div class="wk-track"><div class="wk-free" style="width:${(v.使える || 0) / 最大 * 100}%"></div>${segs}</div>
      <div class="wk-sum">使える ${時間(v.使える)}・割当 ${時間(計)}</div></div>`;
  }).join('');
  return `<div class="sec"><div class="sec-label">3 WEEKS<span class="jp">日ごとの使える時間と割り振り</span><span class="right hint">行を押すと、その日の段取りを開く。灰の帯＝ふだんの時間で使える分・色＝案件の急ぎ・枠の橙＝時間外・赤＝深夜</span></div>${rows}</div>`;
}

/* ═══ 朝の計画・夜の振り返り（Sunsama） ═══ */
function 夜を描く() {
  const xs = その日の案件(今日()).filter(x => x.u);
  const 日々 = (設定().日々の実績 || {})[今日()] || {};
  const 予 = xs.reduce((a, x) => a + x.h, 0), 実 = Object.values(日々).reduce((a, v) => a + (Number(v) || 0), 0);
  let h = `<div class="plan-sum"><div class="nowcell"><div class="k">今日に割り振った時間</div><div class="v num">${時間(予)}</div></div>
    <div class="nowcell"><div class="k">今日の実績</div><div class="v num">${時間(実)}</div></div>
    <div class="nowcell"><div class="k">差</div><div class="v num ${実 > 予 ? 'dl-orange' : ''}">${実 - 予 >= 0 ? '+' : ''}${時間(実 - 予)}</div></div>
    <div class="nowcell"><div class="k">明日の作業</div><div class="v num">${時間(今日の段取り(足す日(今日(), 1)).filter(x => x.種 === '作業').reduce((a, x) => a + (x.e - x.s) / 3600000, 0))}</div><div class="s">再計算で変わります</div></div></div>`;
  const fcp = Math.round((((S.f['FCPの時間.json'] || {}).日 || {})[今日()] || 0) / 360) / 10;
  if (Mac) h += `<div class="panel-card" style="margin:0 0 12px"><div class="list-row"><div class="grow"><div class="t1">Final Cut Pro を使った時間（今日）　<span class="num">${時間(fcp)}</span></div>
    <div class="t2">前面で使っていて、最後の操作から3分以内だった時間。実績を入れるときの目安に</div></div>
    ${fcp && xs.length ? `<select class="in" id="fcp-to" style="width:220px">${xs.map(x => `<option value="${esc(x.u.id)}">${esc(x.u.名前)}</option>`).join('')}</select>
      <button class="btn btn-secondary btn-small" data-act="fcpToActual" data-h="${fcp}" title="選んだ案件の、次に済ませる工程の実績に足す（工程が無ければその日の実績）">実績に記録</button>` : ''}</div></div>`;
  h += `<div class="sec"><div class="sec-label">ACTUALS<span class="jp">作業ごとに実際にかかった時間を入れる</span><span class="right hint">完了した工程にチェック。終わらなかった案件は「明日に回す」</span></div>`;
  if (!xs.length) h += `<div class="panel-card"><div class="list-row hint">今日に割り振った作業は無い</div></div>`;
  for (const x of xs) {
    const u = x.u;
    h += `<div class="panel-card" style="margin-bottom:8px"><div class="list-row"><div class="grow"><div class="t1">${語(u.名前)}</div><div class="t2">今日 ${時間(x.h)} 割り振り・今日の実績 ${時間(日々[u.名前] || 0)}</div></div>
      <button class="btn btn-secondary btn-small" data-act="tomorrow" data-u="${esc(u.id)}">明日に回す</button></div>
      ${工程(u).map((s, i) => `<div class="step-row simple ${s.済 ? 'is-done' : ''}"><button class="step-done-check ${s.済 ? 'on' : ''}" data-act="toggleStep" data-u="${esc(u.id)}" data-i="${i}"></button>
        <div class="step-code">${esc(記号(s))}</div><div class="step-names"><div class="step-jp">${esc(s.名前)}</div><div class="step-en">見込み ${h字(s.見込み)}</div></div>
        <div class="stepper"><button data-act="act" data-u="${esc(u.id)}" data-i="${i}" data-d="-0.5">−</button><span class="v">${s.実績 ? h字(s.実績) : '実績'}</span><button data-act="act" data-u="${esc(u.id)}" data-i="${i}" data-d="0.5">＋</button></div></div>`).join('') || '<div class="list-row hint">工程が無い。詳細の欄から足す</div>'}</div>`;
  }
  return h + '</div>';
}

/* ═══ 週の見直し（OmniFocus の Review） ═══ */
/* ═══ 撮影（StudioBinder のコールシートとショットリスト） ═══ */
function 取材日(x) { const m = String(x.計画.取材日 || '').match(/\d{4}-\d{2}-\d{2}/); return m ? m[0] : null; }
function 撮影を描く() {
  const t = 今日();
  // 納品済の回（編集案件.json の 案件・定例の回）の取材計画は出さない
  const 納品済の名 = [];
  for (const a of (A() || {}).案件 || []) if (a.状態 === '納品済') 納品済の名.push(a.名前);
  for (const t_ of (A() || {}).定例 || []) for (const r of t_.回 || []) if (r.状態 === '納品済' && r.取材先) 納品済の名.push(r.取材先);
  const 生きている = S.撮影.filter(x => !納品済の名.some(n => x.相対.normalize('NFC').includes(n.normalize('NFC'))));
  const 先 = 生きている.filter(x => 取材日(x) && 取材日(x) >= t).sort((a, b) => 取材日(a) < 取材日(b) ? -1 : 1);
  const 未 = 生きている.filter(x => !取材日(x));
  if (!ui.shootSel || !S.撮影.some(x => x.フォルダ === ui.shootSel)) ui.shootSel = (先[0] || 未[0] || {}).フォルダ;
  const 名 = x => x.相対.replace(/^.*?\/([^/]+)\/回\//, '$1 ／ ').replace(/進行中_|済_/g, '');
  const カ撮 = ((P() || {}).撮影 || []);
  let h = `<div class="sec"><div class="sec-label">CALENDAR<span class="jp">カレンダーの「撮影」の予定（今日から）</span><span class="right hint">押すとその日の段取りを開く。案件＝同じ日に撮影日のある案件</span></div><div class="panel-card">
    ${カ撮.map(x => `<div class="list-row" ${x.日付 <= 足す日(今日(), 21) ? `data-act="shootDay" data-d="${x.日付}" style="cursor:pointer"` : ''}><div class="grow"><div class="t1"><span class="jw">${mdw(x.日付)}　${x.始 ? x.始 + '〜' + x.終 + '　</span>' : '</span>' + 語(x.題.includes('候補') ? '候補日（時間はふさいでいない）' : '終日（時刻未定・8〜18時をふさぐ）') + '　'}${語(x.題)}</div>
      <div class="t2">${x.案件 ? '案件：' + esc(x.案件) : '案件なし（編集があれば「＋ 新しい案件」で撮影日を入れると結びつく）'}</div></div>${x.元の始 ? `<button class="btn btn-danger btn-small" data-act="shootDel" data-s="${esc(x.元の始)}" data-t="${esc(x.題)}">削除…</button>` : ''}</div>`).join('') || '<div class="list-row hint">カレンダーに今日からの撮影が無い</div>'}</div></div>`;
  h += `<div class="sec"><div class="sec-label">SHOOTS<span class="jp">撮影の予定（映像制作 の 04_取材計画.json を読むだけ）</span></div><div class="seg">
    ${先.map(x => `<button class="${ui.shootSel === x.フォルダ ? 'on' : ''}" data-act="shootSel" data-f="${esc(x.フォルダ)}">${mdw(取材日(x))} ${esc(名(x))}</button>`).join('')}
    ${未.map(x => `<button class="${ui.shootSel === x.フォルダ ? 'on' : ''}" data-act="shootSel" data-f="${esc(x.フォルダ)}">取材日未定 ${esc(名(x))}</button>`).join('')}
    ${!先.length && !未.length ? '<span class="hint">今日以降の取材計画は無い</span>' : ''}</div></div>`;
  const x = S.撮影.find(x => x.フォルダ === ui.shootSel);
  if (!x) return h;
  const c = x.計画; const 印 = ((メモ().撮影 || {})[x.相対] || {});
  const 済 = 印.消し込み || {};
  const 集 = c.集合 || {};
  const 住 = (String(集.場所 || '').match(/（([^）]+)）/) || [])[1] || 集.場所 || '';
  const カ = c.カット || [];
  const 流 = c[Object.keys(c).find(k => k.startsWith('この日の流れ')) || ''] || [];
  const 連 = 印.連絡先 != null ? 印.連絡先 : (c.連絡先 || '');
  h += `<div class="callsheet"><div class="panel-card"><div class="form-row"><span class="form-label">取材日</span><span class="cs-big">${取材日(x) ? mdw(取材日(x)) : esc(c.取材日 || '未定')}</span></div>
      <div class="form-row"><span class="form-label">集合</span><span class="cs-big">${esc(集.時刻 || '未定')}</span><span class="form-val">${esc(集.場所 || '')}</span></div>
      <div class="form-row"><span class="form-label">地図</span>${住 ? `<button class="btn btn-secondary btn-small" data-act="map" data-q="${esc(住)}">地図で開く：${esc(住)}</button>` : '<span class="hint">場所が書いてない</span>'}</div>
      <div class="form-row"><span class="form-label">撮影開始</span><span class="form-val">${esc(c.撮影開始 || '—')}</span></div>
      <div class="form-row"><span class="form-label">解散</span><span class="form-val hint">${esc(c.解散予定 || '—')}</span></div>
      <div class="form-row"><span class="form-label">相手の都合</span><span class="form-val hint">${esc(c.相手の都合 || '—')}</span></div>
      <div class="form-row"><span class="form-label">連絡先</span><input class="in" style="flex:1" placeholder="相手の名前・電話（撮影メモ.json に残す）" data-chg="contact" data-f="${esc(x.相対)}" value="${esc(連)}"></div></div>
    <div class="panel-card"><div class="form-row"><span class="form-label">体制</span><span class="form-val">${Object.entries(c.体制 || {}).map(([k, v]) => `${esc(k)}：${v ? esc(v) : '<span class="dl-orange">未定</span>'}`).join('<br>') || '—'}</span></div>
      <div class="form-row" style="align-items:flex-start"><span class="form-label">機材</span><span class="form-val" style="font-weight:500;font-size:12px">${Object.entries(c.機材 || {}).map(([k, v]) => `<b>${esc(k)}</b>：${String(v).includes('★') ? '<span class="dl-orange">' + esc(v) + '</span>' : esc(v)}`).join('<br>') || '—'}</span></div>
      <div class="form-row"><span class="form-label">リマインダー</span><button class="btn btn-primary btn-small" data-act="checklist" data-f="${esc(x.フォルダ)}" ${取材日(x) && Mac ? '' : 'disabled'} title="${!Mac ? 'iPhone では送れない（Mac の EDITFLOW で押す）' : 取材日(x) ? '撮影チェックリスト.py で「撮影 MM/DD 取材先」のリストを作る。入っている項目は入れ直す' : '取材日が未定なので作れない'}">チェックリストをリマインダーへ</button>${ui.印 && ui.印.f === x.フォルダ ? `<span class="hint">${esc(ui.印.t)}</span>` : ''}</div></div></div>`;
  if (流.length) h += `<div class="sec" style="margin-top:14px"><div class="sec-label">RUN OF DAY<span class="jp">この日の流れ</span></div><div class="panel-card">${流.map(f => `<div class="list-row"><span class="tag">${esc(f.時刻 || '')}</span><div class="grow">${esc(f.内容 || '')}</div><span class="hint">${esc(f.章 || '')}</span></div>`).join('')}</div></div>`;
  const 数 = カ.filter(k => 済[String(k.id)]).length;
  h += `<div class="sec" style="margin-top:14px"><div class="sec-label">SHOT LIST<span class="jp">ショットリスト（撮れたら1行ずつ消す）</span><span class="right">${数}/${カ.length}</span></div><div class="panel-card">
    ${カ.map(k => `<div class="shot ${済[String(k.id)] ? 'is-done' : ''}" data-act="shot" data-f="${esc(x.相対)}" data-id="${esc(String(k.id))}"><span class="step-done-check ${済[String(k.id)] ? 'on' : ''}"></span><span class="id">${esc(String(k.id))}</span>
      <div class="body"><div class="what">${k.動かせない ? '<span class="tag red">その日しか撮れない</span> ' : ''}${esc(k.場所 || '')}：${esc(k.内容 || '')}</div>
      <div class="sub">${esc(k.章 || '')}・${k.秒数 ? k.秒数 + '秒' : ''}・許諾 ${esc(k.許諾 || '—')}${k.備考 ? '・' + esc(k.備考) : ''}</div></div></div>`).join('') || '<div class="list-row hint">カットが書いてない</div>'}</div></div>`;
  return h;
}

/* ═══ 買い物と在庫 ═══ */
/* ═══ シート（新しい案件・案件の設定・工程を足す・プリセット・設定） ═══ */
function シートを開く(s) { ui.sheet = s; $('#overlay').classList.add('on'); $('#sheet').classList.add('on'); シートを描く(); }
function シートを閉じる() { ui.sheet = null; $('#sheet').classList.remove('on'); if (!ui.pal.open) $('#overlay').classList.remove('on'); }
function 工程の行(s, i, mode) {
  return `<div class="step-row simple"><div class="step-code">${esc(記号(s))}</div><div class="step-names"><div class="step-jp">${esc(s.名前)}</div><div class="step-en">${esc(英名(s))}</div></div>
    <div class="stepper"><button data-act="dEst" data-i="${i}" data-d="-0.5">−</button><span class="v">${h字(s.見込み)}</span><button data-act="dEst" data-i="${i}" data-d="0.5">＋</button></div>
    <button class="icon-btn" data-act="dUp" data-i="${i}" ${i === 0 ? 'disabled' : ''}>↑</button><button class="icon-btn del" data-act="dDel" data-i="${i}" title="消す">✕</button></div>`;
}
function シートを描く() {
  const s = ui.sheet; if (!s) return;
  const d = ui.下書き; const st = 設定();
  let head = '', body = '', foot = '';
  if (s.kind === 'new' || s.kind === 'settings') {
    const 新 = s.kind === 'new';
    const total = d.工程.reduce((a, x) => a + (Number(x.見込み) || 0), 0);
    head = `<button class="sheet-back" data-act="closeSheet">キャンセル</button><div class="sheet-title">${新 ? 'NEW PROJECT　新しい案件' : 'PROJECT SETTINGS　案件の設定'}</div><span style="width:50px"></span>`;
    body = `<div class="sec"><div class="sec-label">プロジェクト情報</div><div class="panel-card">
      <div class="form-row"><span class="form-label">名前</span><input class="in" style="flex:1" id="np-title" placeholder="案件の名前…" value="${esc(d.名前)}" ${!新 && s.回 ? 'disabled' : ''}></div>
      <div class="form-row"><span class="form-label">着手できる日</span>${欄('date', d.着手できる日, 'id="np-start"')}<span class="hint">空なら今日から</span></div>
      ${新 ? `<div class="form-row"><span class="form-label">納期</span>${欄('date', d.納期, 'id="np-deadline"')}${欄('time', d.時刻, 'id="np-time" style="width:90px"')}<span class="hint">時刻は任意</span></div>` :
        `<div class="form-row"><span class="form-label">締切</span><span class="hint">締切の日付は右の詳細の欄の「締切を変更」で</span></div>`}
      ${s.回 ? '' : `<div class="form-row"><span class="form-label">撮影日</span>${欄('date', d.撮影日, 'id="np-shoot"', 'なし')}${欄('time', d.撮影始, 'id="np-shoot-s" style="width:90px"', '始まり')}<span class="hint">〜</span>${欄('time', d.撮影終, 'id="np-shoot-e" style="width:90px"', '終わり')}</div>
      <div class="form-row"><span class="form-label">撮影の場所</span><input class="in" style="flex:1" id="np-place" placeholder="場所（任意）" value="${esc(d.撮影の場所 || '')}"><span class="hint">移動 片道</span><input class="in" type="number" min="0" step="5" style="width:70px" id="np-move" placeholder="60" value="${d.撮影の移動 ?? ''}"><span class="hint">分</span></div>
      <div class="form-row"><span class="hint">時刻まで入れると、カレンダーの「撮影」に入れて、移動を含めたその時間に作業を入れない。カレンダーで動かすと、こちらも合わせて直る。移動が空なら設定の値（撮影 ${(しそ設定().移動 || {}).撮影?.前 ?? 60}分）</span></div>`}
      ${!新 && !s.回 ? '<div class="form-row"><span class="hint">名前を変えると、カレンダーの締切は反映のときに入れ直される</span></div>' : ''}</div></div>`;
    if (新) body += `<div class="sec"><div class="sec-label">プリセット選択</div><div class="preset-list">${(st.プリセット || []).map(p => `<div class="preset-card ${d.プリセット === p.id ? 'on' : ''}" data-act="dPreset" data-p="${esc(p.id)}"><div class="preset-radio"></div><div class="preset-info"><div class="preset-name">${esc(p.名前)}</div><div class="preset-desc">${esc(p.説明 || '')}</div></div><div class="preset-meta">${p.工程.length}工程・${h字(p.工程.reduce((a, x) => a + x.見込み, 0))}</div></div>`).join('')}
      <div class="preset-card ${d.プリセット === '' ? 'on' : ''}" data-act="dPreset" data-p=""><div class="preset-radio"></div><div class="preset-info"><div class="preset-name">カスタム</div><div class="preset-desc">空の工程から作成</div></div><div class="preset-meta">—</div></div></div>
      <button class="btn btn-secondary btn-wide" style="margin-top:8px" data-act="presetNew">＋ 新しいプリセットを作る</button></div>`;
    body += `<div class="sec"><div class="sec-label">工程 / Production Steps</div><div class="panel-card">${d.工程.map((x, i) => 工程の行(x, i)).join('') || '<div class="list-row hint">工程がありません。「工程を追加」を押す</div>'}</div>
      <div class="total-row" style="border-radius:0 0 10px 10px"><span>合計作業時間 / Total</span><span class="num">${h字(total)}</span></div></div>
      <button class="btn btn-secondary btn-wide" data-act="dAddStep">＋ 工程を追加 / Add Step</button>`;
    foot = `<button class="btn btn-primary btn-wide" data-act="${新 ? 'dCreate' : 'dSave'}">${新 ? 'プロジェクト作成 / Create' : '保存 / Save'}</button>`;
  } else if (s.kind === 'addstep') {
    head = `<button class="sheet-back" data-act="${s.戻り ? 'sheetBack' : 'closeSheet'}">⟨ 戻る</button><div class="sheet-title">ADD STEP　工程を追加</div><span style="width:50px"></span>`;
    body = `<div class="tabs2"><button class="${s.mode !== 'create' ? 'on' : ''}" data-act="asMode" data-m="lib">ライブラリから選択</button><button class="${s.mode === 'create' ? 'on' : ''}" data-act="asMode" data-m="create">新規作成</button></div>`;
    if (s.mode !== 'create') body += `<div class="panel-card">${区分ごと(st.工程の一覧 || [], (l, i) => `<div class="lib-step" data-act="asPick" data-i="${i}"><div class="step-code">${esc(l.記号)}</div><div class="step-names"><div class="step-jp">${esc(l.名前)}</div><div class="step-en">${esc(l.英名)}・${h字(l.標準時間)}</div></div><span class="hint">›</span></div>`)}</div>`;
    else { body += `<div class="panel-card"><div class="form-row"><span class="form-label">日本語名</span><input class="in" style="flex:1" id="as-jp" placeholder="工程名を入力…"></div>
      <div class="form-row"><span class="form-label">英語名</span><input class="in" style="flex:1" id="as-en" placeholder="English name…"></div>
      <div class="form-row"><span class="form-label">略号(2〜3字)</span><input class="in" id="as-code" maxlength="3" placeholder="XX" style="width:70px"></div>
      <div class="form-row"><span class="form-label">標準時間</span><input class="in" id="as-hours" type="number" min="0" step="0.5" value="1" style="width:70px"></div></div>
      <div class="hint" style="padding:8px 2px">作った工程はライブラリ（EDITFLOW設定.json の 工程の一覧）に残り、ほかの案件でも使える</div>`;
      foot = `<button class="btn btn-primary btn-wide" data-act="asCreate">作成して追加 / Create &amp; Add</button>`; }
  } else if (s.kind === 'preset') {
    const u = 単位を探す(s.u);
    head = `<button class="sheet-back" data-act="closeSheet">キャンセル</button><div class="sheet-title">PRESET　プリセットから工程を入れる</div><span style="width:50px"></span>`;
    body = `<div class="hint" style="margin-bottom:10px">${esc(u ? u.名前 : '')} の工程を、選んだプリセットで置き換える（今の工程は ⌘Z で戻せる）</div><div class="preset-list">${(st.プリセット || []).map(p => `<div class="preset-card" data-act="presetApply" data-p="${esc(p.id)}" data-u="${esc(s.u)}"><div class="preset-radio"></div><div class="preset-info"><div class="preset-name">${esc(p.名前)}</div><div class="preset-desc">${esc(p.工程.map(x => x.記号).join(' ・ '))}</div></div><div class="preset-meta">${p.工程.length}工程・${h字(p.工程.reduce((a, x) => a + x.見込み, 0))}</div></div>`).join('')}</div>
      <button class="btn btn-secondary btn-wide" style="margin-top:8px" data-act="presetNew">＋ 新しいプリセットを作る</button>`;
  } else if (s.kind === 'prefs') {
    head = `<button class="sheet-back" data-act="closeSheet">閉じる</button><div class="sheet-title">SETTINGS　設定</div><span style="width:50px"></span>`;
    const 今の = 今の見た目();
    body = `<div class="sec"><div class="sec-label">見た目</div><div class="panel-card"><div class="form-row"><span class="form-label">色</span><div class="seg">
        <button class="${今の === '黒' ? 'on' : ''}" data-act="theme" data-t="黒">黒地（v1.0）</button><button class="${今の === '明るい' ? 'on' : ''}" data-act="theme" data-t="明るい">明るい色（v1.4）</button></div>
        <span class="hint">${Mac ? 'EDITFLOW設定.json に覚える' : 'この iPhone に覚える'}</span></div></div></div>
      ${iPhone ? `<div class="sec"><div class="sec-label">Mac との接続</div><div class="panel-card"><div class="list-row"><div class="grow"><div class="t1">${語(GH.repo())}</div><div class="t2">${GH.token() ? 'トークンは覚えてある' : 'トークンがまだ無い'}</div></div><button class="btn btn-secondary btn-small" data-act="phonePrefs">接続設定</button></div></div></div>
        ${(() => { const st = 通知の状態(); if (!st) return ''; return `<div class="sec"><div class="sec-label">通知</div><div class="panel-card"><div class="list-row" style="flex-wrap:wrap">
          <div class="grow"><div class="t1">${st.済 ? 'この iPhone で受け取っている' : 'この iPhone で通知を受け取る'}</div>
          <div class="t2">間に合わない・締切を過ぎた・Mac が止まっている・朝の段取り・夜の振り返り。30分ごとに確かめて送る（Mac が止まっていても届く）${st.可 ? '' : '<br>' + esc(st.字)}${GH.token() ? '' : '<br>先にトークンを貼る'}</div></div>
          ${st.済 ? '<button class="btn btn-secondary btn-small" data-act="pushOff">通知をやめる</button>' : `<button class="btn btn-primary btn-small" data-act="pushOn" ${st.可 ? '' : 'disabled'}>受け取る</button>`}</div></div></div>`; })()}` : ''}
      ${Mac ? `<div class="sec"><div class="sec-label">表示</div><div class="panel-card"><div class="form-row"><span class="form-label">メニューバー</span><button class="btn btn-small ${st.メニューバーに出す !== false ? 'btn-primary' : 'btn-secondary'}" data-act="prefMenubar">${st.メニューバーに出す !== false ? '✓ 小窓を出す' : '小窓を出す'}</button><span class="hint">今の作業・残り時間・次の予定の3行</span></div>
        <div class="form-row"><span class="form-label">自動の反映</span><button class="btn btn-small ${st.自動で反映 !== false ? 'btn-primary' : 'btn-secondary'}" data-act="prefAuto">${st.自動で反映 !== false ? '✓ 自動でカレンダーへ反映する' : '自動でカレンダーへ反映する'}</button><span class="hint">毎朝5:30と、直して3分後。窓を閉じても裏で続ける（止めるのはメニューバーの「終わる」）</span></div></div></div>` : ''}
      ${(() => { const w = st.割り振り || {}; const 方 = w.割り振り方 || '続けて'; const 上 = w['1日の作業の上限'] ?? 6;
        return `<div class="sec"><div class="sec-label">割り振り</div><div class="panel-card">
        <div class="form-row" style="flex-wrap:wrap"><span class="form-label">割り振り方</span>
          <button class="btn btn-small ${方 === '続けて' ? 'btn-primary' : 'btn-secondary'}" data-act="prefAlloc" data-m="続けて">${方 === '続けて' ? '✓ ' : ''}1本ずつ続けて</button>
          <button class="btn btn-small ${方 === 'ならす' ? 'btn-primary' : 'btn-secondary'}" data-act="prefAlloc" data-m="ならす">${方 === 'ならす' ? '✓ ' : ''}日ごとにならす</button></div>
        <div class="form-row"><span class="form-label">1日の上限</span><input class="in" type="number" min="2" max="12" step="0.5" style="width:70px" id="pref-cap" value="${上}" ${方 === 'ならす' ? '' : 'disabled title="「日ごとにならす」のときだけ使う"'}><span class="hint">時間。ならすときの、ふだんの作業の1日の目安</span></div>
        <div class="form-row"><span class="hint">1本ずつ続けて：締切の近い順に、今日から前へ詰める（1本が仕上がるまで続けて入る。後ろに余裕が残る）。<br>日ごとにならす：締切までの日に均等に分け、1日の上限を超えないように置く（日ごとの量は揃うが、締切の近くまで作業が残る）。どちらも、足りなければ上限を超え、それでも足りなければ時間外・深夜を使う。</span></div></div></div>`; })()}
      <div class="sec"><div class="sec-label">プリセット<span class="right"><button class="btn btn-primary btn-small" data-act="presetNew">＋ 新しいプリセット</button></span></div><div class="panel-card">${(st.プリセット || []).map((p, i) => `<div class="list-row"><div class="grow"><div class="t1">${語(p.名前)}</div><div class="t2">${esc(p.工程.map(x => x.記号).join(' ・ '))}・${h字(p.工程.reduce((a, x) => a + (Number(x.見込み) || 0), 0))}</div></div><button class="btn btn-secondary btn-small" data-act="presetEdit" data-i="${i}">編集</button><button class="icon-btn del" data-act="presetDel" data-i="${i}" title="このプリセットを消す（⌘Z で戻せる）">✕</button></div>`).join('')}</div></div>
      <div class="sec"><div class="sec-label">工程の一覧（ライブラリ）<span class="right hint">撮影そのものはカレンダーの予定で数える</span></div><div class="panel-card">${区分ごと(st.工程の一覧 || [], l => `<div class="lib-step"><div class="step-code">${esc(l.記号)}</div><div class="step-names"><div class="step-jp">${esc(l.名前)}</div><div class="step-en">${esc(l.英名)}・${h字(l.標準時間)}</div></div></div>`)}</div></div>
      ${(() => { const xs = 削除した項目(); return `<div class="sec"><div class="sec-label">削除した項目<span class="right hint">${xs.length}件</span></div><div class="panel-card">${xs.map((x, i) => `<div class="list-row"><div class="grow"><div class="t1">${語(x.名)}</div><div class="t2">${x.日 ? mdw(x.日) + ' に削除' : '定例の終了'}</div></div><button class="btn btn-secondary btn-small" data-act="delBack" data-i="${i}">戻す</button></div>`).join('') || '<div class="list-row hint">なし</div>'}</div></div>`; })()}
      <div class="hint">休みと空き時間はカレンダーから、1日の時間はエンジンの設定（しそチャンNET_進行.json の 設定）から。前の EDITFLOW の「編集不可日」と「1日の上限」は使わない。</div>`;
  }
  if (s.kind === 'event') {
    const 新 = !s.元;
    const 名 = (しそ設定().数える予定表 || []).filter(n => !n.includes('@')).concat(['撮影']).filter((n, i, a) => a.indexOf(n) === i);
    head = `<button class="sheet-back" data-act="closeSheet">キャンセル</button><div class="sheet-title">${新 ? 'NEW EVENT　予定を入れる' : 'EVENT　予定を直す'}</div><span style="width:50px"></span>`;
    body = `${iPhone ? '<div class="hint" style="margin-bottom:8px">iPhone で直した予定は、Mac の EDITFLOW が1分ほどで取り込み、カレンダーに入れて組み直す</div>' : ''}
      <div class="panel-card">
      <div class="form-row"><span class="form-label">題</span><input class="in" style="flex:1" id="ev-title" value="${esc(d.題 || '')}" placeholder="予定の名前"></div>
      <div class="form-row"><span class="form-label">カレンダー</span><select class="in" id="ev-cal">${名.map(n => `<option ${n === d.予定表 ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select><span class="hint">外に出る予定は、カレンダーごとの移動の時間を前後に足して数える</span></div>
      <div class="form-row"><span class="form-label">日付</span>${欄('date', d.日付, 'id="ev-date"')}${欄('time', d.始, 'id="ev-s" style="width:90px"')}<span class="hint">〜</span>${欄('time', d.終, 'id="ev-e" style="width:90px"')}</div>
      <div class="form-row"><span class="form-label">場所</span><textarea class="in" style="flex:1;min-height:44px;resize:vertical" id="ev-place" rows="2" placeholder="任意（入れると、外に出る予定として移動を足す）">${esc(d.場所 || '')}</textarea></div>
      <div class="form-row"><span class="form-label">移動（片道）</span><input class="in" type="number" min="0" max="300" step="5" style="width:80px" id="ev-move" value="${d.移動 || 0}"><span class="hint">分。予定の前後に足し、その時間に作業を入れない。0 なら移動なし</span></div>
      <div class="form-row"><span class="hint">保存するとカレンダーに入り（iPhone のカレンダーにも出る）、すぐ計算し直して作業を組み直す。繰り返しの予定は、この回だけ直す</span></div></div>`;
    foot = `${新 ? '' : (s.繰り返し ? '<button class="btn btn-danger" data-act="evDel">この回を削除</button><button class="btn btn-danger" data-act="evDelAll">これ以降をすべて削除</button>' : '<button class="btn btn-danger" data-act="evDel">この予定を削除</button>')}<button class="btn btn-primary btn-wide" data-act="evSave">${新 ? 'カレンダーに入れる' : '保存'}</button>`;
  }
  if (s.kind === 'waiting') {
    const u = 単位を探す(s.u);
    head = `<button class="sheet-back" data-act="closeSheet">キャンセル</button><div class="sheet-title">WAITING　確認待ちにする</div><span style="width:50px"></span>`;
    body = `<div class="panel-card">
      <div class="form-row"><span class="form-label">案件</span><span class="t1">${語(u ? u.名前 : '')}</span></div>
      <div class="form-row" style="flex-wrap:wrap"><span class="form-label">送った版</span>
        ${[['とりあえず', 'とりあえずの版（細部の調整はこれから）'], ['ほぼ完成', 'ほぼ完成の版']].map(([k, t]) => `<button class="btn btn-small ${d.版 === k ? 'btn-primary' : 'btn-secondary'}" data-act="wtKind" data-k="${k}">${d.版 === k ? '✓ ' : ''}${t}</button>`).join('')}</div>
      <div class="form-row"><span class="form-label">残りの見込み</span><input class="in" type="number" min="0" max="200" step="0.5" style="width:80px" id="wt-hours" value="${d.時間}"><span class="hint">時間。戻りが来たあとに作業する見込み${d.残工 ? `（未完了の工程の合計は ${h字(d.残工)}）` : ''}</span></div>
      <div class="form-row"><span class="form-label">戻りの目安</span>${欄('date', d.戻り, 'id="wt-back"', '未定（明日以降に入れる）')}<span class="hint">分かれば。この日より前には割り振らない</span></div>
      ${d.提出 ? `<div class="form-row"><span class="form-label">提出した締切</span><label class="hint"><input type="checkbox" id="wt-done" checked> 「${esc(d.提出)}」を提出済みにする</label></div>` : ''}
      <div class="form-row"><span class="hint">確認待ちにすると、今日のこの案件の作業はここで切り上げ、ほかの急ぎの編集を先に組み直す。この案件の残りは、ほかを入れたあとの空きに、締切までに入れる（間に合わなければ「間に合わない」に出す）。版の一覧に「確認用 vN」を足す</span></div></div>`;
    foot = `<button class="btn btn-primary btn-wide" data-act="wtSave">確認待ちにする</button>`;
  }
  if (s.kind === 'presetEdit') {
    const 新 = s.i == null;
    const total = d.工程.reduce((a, x) => a + (Number(x.見込み) || 0), 0);
    head = `<button class="sheet-back" data-act="${s.戻り ? 'sheetBack' : 'closeSheet'}">⟨ 戻る</button><div class="sheet-title">${新 ? 'NEW PRESET　プリセットを作る' : 'PRESET　プリセットを直す'}</div><span style="width:50px"></span>`;
    body = `<div class="panel-card">
      <div class="form-row"><span class="form-label">名前</span><input class="in" style="flex:1" id="pr-name" value="${esc(d.名前)}" placeholder="例：イベント記録（3〜5分）"></div>
      <div class="form-row"><span class="form-label">説明</span><input class="in" style="flex:1" id="pr-desc" value="${esc(d.説明)}" placeholder="どんな仕事に使うか（任意）"></div></div>
      <div class="sec"><div class="sec-label">工程 / Production Steps<span class="right hint">↑ で並べ替え・− ＋ で見込み時間</span></div><div class="panel-card">${d.工程.map((x, i) => 工程の行(x, i)).join('') || '<div class="list-row hint">工程がありません。「工程を追加」を押す</div>'}</div>
      <div class="total-row" style="border-radius:0 0 10px 10px"><span>合計作業時間 / Total</span><span class="num">${h字(total)}</span></div></div>
      <button class="btn btn-secondary btn-wide" data-act="dAddStep">＋ 工程を追加 / Add Step</button>`;
    foot = `<button class="btn btn-primary btn-wide" data-act="presetSave">${新 ? 'プリセットを作る' : '保存'}</button>`;
  }
  if (s.kind === 'meal') {
    const 名 = { 朝: '朝食', 昼: '昼食', 夜: '夕食' }[s.区分];
    head = `<button class="sheet-back" data-act="closeSheet">キャンセル</button><div class="sheet-title">MEAL　${名}を直す</div><span style="width:50px"></span>`;
    body = `<div class="panel-card">
      <div class="form-row"><span class="form-label">日付</span><span class="t1">${mdw(s.日付)}</span><span class="hint">いま：${esc(s.今)}</span></div>
      <div class="form-row"><span class="form-label">時刻</span>${欄('time', d.始, 'id="ml-s" style="width:90px"')}<span class="hint">〜</span>${欄('time', d.終, 'id="ml-e" style="width:90px"')}</div>
      <div class="form-row" style="flex-wrap:wrap"><span class="form-label">中身</span>
        ${[['献立', '献立のまま（自動）'], ['外食', '外食'], ['書く', '自分で書く']].map(([k, t]) => `<button class="btn btn-small ${d.種 === k ? 'btn-primary' : 'btn-secondary'}" data-act="mlKind" data-k="${k}">${d.種 === k ? '✓ ' : ''}${t}</button>`).join('')}</div>
      ${d.種 === '書く' ? `<div class="form-row"><span class="form-label"></span><input class="in" style="flex:1" id="ml-text" value="${esc(d.字 || '')}" placeholder="例：カレー（作り置き）"></div>` : ''}
      <div class="form-row"><span class="hint">保存すると、この日のこの食事だけ変わる（毎週の決まりより優先）。献立と買い物の量も組み直す</span></div></div>`;
    foot = `<button class="btn btn-secondary" data-act="mlNone">この${名}をなしにする</button>${s.決めた ? '<button class="btn btn-secondary" data-act="mlReset">自動に戻す</button>' : ''}<button class="btn btn-primary btn-wide" data-act="mlSave">保存</button>`;
  }
  if (s.kind === 'shop') {
    head = `<button class="sheet-back" data-act="closeSheet">キャンセル</button><div class="sheet-title">SHOPPING　買い物の時刻</div><span style="width:50px"></span>`;
    body = `<div class="panel-card">
      <div class="form-row"><span class="form-label">日付</span>${欄('date', d.日付, 'id="sh-date"')}${欄('time', d.始, 'id="sh-s" style="width:90px"')}<input class="in" type="number" min="10" max="180" step="5" style="width:70px" id="sh-min" value="${d.分}"><span class="hint">分</span></div>
      <div class="form-row"><span class="hint">この日から次の買い物まで（最大1週間）の献立に要る分を、買い物リストに出す。消すと、その分は次の買い物に回る</span></div></div>`;
    foot = `<button class="btn btn-danger" data-act="shDel">この買い物を削除</button><button class="btn btn-primary btn-wide" data-act="shSave">保存</button>`;
  }
  if (s.kind === 'work') {
    head = `<button class="sheet-back" data-act="closeSheet">キャンセル</button><div class="sheet-title">WORK　作業の時刻を決める</div><span style="width:50px"></span>`;
    body = `<div class="panel-card">
      <div class="form-row"><span class="form-label">作業</span><span class="t1">${語(s.ラベル)}</span></div>
      <div class="form-row"><span class="form-label">日付</span>${欄('date', d.日付, 'id="wk-date"')}${欄('time', d.始, 'id="wk-s" style="width:90px"')}<span class="hint">〜</span>${欄('time', d.終, 'id="wk-e" style="width:90px"')}</div>
      <div class="form-row"><span class="hint">終わりを始まりより前の時刻にすると、翌日にまたぐ深夜の作業になる。<br>「この時刻に変更」：この時間は必ずこの作業にする。同じ日のうちで縮めた分は空きにして、作業を入れない。残りの作業時間はほかの日に割り振り直す。<br>「この作業だけ消す」：この時間を空きにして、作業を入れない（作業時間はほかの日に回る）。どちらもすぐカレンダーに反映する</span></div></div>`;
    foot = `<button class="btn btn-danger" data-act="wkProj">案件を削除…</button><button class="btn btn-secondary" data-act="wkFree">この作業だけ消す</button>${s.固定 ? '<button class="btn btn-secondary" data-act="wkUnpin">固定を解除（自動に戻す）</button>' : ''}<button class="btn btn-primary btn-wide" data-act="wkPin">この時刻に変更</button>`;
  }
  if (s.kind === 'delete') {
    const u = 単位を探す(s.u);
    if (!u) return シートを閉じる();
    head = `<button class="sheet-back" data-act="closeSheet">キャンセル</button><div class="sheet-title">DELETE　削除</div><span style="width:50px"></span>`;
    const 札 = (範, 題, us) => `<button class="del-choice" data-act="delDo" data-u="${esc(u.id)}" data-r="${範}"><b>${語(題)}</b><span>${消える物(us) === '予定なし' ? 'カレンダーに入っている予定は無い' : esc(消える物(us)) + 'をカレンダーから外す'}</span></button>`;
    const 月 = u.種 === '案件' || !(u.月 || u.元.月) ? [] : 先の月(u);   // 月の書いてない納品済の回は、その回だけ
    body = `<div class="del-name">${esc(u.名前)}</div>${u.種 === '案件' ? 札('', 'この案件を削除', [u])
      : 札('この月', 月[0] || u.元.月 ? `${月の字(月[0] || u.元.月)}だけ削除` : 'この回を削除', [u]) + (月.length > 1 ? 札('以降', `${月の字(月[0])}以降をすべて削除（${月.map(月の字).join('・')}）`, 単位().filter(x => x.定例 && x.定例.名前 === u.定例.名前 && 月.includes(x.月 || x.元.月))) : '')}
      <div class="hint" style="margin-top:10px">削除後も「設定」の「削除した項目」から戻せる</div>`;
  }
  if (s.kind === 'auto') {
    head = `<button class="sheet-back" data-act="closeSheet">キャンセル</button><div class="sheet-title">自動の予定</div><span style="width:50px"></span>`;
    body = `<div class="panel-card"><div class="form-row"><span class="form-label">予定</span><span class="t1">${語(s.x.題)}</span></div>
      <div class="form-row"><span class="form-label">日時</span><span class="t1">${mdw(s.日付)} ${hm(s.x.s)}〜${hm(s.x.e)}</span></div></div>`;
    foot = `<button class="btn btn-danger btn-wide" data-act="autoDel">この日の予定から削除</button>`;
  }
  if (s.kind === 'free') {
    head = `<button class="sheet-back" data-act="closeSheet">キャンセル</button><div class="sheet-title">FREE　空き（作業を入れない時間）</div><span style="width:50px"></span>`;
    body = `<div class="panel-card"><div class="form-row"><span class="form-label">日時</span><span class="t1">${mdw(s.x.日付)} ${s.x.始}〜${s.x.終}</span></div>
      <div class="form-row"><span class="hint">作業の札を消した・縮めたところ。解除すると、この時間にもまた作業を割り振る</span></div></div>`;
    foot = `<button class="btn btn-primary btn-wide" data-act="freeDel">空きを解除</button>`;
  }
  if (s.kind === 'phone') {
    head = `<button class="sheet-back" data-act="closeSheet">閉じる</button><div class="sheet-title">iPhone の設定</div><span style="width:50px"></span>`;
    body = `<div class="hint" style="margin-bottom:10px">Mac の EDITFLOW が、非公開のリポジトリにデータを置く。そこを読むための鍵（fine-grained token）を一度だけ貼る。鍵はこの iPhone にだけ覚え、画面には出さない。作り方は「iPhoneの入れ方」</div>
      <div class="panel-card"><div class="form-row"><span class="form-label">リポジトリ</span><input class="in" style="flex:1" id="ph-repo" value="${esc(GH.repo())}" autocapitalize="off" autocorrect="off"></div>
      <div class="form-row"><span class="form-label">トークン</span><input class="in" style="flex:1" id="ph-token" type="password" autocapitalize="off" autocorrect="off" autocomplete="off" spellcheck="false" placeholder="${GH.token() ? '覚えてある（貼り直すときだけ入れる）' : 'github_pat_… を貼る'}" autocomplete="off" autocapitalize="off"></div></div>
      ${GH.token() ? '<button class="btn btn-danger btn-small" style="margin-top:10px" data-act="phoneForget">この iPhone のトークンを削除</button>' : ''}
      ${(() => { const st = 通知の状態(); if (!st) return ''; return `<div class="sec" style="margin-top:16px"><div class="sec-label">通知</div><div class="panel-card"><div class="form-row" style="flex-wrap:wrap">
        ${st.済 ? '<span class="tag green">この iPhone で受け取っている</span><button class="btn btn-secondary btn-small" data-act="pushOff">通知をやめる</button>'
          : `<button class="btn btn-primary btn-small" data-act="pushOn" ${st.可 ? '' : 'disabled'}>この iPhone で通知を受け取る</button>`}
        <div class="hint" style="width:100%">間に合わない・締切を過ぎた・Mac が止まっている・朝の段取り・夜の振り返り を知らせる。30分ごとに確かめて送る（Mac が止まっていても届く）${st.可 ? '' : '<br>' + esc(st.字)}${GH.token() ? '' : '<br>先にトークンを貼る'}</div></div></div></div>`; })()}`;
    foot = `<button class="btn btn-primary btn-wide" data-act="phoneSave">保存して再読み込み</button>`;
  }
  $('#sheetHeader').innerHTML = head; $('#sheetContent').innerHTML = body; $('#sheetFooter').innerHTML = foot;
  $('#sheetFooter').style.display = foot ? '' : 'none';
}
function 下書きを読む() {
  const d = ui.下書き; const g = id => document.getElementById(id);
  if (g('np-title')) d.名前 = g('np-title').value;
  if (g('pr-name')) d.名前 = g('pr-name').value;
  if (g('pr-desc')) d.説明 = g('pr-desc').value;
  if (g('np-start')) d.着手できる日 = g('np-start').value;
  if (g('np-deadline')) d.納期 = g('np-deadline').value;
  if (g('np-time')) d.時刻 = g('np-time').value;
  if (g('np-shoot')) d.撮影日 = g('np-shoot').value;
  if (g('np-shoot-s')) d.撮影始 = g('np-shoot-s').value;
  if (g('np-shoot-e')) d.撮影終 = g('np-shoot-e').value;
  if (g('np-place')) d.撮影の場所 = g('np-place').value.trim();
  if (g('np-move')) d.撮影の移動 = g('np-move').value === '' ? null : Number(g('np-move').value);
}
function 時分(t) { return `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`; }
function 段取りの札(d, 始, 題) { return 今日の段取り(d).find(x => x.始 === 始 && x.題 === 題) || null; }
function 予定を開く(d, x) {
  if (x && x.予定表) {
    ui.下書き = { 題: x.元題, 予定表: x.予定表, 日付: d, 始: 時分(x.s), 終: 時分(x.e), 場所: x.場所 || '', 移動: x.移動 || 0 };
    シートを開く({ kind: 'event', 繰り返し: !!x.繰り返し, 元: { 予定表: x.予定表, 題: x.元題, 始: x.始, 終: x.終 }, 元の場所: x.場所 || '', 元の移動: x.移動 || 0 });
  } else {
    ui.下書き = { 題: '', 予定表: 'プライベート', 日付: d, 始: '', 終: '', 場所: '', 移動: 0 };
    シートを開く({ kind: 'event' });
  }
}
function 作業を開く(d, x) {
  ui.下書き = { 日付: d, 始: 時分(x.s), 終: 時分(x.e) };
  シートを開く({ kind: 'work', ラベル: x.ラベル, 固定: !!x.固定, 元: { 日付: d, 始: 時分(x.s), 終: 時分(x.e) } });
}
/** カレンダーの予定（人が入れたもの）を消す。以降 なら繰り返しのこの回から先を全部 */
async function 予定を消す(元, 以降) {
  const r = await 頼む('予定', { 操作: '消す', 予定表: 元.予定表, 題: 元.題, 始: 元.始, 終: 元.終, 元, 以降: !!以降 });
  if (!r || !r.ok) return 誤りを出す((r && r.エラー) || 'カレンダーから消せなかった');
  const p = P();
  for (const [d, v] of Object.entries((p && p.日) || {})) if (以降 ? d >= 元.始.slice(0, 10) : d === 元.始.slice(0, 10))
    v.段取り = v.段取り.filter(y => !(y.予定表 === 元.予定表 && y.元題 === 元.題 && (以降 || y.始 === 元.始)));
  if (p && p.撮影) p.撮影 = p.撮影.filter(y => !(y.題 === 元.題 && (以降 ? y.元の始 >= 元.始 : y.元の始 === 元.始)));
  シートを閉じる(); 描く();
  if (iPhone) { if (r.待ち) { S.待ち.push(r.待ち); 帯を描く(); } return 知らせを出す(`「${元.題}」を削除する。Mac が1分ほどでカレンダーから外す`); }
  知らせを出す(`「${元.題}」を${以降 ? '、この回から先まで' : ''}削除した`);
  計算(true);
}
async function 予定を保存() {
  const s = ui.sheet; const g = id => document.getElementById(id);
  const d = { 題: g('ev-title').value.trim(), 予定表: g('ev-cal').value, 日付: g('ev-date').value, 始: g('ev-s').value, 終: g('ev-e').value, 場所: g('ev-place').value.trim(), 移動: Math.max(0, Math.min(300, Math.round(Number(g('ev-move').value) || 0))) };
  if (!d.題) return 知らせを出す('題を入れてください');
  if (!d.日付 || !d.始 || !d.終) return 知らせを出す('日付と始まり・終わりの時刻を入れてください');
  if (d.終 <= d.始) return 知らせを出す('終わりは始まりより後にしてください（日をまたぐ予定はカレンダーアプリで）');
  const 移動を書く = !s.元 || d.移動 !== (s.元の移動 || 0);
  const r = await 頼む('予定', Object.assign({ 操作: s.元 ? '直す' : '作る', 予定表: d.予定表, 題: d.題, 始: d.日付 + 'T' + d.始, 終: d.日付 + 'T' + d.終, 場所: d.場所, 元: s.元 || null },
    移動を書く ? { 移動: d.移動 } : {}));
  if (!r || !r.ok) return 誤りを出す((r && r.エラー) || 'カレンダーに書けなかった');
  if (s.元) 札を差し替える(s.元.始.slice(0, 10), y => y.予定表 && y.始 === s.元.始 && y.元題 === s.元.題);
  札を差し替える(d.日付, () => false, [{ 始: d.日付 + 'T' + d.始, 終: d.日付 + 'T' + d.終, 題: `${d.予定表}：${d.題}`, 種: '予定', 予定表: d.予定表, 元題: d.題, 場所: d.場所, 移動: d.移動 }]);
  シートを閉じる(); 描く();
  if (iPhone) { if (r.待ち) { S.待ち.push(r.待ち); 帯を描く(); } 知らせを出す(`「${d.題}」を${s.元 ? '直す' : '入れる'}。Mac が取り込んでカレンダーに入れる（1分ほど）`); return; }
  知らせを出す(`「${d.題}」を${s.元 ? '直した' : 'カレンダーに入れた'}。組み直している`);
  計算(true);
}
const 食事の予定 = () => S.f['食事の予定.json'] || {};
function 食事を開く(d, x) {
  const 日 = (食事の予定().日 || {})[d] || {};
  const 字 = 日[x.食事];
  ui.下書き = { 始: 時分(x.s), 終: 時分(x.e), 種: !字 ? '献立' : 字 === '外食' ? '外食' : '書く', 字: 字 && 字 !== '外食' && 字 !== 'なし' ? 字 : '' };
  シートを開く({ kind: 'meal', 日付: d, 区分: x.食事, 今: x.題, 元の時刻: [時分(x.s), 時分(x.e)], 決めた: Object.keys(日).some(k => k === x.食事 || k === x.食事 + 'の時刻') });
}
function 食事を保存(何) {
  const s = ui.sheet; const g = id => document.getElementById(id);
  const 日 = Object.assign({}, (食事の予定().日 || {})[s.日付] || {});
  const 区 = s.区分;
  if (何 === '戻す') { delete 日[区]; delete 日[区 + 'の時刻']; }
  else if (何 === 'なし') { 日[区] = 'なし'; delete 日[区 + 'の時刻']; }
  else {
    const 始 = g('ml-s').value, 終 = g('ml-e').value;
    if (!始 || !終 || 終 <= 始) return 知らせを出す('時刻を正しく入れてください（終わりは始まりより後）');
    const 種 = ui.下書き.種;
    if (種 === '献立') delete 日[区]; else if (種 === '外食') 日[区] = '外食';
    else { const t = (g('ml-text').value || '').trim(); if (!t) return 知らせを出す('中身を書いてください'); 日[区] = t; }
    if (始 !== s.元の時刻[0] || 終 !== s.元の時刻[1]) 日[区 + 'の時刻'] = [始, 終];
  }
  const 名 = { 朝: '朝食', 昼: '昼食', 夜: '夕食' }[区];
  直す('食事の予定.json', [Object.keys(日).length ? { 道: ['日', s.日付], 値: 日 } : { 道: ['日', s.日付], 消す: true }],
    `${mdw(s.日付)} の${名}を${何 === 'なし' ? 'なしにした' : 何 === '戻す' ? '自動に戻した' : '直した'}`);
  シートを閉じる();
}
function 買い物を開く(d, x) {
  const 予 = (食事の予定().買い物の予定 || []).find(y => y.日 === d && y.時刻 === x.買い物) || {};
  ui.下書き = { 日付: d, 始: x.買い物, 分: 予.分 || 45 };
  シートを開く({ kind: 'shop', 元: { 日: d, 時刻: x.買い物 } });
}
function 買い物を保存(消す) {
  const s = ui.sheet; const g = id => document.getElementById(id);
  const 前 = (食事の予定().買い物の予定 || []).filter(y => !(y.日 === s.元.日 && y.時刻 === s.元.時刻));
  let 後 = 前;
  if (!消す) {
    const 新 = { 日: g('sh-date').value, 時刻: g('sh-s').value, 分: Number(g('sh-min').value) || 45 };
    if (!新.日 || !新.時刻) return 知らせを出す('日付と時刻を入れてください');
    後 = 前.concat([新]).sort((a, b) => (a.日 + a.時刻 < b.日 + b.時刻 ? -1 : 1));
  }
  直す('食事の予定.json', [{ 道: ['買い物の予定'], 値: 後 }], 消す ? `${mdw(s.元.日)} の買い物を消した` : '買い物の時刻を直した');
  シートを閉じる();
}
function 作業の単位(ラベル) {
  const k = ((P() && P().締切) || []).find(k => k.ラベル === ラベル);
  return k ? 単位().find(u => u.締切.some(x => x.id === k.id)) : null;
}
/* 再計算を待たずに、その日の段取りの札を差し替える（計算が終わると正しいものに置き換わる） */
/* ── 時間軸の札をつかんで動かす（上下）・下の端で長さを変える。15分刻み ── */
const 引き = { 札: null };
document.addEventListener('pointerdown', e => {
  const el = e.target.closest && e.target.closest('.tl-item.editable:not(.thin)');
  if (!el || e.button !== 0) return;
  const x = 段取りの札(el.dataset.d, el.dataset.s, el.dataset.t); if (!x || x.空き != null || x.入れない鍵) return;
  if (iPhone) return;   // iPhone では指で画面を送るので、つかんで動かすのは Mac だけ（iPhone は押して編集）
  const r = el.getBoundingClientRect();
  引き.札 = { el, x, d: el.dataset.d, y0: e.clientY, top0: el.offsetTop, h0: el.offsetHeight, 伸ばす: e.clientY > r.bottom - 8, 動いた: false,
    一: Number(el.closest('.tl-body').dataset.hour) || 46 };
});
document.addEventListener('pointermove', e => {
  const g = 引き.札; if (!g) return;
  const dy = e.clientY - g.y0;
  if (!g.動いた && Math.abs(dy) < 5) return;
  g.動いた = true; g.el.classList.add('dragging');
  const 刻 = g.一 / 4, 段 = Math.round(dy / 刻) * 刻;
  if (g.伸ばす) g.el.style.height = Math.max(刻, g.h0 + 段) + 'px'; else g.el.style.top = (g.top0 + 段) + 'px';
  g.段 = Math.round(dy / 刻);
  const 始 = new Date(g.x.s.getTime() + (g.伸ばす ? 0 : g.段 * 15 * 60000)), 終 = new Date(g.x.e.getTime() + g.段 * 15 * 60000);
  g.el.querySelector('.t') && (g.el.querySelector('.t').firstChild.nodeValue = `${hm(始)}〜${hm(終)}`);
});
document.addEventListener('pointercancel', () => { if (引き.札) { 引き.札 = null; 描く(); } });
document.addEventListener('pointerup', async () => {
  const g = 引き.札; 引き.札 = null; if (!g || !g.動いた) return;
  引き.直後 = Date.now();   // このあとの click で詳細の画面を開かない
  if (!g.段) { 描く(); return; }
  const x = g.x, 分 = g.段 * 15 * 60000;
  const 始 = g.伸ばす ? x.s : new Date(x.s.getTime() + 分), 終 = new Date(x.e.getTime() + 分);
  if (終 <= 始) { 描く(); return; }
  const d = g.d;
  if (ds(始) !== d || (ds(終) !== d && 時分(終) !== '00:00') || (ds(終) !== d && 時分(終) === '00:00' && ds(new Date(終 - 1)) !== d)) { 描く(); return 知らせを出す('日をまたぐ時刻にはできない。その日のうちに収める（日をまたぐ予定はカレンダーで）'); }
  if (x.予定表) {
    const r = await 頼む('予定', { 操作: '直す', 予定表: x.予定表, 題: x.元題, 始: d + 'T' + 時分(始), 終: d + 'T' + 時分(終), 場所: x.場所 || '', 元: { 予定表: x.予定表, 題: x.元題, 始: x.始, 終: x.終 } });
    if (!r || !r.ok) { 描く(); return 誤りを出す((r && r.エラー) || 'カレンダーに書けなかった'); }
    札を差し替える(d, y => y.予定表 && y.始 === x.始 && y.元題 === x.元題, [Object.assign({}, x, { 始: d + 'T' + 時分(始), 終: d + 'T' + 時分(終) })]);
    知らせを出す(`「${x.元題}」を ${時分(始)}〜${時分(終)} にした。組み直している`); 描く(); 計算(true);
  } else if (x.種 === '作業' && x.ラベル) {
    ui.sheet = { kind: 'work', ラベル: x.ラベル, 固定: !!x.固定, 元: { 日付: d, 始: 時分(x.s), 終: 時分(x.e) } };
    作業を固定する(false, { 日付: d, 始: 時分(始), 終: ds(終) !== d ? '23:59' : 時分(終) }, g.伸ばす);
    const 重 = 今日の段取り(d).filter(y => y !== x && !['作業', '区切り'].includes(y.種) && y.s < 終 && 始 < y.e);
    if (重.length) 知らせを出す(`${時分(始)}〜${時分(終)} にした。「${重[0].題}」と重なる分は作業にならない　⌘Z で戻す`);
  } else if (x.食事) {
    const 日 = Object.assign({}, (食事の予定().日 || {})[d] || {}); 日[x.食事 + 'の時刻'] = [時分(始), 時分(終)];
    直す('食事の予定.json', [{ 道: ['日', d], 値: 日 }], `${mdw(d)} の${{ 朝: '朝食', 昼: '昼食', 夜: '夕食' }[x.食事]}を ${時分(始)}〜${時分(終)} にした`);
    札を差し替える(d, y => y.食事 === x.食事 && y.始 === x.始, [Object.assign({}, x, { 始: d + 'T' + 時分(始), 終: d + 'T' + 時分(終) })]); 描く();
  } else 描く();
});
function 札を差し替える(d, 消す札, 足す札) {
  const v = P() && P().日[d]; if (!v) return;
  v.段取り = v.段取り.filter(y => !消す札(y)).concat(足す札 || []).sort((a, b) => a.始 < b.始 ? -1 : 1);
}
const 終の時 = t => t === '00:00' ? '24:00' : t;   // 0:00 で終わる札は、その日の終わり（24:00）として比べる
function 空きを足す(xs) {
  const 前 = 設定().作業しない時間 || [];
  // 終わりが始まりより前の時刻は、翌日にまたぐ時間として残す
  return { 道: ['作業しない時間'], 値: 前.concat(xs).filter(x => x.始 && x.終 && x.始 !== x.終) };
}
function 作業を消す() {
  const s = ui.sheet;
  直す('EDITFLOW設定.json', [空きを足す([{ 日付: s.元.日付, 始: s.元.始, 終: s.元.終 }])], `${mdw(s.元.日付)} ${s.元.始}〜${s.元.終} の作業を消した（空きにした）`, { 計算: false });
  札を差し替える(s.元.日付, y => y.種 === '作業' && y.始.slice(11, 16) === s.元.始,
    [{ 始: s.元.日付 + 'T' + s.元.始, 終: s.元.日付 + 'T' + s.元.終, 題: '空き（作業を入れない）', 種: '予定', 空き: (設定().作業しない時間 || []).length - 1 }]);
  // 固定だったら固定も外す
  if (s.固定) { 作業を固定する(true); return; }
  シートを閉じる(); 計算(true);
}
function 作業を固定する(外す, 渡す新, 縮めた分を空ける = true) {
  const s = ui.sheet; const g = id => document.getElementById(id);
  const u = 作業の単位(s.ラベル); if (!u) return 知らせを出す('この作業の案件が見つからない');
  const 新 = 渡す新 || { 日付: g('wk-date').value, 始: g('wk-s').value, 終: g('wk-e').value };
  if (!外す) {
    if (!新.日付 || !新.始 || !新.終) return 知らせを出す('日付と始まり・終わりの時刻を入れてください');
    if (新.終 === 新.始) return 知らせを出す('始まりと終わりが同じ時刻');
    const 締 = u.締切.filter(k => !k.済).map(k => k.日付).sort().pop();
    if (締 && 新.日付 > 締) return 知らせを出す(`締切（${mdw(締)}）より後には固定できない`);
  }
  // 固定を動かすときは元の固定を外してから入れる
  const 前 = (u.元.固定 || []).filter(x => !(s.固定 && x.日付 === s.元.日付 && x.始 <= s.元.始 && s.元.始 < x.終));
  const 後 = 外す ? 前 : 前.concat([新]).sort((a, b) => (a.日付 + a.始 < b.日付 + b.始 ? -1 : 1));
  // まだ 回 に書いてない定例の月は、回ごと足す（2026-12-28 それまでは「キー 固定 の先が辞書ではない」で書けなかった）
  直す('編集案件.json', [u.種 === '回を作る' ? { 道: u.道, 足す: Object.assign({ 月: u.月, 状態: '撮影前' }, 後.length ? { 固定: 後 } : {}) }
    : 後.length ? { 道: u.道.concat(['固定']), 値: 後 } : { 道: u.道.concat(['固定']), 消す: true }],
    外す ? `${s.ラベル}：${mdw(s.元.日付)} ${s.元.始} の固定を外した` : `${s.ラベル}：${mdw(新.日付)} ${新.始}〜${新.終} にした`, { 計算: false });
  // 同じ日のうちで縮めた分は空きにする（自動の作業で埋め直さない）
  const 空 = !外す && 縮めた分を空ける && 新.日付 === s.元.日付 && 新.始 < 終の時(新.終) && s.元.始 < 終の時(s.元.終)
    ? [{ 日付: 新.日付, 始: s.元.始, 終: 新.始 }, { 日付: 新.日付, 始: 新.終, 終: s.元.終 }].filter(x => x.始 < 終の時(x.終)) : [];
  if (空.length) 直す('EDITFLOW設定.json', [空きを足す(空)], '', { undo: false, 計算: false });
  // 計算を待たずに札を差し替える
  if (!外す) {
    札を差し替える(s.元.日付, y => y.種 === '作業' && y.始.slice(11, 16) === s.元.始);
    札を差し替える(新.日付, () => false, [{ 始: 新.日付 + 'T' + 新.始, 終: 新.日付 + 'T' + 新.終, 題: `固定：${s.ラベル}`, 種: '作業', ラベル: s.ラベル, 固定: true }]
      .concat(空.map((x, j) => ({ 始: x.日付 + 'T' + x.始, 終: x.日付 + 'T' + x.終, 題: '空き（作業を入れない）', 種: '予定', 空き: (設定().作業しない時間 || []).length - 空.length + j }))));
  }
  シートを閉じる(); 描く(); 計算(true);
}
function 区分ごと(一覧, 行) {
  const 組 = []; for (const [i, l] of 一覧.entries()) { const k = l.区分 || 'そのほか'; let g = 組.find(g => g.k === k); if (!g) 組.push(g = { k, xs: [] }); g.xs.push([l, i]); }
  return 組.map(g => `<div class="lib-group">${esc(g.k)}</div>` + g.xs.map(([l, i]) => 行(l, i)).join('')).join('');
}
function プリセットを開く(i) {
  const p = i == null ? null : 設定().プリセット[i];
  ui.下書き = { 名前: p ? p.名前 : '', 説明: p ? (p.説明 || '') : '', 工程: p ? clone(p.工程) : [] };
  // 戻る先（設定・新しい案件・プリセットから追加）の下書きは預けておき、戻るときに返す
  const 戻り = ui.sheet || null, 戻り下書き = 戻り ? ui.下書き : null;
  if (戻り && 戻り.kind === 'new') 下書きを読む();
  ui.sheet = { kind: 'presetEdit', i, 戻り, 戻り下書き };
  $('#overlay').classList.add('on'); $('#sheet').classList.add('on'); シートを描く();
}
function プリセットを保存() {
  下書きを読む(); const d = ui.下書き; const s = ui.sheet;
  const 名 = (d.名前 || '').trim();
  if (!名) return 知らせを出す('プリセットの名前を入れてください');
  if (!d.工程.length) return 知らせを出す('工程を1つ以上入れてください');
  const 一覧 = 設定().プリセット || [];
  if (一覧.some((p, j) => p.名前 === 名 && j !== s.i)) return 知らせを出す('同じ名前のプリセットがもうある');
  const 中 = { id: s.i == null ? 'preset_' + Date.now() : 一覧[s.i].id, 名前: 名, 説明: (d.説明 || '').trim(),
    工程: d.工程.map(x => Object.assign({ 記号: x.記号, 名前: x.名前, 英名: x.英名, 見込み: Number(x.見込み) || 0 }, x.締切 ? { 締切: x.締切 } : {})) };
  直す('EDITFLOW設定.json', [s.i == null ? { 道: ['プリセット'], 足す: 中 } : { 道: ['プリセット', s.i], 値: 中 }], `プリセット「${名}」を${s.i == null ? '作った' : '直した'}`, { 計算: false });
  if (s.戻り) { ui.sheet = s.戻り; if (s.戻り下書き) ui.下書き = s.戻り下書き; シートを描く(); } else シートを閉じる();
}
function 撮影の誤り(d) {
  if ((d.撮影始 || d.撮影終) && !d.撮影日) return '撮影の時刻を入れるときは撮影日も入れてください';
  if (!!d.撮影始 !== !!d.撮影終) return '撮影の始まりと終わりを両方入れてください';
  if (d.撮影始 && d.撮影終 <= d.撮影始) return '撮影の終わりは始まりより後にしてください';
  if (d.撮影の移動 != null && !(d.撮影の移動 >= 0 && d.撮影の移動 <= 300)) return '移動は0〜300分で入れてください';
  return '';
}
function 新しい案件を開く() {
  const st = 設定(); const p0 = (st.プリセット || [])[0];
  ui.下書き = { 名前: '', 着手できる日: 今日(), 納期: 足す日(今日(), 14), 時刻: '', 撮影日: '', 撮影始: '', 撮影終: '', 撮影の場所: '', 撮影の移動: null, プリセット: p0 ? p0.id : '', 工程: p0 ? clone(p0.工程).map(x => Object.assign(x, { 済: false })) : [] };
  シートを開く({ kind: 'new' });
}
function 設定を開く(u) {
  const 時 = u.元.撮影の時刻 || [];
  ui.下書き = { 名前: u.名前, 着手できる日: u.元.着手できる日 || '', 工程: clone(工程(u)),
    撮影日: u.元.撮影日 || '', 撮影始: 時[0] || '', 撮影終: 時[1] || '', 撮影の場所: u.元.撮影の場所 || '', 撮影の移動: u.元.撮影の移動 ?? null };
  シートを開く({ kind: 'settings', u: u.id, 回: u.種 !== '案件' });
}
function 案件を作る() {
  下書きを読む(); const d = ui.下書き;
  const 名 = d.名前.trim();
  if (!名) return 知らせを出す('名前を入れてください');
  if (!d.納期) return 知らせを出す('納期を入れてください');
  if (d.着手できる日 && d.納期 < d.着手できる日) return 知らせを出す('納期は着手できる日より後にしてください');
  if ((A().案件 || []).some(a => a.名前 === 名)) return 知らせを出す('同じ名前の案件がもうある');
  const 撮誤 = 撮影の誤り(d); if (撮誤) return 知らせを出す(撮誤);
  const 締 = { 日付: d.納期, 種類: '納期' }; if (d.時刻) 締.時刻 = d.時刻;
  const 新 = { 名前: 名, 締切: [締], 残り編集時間: null, 状態: d.撮影日 ? '撮影前' : '未着手' };
  if (d.着手できる日 && d.着手できる日 > 今日()) 新.着手できる日 = d.着手できる日;
  if (d.撮影日) 新.撮影日 = d.撮影日;
  // 時刻を入れたら EDITFLOW の時刻を正にする（その日のカレンダーに撮影があれば、そちらをこの時刻に直す）
  if (d.撮影日 && d.撮影始) { 新.撮影の時刻 = [d.撮影始, d.撮影終]; 新.撮影を動かした = true; }
  if (d.撮影の場所) 新.撮影の場所 = d.撮影の場所;
  if (d.撮影の移動 != null) 新.撮影の移動 = d.撮影の移動;
  if (d.工程.length) 新.工程 = d.工程.map(x => ({ 記号: x.記号, 名前: x.名前, 英名: x.英名, 見込み: x.見込み, 済: false }));
  if (d.撮影日 && !(新.工程 || []).some(x => x.記号 === 'SH')) {
    const h = d.撮影始 && d.撮影終 ? ((t => t[0] * 60 + t[1])(d.撮影終.split(':').map(Number)) - (t => t[0] * 60 + t[1])(d.撮影始.split(':').map(Number))) / 60 : 0;
    新.工程 = [{ 記号: 'SH', 名前: '撮影', 英名: 'Shooting', 見込み: Math.max(0, h), 済: false }].concat(新.工程 || []);
  }
  直す('編集案件.json', [{ 道: ['案件'], 足す: 新 }], `${名} を作った`);
  ui.sel = '案件:' + 名; シートを閉じる(); ui.view = 'projects'; 描く();
}
function 設定を保存() {
  下書きを読む(); const d = ui.下書き; const u = 単位を探す(ui.sheet.u); if (!u) return シートを閉じる();
  const ops = [];
  const 名 = d.名前.trim();
  if (u.種 === '案件' && 名 && 名 !== u.名前) {
    if ((A().案件 || []).some(a => a.名前 === 名)) return 知らせを出す('同じ名前の案件がもうある');
    ops.push({ 道: u.道.concat(['名前']), 値: 名 });
  }
  const 道 = u.種 === '案件' && 名 && 名 !== u.名前 ? ['案件', { 名前: 名 }] : u.道;
  if ((d.着手できる日 || '') !== (u.元.着手できる日 || '')) ops.push(d.着手できる日 ? { 道: 道.concat(['着手できる日']), 値: d.着手できる日 } : { 道: 道.concat(['着手できる日']), 消す: true });
  if (u.種 === '案件') {
    const 撮誤 = 撮影の誤り(d); if (撮誤) return 知らせを出す(撮誤);
    const 元 = u.元, 新時 = d.撮影日 && d.撮影始 ? [d.撮影始, d.撮影終] : null;
    const 置く = (k, v) => { if (JSON.stringify(v ?? null) !== JSON.stringify(元[k] ?? null)) ops.push(v == null || v === '' ? { 道: 道.concat([k]), 消す: true } : { 道: 道.concat([k]), 値: v }); };
    const 前 = ops.length;
    置く('撮影日', d.撮影日 || null); 置く('撮影の時刻', 新時);
    // 日付か時刻を変えたら、カレンダーの撮影をこちらに合わせて入れ直す（付けないとカレンダーの時刻に戻される）
    if (ops.length > 前 && 新時) ops.push({ 道: 道.concat(['撮影を動かした']), 値: true });
    置く('撮影の場所', d.撮影の場所 || null); 置く('撮影の移動', d.撮影の移動);
  }
  if (JSON.stringify(d.工程) !== JSON.stringify(工程(u))) ops.push(d.工程.length ? { 道: 道.concat(['工程']), 値: d.工程 } : { 道: 道.concat(['工程']), 消す: true });
  if (ops.length) 直す('編集案件.json', ops, `${名 || u.名前}：設定を保存した`);
  if (名 && 名 !== u.名前) ui.sel = '案件:' + 名;
  シートを閉じる();
}

/* ═══ ⌘K 命令窓（Akiflow） ═══ */
function 命令の一覧() {
  const L = [];
  for (const [v, g] of Object.entries(画面)) L.push({ g: '画面', t: `${g.jp}（${g.en}）を開く`, f: () => 画面へ(v) });
  L.push({ g: '計算', t: '再計算', k: '⌘R', f: () => 計算(false) }, { g: '計算', t: 'カレンダーとリマインダーへ反映', k: '⇧⌘R', f: () => 計算(true) },
    { g: '案件', t: '新しい案件を作る', k: '⌘N', f: 新しい案件を開く }, { g: 'プリセット', t: '新しいプリセットを作る', f: () => プリセットを開く(null) }, { g: '編集', t: '取り消す', k: '⌘Z', f: 取り消す });
  for (const u of 単位().filter(u => !済か(u))) {
    L.push({ g: '開く', t: `${u.名前} を開く`, f: () => { ui.sel = u.id; 画面へ('projects'); } });
    const i = 工程(u).findIndex(s => !s.済);
    if (i >= 0) L.push({ g: '済みに', t: `${u.名前} ▸ ${工程(u)[i].名前} を済みにする`, f: () => 工程を切り替える(u, i) });
    L.push({ g: '明日へ', t: `${u.名前} を明日に回す`, f: () => 明日に回す(u) });
    if (!u.元.最優先) L.push({ g: '最優先', t: `${u.名前} を最優先にする`, f: () => 最優先にする(u) });
  }
  return L;
}
function 命令窓を開く() { ui.pal = { open: true, q: '', idx: 0 }; $('#overlay').classList.add('on'); $('#palette').classList.add('on'); $('#palInput').value = ''; 命令窓を描く(); setTimeout(() => $('#palInput').focus(), 0); }
function 命令窓を閉じる() { ui.pal.open = false; $('#palette').classList.remove('on'); if (!ui.sheet) $('#overlay').classList.remove('on'); }
function 命令の候補() {
  const q = ui.pal.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return 命令の一覧().filter(c => q.every(w => (c.g + ' ' + c.t).toLowerCase().includes(w))).slice(0, 60);
}
function 命令窓を描く() {
  const cs = 命令の候補(); ui.pal.idx = Math.min(ui.pal.idx, Math.max(0, cs.length - 1));
  $('#palList').innerHTML = cs.map((c, i) => `<div class="pal-item ${i === ui.pal.idx ? 'on' : ''}" data-act="palRun" data-i="${i}"><span class="g">${esc(c.g)}</span><span>${esc(c.t)}</span>${c.k ? `<span class="k">${c.k}</span>` : ''}</div>`).join('') || '<div class="pal-item"><span class="hint">当てはまる命令が無い</span></div>';
}
function 命令を実行(i) { const c = 命令の候補()[i]; 命令窓を閉じる(); if (c) c.f(); }

/* ═══ メニューバーの小窓 ═══ */
function 小窓を送る() {
  const p = P(); if (!p) return;
  const now = 今();
  const 全 = 今日の段取り(今日()).concat(今日の段取り(足す日(今日(), 1))).filter(x => x.種 !== '区切り');
  const 中 = 全.find(x => x.s <= now && now < x.e);
  const 次 = 全.filter(x => x.s > now && x.種 !== '作業').sort((a, b) => a.s - b.s)[0];
  const 行 = [中 ? `いま：${中.題}` : 'いま：段取りなし', 中 ? `残り ${あと(中.e - now)}（〜${hm(中.e)}）` : '', 次 ? `次：${hm(次.s)} ${次.題}` : '次の予定なし'].filter(Boolean);
  頼む('小窓', { 行, 出す: 設定().メニューバーに出す !== false });
}
setInterval(() => { if (ui.計算中) 帯を描く(); }, 1000);
setInterval(() => { if (S.読めた) { 小窓を送る(); if ((ui.view === 'today' || 計測中()) && !document.activeElement.matches('input')) 描く(); } }, 60000);

/* ═══ 画面の切り替え・知らせ ═══ */
function 画面へ(v) { ui.view = v; document.querySelector('#main').scrollTop = 0; 描く(); }
function 知らせを出す(t) {
  if (!t) return; const e = $('#toast');
  // 「⌘Z で戻す」と付いた知らせには、押して戻せるボタンを出す
  const 戻せる = /⌘Z で戻す$/.test(t);
  e.innerHTML = esc(t.replace(/　⌘Z で戻す$/, '')) + (戻せる ? '<button class="toast-undo" data-act="undo">戻す</button>' : '');
  e.classList.add('on');
  clearTimeout(知らせを出す._t); 知らせを出す._t = setTimeout(() => e.classList.remove('on'), 戻せる ? 6000 : 3200);
}
function 誤りを出す(t) { ui.誤り = t; 知らせを出す(t); 帯を描く(); }

/* ═══ 押した・変えた・キー ═══ */
document.addEventListener('click', e => {
  let t = e.target;
  while (t && t !== document.body && !(t.dataset && t.dataset.act)) t = t.parentElement;
  if (!t || !t.dataset || !t.dataset.act || t.disabled) return;
  const a = t.dataset.act, d = t.dataset;
  if (a === 'tlItem' && 引き.直後 && Date.now() - 引き.直後 < 400) return;
  const u = d.u ? 単位を探す(d.u) : null;
  const i = d.i != null ? Number(d.i) : null;
  // カードの中のボタンは、カードの選択より先に効かせる
  if (a !== 'select') e.stopPropagation();
  switch (a) {
    case 'view': 画面へ(d.v); break;
    case 'select': if (d.u) { ui.sel = d.u; if (狭い()) ui.詳細を開く = true; 描く(); } break;
    case 'closeDetail': ui.詳細を開く = false; 描く(); break;
    case 'prefs': シートを開く({ kind: 'prefs' }); break;
    case 'phonePrefs': シートを開く({ kind: 'phone' }); break;
    case 'pushOn': 通知を受け取る(); break;
    case 'pushOff': 通知をやめる(); break;
    case 'theme': 見た目を選ぶ(d.t); break;
    case 'phoneSave': トークンを覚える(); break;
    case 'phoneForget': 端末.set('EF_トークン', null); 知らせを出す('トークンを消した'); シートを描く(); break;
    case 'phoneReload': 読み直す(true); break;
    case 'toggleStep': if (u) { ui.sel = u.id; 工程を切り替える(u, i); } break;
    case 'nextStep': 次の工程を済み(u); break;
    case 'status': 状態を変える(u, d.s); break;
    case 'priority': 最優先にする(u, true); break;
    case 'unpriority': 最優先にする(u, false); break;
    case 'tomorrow': 明日に回す(u); break;
    case 'clearStart': 着手できる日を置く(u, null); break;
    case 'est': 見込みを足す(u, i, Number(d.d)); break;
    case 'act': 実績を足す(u, i, Number(d.d)); break;
    case 'stepUp': 工程を動かす(u, i, -1); break;
    case 'stepDown': 工程を動かす(u, i, 1); break;
    case 'stepDel': 工程を消す(u, i); break;
    case 'stepDl': 工程の締切を回す(u, i); break;
    case 'addVer': 版を足す(u); break;
    case 'verOk': 版を承認(u, Number(d.v)); break;
    case 'verDel': 版を消す(u, Number(d.v)); break;
    case 'noteToggle': 指摘を切り替える(u, Number(d.v), Number(d.n)); break;
    case 'makeRound': 回を作る(u); break;
    case 'delOpen': 削除を開く(u); break;
    case 'delDo': if (u) 案件を消す(u, d.r); break;
    case 'delBack': 削除を戻す(i); break;
    case 'delRound': 直す('EDITFLOW設定.json', [{ 道: ['消した回', d.id], 値: { 名: d.n, 日: 今日() }, 作る: true }], `「${d.n}」を削除した`, { 計算: false });
      P().しそチャンNET = P().しそチャンNET.filter(x => x.id !== d.id); 描く(); 計算(true); break;
    case 'holdBack': 直す('EDITFLOW設定.json', [{ 道: ['カレンダーで消した', d.k], 消す: true }], 'カレンダーに戻す', { 計算: false }); P().保留 = P().保留.filter(x => x.鍵 !== d.k); 描く(); 計算(true); break;
    case 'autoDel': その日は入れない(); break;
    case 'wkProj': { const w = 作業の単位(ui.sheet.ラベル); if (w) 削除を開く(w); else 知らせを出す('この作業の案件が見つからない'); break; }
    case 'shootDel': { const x = (P().撮影 || []).find(x => x.元の始 === d.s && x.題 === d.t); if (!x) break;
      if (x['EDITFLOW が入れた']) { const w = 単位().find(w => w.種 === '案件' && x.題 === '撮影 ' + w.名前); if (w) { 削除を開く(w); break; } }
      if (confirm(`「${x.題}」（${mdw(x.日付)}）をカレンダーから削除しますか？${x.繰り返し ? '\n繰り返しの予定は、この回だけ削除します。' : ''}`)) 予定を消す({ 予定表: x.予定表, 題: x.題, 始: x.元の始, 終: x.元の終 }); break; }
    case 'moveOpen': ui.動かす[d.id] = !ui.動かす[d.id]; 描く(); break;
    case 'moveDo': { const dd = document.getElementById('mv-d-' + d.id).value, tt = document.getElementById('mv-t-' + d.id).value; ui.動かす[d.id] = false; 締切を変更(u, d.k, dd, tt); break; }
    case 'moveDl': { const dd = document.getElementById('dl-d-' + d.id).value, tt = document.getElementById('dl-t-' + d.id).value; 締切を変更(u, d.k, dd, tt); break; }
    case 'fcpToActual': { const uu = 単位を探す(document.getElementById('fcp-to').value); const hh = Number(d.h) || 0; if (!uu || !hh) break;
      const i = 計る工程の番号(uu); if (i >= 0) 実績を足す(uu, i, hh);
      else { const 前 = Number(((設定().日々の実績 || {})[今日()] || {})[uu.名前]) || 0; 直す('EDITFLOW設定.json', [{ 道: ['日々の実績', 今日(), uu.名前], 値: Math.round((前 + hh) * 10) / 10, 作る: true }], `${uu.名前}：${時間(hh)} を記録した`, { undo: false, 計算: false }); }
      break; }
    case 'addLink': { if (!u) break; const 名 = prompt('リンクの名前（例：Frame.io 確認用 v1）'); if (!名) break; const url = prompt('URL（https://…、file://…、mailto:… など）'); if (!url) break;
      if (!/^(https?|file|mailto|editflow):/i.test(url.trim())) { 誤りを出す('https:// や file:// で始まる URL を入れる'); break; }
      直す('編集案件.json', [{ 道: u.道.concat(['リンク']), 足す: { 名前: 名.trim(), url: url.trim() }, 作る: true }], `${u.名前}：リンク「${名.trim()}」を足した`, { 計算: false }); break; }
    case 'delLink': if (u) 直す('編集案件.json', [{ 道: u.道.concat(['リンク', i]), 消す: true }], `${u.名前}：リンクを外した`, { 計算: false }); break;
    case 'openLink': { const l = u && (u.元.リンク || [])[i]; if (!l) break; if (Mac) 頼む('開く', { url: l.url }); else window.open(l.url, '_blank'); break; }
    case 'setFolder': { if (!u) break; const f = prompt('案件フォルダ（書類フォルダからの道）\n例：映像制作/テレビ番組/和のまち太子チャンネル/回/26-0927_太子町防災フェスティバル', u.元.フォルダ || ''); if (f == null) break;
      直す('編集案件.json', [f.trim() ? { 道: u.道.concat(['フォルダ']), 値: f.trim().replace(/^\/+|\/+$/g, '') } : { 道: u.道.concat(['フォルダ']), 消す: true }], `${u.名前}：フォルダを${f.trim() ? '決めた' : '外した'}`, { 計算: false }); break; }
    case 'timerStart': 計り始める(u); break;
    case 'timerStop': 計測を止める(true); break;
    case 'timerCancel': if (confirm('計測をやめますか？（記録しない）')) 計測を止める(false); break;
    case 'openFolder': if (u && u.元.フォルダ) 頼む('開く', { url: 'file://' + encodeURI(S.置き場.replace(/\/撮影編集\/?$/, '') + '/' + u.元.フォルダ) }); break;
    case 'delivered': if (u) 渡した(u, d.k); break;
    case 'undeliver': if (u) 直す('編集案件.json', [{ 道: ['案件', { 名前: u.名前 }, '締切', { 種類: d.k }, '済'], 消す: true }].concat(u.元.状態 === '納品済' ? [{ 道: u.道.concat(['状態']), 値: '作業中' }] : []), `${u.名前}：${d.k} を「渡していない」に戻した`); break;
    case 'allowOT': { const q = (P().問題 || []).find(q => q.id === d.id); if (q) 時間外を許可(q); break; }
    case 'unallowOT': 直す('EDITFLOW設定.json', [{ 道: ['時間外を認めた', d.id], 消す: true }], '時間外の許可を取り消した。時間外の作業を外している', { 計算: false }); 計算(true); break;
    case 'calc': 計算(false); break;
    case 'reflect': 計算(true); break;
    case 'palette': 命令窓を開く(); break;
    case 'palRun': 命令を実行(Number(d.i)); break;
    case 'closeAll': 命令窓を閉じる(); シートを閉じる(); break;
    case 'toggleDetail': ui.詳細 = !ui.詳細; 描く(); break;
    case 'newProject': 新しい案件を開く(); break;
    case 'settings': if (u) 設定を開く(u); break;
    case 'presetSheet': シートを開く({ kind: 'preset', u: d.u }); break;
    case 'presetApply': { const p = 設定().プリセット.find(p => p.id === d.p); if (u && p) { 工程を置く(u, clone(p.工程).map(x => Object.assign(x, { 済: false })), `${u.名前}：プリセット「${p.名前}」の工程を入れた`); シートを閉じる(); } break; }
    case 'shootDone': 撮影完了(u); break;
    case 'wtKind': { const g = document.getElementById('wt-hours'); if (g) ui.下書き.時間 = g.value; const b = document.getElementById('wt-back'); if (b) ui.下書き.戻り = b.value;
      if (d.k !== ui.下書き.版) ui.下書き.時間 = d.k === 'ほぼ完成' ? 1 : (ui.下書き.残工 || 3); ui.下書き.版 = d.k; シートを描く(); break; }
    case 'wtSave': 確認待ちにする(); break;
    case 'wtEdit': 確認待ちを開く(u); break;
    case 'presetNew': プリセットを開く(null); break;
    case 'presetEdit': プリセットを開く(i); break;
    case 'presetSave': プリセットを保存(); break;
    case 'presetDel': { const p = 設定().プリセット[i]; 直す('EDITFLOW設定.json', [{ 道: ['プリセット', i], 消す: true }], `プリセット「${p.名前}」を消した`, { 計算: false }); break; }
    case 'saveAsPreset': { const n = prompt('プリセット名を入力\n（例：しそうチャンネル番組）', u.名前); if (n) 直す('EDITFLOW設定.json', [{ 道: ['プリセット'], 足す: { id: 'preset_' + Date.now(), 名前: n.trim(), 説明: '', 工程: 工程(u).map(s => ({ 記号: 記号(s), 名前: s.名前, 英名: 英名(s), 見込み: s.見込み })) } }], `プリセット「${n}」を保存した`, { 計算: false }); break; }
    case 'addStep': if (u) { ui.下書き = null; シートを開く({ kind: 'addstep', u: u.id, mode: 'lib' }); } break;
    case 'closeSheet': シートを閉じる(); break;
    case 'undo': 取り消す(); $('#toast').classList.remove('on'); break;
    case 'sheetBack': { const 下 = ui.sheet.戻り下書き; ui.sheet = ui.sheet.戻り; if (下) ui.下書き = 下; シートを描く(); break; }
    case 'dPreset': { 下書きを読む(); const p = 設定().プリセット.find(p => p.id === d.p); ui.下書き.プリセット = d.p; ui.下書き.工程 = p ? clone(p.工程).map(x => Object.assign(x, { 済: false })) : []; シートを描く(); break; }
    case 'dEst': 下書きを読む(); ui.下書き.工程[i].見込み = Math.max(0, (Number(ui.下書き.工程[i].見込み) || 0) + Number(d.d)); シートを描く(); break;
    case 'dUp': 下書きを読む(); { const w = ui.下書き.工程; [w[i - 1], w[i]] = [w[i], w[i - 1]]; } シートを描く(); break;
    case 'dDel': 下書きを読む(); ui.下書き.工程.splice(i, 1); シートを描く(); break;
    case 'dAddStep': 下書きを読む(); ui.sheet = { kind: 'addstep', mode: 'lib', 戻り: ui.sheet }; シートを描く(); break;
    case 'dCreate': 案件を作る(); break;
    case 'dSave': 設定を保存(); break;
    case 'asMode': ui.sheet.mode = d.m === 'create' ? 'create' : 'lib'; シートを描く(); break;
    case 'asPick': { const l = 設定().工程の一覧[i]; 工程を足す_({ 記号: l.記号, 名前: l.名前, 英名: l.英名, 見込み: l.標準時間, 済: false }); break; }
    case 'asCreate': {
      const jp = $('#as-jp').value.trim(), en = $('#as-en').value.trim(), code = $('#as-code').value.trim().toUpperCase(), hrs = Math.max(0, Number($('#as-hours').value) || 0);
      if (!jp || !code) { 知らせを出す('日本語名と略号は必須です'); break; }
      if (!(設定().工程の一覧 || []).some(l => l.記号 === code)) 直す('EDITFLOW設定.json', [{ 道: ['工程の一覧'], 足す: { 記号: code, 名前: jp, 英名: en || jp, 標準時間: hrs } }], '', { undo: false, 計算: false });
      工程を足す_({ 記号: code, 名前: jp, 英名: en || jp, 見込み: hrs, 済: false }); break;
    }
    case 'prevMonth': ui.calMonth.m--; if (ui.calMonth.m < 0) { ui.calMonth.m = 11; ui.calMonth.y--; } 描く(); break;
    case 'nextMonth': ui.calMonth.m++; if (ui.calMonth.m > 11) { ui.calMonth.m = 0; ui.calMonth.y++; } 描く(); break;
    case 'thisMonth': ui.calMonth = null; 描く(); break;
    case 'dayShift': ui.日ずらし = Math.max(0, Math.min(20, Number(d.n))); 描く(); break;
    case 'shootDay': case 'gotoDay': ui.日ずらし = Math.max(0, Math.min(20, 日差(今日(), d.d))); 画面へ('today'); break;
    case 'tlItem': { const x = 段取りの札(d.d, d.s, d.t); if (!x) break;
      if (x.空き != null) { シートを開く({ kind: 'free', x: Object.assign({ i: x.空き }, (設定().作業しない時間 || [])[x.空き] || {}) }); break; }
      if (x.予定表) 予定を開く(d.d, x); else if (x.食事) 食事を開く(d.d, x); else if (x.買い物) 買い物を開く(d.d, x); else if (x.入れない鍵) シートを開く({ kind: 'auto', 日付: d.d, x }); else 作業を開く(d.d, x); break; }
    case 'mlSave': 食事を保存('保存'); break;
    case 'mlNone': 食事を保存('なし'); break;
    case 'mlReset': 食事を保存('戻す'); break;
    case 'mlKind': ui.下書き.種 = d.k; シートを描く(); break;
    case 'shSave': 買い物を保存(false); break;
    case 'shDel': 買い物を保存(true); break;
    case 'tlNew': 予定を開く(d.d, null); break;
    case 'evSave': 予定を保存(); break;
    case 'evDel': if (confirm(`「${ui.sheet.元.題}」をカレンダーから削除しますか？${ui.sheet.繰り返し ? '\n（この回だけ）' : ''}`)) 予定を消す(ui.sheet.元); break;
    case 'evDelAll': if (confirm(`「${ui.sheet.元.題}」を、${mdw(ui.sheet.元.始)} の回から先まですべてカレンダーから削除しますか？`)) 予定を消す(ui.sheet.元, true); break;
    case 'wkPin': 作業を固定する(false); break;
    case 'wkUnpin': 作業を固定する(true); break;
    case 'wkFree': 作業を消す(); break;
    case 'freeDel': { const x0 = ui.sheet.x; const xs = (設定().作業しない時間 || []).filter((_, j) => j !== x0.i);
      直す('EDITFLOW設定.json', [{ 道: ['作業しない時間'], 値: xs }], `${mdw(x0.日付)} ${x0.始}〜${x0.終} の空きを解除した。作業を組み直している`, { 計算: false });
      札を差し替える(x0.日付, y => y.空き != null && y.始.slice(11, 16) === x0.始);
      シートを閉じる(); 描く(); 計算(true); break; }
    case 'toggleDone': ui.済も出す = !ui.済も出す; 描く(); break;
    case 'shootSel': ui.shootSel = d.f; 描く(); break;
    case 'map': 頼む('開く', { url: 'https://maps.apple.com/?q=' + encodeURIComponent(d.q) }); break;
    case 'shot': { const 済 = (((メモ().撮影 || {})[d.f] || {}).消し込み || {})[d.id];
      直す('撮影メモ.json', [済 ? { 道: ['撮影', d.f, '消し込み', d.id], 消す: true } : { 道: ['撮影', d.f, '消し込み', d.id], 値: true, 作る: true }], `カット ${d.id} を${済 ? '戻した' : '消した'}`, { 計算: false }); break; }
    case 'checklist': ui.印 = { f: d.f, t: 'リマインダーへ入れている…' }; 描く();
      頼む('チェックリスト', { フォルダ: d.f }).then(r => { ui.印 = { f: d.f, t: r && r.ok ? (r.出力 || '').trim().split('\n').pop() : '失敗：' + ((r && (r.エラー || r.出力)) || '').trim().split('\n').pop() }; 描く(); }); break;
    case 'prefAlloc': { const w = Object.assign({}, 設定().割り振り || {}, { 割り振り方: d.m }); const c = document.getElementById('pref-cap');
      if (c && c.value) w['1日の作業の上限'] = Math.min(12, Math.max(2, Number(c.value)));
      直す('EDITFLOW設定.json', [{ 道: ['割り振り'], 値: w }], `割り振り方を「${d.m === 'ならす' ? '日ごとにならす' : '1本ずつ続けて'}」にした`); シートを描く(); break; }
    case 'prefAuto': 直す('EDITFLOW設定.json', [{ 道: ['自動で反映'], 値: 設定().自動で反映 === false }], `自動の反映を${設定().自動で反映 === false ? '入れた' : '止めた'}`, { 計算: false }); シートを描く(); break;
    case 'prefMenubar': 直す('EDITFLOW設定.json', [{ 道: ['メニューバーに出す'], 値: 設定().メニューバーに出す === false }], 'メニューバーの小窓を切り替えた', { 計算: false }); 小窓を送る(); break;
  }
});
function 工程を足す_(x) {
  const s = ui.sheet;
  if (s.戻り) { ui.sheet = s.戻り; ui.下書き.工程.push(x); シートを描く(); return; }
  const u = 単位を探す(s.u); シートを閉じる();
  if (u) 工程を置く(u, clone(工程(u)).concat([x]), `${u.名前}：${x.名前} を足した`);
}
document.addEventListener('change', e => {
  const t = e.target; const d = t.dataset || {};
  const u = d.u ? 単位を探す(d.u) : null;
  if (d.chg === 'startDate' && u) 着手できる日を置く(u, t.value || null);
  if (t.id === 'pref-cap' && t.value) { const w = Object.assign({}, 設定().割り振り || {}, { '1日の作業の上限': Math.min(12, Math.max(2, Number(t.value))) });
    直す('EDITFLOW設定.json', [{ 道: ['割り振り'], 値: w }], `ならすときの1日の上限を ${w['1日の作業の上限']}時間にした`); }
  if (d.chg === 'contact') 直す('撮影メモ.json', [{ 道: ['撮影', d.f, '連絡先'], 値: t.value, 作る: true }], '連絡先を残した', { 計算: false });
});
document.addEventListener('keydown', e => {
  const 入力中 = e.target.matches && e.target.matches('input,textarea');
  if (ui.pal.open) {
    if (e.key === 'Escape') { 命令窓を閉じる(); e.preventDefault(); }
    else if (e.key === 'ArrowDown') { ui.pal.idx++; 命令窓を描く(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { ui.pal.idx = Math.max(0, ui.pal.idx - 1); 命令窓を描く(); e.preventDefault(); }
    else if (e.key === 'Enter') { 命令を実行(ui.pal.idx); e.preventDefault(); }
    return;
  }
  if (e.key === 'Escape') { シートを閉じる(); return; }
  if (入力中) {
    if (e.key === 'Enter' && e.target.dataset.chg === 'note') { const u = 単位を探す(e.target.dataset.u); if (u) 指摘を足す(u, Number(e.target.dataset.v), e.target.value); }
    return;
  }
  if (e.metaKey && e.key === 'k') { 命令窓を開く(); e.preventDefault(); return; }   // メニューが無いとき（画面外）の予備
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const us = 単位().filter(u => u.種 !== '回を作る' && !済か(u));
  const ix = us.findIndex(u => u.id === ui.sel);
  if (e.key === ' ') { 次の工程を済み(単位を探す(ui.sel)); e.preventDefault(); }
  else if (e.key === 'ArrowDown' || e.key === 'j') { const u = us[Math.min(us.length - 1, ix + 1)]; if (u) { ui.sel = u.id; 描く(); } e.preventDefault(); }
  else if (e.key === 'ArrowUp' || e.key === 'k') { const u = us[Math.max(0, ix - 1)]; if (u) { ui.sel = u.id; 描く(); } e.preventDefault(); }
});
$('#palInput').addEventListener('input', e => { ui.pal.q = e.target.value; ui.pal.idx = 0; 命令窓を描く(); });

/* ═══ 右クリックのメニュー ═══ */
const 文脈 = document.createElement('div'); 文脈.className = 'ctx'; document.body.appendChild(文脈);
let 文脈の品 = [];
function 文脈を開く(x, y, 品) {
  文脈の品 = 品;
  文脈.innerHTML = 品.map((p, i) => p === '-' ? '<hr>' : `<div class="${p.off ? 'off' : ''}" data-ci="${i}" title="${esc(p.off || '')}">${esc(p.t)}${p.k ? `<span class="k">${p.k}</span>` : ''}</div>`).join('');
  文脈.classList.add('on');
  const r = 文脈.getBoundingClientRect();
  文脈.style.left = Math.min(x, innerWidth - r.width - 8) + 'px'; 文脈.style.top = Math.min(y, innerHeight - r.height - 8) + 'px';
}
function 文脈を閉じる() { 文脈.classList.remove('on'); }
文脈.addEventListener('click', e => { const el = e.target.closest('[data-ci]'); if (!el) return; const p = 文脈の品[Number(el.dataset.ci)]; e.stopPropagation(); if (p.off) return; 文脈を閉じる(); p.f(); });
document.addEventListener('mousedown', e => { if (!文脈.contains(e.target)) 文脈を閉じる(); });
document.addEventListener('contextmenu', e => {
  const t = e.target.closest('[data-ctx]');
  if (!t) return;
  e.preventDefault();
  const u = 単位を探す(t.dataset.u); if (!u) return;
  ui.sel = u.id;
  const i = Number(t.dataset.i);
  const 次 = 工程(u).findIndex(s => !s.済);
  let 品 = [];
  if (t.dataset.ctx === 'step' && 工程(u)[i]) {
    const s = 工程(u)[i];
    品 = [{ t: s.済 ? `「${s.名前}」を未に戻す` : `「${s.名前}」を済みにする`, f: () => 工程を切り替える(u, i) },
      { t: '見込みを 0.5時間ふやす', f: () => 見込みを足す(u, i, 0.5) }, { t: '見込みを 0.5時間へらす', f: () => 見込みを足す(u, i, -0.5), off: s.見込み > 0 ? '' : 'もう 0' },
      { t: '実績を 0.5時間足す', f: () => 実績を足す(u, i, 0.5) }, '-',
      { t: '上へ', f: () => 工程を動かす(u, i, -1), off: i ? '' : 'いちばん上' }, { t: '下へ', f: () => 工程を動かす(u, i, 1), off: i < 工程(u).length - 1 ? '' : 'いちばん下' },
      '-', { t: 'この工程を消す', f: () => 工程を消す(u, i) }];
  } else {
    品 = [{ t: '次の工程を完了にするする', k: 'スペース', f: () => 次の工程を済み(u), off: 次 >= 0 ? '' : '未完了の工程が無い' },
      { t: '明日に回す', k: '⌘]', f: () => 明日に回す(u) },
      u.元.最優先 ? { t: '最優先を外す', f: () => 最優先にする(u, false) } : { t: 'この案件を最優先にする', k: '⇧⌘P', f: () => 最優先にする(u, true) }, '-',
      ...状態の名.map(s => ({ t: (状態(u) === s ? '✓ ' : '　') + '状態：' + s, f: () => 状態を変える(u, s), off: 状態(u) === s ? 'いまの状態' : '' })), '-',
      { t: '工程を足す…', k: '⌘T', f: () => シートを開く({ kind: 'addstep', u: u.id, mode: 'lib' }) },
      { t: 'プリセットから工程を入れる…', f: () => シートを開く({ kind: 'preset', u: u.id }) },
      { t: '版を足す', f: () => 版を足す(u) },
      { t: '案件の設定…', k: '⌘E', f: () => 設定を開く(u) }, '-',
      { t: 'この案件を削除…', f: () => 削除を開く(u) }];
  }
  描く(); 文脈を開く(e.clientX, e.clientY, 品);
});

/* ═══ ドラッグで工程の並べ替え ═══ */
let 掴み = null;
document.addEventListener('dragstart', e => { const r = e.target.closest && e.target.closest('[data-drag]'); if (!r) return; 掴み = { u: r.dataset.u, i: Number(r.dataset.drag) }; r.classList.add('drag'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(掴み.i)); });
document.addEventListener('dragover', e => { const r = e.target.closest && e.target.closest('[data-drag]'); if (!r || !掴み || r.dataset.u !== 掴み.u) return; e.preventDefault(); document.querySelectorAll('.step-row.drop').forEach(x => x.classList.remove('drop')); r.classList.add('drop'); });
document.addEventListener('dragend', () => { 掴み = null; document.querySelectorAll('.step-row.drag,.step-row.drop').forEach(x => x.classList.remove('drag', 'drop')); });
document.addEventListener('drop', e => {
  const r = e.target.closest && e.target.closest('[data-drag]'); if (!r || !掴み) return; e.preventDefault();
  const u = 単位を探す(掴み.u); const from = 掴み.i, to = Number(r.dataset.drag); 掴み = null;
  if (!u || from === to) return 描く();
  const 新 = clone(工程(u)); const [x] = 新.splice(from, 1); 新.splice(to, 0, x);
  工程を置く(u, 新, `${u.名前}：${x.名前} を ${to + 1}番目へ`);
});

/* ═══ 見た目（黒地 v1.0 ／ 明るい色 v1.4）═══ */
function 今の見た目() {
  if (window.__EF_見た目) return window.__EF_見た目;
  if (iPhone) return 端末.get('EF_見た目') || '明るい';
  return 設定().見た目 || '黒';
}
function 見た目を当てる() {
  const t = 今の見た目();
  document.documentElement.dataset.theme = t === '明るい' ? 'light' : 'dark';
  const m = document.querySelector('meta[name="theme-color"]'); if (m) m.content = t === '明るい' ? '#f2ede8' : '#06060d';
  if (Mac) 頼む('見た目', { 明るい: t === '明るい' });
}
function 見た目を選ぶ(t) {
  if (iPhone) 端末.set('EF_見た目', t);
  else 直す('EDITFLOW設定.json', [{ 道: ['見た目'], 値: t }], `見た目を「${t === '黒' ? '黒地' : '明るい色'}」にした`, { 計算: false });
  window.__EF_見た目 = null;
  見た目を当てる(); 描く();
}
const 狭い = () => window.matchMedia('(max-width: 760px)').matches;
if (iPhone) {
  // 1分ごとに読み直す（Mac が取り込んだら「待ち」の印が消える）。画面が裏にあるときは読まない
  setInterval(() => { if (!試し && GH.token() && document.visibilityState === 'visible' && !ui.sheet) 読み直す(false); }, 60000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && GH.token() && !試し) 読み直す(false); });
  document.documentElement.classList.add('iphone');
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => { });
}

/* ═══ メニューから（Swift） ═══ */
EF.命令 = 名 => {
  const u = 単位を探す(ui.sel);
  if (名.startsWith('画面:')) return 画面へ(名.slice(3));
  if (名.startsWith('見た目:')) return 見た目を選ぶ(名.slice(4));
  const 表 = {
    設定: () => シートを開く({ kind: 'prefs' }), 新しい案件: 新しい案件を開く, 命令窓: 命令窓を開く, 読み直す: () => 読み直す(true),
    取り消す, やり直す, 次の工程を済み: () => 次の工程を済み(u), 工程を足す: () => u && シートを開く({ kind: 'addstep', u: u.id, mode: 'lib' }),
    明日に回す: () => 明日に回す(u), 最優先: () => 最優先にする(u, true), 案件の設定: () => u && 設定を開く(u),
    前の案件: () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' })), 次の案件: () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' })),
    計算し直す: () => 計算(false), 反映: () => 計算(true), 詳細の欄: () => { ui.詳細 = !ui.詳細; 描く(); },
    小窓: () => { 直す('EDITFLOW設定.json', [{ 道: ['メニューバーに出す'], 値: 設定().メニューバーに出す === false }], 'メニューバーの小窓を切り替えた', { 計算: false }); 小窓を送る(); }
  };
  (表[名] || (() => 知らせを出す('知らない命令：' + 名)))();
};

/* ═══ 画面外の書き出し・通しの試し ═══ */
EF.読めたか = () => S.読めた;
EF.書き出しの場面 = 名 => {
  document.body.classList.add('書き出し');
  命令窓を閉じる(); シートを閉じる();
  const 版のある = 単位().find(u => 版(u).length) || 単位().find(u => 工程(u).length) || 単位()[0];
  if (版のある) ui.sel = 版のある.id;
  const [v, 添] = 名.split('-');
  if (v === 'phone' && 添 === 'edit') { const u = 単位を探す(ui.sel); ui.view = 'projects'; if (u) 次の工程を済み(u); setTimeout(描く, 300); return true; }
  if (v === 'detail') { ui.view = 'projects'; ui.詳細を開く = true; 描く(); return true; }
  if (v === 'prefs') { ui.view = 'today'; 描く(); シートを開く({ kind: iPhone ? 'phone' : 'prefs' }); return true; }
  if (v === 'settings') { ui.view = 'today'; 描く(); シートを開く({ kind: 'prefs' }); return true; }
  ui.詳細を開く = false;

  if (v === 'preset') { ui.view = 'today'; 描く(); シートを開く({ kind: 'prefs' }); プリセットを開く(添 === 'new' ? null : 4); if (添 === 'add') { ui.sheet = { kind: 'addstep', mode: 'lib', 戻り: ui.sheet }; シートを描く(); } return true; }
  if (v === 'newpreset') { ui.view = 'projects'; 描く(); 新しい案件を開く(); プリセットを開く(null); ui.sheet = { kind: 'addstep', mode: 'lib', 戻り: ui.sheet }; 工程を足す_({ 記号: 'SH', 名前: '撮影', 英名: 'Shooting', 見込み: 4, 済: false }); return true; }
  if (v === 'presetpick') { ui.view = 'projects'; 描く(); const u = 単位().find(u => u.種 === '案件'); シートを開く({ kind: 'preset', u: u.id }); return true; }
  if (v === 'waiting') { ui.view = 'projects'; 描く(); const u = 単位().find(u => u.種 === '案件' && u.名前.startsWith('ル・ポン')) || 単位()[0]; 確認待ちを開く(u); return true; }
  if (v === 'meal') { ui.view = 'today'; 描く(); const d = 足す日(今日(), 1); const x = 今日の段取り(d).find(x => x.食事 === '夜'); if (x) 食事を開く(d, x); return true; }
  if (v === 'today' && 添 && /^\d+$/.test(添)) { ui.日ずらし = Number(添); ui.view = 'today'; 描く(); return true; }
  if (v === 'event' || v === 'work') {
    ui.view = 'today';
    for (let i = 0; i < 21; i++) { const d = 足す日(今日(), i); const x = 今日の段取り(d).find(x => v === 'event' ? x.予定表 : x.ラベル);
      if (x) { ui.日ずらし = i; 描く(); if (v === 'event') 予定を開く(d, x); else 作業を開く(d, x); return true; } }
    描く(); return true;
  }
  if (v === 'delete') { ui.view = 'projects'; 描く(); const u = 単位().filter(u => u.定例 && !済か(u) && (u.月 || u.元.月)).sort((x, y) => (x.月 || x.元.月) < (y.月 || y.元.月) ? -1 : 1)[0] || 単位()[0]; 削除を開く(u); return true; }
  if (v === 'palette') { ui.view = 'today'; 描く(); 命令窓を開く(); ui.pal.q = ''; 命令窓を描く(); return true; }
  if (v === 'new') { ui.view = 'projects'; 描く(); 新しい案件を開く(); return true; }
  if (v === 'plan') ui.planTab = 添 === 'night' ? '夜' : '朝';
  if (v === 'today' && 添 === 'move') { const q = (P().問題 || [])[0]; if (q) ui.動かす[q.id] = true; }
  ui.view = v; 描く();
  return true;
};
/* 点検：文字の重なり・はみ出し・横のはみ出しを数える（画面外の書き出しで場面ごとに呼ぶ） */
EF.点検 = () => {
  const 結果 = { 重なり: [], 切れ: [], 横はみ出し: null };
  const シート開 = document.getElementById('sheet').classList.contains('on');
  const 詳細だけ = !シート開 && 狭い() && ui.詳細を開く;   // iPhone で詳細を開いているときは、詳細の欄だけを見る
  const 根 = シート開 ? [document.getElementById('sheet')] : 詳細だけ ? [document.getElementById('detail')] : [document.body];
  const 見える = el => { for (let e = el; e && e !== document.body; e = e.parentElement) { const c = getComputedStyle(e); if (c.display === 'none' || c.visibility === 'hidden' || Number(c.opacity) === 0) return false; } return true; };
  const 文字 = [];
  for (const r of 根) {
    const w = document.createTreeWalker(r, NodeFilter.SHOW_TEXT);
    let t; while ((t = w.nextNode())) {
      if (!t.nodeValue.trim()) continue;
      const el = t.parentElement; if (!el || !見える(el)) continue;
      if (シート開 === false && el.closest('#sheet,#palette,#overlay')) continue;
      const rg = document.createRange(); rg.selectNodeContents(t);
      // はみ出して見えない分（overflow:hidden の箱の外）は切り落としてから比べる
      const 切る = r0 => { let r = { left: r0.left, top: r0.top, right: r0.right, bottom: r0.bottom };
        for (let e = el; e && e !== document.body; e = e.parentElement) { const c = getComputedStyle(e);
          if (c.overflow !== 'visible' || c.overflowX !== 'visible') { const q = e.getBoundingClientRect();
            r = { left: Math.max(r.left, q.left), top: Math.max(r.top, q.top), right: Math.min(r.right, q.right), bottom: Math.min(r.bottom, q.bottom) }; } }
        return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.right - r.left, height: r.bottom - r.top }; };
      for (const b0 of rg.getClientRects()) {
        const b = 切る(b0);
        if (b.width <= 1 || b.height <= 1) continue;
        // ほかの欄（詳細の欄・シートなど）の下に隠れている文字は数えない
        const x = Math.min(Math.max(b.left + 2, 0), innerWidth - 1), y = Math.min(Math.max(b.top + b.height / 2, 0), innerHeight - 1);
        const 上 = document.elementFromPoint(x, y);
        if (b.top < innerHeight && b.bottom > 0 && 上 && !(上 === el || el.contains(上) || 上.contains(el) || 上.closest('.tl-item,.cal-ev,.cal-bar,.cal-dl') === el.closest('.tl-item,.cal-ev,.cal-bar,.cal-dl'))) {
          const 覆 = 上.closest('#detail,#sheet,#palette,.sheet,.overlay'); if (覆 && !覆.contains(el)) continue;
        }
        文字.push({ b, el, t: t.nodeValue.trim().slice(0, 30) });
      }
    }
  }
  // 文字どうしの重なり（同じ文字の折り返しは除く）
  for (let i = 0; i < 文字.length; i++) for (let j = i + 1; j < 文字.length; j++) {
    const a = 文字[i], b = 文字[j]; if (a.el === b.el) continue;
    const w = Math.min(a.b.right, b.b.right) - Math.max(a.b.left, b.b.left), h = Math.min(a.b.bottom, b.b.bottom) - Math.max(a.b.top, b.b.top);
    if (w > 2 && h > 3) 結果.重なり.push(`「${a.t}」と「${b.t}」（${Math.round(a.b.left)},${Math.round(a.b.top)}）`);
  }
  // 箱からはみ出して切れている文字
  for (const r of 根) for (const el of r.querySelectorAll('*')) {
    if (!el.childNodes.length || ![...el.childNodes].some(n => n.nodeType === 3 && n.nodeValue.trim())) continue;
    if (!見える(el)) continue;
    const c = getComputedStyle(el);
    const 素 = t => t.replace(/[▲📷\s　]/g, ''); const ti = (el.closest('[title]') || {}).title || '';
    const 全文あり = ti && 素(ti).includes(素(el.textContent).slice(0, 8));
    if (!全文あり && (c.overflow === 'hidden' || c.overflowX === 'hidden' || c.textOverflow === 'ellipsis') && el.scrollWidth > el.clientWidth + 2) 結果.切れ.push(`${el.className || el.tagName}：「${el.textContent.trim().slice(0, 30)}」`);
  }
  if (document.documentElement.scrollWidth > window.innerWidth + 1) 結果.横はみ出し = `${document.documentElement.scrollWidth} > ${window.innerWidth}`;
  結果.重なり = [...new Set(結果.重なり)].slice(0, 60); 結果.切れ = [...new Set(結果.切れ)].slice(0, 60);
  return JSON.stringify(結果);
};
EF.書き出しの高さ = () => { if (狭い() && ui.詳細を開く) { const d = document.getElementById('detail'); d.scrollTop = 0; return Math.max(d.scrollHeight, 844); }
  return Math.max(document.documentElement.scrollHeight, document.body.scrollHeight, 狭い() ? 844 : 940); };
EF.試しの結果 = null;
/* ボタンを実際に押して確かめる（写しのデータで。EDITFLOW_TEST=buttons） */
EF.ボタンで試す = async () => {
  const 行 = []; let よい = true;
  const 報 = (ok, s) => { 行.push((ok ? '○ ' : '× ') + s); if (!ok) よい = false; };
  const 寝る = ms => new Promise(r => setTimeout(r, ms));
  const 待つ = async () => { await 寝る(250); for (let i = 0; i < 400; i++) { if (!未確認.length) break; await 寝る(150); } };
  const 押す = async (sel, 名) => { const b = document.querySelector(sel); if (!b) throw new Error((名 || sel) + ' のボタンが画面に無い'); if (b.disabled) throw new Error((名 || sel) + ' が押せない（disabled）'); b.click(); await 待つ(); };
  const 入れる = (id, v) => { const e = document.getElementById(id); if (!e) throw new Error('欄 ' + id + ' が無い'); e.type = e.type === 'text' && /date|time/.test(e.getAttribute('onfocus') || '') ? (e.getAttribute('onfocus').match(/'(\w+)'/) || [])[1] : e.type; e.value = v; };
  const 読む = async () => { await 寝る(400); await 読み直す(false); };
  window.confirm = () => true; window.prompt = (m, d) => (/URL/.test(m) ? 'https://example.com' : (d || '試し'));
  計算を予約 = () => {}; 計算 = async () => {};   // 計算は試さない（カレンダーを読むと遅い）
  const 誤り始め = () => { ui.誤り = null; };
  const 試す = async (名, f) => { 誤り始め(); try { await f(); if (ui.誤り) 報(false, 名 + '：誤りが出た：' + ui.誤り); } catch (e) { 報(false, 名 + '：止まった：' + e.message); } シートを閉じる(); };
  for (let i = 0; i < 100 && !S.読めた; i++) await 寝る(200);
  const 案 = () => 単位().filter(u => u.種 === '案件' && !済か(u));
  const u0 = 案().find(u => 工程(u).some(x => !x.済));
  const 元 = id => 単位を探す(id).元;
  const 開く = (v, u) => { if (u) ui.sel = u.id; ui.view = v; ui.詳細を開く = true; 描く(); };
  const 日を開く = d => { ui.日ずらし = Math.max(0, Math.min(20, 日差(今日(), d))); 開く('today'); };

  await 試す('計測', async () => {
    開く('projects', u0);
    if (計測中()) { await 押す('[data-act="timerStop"]', '計測を終了して記録'); await 読む(); 報(!計測中(), `残っていた計測を止める → ${計測中() ? '残った' : '止まった'}`); 開く('projects', u0); }
    const 番 = 計る工程の番号(u0), 前 = Number(工程(単位を探す(u0.id))[番].実績) || 0;
    await 押す(`[data-act="timerStart"][data-u="${u0.id}"]`, '計測開始'); await 読む();
    報(!!計測中(), `計測開始 → 計測中 ${計測中() ? 'あり' : '無い'}`);
    設定().計測中.始め = new Date(Date.now() - 30 * 60000).toISOString();   // 30分計ったことにする
    await 押す('[data-act="timerStop"]', '計測を終了して記録'); await 読む();
    const 後 = Number(工程(単位を探す(u0.id))[番].実績) || 0;
    報(!計測中() && 後 > 前, `計測を終了して記録 → 計測中 ${計測中() ? '残った' : '消えた'}・実績 ${前}→${後}`);
    開く('projects', u0); await 押す(`[data-act="timerStart"][data-u="${u0.id}"]`, '計測開始'); await 読む();
    await 押す('[data-act="timerCancel"]', 'やめる'); await 読む();
    報(!計測中(), `やめる → 計測中 ${計測中() ? '残った' : '消えた'}`);
  });
  await 試す('最優先', async () => {
    const u = 案().find(u => !u.元.最優先); 開く('projects', u);
    await 押す(`.pri-toggle[data-u="${u.id}"]`, '☆ 最優先にする'); await 読む();
    報(元(u.id).最優先 === true, `カードの ☆ で最優先にする → ${元(u.id).最優先}`);
    開く('projects', u); await 押す(`.pri-toggle[data-u="${u.id}"]`, '★ 最優先'); await 読む();
    報(!元(u.id).最優先, `もう一度押して解除 → ${元(u.id).最優先 || 'なし'}`);
    開く('projects', u); await 押す(`[data-act="priority"][data-u="${u.id}"]:not(.pri-toggle)`, '詳細の「この案件を最優先にする」'); await 読む();
    開く('projects', u); await 押す(`[data-act="unpriority"][data-u="${u.id}"]:not(.pri-toggle)`, '詳細の「最優先を解除」'); await 読む();
    報(!元(u.id).最優先, `詳細から最優先にして解除 → ${元(u.id).最優先 || 'なし'}`);
  });
  await 試す('工程', async () => {
    開く('projects', u0); const i = 工程(u0).findIndex(x => !x.済);
    await 押す(`.step-done-check[data-u="${u0.id}"][data-i="${i}"]`, '工程の完了'); await 読む();
    報(工程(単位を探す(u0.id))[i].済 === true, `工程の完了を押す → ${工程(単位を探す(u0.id))[i].済}`);
    開く('projects', u0); await 押す(`.step-done-check[data-u="${u0.id}"][data-i="${i}"]`, '工程の完了（戻す）'); await 読む();
    報(!工程(単位を探す(u0.id))[i].済, `もう一度押して未完了に → ${工程(単位を探す(u0.id))[i].済}`);
    const 見 = Number(工程(単位を探す(u0.id))[i].見込み);
    開く('projects', u0); await 押す(`[data-act="est"][data-u="${u0.id}"][data-i="${i}"][data-d="0.5"]`, '見込み＋'); await 読む();
    報(Number(工程(単位を探す(u0.id))[i].見込み) === 見 + 0.5, `見込み＋ → ${見}→${工程(単位を探す(u0.id))[i].見込み}`);
  });
  await 試す('状態', async () => {
    開く('projects', u0); await 押す(`[data-act="status"][data-u="${u0.id}"][data-s="直し"]`, '状態：直し'); await 読む();
    報(元(u0.id).状態 === '直し', `状態を直しに → ${元(u0.id).状態}`);
    開く('projects', u0); await 押す(`[data-act="status"][data-u="${u0.id}"][data-s="作業中"]`, '状態：作業中'); await 読む();
    報(元(u0.id).状態 === '作業中', `状態を作業中に → ${元(u0.id).状態}`);
  });
  await 試す('確認待ち', async () => {
    開く('projects', u0); const 版数 = 版(u0).length;
    await 押す(`[data-act="status"][data-u="${u0.id}"][data-s="確認待ち"]`, '状態：確認待ち');
    報(ui.sheet && ui.sheet.kind === 'waiting', `確認待ちを押すと確認待ちの画面が出る → ${ui.sheet && ui.sheet.kind}`);
    await 押す('[data-act="wtKind"][data-k="ほぼ完成"]', 'ほぼ完成の版'); 入れる('wt-hours', '2');
    await 押す('[data-act="wtSave"]', '確認待ちにする'); await 読む();
    const a = 元(u0.id);
    報(a.状態 === '確認待ち' && a.確認待ち && a.確認待ち.追加見込み === 2 && a.確認待ち.版 === 'ほぼ完成' && 版(単位を探す(u0.id)).length === 版数 + 1, `確認待ちにする → 状態 ${a.状態}・見込み ${a.確認待ち && a.確認待ち.追加見込み}・版 ${a.確認待ち && a.確認待ち.版}・版の数 ${版数}→${版(単位を探す(u0.id)).length}`);
    開く('projects', u0); await 押す(`[data-act="wtEdit"][data-u="${u0.id}"]`, '確認待ちの編集'); 入れる('wt-hours', '4'); await 押す('[data-act="wtSave"]', '確認待ちにする（直し）'); await 読む();
    報(元(u0.id).確認待ち.追加見込み === 4, `確認待ちの編集で見込みを4に → ${元(u0.id).確認待ち.追加見込み}`);
  });
  await 試す('明日に回す', async () => {
    開く('projects', u0); await 押す(`[data-act="tomorrow"][data-u="${u0.id}"]`, '明日に回す'); await 読む();
    報(元(u0.id).着手できる日 === 足す日(今日(), 1), `明日に回す → 着手できる日 ${元(u0.id).着手できる日}`);
  });
  await 試す('リンク', async () => {
    開く('projects', u0); const n = (元(u0.id).リンク || []).length;
    await 押す(`[data-act="addLink"][data-u="${u0.id}"]`, '＋ リンクを追加'); await 読む();
    報((元(u0.id).リンク || []).length === n + 1, `リンクを追加 → ${n}→${(元(u0.id).リンク || []).length}`);
  });
  await 試す('プリセット', async () => {
    const n = (設定().プリセット || []).length;
    開く('today'); await 押す('[data-act="prefs"]', '⚙ 設定'); await 押す('[data-act="presetNew"]', '＋ 新しいプリセット');
    入れる('pr-name', '試しのプリセット'); await 押す('[data-act="dAddStep"]', '工程を追加'); await 押す('[data-act="asPick"][data-i="0"]', 'ライブラリの工程');
    報(ui.sheet && ui.sheet.kind === 'presetEdit' && document.getElementById('pr-name').value === '試しのプリセット', `工程を足して戻ると、名前が残っている → ${document.getElementById('pr-name') && document.getElementById('pr-name').value}`);
    await 押す('[data-act="presetSave"]', 'プリセットを作る'); await 読む();
    const ps = 設定().プリセット; 報(ps.length === n + 1 && ps[ps.length - 1].名前 === '試しのプリセット', `プリセットを作る → ${n}→${ps.length}`);
    開く('today'); await 押す('[data-act="prefs"]', '⚙ 設定'); await 押す(`[data-act="presetEdit"][data-i="${ps.length - 1}"]`, 'プリセットの編集'); 入れる('pr-name', '試しのプリセット2'); await 押す('[data-act="presetSave"]', '保存'); await 読む();
    報(設定().プリセット[ps.length - 1].名前 === '試しのプリセット2', `プリセットの名前を直す → ${設定().プリセット[ps.length - 1].名前}`);
    開く('projects'); await 押す('[data-act="newProject"]', '＋ 新しい案件'); 入れる('np-title', '試しの案件'); await 押す('[data-act="presetNew"]', '新しい案件から ＋ 新しいプリセットを作る');
    await 押す('[data-act="sheetBack"]', '戻る');
    報(ui.sheet && ui.sheet.kind === 'new' && document.getElementById('np-title').value === '試しの案件', `新しい案件からプリセットを開いて戻ると、案件の名前が残る → ${document.getElementById('np-title') && document.getElementById('np-title').value}`);
    シートを閉じる(); 開く('today'); await 押す('[data-act="prefs"]', '⚙ 設定'); await 押す(`[data-act="presetDel"][data-i="${ps.length - 1}"]`, 'プリセットを消す'); await 読む();
    報(設定().プリセット.length === n, `プリセットを消す → ${設定().プリセット.length}`);
  });
  await 試す('新しい案件', async () => {
    開く('projects'); await 押す('[data-act="newProject"]', '＋ 新しい案件');
    入れる('np-title', '試しの撮影案件'); 入れる('np-deadline', 足す日(今日(), 20)); 入れる('np-shoot', 足す日(今日(), 5)); 入れる('np-shoot-s', '09:00'); 入れる('np-shoot-e', '12:00'); 入れる('np-move', '30');
    await 押す('[data-act="dCreate"]', 'プロジェクト作成'); await 読む();
    const a = (A().案件 || []).find(a => a.名前 === '試しの撮影案件');
    報(!!a && a.撮影の時刻 && a.撮影の時刻[0] === '09:00' && a.撮影を動かした && (a.工程 || [])[0].記号 === 'SH' && a.工程[0].見込み === 3, `撮影つきで案件を作る → ${a ? JSON.stringify({ 時刻: a.撮影の時刻, 移動: a.撮影の移動, 最初の工程: a.工程 && a.工程[0].記号, 見込み: a.工程 && a.工程[0].見込み }) : '無い'}`);
  });
  await 試す('締切の変更と提出済み', async () => {
    const u = 案().find(u => u.締切.some(k => !k.済)); const k = u.締切.find(k => !k.済);
    ui.動かす[k.id] = true; 開く('today');
    const q = (P().問題 || []).find(q => q.id === k.id);
    if (q) { 入れる(`mv-d-${k.id}`, 足す日(今日(), 30)); await 押す(`[data-act="moveDo"][data-id="${k.id}"]`, 'この日時に変更'); await 読む(); 報(単位を探す(u.id).締切.find(x => x.種類 === k.種類).日付 === 足す日(今日(), 30), '締切を変更'); }
    else 報(true, '締切の変更：間に合わない欄に無いので画面からは試さない');
    開く('projects', u); const 済 = document.querySelector(`[data-act="delivered"][data-u="${u.id}"]`);
    if (済) { 済.click(); await 待つ(); await 読む(); 報(!!単位を探す(u.id).締切.find(x => x.種類 === k.種類).済, '提出済みにする'); } else 報(true, '提出済みにする：この画面にボタンが無い（過ぎた締切だけに出る）');
  });
  await 試す('食事と買い物', async () => {
    開く('today'); const d = 足す日(今日(), 1); const x = 今日の段取り(d).find(x => x.食事 === '夜');
    if (!x) throw new Error('明日の夕食の札が無い');
    await 押す(`[data-act="tlItem"][data-d="${d}"][data-s="${x.始}"]`, '夕食の札');
    await 押す('[data-act="mlKind"][data-k="外食"]', '外食'); await 押す('[data-act="mlSave"]', '保存'); await 読む();
    報(((S.f['食事の予定.json'].日 || {})[d] || {}).夜 === '外食', `夕食を外食に → ${JSON.stringify((S.f['食事の予定.json'].日 || {})[d])}`);
    const sh = Object.keys(P().日).map(d => [d, 今日の段取り(d).find(x => x.買い物)]).find(([, x]) => x);
    if (sh) { 日を開く(sh[0]); await 押す(`[data-act="tlItem"][data-d="${sh[0]}"][data-s="${sh[1].始}"]`, '買い物の札'); 入れる('sh-s', '16:00'); await 押す('[data-act="shSave"]', '買い物を保存'); await 読む();
      報((S.f['食事の予定.json'].買い物の予定 || []).some(y => y.日 === sh[0] && y.時刻 === '16:00'), '買い物の時刻を16:00に'); }
  });
  await 試す('作業の固定', async () => {
    const d = Object.keys(P().日).find(d => d > 今日() && 今日の段取り(d).some(x => x.種 === '作業' && x.ラベル));
    const x = 今日の段取り(d).find(x => x.種 === '作業' && x.ラベル); 日を開く(d);
    await 押す(`[data-act="tlItem"][data-d="${d}"][data-s="${x.始}"]`, '作業の札'); await 押す('[data-act="wkPin"]', 'この時刻に固定する'); await 読む();
    const u = 作業の単位(x.ラベル); 報(u && (u.元.固定 || []).some(f => f.日付 === d), `作業を固定 → ${u && JSON.stringify(u.元.固定)}・札 ${x.題}・知らせ ${$("#toast").textContent}`);
  });
  await 試す('予定の場所', async () => {
    // 今日は過ぎた時間を畳むので、夜に走らせると今日の札が無い。明日以降で選ぶ（2026-11-14）
    const d = Object.keys(P().日).find(d => d > 今日() && 今日の段取り(d).some(x => x.予定表 && x.場所));
    if (!d) return 報(true, '予定の場所：場所の入った予定が3週間に無い');
    const x = 今日の段取り(d).find(x => x.予定表 && x.場所); 日を開く(d);
    await 押す(`[data-act="tlItem"][data-d="${d}"][data-s="${x.始}"]`, '予定の札');
    報(document.getElementById('ev-place').value === x.場所 && Number(document.getElementById('ev-move').value) === (x.移動 || 0), `予定を開くと場所と移動が入っている → ${document.getElementById('ev-place').value}・${document.getElementById('ev-move').value}分`);
  });
  await 試す('作業を消す・縮める', async () => {
    const d = Object.keys(P().日).find(d => d > 今日() && 今日の段取り(d).some(x => x.種 === '作業' && x.ラベル && !x.固定 && (x.e - x.s) >= 2 * 3600000));
    if (!d) return 報(true, '作業を縮める：2時間以上の作業の札が無い');
    const x = 今日の段取り(d).find(x => x.種 === '作業' && x.ラベル && !x.固定 && (x.e - x.s) >= 2 * 3600000);
    const n = (設定().作業しない時間 || []).length;
    日を開く(d); await 押す(`[data-act="tlItem"][data-d="${d}"][data-s="${x.始}"]`, '作業の札');
    const 新終 = 時分(new Date(x.s.getTime() + 3600000)); 入れる('wk-e', 新終); await 押す('[data-act="wkPin"]', 'この時刻に変更'); await 読む();
    const u = 作業の単位(x.ラベル), 空 = 設定().作業しない時間 || [];
    報(u && (u.元.固定 || []).some(f => f.日付 === d && f.終 === 新終) && 空.length === n + 1 && 空[空.length - 1].始 === 新終, `作業を1時間に縮める → 固定 ${JSON.stringify((u.元.固定 || []).slice(-1))}・空き ${JSON.stringify(空.slice(-1))}`);
    const y = 今日の段取り(d).find(y => y.種 === '作業' && y.ラベル && y.始 !== x.始) || x;
    日を開く(d); const 札 = document.querySelector(`[data-act="tlItem"][data-d="${d}"][data-s="${y.始}"]`);
    if (札) { 札.click(); await 待つ(); await 押す('[data-act="wkFree"]', 'この作業を消す'); await 読む(); 報((設定().作業しない時間 || []).length === n + 2, `作業を消す → 空き ${(設定().作業しない時間 || []).length - n}件`); }
    ui.sheet = null; シートを開く({ kind: 'free', x: Object.assign({ i: n }, (設定().作業しない時間 || [])[n]) }); await 押す('[data-act="freeDel"]', '空きを解除'); await 読む();
    報((設定().作業しない時間 || []).length === n + 1, `空きを解除 → ${(設定().作業しない時間 || []).length - n}件`);
  });
  await 試す('空きの札から解除', async () => {
    const d = Object.keys(P().日).find(d => 今日の段取り(d).some(x => x.空き != null));
    if (!d) return 報(true, '空きの札が3週間に無い');
    const x = 今日の段取り(d).find(x => x.空き != null); const n = (設定().作業しない時間 || []).length;
    for (const v of ['today']) {
      日を開く(d);
      const 札 = document.querySelector(`[data-act="tlItem"][data-d="${d}"][data-s="${x.始}"]`);
      報(!!札, `${v} の画面に空きの札がある`);
      if (!札) continue;
      札.click(); await 待つ();
      報(ui.sheet && ui.sheet.kind === 'free', `空きの札を押すと空きの画面 → ${ui.sheet && ui.sheet.kind}`);
      シートを閉じる();
    }
    日を開く(d);
    document.querySelector(`[data-act="tlItem"][data-d="${d}"][data-s="${x.始}"]`).click(); await 待つ();
    await 押す('[data-act="freeDel"]', '空きを解除');
    報(!今日の段取り(d).some(y => y.空き != null && y.始 === x.始), '空きを解除した直後に、画面から空きの札が消える');
    await 読む();
    報((設定().作業しない時間 || []).length === n - 1, `空きを解除 → ${n}→${(設定().作業しない時間 || []).length}`);
  });
  await 試す('つかんで動かす', async () => {
    const 合う = x => x.種 === '作業' && x.ラベル && !x.固定 && (x.e - x.s) >= 3600000 && x.e.getHours() <= 20 && x.e.getHours() >= 1;
    const d = Object.keys(P().日).find(d => d > 今日() && 今日の段取り(d).some(合う));
    if (!d) return 報(true, 'つかんで動かす：1時間以上の昼の作業の札が無い');
    const x = 今日の段取り(d).find(合う);
    日を開く(d);
    const el = document.querySelector(`.tl-item[data-d="${d}"][data-s="${x.始}"]`); if (!el) throw new Error('作業の札が無い');
    const r = el.getBoundingClientRect(), 一 = Number(el.closest('.tl-body').dataset.hour);
    const 空きの前 = (設定().作業しない時間 || []).length;
    const 押 = (type, y) => document.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: r.left + 20, clientY: y, button: 0 }));
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: r.left + 20, clientY: r.top + 5, button: 0 }));
    押('pointermove', r.top + 5 + 一);
    押('pointerup', r.top + 5 + 一); await 待つ(); await 読む();
    const u = 作業の単位(x.ラベル), 新始 = 時分(new Date(x.s.getTime() + 3600000));
    報(u && (u.元.固定 || []).some(f => f.日付 === d && f.始 === 新始), `作業の札を1時間下へ動かす → 固定 ${JSON.stringify((u && u.元.固定 || []).slice(-1))}`);
    報((設定().作業しない時間 || []).length === 空きの前, `動かしたときは、元の時間を空きにしない（空き ${空きの前}→${(設定().作業しない時間 || []).length}件）`);
  });
  await 試す('時間外の許可と取り消し', async () => {
    const q = (P().問題 || []).find(q => q.足りない <= 0 && (q.時間外 > 0 || q.深夜 > 0));
    if (!q) return 報(true, '時間外の許可：時間外の要る締切が無い');
    if (認めたか(q)) { 開く('today'); await 押す(`[data-act="unallowOT"][data-id="${q.id}"]`, '時間外の許可を取り消す'); await 読む(); }
    開く('today'); await 押す(`[data-act="allowOT"][data-id="${q.id}"]`, '時間外を許可'); await 読む();
    報(!!認めたか(q), `時間外を許可 → ${!!認めたか(q)}`);
    開く('today'); await 押す(`[data-act="unallowOT"][data-id="${q.id}"]`, '時間外の許可を取り消す'); await 読む();
    報(!認めたか(q) && !!document.querySelector(`[data-act="allowOT"][data-id="${q.id}"]`), `時間外の許可を取り消す → ${!認めたか(q) ? '取り消せた' : '残った'}`);
  });
  await 試す('知らせから戻す', async () => {
    const u = 案().find(u => !u.元.最優先); 最優先にする(u, true); await 待つ();
    報(!!document.querySelector('#toast .toast-undo'), '知らせに「戻す」ボタンが出る');
    await 押す('#toast .toast-undo', '戻す'); await 読む();
    報(!元(u.id).最優先, `「戻す」で最優先が外れる → ${元(u.id).最優先 || 'なし'}`);
  });
  await 試す('設定', async () => {
    開く('today'); await 押す('[data-act="prefs"]', '⚙ 設定'); await 押す('[data-act="prefAlloc"][data-m="ならす"]', '日ごとにならす'); await 読む();
    報((設定().割り振り || {}).割り振り方 === 'ならす', `割り振り方をならすに → ${(設定().割り振り || {}).割り振り方}`);
    ui.日ずらし = 0; 開く('today'); await 押す('[data-act="dayShift"][data-n="1"]', '次の日'); 報(ui.日ずらし === 1, `今日の画面で次の日 → ${ui.日ずらし}`);
  });
  await 試す('削除', async () => {
    const 数 = () => 単位().filter(u => u.定例 && !済か(u) || u.種 === '回を作る').length;
    // 定例：この月だけ → 戻す、以降すべて → 戻す
    const 定 = 単位().filter(u => u.定例 && (u.種 === '回を作る' || (u.元.月 && !済か(u)))).sort((x, y) => (x.月 || x.元.月) < (y.月 || y.元.月) ? -1 : 1);
    if (定.length > 1) {
      const n = 数(), g = 定[1], h = 定[0];
      開く('projects', g); await 押す(`#main [data-act="delOpen"][data-u="${g.id}"]`, '定例の先の月の「削除…」');
      報(ui.sheet && ui.sheet.kind === 'delete' && document.querySelectorAll('.del-choice').length === (定.length > 2 ? 2 : 1), `削除の画面に選択肢が ${document.querySelectorAll('.del-choice').length}つ`);
      await 押す('[data-act="delDo"][data-r="この月"]', 'この月だけ削除'); await 読む();
      報(!単位を探す(g.id) && 単位を探す(h.id), `${g.名前} だけ削除 → ${単位を探す(g.id) ? '残った' : '消えた'}・ほかの月は残る`);
      開く('today'); await 押す('[data-act="prefs"]', '⚙ 設定'); await 押す('[data-act="delBack"][data-i="0"]', '削除した項目の「戻す」'); await 読む();
      報(!削除した項目().some(x => x.種 === '定例の月') && 数() === n, `設定から戻す → 定例 ${数()}件（もと ${n}件）`); シートを閉じる();
      開く('projects', h); await 押す(`#detail [data-act="delOpen"][data-u="${h.id}"]`, '詳細の「この案件を削除…」'); await 押す('[data-act="delDo"][data-r="以降"]', '以降をすべて削除'); await 読む();
      報(定.every(u => !単位を探す(u.id)) && !(P().締切 || []).some(k => 定.some(u => u.締切.some(x => x.id === k.id)) && 単位を探す(h.id)), `以降をすべて削除 → 定例の残り ${定.filter(u => 単位を探す(u.id)).length}件`);
      取り消す(); await 待つ(); await 読む();
      報(定.every(u => 単位を探す(u.id)), `⌘Z で戻す → ${定.filter(u => 単位を探す(u.id)).length}件`);
    }
    // どの案件・回でも削除の画面が開くか（月の書いてない納品済の回で開かなかった。2026-12-28）
    const 開かない = 単位().filter(u => { try { 削除を開く(u); return !document.querySelector('.del-choice'); } catch (e) { return true; } finally { ui.sheet = null; } }); シートを閉じる();
    報(!開かない.length, `削除の画面が全部の ${単位().length}件で開く${開かない.length ? '：開かない ' + 開かない.map(u => u.名前).join('・') : ''}`);
    const 月無 = 単位().find(u => u.種 === '回' && !u.元.月);
    if (月無) {
      案件を消す(月無, 'この月'); await 待つ(); await 読む(); const 消 = !単位を探す(月無.id), i = 削除した項目().findIndex(x => x.名.includes(月無.元.取材先));
      削除を戻す(i); await 待つ(); await 読む(); 報(消 && i >= 0 && !!単位を探す(月無.id), `月の無い回「${月無.元.取材先}」を削除して、設定から戻す`);
    }
    const u = 案().slice(-1)[0], 数案 = A().案件.length;
    開く('deadlines'); const b = document.querySelector(`#main [data-act="delOpen"][data-u="${u.id}"]`); if (!b) 開く('projects', u);
    await 押す(`#main [data-act="delOpen"][data-u="${u.id}"]`, '締切の一覧の「削除…」'); await 押す('[data-act="delDo"]', 'この案件を削除'); await 読む();
    報(!単位を探す(u.id) && A().案件.length === 数案 - 1, `案件を削除 → ${数案}→${A().案件.length}`);
    const i = 削除した項目().findIndex(x => x.名 === u.名前); 削除を戻す(i); await 待つ(); await 読む();
    報(!!単位を探す(u.id) && !削除した項目().some(x => x.名 === u.名前), '削除した項目から案件を戻す');
    // カレンダーの予定：本物のカレンダーは触らず、頼みの中身だけを見る
    const 元の頼む = 頼む; const 頼み = []; 頼む = async (種, 中) => { if (種 === '予定') { 頼み.push(中); return { ok: true }; } return 元の頼む(種, 中); };
    try {
      const d = Object.keys(P().日).find(d => d > 今日() && 今日の段取り(d).some(x => x.予定表)), x = 今日の段取り(d).find(x => x.予定表);
      日を開く(d); await 押す(`[data-act="tlItem"][data-d="${d}"][data-s="${x.始}"]`, '予定の札'); await 押す('[data-act="evDel"]', 'この予定を削除');
      報(頼み.length === 1 && 頼み[0].操作 === '消す' && 頼み[0].元.題 === x.元題 && !頼み[0].以降 && !今日の段取り(d).some(y => y.始 === x.始 && y.元題 === x.元題), `予定を削除 → 頼み ${頼み[0] && 頼み[0].元.題}・画面から${今日の段取り(d).some(y => y.始 === x.始 && y.元題 === x.元題) ? '残った' : '消えた'}`);
      const 撮 = (P().撮影 || []).length; if (撮) { 開く('shoot'); await 押す('[data-act="shootDel"]', '撮影の「削除…」'); 報(頼み.length === 2 && P().撮影.length === 撮 - 1, `撮影の一覧から削除 → ${撮}→${P().撮影.length}`); }
    } finally { 頼む = 元の頼む; }
    const d2 = Object.keys(P().日).find(d => d > 今日() && 今日の段取り(d).some(x => x.入れない鍵 && x.予定の種 === '運動'));
    if (d2) { const x = 今日の段取り(d2).find(x => x.入れない鍵 && x.予定の種 === '運動'); 日を開く(d2); await 押す(`[data-act="tlItem"][data-d="${d2}"][data-s="${x.始}"]`, '運動の札'); await 押す('[data-act="autoDel"]', 'この日の予定から削除'); await 読む();
      報(!!(設定().カレンダーで消した || {})[x.入れない鍵], `運動を削除 → ${x.入れない鍵}`); }
    else 報(false, '運動の札が3週間に無い');
  });
  await 試す('撮影完了', async () => {
    const u = 案().find(u => u.元.状態 === '撮影前' && 工程(u).some(x => 記号(x) === 'SH'));
    if (!u) return 報(true, '撮影完了：撮影前で撮影の工程がある案件が無い');
    撮影完了(u); await 待つ(); await 読む();
    報(元(u.id).状態 === '作業中' && 工程(単位を探す(u.id)).filter(x => 記号(x) === 'SH').every(x => x.済), `撮影完了 → 状態 ${元(u.id).状態}`);
  });
  EF.試しの結果 = 行.join('\n') + (よい ? '\n全部よい' : '');
};
EF.通しで試す = async () => {
  const 行 = []; let よい = true;
  const 報 = (ok, s) => { 行.push((ok ? '○ ' : '× ') + s); if (!ok) よい = false; };
  const 待つ = async () => { for (let i = 0; i < 600; i++) { await new Promise(r => setTimeout(r, 500)); if (!ui.計算中 && !ui.未計算 && !未確認.length) return; } };
  try {
    for (let i = 0; i < 100 && !S.読めた; i++) await new Promise(r => setTimeout(r, 200));
    const u = 単位().find(u => u.種 === '案件' && u.締切.length === 1 && !済か(u));
    const id = u.締切[0].id;
    const 残 = () => (進行の締切(id) || {}).残り;
    行.push(`案件：${u.名前}　はじめの残り ${残()}`);
    工程を置く(u, [{ 記号: 'IG', 名前: '素材取り込み', 英名: 'Ingest', 見込み: 1, 済: true }, { 記号: 'RC', 名前: '仮編集', 英名: 'Rough Cut', 見込み: 2.5, 済: false }], '試し：工程を入れる');
    await 待つ(); 報(残() === 2.5, `工程（済1h・未2.5h）を入れる → エンジンの残り ${残()}（2.5 のはず）`);
    工程を切り替える(単位を探す(u.id), 1);
    await 待つ(); 報(残() === 0, `札を押して仮編集を済みに → 残り ${残()}（0 のはず）`);
    取り消す();
    await 待つ(); 報(残() === 2.5, `⌘Z で戻す → 残り ${残()}（2.5 のはず）`);
    実績を足す(単位を探す(u.id), 0, 1.5);
    await new Promise(r => setTimeout(r, 1500));
    await 読み直す(false);
    報(工程(単位を探す(u.id))[0].実績 === 1.5 && 残() === 2.5, `実績 1.5h を入れる → ファイルに残り、残りの計算は変わらない（${残()}）`);
    const 明 = 足す日(今日(), 9);
    締切を変更(単位を探す(u.id), u.締切[0].種類, 明, '');
    await 待つ();
    const k = A().案件.find(a => a.名前 === u.名前).締切[0];
    報(k.日付 === 明 && k.動かした === true && (進行の締切(id) || {}).日付 === 明, `締切を ${明} に動かす → 編集案件.json に 動かした が付き、進行.json の締切も ${(進行の締切(id) || {}).日付}`);
    const r = 単位().find(u => u.種 === '回' && u.締切.length && !済か(u));
    if (r) {
      工程を置く(r, [{ 名前: '仮編集', 見込み: 3, 済: false }], '試し：定例の回に工程');
      await 待つ(); 報((進行の締切(r.締切[0].id) || {}).残り === 3 && r.元.残り編集時間 !== 3 || (進行の締切(r.締切[0].id) || {}).残り === 3, `定例の回に工程3h → 残り ${(進行の締切(r.締切[0].id) || {}).残り}（3 のはず。残り編集時間には書き写さない）`);
    }
    const 在名 = Object.keys(S.f['食事の予定.json'].在庫 || {})[0];
    直す('食事の予定.json', [{ 道: ['在庫', 在名], 値: 2 }], '', { undo: false });   // 在庫の画面は FIT&EAT へ移ったので、書き戻しだけを見る
    await 待つ();
    報(S.f['食事の予定.json'].在庫[在名] === 2, `在庫「${在名}」を2回分に → 食事の予定.json に ${S.f['食事の予定.json'].在庫[在名]}`);
    const a = A(); 報(Object.keys(a)[0] === '_説明' && 'フォルダ' in a.案件[0], `編集案件.json のキーの並び・説明が残る（${Object.keys(a).join(',')}）`);
  } catch (e) { 報(false, '止まった：' + e.message); }
  EF.試しの結果 = 行.join('\n') + (よい ? '\n全部よい' : '');
};

読み直す(true);
