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
    if (!GH.token()) return 知らせを出す('先に「接続設定」でトークンを登録してください');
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
  const p = P(); const n = p ? 要対応().filter(x => !x.済 && (x.型 === '問題' || x.型 === '過ぎた')).length : 0;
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
    if (!ui.計算中) 読み直す(false).then(() => 静かに知らせる('ファイルが外で変わったので読み直した：' + 値.join('・')));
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
  const 粒 = 字.split(/(「[^」]{1,16}」|（[^）]{1,10}）|しそチャンNET|第[0-9０-９]+回)/).flatMap((t, i) => i % 2 ? [t] : [...語の分け.segment(t)].map(y => y.segment));
  for (const x of 粒) {
    const 前 = 塊[塊.length - 1];
    if (前 && (/^[）」』】〉》、。，．・：！？!?)\]〜ー%％\s]/.test(x) || /[（「『【〈《(\[]$/.test(前) || (/[0-9０-９.:／/]$/.test(前) && /^[0-9０-９時分件日月年回:/／]/.test(x)))) 塊[塊.length - 1] += x;
    else 塊.push(x);
  }
  return 塊.map(x => `<span class="jw">${esc(x.replace(/ $/, '\u00a0')).replace('株式会社', '株式会社<wbr>')}</span>`).join('');   // 塊の終わりの空白は、そのままだと消える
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
const h字 = h => 時間(h || 0);
function あと(ms) { const m = Math.max(0, Math.round(ms / 60000)); if (m < 60) return m + '分'; return Math.floor(m / 60) + '時間' + (m % 60 ? m % 60 + '分' : ''); }
function 今() { return new Date(); }
/** 日付・時刻の欄。空のときに WebKit が今日の日付を薄く出して「入っている」ように見えるので、空なら字の欄にして「未定」と出す */
function 欄(種, 値, 他 = '', 空の字) {
  const 空 = !値;
  return `<input class="in ${種 === 'date' ? 'd' : 't'}" type="${空 ? 'text' : 種}" ${空 ? `placeholder="${空の字 || (種 === 'time' ? '時刻なし' : '未定')}" onfocus="this.type='${種}'"` : ''} value="${esc(値 || '')}" ${他}>`;
}
function 今日() { return ds(今()); }

/* ───────── 状態 ───────── */
const ファイル名 = ['進行.json', '編集案件.json', '食事の予定.json', '献立.json', 'しそチャンNET_進行.json', 'EDITFLOW設定.json', '撮影メモ.json', 'FCPの時間.json'];
const S = { f: {}, 撮影: [], python: '', 写し: false, 画面外: false, 読めた: false, 読めない: [], 待ち: [], 同期: null, 同期誤り: null, トークンなし: false };
const ui = {
  view: 'today', sel: null, 詳細: true, calMonth: null, 計算中: null, 未計算: false, もう一度: false,
  要点: [], 誤り: null, 最後の計算: null, planTab: '朝', 週の日: null, reviewIdx: 0, shootSel: null, 動かす: {}, 印: null, 右: null, 要から: false, 過ぎたも出す: false, 暦の形: '週', 開いた工程: null, 月の日: null,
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

/** 予定の割り振りに効く直しか（直したあと・⌘Z で戻したあとに、計算し直すか） */
const 効く設定 = new Set(['時間外を認めた', '割り振り', '作業しない時間', 'カレンダーで消した', '消した回', '消した案件']);
const 予定に効く = (file, ops) => file === '編集案件.json' || file === '食事の予定.json' || (file === 'EDITFLOW設定.json' && ops.some(op => 効く設定.has(op.道[0])));
/** 直す：その場で画面に当て、Swift に書き戻しを頼み、⌘Z の列に積む。つなぐ：前の直しと1回の ⌘Z で一緒に戻す */
function 直す(file, ops, 説明, o = {}) {
  const data = S.f[file];
  if (!data) { 誤りを出す(file + ' が読めていないので直せない'); return false; }
  const inv = [];
  try {
    for (const op of ops) { inv.unshift(...逆(data, op)); 当てる(data, op); }
  } catch (e) { 誤りを出す('直せない：' + e.message); 読み直す(false); return false; }
  ui.最後の説明 = 説明;
  送る(file, ops);
  const 前 = o.つなぐ && 戻す列[戻す列.length - 1], 戻せる = !!前 || o.undo !== false;
  if (前) { 前.列.push({ file, ops, inv }); 前.説明 = 前.説明 || 説明; }
  else if (戻せる) { 戻す列.push({ 列: [{ file, ops, inv }], 説明 }); if (戻す列.length > 100) 戻す列.shift(); }
  if (戻せる) 進む列.length = 0;
  if (o.計算 !== false && 予定に効く(file, ops)) 計算を予約();
  if (説明) 知らせを出す(説明 + (戻せる ? '　⌘Z で戻す' : ''));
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
/** 字を打っている間の ⌘Z は字の取り消し。知らせの「戻す」・メニューからは、いつも直しを戻す */
function 取り消す(必ず) {
  const a = document.activeElement;
  if (必ず !== true && a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA')) { document.execCommand('undo'); return; }
  const r = 戻す列.pop();
  if (!r) { 知らせを出す('戻すものはない'); return; }
  try { for (const x of [...r.列].reverse()) { for (const op of x.inv) 当てる(S.f[x.file], op); 送る(x.file, x.inv); } } catch (e) { 誤りを出す('戻せない：' + e.message); 読み直す(false); return; }
  進む列.push(r);
  if (r.列.some(x => 予定に効く(x.file, x.inv))) 計算を予約();
  知らせを出す('戻した：' + (r.説明 || ''));
  描く();
}
function やり直す() {
  const r = 進む列.pop();
  if (!r) { 知らせを出す('やり直すものはない'); return; }
  try { for (const x of r.列) { x.inv = []; for (const op of x.ops) { x.inv.unshift(...逆(S.f[x.file], op)); 当てる(S.f[x.file], op); } 送る(x.file, x.ops); } } catch (e) { 誤りを出す('やり直せない：' + e.message); 読み直す(false); return; }
  戻す列.push(r);
  if (r.列.some(x => 予定に効く(x.file, x.ops))) 計算を予約();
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
  for (const q of p.問題 || []) if (!q.許可 || q.足りない > 0) 今の['問:' + q.id + ':' + q.重さ] = q;   // 許可した時間外は知らせない。時間外→深夜→足りない と重くなったときだけ、もう一度知らせる（時間は30分ごとに変わるので、見分けに使わない。2026-12-28）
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
  if (ui.計算中) { if (書き込む || !ui.もう一度) ui.もう一度 = 書き込む ? '反映' : '計算'; return; }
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
    静かに知らせる((書き込む ? '反映した' : '計算し直した') + `（${hm(new Date())}）`);
    if (書き込む) S.反映の誤り = null;
  } else {
    ui.誤り = ((r && (r.エラー || r.出力)) || '返事が無い').trim().split('\n').slice(-3).join(' ／ ');
    if (書き込む) S.反映の誤り = { 時: new Date(), 字: ui.誤り };
  }
  描く();
  if (ui.もう一度 || ui.未計算) { const 書 = ui.もう一度 === '反映'; ui.もう一度 = false; 計算(書); }
}

/* ───────── 案件（編集案件.json の 案件 と 定例の回）───────── */
function 進行の締切(id) { return (P() && P().締切.find(k => k.id === id)) || null; }
/** 定例の月の納期：その月だけ動かしてあればその日、無ければ毎月の納期 */
const 月の納期 = (t, 月, r = {}) => r.納期 || `${月}-${String(t.締切日).padStart(2, '0')}`;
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
      const 名 = t.名前 + '（' + [r.月 ? Number(r.月.slice(5)) + '月' : null, r.取材先].filter(Boolean).join('・') + '）';
      out.push({ id: '回:' + t.名前 + ':' + (r.月 || r.取材先), 種: '回', 名前: 名, 元: r, 定例: t,
        道: ['定例', { 名前: t.名前 }, '回', r.月 ? { 月: r.月 } : { 取材先: r.取材先 }],
        締切: r.月 ? [{ 種類: '納期', 日付: 月の納期(t, r.月, r), 時刻: r.納期の時刻 || null, 済: false, id }] : [] });
    });
    ((P() && P().締切) || []).concat(保留の締切()).filter(k => k.id.startsWith(t.名前 + ':')).forEach(k => {
      const m = k.id.slice(t.名前.length + 1);
      if (月のある.has(m) || (t.終わる月 && m > t.終わる月)) return;
      out.push({ id: '回:' + t.名前 + ':' + m, 種: '回を作る', 名前: k.名前, 元: {}, 定例: t, 月: m,
        道: ['定例', { 名前: t.名前 }, '回'], 締切: [{ 種類: '納期', 日付: k.日付, 時刻: k.時刻 || null, 済: false, id: k.id }] });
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
/** 案件・定例の回の欄を書く操作。まだ作っていない定例の月は、回ごと足す */
function 欄の操作(u, 中, 消す = []) {
  if (u.種 === '回を作る') return [{ 道: u.道, 足す: Object.assign({ 月: u.月, 状態: '撮影前' }, 中) }];
  return Object.entries(中).map(([k, v]) => ({ 道: u.道.concat([k]), 値: v })).concat(消す.map(k => ({ 道: u.道.concat([k]), 消す: true })));
}
function 工程を置く(u, 新, 説明) { 直す('編集案件.json', 新.length ? 欄の操作(u, { 工程: 新 }) : 欄の操作(u, {}, ['工程']), 説明); }
function 工程を切り替える(u, i) {
  const 新 = clone(工程(u)); if (!新[i]) return;
  新[i].済 = !新[i].済;
  工程を置く(u, 新, `${u.名前}：${新[i].名前} を${新[i].済 ? '完了にした' : '未完了に戻した'}`);
}
function 次の工程を済み(u) {
  if (!u) return 知らせを出す('先に案件を選んでください');
  const i = 工程(u).findIndex(s => !s.済);
  if (i < 0) return 知らせを出す('未完了の工程が無い');
  工程を切り替える(u, i);
}
function 状態を変える(u, s) {
  if (u.種 === '回を作る') return;
  if (s === '確認待ち' && u.種 === '案件') return 確認待ちを開く(u);
  if (状態(u) === s) return;
  const ops = [{ 道: u.道.concat(['状態']), 値: s }];
  // 納品済から戻すときは、最後の納期も未提出に戻す（済みのままだと、作業中なのに割り振られない。2026-12-28）
  const 締 = u.元.締切 || [];
  if (u.種 === '案件' && 状態(u) === '納品済' && s !== '納品済' && 締.length && 締.every(k => k.済))
    ops.push({ 道: u.道.concat(['締切', { 種類: [...締].sort((a, b) => a.日付 < b.日付 ? 1 : -1)[0].種類 }, '済']), 消す: true });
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
  if (!u) return 知らせを出す('先に案件を選んでください');
  const 明 = 足す日(今日(), 1);
  直す('編集案件.json', 欄の操作(u, { 着手できる日: 明 }), `${u.名前}：明日（${mdw(明)}）から始める`);
}
function 最優先にする(u, on = true) {
  if (!u) return 知らせを出す('先に案件を選んでください');
  直す('編集案件.json', on ? 欄の操作(u, { 最優先: true }) : 欄の操作(u, {}, ['最優先']), `${u.名前}：${on ? '最優先にした（締切の順より先に割り振る）' : '最優先を外した'}`);
}
function 締切を変更(u, 種類, 日付, 時刻) {
  if (!日付) return 知らせを出す('日付を入れてください');
  const 文 = `${u.名前}：${種類} を ${mdw(日付)}${時刻 ? ' ' + 時刻 : ''} に動かした（反映するとカレンダーも直る）`;
  if (u.種 !== '案件') return 直す('編集案件.json', 欄の操作(u, Object.assign({ 納期: 日付, 動かした: true }, 時刻 ? { 納期の時刻: 時刻 } : {}), 時刻 ? [] : ['納期の時刻']), 文);
  const 道 = ['案件', { 名前: u.名前 }, '締切', { 種類 }];
  const ops = [{ 道: 道.concat(['日付']), 値: 日付 }];
  ops.push(時刻 ? { 道: 道.concat(['時刻']), 値: 時刻 } : { 道: 道.concat(['時刻']), 消す: true });
  ops.push({ 道: 道.concat(['動かした']), 値: true });
  直す('編集案件.json', ops, 文);
}
function 渡した(u, 種類) {
  // 過ぎた締切を「渡した」にする。案件：その締切に 済 を付け、残りの締切が無ければ納品済に。定例の回：回を納品済に
  if (u.種 === '案件') {
    const 残 = (u.元.締切 || []).filter(k => k.種類 !== 種類 && !k.済);
    const ops = [{ 道: ['案件', { 名前: u.名前 }, '締切', { 種類 }, '済'], 値: true }];
    if (!残.length) ops.push({ 道: u.道.concat(['状態']), 値: '納品済' });
    return 直す('編集案件.json', ops, `${u.名前}：${(u.元.締切 || []).length > 1 ? 種類 + ' を' : ''}提出済みにした`);
  }
  if (u.種 === '回') return 直す('編集案件.json', [{ 道: u.道.concat(['状態']), 値: '納品済' }], `${u.名前}：提出済みにした`);
  if (u.種 === '回を作る') return 直す('編集案件.json', [{ 道: u.道, 足す: { 月: u.月, 状態: '納品済' } }], `${u.名前}：提出済みにした`);
}
/* ── 時間外の許可：締切ごとに「許可しない／時間外まで／深夜まで」。
      要る時間は今日の残りが減るたびに増えるので、時間の数では外さない（前は増えると許可が外れ、入れた作業も消えた。2026-12-28）── */
const 問題を探す = id => ((P() || {}).問題 || []).find(q => q.id === id) || null;
const 許可の段 = id => { const a = (設定().時間外を認めた || {})[id]; return !a ? '' : a.まで || (a.深夜 > 0 ? '深夜' : '時間外'); };
/** 要ると出ている時間外・深夜を、全部許可してあるか */
function 認めたか(q) { const 段 = 許可の段(q.id); return !!段 && (!(q.深夜 > 0) || 段 === '深夜'); }
/** もう決めることが無いか（許可済みで、足りない時間も残っていない） */
const 片付いたか = q => 認めたか(q) && !(q.足りない > 0);
const 時間外の字 = q => [q.時間外 > 0 ? `時間外 ${時間(q.時間外)}` : '', q.深夜 > 0 ? `深夜 ${時間(q.深夜)}` : ''].filter(Boolean).join('・');
function 時間外を許可(id, 段) {
  if (許可の段(id) === 段) return;
  const q = 問題を探す(id), 名 = (q || 進行の締切(id) || {}).ラベル || id.replace(/:[^:]*$/, '');
  const ok = 直す('EDITFLOW設定.json', [段 ? { 道: ['時間外を認めた', id], 値: { まで: 段, 時間外: q ? q.時間外 : 0, 深夜: 段 === '深夜' && q ? q.深夜 : 0, 日: 今日() }, 作る: true } : { 道: ['時間外を認めた', id], 消す: true }],
    `${名}：${段 ? (段 === '深夜' ? '深夜までの作業' : '時間外の作業') + 'を許可した' : '時間外の許可を取り消した'}`, { 計算: false });
  if (ok) 計算(true);   // すぐ割り振って（外して）カレンダーに入れる
}
/** 押せる許可の一覧 [[段, 字]]。要る時間から決める */
function 許可の選択(id) {
  const q = 問題を探す(id), 段 = 許可の段(id);
  if (q && 認めたか(q) || !q && 段) return [['', '許可を取り消す']];
  if (!q) return [['時間外', '時間外を許可']];
  if (!(q.時間外 > 0 || q.深夜 > 0)) return 段 ? [['', '許可を取り消す']] : [];
  if (段) return [['深夜', '深夜も許可'], ['', '許可を取り消す']];
  return !(q.深夜 > 0) ? [['時間外', '時間外を許可']] : q.時間外 > 0 ? [['深夜', '時間外・深夜を許可'], ['時間外', '時間外だけ']] : [['深夜', '深夜を許可']];
}
/** 「…」に出す許可の品 */
const 許可の品 = id => 許可の選択(id).map(([段, 字]) => ({ t: 字 === '時間外だけ' ? '時間外だけ許可' : 字 === '許可を取り消す' ? '時間外の許可を取り消す' : 字, i: 段 ? '月' : '戻す', f: () => 時間外を許可(id, 段) }));
function 回を作る(u) {
  直す('編集案件.json', [{ 道: u.道, 足す: { 月: u.月, 状態: '撮影前' } }], `${u.名前}：この月の回を作った`);
}
/* ── 作業を計る（実績を自動で入れる。EDITFLOW設定.json の 計測中 に持つので iPhone と Mac のどちらでも止められる）── */
function 計測中() { return 設定().計測中 || null; }
function 計る工程の番号(u) { const 工 = 工程(u); const i = 工.findIndex(x => !x.済); return i; }
function 計り始める(u) {
  if (!u) return;
  if (計測中()) return 知らせを出す('ほかの作業を計測中です。先に終了してください');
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
  const 工 = u ? 工程(u) : [], 番 = m.工程 == null ? -1 : 工[m.工程] && 工[m.工程].名前 === m.工程名 ? m.工程 : 工.findIndex(x => x.名前 === m.工程名);
  if (番 >= 0) return 実績を足す(u, 番, 時);
  // 工程が無いときは、その日の実績だけ残す（夜の振り返りに出る）
  const 本日 = 今日(), 前 = Number(((設定().日々の実績 || {})[本日] || {})[m.名前]) || 0;
  直す('EDITFLOW設定.json', [{ 道: ['日々の実績', 本日, m.名前], 値: Math.round((前 + 時) * 10) / 10, 作る: true }], `${m.名前}：${時間(時)} を記録した`, { undo: false, 計算: false });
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
  直す('EDITFLOW設定.json', [{ 道: ['日々の実績', 今, u.名前], 値: Math.max(0, Math.round((前 + d) * 10) / 10), 作る: true }], '', { つなぐ: true, 計算: false });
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
  直す('編集案件.json', v ? 欄の操作(u, { 着手できる日: v }) : 欄の操作(u, {}, ['着手できる日']), `${u.名前}：着手できる日を${v ? ' ' + mdw(v) + ' に' : '外'}した`);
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
  // 「なし」にした食事と、消した買い物（計算し直すまで）
  const 食 = 食事の予定();
  for (const [d, v] of Object.entries(p.日 || {})) if (v.段取り) v.段取り = v.段取り.filter(x => !(x.食事 && ((食.日 || {})[d] || {})[x.食事] === 'なし')
    && !(x.買い物 && !(食.買い物の予定 || []).some(y => y.日 === d && y.時刻 === x.買い物)));
  // 空きにした作業（計算し直すまで）。固定した作業は、固定が残っているあいだは出す
  const まだ固定 = (y, k) => { const u = 作業の単位(y.ラベル); return !!u && (u.元.固定 || []).some(f => f.日付 === k.日付 && f.始 <= y.始.slice(11, 16) && y.始.slice(11, 16) < 終の時(f.終)); };
  (s.作業しない時間 || []).forEach((k, i) => {
    const 中 = y => y.種 === '作業' && y.始.slice(11, 16) >= k.始 && 終の時(y.終.slice(11, 16)) <= 終の時(k.終) && !(y.固定 && まだ固定(y, k)), xs = ((p.日 || {})[k.日付] || {}).段取り || [];
    if (xs.some(中)) 札を差し替える(k.日付, 中, xs.some(y => y.空き === i) ? [] : [{ 始: k.日付 + 'T' + k.始, 終: k.日付 + 'T' + k.終, 題: '空き（作業を入れない）', 種: '予定', 空き: i }]);
  });
  // iPhone で消した・動かしたカレンダーの予定（Mac が取り込むまで）
  for (const c of 変更) if (c.予定) 待ちの予定を当てる(c.予定);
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
    直す('EDITFLOW設定.json', [{ 道: ['消した案件'], 足す: Object.assign({ _消した日: 今日() }, clone(u.元)) }], '', { 計算: false });
    直す('編集案件.json', [{ 道: ['案件', i], 消す: true }], `「${u.名前}」を削除した`, { つなぐ: true, 計算: false });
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
  for (const [k, v] of Object.entries(s.カレンダーで消した || {})) out.push({ 名: `${mdw(v.日付)} ${['運動', '買い物', '作り置き'].includes(v.種) ? 用事の名(v.題) : v.題}`, 日: v.消した日, 種: '予定', 鍵: k });
  return out.sort((x, y) => (y.日 || '9').localeCompare(x.日 || '9'));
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
  直す('EDITFLOW設定.json', [{ 道: ['カレンダーで消した', x.入れない鍵], 値: { 種: x.予定の種, 題: x.題, 日付: s.日付, 消した日: 今日() }, 作る: true }], `${mdw(s.日付)} の${用事の名(x.題)}を削除した`, { 計算: false });
  札を差し替える(s.日付, y => y.始 === x.始 && y.題 === x.題);
  シートを閉じる(); 描く(); 計算(true);
}
/* ───────── 絵（20の升目・線の太さは CSS）───────── */
const 線 = {
  閉じる: '<path d="M5.2 5.2l9.6 9.6M14.8 5.2l-9.6 9.6"/>',
  今日: '<circle cx="10" cy="10" r="3.5"/><path d="M10 2.4V4M10 16v1.6M2.4 10H4M16 10h1.6M4.6 4.6l1.2 1.2M14.2 14.2l1.2 1.2M15.4 4.6l-1.2 1.2M5.8 14.2l-1.2 1.2"/>',
  案件: '<rect x="2.8" y="3.9" width="14.4" height="12.2" rx="2.6"/><path d="M6.5 3.9v12.2M13.5 3.9v12.2M2.8 8h3.7M2.8 12h3.7M13.5 8h3.7M13.5 12h3.7"/>',
  予定: '<rect x="3" y="4.2" width="14" height="12.8" rx="2.7"/><path d="M3 8.5h14M6.9 2.7v2.9M13.1 2.7v2.9"/>',
  撮影: '<path d="M2.9 7.9a2.2 2.2 0 0 1 2.2-2.2h1.3l1-1.5a1.1 1.1 0 0 1 .9-.5h3.4a1.1 1.1 0 0 1 .9.5l1 1.5h1.3a2.2 2.2 0 0 1 2.2 2.2v6.2a2.2 2.2 0 0 1-2.2 2.2H5.1a2.2 2.2 0 0 1-2.2-2.2z"/><circle cx="10" cy="10.9" r="2.9"/>',
  設定: '<path d="M3 6.2h7.1M14.5 6.2H17M3 13.8h2.5M9.9 13.8H17"/><circle cx="12.3" cy="6.2" r="2.1"/><circle cx="7.7" cy="13.8" r="2.1"/>',
  足す: '<path d="M10 4.2v11.6M4.2 10h11.6"/>', 探す: '<circle cx="9" cy="9" r="5.3"/><path d="m13 13 3.9 3.9"/>',
  他: '<g fill="currentColor" stroke="none"><circle cx="4.7" cy="10" r="1.35"/><circle cx="10" cy="10" r="1.35"/><circle cx="15.3" cy="10" r="1.35"/></g>',
  印: '<path d="m4.5 10.5 3.7 3.7 7.3-8.2"/>', 右: '<path d="m7.8 4.8 5.2 5.2-5.2 5.2"/>', 左: '<path d="M12.2 4.8 7 10l5.2 5.2"/>', 下: '<path d="M4.8 7.8 10 13l5.2-5.2"/>', 上: '<path d="M4.8 12.2 10 7l5.2 5.2"/>',
  車: '<path d="M3.2 14.4v-2.8c0-.6.3-1 .8-1.3l1.3-3.4c.3-.7.9-1.1 1.6-1.1h6.2c.7 0 1.3.4 1.6 1.1l1.3 3.4c.5.3.8.7.8 1.3v2.8zM4.4 10.1h11.2M5.4 14.4v1.5M14.6 14.4v1.5"/>',
  消す: '<path d="M3.8 5.8h12.4M8 5.6V4.2c0-.5.4-.9.9-.9h2.2c.5 0 .9.4.9.9v1.4M5.4 5.8l.6 9.4c.1.9.7 1.5 1.6 1.5h4.8c.9 0 1.5-.6 1.6-1.5l.6-9.4"/>',
  時計: '<circle cx="10" cy="10" r="7"/><path d="M10 5.9V10l2.7 1.7"/>', 星: '<path d="m10 2.9 2.2 4.5 4.9.7-3.6 3.5.9 4.9L10 14.2l-4.4 2.3.9-4.9L2.9 8.1l4.9-.7z"/>',
  明日: '<path d="M3 10h9.4M8.8 5.9l4 4.1-4 4.1M16.6 4.4v11.2"/>', 始める: '<path d="M6.6 4.3c0-.5.5-.8 1-.6l8 5.5c.4.3.4.8 0 1.1l-8 5.5c-.5.3-1 0-1-.5z"/>', 止める: '<rect x="5" y="5" width="10" height="10" rx="2"/>',
  回す: '<path d="M16.3 8.2A6.7 6.7 0 0 0 4.3 6.6M3.7 11.8a6.7 6.7 0 0 0 12 1.6M4 3.3v3.5h3.5M16 16.7v-3.5h-3.5"/>', 注意: '<path d="M8.7 3.9 2.7 14.3a1.5 1.5 0 0 0 1.3 2.2h12a1.5 1.5 0 0 0 1.3-2.2l-6-10.4a1.5 1.5 0 0 0-2.6 0zM10 8v3.4M10 13.9v.1"/>',
  暦外: '<rect x="3" y="4.2" width="14" height="12.8" rx="2.7"/><path d="M3 8.5h14M6.9 2.7v2.9M13.1 2.7v2.9M8.3 11l3.4 3.4M11.7 11l-3.4 3.4"/>', 重なり: '<rect x="3" y="3" width="9.5" height="9.5" rx="2.2"/><rect x="7.5" y="7.5" width="9.5" height="9.5" rx="2.2"/>',
  月: '<path d="M16.5 11.7A6.9 6.9 0 0 1 8.3 3.5a6.9 6.9 0 1 0 8.2 8.2z"/>', 鉛筆: '<path d="m4 13.3 8.7-8.7a1.8 1.8 0 0 1 2.6 0l.1.1a1.8 1.8 0 0 1 0 2.6L6.7 16l-3.4.7z"/>', 戻す: '<path d="M7.3 4.3 3.5 8l3.8 3.7M3.8 8h7.7a4.5 4.5 0 0 1 0 9H8.5"/>',
  待つ: '<path d="M5.5 3.2h9M5.5 16.8h9M6.5 3.2c0 4 7 4.6 7 6.8s-7 2.8-7 6.8M13.5 3.2c0 4-7 4.6-7 6.8s7 2.8 7 6.8"/>', 組: '<path d="m10 3.2 7 3.6-7 3.6-7-3.6zM3.4 10.3l6.6 3.4 6.6-3.4M3.4 13.6 10 17l6.6-3.4"/>'
};
const 絵 = (n, s = 20, c = '') => `<svg class="ic ${c}" width="${s}" height="${s}" viewBox="0 0 20 20" aria-hidden="true">${線[n]}</svg>`;
const 他の釦 = (m, 属 = '', 名 = '操作', 小 = true) => `<button class="ib ${小 ? 's' : ''}" data-act="more" data-m="${m}" ${属} aria-label="${名}" title="${名}" aria-haspopup="menu">${絵('他')}</button>`;

/* ───────── 描く ───────── */
/** 描き直しても、打ちかけの字・日付・選んだ品とカーソルを残す（30分ごとの計算や iPhone の取り込みで消えていた。2026-12-28）。
    もとの値そのものが変わった欄は、新しい値にする */
const 欄の鍵 = e => e.id || (e.dataset.chg ? [e.dataset.chg, e.dataset.u, e.dataset.v, e.dataset.f].join('|') : '');
const 欄の元値 = e => e.tagName === 'SELECT' ? ([...e.options].find(o => o.defaultSelected) || e.options[0] || {}).value : e.defaultValue;
function 打ちかけを残す(箱, 描き直す) {
  const 前 = new Map(), 欄々 = () => 箱.querySelectorAll('input,textarea,select'), a = document.activeElement;
  欄々().forEach(e => { const k = 欄の鍵(e); if (!k) return; let 位 = null; if (e === a) try { 位 = [e.selectionStart, e.selectionEnd]; } catch (x) { 位 = [null, null]; }
    if (位 || e.value !== 欄の元値(e)) 前.set(k, { v: e.value, 元: 欄の元値(e), 位, 種: e.type }); });
  描き直す();
  if (前.size) 欄々().forEach(e => { const x = 前.get(欄の鍵(e)); if (!x) return;
    if (欄の元値(e) === x.元 && e.value !== x.v) { if (e.type === 'text' && ['date', 'time'].includes(x.種)) e.type = x.種; e.value = x.v; }
    if (x.位) { e.focus({ preventScroll: true }); if (x.位[0] != null) try { e.setSelectionRange(x.位[0], x.位[1]); } catch (y) { } } });
}
// 日本語の変換の途中では描き直さない（変換中の字が消える）。確定したら描く
let 変換中 = false, 描き待ち = false;
document.addEventListener('compositionstart', () => { 変換中 = true; });
document.addEventListener('compositionend', () => { 変換中 = false; if (描き待ち) { 描き待ち = false; setTimeout(描く, 0); } });
/** 週の帯の端では、それより先へ送る釦を押せなくする */
function 週の端(帯) { const [前, 次] = 帯.parentElement.querySelectorAll('[data-act="wkPage"]'); if (!次) return; 前.disabled = 帯.scrollLeft < 4; 次.disabled = 帯.scrollLeft + 帯.clientWidth > 帯.scrollWidth - 4; }
document.addEventListener('scroll', e => { if (e.target.classList && e.target.classList.contains('wk-s')) 週の端(e.target); }, true);
const 画面 = { today: '今日', projects: '案件', calendar: '予定', shoot: '撮影', plan: '振り返り' };
const 前の名 = { deadlines: ['projects'], weeks: ['calendar', '見通し'], review: ['plan'] };   // 前の画面の名前（Mac のメニュー・リンクから来る）
function 描く() {
  if (変換中 && document.activeElement && document.activeElement.isConnected && document.activeElement.matches('input,textarea')) { 描き待ち = true; return; }
  if (!S.読めた) { $('#main').innerHTML = '<div class="empty"><b>読み込んでいます</b></div>'; return; }
  if (前の名[ui.view]) { const [v, 形] = 前の名[ui.view]; ui.view = v; if (形) ui.暦の形 = 形; }
  if (!画面[ui.view]) ui.view = 'today';
  $('#nav').innerHTML = 左を描く();
  const 右を出す = ui.詳細 && !!A() && (ui.view === 'today' || ui.view === 'projects' || ui.右 === 'pj');
  const app = document.getElementById('app'), 詳 = $('#detail'), 主 = $('#main');
  app.classList.toggle('詳細なし', !右を出す);
  const 前開 = 詳.classList.contains('open');
  詳.classList.toggle('open', !!ui.詳細を開く);
  if (iPhone && !A()) {
    主.innerHTML = `<div class="empty"><b>${S.トークンなし ? 'まだ Mac とつないでいない' : (S.同期誤り ? 'GitHub に届かない' : 'データがまだ無い')}</b>${esc(S.同期誤り || (S.トークンなし ? '設定で EDITFLOW-data のトークンを貼る' : 'Mac で EDITFLOW を開いて計算し直すと届く'))}<br><button class="btn btn-primary" data-act="phonePrefs">接続設定</button></div>`;
    詳.innerHTML = ''; 帯を描く(); if (ui.sheet) シートを描く(); return;
  }
  const 描き手 = { today: 今日を描く, projects: 案件を描く, calendar: 予定を描く, shoot: 撮影を描く, plan: 夜を描く }[ui.view];
  const 帯の位置 = (主.querySelector('.wk-s') || {}).scrollLeft, 前の日 = ui.描いた日, 新画面 = ui.描いた画面 !== ui.view;
  try { const g = 描き手(); 打ちかけを残す(主, () => { 主.innerHTML = `<div class="view ${g.幅広 ? 'wide' : ''} ${新画面 ? 'enter' : ''}">${g.頭}${計測の帯()}${g.中}</div>`; }); }
  catch (e) { 主.innerHTML = `<div class="empty"><b>描けなかった</b>${esc(e.message)}</div>`; console.error(e); }
  ui.描いた画面 = ui.view;
  // 週の帯：見ていた頁のまま。選んだ日が別の頁へ移ったときだけ、その頁へ送る
  const 帯 = 主.querySelector('.wk-s'), 選 = ui.日ずらし || 0; ui.描いた日 = 選;
  if (帯) { 帯.scrollLeft = 帯の位置 != null && !新画面 && 前の日 === 選 ? 帯の位置 : Math.floor(選 / 7) * 帯.clientWidth; 週の端(帯); }
  // iPhone で詳細を閉じる動きの間は、前の中身を残す
  if (!(狭い() && !ui.詳細を開く && 前開)) try { const h = 右を描く(); 打ちかけを残す(詳, () => { 詳.innerHTML = h; }); } catch (e) { 詳.innerHTML = esc(e.message); console.error(e); }
  帯を描く();
  if (ui.sheet) シートを描く();
  if (ui.pal.open) 命令窓を描く();
}
/** 左の欄や狭い所に出す短い名前：「」の中があればそれ、無ければかっこ書きを外す */
function 短い名(u) { const m = u.名前.match(/「([^」]+)」/); return m ? m[1] : u.定例 ? u.定例.名前 : u.名前.replace(/（[^）]*）/g, ''); }
const 進行中 = () => 単位().filter(u => u.種 !== '回を作る' && !済か(u)).sort((a, b) => {
  if (!!b.元.最優先 !== !!a.元.最優先) return b.元.最優先 ? 1 : -1;
  const ka = 近い締切(a), kb = 近い締切(b); return ((ka && ka.日付) || '9') < ((kb && kb.日付) || '9') ? -1 : 1;
});
function 左を描く() {
  const 進 = 進行中(), 撮 = ((P() || {}).撮影 || []).length, 要 = 要る数(), 問 = new Set(((P() || {}).問題 || []).filter(q => !片付いたか(q)).map(q => q.id));
  const 数 = { today: ui.view === 'today' ? 0 : 要, projects: 進.length, shoot: 撮 };
  const 品 = v => `<button class="nav-item ${ui.view === v ? 'on' : ''}" data-act="view" data-v="${v}" ${ui.view === v ? 'aria-current="page"' : ''}>${絵(画面[v])}<span>${画面[v]}</span>${数[v] ? `<span class="cnt ${v === 'today' ? 'alert' : ''}">${数[v]}</span>` : ''}</button>`;
  const 列 = 進.map(u => { const k = 近い締切(u), 赤 = u.締切.some(k => 問.has(k.id));
    return `<button class="nav-pj ${ui.右 === 'pj' && ui.sel === u.id || (ui.view === 'projects' && ui.sel === u.id) ? 'on' : ''}" data-act="select" data-u="${esc(u.id)}" data-ctx="card" title="${esc(u.名前)}"><span class="clip">${esc(短い名(u))}</span><span class="dt ${赤 ? 'alert' : ''}">${k && k.日付 ? md(k.日付) : ''}</span></button>`; }).join('');
  return `<div class="brand">EDITFLOW</div>${品('today')}${品('projects')}<button class="nav-add only-n" data-act="more" data-m="add" aria-label="追加">${絵('足す', 24)}</button>${品('calendar')}${品('shoot')}
    ${列 ? `<div class="nav-h">進行中</div>${列}` : ''}`;
}
// 送れない状態が5分続いているか（Mac だけ）
function 送れない帯() {
  const g = S.同期; if (!Mac || !g || !g.送れない始め || !/できない/.test(g.状態 || '')) return false;
  return Date.now() - new Date(g.送れない始め).getTime() >= 5 * 60000;
}
const 未反映か = () => { const p = P(); return !!p && (!最後の反映() || p.作成 > 最後の反映()); };
/** 左下の1行：いま計算しているか・反映できているか。押すと再計算と反映 */
function 帯を描く() {
  const p = P(); let 種 = '', 印 = '印', 字 = '';
  if (iPhone) {
    if (S.同期誤り) { 種 = 'err'; 印 = '注意'; 字 = `GitHub に接続できません${S.最後に読んだ ? `（${hm(S.最後に読んだ)} の内容）` : ''}`; }
    else if (S.待ち.length) { 種 = 'busy'; 印 = '回す'; 字 = `Mac の取り込み待ち ${S.待ち.length}件`; }
    else if (!狭い()) 字 = `${S.最後に読んだ ? hm(S.最後に読んだ) + ' に更新' : '読み込み済み'}`;
  } else if (ui.計算中) { 種 = 'busy'; 印 = '回す'; 字 = `${ui.計算中 === '反映' ? 'カレンダーへ反映中' : ui.計算中 === 'iPhone' ? 'iPhone の変更を取り込み中' : '再計算中'} ${Math.floor((Date.now() - ui.計算の始め) / 1000)}秒`; }
  else if (ui.未計算) { 種 = 'busy'; 印 = '回す'; 字 = 'まもなく再計算'; }
  else if (ui.誤り) { 種 = 'err'; 印 = '注意'; 字 = ui.誤り; }
  else if (!p || p.今日 !== 今日()) { 種 = 'todo'; 印 = '回す'; 字 = '再計算が必要'; }
  else if (未反映か()) { 種 = 'todo'; 印 = '回す'; 字 = 'カレンダーへ未反映'; }
  else 字 = `カレンダー反映 ${最後の反映().slice(0, 10) === 今日() ? '' : md(最後の反映()) + ' '}${hm(時刻(最後の反映()))}`;
  const 設 = `<button class="nav-item only-w" data-act="prefs">${絵('設定')}<span>設定</span></button>`;
  $('#statusbar').innerHTML = (狭い() ? '' : 設) + (字 ? `<button class="sync-b ${種}" data-act="more" data-m="sync" title="${esc(ui.誤り || S.同期誤り || '再計算・カレンダーへ反映')}">${絵(印, 16, 種 === 'busy' && !(iPhone && S.待ち.length) ? 'spin' : '')}<span>${esc(字.slice(0, 80))}</span></button>` : '');
}
const 頭 = (題, 副 = '', 右 = '') => `<header class="head"><div class="head-t"><h1>${題}</h1>${副 ? `<div class="head-s">${副}</div>` : ''}</div>${右}<button class="ib only-n" data-act="more" data-m="top" aria-label="メニュー">${絵('他', 22)}</button></header>`;
const 探す釦 = () => `<button class="ib only-w" data-act="palette" aria-label="検索" title="検索（⌘K）">${絵('探す')}</button>`;
function 計測の帯() {
  const m = 計測中(); if (!m) return '';
  const 分 = Math.max(0, Math.floor((今() - new Date(m.始め)) / 60000));
  return `<div class="timer-bar"><span class="rec"></span><span class="nm" title="${esc(m.名前)}">${m.工程名 ? `<b>${esc(m.工程名)}</b>` : ''}<span>${語(m.名前)}</span></span><span class="num">${Math.floor(分 / 60)}:${String(分 % 60).padStart(2, '0')}</span>
    <button class="btn btn-primary btn-small" data-act="timerStop">終了して記録</button><button class="btn btn-secondary btn-small" data-act="timerCancel" title="記録せずに計測を中止">中止</button></div>`;
}

/* ═══ 要対応（右の欄。iPhone は1行から開く）═══ */
/** 決めないと進まない物だけを、1つの一覧にする */
function 要対応() {
  const p = P(); if (!p) return [];
  const us = 単位(), 案 = id => us.find(u => u.締切.some(k => k.id === id)), o = [];
  // 計算し直すまで 進行.json は前のまま（iPhone では1分ほど）。提出済みにした・納期を動かした物は、ここで外す
  const 生き = (q, u) => { if (!u) return true; const k = u.締切.find(k => k.id === q.id); return !!k && !k.済 && 状態(u) !== '納品済' && k.日付 === q.日付 && (k.時刻 || '') === (q.時刻 || ''); };
  for (const q of p.問題 || []) { const u = 案(q.id); if (生き(q, u)) o.push({ 型: '問題', q, u, 済: 片付いたか(q) }); }
  for (const q of p.保留 || []) o.push({ 型: '保留', q, u: q.種 === '締切' ? 案(q.id) : 単位を探す('案件:' + q.名前) });
  for (const q of p.撮影の確認 || []) { const u = 単位を探す('案件:' + q.名前); if (new Date(q.終わった時刻) <= 今() && (!u || u.元.状態 === '撮影前' || 工程(u).some(x => 記号(x) === 'SH' && !x.済))) o.push({ 型: '撮影', q, u }); }
  for (const q of [...(p.過ぎた || [])].sort((a, b) => a.日付 < b.日付 ? 1 : -1)) { const u = 案(q.id); if (生き(q, u)) o.push({ 型: '過ぎた', q, u }); }
  for (const q of p.重なり || []) o.push({ 型: '重なり', q });
  return o;
}
const 要る数 = () => 要対応().filter(x => !x.済).length;
/** 締切の日付と時刻を直す欄（要対応・詳細で共通） */
function 締切の欄(id, u, k, 日付) {
  return `<div class="td-a mv">${欄('date', 日付, `id="mv-d-${esc(id)}" aria-label="日付"`)}${欄('time', k.時刻, `id="mv-t-${esc(id)}" aria-label="時刻"`)}
    <button class="btn btn-primary btn-small" data-act="moveDo" data-id="${esc(id)}" data-u="${esc(u.id)}" data-k="${esc(k.種類)}">変更</button><button class="ib s" data-act="moveOpen" data-id="${esc(id)}" aria-label="取消" title="取消">${絵('閉じる', 16)}</button></div>`;
}
/** 「・」の後ろでだけ折る */
const 点で折る = t => esc(t).replace(/[^・]+・?/g, m => `<span class="jw">${m}</span>`);
/** 足りない時間の書き方 [[字, 赤くするか]]（要対応・詳細で共通） */
function 足りなさ(q) {
  const 字 = 時間外の字(q), 段 = 許可の段(q.id), o = [];
  if (字) o.push(認めたか(q) ? [`${字}を許可済み`, false] : 段 ? [`深夜 ${時間(q.深夜)}が必要`, true] : [`${字}が必要`, true]);
  if (q.足りない > 0) o.push([`${字 ? 'さらに ' : ''}${時間(q.足りない)} 不足`, true]);
  if (!字) o.push(['割り振れる時間がありません', false]);
  return o;
}
function 対応の行(x) {
  const { q, u } = x;
  if (x.型 === '重なり') return `<div class="td"><span class="gl">${絵('重なり', 18)}</span><button class="td-b" data-act="gotoDay" data-d="${q.日付}"><span class="td-t">${語(q.一.replace(/（\d.*$/, ''))}</span><span class="td-s"><span>${mdw(q.日付)}</span><span>${esc(q.二.replace(/（\d.*$/, ''))}と重なり</span></span></button></div>`;
  if (x.型 === '保留') return `<div class="td"><span class="gl">${絵('暦外', 18)}</span><div class="td-b"><div class="td-t">${語(q.ラベル)}</div><div class="td-s"><span>${mdw(q.日付)}</span><span>カレンダーで削除された予定</span></div></div>
    <div class="td-a">${u ? `<button class="btn btn-danger btn-small" data-act="delOpen" data-u="${esc(u.id)}">案件を削除</button>` : ''}<button class="btn btn-secondary btn-small" data-act="holdBack" data-k="${esc(q.鍵)}">カレンダーに戻す</button>
    ${q.種 === '締切' && u && q.日付 < 今日() ? `<button class="btn btn-secondary btn-small" data-act="delivered" data-u="${esc(u.id)}" data-k="${esc(q.種類)}">提出済みにする</button>` : ''}</div></div>`;
  if (x.型 === '撮影') return `<div class="td"><span class="gl">${絵('撮影', 18)}</span><div class="td-b"><div class="td-t">${語(q.名前)}</div><div class="td-s"><span>${mdw(q.日付)} ${q.始}–${q.終}</span><span>撮影は終わりましたか</span></div></div>
    <div class="td-a"><button class="btn btn-orange btn-small" data-act="shootDone" data-u="${esc('案件:' + q.名前)}">撮影完了</button><button class="btn btn-secondary btn-small" data-act="settings" data-u="${esc('案件:' + q.名前)}">撮影日を変更</button></div></div>`;
  const k = u && u.締切.find(k => k.id === q.id), n = 日差(今日(), q.日付), 開 = ui.動かす[q.id];
  const 期 = n === 0 ? `今日${q.時刻 ? ' ' + q.時刻 : ''}が納期` : n < 0 ? `${mdw(q.日付)} 納期` : `${mdw(q.日付)}${q.時刻 ? ' ' + q.時刻 : ''} 納期`;
  const 重 = x.型 === '過ぎた' ? `<b>${n < 0 ? `${-n}日超過` : '時刻を過ぎています'}</b>` : 足りなさ(q).map(([t, 赤]) => 赤 ? `<b class="alert">${点で折る(t)}</b>` : `<span>${点で折る(t)}</span>`).join('');
  const 選 = x.型 === '問題' ? 許可の選択(q.id) : [];
  const 許 = x.型 !== '問題' ? '' : `<div class="td-a">${選.map(([段, 字], i) => `<button class="btn ${段 && !i ? 'btn-orange' : 'btn-secondary'} btn-small" data-act="otSet" data-id="${esc(q.id)}" data-k="${段}">${字}</button>`).join('')}${q.足りない > 0 && u && k ? `<button class="btn btn-secondary btn-small" data-act="moveOpen" data-id="${esc(q.id)}">締切を変更</button>` : ''}</div>`;
  return `<div class="td" data-id="${esc(q.id)}">${u && k ? `<button class="ck" data-act="delivered" data-u="${esc(u.id)}" data-k="${esc(k.種類)}" aria-label="${esc(q.ラベル)}を提出済みにする" title="提出済みにする"><i>${絵('印')}</i></button>` : `<span class="gl">${絵('注意', 18)}</span>`}
    <button class="td-b" ${u ? `data-act="select" data-u="${esc(u.id)}" data-ctx="card"` : 'disabled'}><span class="td-t">${語(q.ラベル)}</span><span class="td-s"><span>${期}</span>${重}</span></button>
    ${u ? 他の釦('todo', `data-u="${esc(u.id)}" data-id="${esc(q.id)}" data-k="${esc(k ? k.種類 : '')}"`) : ''}${開 && k ? 締切の欄(q.id, u, k, x.型 === '過ぎた' ? 今日() : k.日付) : 許}</div>`;
}
/** 今日の右の欄：要対応と、この先 */
function 要対応を描く() {
  const xs = 要対応(), n = xs.filter(x => !x.済).length;
  return `<div class="sh"><h2>要対応</h2><span class="n">${n || ''}</span></div>
    ${xs.map(対応の行).join('') || '<div class="none">いま決めることはありません</div>'}
    ${狭い() ? '' : この先を描く()}`;
}
function この先を描く() {
  const p = P(), o = [], 始 = 足す日(今日(), 1);
  for (const [d, v] of Object.entries(p.日)) { if (d < 始) continue;
    const xs = 今日の段取り(d), 作 = {};
    for (const x of xs) { if (x.予定表) o.push({ d, 時: x.始, 題: x.元題, h: hm(x.s) }); else if (x.種 === '作業') 作[x.ラベル || x.題] = (作[x.ラベル || x.題] || 0) + (x.e - x.s) / 3600000; }
    for (const [n, h] of Object.entries(作)) o.push({ d, 時: d + 'T99', 題: n + ' 編集', h: 時間(h) }); }
  const 末 = Object.keys(p.日).sort().pop();
  for (const x of p.撮影 || []) if (x.日付 > 末) o.push({ d: x.日付, 時: x.日付 + 'T' + (x.始 || ''), 題: x.題, h: x.始 ? x.始.replace(/^0/, '') : '終日' });
  o.sort((a, b) => a.時 < b.時 ? -1 : 1);
  let 前 = '';
  return `<div class="sh"><h2>この先</h2><span class="r"><button class="link q" data-act="view" data-v="calendar">すべて見る</button></span></div>
    ${o.slice(0, 7).map(x => { const 頭か = x.d !== 前; 前 = x.d; return `<button class="ah ${頭か ? 'first' : ''}" data-act="${x.d <= 足す日(今日(), 20) ? 'gotoDay' : 'view'}" data-d="${x.d}" data-v="shoot"><span class="d">${頭か ? mdw(x.d) : ''}</span><span class="x">${語(x.題)}</span><span class="h">${x.h}</span></button>`; }).join('') || '<div class="none">3週間先まで予定はありません</div>'}`;
}
const 戻る釦 = 名 => `<button class="d-back ${ui.view === 'projects' ? 'only-n' : ''}" data-act="closeDetail">${絵('左', 18)}${名}</button>`;
function 右を描く() {
  if (ui.view === 'today' && ui.右 !== 'pj') return (狭い() ? `<div class="d-top">${戻る釦('今日')}</div>` : '') + 要対応を描く();
  return 詳細を描く();
}

/* ═══ 今日 ═══ */
function 今日の段取り(d) { const p = P(); const v = p && p.日[d]; return v ? v.段取り.map(x => Object.assign({}, x, { s: 時刻(x.始), e: 時刻(x.終) })) : []; }
const 札が押せる = x => !!(x.予定表 || (x.種 === '作業' && x.ラベル) || x.食事 || x.買い物 || x.空き != null || x.入れない鍵);
function 区分(x) {
  if (x.空き != null) return '空き';
  if (x.種 === '作業') return x.題.startsWith('深夜') ? '深夜' : (x.題.startsWith('時間外') ? '時間外' : '作業');
  if (x.種 === '予定') return x.題.startsWith('移動') ? '移動' : x.予定表 ? '予定' : '用事';
  return x.種;
}
const 言い換え = 題 => 題.replace('ディロード週', '軽め');   // エンジンの題の専門の言葉
/** くり返す用事（食事・買い物・運動）を「名前」と「中身」に分ける */
function 用事の字(x) {
  const 分 = (x.題.match(/（(\d+)分）/) || [])[1], 題 = 言い換え(x.題.replace(/（\d+分）/, '').replace(/（移動[^）]*）/, ''));
  if (/買い物/.test(題)) { const n = Object.keys(((P() || {}).買い物 || {}).もの || {}).length; return ['買い物', n && ds(x.s) === 今日() ? `リスト ${n}件` : '']; }
  const i = 題.indexOf('：'), 名 = i > 0 ? 題.slice(0, i) : 題, 中 = i > 0 ? 題.slice(i + 1) : '';
  return [名, 中 + (分 ? `　${分}分` : '')];
}
/** 運動・買い物・作り置きの、知らせと一覧に出す名前 */
const 用事の名 = 題 => /買い物/.test(題) ? '買い物' : 言い換え(題.replace(/（\d+分）/, '').replace(/（移動[^）]*）/, '')).replace('：', ' ');
const 札の名 = x => 区分(x) === '作業' || 区分(x) === '時間外' || 区分(x) === '深夜' ? (x.ラベル || x.題.replace(/^[^：]*：/, '')) : x.予定表 ? x.元題 : 用事の字(x)[0];
const 札の属性 = (d, x) => 札が押せる(x) ? `data-act="tlItem" data-d="${d}" data-s="${esc(x.始)}" data-t="${esc(x.題)}"` : '';
const 札の題 = x => esc(`${hm(x.s)}–${hm(x.e)}　${言い換え(x.題)}${x.場所 ? '\n場所：' + x.場所 : ''}${x.材料 ? '\n材料：' + x.材料 : ''}`);
/** 1日の並び。移動は前後の予定に含め、1時間以上の空きを1行で出す */
function 並び(d) {
  const xs = 今日の段取り(d), 移 = xs.filter(x => 区分(x) === '移動'), 出 = [];
  for (const x of xs) { const k = 区分(x); if (k === '移動' || k === '区切り') continue;
    const 行 = 移.find(m => +m.e === +x.s && m.題.includes('へ')), 帰 = 移.find(m => +m.s === +x.e && m.題.includes('から'));
    出.push({ x, k, s: x.s, e: x.e, 出発: 行 && x.予定表 ? 行.s : null, 帰着: 帰 && x.予定表 ? 帰.e : null }); }
  出.sort((a, b) => a.s - b.s);
  const 並 = [], 終わり = xs.find(x => 区分(x) === '区切り'); let 端 = null;
  for (const r of 出) { const 始 = r.出発 || r.s; if (端 && 始 - 端 >= 3600000) 並.push({ 空: true, s: 端, e: 始 }); 並.push(r); const 終 = r.帰着 || r.e; if (!端 || 終 > 端) 端 = 終; }
  // 作業の終わりは、時刻の順の所に出す（あとに夜の予定があっても、いちばん下へ回さない）
  if (終わり) { const i = 並.findIndex(r => (r.出発 || r.s) >= 終わり.s); 並.splice(i < 0 ? 並.length : i, 0, { 終: true, s: 終わり.s, e: 終わり.s }); }
  return 並;
}
const 車の字 = r => r.出発 || r.帰着 ? `<span class="car">${絵('車', 16)}${r.出発 ? `<span>${hm(r.出発)} 出発</span>` : ''}${r.帰着 ? `<span>${hm(r.帰着)} 帰着</span>` : ''}</span>` : '';
const 予定表の字 = x => ({ 作業: '編集', 時間外: '編集（時間外）', 深夜: '編集（深夜）' })[区分(x)] || String(x.予定表 || '').replace(/（.*$/, '').replace(/@.*$/, '');
const 大きい時 = ms => { const m = Math.max(0, Math.ceil(ms / 60000)), h = Math.floor(m / 60); return (h ? `${h}<small>時間</small>` : '') + (m % 60 || !h ? `${m % 60}<small>分</small>` : ''); };
function 一行(d, r, now) {
  if (r.終) return `<div class="rw rr"><time class="tm">${hm(r.s)}</time><div class="fin">作業終了</div></div>`;
  if (r.空) {
    const 過 = now && r.e <= now, 始 = now && r.s < now ? new Date(Math.ceil(now / 900000) * 900000) : r.s;
    if (過 || r.e - 始 < 30 * 60000) return '';
    return `<div class="rw rg"><time class="tm">${hm(始)}</time><button class="gp" data-act="more" data-m="gap" data-d="${d}" data-s="${時分(始)}" data-e="${時分(r.e)}">空き ${時間((r.e - 始) / 3600000)}<span class="link">${絵('足す', 14)}入れる</span></button></div>`;
  }
  const { x, k } = r, 属 = 札の属性(d, x), 題 = 札の題(x);
  if (k === '空き') return `<div class="rw rg"><time class="tm">${hm(x.s)}</time><button class="gp" ${属} title="${題}">作業を入れない時間 ${時間((x.e - x.s) / 3600000)}</button></div>`;
  if (k === '食事' || k === '用事') { const [名, 中] = 用事の字(x);
    return `<div class="rw rr"><time class="tm">${hm(x.s)}</time><${属 ? 'button' : 'div'} class="rt" ${属} title="${題}"><b>${esc(名)}</b><span>${語(中)}</span></${属 ? 'button' : 'div'}></div>`; }
  return `<div class="rw re"><time class="tm">${hm(x.s)}</time><div class="ev ${k === '作業' || k === '時間外' ? 'w' : k === '深夜' ? 'x' : ''}" role="button" tabindex="0" ${属} title="${題}"><div><div class="ev-t">${語(札の名(x))}</div>
    <div class="ev-m"><span>${hm(x.s)}–${hm(x.e)}</span><span>${esc(予定表の字(x))}</span>${x.場所 ? `<span>${esc(x.場所.split('\n')[0])}</span>` : ''}${車の字(r)}</div></div>${属 ? 他の釦('ev', `data-d="${d}" data-s="${esc(x.始)}" data-t="${esc(x.題)}"`) : ''}</div></div>`;
}
/** いま：この画面でいちばん強い札。何も無い時間は、次までの残りを出す */
function いまの札(d, r, 次, now, 前端) {
  if (r) {
    const { x, k } = r, 率 = Math.min(100, Math.max(0, (now - r.s) / (r.e - r.s) * 100)), 用 = k === '食事' || k === '用事', [名, 中] = 用 ? 用事の字(x) : [札の名(x), ''];
    const u = x.種 === '作業' && x.ラベル ? 作業の単位(x.ラベル) : null, 工 = u && 工程(u).find(s => !s.済);
    return `<div class="rw rn"><time class="tm">いま</time><div class="nc" role="button" tabindex="0" ${札の属性(d, x)} title="${札の題(x)}"><div><span class="nc-k">${esc(用 ? '' : 予定表の字(x))}${工 ? '・' + esc(工.名前) : ''}</span><span class="nc-t">${語(名)}</span>
      <span class="nc-m"><span>${hm(x.s)}–${hm(x.e)}</span>${用 && 中 ? `<span>${esc(中)}</span>` : ''}${x.場所 ? `<span>${esc(x.場所.split('\n')[0])}</span>` : ''}${r.帰着 ? 車の字({ 帰着: r.帰着 }) : ''}</span></div>
      <div class="nc-r"><span class="nc-k">残り</span><span class="nc-n">${大きい時(x.e - now)}</span></div>${札が押せる(x) ? 他の釦('ev', `data-d="${d}" data-s="${esc(x.始)}" data-t="${esc(x.題)}"`) : ''}
      ${u ? `<div class="nc-a">${計測中() ? '' : `<button class="btn btn-small" data-act="timerStart" data-u="${esc(u.id)}">${絵('始める', 14)}計測</button>`}${工 ? `<button class="btn btn-small" data-act="nextStep" data-u="${esc(u.id)}">${絵('印', 14)}${esc(工.名前)}を完了</button>` : ''}</div>` : ''}
      <span class="nc-b"><i style="width:${率.toFixed(1)}%"></i></span></div></div>`;
  }
  if (!次) return '';
  const 出る = 次.出発 && 次.出発 > now, 時 = 出る ? 次.出発 : 次.s, 移動中 = 次.出発 && 次.出発 <= now;
  const 始 = 前端 && 前端 < now ? 前端 : new Date(時 - 4 * 3600000), 率 = Math.min(100, Math.max(0, (now - 始) / (時 - 始) * 100));
  return `<div class="rw rn"><time class="tm">いま</time><div class="nc free" ${札の属性(d, 次.x) ? `role="button" tabindex="0" ${札の属性(d, 次.x)}` : ''}><div><span class="nc-k">${移動中 ? '移動中' : '次の予定'}</span><span class="nc-t">${語(札の名(次.x))}</span>
    <span class="nc-m"><span>${hm(次.s)} から</span>${出る ? 車の字({ 出発: 次.出発 }) : ''}</span></div><div class="nc-r"><span class="nc-k">${出る ? '出発まで' : 'あと'}</span><span class="nc-n">${大きい時(時 - now)}</span></div>${札が押せる(次.x) ? 他の釦('ev', `data-d="${d}" data-s="${esc(次.x.始)}" data-t="${esc(次.x.題)}"`) : ''}<span class="nc-b"><i style="width:${率.toFixed(1)}%"></i></span></div></div>`;
}
function 日の一覧(d) {
  const now = d === 今日() ? 今() : null, 並 = 並び(d); let h = '';
  const 物 = 並.filter(r => !r.空 && !r.終);
  if (!now) h = 並.map(r => 一行(d, r)).join('');
  else {
    const 中 = 物.filter(r => r.s <= now && now < r.e).sort((a, b) => b.s - a.s)[0], 過 = 物.filter(r => r.e <= now), 後 = 並.filter(r => r.e > now && r !== 中), 次 = 後.find(r => !r.空 && !r.終 && r.s > now);
    if (過.length) h += `<div class="rw"><span></span><button class="fold ${ui.過ぎたも出す ? 'on' : ''}" data-act="togglePast" aria-expanded="${!!ui.過ぎたも出す}">終わった予定 ${過.length}件${絵('下', 14)}</button></div>${ui.過ぎたも出す ? `<div class="past">${過.map(r => 一行(d, r)).join('')}</div>` : ''}`;
    h += いまの札(d, 中, 次, now, 過.length ? 過[過.length - 1].帰着 || 過[過.length - 1].e : null);
    h += 後.filter(r => 中 || r !== 次 || 次.出発).map(r => 一行(d, r, now)).join('');
  }
  if (!物.length) h = `<div class="none">予定はありません</div>` + 並.filter(r => r.終 && !(now && r.e <= now)).map(r => 一行(d, r)).join('');
  if (d === 今日()) h += `<div class="rw"><span></span><button class="fold" data-act="view" data-v="plan">${絵('月', 16)}今日の振り返り</button></div>`;
  return `<div class="day">${h}</div>`;
}
/** その日の作業の量：割り振りがあれば「作業 6時間」、無ければ「作業できる時間」 */
function 日の量(d) {
  const v = P() && P().日[d]; if (!v) return '';
  const 作 = 今日の段取り(d).filter(x => x.種 === '作業').reduce((a, x) => a + (x.e - x.s) / 3600000, 0);
  return 作 ? `作業 ${時間(作)}` : v.使える > 0 ? `作業できる時間 ${時間(v.使える)}` : '';
}
const 月日 = d => `${日(d).getMonth() + 1}月${日(d).getDate()}日`;
function 週の帯(選) {
  const 締 = new Set(単位().filter(u => !済か(u)).flatMap(u => u.締切.filter(k => !k.済).map(k => k.日付)));
  return `<div class="wk"><button class="ib" data-act="wkPage" data-n="-1" aria-label="前の週">${絵('左', 16)}</button><div class="wk-s">${[...Array(21)].map((_, i) => { const d = 足す日(今日(), i), w = 日(d).getDay();
    const 予 = 今日の段取り(d).filter(x => x.予定表).length, 作 = 今日の段取り(d).some(x => x.種 === '作業');
    return `<button class="wk-d ${i === 選 ? 'on' : ''} ${i === 0 ? 'tod' : ''} ${w % 6 ? '' : 'we'}" data-act="dayShift" data-n="${i}" aria-label="${月日(d)} ${曜[w]}曜日${予 ? ` 予定${予}件` : ''}${締.has(d) ? ' 納期' : ''}" ${i === 選 ? 'aria-current="date"' : ''}><span class="wk-w">${曜[w]}</span><span class="wk-n">${日(d).getDate()}</span><span class="wk-m">${'<i></i>'.repeat(Math.min(2, 予))}${作 ? '<i class="w"></i>' : ''}${締.has(d) ? '<i class="d"></i>' : ''}</span></button>`; }).join('')}</div><button class="ib" data-act="wkPage" data-n="1" aria-label="次の週">${絵('右', 16)}</button></div>`;
}
/** 気づかないと困る知らせだけ、上に1行ずつ */
function 知らせの帯(p) {
  const 札 = (赤, 題, 文, 釦 = '') => `<div class="ntc ${赤 ? 'red' : ''}"><b>${題}</b><span>${文}</span>${釦}</div>`; let h = '';
  const 古 = 計算の古さ(p), 反 = 最後の反映() ? (今() - new Date(最後の反映())) / 3600000 : null;
  if (古) h += 札(古.時間 >= 24, `${古.字}前の内容です`, Mac ? '予定と割り振りが古いままです' : 'Mac で EDITFLOW を開くと更新されます', Mac ? '<button class="btn btn-small" data-act="calc">再計算</button>' : '');
  if (Mac && 反 != null && 反 > 3) h += 札(反 >= 12, `カレンダーへ ${Math.floor(反)}時間 反映できていません`, S.反映の誤り ? esc(S.反映の誤り.字) : '5分ごとに自動で再試行しています', '<button class="btn btn-small" data-act="reflect">いま反映</button>');
  if (Mac && (p.反映の注意 || []).length) h += 札(false, '反映できなかった項目があります', (p.反映の注意 || []).map(esc).join('・') + '。次の反映で再試行します');
  if (p.固定を止めた > 0) h += 札(false, `作業 ${p.固定を止めた}件の固定を見送りました`, 'カレンダーで一度に多くの作業が動いたためです。時刻を変えるときは予定の画面で動かせます');
  if (送れない帯()) h += 札(true, `${hm(new Date(S.同期.送れない始め))} から iPhone に送れていません`, esc(S.同期.状態) + '。1分ごとに再試行しています');
  return h;
}
function 今日を描く() {
  const p = P();
  if (!p) return { 頭: 頭('今日'), 中: '<div class="empty"><b>まだ計算していません</b><button class="btn btn-primary" data-act="calc">再計算</button></div>' };
  const 選 = Math.max(0, Math.min(20, ui.日ずらし || 0)), d = 足す日(今日(), 選), 明 = 足す日(d, 1);
  const 要 = 要対応().filter(x => !x.済);
  const 題2 = (明 === 足す日(今日(), 1) ? '明日　' : '') + 月日(明);
  return {
    頭: 頭(月日(d), `<span>${曜[日(d).getDay()]}曜日</span><span>${日の量(d).replace(/^作業できる時間/, '作業できる<span class="only-w">時間</span>')}</span>`, `${探す釦()}<button class="btn btn-primary only-w" data-act="more" data-m="add">${絵('足す', 16)}追加</button>`),
    中: `${週の帯(選)}${知らせの帯(p)}
      ${要.length ? `<button class="req only-n" data-act="openTodo"><b>要対応 ${要.length}件</b><span class="clip">${esc(短い名(要[0].u || { 名前: 要[0].q.一 || 要[0].q.ラベル || '' }))}${要.length > 1 ? ' ほか' : ''}</span>${絵('右', 18)}</button>` : ''}
      ${日の一覧(d)}
      ${p.日[明] ? `<div class="sh nx"><h2>${題2}</h2><span class="n head-s"><span>${曜[日(明).getDay()]}曜日</span><span>${日の量(明).replace(/^作業できる時間/, '作業できる<span class="only-w">時間</span>')}</span></span></div>${日の一覧(明)}` : ''}`
  };
}
function 計算の古さ(p) {
  const t = p && p.作成 ? new Date(p.作成) : null;
  if (!t || isNaN(t)) return null;
  const 時間 = (今() - t) / 3600000;
  if (時間 < 3) return null;
  return { 時間, 字: 時間 >= 24 ? Math.floor(時間 / 24) + '日' : Math.floor(時間) + '時間' };
}

/* ═══ 案件 ═══ */
function 案件を描く() {
  const us = 単位(), 進 = 進行中(), 作る = us.filter(u => u.種 === '回を作る'), 済 = us.filter(u => 状態(u) === '納品済'), し = (P() && P().しそチャンNET) || [];
  const 節 = (題, n, 中, 右 = '') => `<div class="sh"><h2>${題}</h2><span class="n">${n}</span>${右 ? `<span class="r">${右}</span>` : ''}</div>${中}`;
  let h = 進.length ? `<div class="pjs">${進.map(案件の行).join('')}</div>` : '<div class="empty"><b>進行中の案件はありません</b><button class="btn btn-primary" data-act="newProject">新しい案件</button></div>';
  if (作る.length) h += 節('これからの定例', 作る.length, 作る.map(u => `<div class="ls" data-act="select" data-u="${esc(u.id)}"><div class="g t1">${語(u.名前)}</div><span class="dt">${mdw(u.締切[0].日付)} 納期</span><span class="dt h">${時間((進行の締切(u.締切[0].id) || {}).残り)}</span>${他の釦('round', `data-u="${esc(u.id)}"`)}</div>`).join(''));
  if (し.length) h += 節('しそチャンNET', し.length, し.map(k => `<div class="ls"><div class="g"><div class="t1">${語(`${k.番組} 第${k.回}回`)}</div><div class="t2">${[k.状態, k.ロケ日 ? 'ロケ ' + mdw(k.ロケ日) : '', k.見込み].filter((x, i, a) => x && a.indexOf(x) === i).map(x => `<span class="${/間に合わない/.test(x) ? 'alert' : ''}">${esc(x.replace(/（.*$/, '').replace(/^0?(\d+)\/0?(\d+) までに/, '$1/$2までに'))}</span>`).join('・')}</div></div><span class="dt">${mdw(k.締切)} 納期</span>${他の釦('shiso', `data-id="${esc(k.id)}" data-n="${esc(`${k.番組} 第${k.回}回`)}"`)}</div>`).join(''));
  if (済.length) h += 節('納品済', 済.length, ui.済も出す ? 済.map(u => `<div class="ls" data-act="select" data-u="${esc(u.id)}" data-ctx="card"><div class="g t1 quiet">${語(u.名前)}</div><span class="dt">${u.締切.length && u.締切[u.締切.length - 1].日付 ? mdw(u.締切[u.締切.length - 1].日付) : ''}</span>${他の釦('done', `data-u="${esc(u.id)}"`)}</div>`).join('') : '', `<button class="link q" data-act="toggleDone">${ui.済も出す ? '隠す' : '表示'}</button>`);
  return { 頭: 頭('案件', `<span>進行中 ${進.length}件</span>`, `${探す釦()}<button class="btn btn-primary only-w" data-act="newProject">${絵('足す', 16)}新しい案件</button>`), 中: h };
}
/** 残りの時間：工程があればその合計、無ければエンジンの数 */
const 残り時間 = u => 工程(u).length ? 残り(u) : u.締切.filter(k => !k.済).reduce((a, k) => a + ((進行の締切(k.id) || {}).残り || 0), 0) || u.元.残り編集時間;
const 進み = u => { const 工 = 工程(u); return 工.length ? `<div class="sg" role="img" aria-label="${工.length}工程のうち${工.filter(s => s.済).length}完了">${工.map(s => `<i class="${s.済 ? 'y' : ''}"></i>`).join('')}</div>` : ''; };
function 案件の行(u) {
  const k = 近い締切(u), n = k && k.日付 ? 日差(今日(), k.日付) : null, 次 = 工程(u).find(s => !s.済);
  const 赤 = ((P() || {}).問題 || []).some(q => !片付いたか(q) && u.締切.some(x => x.id === q.id));
  return `<div class="pj ${ui.sel === u.id ? 'sel' : ''}" data-act="select" data-u="${esc(u.id)}" data-ctx="card" role="button" tabindex="0">
    <div class="pj-b"><div class="pj-t">${語(u.名前)}</div><div class="pj-s"><span>${esc(状態(u) || '状態なし')}</span>${次 ? `<span>次は${esc(次.名前)}</span>` : ''}<span class="only-n">${工程(u).length ? '' : `残り ${時間(残り時間(u))}`}</span></div></div>
    <div class="pj-g ${工程(u).length ? '' : 'only-w'}">${進み(u)}<span>残り ${時間(残り時間(u))}</span></div>
    <div class="pj-d"><b class="${赤 ? 'alert' : ''}">${k && k.日付 ? md(k.日付) : '—'}</b><span>${n == null ? '納期なし' : n < 0 ? `${-n}日超過` : n === 0 ? '今日' : `あと${n}日`}</span></div>
    <button class="ib s pri-toggle ${u.元.最優先 ? 'on' : ''}" data-act="${u.元.最優先 ? 'unpriority' : 'priority'}" data-u="${esc(u.id)}" aria-pressed="${!!u.元.最優先}" title="${u.元.最優先 ? '最優先を解除' : '最優先にする'}" aria-label="${u.元.最優先 ? '最優先を解除' : '最優先にする'}">${絵('星', 18)}</button>
    ${他の釦('pj', `data-u="${esc(u.id)}"`)}</div>`;
}

/* ═══ 右の詳細（選んだ案件） ═══ */
/** 納期・時間外・着手日（案件と、これからの定例の月で共通） */
function 日程の中(u) {
  const ID = `data-u="${esc(u.id)}"`;
  return u.締切.map(k => {
    const e = 進行の締切(k.id), 開 = ui.動かす[k.id], 過 = k.日付 && k.日付 < 今日(), q = 問題を探す(k.id), 段 = 許可の段(k.id);
    const 訳 = q ? 足りなさ(q) : e && !過 ? [[(e.見込み || '').replace(/（渡したか確かめる）/, '').replace(/（締切までに使えるのは (.*)）/, '（納期までに $1）'), /過ぎた/.test(e.見込み || '')]] : [];
    if (開 && !k.済) return `<div class="kv ed"><span class="k">${esc(k.種類)}</span>${締切の欄(k.id, u, k, k.日付)}</div>`;
    return `<div class="kv"><span class="k">${esc(k.種類)}</span><div class="v">${k.日付 ? mdw(k.日付) : '未定'}${k.時刻 ? ' ' + k.時刻 : ''}${k.済 ? '<small>提出済み</small>' : 過 ? `<small>${日差(k.日付, 今日())}日超過</small>` : 訳.map(([t, 赤]) => `<small class="${赤 ? 'alert' : ''}">${点で折る(t)}</small>`).join('')}</div>
      ${k.済 ? `<button class="link" data-act="undeliver" ${ID} data-k="${esc(k.種類)}">未提出に戻す</button>` : 他の釦('dl', `${ID} data-id="${esc(k.id)}" data-k="${esc(k.種類)}"`)}</div>${k.済 || 過 || 状態(u) === '納品済' ? '' : `<div class="kv ot"><span class="k">時間外</span><div class="seg" role="group" aria-label="${esc(k.種類)}までの時間外の作業">${[['', '許可しない', 'ふだんの作業時間だけに割り振る'], ['時間外', '時間外だけ', '足りない分を、作業終了のあとにも割り振る'], ['深夜', '深夜まで', 'それでも足りない分を、納期の前夜の深夜にも割り振る']].map(([v, t, 説]) => `<button class="${段 === v ? 'on' : ''}" aria-pressed="${段 === v}" title="${説}" data-act="otSet" data-id="${esc(k.id)}" data-k="${v}">${t}</button>`).join('')}</div></div>`}`; }).join('')
    + `<div class="kv"><span class="k">着手日</span>${欄('date', u.元.着手できる日, `data-chg="startDate" ${ID} title="この日より前には割り振らない" aria-label="着手日"`, '指定なし')}${u.元.着手できる日 ? `<button class="link q" data-act="clearStart" ${ID}>外す</button>` : ''}</div>`;
}
function 詳細を描く() {
  const u = ui.sel && 単位を探す(ui.sel);
  const 戻 = ui.view === 'projects' ? '案件' : ui.view === 'today' ? (狭い() && !ui.要から ? '今日' : '要対応') : '閉じる';
  if (!u) return `<div class="d-top only-n">${戻る釦(戻)}</div><div class="none">案件を選ぶと詳細が表示されます</div>`;
  const ID = `data-u="${esc(u.id)}"`, 上 = `<div class="d-top ${ui.view === 'projects' ? 'only-n' : ''}">${戻る釦(戻)}</div>`;
  const 題 = `<div class="d-title">${語(u.名前)}</div>`;
  if (u.種 === '回を作る') return `${上}${題}<div class="d-sub">定例・残り ${時間(残り時間(u))}</div><button class="btn btn-primary btn-wide" style="margin-top:18px" data-act="makeRound" ${ID}>この月の回を作る</button>
    <section class="d-sec"><div class="sh"><h2>日程</h2></div>${日程の中(u)}</section>
    <div class="d-del"><button data-act="delOpen" ${ID}>${絵('消す', 18)}削除</button></div>`;
  const m = 計測中(), 計 = m && m.案件 === u.id, 工 = 工程(u), 種 = u.締切.map(k => k.種類), 番 = 計る工程の番号(u);
  const 節 = (題, 中, 右 = '') => `<section class="d-sec"><div class="sh"><h2>${題}</h2>${右 ? `<span class="r">${右}</span>` : ''}</div>${中}</section>`;
  let h = `${上}${題}<div class="d-sub">${[u.種 === '回' ? '定例' : '', u.元.撮影日 ? `撮影 ${mdw(u.元.撮影日)}` : '', 済か(u) ? '納品済' : `残り ${時間(残り時間(u))}`].filter(Boolean).join('・')}</div>
    <div class="d-act"><button data-act="${計 ? 'timerStop' : 'timerStart'}" ${ID} class="${計 ? 'on' : ''}" ${m && !計 ? 'disabled' : ''} title="${計 ? '終了して実績に記録' : m ? '別の案件を計測中' : 番 >= 0 ? `「${esc(工[番].名前)}」の実績に記録` : '今日の実績に記録'}">${絵(計 ? '止める' : '始める')}${計 ? '終了' : '計測'}</button>
      <button data-act="tomorrow" ${ID} ${済か(u) ? 'disabled' : ''} title="明日から始める（⌘]）">${絵('明日')}明日に回す</button>
      <button data-act="${u.元.最優先 ? 'unpriority' : 'priority'}" ${ID} ${済か(u) && !u.元.最優先 ? 'disabled' : ''} class="${u.元.最優先 ? 'on' : ''}" aria-pressed="${!!u.元.最優先}" title="締切の順より先に割り振る（⇧⌘P）">${絵('星')}最優先</button>
      <button data-act="settings" ${ID} title="案件の設定（⌘E）">${絵('鉛筆')}編集</button></div>`;
  const 待 = u.元.確認待ち;
  h += 節('状態', `<div class="seg" role="group" aria-label="状態">${状態の名.map(s => `<button class="${状態(u) === s ? 'on' : ''}" aria-pressed="${状態(u) === s}" data-act="status" ${ID} data-s="${s}">${s}</button>`).join('')}</div>
    ${待 && ['確認待ち', '直し'].includes(u.元.状態) ? `<div class="kv w"><div class="v">${待.版 === 'ほぼ完成' ? 'ほぼ完成の版' : 'とりあえずの版'}を提出<small>${mdw(待.送った日)}・戻りのあと ${時間(待.追加見込み)}</small></div><button class="link" data-act="wtEdit" ${ID}>変更</button></div>` : ''}`);
  h += 節('日程', 日程の中(u));
  h += 節('工程', (工.map((s, i) => `<div class="step-row ${s.済 ? 'is-done' : ''} ${ui.開いた工程 === u.id + i ? 'open' : ''}" draggable="${!iPhone}" data-drag="${i}" ${ID} data-ctx="step" data-i="${i}">
      <div class="step-main"><button class="step-done-check ${s.済 ? 'on' : ''}" data-act="toggleStep" ${ID} data-i="${i}" aria-label="${esc(s.名前)}を${s.済 ? '未完了に戻す' : '完了にする'}"></button>
      <button class="step-names" data-act="stepOpen" ${ID} data-i="${i}" aria-expanded="${ui.開いた工程 === u.id + i}"><span class="step-jp">${語(s.名前)}</span></button><span class="step-h">${s.実績 ? `${h字(s.実績)} / ` : ''}${h字(s.見込み)}</span><button class="step-x" data-act="stepOpen" ${ID} data-i="${i}" tabindex="-1" aria-hidden="true">${絵('下', 14)}</button></div>
      <div class="step-ctl"><span class="sc"><span>見込み</span><span class="stepper"><button data-act="est" ${ID} data-i="${i}" data-d="-0.5" ${s.見込み > 0 ? '' : 'disabled'} aria-label="見込みを減らす">−</button><span class="v">${h字(s.見込み)}</span><button data-act="est" ${ID} data-i="${i}" data-d="0.5" aria-label="見込みを増やす">＋</button></span></span>
      <span class="sc b"><span>実績</span><span class="stepper"><button data-act="act" ${ID} data-i="${i}" data-d="-0.5" ${s.実績 > 0 ? '' : 'disabled'} aria-label="実績を減らす">−</button><span class="v">${s.実績 ? h字(s.実績) : '—'}</span><button data-act="act" ${ID} data-i="${i}" data-d="0.5" aria-label="実績を増やす">＋</button></span></span>
      ${種.length > 1 ? `<button class="link" data-act="stepDl" ${ID} data-i="${i}" title="どの締切までに済ませるか">${esc(s.締切 || 種[0])}まで</button>` : ''}
      <span class="step-mv"><button class="icon-btn" data-act="stepUp" ${ID} data-i="${i}" ${i ? '' : 'disabled'} aria-label="上へ">${絵('上', 16)}</button><button class="icon-btn" data-act="stepDown" ${ID} data-i="${i}" ${i < 工.length - 1 ? '' : 'disabled'} aria-label="下へ">${絵('下', 16)}</button><button class="icon-btn" data-act="stepDel" ${ID} data-i="${i}" aria-label="この工程を削除">${絵('消す', 16)}</button></span></div></div>`).join('')
      || `<div class="none">工程なし（${残りの説明(u)}）</div>`)
    + (工.length ? `<div class="total-row"><span>残り ${h字(残り(u))} / 合計 ${h字(合計(u))}</span>${実績(u) ? `<span>実績 ${h字(実績(u))}</span>` : ''}</div>` : ''), `<button class="link" data-act="more" data-m="step" ${ID}>${絵('足す', 14)}追加</button>`);
  const vs = 版(u);
  h += 節('版と指摘', vs.map((v, vi) => { const 指 = v.指摘 || [];
    return `<div class="ver"><div class="ver-head"><b>${esc(v.名前)}</b><span class="quiet">${mdw(v.日付)}</span><span class="sp"></span><button class="link ${v.承認 ? '' : 'q'}" data-act="verOk" ${ID} data-v="${vi}" aria-pressed="${!!v.承認}">${v.承認 ? `${絵('印', 14)}承認済み` : '承認にする'}</button><button class="icon-btn" data-act="verDel" ${ID} data-v="${vi}" aria-label="この版を削除">${絵('消す', 16)}</button></div>
      ${指.map((n, ni) => `<div class="note ${n.済 ? 'is-done' : ''}"><button class="step-done-check ${n.済 ? 'on' : ''}" data-act="noteToggle" ${ID} data-v="${vi}" data-n="${ni}" aria-label="対応済みにする"></button><span class="txt">${esc(n.内容)}</span></div>`).join('')}
      <input class="in wide" placeholder="指摘を追加" enterkeyhint="done" data-chg="note" ${ID} data-v="${vi}"></div>`; }).join('') || '<div class="none">まだありません</div>',
    `<button class="link" data-act="addVer" ${ID}>${絵('足す', 14)}${!vs.length || vs[vs.length - 1].名前.startsWith('直し') ? '確認用' : '直し'}</button>`);
  const 輪 = u.元.リンク || [];
  h += 節('リンク', `${u.元.フォルダ ? `<div class="kv w"><div class="v clip" title="${esc(u.元.フォルダ)}">案件フォルダ<small class="clip">${esc(u.元.フォルダ)}</small></div>${Mac ? `<button class="link" data-act="openFolder" ${ID}>開く</button>` : ''}</div>` : ''}
    ${輪.map((l, i) => `<div class="kv w"><div class="v clip" title="${esc(l.url)}">${esc(l.名前)}<small class="clip">${esc(l.url)}</small></div><span class="kv-r"><button class="link" data-act="openLink" ${ID} data-i="${i}">開く</button><button class="icon-btn" data-act="delLink" ${ID} data-i="${i}" aria-label="リンクを外す">${絵('消す', 16)}</button></span></div>`).join('')}
    ${Mac && u.種 === '案件' ? `<button class="link q" style="margin-top:8px" data-act="setFolder" ${ID}>${u.元.フォルダ ? 'フォルダを変更' : 'フォルダを設定'}</button>` : !u.元.フォルダ && !輪.length ? '<div class="none">まだありません</div>' : ''}`, `<button class="link" data-act="addLink" ${ID}>${絵('足す', 14)}追加</button>`);
  return h + `<div class="d-del"><button data-act="delOpen" ${ID}>${絵('消す', 18)}この案件を削除</button></div>`;
}

/* ═══ 予定（週＝時間の升目・月・見通し）═══ */
function 予定を描く() {
  const 形 = ui.暦の形 || '週', 選 = Math.max(0, Math.min(20, ui.日ずらし || 0)), 日の形 = 狭い() && 形 === '週';
  const 切 = `<div class="seg" role="group" aria-label="表示">${['週', '月', '見通し'].map(k => `<button class="${形 === k ? 'on' : ''}" aria-pressed="${形 === k}" data-act="calMode" data-k="${k}">${k === '週' && 狭い() ? '日' : k}</button>`).join('')}</div>`;
  const 足 = `<button class="btn btn-primary only-w" data-act="tlNew" data-d="${足す日(今日(), 選)}">${絵('足す', 16)}予定</button>`;
  const 送 = (前, 後, 今名, 今動) => `<span class="mvs"><button class="ib" ${前} aria-label="前へ">${絵('左', 18)}</button><button class="btn btn-secondary btn-small" ${今動}>${今名}</button><button class="ib" ${後} aria-label="次へ">${絵('右', 18)}</button></span>`;
  if (形 === '月') { if (!ui.calMonth) { const t = 今(); ui.calMonth = { y: t.getFullYear(), m: t.getMonth() }; }
    const { y, m } = ui.calMonth; return { 幅広: true, 頭: 頭(`${m + 1}月`, `<span>${y}年</span>`, 探す釦() + 足), 中: `<div class="bar">${切}${送('data-act="prevMonth"', 'data-act="nextMonth"', '今月', 'data-act="thisMonth"')}</div>${月の升目(y, m)}` }; }
  if (形 === '見通し') return { 幅広: true, 頭: 頭('見通し', '', 探す釦() + 足), 中: `<div class="bar">${切}</div><div class="sh"><h2>案件ごと</h2></div>${案件の棒()}<div class="sh"><h2>日ごと</h2><span class="n">3週間</span></div>${空き時間の棒()}` };
  if (日の形) { const d = 足す日(今日(), 選); return { 幅広: true, 頭: 頭(月日(d), `<span>${曜[日(d).getDay()]}曜日</span><span>${日の量(d).replace(/^作業できる時間/, '作業できる<span class="only-w">時間</span>')}</span>`), 中: `${週の帯(選)}<div class="bar">${切}</div>${時の升目([d])}` }; }
  const 頭日 = Math.floor(選 / 7) * 7, 日々 = [...Array(7)].map((_, i) => 足す日(今日(), 頭日 + i));
  return { 幅広: true, 頭: 頭(`${月日(日々[0])} – ${日(日々[0]).getMonth() === 日(日々[6]).getMonth() ? 日(日々[6]).getDate() + '日' : 月日(日々[6])}`, '', 探す釦() + 足),
    中: `<div class="bar">${切}${送(`data-act="dayShift" data-n="${Math.max(0, 頭日 - 7)}" ${頭日 ? '' : 'disabled'}`, `data-act="dayShift" data-n="${頭日 + 7}" ${頭日 < 14 ? '' : 'disabled'}`, '今週', 'data-act="dayShift" data-n="0"')}</div>${時の升目(日々)}` };
}
function 時の升目(日々) {
  const 一 = 狭い() ? 54 : 46, 物 = 日々.map(今日の段取り), 時 = (t, d) => (t - 日(d)) / 3600000;
  const 始 = Math.floor(Math.min(8, ...物.flatMap((xs, i) => xs.map(x => 時(x.s, 日々[i]))))), 終 = Math.ceil(Math.max(23, ...物.flatMap((xs, i) => xs.map(x => 時(x.e, 日々[i])))));
  const 締 = {}; 単位().filter(u => !済か(u)).forEach(u => u.締切.forEach(k => { if (k.日付 && !k.済) (締[k.日付] = 締[k.日付] || []).push({ u, k }); }));
  const 高 = (終 - 始) * 一;
  const 上 = 日々.map(d => `<div class="gd ${d === 今日() ? 'tod' : ''}"><button data-act="gotoDay" data-d="${d}"><span class="w">${曜[日(d).getDay()]}</span><span class="n">${日(d).getDate()}<small>${日の量(d).replace('作業できる時間 ', '作業できる ')}</small></span></button>${(締[d] || []).map(x => `<button class="dl ${x.k.日付 <= 今日() ? 'late' : ''}" data-act="select" data-u="${esc(x.u.id)}" data-ctx="card" title="${esc(x.u.名前)} ${esc(x.k.種類)}">${esc(短い名(x.u))}</button>`).join('')}</div>`).join('');
  const 時刻列 = `<div class="gt" style="height:${高}px">${[...Array(終 - 始)].map((_, i) => i ? `<span style="top:${i * 一}px">${始 + i}:00</span>` : '').join('')}</div>`;
  return `<div class="gr gr-h" style="--日数:${日々.length}"><div></div>${上}</div><div class="gr" style="--日数:${日々.length};--一:${一}px">${時刻列}${日々.map((d, i) => 日の列(d, 物[i], 始, 終, 一)).join('')}</div>`;
}
function 日の列(d, xs, 始, 終, 一) {
  const 時 = t => (t - 日(d)) / 3600000, y = h => (h - 始) * 一;
  const 並 = xs.filter(x => x.種 !== '区切り').sort((a, b) => a.s - b.s || b.e - a.e);
  // 重なる札だけを横に分ける（重ならない札は幅いっぱい）
  const 位 = new Map(); let 群 = [], 群終 = 0;
  const 閉じる = () => { const 列 = []; for (const x of 群) { let i = 列.findIndex(e => e <= x.s); if (i < 0) i = 列.push(0) - 1; 列[i] = x.e; 位.set(x, { i }); } for (const x of 群) 位.get(x).n = 列.length; 群 = []; };
  for (const x of 並) { if (群.length && x.s >= 群終) 閉じる(); 群.push(x); 群終 = Math.max(群.length === 1 ? 0 : 群終, +x.e); } 閉じる();
  const h = 並.map(x => { const k = 区分(x), { i, n } = 位.get(x), top = y(時(x.s)), 実 = (時(x.e) - 時(x.s)) * 一 - 2, 細い = k === '移動' || 実 < 10, ht = Math.max(細い ? 3 : 17, 実), 低 = !細い && ht < 36;
    const 名 = 札の名(x), 所 = ht > 74 && x.場所, 行 = Math.max(1, Math.floor((ht - 22 - (所 ? 15 : 0)) / (狭い() ? 17.6 : 16.2))), 字 = 細い ? '' : `<div class="t">${hm(x.s)}${低 ? '' : `<span class="to">–${hm(x.e)}</span>`}</div><div class="n ${行 > 1 ? '' : 'one'}" style="--行:${行}">${行 > 1 ? 語(名).replace(/<span class="jw">(?=[「『（])/g, '<span class="jw kk">') : esc(名)}</div>${所 ? `<div class="m">${esc(x.場所.split('\n')[0])}</div>` : ''}`;
    return `<div class="tl-item k-${k} ${札が押せる(x) ? 'editable' : ''} ${x.空き != null || x.入れない鍵 ? '' : 'mv'} ${細い ? 'thin' : 低 ? 'low' : ''}" style="top:${top + 1}px;height:${ht}px;left:calc(${i / n * 100}% + 3px);width:calc(${100 / n}% - 6px)" ${札の属性(d, x)} title="${札の題(x)}">${字}</div>`; }).join('');
  const now = 今(), 終印 = xs.find(x => x.種 === '区切り');
  return `<div class="tl-body ${d === 今日() ? 'tod' : ''}" data-hour="${一}" data-d="${d}" style="height:${(終 - 始) * 一}px">${終印 ? `<div class="tl-end" style="top:${y(時(終印.s))}px" title="${hm(終印.s)} 作業終了"></div>` : ''}${h}${d === 今日() && 時(now) >= 始 && 時(now) <= 終 ? `<div class="tl-now" style="top:${y(時(now))}px"></div>` : ''}</div>`;
}
function 月の升目(y, m) {
  const 初 = new Date(y, m, 1), 始 = new Date(y, m, 1 - 初.getDay()), 週数 = Math.ceil((初.getDay() + new Date(y, m + 1, 0).getDate()) / 7), p = P(), t = 今日();
  const us = 単位().filter(u => !済か(u) || u.種 === '回を作る'), 締 = {}, 作 = {};
  us.forEach(u => { u.締切.forEach(k => { if (k.日付 && !k.済) (締[k.日付] = 締[k.日付] || []).push({ u, k }); }); 割当の日々(u).forEach(x => (作[x.日] = 作[x.日] || []).push({ u, h: x.時間 })); });
  const 撮 = {}; ((p && p.撮影) || []).forEach(x => { if (!(p.日 || {})[x.日付]) (撮[x.日付] = 撮[x.日付] || []).push(x); });
  // iPhone：升目には印だけを出し、選んだ日の予定を下に出す
  if (狭い()) {
    if (!ui.月の日 || ui.月の日.slice(0, 7) !== ds(初).slice(0, 7)) ui.月の日 = t.slice(0, 7) === ds(初).slice(0, 7) ? t : ds(初);
    const s = ui.月の日, 升 = [...Array(週数 * 7)].map((_, i) => { const dd = new Date(始); dd.setDate(始.getDate() + i); const d = ds(dd), 予 = 今日の段取り(d).filter(x => x.予定表).length + (撮[d] || []).length;
      return `<div class="cal-day ${dd.getMonth() !== m ? 'oth' : ''} ${d === t ? 'tod' : ''} ${d === s ? 'sel' : ''} ${dd.getDay() % 6 ? '' : 'we'}"><div class="cal-day-num"><button data-act="calDay" data-d="${d}" aria-label="${月日(d)}${予 ? ` 予定${予}件` : ''}${締[d] ? ' 納期' : ''}" aria-pressed="${d === s}">${dd.getDate()}</button></div><div class="cal-ms">${'<i></i>'.repeat(Math.min(2, 予))}${作[d] ? '<i class="w"></i>' : ''}${締[d] ? '<i class="d"></i>' : ''}</div></div>`; }).join('');
    const 納 = (締[s] || []).map(x => `<div class="ls" data-act="select" data-u="${esc(x.u.id)}"><div class="g t1">${語(x.u.名前)}</div><span class="dt ${s <= t ? 'alert' : ''}">${esc(x.k.種類)}${x.k.時刻 ? ' ' + x.k.時刻 : ''}</span>${絵('右', 16, 'quiet')}</div>`).join('');
    const 先撮 = (撮[s] || []).map(x => `<div class="ls" data-act="view" data-v="shoot"><div class="g t1">${語(x.題)}</div><span class="dt">${x.始 ? `${x.始.replace(/^0/, '')}–${x.終.replace(/^0/, '')}` : '終日'}</span></div>`).join('');
    return `<div class="cal-w">${曜.map(w => `<span>${w}</span>`).join('')}</div><div class="cal-g">${升}</div><div class="sh"><h2>${月日(s)}</h2><span class="n">${曜[日(s).getDay()]}曜日　${s >= t ? 日の量(s) : ''}</span></div>${納}${先撮}${p && p.日[s] && s >= t ? 日の一覧(s) : 納 || 先撮 ? '' : '<div class="none">予定はありません</div>'}`;
  }
  const 升 = [...Array(週数 * 7)].map((_, i) => { const dd = new Date(始); dd.setDate(始.getDate() + i); const d = ds(dd), v = p && p.日[d], 中 = 日差(t, d) >= 0 && 日差(t, d) <= 20;
    const L = [...(締[d] || []).map(x => `<button class="cal-l dl ${d <= t ? 'late' : ''}" data-act="select" data-u="${esc(x.u.id)}" data-ctx="card" title="${esc(x.u.名前)} ${esc(x.k.種類)}">${esc(短い名(x.u))} ${esc(x.k.種類)}</button>`),
      ...(作[d] || []).map(x => `<button class="cal-l w" data-act="gotoDay" data-d="${d}" title="${esc(x.u.名前)} 編集 ${時間(x.h)}">${esc(短い名(x.u))} ${時間(x.h)}</button>`),
      ...今日の段取り(d).filter(x => x.予定表).map(x => `<button class="cal-l" ${札の属性(d, x)} title="${hm(x.s)} ${esc(x.元題)}${x.場所 ? '\n' + esc(x.場所) : ''}">${hm(x.s)} ${esc(x.元題)}</button>`),
      ...(撮[d] || []).map(x => `<button class="cal-l" data-act="view" data-v="shoot" title="${esc(x.題)}">${x.始 ? x.始.replace(/^0/, '') + ' ' : ''}${esc(x.題)}</button>`)];
    const 限 = Math.max(3, Math.floor((Math.max(104, (innerHeight - 214) / 週数) - 40) / 20));
    return `<div class="cal-day ${dd.getMonth() !== m ? 'oth' : ''} ${d === t ? 'tod' : ''} ${dd.getDay() % 6 ? '' : 'we'}"><div class="cal-day-num"><button ${中 ? `data-act="gotoDay" data-d="${d}"` : 'disabled style="opacity:1"'} aria-label="${月日(d)}">${dd.getDate()}</button>${v && v.使える > 0 && d >= t && !作[d] ? `<span class="free">空き ${h字(v.使える)}</span>` : ''}</div>${L.slice(0, L.length > 限 ? 限 - 1 : 限).join('')}${L.length > 限 ? `<button class="cal-l more" ${中 ? `data-act="gotoDay" data-d="${d}"` : ''} title="ほか${L.length - 限 + 1}件">ほか${L.length - 限 + 1}件</button>` : ''}</div>`; }).join('');
  return `<div class="cal-w">${曜.map(w => `<span>${w}</span>`).join('')}</div><div class="cal-g" style="--週:${週数}">${升}</div>`;
}
/** 案件ごとの棒：今日から納期まで。塗り＝割り振った日、縦線＝納期 */
function 案件の棒() {
  const p = P(); if (!p) return '';
  const 始 = 今日(), us = 進行中().concat(単位().filter(u => u.種 === '回を作る')).filter(u => u.締切.some(k => !k.済 && k.日付 >= 始));
  const 末 = us.flatMap(u => u.締切.map(k => k.日付)).concat([足す日(始, 20)]).filter(d => d <= 足す日(始, 62)).sort().pop(), 数 = 日差(始, 末) + 1, x = d => 日差(始, d) / 数 * 100;
  const 問 = new Set((p.問題 || []).filter(q => !片付いたか(q)).map(q => q.id));
  const rows = us.map(u => { const a = 割当の日々(u).filter(a => a.日 >= 始), ks = u.締切.filter(k => !k.済 && k.日付 >= 始 && k.日付 <= 末), 赤 = u.締切.some(k => 問.has(k.id));
    const 端 = a.length ? x(足す日(a[a.length - 1].日, 1)) : 0, 量 = a.reduce((s, y) => s + y.時間, 0), 札 = 赤 && ks.length ? Math.max(端, x(足す日(ks[0].日付, 1))) : 端;
    // 右に字の入る幅が無いときは左に出す。左に棒があれば、棒の始まりより左
    const 限 = 狭い() ? 72 : 84, 左 = 札 > 限, 元 = a.length && 端 > 限 ? x(a[0].日) : 札;
    return `<div class="g-row"><button class="g-name" data-act="select" data-u="${esc(u.id)}" data-ctx="card">${語(u.名前)}</button><div class="g-track">${a.map(y => `<div class="g-bar" style="left:${x(y.日)}%;width:calc(${100 / 数}% - 1px)" title="${mdw(y.日)} ${時間(y.時間)}"></div>`).join('')}
      ${赤 || 量 ? `<div class="g-lab ${赤 ? 'alert' : ''}" style="${左 ? `right:calc(${100 - 元}% + 8px)` : `left:calc(${札}% + 8px)`}">${赤 ? '時間不足' : 時間(量)}</div>` : ''}${ks.length ? '' : `<div class="g-lab" style="right:0">${md(近い締切(u).日付)} 納期</div>`}${ks.map(k => `<div class="g-dl" style="left:calc(${x(足す日(k.日付, 1))}% - 2px)" title="${esc(k.種類)} ${mdw(k.日付)}"></div>`).join('')}</div></div>`; }).join('');
  const 目 = []; for (let i = 0; i < 数; i += 狭い() ? 14 : 7) 目.push(足す日(始, i));
  return rows ? `<div class="g-row g-axis-row"><div></div><div class="g-axis">${目.map(d => `<span style="left:${x(d)}%">${md(d)}</span>`).join('')}</div></div>${rows}` : '<div class="none">これからの納期はありません</div>';
}
function 空き時間の棒() {
  const p = P(); if (!p) return '';
  const days = Object.entries(p.日).filter(([d]) => d >= p.今日).slice(0, 21), 長 = a => (時刻(a.終) - 時刻(a.始)) / 3600000;
  const 最大 = Math.max(1, ...days.map(([, v]) => Math.max(v.使える || 0, (v.割当 || []).reduce((s, a) => s + 長(a), 0))));
  return days.map(([d, v]) => {
    let x = 0, segs = '', 計 = 0;
    for (const a of [...(v.割当 || [])].sort((a, b) => ['外', '深夜'].indexOf(a.種類) - ['外', '深夜'].indexOf(b.種類))) { const w = 長(a) / 最大 * 100; 計 += 長(a);
      segs += `<div class="wk-seg ${a.種類}" style="left:${x}%;width:${w}%" title="${esc(a.名前)} ${時間(長(a))}"></div>`; x += w; }
    const w = 日(d).getDay();
    return `<button class="wk-row ${w % 6 ? '' : 'we'} ${d === 今日() ? 'tod' : ''}" data-act="gotoDay" data-d="${d}"><span class="wk-date">${mdw(d)}</span><span class="wk-track"><span class="wk-free" style="width:${(v.使える || 0) / 最大 * 100}%"></span>${segs}</span><span class="wk-sum">${計 ? `作業 ${時間(計)} / ` : '作業できる '}${時間(v.使える)}</span></button>`; }).join('');
}

/* ═══ 振り返り ═══ */
function その日の案件(d) {
  const v = P() && P().日[d], 量 = {}; if (!v) return [];
  for (const a of v.割当 || []) 量[a.名前] = (量[a.名前] || 0) + (時刻(a.終) - 時刻(a.始)) / 3600000;
  return Object.entries(量).map(([n, h]) => ({ u: 作業の単位(n), h }));
}
function 夜を描く() {
  const xs = その日の案件(今日()).filter(x => x.u), 日々 = (設定().日々の実績 || {})[今日()] || {};
  // 割り振りが無くても、今日の実績がある案件は出す
  for (const n of Object.keys(日々)) { const u = 単位().find(u => u.名前 === n); if (u && !xs.some(x => x.u.id === u.id)) xs.push({ u, h: 0 }); }
  const 予 = xs.reduce((a, x) => a + x.h, 0), 実 = Object.values(日々).reduce((a, v) => a + (Number(v) || 0), 0), 明 = その日の案件(足す日(今日(), 1)).reduce((a, x) => a + x.h, 0);
  const fcp = Math.round((((S.f['FCPの時間.json'] || {}).日 || {})[今日()] || 0) / 360) / 10;
  let h = `<div class="sums"><div><span>予定</span><b>${時間(予)}</b></div><div><span>実績</span><b>${時間(実)}</b></div><div><span>差</span><b>${実 > 予 ? '+' : ''}${時間(実 - 予)}</b></div><div><span>明日の作業</span><b>${時間(明)}</b></div></div>`;
  if (Mac) h += `<div class="ls fcp"><div class="g"><div class="t1">Final Cut Pro の使用時間</div></div><span class="num">${時間(fcp)}</span>${fcp && xs.length ? `<select class="in" id="fcp-to" aria-label="記録する案件">${xs.map(x => `<option value="${esc(x.u.id)}">${esc(短い名(x.u))}</option>`).join('')}</select><button class="btn btn-secondary btn-small" data-act="fcpToActual" data-h="${fcp}">実績に記録</button>` : ''}</div>`;
  if (!xs.length) h += '<div class="empty"><b>今日の編集作業はありません</b>計測した時間はここにまとまります</div>';
  for (const { u, h: 割 } of xs) h += `<div class="sh rv"><h2>${語(u.名前)}</h2><span class="n">予定 ${時間(割)}・実績 ${時間(日々[u.名前] || 0)}</span><span class="r"><button class="link" data-act="tomorrow" data-u="${esc(u.id)}">明日に回す</button></span></div>
    ${工程(u).map((s, i) => `<div class="step-row simple ${s.済 ? 'is-done' : ''}"><button class="step-done-check ${s.済 ? 'on' : ''}" data-act="toggleStep" data-u="${esc(u.id)}" data-i="${i}" aria-label="${esc(s.名前)}を完了にする"></button><div class="step-names"><span class="step-jp">${語(s.名前)}</span></div><span class="step-h">見込み ${h字(s.見込み)}</span>
      <span class="stepper"><button data-act="act" data-u="${esc(u.id)}" data-i="${i}" data-d="-0.5" ${s.実績 > 0 ? '' : 'disabled'} aria-label="実績を減らす">−</button><span class="v">${s.実績 ? h字(s.実績) : '0時間'}</span><button data-act="act" data-u="${esc(u.id)}" data-i="${i}" data-d="0.5" aria-label="実績を増やす">＋</button></span></div>`).join('') || '<div class="none">工程なし</div>'}`;
  return { 頭: 頭('振り返り', `<span>${月日(今日())}</span>`, 探す釦()), 中: h };
}

/* ═══ 撮影 ═══ */
function 取材日(x) { const m = String(x.計画.取材日 || '').match(/\d{4}-\d{2}-\d{2}/); return m ? m[0] : null; }
function 撮影を描く() {
  const t = 今日();
  // 納品済の回（編集案件.json の 案件・定例の回）の取材計画は出さない
  const 納品済の名 = [];
  for (const a of (A() || {}).案件 || []) if (a.状態 === '納品済') 納品済の名.push(a.名前);
  for (const t_ of (A() || {}).定例 || []) for (const r of t_.回 || []) if (r.状態 === '納品済' && r.取材先) 納品済の名.push(r.取材先);
  const 生きている = S.撮影.filter(x => !納品済の名.some(n => x.相対.normalize('NFC').includes(n.normalize('NFC'))));
  const 先 = 生きている.filter(x => 取材日(x) && 取材日(x) >= t).sort((a, b) => 取材日(a) < 取材日(b) ? -1 : 1), 未 = 生きている.filter(x => !取材日(x)), 計 = 先.concat(未);
  if (!計.some(x => x.フォルダ === ui.shootSel)) ui.shootSel = (計[0] || {}).フォルダ;
  const 名 = x => x.相対.replace(/^.*?\/([^/]+)\/回\//, '$1 ').replace(/進行中_|済_/g, '').replace(/^.*\//, ''), カ撮 = ((P() || {}).撮影 || []);
  let h = カ撮.map(x => `<div class="ls sht" ${x.日付 <= 足す日(t, 20) ? `data-act="shootDay" data-d="${x.日付}"` : ''}><time class="sd"><b>${日(x.日付).getMonth() + 1}/${日(x.日付).getDate()}</b><span>${曜[日(x.日付).getDay()]}</span></time><div class="g"><div class="t1">${語(x.題)}</div><div class="t2">${日差(t, x.日付) ? `<span class="only-n">あと${日差(t, x.日付)}日　</span>` : ''}${x.始 ? `${x.始.replace(/^0/, '')}–${x.終.replace(/^0/, '')}` : x.題.includes('候補') ? '候補日' : '終日'}${x.案件 ? '・' + esc(x.案件) : ''}${x.場所 ? '・' + esc(String(x.場所).split('\n')[0]) : ''}</div></div>
      <span class="dt only-w">${日差(t, x.日付) ? `あと${日差(t, x.日付)}日` : '今日'}</span>${x.元の始 ? 他の釦('shoot', `data-s="${esc(x.元の始)}" data-t="${esc(x.題)}" data-d="${x.日付}"`) : ''}</div>`).join('') || '<div class="none">カレンダーに撮影の予定はありません</div>';
  h += `<div class="sh"><h2>取材計画</h2><span class="n">${計.length || ''}</span></div>${計.length ? `<div class="chips">${計.map(x => `<button class="clip ${ui.shootSel === x.フォルダ ? 'on' : ''}" data-act="shootSel" data-f="${esc(x.フォルダ)}">${取材日(x) ? md(取材日(x)) : '日程未定'}　${esc(名(x))}</button>`).join('')}</div>` : '<div class="none">これからの取材計画はありません</div>'}`;
  const x = 計.find(x => x.フォルダ === ui.shootSel), 出 = { 頭: 頭('撮影', カ撮.length ? `<span>予定 ${カ撮.length}件</span>` : '', `${探す釦()}<button class="btn btn-primary only-w" data-act="tlNew" data-c="撮影" data-d="${t}">${絵('足す', 16)}撮影</button>`) };
  if (!x) return Object.assign(出, { 中: h });
  const c = x.計画, 印 = ((メモ().撮影 || {})[x.相対] || {}), 済 = 印.消し込み || {}, 集 = c.集合 || {}, 住 = (String(集.場所 || '').match(/（([^）]+)）/) || [])[1] || 集.場所 || '', カ = c.カット || [];
  const 流 = c[Object.keys(c).find(k => k.startsWith('この日の流れ')) || ''] || [], 連 = 印.連絡先 != null ? 印.連絡先 : (c.連絡先 || '');
  const 行 = (k, v) => `<div class="kv"><span class="k">${k}</span><div class="v">${v || '—'}</div></div>`;
  h += `<div class="cs"><div>${行('取材日', `<span class="cs-big">${取材日(x) ? mdw(取材日(x)) : esc(c.取材日 || '未定')}</span>`)}${行('集合', `<span class="cs-big">${esc(集.時刻 || '未定')}</span><small>${esc(集.場所 || '')}</small>${住 ? `<button class="link" data-act="map" data-q="${esc(住)}">地図を開く</button>` : ''}`)}
      ${行('開始', esc(c.撮影開始 || ''))}${行('解散', esc(c.解散予定 || ''))}${行('先方の都合', esc(c.相手の都合 || ''))}<div class="kv"><span class="k">連絡先</span><input class="in" placeholder="名前・電話" data-chg="contact" data-f="${esc(x.相対)}" value="${esc(連)}" aria-label="連絡先"></div></div>
    <div>${行('体制', Object.entries(c.体制 || {}).map(([k, v]) => `${esc(k)}　${v ? esc(v) : '<span class="alert">未定</span>'}`).join('<br>'))}${行('機材', Object.entries(c.機材 || {}).map(([k, v]) => `${esc(k)}　<span class="${String(v).includes('★') ? 'alert' : 'quiet'}">${esc(v)}</span>`).join('<br>'))}
      ${Mac ? `<div class="kv"><span class="k">持ち物</span><div class="v"><button class="link" data-act="checklist" data-f="${esc(x.フォルダ)}" ${取材日(x) ? '' : 'disabled'} title="${取材日(x) ? 'リマインダーに「撮影 MM/DD 取材先」のリストを作る' : '取材日が未定です'}">リマインダーへ送る</button>${ui.印 && ui.印.f === x.フォルダ ? `<small>${esc(ui.印.t)}</small>` : ''}</div></div>` : ''}</div></div>`;
  if (流.length) h += `<div class="sh"><h2>当日の流れ</h2></div>${流.map(f => `<div class="ls"><span class="dt tm">${esc(f.時刻 || '')}</span><div class="g t1">${esc(f.内容 || '')}</div><span class="dt">${esc(f.章 || '')}</span></div>`).join('')}`;
  if (カ.length) h += `<div class="sh"><h2>カット</h2><span class="n">${カ.filter(k => 済[String(k.id)]).length} / ${カ.length}</span></div>${カ.map(k => { const y = 済[String(k.id)]; return `<div class="shot ${y ? 'is-done' : ''}" data-act="shot" data-f="${esc(x.相対)}" data-id="${esc(String(k.id))}" role="checkbox" aria-checked="${!!y}" tabindex="0"><span class="step-done-check ${y ? 'on' : ''}"></span><span class="id">${esc(String(k.id))}</span>
      <div><div class="what">${esc([k.場所, k.内容].filter(Boolean).join('　'))}</div><div class="sub">${k.動かせない ? '<span class="alert">当日のみ</span>・' : ''}${esc([k.章, k.秒数 ? k.秒数 + '秒' : '', k.許諾 ? '許諾 ' + k.許諾 : '', k.備考].filter(Boolean).join('・'))}</div></div></div>`; }).join('')}`;
  return Object.assign(出, { 中: h });
}

/* ═══ シート（新しい案件・案件の編集・工程・プリセット・設定・予定・作業・削除） ═══ */
/** 小窓・検索を開いている間は、後ろの画面へ Tab で移れないようにする（後ろの札が動くと、打ちかけの小窓が別の物に替わる） */
function 後ろを止める() { $('#app').inert = !!(ui.sheet || ui.pal.open); $('#sheet').inert = !ui.sheet || ui.pal.open; $('#palette').inert = !ui.pal.open; }
function シートを開く(s) { ui.sheet = s; 後ろを止める(); $('#sheetContent').scrollTop = 0; $('#overlay').classList.add('on'); $('#sheet').classList.add('on'); シートを描く(); }
/** 閉じた小窓の欄にカーソルが残ると、⌘Z と矢印が効かなくなる */
const 欄から離れる = 箱 => { const a = document.activeElement; if (a && 箱.contains(a)) a.blur(); };
function シートを閉じる() { 欄から離れる($('#sheet')); ui.sheet = null; 後ろを止める(); シートを描く.前 = null; $('#sheet').classList.remove('on'); if (!ui.pal.open) $('#overlay').classList.remove('on'); }
function 工程の行(s, i) {
  return `<div class="step-row simple nk"><div class="step-names"><span class="step-jp">${語(s.名前)}</span></div>
    <span class="stepper"><button data-act="dEst" data-i="${i}" data-d="-0.5" ${s.見込み > 0 ? '' : 'disabled'} aria-label="見込みを減らす">−</button><span class="v">${h字(s.見込み)}</span><button data-act="dEst" data-i="${i}" data-d="0.5" aria-label="見込みを増やす">＋</button></span>
    <button class="icon-btn" data-act="dUp" data-i="${i}" ${i === 0 ? 'disabled' : ''} aria-label="上へ">${絵('上', 16)}</button><button class="icon-btn" data-act="dDel" data-i="${i}" aria-label="この工程を削除">${絵('消す', 16)}</button></div>`;
}
const シートの頭 = (題, 戻 = 'キャンセル', 動 = 'closeSheet') => `<button class="sheet-back" data-act="${動}">${戻}</button><div class="sheet-title">${題}</div>`;
const 欄の行 = (名, 中) => `<div class="form-row"><span class="form-label">${名}</span>${中}</div>`;
const 節の札 = (題, 中, 右 = '') => `<div class="sec">${題 ? `<div class="sec-label">${題}${右 ? `<span class="right">${右}</span>` : ''}</div>` : ''}<div class="panel-card">${中}</div></div>`;
const 選ぶ列 = (名, 今の, 品, 動, 鍵) => `<div class="seg" role="group" aria-label="${名}">${品.map(([k, t]) => `<button class="${今の === k ? 'on' : ''}" aria-pressed="${今の === k}" data-act="${動}" data-${鍵}="${k}">${t}</button>`).join('')}</div>`;
const 切り替え = (動, 入, 名) => `<button class="sw ${入 ? 'on' : ''}" role="switch" aria-checked="${!!入}" data-act="${動}" aria-label="${名}"></button>`;
const 工程の合計 = xs => xs.reduce((a, x) => a + (Number(x.見込み) || 0), 0);
const 工程の節 = xs => 節の札('工程', xs.map(工程の行).join('') || '<div class="none">工程はまだありません</div>', `合計 ${h字(工程の合計(xs))}`) + `<button class="link" data-act="dAddStep">${絵('足す', 14)}工程を追加</button>`;
const プリセットの札 = (p, 属, 選) => `<button class="preset-card ${選 ? 'on' : ''}" ${属}><span class="preset-radio"></span><span class="preset-info"><span class="preset-name">${esc(p.名前)}</span><span class="preset-desc" title="${esc((p.工程 || []).map(x => x.名前).join('・'))}">${p.工程 ? p.工程.length + '工程' : '空の工程から作る'}</span></span><span class="preset-meta">${p.工程 ? h字(工程の合計(p.工程)) : ''}</span></button>`;
function シートを描く() {
  const s = ui.sheet; if (!s) return;
  const d = ui.下書き, st = 設定();
  const 描き = { new: 案件のシート, settings: 案件のシート, addstep: 工程を足すシート, preset: プリセットを選ぶシート, prefs: 設定のシート, event: 予定のシート, waiting: 確認待ちのシート, presetEdit: プリセットのシート,
    meal: 食事のシート, shop: 買い物のシート, work: 作業のシート, put: 作業を入れるシート, delete: 削除のシート, auto: 自動のシート, free: 空きのシート, phone: 接続のシート }[s.kind];
  const [head, body, foot] = 描き(s, d, st) || [];
  if (!head) return シートを閉じる();
  const 中 = $('#sheetContent'), 入れる = () => { 中.innerHTML = body; };
  $('#sheetHeader').innerHTML = head; if (シートを描く.前 === s) 打ちかけを残す(中, 入れる); else 入れる(); シートを描く.前 = s; $('#sheetFooter').innerHTML = foot || '';
  $('#sheetFooter').style.display = foot ? '' : 'none';
}
function 案件のシート(s, d, st) {
  const 新 = s.kind === 'new', 移 = (しそ設定().移動 || {}).撮影?.前 ?? 60;
  let b = 節の札('', 欄の行('名前', `<input class="in grow" id="np-title" placeholder="案件名" value="${esc(d.名前)}" ${!新 && s.回 ? 'disabled' : ''}>`)
    + (新 ? 欄の行('納期', `${欄('date', d.納期, 'id="np-deadline" aria-label="納期"')}${欄('time', d.時刻, 'id="np-time" aria-label="納期の時刻"')}`) : '')
    + 欄の行('着手日', 欄('date', d.着手できる日, 'id="np-start" aria-label="着手日" title="この日より前には割り振らない"', '指定なし')));
  if (!s.回) b += 節の札('撮影', 欄の行('撮影日', 欄('date', d.撮影日, 'id="np-shoot" aria-label="撮影日"', 'なし'))
    + 欄の行('時刻', `${欄('time', d.撮影始, 'id="np-shoot-s" aria-label="撮影の開始"', '開始')}<span class="hint">–</span>${欄('time', d.撮影終, 'id="np-shoot-e" aria-label="撮影の終了"', '終了')}`)
    + 欄の行('場所', `<input class="in grow" id="np-place" placeholder="任意" value="${esc(d.撮影の場所 || '')}">`)
    + 欄の行('片道の移動', `<input class="in nm" type="number" inputmode="numeric" min="0" step="5" id="np-move" placeholder="${移}" value="${d.撮影の移動 ?? ''}"><span class="hint">分</span>`))
    + '<p class="hint fn">時刻を入れると、移動を含めてカレンダーに登録されます</p>';
  if (新) b += 節の札('工程のひな形', (st.プリセット || []).map(p => プリセットの札(p, `data-act="dPreset" data-p="${esc(p.id)}"`, d.プリセット === p.id)).join('') + プリセットの札({ 名前: 'なし' }, 'data-act="dPreset" data-p=""', d.プリセット === ''), `<button class="link" data-act="presetNew">${絵('足す', 14)}ひな形を作る</button>`);
  b += 工程の節(d.工程);
  return [シートの頭(新 ? '新しい案件' : '案件の編集'), b, `<button class="btn btn-primary btn-wide" data-act="${新 ? 'dCreate' : 'dSave'}">${新 ? '作成' : '保存'}</button>`];
}
function 工程を足すシート(s, d, st) {
  const 作 = s.mode === 'create';
  return [シートの頭('工程を追加', s.戻り ? '戻る' : 'キャンセル', s.戻り ? 'sheetBack' : 'closeSheet'),
    選ぶ列('工程の選び方', 作 ? 'create' : 'lib', [['lib', '一覧から選ぶ'], ['create', '新しく作る']], 'asMode', 'm')
    + (作 ? 節の札('', 欄の行('名前', '<input class="in grow" id="as-jp" placeholder="工程名">') + 欄の行('見込み', '<input class="in nm" id="as-hours" type="number" inputmode="decimal" min="0" step="0.5" value="1"><span class="hint">時間</span>')) + '<p class="hint fn">作った工程は、ほかの案件でも選べます</p>'
      : `<div class="panel-card">${区分ごと(st.工程の一覧 || [], (l, i) => `<button class="lib-step" data-act="asPick" data-i="${i}"><span class="step-names"><span class="step-jp">${esc(l.名前)}</span></span><span class="step-h">${h字(l.標準時間)}</span>${絵('足す', 16)}</button>`)}</div>`),
    作 ? '<button class="btn btn-primary btn-wide" data-act="asCreate">追加</button>' : ''];
}
function プリセットを選ぶシート(s, d, st) {
  const u = 単位を探す(s.u);
  return [シートの頭('ひな形を選ぶ'), `<div class="del-name">${esc(u ? u.名前 : '')}</div>${工程(u || {}).length ? '<p class="hint fn">今の工程と置き換わります</p>' : ''}
    <div class="panel-card">${(st.プリセット || []).map(p => プリセットの札(p, `data-act="presetApply" data-p="${esc(p.id)}" data-u="${esc(s.u)}"`)).join('')}</div>`];
}
function 通知の節() {
  const st = 通知の状態(); if (!st) return '';
  const 訳 = !GH.token() ? '先に Mac と接続してください' : st.可 ? '' : st.字;
  return 節の札('通知', `<div class="list-row"><div class="grow"><div class="t1">この iPhone に通知</div><div class="t2">納期・要対応・朝の段取り・夜の振り返り</div></div>${st.済 ? '<button class="btn btn-secondary btn-small" data-act="pushOff">オフにする</button>' : `<button class="btn btn-primary btn-small" data-act="pushOn" ${st.可 ? '' : 'disabled'}>オンにする</button>`}</div>`) + (訳 ? `<p class="hint fn">${esc(訳)}</p>` : '');
}
function 設定のシート(s, d, st) {
  const w = st.割り振り || {}, 方 = w.割り振り方 || '続けて', 上 = w['1日の作業の上限'] ?? 6, 消 = 削除した項目();
  let b = 節の札('表示', 欄の行('外観', 選ぶ列('外観', 今の見た目(), [['明るい', 'ライト'], ['黒', 'ダーク']], 'theme', 't'))
    + (Mac ? 欄の行('メニューバー', `<span class="grow hint">今の作業と次の予定</span>${切り替え('prefMenubar', st.メニューバーに出す !== false, 'メニューバーに表示')}`) : ''));
  if (iPhone) b += 節の札('接続', `<div class="list-row"><div class="grow"><div class="t1">Mac との接続</div><div class="t2">${GH.token() ? '接続済み' : '未接続'}</div></div><button class="btn btn-secondary btn-small" data-act="phonePrefs">接続設定</button></div>`) + 通知の節();
  b += 節の札('スケジュール', (Mac ? 欄の行('自動で反映', `<span class="grow hint">毎朝5:30と、変更の3分後</span>${切り替え('prefAuto', st.自動で反映 !== false, 'カレンダーへ自動で反映')}`) : '')
    + 欄の行('割り振り方', 選ぶ列('割り振り方', 方, [['続けて', '1本ずつ'], ['ならす', '日ごとに均等']], 'prefAlloc', 'm'))
    + (方 === 'ならす' ? 欄の行('1日の上限', `<input class="in nm" type="number" inputmode="decimal" min="2" max="12" step="0.5" id="pref-cap" value="${上}"><span class="hint">時間</span>`) : ''))
    + `<p class="hint fn">${方 === 'ならす' ? '納期までの日に、作業を均等に分けます' : '納期の近い案件から順に、続けて割り振ります'}</p>`;
  b += 節の札('工程のひな形', (st.プリセット || []).map((p, i) => `<div class="list-row"><div class="grow"><div class="t1">${語(p.名前)}</div><div class="t2" title="${esc(p.工程.map(x => x.名前).join('・'))}">${p.工程.length}工程</div></div><span class="step-h">${h字(工程の合計(p.工程))}</span><button class="icon-btn" data-act="presetEdit" data-i="${i}" aria-label="${esc(p.名前)}を編集">${絵('鉛筆', 16)}</button><button class="icon-btn" data-act="presetDel" data-i="${i}" aria-label="${esc(p.名前)}を削除">${絵('消す', 16)}</button></div>`).join('') || '<div class="none">まだありません</div>', `<button class="link" data-act="presetNew">${絵('足す', 14)}追加</button>`);
  b += 節の札('削除した項目', 消.map((x, i) => `<div class="list-row"><div class="grow"><div class="t1">${語(x.名)}</div><div class="t2">${x.日 ? mdw(x.日) + ' に削除' : '定例の終了'}</div></div><button class="btn btn-secondary btn-small" data-act="delBack" data-i="${i}">戻す</button></div>`).join('') || '<div class="none">ありません</div>');
  return [シートの頭('設定', '閉じる'), b];
}
function 予定のシート(s, d) {
  const 新 = !s.元, 名 = (しそ設定().数える予定表 || []).filter(n => !n.includes('@')).concat(['撮影']).filter((n, i, a) => a.indexOf(n) === i);
  if (d.予定表 && !名.includes(d.予定表)) 名.unshift(d.予定表);
  return [シートの頭(新 ? '予定を追加' : '予定の編集'),
    節の札('', 欄の行('予定', `<input class="in grow" id="ev-title" value="${esc(d.題 || '')}" placeholder="予定名">`)
      + 欄の行('日付', 欄('date', d.日付, 'id="ev-date" aria-label="日付"')) + 欄の行('時刻', `${欄('time', d.始, 'id="ev-s" aria-label="開始"', '開始')}<span class="hint">–</span>${欄('time', d.終, 'id="ev-e" aria-label="終了"', '終了')}`)
      + 欄の行('場所', `<textarea class="in grow" id="ev-place" rows="1" placeholder="任意">${esc(d.場所 || '')}</textarea>`)
      + 欄の行('片道の移動', `<input class="in nm" type="number" inputmode="numeric" min="0" max="300" step="5" id="ev-move" value="${d.移動 || 0}"><span class="hint">分</span>`)
      + 欄の行('カレンダー', `<select class="in" id="ev-cal">${名.map(n => `<option ${n === d.予定表 ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>`))
    + (s.繰り返し ? '<p class="hint fn">繰り返しの予定です。変更はこの回だけに反映されます</p>' : ''),
    (新 ? '' : s.繰り返し ? '<button class="btn btn-danger" data-act="evDel">この回を削除</button><button class="btn btn-danger" data-act="evDelAll">以降をすべて削除</button>' : '<button class="btn btn-danger" data-act="evDel">削除</button>') + `<button class="btn btn-primary btn-wide" data-act="evSave">${新 ? '追加' : '保存'}</button>`];
}
function 確認待ちのシート(s, d) {
  const u = 単位を探す(s.u);
  return [シートの頭('確認待ちにする'), `<div class="del-name">${esc(u ? u.名前 : '')}</div>`
    + 節の札('', 欄の行('提出した版', 選ぶ列('提出した版', d.版, [['とりあえず', 'とりあえず'], ['ほぼ完成', 'ほぼ完成']], 'wtKind', 'k'))
      + 欄の行('戻り後の作業', `<input class="in nm" type="number" inputmode="decimal" min="0" max="200" step="0.5" id="wt-hours" value="${d.時間}"><span class="hint">時間</span>`)
      + 欄の行('戻りの目安', 欄('date', d.戻り, 'id="wt-back" aria-label="戻りの目安"', '未定'))
      + (d.提出 ? `<label class="form-row ck-row"><span class="grow">「${esc(d.提出)}」を提出済みにする</span><input type="checkbox" id="wt-done" checked></label>` : ''))
    + '<p class="hint fn">ほかの案件を先に割り振り、残りの作業は空いた時間に入ります</p>',
    '<button class="btn btn-primary btn-wide" data-act="wtSave">確認待ちにする</button>'];
}
function プリセットのシート(s, d) {
  const 新 = s.i == null;
  return [シートの頭(新 ? '新しいひな形' : 'ひな形の編集', s.戻り ? '戻る' : 'キャンセル', s.戻り ? 'sheetBack' : 'closeSheet'),
    節の札('', 欄の行('名前', `<input class="in grow" id="pr-name" value="${esc(d.名前)}" placeholder="例：イベント記録">`) + 欄の行('説明', `<input class="in grow" id="pr-desc" value="${esc(d.説明)}" placeholder="任意">`)) + 工程の節(d.工程),
    `<button class="btn btn-primary btn-wide" data-act="presetSave">${新 ? '作成' : '保存'}</button>`];
}
function 食事のシート(s, d) {
  const 名 = { 朝: '朝食', 昼: '昼食', 夜: '夕食' }[s.区分];
  return [シートの頭(`${mdw(s.日付)} の${名}`), `<div class="del-name">${語(s.今.replace(/^[^：]*：/, '').replace(/（\d+分）/, ''))}</div>`
    + 節の札('', 欄の行('時刻', `${欄('time', d.始, 'id="ml-s" aria-label="開始"')}<span class="hint">–</span>${欄('time', d.終, 'id="ml-e" aria-label="終了"')}`)
      + 欄の行('献立', 選ぶ列('献立', d.種, [['献立', '自動'], ['外食', '外食'], ['書く', '入力']], 'mlKind', 'k')) + (d.種 === '書く' ? 欄の行('内容', `<input class="in grow" id="ml-text" value="${esc(d.字 || '')}" placeholder="例：カレー">`) : ''))
    + '<p class="hint fn">この日だけ変わり、買い物リストも更新されます</p>',
    `<button class="btn btn-danger" data-act="mlNone">この${名}を削除</button>${s.決めた ? '<button class="btn btn-secondary" data-act="mlReset">自動に戻す</button>' : ''}<button class="btn btn-primary btn-wide" data-act="mlSave">保存</button>`];
}
function 買い物のシート(s, d) {
  return [シートの頭('買い物'), 節の札('', 欄の行('日付', 欄('date', d.日付, 'id="sh-date" aria-label="日付"')) + 欄の行('時刻', `${欄('time', d.始, 'id="sh-s" aria-label="開始"')}<input class="in nm" type="number" inputmode="numeric" min="10" max="180" step="5" id="sh-min" value="${d.分}" aria-label="所要時間"><span class="hint">分</span>`))
    + '<p class="hint fn">削除すると、買う物は次の買い物に回ります</p>', '<button class="btn btn-danger" data-act="shDel">削除</button><button class="btn btn-primary btn-wide" data-act="shSave">保存</button>'];
}
const 作業の時刻の欄 = d => 欄の行('日付', 欄('date', d.日付, 'id="wk-date" aria-label="日付"')) + 欄の行('時刻', `${欄('time', d.始, 'id="wk-s" aria-label="開始"', '開始')}<span class="hint">–</span>${欄('time', d.終, 'id="wk-e" aria-label="終了"', '終了')}`);
function 作業のシート(s, d) {
  return [シートの頭('作業の時刻'), `<div class="del-name">${esc(s.ラベル)}</div>` + 節の札('', 作業の時刻の欄(d) + (s.固定 ? 欄の行('固定中', '<span class="grow hint">この時刻のまま動きません</span><button class="btn btn-secondary btn-small" data-act="wkUnpin">固定を解除</button>') : ''))
    + '<p class="hint fn">変更するとこの時刻に固定され、残りの作業はほかの日に割り振られます</p>',
    `<button class="btn btn-danger" data-act="wkFree">この作業を削除</button><button class="btn btn-secondary" data-act="wkProj">案件を削除…</button><button class="btn btn-primary btn-wide" data-act="wkPin">この時刻に変更</button>`];
}
/** 空きに作業を入れる：残りのある案件から選び、その時刻に固定する */
function 入れられる案件(日付) { return 単位().filter(u => (u.種 === '回を作る' || !済か(u)) && 残り時間(u) > 0 && u.締切.some(k => !k.済 && k.日付 >= 日付 && 進行の締切(k.id))).sort((a, b) => 近い締切(a).日付 < 近い締切(b).日付 ? -1 : 1); }
function 作業を入れるシート(s, d) {
  const us = 入れられる案件(d.日付), 過 = 進行中().some(u => 残り時間(u) > 0 && u.締切.some(k => !k.済) && u.締切.every(k => k.済 || k.日付 < d.日付)) ? '納期を過ぎた案件は、納期を変更すると追加できます' : '';
  if (!us.length) return [シートの頭('作業を追加', '閉じる'), '<div class="empty"><b>割り振れる作業がありません</b>' + (過 || '残りの作業がある案件だけを追加できます') + '</div>'];
  return [シートの頭('作業を追加'), 節の札('案件', us.map(u => `<button class="preset-card ${d.案件 === u.id ? 'on' : ''}" data-act="putPick" data-p="${esc(u.id)}"><span class="preset-radio"></span><span class="preset-info"><span class="preset-name">${esc(u.名前)}</span></span><span class="preset-meta">残り ${時間(残り時間(u))}</span></button>`).join('')) + 節の札('', 作業の時刻の欄(d)) + (過 ? `<p class="hint fn">${過}</p>` : ''),
    '<button class="btn btn-primary btn-wide" data-act="putSave">追加</button>'];
}
function 作業を入れるを開く(日付, 始, 終) {
  const us = 入れられる案件(日付), a = 始 ? 時刻(日付 + 'T' + 始) : null, b = 終 ? 時刻(日付 + 'T' + 終) : null;
  const 長 = a && b && us[0] ? Math.min(b - a, 残り時間(us[0]) * 3600000) : 0;
  ui.下書き = { 案件: us[0] ? us[0].id : null, 日付, 始: 始 || '', 終: 長 ? 時分(new Date(+a + 長)) : '' };
  シートを開く({ kind: 'put' });
}
function 作業を入れる() {
  const g = id => document.getElementById(id), u = 単位を探す(ui.下書き.案件), 新 = { 日付: g('wk-date').value, 始: g('wk-s').value, 終: g('wk-e').value };
  if (!u) return;
  const k = u.締切.filter(k => !k.済 && k.日付 >= 新.日付 && 進行の締切(k.id)).sort((a, b) => a.日付 < b.日付 ? -1 : 1)[0];
  if (新.日付 && !k) return 知らせを出す('納期より後の日には追加できません');
  ui.sheet = Object.assign(ui.sheet, { ラベル: k ? 進行の締切(k.id).ラベル : '', 固定: false, 元: { 日付: '', 始: '', 終: '' } });
  作業を固定する(false, 新);
}
function 削除のシート(s) {
  const u = 単位を探す(s.u); if (!u) return null;
  const 札 = (範, 題, us) => `<button class="del-choice" data-act="delDo" data-u="${esc(u.id)}" data-r="${範}"><b>${語(題)}</b><span>${消える物(us) === '予定なし' ? 'カレンダーに予定はありません' : `${esc(消える物(us))}をカレンダーから削除`}</span></button>`;
  const 月 = u.種 === '案件' || !(u.月 || u.元.月) ? [] : 先の月(u);   // 月の書いてない納品済の回は、その回だけ
  return [シートの頭('削除'), `<div class="del-name">${esc(u.名前)}</div>${u.種 === '案件' ? 札('', 'この案件を削除', [u])
    : 札('この月', 月[0] || u.元.月 ? `${月の字(月[0] || u.元.月)}だけ削除` : 'この回を削除', [u]) + (月.length > 1 ? 札('以降', `${月の字(月[0])}以降をすべて削除（${月.map(月の字).join('・')}）`, 単位().filter(x => x.定例 && x.定例.名前 === u.定例.名前 && 月.includes(x.月 || x.元.月))) : '')}
    <p class="hint fn">設定の「削除した項目」から戻せます</p>`];
}
function 自動のシート(s) {
  return [シートの頭('予定'), `<div class="del-name">${esc(用事の名(s.x.題))}</div>` + 節の札('', 欄の行('日時', `<span>${mdw(s.日付)} ${hm(s.x.s)}–${hm(s.x.e)}</span>`)), '<button class="btn btn-danger btn-wide" data-act="autoDel">この日の予定から削除</button>'];
}
function 空きのシート(s) {
  return [シートの頭('作業を入れない時間'), 節の札('', 欄の行('日時', `<span>${mdw(s.x.日付)} ${s.x.始}–${s.x.終}</span>`)) + '<p class="hint fn">解除すると、この時間にも作業が割り振られます</p>', '<button class="btn btn-primary btn-wide" data-act="freeDel">解除</button>'];
}
function 接続のシート() {
  return [シートの頭('接続設定', '閉じる'), 節の札('GitHub', 欄の行('リポジトリ', `<input class="in grow" id="ph-repo" value="${esc(GH.repo())}" autocapitalize="off" autocorrect="off">`)
      + 欄の行('トークン', `<input class="in grow" id="ph-token" type="password" autocapitalize="off" autocorrect="off" autocomplete="off" spellcheck="false" placeholder="${GH.token() ? '登録済み' : 'github_pat_…'}">`))
    + `<p class="hint fn">トークンはこの iPhone だけに保存されます。作り方は「iPhoneの入れ方」にあります</p>${GH.token() ? `<div class="d-del"><button data-act="phoneForget">${絵('消す', 18)}トークンを削除</button></div>` : ''}` + 通知の節(),
    '<button class="btn btn-primary btn-wide" data-act="phoneSave">保存して読み込む</button>'];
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
function 予定を開く(d, x, 始, 暦) {
  if (x && x.予定表) {
    ui.下書き = { 題: x.元題, 予定表: x.予定表, 日付: d, 始: 時分(x.s), 終: 時分(x.e), 場所: x.場所 || '', 移動: x.移動 || 0 };
    シートを開く({ kind: 'event', 繰り返し: !!x.繰り返し, 元: { 予定表: x.予定表, 題: x.元題, 始: x.始, 終: x.終 }, 元の場所: x.場所 || '', 元の移動: x.移動 || 0 });
  } else {
    ui.下書き = { 題: '', 予定表: 暦 || 'プライベート', 日付: d, 始: 始 || '', 終: 始 && 始 < '23:00' ? 時分(new Date(+時刻(d + 'T' + 始) + 3600000)) : '', 場所: '', 移動: 0 };
    シートを開く({ kind: 'event' });
  }
}
/** 段取りの札を押したとき：種類に合う編集の画面を開く */
function 札を開く(d, x) {
  if (x.空き != null) シートを開く({ kind: 'free', x: Object.assign({ i: x.空き }, (設定().作業しない時間 || [])[x.空き] || {}) });
  else if (x.予定表) 予定を開く(d, x); else if (x.食事) 食事を開く(d, x); else if (x.買い物) 買い物を開く(d, x);
  else if (x.入れない鍵) シートを開く({ kind: 'auto', 日付: d, x }); else 作業を開く(d, x);
}
function 撮影を消す(始, 題) {
  const x = (P().撮影 || []).find(x => x.元の始 === 始 && x.題 === 題); if (!x) return;
  if (x['EDITFLOW が入れた']) { const w = 単位().find(w => w.種 === '案件' && x.題 === '撮影 ' + w.名前); if (w) return 削除を開く(w); }
  if (confirm(`「${x.題}」（${mdw(x.日付)}）をカレンダーから削除しますか？${x.繰り返し ? '\n繰り返しの予定は、この回だけ削除します。' : ''}`)) 予定を消す({ 予定表: x.予定表, 題: x.題, 始: x.元の始, 終: x.元の終 });
}
function 回を外す(id, 名) {
  直す('EDITFLOW設定.json', [{ 道: ['消した回', id], 値: { 名, 日: 今日() }, 作る: true }], `「${名}」を削除した`, { 計算: false });
  P().しそチャンNET = P().しそチャンNET.filter(x => x.id !== id); 描く(); 計算(true);
}
function ひな形にする(u) {
  const n = prompt('ひな形の名前', u.名前); if (!n) return;
  直す('EDITFLOW設定.json', [{ 道: ['プリセット'], 足す: { id: 'preset_' + Date.now(), 名前: n.trim(), 説明: '', 工程: 工程(u).map(s => ({ 記号: 記号(s), 名前: s.名前, 英名: 英名(s), 見込み: s.見込み })) } }], `ひな形「${n}」を保存した`, { 計算: false });
}
function 地図を開く(字) { const q = (字.match(/（([^）]+)）/) || [])[1] || 字.split('\n')[0], url = 'https://maps.apple.com/?q=' + encodeURIComponent(q); if (Mac) 頼む('開く', { url }); else window.open(url, '_blank'); }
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
    `${mdw(s.日付)} の${名}を${何 === 'なし' ? '削除した' : 何 === '戻す' ? '自動に戻した' : '直した'}`);
  // 計算を待たずに、その日の行を外す・差し替える
  const 旧 = (((P() && P().日[s.日付]) || {}).段取り || []).find(y => y.食事 === 区), 時 = 日[区 + 'の時刻'];
  札を差し替える(s.日付, y => y.食事 === 区, !旧 || 何 === 'なし' ? [] : 何 === '戻す' ? [旧]
    : [Object.assign({}, 旧, 時 ? { 始: s.日付 + 'T' + 時[0], 終: s.日付 + 'T' + 時[1] } : {}, 日[区] ? { 題: `${名}：${日[区]}`, 材料: null } : {})]);
  シートを閉じる(); 描く();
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
  直す('食事の予定.json', [{ 道: ['買い物の予定'], 値: 後 }], 消す ? `${mdw(s.元.日)} の買い物を削除した` : '買い物の時刻を直した');
  const 旧 = (((P() && P().日[s.元.日]) || {}).段取り || []).find(y => y.買い物 === s.元.時刻), 新 = 消す ? null : 後.find(y => !前.includes(y));
  札を差し替える(s.元.日, y => y.買い物 === s.元.時刻);
  if (旧 && 新) 札を差し替える(新.日, () => false, [Object.assign({}, 旧, { 買い物: 新.時刻, 始: 新.日 + 'T' + 新.時刻, 終: 新.日 + 'T' + 時分(new Date(+時刻(新.日 + 'T' + 新.時刻) + 新.分 * 60000)) })]);
  シートを閉じる(); 描く();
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
  const 時 = g.el.querySelector('.t'); if (時) 時.innerHTML = `${hm(始)}<span class="to">–${hm(終)}</span>`;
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
    // 小窓は開いていないので、札の中身をじかに渡す（ui.sheet に仮の札を置くと、描き直しで小窓を描こうとして落ちる。2026-12-28）
    作業を固定する(false, { 日付: d, 始: 時分(始), 終: ds(終) !== d ? '23:59' : 時分(終) }, g.伸ばす, false, { ラベル: x.ラベル, 固定: !!x.固定, 元: { 日付: d, 始: 時分(x.s), 終: 時分(x.e) } });
    描く();   // 入れられない時刻なら、つかんだ札を元の場所へ戻す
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
  直す('EDITFLOW設定.json', [空きを足す([{ 日付: s.元.日付, 始: s.元.始, 終: s.元.終 }])], `${mdw(s.元.日付)} ${s.元.始}〜${s.元.終} の作業を削除した（空きにした）`, { 計算: false });
  札を差し替える(s.元.日付, y => y.種 === '作業' && y.始.slice(11, 16) === s.元.始,
    [{ 始: s.元.日付 + 'T' + s.元.始, 終: s.元.日付 + 'T' + s.元.終, 題: '空き（作業を入れない）', 種: '予定', 空き: (設定().作業しない時間 || []).length - 1 }]);
  // 固定だったら固定も外す
  if (s.固定) { 作業を固定する(true, null, true, true); return; }
  シートを閉じる(); 描く(); 計算(true);
}
/** その時刻に固定したとき、実際に作業になる分があるか（進行を見る.py の「固定した作業」と同じ数え方：過ぎた分と、予定・移動・食事・買い物を除き、15分に満たない残りは入れない。
    運動・作り置きは計算のときに作業をよけるので数えない。空きは、自分で作業を入れた時間のほうを優先して縮めるので数えない）。入らないなら訳を、一部だけなら重なる物の名前を返す */
function 固定できるか(日付, 始, 終) {
  const [a, b] = 時の幅({ 日付, 始, 終 }), 先 = Math.max(a, +今());
  if (b - a < 900000) return { 訳: '15分より短い作業は入れられません' };
  if (b - 先 < 900000) return { 訳: '過ぎた時刻には作業を入れられません' };
  let 残 = [[先, b]]; const 当 = [];
  for (const y of 今日の段取り(日付)) {
    if (['作業', '区切り'].includes(y.種) || y.空き != null || (y.入れない鍵 && !['買い物', '用事'].includes(y.予定の種)) || !(+y.s < b && a < +y.e)) continue;
    当.push(札の名(y));
    残 = 残.flatMap(([p, q]) => +y.e <= p || +y.s >= q ? [[p, q]] : [[p, +y.s], [+y.e, q]].filter(([m, n]) => n > m));
  }
  return 残.some(([p, q]) => q - p >= 900000) ? { 当 } : { 訳: `「${当[当.length - 1]}」の時間には作業を入れられません` };
}
/** 日付・始・終 の時の幅。終わりが始まりより前なら翌日にまたぐ */
function 時の幅(x) { const a = +時刻(x.日付 + 'T' + x.始), b = +時刻(x.日付 + 'T' + x.終); return [a, b <= a ? b + 86400000 : b]; }
/** 空きの一覧から、作業を入れる時間と重なる分を切り取る */
function 空きを切る(一覧, 新) {
  const [m, n] = 時の幅(新);
  return 一覧.flatMap(x => {
    if (!x.日付 || !x.始 || !x.終) return [x];
    const [p, q] = 時の幅(x); if (q <= m || p >= n) return [x];
    return [[p, m], [n, q]].filter(([a, b]) => b > a).map(([a, b]) => Object.assign({}, x, { 日付: ds(new Date(a)), 始: 時分(new Date(a)), 終: 時分(new Date(b)) }));
  });
}
/** 計算を待たずに、空きの札を設定の一覧に合わせる */
function 空きの札を合わせる() {
  const 一 = 設定().作業しない時間 || [];
  for (const d of Object.keys((P() || {}).日 || {})) 札を差し替える(d, y => y.空き != null, 一.flatMap((x, i) => x.日付 === d ? [{ 始: d + 'T' + x.始, 終: (x.終 <= x.始 ? 足す日(d, 1) : d) + 'T' + x.終, 題: '空き（作業を入れない）', 種: '予定', 空き: i }] : []));
}
function 作業を固定する(外す, 渡す新, 縮めた分を空ける = true, つなぐ = false, 札 = ui.sheet) {
  const s = 札; const g = id => document.getElementById(id);
  const u = 作業の単位(s.ラベル); if (!u) return 知らせを出す('この作業の案件が見つからない');
  const 新 = 渡す新 || { 日付: g('wk-date').value, 始: g('wk-s').value, 終: g('wk-e').value };
  if (!外す) {
    if (!新.日付 || !新.始 || !新.終) return 知らせを出す('日付と始まり・終わりの時刻を入れてください');
    if (新.終 === 新.始) return 知らせを出す('始まりと終わりが同じ時刻');
    const 締 = u.締切.filter(k => !k.済).map(k => k.日付).sort().pop();
    if (締 && 新.日付 > 締) return 知らせを出す(`締切（${mdw(締)}）より後には固定できない`);
  }
  const 可 = 外す ? {} : 固定できるか(新.日付, 新.始, 新.終); if (可.訳) return 知らせを出す(可.訳);
  // 固定を動かすときは元の固定を外してから入れる
  const 前 = (u.元.固定 || []).filter(x => !(s.固定 && x.日付 === s.元.日付 && x.始 <= s.元.始 && s.元.始 < x.終));
  const 後 = 外す ? 前 : 前.concat([新]).sort((a, b) => (a.日付 + a.始 < b.日付 + b.始 ? -1 : 1));
  // まだ 回 に書いてない定例の月は、回ごと足す（2026-12-28 それまでは「キー 固定 の先が辞書ではない」で書けなかった）
  直す('編集案件.json', [u.種 === '回を作る' ? { 道: u.道, 足す: Object.assign({ 月: u.月, 状態: '撮影前' }, 後.length ? { 固定: 後 } : {}) }
    : 後.length ? { 道: u.道.concat(['固定']), 値: 後 } : { 道: u.道.concat(['固定']), 消す: true }],
    つなぐ ? '' : 外す ? `${s.ラベル}：${mdw(s.元.日付)} ${s.元.始} の固定を外した` : `${s.ラベル}：${mdw(新.日付)} ${新.始}〜${新.終} にした${可.当.length ? `。「${可.当[0]}」と重なる分は作業にならない` : ''}`, { 計算: false, つなぐ });
  // 同じ日のうちで縮めた分は空きにする（自動の作業で埋め直さない）
  const 空 = !外す && 縮めた分を空ける && 新.日付 === s.元.日付 && 新.始 < 終の時(新.終) && s.元.始 < 終の時(s.元.終)
    ? [{ 日付: 新.日付, 始: s.元.始, 終: 新.始 }, { 日付: 新.日付, 始: 新.終, 終: s.元.終 }].filter(x => x.始 < 終の時(x.終)) : [];
  // 空きにしてあった時間へ作業を入れたら、その分の空きは外す（残すとエンジンが作業を入れない）
  const 空前 = 設定().作業しない時間 || [], 空後 = 外す ? 空前 : 空きを切る(空前, 新).concat(空), 空変 = JSON.stringify(空前) !== JSON.stringify(空後);
  if (空変) 直す('EDITFLOW設定.json', [{ 道: ['作業しない時間'], 値: 空後 }], '', { つなぐ: true, 計算: false });
  // 計算を待たずに札を差し替える
  if (!外す) {
    札を差し替える(s.元.日付, y => y.種 === '作業' && y.始.slice(11, 16) === s.元.始);
    札を差し替える(新.日付, () => false, [{ 始: 新.日付 + 'T' + 新.始, 終: 新.日付 + 'T' + 新.終, 題: `固定：${s.ラベル}`, 種: '作業', ラベル: s.ラベル, 固定: true }]);
    if (空変) 空きの札を合わせる();
  }
  シートを閉じる(); 描く(); 計算(true);
}
function 区分ごと(一覧, 行) {
  const 組 = []; for (const [i, l] of 一覧.entries()) { const k = l.区分 || 'そのほか'; let g = 組.find(g => g.k === k); if (!g) 組.push(g = { k, xs: [] }); g.xs.push([l, i]); }
  return 組.map(g => `<div class="lib-group">${esc(g.k)}</div>` + g.xs.map(([l, i]) => 行(l, i)).join('')).join('');
}
function プリセットを開く(i) {
  const p = i == null ? null : 設定().プリセット[i];
  // 戻る先（設定・新しい案件）の下書きは、差し替える前に預けておき、戻るときに返す
  const 戻り = ui.sheet || null; if (戻り && 戻り.kind === 'new') 下書きを読む();
  const 戻り下書き = 戻り ? ui.下書き : null;
  ui.下書き = { 名前: p ? p.名前 : '', 説明: p ? (p.説明 || '') : '', 工程: p ? clone(p.工程) : [] };
  シートを開く({ kind: 'presetEdit', i, 戻り, 戻り下書き });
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
  if (u.種 === '回を作る') {
    const 中 = Object.assign({}, d.着手できる日 ? { 着手できる日: d.着手できる日 } : {}, d.工程.length ? { 工程: d.工程 } : {});
    if (Object.keys(中).length) 直す('編集案件.json', 欄の操作(u, 中), `${u.名前}：設定を保存した`);
    return シートを閉じる();
  }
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
  for (const [v, 名] of Object.entries(画面)) L.push({ i: 絵にある(名), t: 名, g: '画面', f: () => 画面へ(v) });
  L.push({ i: '組', t: '見通し', g: '画面', f: () => 画面へ('weeks') }, { i: '設定', t: '設定', g: '画面', k: Mac ? '⌘,' : '', f: () => シートを開く({ kind: 'prefs' }) },
    { i: '足す', t: '新しい案件', g: '追加', k: '⌘N', f: 新しい案件を開く }, { i: '予定', t: '予定を追加', g: '追加', f: () => 予定を開く(今日(), null) }, { i: '時計', t: '作業を追加', g: '追加', f: () => 作業を入れるを開く(今日()) });
  if (Mac) L.push({ i: '回す', t: '再計算', g: '操作', k: '⌘R', f: () => 計算(false) }, { i: '予定', t: 'カレンダーへ反映', g: '操作', k: '⇧⌘R', f: () => 計算(true) });
  L.push({ i: '戻す', t: '取り消す', g: '操作', k: '⌘Z', f: () => 取り消す(true) });
  const us = 進行中();
  for (const u of us) L.push({ i: '案件', t: u.名前, g: '案件', f: () => { ui.sel = u.id; 画面へ('projects'); if (狭い()) { ui.詳細を開く = true; 描く(); } } });
  for (const u of us) {
    const i = 工程(u).findIndex(s => !s.済);
    if (i >= 0) L.push({ i: '印', t: `${短い名(u)}：${工程(u)[i].名前}を完了`, g: '完了', f: () => 工程を切り替える(u, i) });
    L.push({ i: '明日', t: `${短い名(u)}：明日に回す`, g: '明日', f: () => 明日に回す(u) });
    if (!u.元.最優先) L.push({ i: '星', t: `${短い名(u)}：最優先にする`, g: '最優先', f: () => 最優先にする(u) });
    for (const k of 開いた締切(u)) for (const x of 許可の品(k.id)) L.push({ i: x.i, t: `${短い名(u)}：${x.t}`, g: '時間外', f: x.f });
  }
  return L;
}
const 絵にある = 名 => 線[名] ? 名 : '月';
function 命令窓を開く() { ui.pal = { open: true, q: '', idx: 0 }; 後ろを止める(); $('#overlay').classList.add('on'); $('#palette').classList.add('on'); $('#palInput').value = ''; 命令窓を描く(); setTimeout(() => $('#palInput').focus(), 0); }
function 命令窓を閉じる() { 欄から離れる($('#palette')); ui.pal.open = false; 後ろを止める(); $('#palette').classList.remove('on'); if (!ui.sheet) $('#overlay').classList.remove('on'); }
function 命令の候補() {
  const q = ui.pal.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return 命令の一覧().filter(c => q.every(w => (c.g + ' ' + c.t).toLowerCase().includes(w))).slice(0, 60);
}
function 命令窓を描く() {
  const cs = 命令の候補(); ui.pal.idx = Math.min(ui.pal.idx, Math.max(0, cs.length - 1));
  $('#palList').innerHTML = cs.map((c, i) => `${i && cs[i - 1].g === c.g ? '' : `<div class="pal-g">${c.g}</div>`}<div class="pal-item ${i === ui.pal.idx ? 'on' : ''}" data-act="palRun" data-i="${i}">${絵(c.i, 18)}<span class="clip">${esc(c.t)}</span>${c.k ? `<span class="k">${c.k}</span>` : ''}</div>`).join('') || '<div class="none">見つかりません</div>';
  const 選 = $('#palList .pal-item.on'); if (選) 選.scrollIntoView({ block: 'nearest' });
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
setInterval(() => { if (S.読めた) { 小窓を送る(); if ((ui.view === 'today' || ui.view === 'calendar' || 計測中()) && !document.activeElement.matches('input,select,textarea') && !文脈.classList.contains('on') && !引き.札) 描く(); } }, 60000);

/* ═══ 画面の切り替え・知らせ ═══ */
/** 「今日」は、別の日を見ていても今日へ戻る（日を決めて開くときだけ 日 を渡す） */
function 画面へ(v, 日 = 0) { if (v === 'today') ui.日ずらし = 日; if (ui.view !== v) { ui.右 = null; ui.開いた工程 = null; } ui.view = v; ui.詳細を開く = false; $('#main').scrollTop = 0; 描く(); }
// 直す() の説明は記録用の短い書き方なので、画面に出すときに製品の言い方へそろえる
const 知らせの字 = t => {
  const 丸ごと = [[/^iPhone で直したことを取り込んで.*/, 'iPhone の変更を反映しました'], [/^この iPhone で通知を受け取る.*/, 'この iPhone の通知をオンにしました'], [/^この iPhone の通知をやめた.*/, 'この iPhone の通知をオフにしました'],
    [/^この iPhone に覚えた.*/, '接続しました'], [/^もう撮影完了になっている$/, 'すでに撮影完了です'], [/^日をまたぐ時刻にはできない.*/, '日をまたぐ時刻には変更できません'], [/^始まりと終わりが同じ時刻$/, '開始と終了が同じ時刻です'],
    [/^未完了の工程が無い$/, 'すべての工程が完了しています'], [/^戻した：.*/, '元に戻しました'], [/^やり直した：.*/, 'やり直しました'], [/^戻すものはない$/, '元に戻す操作はありません'], [/^やり直すものはない$/, 'やり直す操作はありません'],
    [/^ファイルが外で変わったので読み直した.*/, '最新の内容を読み込みました'], [/^反映した（.*/, '反映しました'], [/^カレンダーに戻す$/, 'カレンダーに戻しました'], [/^計算し直した（.*/, '再計算しました'], [/^(「.*」)を入れる。Mac が.*/, '$1を追加しました。約1分でカレンダーに反映されます'],
    [/^(「.*」)を直す。Mac が.*/, '$1を変更しました。約1分でカレンダーに反映されます'], [/^(「.*」)を削除する。Mac が.*/, '$1を削除しました。約1分でカレンダーに反映されます']];
  for (const [r, b] of 丸ごと) if (r.test(t)) return t.replace(r, b);
  return t.replace(/プリセット/g, 'ひな形').replace(/(\d\d?:\d\d)〜(\d\d?:\d\d)/g, '$1–$2')
    .replace(/（(反映するとカレンダーも直る|記録しない|空きにした|締切の順より先に割り振る|納品済にした|戻りのあと[^）]*)）/, '')
    .replace(/。(作業を組み直している|組み直している|時間外の作業を外している|編集の割り振りを始める|読み直す|今日の作業はここで.*)$/, '')
    .replace(/ ?を計り始めた$/, 'の計測を開始した').replace(/計測をやめた$/, '計測を中止した').replace(/を「渡していない」に戻した$/, 'を未提出に戻した').replace(/に動かした$/, 'に変更した').replace(/(指摘「.*」)を直した$/, '$1を対応済みにした')
    .replace(/を足し、/, 'を追加し、').replace(/(を足した|を?カレンダーに入れた)$/, 'を追加した').replace(/を消した$/, 'を削除した').replace(/を直した$/, 'を変更した').replace(/を作った$/, 'を作成した').replace(/着手できる日/, '着手日').replace(/明日（[^）]*）から始める$/, '明日に回した')
    .replace(/^自動の反映を入れた$/, '自動反映をオンにした').replace(/^自動の反映を止めた$/, '自動反映をオフにした').replace(/メニューバーの小窓/, 'メニューバーの表示').replace(/作業にならない$/, '作業時間に含まれません')
    .replace(/見つからない(?=$|：)/, '見つかりません').replace(/もうある$/, 'すでにあります').replace(/できない$/, 'できません').replace(/ (?=[をにの])/g, '').replace(/(^|[^\d])0(\d:\d\d)/g, '$1$2').replace(/にした。/, 'に変更しました。').replace(/している…$/, 'しています…').replace(/した$/, 'しました').replace(/([めえれけ])た$/, '$1ました');
};
function 知らせを出す(t) {
  if (!t) return; const e = $('#toast');
  // 「⌘Z で戻す」と付いた知らせには、押して戻せるボタンを出す
  const 戻せる = /⌘Z で戻す$/.test(t);
  const 文 = 知らせの字(t.replace(/　⌘Z で戻す$/, '')), 分 = 文.match(/^([^：]{1,60})：(.+)$/);   // 「案件名：したこと」は2つに分け、iPhone では2行にする
  e.innerHTML = (分 ? `<span class="tn"><span>${esc(分[1])}</span><b>${語(分[2])}</b></span>` : `<span>${語(文)}</span>`) + (戻せる ? '<button class="toast-undo" data-act="undo">戻す</button>' : '');
  e.classList.add('on');
  clearTimeout(知らせを出す._t); 知らせを出す._t = setTimeout(() => e.classList.remove('on'), 戻せる ? 6000 : 3200);
}
/** 自動で終わった事の知らせ。「戻す」の付いた知らせが出ている間は出さない（押す前に消えるため。終わったことは左下の帯に出る） */
function 静かに知らせる(t) { if (!($('#toast').classList.contains('on') && $('#toast .toast-undo'))) 知らせを出す(t); }
function 誤りを出す(t) { ui.誤り = t; 知らせを出す(t); 帯を描く(); }

/* ═══ 押した・変えた・キー ═══ */
/* 続けて2回押したとき、1回目で入れ替わった別の釦に当てない（要対応の丸で隣の案件まで提出済みになる、許可がすぐ取り消しになる、など）。
   同じ釦の続けての押し（＋・−・前へ・次へ）は通す */
let 前の押し = null;
const 二度目が別 = (e, t) => {
  const d = t.dataset, 名 = [d.act, d.u, d.id, d.act === 'dayShift' ? '' : d.k, d.i, d.s].join('|'), 前 = 前の押し, 時 = Date.now();
  前の押し = { 名, 時, x: e.clientX, y: e.clientY };
  return !!(e.isTrusted && e.detail && 前 && 前.名 !== 名 && 時 - 前.時 < 400 && Math.hypot(e.clientX - 前.x, e.clientY - 前.y) < 16);
};
document.addEventListener('click', e => {
  let t = e.target;
  while (t && t !== document.body && !(t.dataset && t.dataset.act)) t = t.parentElement;
  if (!t || !t.dataset || !t.dataset.act || t.disabled) return;
  if (二度目が別(e, t)) { e.stopPropagation(); e.preventDefault(); return; }
  const a = t.dataset.act, d = t.dataset;
  if (a === 'tlItem' && 引き.直後 && Date.now() - 引き.直後 < 400) return;
  const u = d.u ? 単位を探す(d.u) : null;
  const i = d.i != null ? Number(d.i) : null;
  // カードの中のボタンは、カードの選択より先に効かせる
  if (a !== 'select') e.stopPropagation();
  switch (a) {
    case 'view': 画面へ(d.v); break;
    case 'select': if (u) 詳細へ(u); break;
    case 'closeDetail': ui.右 = null; if (!ui.要から) ui.詳細を開く = false; ui.要から = false; 描く(); break;
    case 'openTodo': ui.右 = null; ui.詳細を開く = true; $('#detail').scrollTop = 0; 描く(); break;
    case 'more': { const 品 = 品を作る(d); if (品) 文脈を開く(0, 0, 品, t); break; }
    case 'togglePast': ui.過ぎたも出す = !ui.過ぎたも出す; 描く(); break;
    case 'stepOpen': ui.開いた工程 = ui.開いた工程 === u.id + i ? null : u.id + i; 描く(); break;
    case 'wkPage': { const w = $('#main .wk-s'); if (w) w.scrollBy({ left: Number(d.n) * w.clientWidth, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); break; }
    case 'calDay': ui.月の日 = d.d; if (d.d.slice(0, 7) !== ds(new Date(ui.calMonth.y, ui.calMonth.m, 1)).slice(0, 7)) { const x = 日(d.d); ui.calMonth = { y: x.getFullYear(), m: x.getMonth() }; } 描く(); break;
    case 'calMode': ui.暦の形 = d.k; $('#main').scrollTop = 0; 描く(); break;
    case 'putPick': { const g = id => document.getElementById(id); Object.assign(ui.下書き, { 案件: d.p, 日付: g('wk-date').value, 始: g('wk-s').value, 終: g('wk-e').value }); シートを描く(); break; }
    case 'putSave': 作業を入れる(); break;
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
    case 'delRound': 回を外す(d.id, d.n); break;
    case 'holdBack': 直す('EDITFLOW設定.json', [{ 道: ['カレンダーで消した', d.k], 消す: true }], 'カレンダーに戻す', { 計算: false }); P().保留 = P().保留.filter(x => x.鍵 !== d.k); 描く(); 計算(true); break;
    case 'autoDel': その日は入れない(); break;
    case 'wkProj': { const w = 作業の単位(ui.sheet.ラベル); if (w) 削除を開く(w); else 知らせを出す('この作業の案件が見つからない'); break; }
    case 'shootDel': 撮影を消す(d.s, d.t); break;
    case 'moveOpen': ui.動かす[d.id] = !ui.動かす[d.id]; 描く(); break;
    case 'moveDo': { const dd = document.getElementById('mv-d-' + d.id).value, tt = document.getElementById('mv-t-' + d.id).value; ui.動かす[d.id] = false; 締切を変更(u, d.k, dd, tt); break; }
    case 'moveDl': { const dd = document.getElementById('dl-d-' + d.id).value, tt = document.getElementById('dl-t-' + d.id).value; 締切を変更(u, d.k, dd, tt); break; }
    case 'fcpToActual': { const uu = 単位を探す(document.getElementById('fcp-to').value); const hh = Number(d.h) || 0; if (!uu || !hh) break;
      const i = 計る工程の番号(uu); if (i >= 0) 実績を足す(uu, i, hh);
      else { const 前 = Number(((設定().日々の実績 || {})[今日()] || {})[uu.名前]) || 0; 直す('EDITFLOW設定.json', [{ 道: ['日々の実績', 今日(), uu.名前], 値: Math.round((前 + hh) * 10) / 10, 作る: true }], `${uu.名前}：${時間(hh)} を記録した`, { undo: false, 計算: false }); }
      break; }
    case 'addLink': { if (!u) break; const 名 = prompt('リンクの名前（例：Frame.io 確認用 v1）'); if (!名) break; const url = prompt('URL（https://…、file://…、mailto:… など）'); if (!url) break;
      if (!/^(https?|file|mailto|editflow):/i.test(url.trim())) { 知らせを出す('https:// か file:// で始まる URL を入れてください'); break; }
      直す('編集案件.json', [{ 道: u.道.concat(['リンク']), 足す: { 名前: 名.trim(), url: url.trim() }, 作る: true }], `${u.名前}：リンク「${名.trim()}」を足した`, { 計算: false }); break; }
    case 'delLink': if (u) 直す('編集案件.json', [{ 道: u.道.concat(['リンク', i]), 消す: true }], `${u.名前}：リンクを外した`, { 計算: false }); break;
    case 'openLink': { const l = u && (u.元.リンク || [])[i]; if (!l) break; if (Mac) 頼む('開く', { url: l.url }); else window.open(l.url, '_blank'); break; }
    case 'setFolder': { if (!u) break; const f = prompt('案件フォルダ（書類フォルダからの道）\n例：映像制作/テレビ番組/和のまち太子チャンネル/回/26-0927_太子町防災フェスティバル', u.元.フォルダ || ''); if (f == null) break;
      直す('編集案件.json', [f.trim() ? { 道: u.道.concat(['フォルダ']), 値: f.trim().replace(/^\/+|\/+$/g, '') } : { 道: u.道.concat(['フォルダ']), 消す: true }], `${u.名前}：フォルダを${f.trim() ? '設定した' : '外した'}`, { 計算: false }); break; }
    case 'timerStart': 計り始める(u); break;
    case 'timerStop': 計測を止める(true); break;
    case 'timerCancel': if (confirm('計測をやめますか？（記録しない）')) 計測を止める(false); break;
    case 'openFolder': if (u && u.元.フォルダ) 頼む('開く', { url: 'file://' + encodeURI(S.置き場.replace(/\/撮影編集\/?$/, '') + '/' + u.元.フォルダ) }); break;
    case 'delivered': if (u) 渡した(u, d.k); break;
    case 'undeliver': if (u) 直す('編集案件.json', [{ 道: ['案件', { 名前: u.名前 }, '締切', { 種類: d.k }, '済'], 消す: true }].concat(u.元.状態 === '納品済' ? [{ 道: u.道.concat(['状態']), 値: '作業中' }] : []), `${u.名前}：${d.k} を「渡していない」に戻した`); break;
    case 'otSet': 時間外を許可(d.id, d.k); break;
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
    case 'saveAsPreset': ひな形にする(u); break;
    case 'addStep': if (u) { ui.下書き = null; シートを開く({ kind: 'addstep', u: u.id, mode: 'lib' }); } break;
    case 'closeSheet': シートを閉じる(); break;
    case 'undo': 取り消す(true); $('#toast').classList.remove('on'); break;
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
      const jp = $('#as-jp').value.trim(), hrs = Math.max(0, Number($('#as-hours').value) || 0), 一覧 = 設定().工程の一覧 || [];
      if (!jp) { 知らせを出す('工程の名前を入れてください'); break; }
      const 同 = 一覧.find(l => l.名前 === jp); let 番 = 1, 号 = 同 ? 同.記号 : jp.slice(0, 2);
      while (!同 && 一覧.some(l => l.記号 === 号)) 号 = jp.slice(0, 1) + (++番);   // 記号は中の印。画面には出さない
      if (!同) 直す('EDITFLOW設定.json', [{ 道: ['工程の一覧'], 足す: { 記号: 号, 名前: jp, 英名: jp, 標準時間: hrs } }], '', { undo: false, 計算: false });
      工程を足す_({ 記号: 号, 名前: jp, 英名: 同 ? 同.英名 : jp, 見込み: hrs, 済: false }); break;
    }
    case 'prevMonth': ui.calMonth.m--; if (ui.calMonth.m < 0) { ui.calMonth.m = 11; ui.calMonth.y--; } 描く(); break;
    case 'nextMonth': ui.calMonth.m++; if (ui.calMonth.m > 11) { ui.calMonth.m = 0; ui.calMonth.y++; } 描く(); break;
    case 'thisMonth': ui.calMonth = null; 描く(); break;
    case 'dayShift': ui.日ずらし = Math.max(0, Math.min(20, Number(d.n))); 描く(); break;
    case 'shootDay': case 'gotoDay': 画面へ('today', Math.max(0, Math.min(20, 日差(今日(), d.d)))); break;
    case 'tlItem': { const x = 段取りの札(d.d, d.s, d.t); if (x) 札を開く(d.d, x); break; }
    case 'mlSave': 食事を保存('保存'); break;
    case 'mlNone': 食事を保存('なし'); break;
    case 'mlReset': 食事を保存('戻す'); break;
    case 'mlKind': { const t = document.getElementById('ml-text'); if (t) ui.下書き.字 = t.value; ui.下書き.種 = d.k; シートを描く(); break; }
    case 'shSave': 買い物を保存(false); break;
    case 'shDel': 買い物を保存(true); break;
    case 'tlNew': 予定を開く(d.d, null, '', d.c); break;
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
    case 'map': 地図を開く(d.q); break;
    case 'shot': { const 済 = (((メモ().撮影 || {})[d.f] || {}).消し込み || {})[d.id];
      直す('撮影メモ.json', [済 ? { 道: ['撮影', d.f, '消し込み', d.id], 消す: true } : { 道: ['撮影', d.f, '消し込み', d.id], 値: true, 作る: true }], `カット ${d.id} を${済 ? '戻した' : '消した'}`, { 計算: false }); break; }
    case 'checklist': ui.印 = { f: d.f, t: 'リマインダーへ入れている…' }; 描く();
      頼む('チェックリスト', { フォルダ: d.f }).then(r => { ui.印 = { f: d.f, t: r && r.ok ? (r.出力 || '').trim().split('\n').pop() : '失敗：' + ((r && (r.エラー || r.出力)) || '').trim().split('\n').pop() }; 描く(); }); break;
    case 'prefAlloc': { const w = Object.assign({}, 設定().割り振り || {}, { 割り振り方: d.m }); const c = document.getElementById('pref-cap');
      if (c && c.value) w['1日の作業の上限'] = Math.min(12, Math.max(2, Number(c.value)));
      直す('EDITFLOW設定.json', [{ 道: ['割り振り'], 値: w }], `割り振り方を「${d.m === 'ならす' ? '日ごとに均等' : '1本ずつ'}」にした`); シートを描く(); break; }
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
  const 入力中 = e.target.matches && e.target.matches('input,textarea,select');
  if (e.isComposing || e.keyCode === 229) return;   // 日本語の変換中・変換を確定する Enter（WebKit は 229 で来る）
  if (ui.pal.open) {
    if (e.key === 'Escape') { 命令窓を閉じる(); e.preventDefault(); }
    else if (e.key === 'ArrowDown') { ui.pal.idx++; 命令窓を描く(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { ui.pal.idx = Math.max(0, ui.pal.idx - 1); 命令窓を描く(); e.preventDefault(); }
    else if (e.key === 'Enter') { 命令を実行(ui.pal.idx); e.preventDefault(); }
    return;
  }
  if (e.key === 'Escape') { if (文脈.classList.contains('on')) 文脈を閉じる(); else if (ui.sheet) シートを閉じる(); else if (ui.右 || ui.詳細を開く) { ui.右 = null; ui.要から = false; ui.詳細を開く = false; 描く(); } return; }
  if (入力中) {
    if (e.key === 'Enter' && e.target.dataset.chg === 'note') { const u = 単位を探す(e.target.dataset.u); if (u) 指摘を足す(u, Number(e.target.dataset.v), e.target.value); }
    return;
  }
  if (e.metaKey && e.key === 'k') { 命令窓を開く(); e.preventDefault(); return; }   // メニューが無いとき（画面外）の予備
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('[role="button"],[role="checkbox"]')) { e.target.click(); e.preventDefault(); return; }
  if (ui.sheet || e.target.closest('button')) return;
  const us = 進行中();
  const ix = us.findIndex(u => u.id === ui.sel);
  if (e.key === ' ') { if (ui.view === 'projects' || ui.右 === 'pj') { 次の工程を済み(単位を探す(ui.sel)); e.preventDefault(); } }
  else if (e.key === 'ArrowDown' || e.key === 'j') { const u = us[Math.min(us.length - 1, ix + 1)]; if (u) { ui.sel = u.id; 描く(); } e.preventDefault(); }
  else if (e.key === 'ArrowUp' || e.key === 'k') { const u = us[Math.max(0, ix - 1)]; if (u) { ui.sel = u.id; 描く(); } e.preventDefault(); }
});
$('#palInput').addEventListener('input', e => { ui.pal.q = e.target.value; ui.pal.idx = 0; 命令窓を描く(); });

/* ═══ メニュー（「…」・＋・右クリック）═══ */
const 文脈 = document.createElement('div'); 文脈.className = 'ctx'; 文脈.setAttribute('role', 'menu'); document.body.appendChild(文脈);
let 文脈の品 = [], 文脈の元 = null;
/** 品：{t 字, i 絵, k キー, off 押せない訳, red 赤, f 動き}・'-' 区切り・{cap 説明の行}。元：押した釦（そこから開く） */
function 文脈を開く(x, y, 品, 元) {
  文脈の品 = 品; 文脈の元 = 元 || null;
  文脈.innerHTML = 品.map((p, i) => p === '-' ? '<hr>' : p.cap ? `<div class="cap">${p.cap}</div>` : `<button role="menuitem" class="${p.off ? 'off' : ''} ${p.red ? 'red' : ''}" data-ci="${i}" ${p.off ? `aria-disabled="true" title="${esc(p.off)}"` : ''}>${p.i ? 絵(p.i, 18) : '<span class="ic" style="width:18px"></span>'}<span>${esc(p.t)}</span>${p.k ? `<span class="k">${p.k}</span>` : ''}</button>`).join('');
  文脈.style.transition = 'none'; 文脈.classList.remove('on');
  const w = 文脈.offsetWidth, h = 文脈.offsetHeight, r = 元 && 元.getBoundingClientRect();
  if (r) { x = r.right - w; y = r.bottom + 6; if (r.left < innerWidth / 2 && r.width > 60) x = r.left; if (y + h > innerHeight - 8) y = r.top - h - 6; }
  const X = Math.max(8, Math.min(x, innerWidth - w - 8)), Y = Math.max(8, Math.min(y, innerHeight - h - 8));
  文脈.style.left = X + 'px'; 文脈.style.top = Y + 'px';
  文脈.style.setProperty('--ox', (r ? r.left + r.width / 2 - X : x - X) + 'px'); 文脈.style.setProperty('--oy', (r ? r.top + r.height / 2 - Y : y - Y) + 'px');
  文脈.getBoundingClientRect(); 文脈.style.transition = ''; 文脈.classList.add('on');
  document.body.classList.add('ctx-on');
}
function 文脈を閉じる() { 文脈.classList.remove('on'); 文脈の元 = null; document.body.classList.remove('ctx-on'); }
文脈.addEventListener('click', e => { const el = e.target.closest('[data-ci]'); if (!el) return; const p = 文脈の品[Number(el.dataset.ci)]; e.stopPropagation(); if (p.off) return; const 元 = 文脈の元; 文脈を閉じる(); p.f(元); });
let 閉じた時 = 0;
document.addEventListener('pointerdown', e => { 閉じた時 = 0; if (文脈.classList.contains('on') && !文脈.contains(e.target)) { 閉じた時 = Date.now(); 文脈を閉じる(); } }, true);
document.addEventListener('click', e => { if (閉じた時 && Date.now() - 閉じた時 < 700) { 閉じた時 = 0; e.stopPropagation(); e.preventDefault(); } }, true);
window.addEventListener('blur', 文脈を閉じる);
$('#main').addEventListener('scroll', () => { if (!狭い()) 文脈を閉じる(); }, { passive: true });

const 締切を直す = (id, u) => { ui.sel = u.id; ui.動かす[id] = true; if (ui.view !== 'today' || ui.右 === 'pj' || !要対応().some(x => x.q.id === id)) ui.右 = 'pj'; if (狭い()) ui.詳細を開く = true; 描く(); const e = document.getElementById('mv-d-' + id); if (e) e.scrollIntoView({ block: 'nearest' }); };
const 詳細へ = u => { ui.sel = u.id; ui.右 = 'pj'; ui.要から = 狭い() && ui.詳細を開く && ui.view === 'today'; if (狭い()) ui.詳細を開く = true; 描く(); };
/** 案件の操作（一覧の「…」・右クリックで共通） */
function 案件の品(u) {
  if (u.種 === '回を作る') return [{ t: 'この月の回を作る', i: '足す', f: () => 回を作る(u) }, ...(問題を探す(u.締切[0].id) ? 許可の品(u.締切[0].id) : []), '-', { t: '削除…', i: '消す', red: true, f: () => 削除を開く(u) }];
  const 次 = 工程(u).find(s => !s.済), k = 近い締切(u), 済 = 状態(u) === '納品済';
  if (済) return [{ t: '詳細', i: '右', f: () => 詳細へ(u) }, { t: '作業中に戻す', i: '戻す', f: () => 状態を変える(u, '作業中') }, '-', { t: '案件を削除…', i: '消す', red: true, f: () => 削除を開く(u) }];
  return [次 ? { t: `「${次.名前}」を完了`, i: '印', k: 'スペース', f: () => 次の工程を済み(u) } : null,
    k && k.id && !k.済 && u.締切.some(x => x.id === k.id) ? { t: `${k.種類}を提出済みにする`, i: '印', f: () => 渡した(u, k.種類) } : null,
    { t: '確認待ちにする', i: '待つ', f: () => 状態を変える(u, '確認待ち'), off: 状態(u) === '確認待ち' ? 'すでに確認待ちです' : '' }, '-',
    { t: '明日に回す', i: '明日', k: '⌘]', f: () => 明日に回す(u) },
    u.元.最優先 ? { t: '最優先を解除', i: '星', f: () => 最優先にする(u, false) } : { t: '最優先にする', i: '星', k: '⇧⌘P', f: () => 最優先にする(u, true) },
    k && u.締切.some(x => x.id === k.id && !x.済) ? { t: '締切を変更', i: '予定', f: () => 締切を直す(k.id, u) } : null,
    ...(k && k.id && !k.済 && k.日付 >= 今日() ? 許可の品(k.id) : []),
    { t: '編集…', i: '鉛筆', k: '⌘E', f: () => 設定を開く(u) }, '-',
    { t: '案件を削除…', i: '消す', red: true, f: () => 削除を開く(u) }].filter(Boolean);
}
function 工程の品(u, i) {
  const s = 工程(u)[i], n = 工程(u).length;
  return [{ t: s.済 ? '未完了に戻す' : '完了にする', i: s.済 ? '戻す' : '印', f: () => 工程を切り替える(u, i) }, '-',
    { t: '上へ', i: '上', f: () => 工程を動かす(u, i, -1), off: i ? '' : 'いちばん上です' }, { t: '下へ', i: '下', f: () => 工程を動かす(u, i, 1), off: i < n - 1 ? '' : 'いちばん下です' }, '-',
    { t: '工程を削除', i: '消す', red: true, f: () => 工程を消す(u, i) }];
}
/** 「…」と「＋」：押した釦の data-m で品を決める */
function 品を作る(d) {
  const u = d.u ? 単位を探す(d.u) : null, 選日 = 足す日(今日(), Math.max(0, Math.min(20, ui.日ずらし || 0)));
  switch (d.m) {
    case 'add': return [{ t: '新しい案件', i: '案件', k: '⌘N', f: 新しい案件を開く }, { t: '予定', i: '予定', f: () => 予定を開く(選日, null) }, { t: '作業', i: '時計', f: () => 作業を入れるを開く(選日) }];
    case 'top': return [{ t: '検索', i: '探す', f: 命令窓を開く }, { t: '今日の振り返り', i: '月', f: () => 画面へ('plan') }, { t: '取り消す', i: '戻す', f: () => 取り消す(true), off: 戻す列.length ? '' : '取り消せる操作はありません' }, '-', { t: '設定', i: '設定', f: () => シートを開く({ kind: 'prefs' }) }];
    case 'sync': { const p = P();
      if (iPhone) return [{ cap: `${S.同期誤り ? esc(S.同期誤り) : S.最後に読んだ ? `${hm(S.最後に読んだ)} に更新` : ''}${S.待ち.length ? `<br>Mac の取り込み待ち ${S.待ち.length}件` : ''}` }, { t: '更新', i: '回す', f: () => 読み直す(true) }, { t: '接続設定', i: '設定', f: () => シートを開く({ kind: 'phone' }) }];
      const 時 = s => s ? `${s.slice(0, 10) === 今日() ? '' : md(s) + ' '}${hm(時刻(s))}` : 'まだ';
      return [{ cap: `${ui.誤り ? `<span class="alert">${esc(ui.誤り)}</span><br>` : ''}計算 ${p ? 時(p.作成) : 'まだ'}・反映 ${時(最後の反映())}${S.同期 && S.同期.状態 ? `<br>iPhone ${esc(S.同期.状態)}` : ''}` },
        { t: '再計算', i: '回す', k: '⌘R', f: () => 計算(false), off: ui.計算中 ? '計算中です' : '' }, { t: 'カレンダーへ反映', i: '予定', k: '⇧⌘R', f: () => 計算(true), off: ui.計算中 ? '計算中です' : '' }, '-',
        { t: '取り消す', i: '戻す', k: '⌘Z', f: () => 取り消す(true), off: 戻す列.length ? '' : '取り消せる操作はありません' }]; }
    case 'gap': return [{ t: '作業を入れる', i: '時計', f: () => 作業を入れるを開く(d.d, d.s, d.e) }, { t: '予定を入れる', i: '予定', f: () => 予定を開く(d.d, null, d.s) }];
    case 'ev': { const x = 段取りの札(d.d, d.s, d.t); if (!x) return null; const w = x.種 === '作業' && x.ラベル ? 作業の単位(x.ラベル) : null;
      const 開 = { t: w ? '時刻を変更…' : '編集…', i: w ? '時計' : '鉛筆', f: () => 札を開く(d.d, x) };
      if (w) return [{ t: '案件の詳細', i: '案件', f: () => 詳細へ(w) }, 開, x.固定 ? { t: '固定を解除', i: '戻す', f: () => { 作業を開く(d.d, x); 作業を固定する(true); } } : null, '-', { t: 'この作業を削除', i: '消す', red: true, f: () => { 作業を開く(d.d, x); 作業を消す(); } }].filter(Boolean);
      return [開, x.場所 ? { t: '地図を開く', i: '右', f: () => 地図を開く(x.場所) } : null, '-', x.繰り返し ? { t: '削除…', i: '消す', red: true, f: () => 札を開く(d.d, x) } : { t: '予定を削除', i: '消す', red: true, f: () => { if (confirm(`「${x.元題}」をカレンダーから削除しますか？`)) 予定を消す({ 予定表: x.予定表, 題: x.元題, 始: x.始, 終: x.終 }); } }].filter(Boolean); }
    case 'pj': case 'round': case 'done': return u && 案件の品(u);
    case 'todo': { const k = u && u.締切.find(k => k.id === d.id); return [k ? { t: '提出済みにする', i: '印', f: () => 渡した(u, k.種類) } : null, k ? { t: '締切を変更', i: '予定', f: () => { ui.動かす[d.id] = true; 描く(); } } : null, ...(k && k.日付 >= 今日() ? 許可の品(d.id) : []), { t: '案件の詳細', i: '案件', f: () => 詳細へ(u) }, '-', { t: '案件を削除…', i: '消す', red: true, f: () => 削除を開く(u) }].filter(Boolean); }
    case 'dl': return [{ t: '提出済みにする', i: '印', f: () => 渡した(u, d.k) }, { t: '締切を変更', i: '予定', f: () => 締切を直す(d.id, u) }, ...((u.締切.find(x => x.id === d.id) || {}).日付 >= 今日() ? 許可の品(d.id) : [])];
    case 'step': return [{ t: '工程を追加…', i: '足す', k: '⌘T', f: () => シートを開く({ kind: 'addstep', u: u.id, mode: 'lib' }) }, { t: 'ひな形から入れる…', i: '組', f: () => シートを開く({ kind: 'preset', u: u.id }) }, { t: 'ひな形として保存…', i: '鉛筆', f: () => ひな形にする(u), off: 工程(u).length ? '' : '工程がありません' }];
    case 'shiso': return [{ t: 'この回を削除', i: '消す', red: true, f: () => 回を外す(d.id, d.n) }];
    case 'shoot': { const x = (P().撮影 || []).find(x => x.元の始 === d.s && x.題 === d.t); if (!x) return null; const y = 今日の段取り(d.d).find(y => y.始 === x.元の始 && y.元題 === x.題);
      return [y ? { t: '編集…', i: '鉛筆', f: () => 予定を開く(d.d, y) } : null, x.場所 ? { t: '地図を開く', i: '右', f: () => 地図を開く(String(x.場所)) } : null, { t: '削除…', i: '消す', red: true, f: () => 撮影を消す(d.s, d.t) }].filter(Boolean); }
  }
  return null;
}
document.addEventListener('contextmenu', e => {
  const t = e.target.closest('[data-ctx]'); if (!t) return;
  e.preventDefault();
  const u = 単位を探す(t.dataset.u), i = Number(t.dataset.i); if (!u) return;
  文脈を開く(e.clientX, e.clientY, t.dataset.ctx === 'step' && 工程(u)[i] ? 工程の品(u, i) : 案件の品(u));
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

/* ═══ 外観（ライト・ダーク）═══ */
function 今の見た目() {
  if (window.__EF_見た目) return window.__EF_見た目;
  if (iPhone) return 端末.get('EF_見た目') || '明るい';
  return 設定().見た目 || '黒';
}
function 見た目を当てる() {
  const t = 今の見た目();
  document.documentElement.dataset.theme = t === '明るい' ? 'light' : 'dark';
  document.querySelectorAll('meta[name="theme-color"]').forEach(m => { m.content = t === '明るい' ? '#ffffff' : '#15171d'; });   // 外観はアプリの設定で決まるので、端末の表示に関わらず同じ色にする
  if (Mac) 頼む('見た目', { 明るい: t === '明るい' });
}
function 見た目を選ぶ(t) {
  if (iPhone) 端末.set('EF_見た目', t);
  else 直す('EDITFLOW設定.json', [{ 道: ['見た目'], 値: t }], `外観を${t === '黒' ? 'ダーク' : 'ライト'}にした`, { 計算: false });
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
  if (名 === '画面:calendar' && ui.暦の形 === '見通し') ui.暦の形 = '週';   // メニューの「見通し」のあとで「予定」を選んだら、週へ戻す
  if (名.startsWith('画面:')) return 画面へ(名.slice(3));
  if (名.startsWith('見た目:')) return 見た目を選ぶ(名.slice(4));
  const 表 = {
    設定: () => シートを開く({ kind: 'prefs' }), 新しい案件: 新しい案件を開く, 命令窓: 命令窓を開く, 読み直す: () => 読み直す(true),
    取り消す, やり直す, 次の工程を済み: () => 次の工程を済み(u), 工程を足す: () => u && シートを開く({ kind: 'addstep', u: u.id, mode: 'lib' }),
    明日に回す: () => 明日に回す(u), 明日へ送る: () => 明日に回す(u), 最優先: () => 最優先にする(u, true), 時間外を許可: () => { const k = u && 開いた締切(u)[0]; if (!k) return 知らせを出す(u ? 'これからの納期がありません' : '先に案件を選んでください'); const x = 許可の選択(k.id)[0]; if (x) 時間外を許可(k.id, x[0]); else 知らせを出す('割り振れる時間がありません'); }, 案件の設定: () => u && 設定を開く(u),
    前の案件: () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' })), 次の案件: () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' })),
    計算し直す: () => 計算(false), 反映: () => 計算(true), 詳細の欄: () => { ui.詳細 = !ui.詳細; 描く(); },
    小窓: () => { 直す('EDITFLOW設定.json', [{ 道: ['メニューバーに出す'], 値: 設定().メニューバーに出す === false }], 'メニューバーの小窓を切り替えた', { 計算: false }); 小窓を送る(); }
  };
  (表[名] || (() => 知らせを出す('知らない命令：' + 名)))();
};

/* ═══ 画面外の書き出し・通しの試し ═══ */
EF.読めたか = () => S.読めた;
EF.書き出しの場面 = 名 => {
  document.body.classList.add('書き出し'); ui.動かす = {};
  命令窓を閉じる(); シートを閉じる();
  const 版のある = 単位().find(u => 版(u).length) || 単位().find(u => 工程(u).length) || 単位()[0];
  if (版のある) ui.sel = 版のある.id;
  const [v, 添] = 名.split('-');
  if (v === 'phone' && 添 === 'edit') { const u = 単位を探す(ui.sel); ui.view = 'projects'; if (u) 次の工程を済み(u); setTimeout(描く, 300); return true; }
  ui.右 = null; ui.要から = false; 文脈を閉じる();
  if (v === 'detail') { ui.view = 'projects'; ui.詳細を開く = true; 描く(); return true; }
  if (v === 'todo') { ui.view = 'today'; ui.詳細を開く = true; 描く(); return true; }
  if (v === 'menu') { ui.view = 'projects'; ui.詳細を開く = false; 描く(); document.querySelector('#main [data-act="more"][data-m="pj"]').click(); return true; }
  if (v === 'put') { ui.view = 'today'; 描く(); 作業を入れるを開く(足す日(今日(), 1)); return true; }
  if (v === 'month' || v === 'weeks') { ui.暦の形 = v === 'month' ? '月' : '見通し'; ui.詳細を開く = false; ui.view = 'calendar'; 描く(); return true; }
  ui.暦の形 = '週';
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
  if (v === 'today' && 添 === 'move') { const q = (P().問題 || [])[0]; if (q) ui.動かす[q.id] = true; }
  ui.view = 画面[v] ? v : 前の名[v] ? 前の名[v][0] : 'today'; 描く();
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
        if (b.top < innerHeight && b.bottom > 0 && 上 && !(上 === el || el.contains(上) || 上.contains(el) || 上.closest('.tl-item,.cal-l,.g-track,.gd') === el.closest('.tl-item,.cal-l,.g-track,.gd'))) {
          const 覆 = 上.closest('#detail,#sheet,#palette,.sheet,.overlay,.ctx,.nav'); if (覆 && !覆.contains(el)) continue;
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
  if (document.getElementById('sheet').classList.contains('on') || document.getElementById('palette').classList.contains('on')) return 狭い() ? 844 : 940;
  const m = document.getElementById('main'), d = document.getElementById('detail'); m.scrollTop = 0;
  return 狭い() ? Math.max(844, m.scrollHeight + 64) : Math.max(900, m.scrollHeight + 20, d ? d.scrollHeight : 0); };
EF.試しの結果 = null;
/* ボタンを実際に押して確かめる（写しのデータで。EDITFLOW_TEST=buttons） */
EF.ボタンで試す = async () => {
  const 行 = []; let よい = true;
  const 報 = (ok, s) => { 行.push((ok ? '○ ' : '× ') + s); if (!ok) よい = false; };
  const 寝る = ms => new Promise(r => setTimeout(r, ms));
  const 待つ = async () => { await 寝る(250); for (let i = 0; i < 400; i++) { if (!未確認.length) break; await 寝る(150); } };
  const 押す = async (sel, 名) => { const b = document.querySelector(sel); if (!b) throw new Error((名 || sel) + ' のボタンが画面に無い'); if (b.disabled) throw new Error((名 || sel) + ' が押せない（disabled）'); b.click(); await 待つ(); };
  const 選ぶ = async (sel, 品, 名) => { await 押す(sel, 名); const b = [...文脈.querySelectorAll('button')].find(b => b.textContent.includes(品)); if (!文脈.classList.contains('on') || !b) throw new Error(`${名 || sel} のメニューに「${品}」が無い`); b.click(); await 待つ(); };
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
  const 開く = (v, u) => { if (u) ui.sel = u.id; ui.view = v; ui.右 = null; ui.要から = false; ui.詳細を開く = true; 描く(); };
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
    const 問 = (P().問題 || []).find(q => 案().some(u => u.締切.some(k => k.id === q.id && !k.済))); if (!問) return 報(false, '場面が無い：間に合わない欄に案件の締切が無い');
    const u = 案().find(u => u.締切.some(k => k.id === 問.id)), k = u.締切.find(k => k.id === 問.id);
    開く('today'); await 選ぶ(`#detail [data-act="more"][data-m="todo"][data-id="${k.id}"]`, '締切を変更', '要対応の「…」');
    入れる(`mv-d-${k.id}`, 足す日(今日(), 30)); await 押す(`[data-act="moveDo"][data-id="${k.id}"]`, 'この日時に変更'); await 読む();
    報(単位を探す(u.id).締切.find(x => x.種類 === k.種類).日付 === 足す日(今日(), 30), '締切を変更');
    開く('today'); 報(!要対応().some(x => x.型 === '問題' && x.q.id === k.id), '締切を変えた案件は、計算を待たずに要対応から外れる');
    開く('projects', u); await 選ぶ(`#detail [data-act="more"][data-m="dl"][data-id="${k.id}"]`, '提出済み', '納期の「…」'); await 読む();
    報(!!単位を探す(u.id).締切.find(x => x.種類 === k.種類).済, '納期の「…」から提出済みにする');
    const 丸 = (開く('today'), document.querySelector('#detail [data-act="delivered"]'));
    if (丸) { const w = 単位を探す(丸.dataset.u); 丸.click(); await 待つ(); await 読む(); 報(w && 済か(単位を探す(w.id)) || w && !単位を探す(w.id).締切.some(x => !x.済 && x.種類 === 丸.dataset.k), '要対応の丸で提出済みにする'); 取り消す(); await 待つ(); await 読む(); }
    else 報(false, '要対応に提出済みの丸が無い');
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
  await 試す('作業を入れる', async () => {
    const d = 足す日(今日(), 2); 日を開く(d); const u = 入れられる案件(d)[0]; if (!u) throw new Error('入れられる案件が無い');
    const n = (u.元.固定 || []).length, 空の字 = () => (設定().作業しない時間 || []).map(x => `${x.日付} ${x.始}-${x.終}`).join(), 空の前 = 空の字(); 作業を入れるを開く(d, '14:00', '16:00'); await 待つ();
    await 押す(`[data-act="putPick"][data-p="${u.id}"]`, '案件を選ぶ'); await 押す('[data-act="putSave"]', '入れる'); await 読む();
    const f = (単位を探す(u.id).元.固定 || []).find(f => f.日付 === d && f.始 === '14:00'); 報((単位を探す(u.id).元.固定 || []).length === n + 1 && !!f, `空きに作業を入れる → ${JSON.stringify(f)}`);
    報(!(設定().作業しない時間 || []).some(x => x.日付 === d && x.始 < '16:00' && '14:00' < x.終), '作業を入れた分の空きが外れる');
    取り消す(); await 待つ(); await 読む(); 報((単位を探す(u.id).元.固定 || []).length === n && 空の字() === 空の前, '入れた作業を取り消す（空きも戻る）');
  });
  await 試す('予定の場所', async () => {
    // 今日は過ぎた時間を畳むので、夜に走らせると今日の札が無い。明日以降で選ぶ（2026-11-14）
    const d = Object.keys(P().日).find(d => d > 今日() && 今日の段取り(d).some(x => x.予定表 && x.場所));
    if (!d) return 報(false, '場面が無い：予定の場所：場所の入った予定が3週間に無い');
    const x = 今日の段取り(d).find(x => x.予定表 && x.場所); 日を開く(d);
    await 押す(`[data-act="tlItem"][data-d="${d}"][data-s="${x.始}"]`, '予定の札');
    報(document.getElementById('ev-place').value === x.場所 && Number(document.getElementById('ev-move').value) === (x.移動 || 0), `予定を開くと場所と移動が入っている → ${document.getElementById('ev-place').value}・${document.getElementById('ev-move').value}分`);
  });
  await 試す('作業を消す・縮める', async () => {
    const d = Object.keys(P().日).find(d => d > 今日() && 今日の段取り(d).some(x => x.種 === '作業' && x.ラベル && !x.固定 && (x.e - x.s) >= 2 * 3600000));
    if (!d) return 報(false, '場面が無い：作業を縮める：2時間以上の作業の札が無い');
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
    if (!d) return 報(false, '場面が無い：空きの札が3週間に無い');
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
    if (!d) return 報(false, '場面が無い：つかんで動かす：1時間以上の昼の作業の札が無い');
    const x = 今日の段取り(d).find(合う);
    ui.暦の形 = '週'; ui.日ずらし = 日差(今日(), d); 開く('calendar');
    const el = document.querySelector(`.tl-item[data-d="${d}"][data-s="${x.始}"]`); if (!el) throw new Error('作業の札が無い');
    const r = el.getBoundingClientRect(), 一 = Number(el.closest('.tl-body').dataset.hour);
    const 空きの前 = (設定().作業しない時間 || []).length;
    const 押 = (type, y) => document.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: r.left + 20, clientY: y, button: 0 }));
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: r.left + 20, clientY: r.top + 5, button: 0 }));
    押('pointermove', r.top + 5 + 一);
    // 計算はこの試しの間は動かさない（頭で空にしてある）。呼ばれたかどうかだけを数える
    const 元の計算 = 計算; let 呼 = 0; 計算 = async () => { 呼++; };
    押('pointerup', r.top + 5 + 一); await 待つ(); 計算 = 元の計算;
    報(!ui.sheet && !引き.札 && 呼 > 0, `動かした後に、小窓が残らず組み直しが始まる（${呼}回）`);
    await 読む();
    const u = 作業の単位(x.ラベル), 新始 = 時分(new Date(x.s.getTime() + 3600000));
    報(u && (u.元.固定 || []).some(f => f.日付 === d && f.始 === 新始), `作業の札を1時間下へ動かす → 固定 ${JSON.stringify((u && u.元.固定 || []).slice(-1))}`);
    報((設定().作業しない時間 || []).length === 空きの前, `動かしたときは、元の時間を空きにしない（空き ${空きの前}→${(設定().作業しない時間 || []).length}件）`);
  });
  await 試す('時間外の許可と取り消し', async () => {
    const q = (P().問題 || []).find(q => q.時間外 > 0 || q.深夜 > 0); if (!q) return 報(false, '場面が無い：時間外の要る締切が無い');
    const 行 = 段 => `#detail .td [data-act="otSet"][data-id="${q.id}"][data-k="${段}"]`, 段々 = 許可の選択(q.id).map(x => x[0]);
    if (許可の段(q.id)) { 時間外を許可(q.id, ''); await 待つ(); await 読む(); }
    for (const 段 of 許可の選択(q.id).map(x => x[0]).reverse()) {
      開く('today'); await 押す(行(段), `要対応の許可（${段}まで）`); await 読む(); 報(許可の段(q.id) === 段, `要対応から「${段}」まで許可 → ${許可の段(q.id) || 'なし'}`);
      取り消す(true); await 待つ(); await 読む(); 報(許可の段(q.id) === '', `⌘Z で許可が戻る → ${許可の段(q.id) || 'なし'}`);
    }
    const u = 単位().find(u => u.締切.some(k => k.id === q.id));
    for (const 段 of ['深夜', '時間外', '']) { 開く('projects', u); await 押す(`#detail .kv.ot [data-act="otSet"][data-id="${q.id}"][data-k="${段}"]`, `詳細の時間外（${段 || '許可しない'}）`); await 読む(); 報(許可の段(q.id) === 段, `詳細の「時間外」を ${段 || '許可しない'} に → ${許可の段(q.id) || 'なし'}`); }
  });
  await 試す('今日へ戻る', async () => {
    開く('today'); ui.日ずらし = 3; 描く(); await 押す('#nav [data-act="view"][data-v="today"]', '「今日」'); 報((ui.日ずらし || 0) === 0 && document.querySelector('h1').innerText.includes(月日(今日())), '別の日を見ていても「今日」で今日へ戻る');
  });
  await 試す('定例の締切を変更', async () => {
    const u = 単位().find(u => u.種 === '回を作る'); if (!u) return 報(false, '場面が無い：まだ作っていない定例の月が無い');
    const 日 = 足す日(u.締切[0].日付, -2), id = u.締切[0].id;
    開く('projects', u); await 選ぶ(`#detail [data-act="more"][data-m="dl"]`, '締切を変更', '定例の納期の「…」'); 入れる(`mv-d-${id}`, 日); await 押す(`[data-act="moveDo"][data-id="${id}"]`, '変更'); await 読む();
    const 後 = 単位().find(x => x.締切.some(k => k.id === id)); 報(後 && 後.締切[0].日付 === 日 && 後.元.動かした === true, `定例の月だけ締切を動かす → ${後 && 後.締切[0].日付}`);
    取り消す(true); await 待つ(); await 読む();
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
      開く('projects', g); await 選ぶ(`#main [data-act="more"][data-u="${g.id}"]`, '削除', '定例の先の月の「…」');
      報(ui.sheet && ui.sheet.kind === 'delete' && document.querySelectorAll('.del-choice').length === (定.length > 2 ? 2 : 1), `削除の画面に選択肢が ${document.querySelectorAll('.del-choice').length}つ`);
      await 押す('[data-act="delDo"][data-r="この月"]', 'この月だけ削除'); await 読む();
      報(!単位を探す(g.id) && 単位を探す(h.id), `${g.名前} だけ削除 → ${単位を探す(g.id) ? '残った' : '消えた'}・ほかの月は残る`);
      開く('today'); await 押す('[data-act="prefs"]', '⚙ 設定'); const 番 = 削除した項目().findIndex(x => x.種 === '定例の月' && x.回.月 === (g.月 || g.元.月)); await 押す(`[data-act="delBack"][data-i="${番}"]`, '削除した項目の「戻す」'); await 読む();
      報(!!単位を探す(g.id) && 数() === n, `設定から戻す → 定例 ${数()}件（もと ${n}件）`); シートを閉じる();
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
    開く('projects', u); await 選ぶ(`#main [data-act="more"][data-u="${u.id}"]`, '削除', '案件の一覧の「…」'); await 押す('[data-act="delDo"]', 'この案件を削除'); await 読む();
    報(!単位を探す(u.id) && A().案件.length === 数案 - 1, `案件を削除 → ${数案}→${A().案件.length}`);
    const i = 削除した項目().findIndex(x => x.名 === u.名前); 削除を戻す(i); await 待つ(); await 読む();
    報(!!単位を探す(u.id) && !削除した項目().some(x => x.名 === u.名前), '削除した項目から案件を戻す');
    // カレンダーの予定：本物のカレンダーは触らず、頼みの中身だけを見る
    const 元の頼む = 頼む; const 頼み = []; 頼む = async (種, 中) => { if (種 === '予定') { 頼み.push(中); return { ok: true }; } return 元の頼む(種, 中); };
    try {
      const d = Object.keys(P().日).find(d => d > 今日() && 今日の段取り(d).some(x => x.予定表)), x = 今日の段取り(d).find(x => x.予定表);
      日を開く(d); await 押す(`[data-act="tlItem"][data-d="${d}"][data-s="${x.始}"]`, '予定の札'); await 押す('[data-act="evDel"]', 'この予定を削除');
      報(頼み.length === 1 && 頼み[0].操作 === '消す' && 頼み[0].元.題 === x.元題 && !頼み[0].以降 && !今日の段取り(d).some(y => y.始 === x.始 && y.元題 === x.元題), `予定を削除 → 頼み ${頼み[0] && 頼み[0].元.題}・画面から${今日の段取り(d).some(y => y.始 === x.始 && y.元題 === x.元題) ? '残った' : '消えた'}`);
      const 撮 = (P().撮影 || []).length; if (撮) { 開く('shoot'); await 選ぶ('#main [data-act="more"][data-m="shoot"]', '削除', '撮影の「…」'); 報(頼み.length === 2 && P().撮影.length === 撮 - 1, `撮影の一覧から削除 → ${撮}→${P().撮影.length}`); }
    } finally { 頼む = 元の頼む; }
    const d2 = Object.keys(P().日).find(d => d > 今日() && 今日の段取り(d).some(x => x.入れない鍵 && x.予定の種 === '運動'));
    if (d2) { const x = 今日の段取り(d2).find(x => x.入れない鍵 && x.予定の種 === '運動'); 日を開く(d2); await 押す(`[data-act="tlItem"][data-d="${d2}"][data-s="${x.始}"]`, '運動の札'); await 押す('[data-act="autoDel"]', 'この日の予定から削除'); await 読む();
      報(!!(設定().カレンダーで消した || {})[x.入れない鍵], `運動を削除 → ${x.入れない鍵}`); }
    else 報(false, '運動の札が3週間に無い');
  });
  // 中の値でなく、画面の行が消えたかを見る（2026-12-28 「削除しました」と出ても行が残っていた）
  await 試す('画面の行が消える', async () => {
    for (const [名, 当] of [['昼食', x => x.食事 === '昼'], ['夕食', x => x.食事 === '夜'], ['買い物', x => x.買い物 || x.予定の種 === '買い物'], ['作り置き', x => x.予定の種 === '作り置き'], ['運動', x => x.予定の種 === '運動'], ['作業', x => x.種 === '作業' && x.ラベル]]) {
      const d = Object.keys(P().日).find(d => d >= 今日() && 今日の段取り(d).some(x => 当(x) && x.s > 今())); if (!d) { 報(false, `場面が無い：${名}の行が3週間に無い`); continue; }
      const x = 今日の段取り(d).find(x => 当(x) && x.s > 今()), 行 = () => [...document.querySelectorAll('#main .day [data-act="tlItem"]')].find(e => e.dataset.d === d && e.dataset.t === x.題 && e.dataset.s === x.始);
      日を開く(d); if (!行()) throw new Error(`${名} ${d} の行が画面に無い`); 行().click(); await 待つ();
      await 押す('[data-act="mlNone"],[data-act="autoDel"],[data-act="wkFree"],[data-act="shDel"]', 名 + 'の削除'); const 直 = !!行(), 言 = $('#toast').textContent; await 読む(); const 後 = !!行();
      報(!直 && !後 && /削除しました/.test(言), `${名} ${mdw(d)} を削除 → 画面の行 直後 ${直 ? '残った' : '消えた'}・読み直し後 ${後 ? '残った' : '消えた'}・知らせ「${言}」`);
      取り消す(); await 待つ(); await 読む(); 日を開く(d); 報(!!行(), `${名}の削除を戻すと、行も戻る`);
    }
  });
  await 試す('撮影完了', async () => {
    const u = 案().find(u => u.元.状態 === '撮影前' && 工程(u).some(x => 記号(x) === 'SH'));
    if (!u) return 報(false, '場面が無い：撮影完了：撮影前で撮影の工程がある案件が無い');
    撮影完了(u); await 待つ(); await 読む();
    報(元(u.id).状態 === '作業中' && 工程(単位を探す(u.id)).filter(x => 記号(x) === 'SH').every(x => x.済), `撮影完了 → 状態 ${元(u.id).状態}`);
  });
  EF.試しの結果 = 行.join('\n') + (よい ? '\n全部よい' : '');
};
EF.通しで試す = async () => {
  const 行 = []; let よい = true;
  const 報 = (ok, s) => { 行.push((ok ? '○ ' : '× ') + s); if (!ok) よい = false; };
  const 待つ = async () => { let 静 = 0; for (let i = 0; i < 600; i++) { await new Promise(r => setTimeout(r, 500)); 静 = !ui.計算中 && !ui.未計算 && !未確認.length ? 静 + 1 : 0; if (静 > 1) return; } };   // 計算の終わりと読み直しの間に値を見ないよう、2回続けて静かになるまで待つ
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
    // 時間外：許可 → エンジンが割り振る → 取り消す → 外れる（2026-12-28）
    const 長 = (P().問題 || []).find(q => q.id === '試しの長い案件:納期');
    if (!長) 報(false, '場面が無い：試しの長い案件（場面を仕込む.py を先に通す）');
    else {
      const 時 = 種 => Object.values(P().日).flatMap(v => v.割当).filter(x => x.名前 === '試しの長い案件' && x.種類 === 種).reduce((a, x) => a + (時刻(x.終) - 時刻(x.始)) / 3600000, 0);
      報(時('外') === 0 && 時('深夜') === 0, `許可の前：時間外 ${時('外')}・深夜 ${時('深夜')}`);
      時間外を許可(長.id, '時間外'); await 待つ(); 報(時('外') > 0 && 時('深夜') === 0, `「時間外だけ」を許可 → 時間外 ${時('外')}・深夜 ${時('深夜')}`);
      時間外を許可(長.id, '深夜'); await 待つ(); 報(時('外') > 0 && 時('深夜') > 0, `「深夜まで」を許可 → 時間外 ${時('外')}・深夜 ${時('深夜')}`);
      取り消す(true); await 待つ(); 報(時('外') > 0 && 時('深夜') === 0, `⌘Z → 時間外 ${時('外')}・深夜 ${時('深夜')}（深夜だけ外れるはず）`);
      時間外を許可(長.id, ''); await 待つ(); 報(時('外') === 0 && 時('深夜') === 0, `「許可しない」→ 時間外 ${時('外')}・深夜 ${時('深夜')}`);
    }
    const a = A(); 報(Object.keys(a)[0] === '_説明' && 'フォルダ' in a.案件[0], `編集案件.json のキーの並び・説明が残る（${Object.keys(a).join(',')}）`);
  } catch (e) { 報(false, '止まった：' + e.message); }
  EF.試しの結果 = 行.join('\n') + (よい ? '\n全部よい' : '');
};

読み直す(true);
