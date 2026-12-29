// 每日全市場行情抓取（給 GitHub Actions 用，也可以在電腦上手動執行）
// 用法：node tools/fetch-days.js [補抓月數，預設 1] [輸出資料夾，預設 data/days]
// 每個交易日存一個檔案 data/days/YYYY-MM-DD.json：
//   { date, twse:{代號:[開,高,低,收,張數,當天除權息X]}, tpex:{代號:[開,高,低,收,張數,隔天除權息]} }
// data/days/index.json 記錄有哪些日子、哪些日子休市。只放公開的收盤行情，沒有任何個人資料。
// 證交所、櫃買中心約每 5 秒 3 次就會暫時封鎖 IP，所以每次請求間隔 2.5 秒。
const fs = require('fs'), path = require('path');
const months = Math.max(1, Math.min(14, parseInt(process.argv[2] || '1', 10) || 1));
const dir = path.resolve(process.argv[3] || path.join(__dirname, '..', 'data', 'days'));
const GAP = 2500, KEEP_MONTHS = 14;
const CODE_OK = /^(\d{4}|00\d{3,4}[A-Z]?)$/;          // 一般股票與 ETF；權證、牛熊證不收
const H = { 'user-agent': 'Mozilla/5.0 (StockScannerDaily)', accept: 'application/json' };

const sleep = ms => new Promise(r => setTimeout(r, ms));
const num = s => { const v = parseFloat(String(s ?? '').replace(/,/g, '')); return Number.isFinite(v) ? v : NaN; };
const tpeNow = () => new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Taipei' });
let last = 0;
// [2026-12-29 Muse 修改] 櫃買中心 12/28 整天 timeout/HTTP 525，單次請求失敗就整天缺資料。
// 改成最多試 3 次（間隔拉長），timeout 拉到 90 秒（櫃買 OpenAPI 實測要 45 秒）。
async function getJson(url, tries = 3) {
  let err;
  for (let i = 0; i < tries; i++) {
    const w = last + GAP - Date.now(); if (w > 0) await sleep(w);
    try {
      const r = await fetch(url, { headers: H, signal: AbortSignal.timeout(90000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const t = await r.text();
      try { return JSON.parse(t); } catch { throw new Error('不是 JSON（可能被暫時封鎖）'); }
    } catch (e) {
      err = e;
      if (/HTTP 403/.test(e.message)) break;          // 被封鎖就不要一直打
      if (i < tries - 1) await sleep(5000 * (i + 1) * (i + 1));
    } finally { last = Date.now(); }
  }
  throw err;
}
function row(o, h, l, c, sh, flag) {
  const p = v => v > 0 ? v : c;
  return [p(o), p(h), p(l), c, Math.round(sh / 1000) || 0, flag ? 1 : 0];
}
async function twse(date) {
  const d = await getJson(`https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?date=${date.replace(/-/g, '')}&type=ALL&response=json`);
  const out = {};
  if (d.stat !== 'OK') return out;
  for (const t of d.tables || []) {
    if (!t.fields || String(t.fields[0]).trim() !== '證券代號' || !Array.isArray(t.data)) continue;
    for (const r of t.data) {
      const code = String(r[0]).trim(), c = num(r[8]);
      if (!CODE_OK.test(code) || !(c > 0)) continue;
      out[code] = row(num(r[5]), num(r[6]), num(r[7]), c, num(r[2]), /X/i.test(String(r[9] || '')));
    }
  }
  return out;
}
async function tpex(date) {
  try {
    const d = await getJson(`https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQuotes?date=${encodeURIComponent(date.replace(/-/g, '/'))}&id=&response=json`);
    const out = {};
    const t = (d.tables || [])[0];
    if (t && Array.isArray(t.data)) {
      for (const r of t.data) {
        const code = String(r[0]).trim(), c = num(r[2]), ref = num(r[16]);
        if (!CODE_OK.test(code) || !(c > 0)) continue;
        // 次日參考價 ≠ 今天收盤 ⇒ 隔天是除權息（或分割、減資）日
        out[code] = row(num(r[4]), num(r[5]), num(r[6]), c, num(r[8]), ref > 0 && Math.abs(ref / c - 1) > 0.0005);
      }
    }
    if (Object.keys(out).length) return out;
  } catch (e) { console.log(date, '櫃買 dailyQuotes 失敗（' + e.message + '），改試 OpenAPI'); }
  // [2026-12-29 Muse 修改] 備援：櫃買 OpenAPI 只有最新一個交易日，日期對得上才用；
  // 休市日時它會停在前一交易日，日期不符就回空，休市判定不受影響。
  const roc = String(+date.slice(0, 4) - 1911) + date.slice(5).replace('-', '');
  const rows = await getJson('https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes');
  const out = {};
  if (Array.isArray(rows)) {
    for (const r of rows) {
      if (String(r.Date) !== roc) continue;
      const code = String(r.SecuritiesCompanyCode || '').trim(), c = num(r.Close), ref = num(r.NextReferencePrice);
      if (!CODE_OK.test(code) || !(c > 0)) continue;
      out[code] = row(num(r.Open), num(r.High), num(r.Low), c, num(r.TradingShares), ref > 0 && Math.abs(ref / c - 1) > 0.0005);
    }
  }
  if (Object.keys(out).length) console.log(date, '櫃買改用 OpenAPI 備援');
  return out;
}
function weekdays(from, to) {
  const out = [], d = new Date(from + 'T12:00:00Z'), end = new Date(to + 'T12:00:00Z');
  for (; d <= end; d.setUTCDate(d.getUTCDate() + 1)) { const w = d.getUTCDay(); if (w && w < 6) out.push(d.toISOString().slice(0, 10)); }
  return out;
}

(async () => {
  fs.mkdirSync(dir, { recursive: true });
  const idxFile = path.join(dir, 'index.json');
  let index = { days: [], closed: [] };
  try { index = JSON.parse(fs.readFileSync(idxFile, 'utf8')); } catch { }
  const now = tpeNow(), today = now.slice(0, 10), hour = +now.slice(11, 13);
  const start = new Date(today + 'T12:00:00Z'); start.setUTCMonth(start.getUTCMonth() - (months - 1)); start.setUTCDate(1);
  const have = new Set(index.days), closed = new Set(index.closed);
  // [2026-12-19 Muse 修改] 補抓月數 >1 時，範圍內已有檔案也重抓合併（補上市 ETF 等舊缺漏）；
  // 每日排程 months=1 行為不變，只抓還沒有的日期。
  const todo = weekdays(start.toISOString().slice(0, 10), today).filter(d => !closed.has(d) && (months > 1 || !have.has(d)));
  console.log(`補抓 ${months} 個月，待抓 ${todo.length} 天（已有 ${have.size} 天、休市 ${closed.size} 天）`);
  let ok = 0, fail = 0;
  for (const date of todo) {
    try {
      const a = await twse(date), b = await tpex(date);
      const na = Object.keys(a).length, nb = Object.keys(b).length;
      if (!na && !nb) {
        // 今天 17 點前沒資料可能只是還沒公布，不記成休市
        if (date < today || hour >= 17) { closed.add(date); console.log(date, '休市'); }
        else console.log(date, '尚未公布');
        continue;
      }
      if (!na || !nb) { fail++; console.log(date, `資料不完整（上市 ${na}、上櫃 ${nb}），下次再抓`); continue; }
      // 重抓舊檔時與既有資料合併，新抓的為準，避免把舊檔獨有的代號洗掉
      let oldData = {};
      try { oldData = JSON.parse(fs.readFileSync(path.join(dir, date + '.json'), 'utf8')); } catch { }
      fs.writeFileSync(path.join(dir, date + '.json'),
        JSON.stringify({ date, twse: { ...(oldData.twse || {}), ...a }, tpex: { ...(oldData.tpex || {}), ...b } }));
      have.add(date); ok++;
      console.log(date, `上市 ${na} 檔、上櫃 ${nb} 檔`);
    } catch (e) { fail++; console.log(date, '失敗：' + e.message); if (/封鎖|HTTP 403/.test(e.message)) { console.log('被暫時封鎖，先停止，下次再接著抓'); break; } }
  }
  // 刪掉 14 個月前的資料
  const lim = new Date(today + 'T12:00:00Z'); lim.setUTCMonth(lim.getUTCMonth() - KEEP_MONTHS);
  const limS = lim.toISOString().slice(0, 10);
  for (const d of [...have]) if (d < limS) { have.delete(d); try { fs.unlinkSync(path.join(dir, d + '.json')); } catch { } }
  for (const d of [...closed]) if (d < limS) closed.delete(d);
  const out = { updated: now, days: [...have].sort(), closed: [...closed].sort() };
  // [2026-12-29 Muse 修改] 沒抓到新資料就不要只改 updated 時間戳存回去，
  // 不然 workflow 會 commit 一筆「每日行情」假裝有更新，失敗被蓋掉（12/28 就是這樣）。
  const changed = ok > 0 || JSON.stringify(out.closed) !== JSON.stringify([...(index.closed || [])].sort());
  if (changed) fs.writeFileSync(idxFile, JSON.stringify(out, null, 0));
  console.log(`完成：新增 ${ok} 天，失敗 ${fail} 天；共 ${out.days.length} 天`);
  // 有失敗就讓 workflow 變紅燈通知，不要再假裝 success（存檔步驟已設 always()，抓到的照樣 commit）
  if (fail > 0) { console.log('::warning::有 ' + fail + ' 天行情抓取失敗，下次排程會再補抓'); process.exitCode = 1; }
})().catch(e => { console.error(e); process.exit(1); });
