/* 国债收益率曲线月度数据抓取（GitHub Actions 每月月初自动运行）
 * 数据源：中国债券信息网「保险合同准备金计量基准」接口（bxjInit 页面）
 *   GET https://yield.chinabond.com.cn/cbweb-mn/xy/init?gzr=<YYYY-MM-DD>&csz=<工作日数>
 *   csz=1 即即期（1个工作日均值）；csz=750/60 即官方 750/60 工作日移动平均；
 *   返回 [{seriesData:[[期限年,利率%]×3651], worktime, ...}]，0~50Y 细网格，整数年全齐。
 * 生成 treasury_curves.json：上年末(ly) + 报告年内各月末 的 11 项关键期限
 *   （整数年直取 + 区间整数年算术平均，与报告内 pcKeyValues/CB_* 口径完全一致）。
 * ★ 时点口径：月末若非工作日，回溯到该月最后一个工作日；gzr 与 date 标签都用该工作日
 *   （即期/750/60 三表同一评估日；中债对非工作日返回的曲线与最后工作日完全相同，但 worktime 回显请求日期，故必须自行回溯）。
 * 报告端 fetch raw.githubusercontent.com/.../treasury_curves.json（CORS:*）→ curveBlocksToCURVES。
 * 运行：node update_treasury.mjs（无任何第三方依赖）
 */
import fs from 'node:fs';

const CB_XY = 'https://yield.chinabond.com.cn/cbweb-mn/xy/init?gzr={d}&csz={w}';
const CB_CHECK = 'https://yield.chinabond.com.cn/cbweb-mn/yc/checkWorkTime?worktime={d}';
const CURVES = [
  { csz: 1,   name: '即期国债收益率曲线' },
  { csz: 750, name: '750日移动平均（750MA）' },
  { csz: 60,  name: '60日移动平均（60MA）' }
];
const KEYS   = ['1Y','5Y','10Y','15Y','20Y','30Y','50Y','1-10Y','1-15Y','1-20Y','21-40Y'];
const LABELS = ['1Y','5Y','10Y','15Y','20Y','30Y','50Y','1-10Y平均','1-15Y平均','1-20Y平均','21-40Y平均'];
const MAX_RATE = 8.0;

function beijingNow() {
  return new Date(Date.now() + 8 * 3600 * 1000);   // UTC+8
}
/* 最新完整自然月（月初运行即上一个自然月）＝报告期 */
function reportPeriod() {
  const d = beijingNow();
  let y = d.getUTCFullYear(), m = d.getUTCMonth();          // getUTCMonth: 0=1月 → 传入时即"上个月"
  if (m === 0) { y -= 1; m = 12; }
  return { y, m };
}
function monthEnd(y, m) {                                    // m: 1..12
  return new Date(Date.UTC(y, m, 0));                        // UTC 月末（与报告端一致）
}
function iso(d) {
  return d.toISOString().slice(0, 10);
}
/* 中债工作日判断：checkWorkTime 返回 "false"=非工作日、空串=工作日；
   接口不可达时用本地周几兜底（仅周末，法定节假日以中债接口为准）。 */
async function isWorkday(dateStr) {
  try {
    const r = await fetch(CB_CHECK.replace('{d}', dateStr), {
      method: 'POST', headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(15000)
    });
    const t = (await r.text()).trim();
    if (t === 'false') return false;
    if (t === '') return true;
  } catch (e) { /* 接口失败走本地兜底 */ }
  const wd = new Date(dateStr + 'T00:00:00Z').getUTCDay();
  return wd !== 0 && wd !== 6;
}
/* 月末回溯：从给定日期往前找到最后一个工作日（最多回溯 12 天，覆盖长假）。
   返回该工作日的 YYYY-MM-DD，用作 gzr 请求参数与 date 标签。 */
async function lastWorkday(dateStr) {
  let d = new Date(dateStr + 'T00:00:00Z');
  for (let i = 0; i < 12; i++) {
    const s = iso(d);
    if (await isWorkday(s)) return s;
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return dateStr; // 极端情况兜底
}
async function fetchIntYears(dateStr, csz, retries = 4) {
  const url = CB_XY.replace('{d}', dateStr).replace('{w}', csz);
  for (let i = 0; i < retries; i++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const o = JSON.parse(await r.text());
      const sd = o && o[0] && Array.isArray(o[0].seriesData) ? o[0].seriesData : null;
      if (!sd || sd.length < 100) throw new Error('seriesData too small');
      const m = {};
      for (const p of sd) {
        const x = p[0];
        if (Number.isInteger(x) && x >= 1 && x <= 50) {
          const v = parseFloat(p[1]);
          if (isFinite(v) && v >= 0 && v <= MAX_RATE) m[x] = v;
        }
      }
      return m;
    } catch (e) {
      console.log(`  retry ${i + 1}/${retries} ${dateStr} csz=${csz}: ${String(e).slice(0, 90)}`);
      await new Promise(r => setTimeout(r, 3000));
    }
  }
  return null;
}
/* 11 项关键期限：与报告 CB 星号块 / pcKeyValues 口径一致（仅整数年） */
function keyValues(m) {
  if (!m) return null;
  const out = {};
  for (const k of ['1Y','5Y','10Y','15Y','20Y','30Y','50Y']) out[k] = (m[parseInt(k, 10)] === undefined) ? null : m[parseInt(k, 10)];
  const avg = (lo, hi) => {
    let s = 0, c = 0;
    for (let i = lo; i <= hi; i++) { const v = m[i]; if (v !== undefined && isFinite(v)) { s += v; c++; } }
    return c > 0 ? Math.round((s / c) * 1e8) / 1e8 : null;
  };
  out['1-10Y'] = avg(1, 10);
  out['1-15Y'] = avg(1, 15);
  out['1-20Y'] = avg(1, 20);
  out['21-40Y'] = avg(21, 40);
  return out;
}
async function main() {
  const { y: rptY, m: rptM } = reportPeriod();
  // 上年末与各月末统一回溯到最后一个工作日（即期/750/60 三表同一评估日）
  const ly = await lastWorkday(`${rptY - 1}-12-31`);
  const dates = [];
  for (let m = 1; m <= rptM; m++) dates.push(await lastWorkday(iso(monthEnd(rptY, m))));
  console.log(`报告期 ${rptY}M${String(rptM).padStart(2, '0')}：上年末工作日 ${ly} + ${dates.length} 个月末工作日（${dates[0]} … ${dates[dates.length - 1]}）`);

  const allDates = [ly, ...dates];
  const store = {};   // date_csz → keys
  for (const d of allDates) {
    for (const c of CURVES) {
      const m = await fetchIntYears(d, c.csz);
      store[`${d}_${c.csz}`] = keyValues(m);
    }
    console.log(`  ${d} 完成`);
  }

  const blocks = CURVES.map(c => ({
    name: c.name,
    tenors: LABELS,
    rows: allDates.map(d => {
      const kv = store[`${d}_${c.csz}`];
      return {
        date: d,
        isLY: d === ly || undefined,
        isNow: d === dates[dates.length - 1] || undefined,
        vals: KEYS.map(k => kv ? kv[k] : null)
      };
    })
  }));

  const missing = [];
  for (const d of allDates) for (const c of CURVES) if (!store[`${d}_${c.csz}`]) missing.push(`${d}/csz=${c.csz}`);
  if (missing.length === allDates.length * CURVES.length) {
    console.error('全部抓取失败，不写文件（保留上一次数据）');
    process.exit(2);
  }
  if (missing.length) console.warn('WARN 部分时点缺失（对应 vals 为 null）：\n  ' + missing.join('\n  '));

  const out = {
    meta: {
      source: '中国债券信息网 保险合同准备金计量基准（bxjInit → xy/init，csz=1/750/60）',
      generated: beijingNow().toISOString().replace('T', ' ').slice(0, 16) + ' (UTC+8)',
      reportPeriod: `${rptY}M${String(rptM).padStart(2, '0')}`,
      lastYearEnd: ly,
      dates: allDates,
      keys: KEYS
    },
    blocks
  };
  fs.writeFileSync('treasury_curves.json', JSON.stringify(out), 'utf8');
  console.log('OK 已写入 treasury_curves.json，blocks=' + blocks.length + ' 时点=' + allDates.length);
}
main().catch(e => { console.error(e); process.exit(1); });
