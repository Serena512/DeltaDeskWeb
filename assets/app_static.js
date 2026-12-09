"use strict";

const $ = (id) => document.getElementById(id);

const state = {
  role: sessionStorage.getItem("dd_role") || null,
  overview: null,
  companies: {},
  sectorsPayload: null,
  workflows: [],
  evo: null,
  activeTicker: "300308.SZ",
  activeVersion: null,
  marketCache: {},
  selectedRunId: null,
  govSubTab: "audit",
  loaded: false,
  pmStressScenario: "base",
  pmWeights: {},
  pmShowAnalystDetail: false,
  currentView: "overview",
  autoRefresh: true,
  refreshBusy: false,
};

function fmtBjTime(d = new Date()) {
  try { return d.toLocaleTimeString("zh-CN", { hour12: false, timeZone: "Asia/Shanghai" }); }
  catch (_) { return d.toTimeString().slice(0, 8); }
}

function updateAutoRefreshButtons() {
  const html = state.autoRefresh
    ? `<span class="live-dot"></span>自动刷新：开 (5s)`
    : `<span class="live-dot paused"></span>自动刷新：关`;
  ["btn-toggle-autorefresh-sec", "btn-toggle-autorefresh-mkt"].forEach(id => {
    const el = $(id);
    if (el) el.innerHTML = html;
  });
}

function toast(msg, isError = false) {
  const el = $("toast-bar");
  el.textContent = msg;
  el.className = "toast" + (isError ? " err" : "");
  el.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.hidden = true; }, 4200);
}

function fmtNum(v, digits = 2, suffix = "") {
  if (v === null || v === undefined || v === "N/A" || v === "N/M" || Number.isNaN(Number(v))) return v ?? "N/A";
  return Number(v).toLocaleString("zh-CN", { minimumFractionDigits: digits, maximumFractionDigits: digits }) + suffix;
}
function fmtPct(v, digits = 1) {
  if (v === null || v === undefined || v === "N/A" || v === "N/M") return v ?? "N/A";
  return (Number(v) * 100).toFixed(digits) + "%";
}
function fmtSignedPctPoint(v, digits = 2) {
  if (v === null || v === undefined) return "N/A";
  const n = Number(v);
  return `${n >= 0 ? "+" : ""}${n.toFixed(digits)}%`;
}
function badge(text, kind = "slate") {
  return `<span class="badge badge-${kind}">${text}</span>`;
}
function statusKind(s) {
  if (["DELIVERED", "PASS", "BEAT", "Strengthened", "利好", "偏多", "BUY", "OUTPERFORM", "多头排列"].includes(s)) return "teal";
  if (["AWAITING_HUMAN_APPROVAL", "PAUSED", "WARN", "Maintained", "MET", "关注", "HOLD", "偏强震荡"].includes(s)) return "amber";
  if (["BLOCKED", "FAIL", "HIGH", "MISS", "Broken", "EXHAUSTED", "UNDERPERFORM", "空头承压"].includes(s)) return "red";
  if (["中性"].includes(s)) return "slate";
  return "blue";
}
function statusLabel(s) {
  const map = {
    DELIVERED: "已发布", AWAITING_HUMAN_APPROVAL: "待审批", PAUSED: "已暂停",
    BLOCKED: "已拦截", CANCELLED: "已取消", Strengthened: "逻辑强化",
    Maintained: "维持原判", Weakened: "逻辑转弱", Initial: "首次覆盖",
  };
  return map[s] || s;
}
function renderMult(v) {
  if (v === "N/M") return badge("N/M", "red");
  if (v === "N/A" || v === null || v === undefined) return badge("N/A", "slate");
  return `${Number(v).toFixed(1)}x`;
}

// =========================================================================
// BROWSER-DIRECT EASTMONEY HTTPS JSONP (100% Live on GitHub Pages!)
// =========================================================================
function fetchJsonp(url, cbParam = "cb", timeoutMs = 7000) {
  return new Promise((resolve, reject) => {
    const cbName = "__dd_jsonp_" + Date.now() + "_" + Math.floor(Math.random() * 1e6);
    const sep = url.includes("?") ? "&" : "?";
    const script = document.createElement("script");
    let settled = false;
    const cleanup = () => {
      if (script.parentNode) script.parentNode.removeChild(script);
      try { delete window[cbName]; } catch (_) { window[cbName] = undefined; }
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true; cleanup(); reject(new Error("JSONP timeout"));
    }, timeoutMs);
    window[cbName] = (data) => {
      if (settled) return;
      settled = true; clearTimeout(timer); cleanup(); resolve(data);
    };
    script.onerror = () => {
      if (settled) return;
      settled = true; clearTimeout(timer); cleanup(); reject(new Error("JSONP load failed"));
    };
    script.src = `${url}${sep}${cbParam}=${cbName}`;
    document.head.appendChild(script);
  });
}

function normalizeTicker(raw) {
  const s = String(raw || "").trim().toUpperCase();
  if (s.includes(".")) return s;
  if (s.startsWith("6") || s.startsWith("9")) return `${s}.SH`;
  if (s.startsWith("8") || s.startsWith("4") || s.startsWith("92")) return `${s}.BJ`;
  return `${s}.SZ`;
}
function tickerToSecid(ticker) {
  const code = String(ticker || "").split(".")[0].trim();
  const mkt = (code.startsWith("6") || code.startsWith("9")) ? 1 : 0;
  return { code, secid: `${mkt}.${code}` };
}

function computeClientTechnicals(rawKlines) {
  if (!rawKlines || !rawKlines.length) return { available: false, recent_klines: [] };
  const bars = rawKlines.map(s => {
    const p = String(s).split(",");
    return { date: p[0], open: Number(p[1]), close: Number(p[2]), high: Number(p[3]), low: Number(p[4]), volume: Number(p[5] || 0) };
  }).filter(b => Number.isFinite(b.close));
  if (!bars.length) return { available: false, recent_klines: [] };
  const closes = bars.map(b => b.close), n = closes.length, last = closes[n - 1];
  const avg = (arr) => arr.reduce((a, b) => a + b, 0) / arr.length;
  const ma5 = n >= 5 ? Number(avg(closes.slice(-5)).toFixed(2)) : null;
  const ma20 = n >= 20 ? Number(avg(closes.slice(-20)).toFixed(2)) : null;
  const ma60 = n >= 60 ? Number(avg(closes.slice(-60)).toFixed(2)) : null;
  let rsi14 = null;
  if (n >= 15) {
    let gains = 0, losses = 0;
    for (let i = n - 14; i < n; i++) {
      const diff = closes[i] - closes[i - 1];
      if (diff >= 0) gains += diff; else losses += -diff;
    }
    rsi14 = losses === 0 ? 100.0 : Number((100 - 100 / (1 + (gains / 14) / (losses / 14))).toFixed(1));
  }
  const ret20 = n >= 21 ? Number(((last / closes[n - 21] - 1) * 100).toFixed(2)) : null;
  const ret60 = n >= 61 ? Number(((last / closes[n - 61] - 1) * 100).toFixed(2)) : null;
  const high52 = Number(Math.max(...bars.map(b => b.high)).toFixed(2));
  const low52 = Number(Math.min(...bars.map(b => b.low)).toFixed(2));
  const dd = high52 > 0 ? Number(((last / high52 - 1) * 100).toFixed(2)) : null;
  let trend = "偏强震荡";
  if (ma5 && ma20 && ma60) {
    if (last > ma5 && ma5 > ma20 && ma20 > ma60) trend = "多头排列";
    else if (last < ma20 && ma20 < ma60) trend = "空头承压";
  }
  const recent = [];
  for (let i = Math.max(0, n - 90); i < n; i++) {
    const win = closes.slice(Math.max(0, i - 19), i + 1);
    recent.push({ ...bars[i], ma20: Number(avg(win).toFixed(2)) });
  }
  return { available: true, ma5, ma20, ma60, rsi14, ret_20d_pct: ret20, ret_60d_pct: ret60, high_52w: high52, low_52w: low52, drawdown_from_high_pct: dd, trend_regime: trend, recent_klines: recent };
}

function tickerToQqCode(ticker) {
  const code = String(ticker || "").split(".")[0].trim();
  if (code.startsWith("6") || code.startsWith("9")) return `sh${code}`;
  if (code.startsWith("8") || code.startsWith("4") || code.startsWith("92")) return `bj${code}`;
  return `sz${code}`;
}

async function fetchTencentQuotes(qqCodes) {
  const res = await fetch(`https://qt.gtimg.cn/q=${qqCodes.join(",")}`);
  if (!res.ok) throw new Error(`Tencent quote HTTP ${res.status}`);
  const buf = await res.arrayBuffer();
  let text = "";
  try { text = new TextDecoder("gbk").decode(buf); } catch (_) { text = new TextDecoder("utf-8").decode(buf); }
  const out = {};
  for (const line of text.split(";")) {
    const m = line.match(/v_([a-z0-9]+)="([^"]*)"/i);
    if (!m || !m[2]) continue;
    const p = m[2].split("~");
    if (p.length < 35) continue;
    const num = (idx) => { const v = Number(p[idx]); return Number.isFinite(v) && p[idx] !== "" ? v : null; };
    out[m[1].toLowerCase()] = {
      name: p[1] || m[1],
      code: p[2] || m[1].slice(2),
      close_price: num(3),
      change_pct: num(32),
      amount_yi: num(37) != null ? Number((num(37) / 10000).toFixed(2)) : null,
      turnover_rate_pct: num(38),
      pe_ttm_spot: num(39),
      float_cap_yi: num(44),
      market_cap_yi: num(45),
      pb_spot: num(46),
      volume_ratio: num(49),
      shares_diluted: num(73) != null ? Number((num(73) / 1e8).toFixed(4)) : null,
    };
  }
  return out;
}

async function fetchTencentKlines(qqCode) {
  const res = await fetch(`https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${qqCode},day,,,250,qfq`);
  if (!res.ok) throw new Error(`Tencent kline HTTP ${res.status}`);
  const js = await res.json();
  const node = js?.data?.[qqCode] || {};
  const arr = node.qfqday || node.day || [];
  // Convert Tencent [date, open, close, high, low, vol] into standard "date,open,close,high,low,vol"
  return arr.map(r => `${r[0]},${r[1]},${r[2]},${r[3]},${r[4]},${r[5] || 0}`);
}

async function fetchBrowserCompanyMarket(ticker) {
  const { code } = tickerToSecid(ticker);
  const qqCode = tickerToQqCode(ticker);
  const out = { ticker, retrieved_at: new Date().toISOString().slice(0, 19) + "Z", quote: {}, technicals: { available: false, recent_klines: [] }, latest_interim: null, announcements: [] };
  const [qRes, kRes, aRes, fRes] = await Promise.allSettled([
    fetchTencentQuotes([qqCode]),
    fetchTencentKlines(qqCode),
    fetchJsonp(`https://np-anotice-stock.eastmoney.com/api/security/ann?sr=-1&page_size=10&page_index=1&ann_type=A&stock_list=${code}`),
    fetchJsonp(`https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPT_LICO_FN_CPD&columns=REPORTDATE,TOTAL_OPERATE_INCOME,PARENT_NETPROFIT,XSMLL,WEIGHTAVG_ROE,BASIC_EPS,BPS,MGJYXJJE,YSTZ,SJLTZ,NOTICE_DATE&filter=(SECURITY_CODE%3D%22${code}%22)&pageSize=12&sortColumns=REPORTDATE&sortTypes=-1`, "callback"),
  ]);
  if (qRes.status === "fulfilled" && qRes.value?.[qqCode]) {
    const q = qRes.value[qqCode];
    out.company_name = q.name || ticker;
    out.shares_diluted = q.shares_diluted;
    out.quote = {
      close_price: q.close_price, change_pct: q.change_pct,
      market_cap_yi: q.market_cap_yi, float_cap_yi: q.float_cap_yi,
      pe_ttm_spot: q.pe_ttm_spot, pb_spot: q.pb_spot,
      turnover_rate_pct: q.turnover_rate_pct, volume_ratio: q.volume_ratio,
      amount_yi: q.amount_yi, industry_name: "",
    };
  }
  if (kRes.status === "fulfilled" && kRes.value?.length) {
    out.technicals = computeClientTechnicals(kRes.value);
  }
  if (aRes.status === "fulfilled" && aRes.value?.data?.list?.length) {
    out.announcements = aRes.value.data.list.slice(0, 10).map(item => ({
      title: `${(item.notice_date || "").slice(0, 10)} ${item.title || ""}`.trim(),
      url: `https://data.eastmoney.com/notices/detail/${code}/${item.art_code}.html`,
    }));
  }
  if (fRes.status === "fulfilled" && fRes.value?.result?.data?.length) {
    const rows = fRes.value.result.data;
    const r = rows[0];
    out.latest_interim = {
      report_date: String(r.REPORTDATE || "").slice(0, 10),
      notice_date: String(r.NOTICE_DATE || "").slice(0, 10),
      revenue_yi: r.TOTAL_OPERATE_INCOME != null ? Number((r.TOTAL_OPERATE_INCOME / 1e8).toFixed(2)) : null,
      net_profit_yi: r.PARENT_NETPROFIT != null ? Number((r.PARENT_NETPROFIT / 1e8).toFixed(2)) : null,
      rev_yoy_pct: r.YSTZ != null ? Number(Number(r.YSTZ).toFixed(2)) : null,
      np_yoy_pct: r.SJLTZ != null ? Number(Number(r.SJLTZ).toFixed(2)) : null,
      gross_margin_pct: r.XSMLL != null ? Number(Number(r.XSMLL).toFixed(2)) : null,
      roe_pct: r.WEIGHTAVG_ROE != null ? Number(Number(r.WEIGHTAVG_ROE).toFixed(2)) : null,
      eps: r.BASIC_EPS != null ? Number(Number(r.BASIC_EPS).toFixed(2)) : null,
    };
    out.raw_financials = rows;
  }
  return out;
}

// =========================================================================
// CLIENT-SIDE DETERMINISTIC 5-YEAR FCFF DCF ENGINE (Matches dcf_engine.py!)
// =========================================================================
function runClientDcf(cleaned, overrides = {}) {
  const latest = cleaned.latest;
  const baseAssump = {
    rev_growth_y1: 0.25, rev_growth_y2: 0.20, rev_growth_y3: 0.16, rev_growth_y4: 0.12, rev_growth_y5: 0.08,
    target_ebit_margin: Math.min(Math.max((latest.net_margin || 0.15) * 1.18, 0.08), 0.55),
    tax_rate: 0.15, da_pct_rev: 0.04, capex_pct_rev: 0.07, nwc_pct_rev: 0.08,
    wacc: 0.095, terminal_growth: 0.025, exit_ebitda_multiple: 16.0,
    ...overrides,
  };
  const g1 = Number(baseAssump.rev_growth_y1);
  const growths = [g1, Math.max(g1 * 0.82, 0.04), Math.max(g1 * 0.65, 0.03), Math.max(g1 * 0.48, 0.03), Math.max(g1 * 0.32, 0.025)];
  const ebitMargin = Number(baseAssump.target_ebit_margin);
  const tax = Number(baseAssump.tax_rate || 0.15);
  const daPct = Number(baseAssump.da_pct_rev || 0.04);
  const capexPct = Number(baseAssump.capex_pct_rev || 0.07);
  const nwcPct = Number(baseAssump.nwc_pct_rev || 0.08);
  const wacc = Number(baseAssump.wacc);
  const gTerm = Number(baseAssump.terminal_growth);
  const exitMult = Number(baseAssump.exit_ebitda_multiple);
  const shares = Number(cleaned.shares_diluted || 1);
  const netCash = Number(latest.cash || 0) - Number(latest.total_debt || 0);
  const close = cleaned.close_price;

  function calcPrice(w, g) {
    if (w <= g + 0.005) return null;
    let rev = Number(latest.revenue || 1);
    let pvSum = 0, lastFcff = 0, lastEbitda = 0;
    for (let t = 1; t <= 5; t++) {
      const nextRev = rev * (1 + growths[t - 1]);
      const ebit = nextRev * ebitMargin;
      const nopat = ebit * (1 - tax);
      const da = nextRev * daPct;
      const capex = nextRev * capexPct;
      const dnwc = (nextRev - rev) * nwcPct;
      const fcff = nopat + da - capex - dnwc;
      pvSum += fcff / ((1 + w) ** t);
      lastFcff = fcff;
      lastEbitda = ebit + da;
      rev = nextRev;
    }
    const pvTvGordon = (lastFcff * (1 + g) / (w - g)) / ((1 + w) ** 5);
    const pvTvExit = (lastEbitda * exitMult) / ((1 + w) ** 5);
    const ev = pvSum + 0.5 * (pvTvGordon + pvTvExit);
    return Number(((ev + netCash) / shares).toFixed(2));
  }

  const implied = calcPrice(wacc, gTerm) || 0;
  const bear = calcPrice(wacc + 0.01, Math.max(gTerm - 0.005, 0.005)) || implied * 0.85;
  const bull = calcPrice(Math.max(wacc - 0.01, gTerm + 0.01), gTerm + 0.005) || implied * 1.15;
  const wAxis = [-0.015, -0.0075, 0, 0.0075, 0.015].map(d => Number((wacc + d).toFixed(4)));
  const gAxis = [-0.01, -0.005, 0, 0.005, 0.01].map(d => Number(Math.max(gTerm + d, 0.005).toFixed(4)));
  const matrix = wAxis.map(w => gAxis.map(g => calcPrice(w, g)));
  return {
    assumptions: baseAssump,
    implied_price: implied,
    bear_price: Number(bear.toFixed(2)),
    bull_price: Number(bull.toFixed(2)),
    close_price: close,
    upside_pct: close ? Number(((implied / close) - 1).toFixed(4)) : null,
    sensitivity: { wacc_axis: wAxis, g_axis: gAxis, matrix },
  };
}

// =========================================================================
// ROLE ENTRY & SWITCHING
// =========================================================================
function applyRoleUI() {
  const isPM = state.role === "pm";
  $("root-body").className = "app-body";
  $("root-body").dataset.role = state.role;
  $("login-screen").hidden = true;
  $("app-shell").hidden = false;

  document.querySelectorAll(".pm-only").forEach(el => { el.hidden = !isPM; });
  document.querySelectorAll(".analyst-only").forEach(el => { el.hidden = isPM; });

  $("su-name").textContent = isPM ? "基金经理" : "研究员";
  $("su-role-pill").textContent = isPM ? "PM 基金经理视角" : "ANALYST 研究员视角";
  $("su-role-pill").className = isPM ? "role-pill-pm" : "role-pill-analyst";
  $("btn-switch-role").textContent = isPM ? "切研究员" : "切基金经理";
  $("nav-overview-btn").textContent = isPM ? "💼 组合配置与压力测试" : "📊 研究覆盖池";
  $("nav-company-btn").textContent = isPM ? "📋 投委会研报审阅" : "🛠️ 个股深度建模台";
  $("nav-sectors-btn").textContent = isPM ? "🔥 板块轮动与资金" : "🔥 行业板块与快讯";
  $("nav-gov-btn").textContent = isPM ? "✅ 规则决策与复盘" : "⚙️ 质控与任务恢复";
  $("overview-heading").textContent = isPM ? "基金经理组合配置与压力测试" : "研究员覆盖池与建档台";
  state.govSubTab = isPM ? "evo" : "audit";
  state.pmShowAnalystDetail = false;
}

async function enterWithRole(role) {
  state.role = role;
  sessionStorage.setItem("dd_role", role);
  applyRoleUI();
  if (!state.loaded) await bootData();
  renderOverview();
  switchView("overview");
}

async function bootData() {
  const [ov, sec, wf, evo, comp, mkt] = await Promise.all([
    fetch("data/overview.json").then(r => r.json()),
    fetch("data/sectors.json").then(r => r.json()),
    fetch("data/workflows.json").then(r => r.json()),
    fetch("data/evo.json").then(r => r.json()),
    fetch("data/company_300308.SZ.json").then(r => r.json()),
    fetch("data/market_300308.SZ.json").then(r => r.json()).catch(() => ({})),
  ]);
  state.overview = ov;
  state.sectorsPayload = sec;
  state.workflows = wf.runs || [];
  state.evo = evo;
  state.companies["300308.SZ"] = comp;
  if (mkt && Object.keys(mkt).length) state.marketCache["300308.SZ"] = mkt;
  state.loaded = true;
}

function switchView(viewName) {
  state.currentView = viewName;
  document.querySelectorAll(".view-section").forEach(sec => { sec.hidden = sec.id !== `view-${viewName}`; });
  document.querySelectorAll(".nav-item").forEach(btn => { btn.classList.toggle("active", btn.dataset.view === viewName); });
  if (viewName === "overview") renderOverview();
  if (viewName === "sectors") loadSectorsLive();
  if (viewName === "company") openCompany(state.activeTicker || "300308.SZ", state.activeVersion);
  if (viewName === "governance") switchGovSubTab(state.govSubTab);
}

// =========================================================================
// LIVE ANY-6-DIGIT A-SHARE QUICK ANALYSIS (Pure Browser JSONP + Client DCF!)
// =========================================================================
async function quickAnalyzeTicker(rawTicker) {
  const tk = normalizeTicker(rawTicker);
  if (state.companies[tk]) {
    state.activeTicker = tk;
    state.activeVersion = null;
    switchView("company");
    return;
  }
  toast(`正在直连东方财富拉取 ${tk} 实时行情、多年年报与公告...`);
  try {
    const bm = await fetchBrowserCompanyMarket(tk);
    const annuals = (bm.raw_financials || [])
      .filter(r => String(r.REPORTDATE || "").includes("-12-31"))
      .slice(0, 4)
      .reverse();
    if (!annuals.length || !bm.quote?.close_price) {
      throw new Error(`未获取到 ${tk} 的公开年报或行情，请确认 6 位 A 股代码。`);
    }
    const shares = bm.shares_diluted || (bm.quote.market_cap_yi / bm.quote.close_price);
    const series = annuals.map((r, idx) => {
      const yr = Number(String(r.REPORTDATE).slice(0, 4));
      const rev = Number(((r.TOTAL_OPERATE_INCOME || 0) / 1e8).toFixed(2));
      const np = Number(((r.PARENT_NETPROFIT || 0) / 1e8).toFixed(2));
      const gm = r.XSMLL != null ? Number((r.XSMLL / 100).toFixed(4)) : 0.30;
      const ocf = r.MGJYXJJE != null ? Number((r.MGJYXJJE * shares).toFixed(2)) : np;
      const eq = r.BPS != null ? Number((r.BPS * shares).toFixed(2)) : Math.max(rev * 0.7, 1);
      const prev = idx > 0 ? annuals[idx - 1] : null;
      const prevRev = prev ? (prev.TOTAL_OPERATE_INCOME || 0) / 1e8 : null;
      const prevNp = prev ? (prev.PARENT_NETPROFIT || 0) / 1e8 : null;
      return {
        period: `FY${yr}`, year: yr, revenue: rev, gross_margin: gm, net_profit_parent: np,
        net_margin: rev > 0 ? np / rev : 0, ocf, ocf_to_np: np > 0 ? Number((ocf / np).toFixed(2)) : null,
        rev_yoy: prevRev > 0 ? (rev / prevRev - 1) : (r.YSTZ != null ? r.YSTZ / 100 : null),
        np_yoy: prevNp > 0 ? (np / prevNp - 1) : (r.SJLTZ != null ? r.SJLTZ / 100 : null),
        equity_parent: eq, cash: 0, total_debt: 0,
      };
    });
    const latest = series[series.length - 1];
    const cleaned = {
      ticker: tk, company_name: bm.company_name || tk, close_price: bm.quote.close_price,
      shares_diluted: shares, series, latest,
    };
    const dcf = runClientDcf(cleaned, {
      rev_growth_y1: Math.min(Math.max(latest.rev_yoy || 0.15, 0.05), 0.45),
      target_ebit_margin: Math.min(Math.max((latest.net_margin || 0.15) * 1.15, 0.08), 0.55),
    });
    const upside = dcf.upside_pct;
    const ratingCn = upside >= 0.20 ? "买入" : (upside >= 0.08 ? "增持" : (upside >= -0.08 ? "持有" : "谨慎"));
    const ratingEn = upside >= 0.20 ? "BUY" : (upside >= 0.08 ? "OUTPERFORM" : (upside >= -0.08 ? "HOLD" : "UNDERPERFORM"));
    const metrics = {
      ticker: tk, company_name: cleaned.company_name, version: "v1", filing_period: latest.period,
      provenance: { filing_date: String(annuals[annuals.length - 1].NOTICE_DATE || "").slice(0, 10) || "最新年报", source: "东方财富公开财报（浏览器直连）" },
      headline: {
        revenue: latest.revenue, net_profit_parent: latest.net_profit_parent, gross_margin: latest.gross_margin,
        close_price: cleaned.close_price, dcf_implied_price: dcf.implied_price,
        dcf_bear_price: dcf.bear_price, dcf_bull_price: dcf.bull_price, upside_pct: upside,
      },
      cleaned, dcf,
      thesis_diff: { is_update: false, stance_shift: "Initial", summary: `${cleaned.company_name}（${tk}）浏览器实时拉取建档完成。`, deltas: [] },
      fundamentals: {
        rating_cn: ratingCn, rating_en: ratingEn,
        executive_thesis: `${cleaned.company_name}（${tk}）${latest.period} 营收 ${latest.revenue} 亿元、归母净利 ${latest.net_profit_parent} 亿元、毛利率 ${(latest.gross_margin * 100).toFixed(2)}%。实时 5 年 FCFF 估值测算参考价 ¥${dcf.implied_price.toFixed(2)}（区间 ¥${dcf.bear_price}–¥${dcf.bull_price}），对应评级「${ratingCn}」。`,
        growth_metrics: { span_years: series.length - 1, revenue_cagr: latest.rev_yoy, net_profit_cagr: latest.np_yoy, latest_rev_yoy: latest.rev_yoy, latest_np_yoy: latest.np_yoy, operating_leverage: null },
        quality_metrics: { ocf_to_np: latest.ocf_to_np, non_gaap_share: null, fcf_to_np: null, capex_to_rev: null, debt_to_asset: null },
        dupont: { latest: { roe: latest.equity_parent > 0 ? latest.net_profit_parent / latest.equity_parent : null }, series: series.map(s => ({ period: s.period, roe: s.equity_parent > 0 ? s.net_profit_parent / s.equity_parent : null, net_margin: s.net_margin, asset_turnover: null, equity_multiplier: null })) },
        bull_case: [`${latest.period} 营收 ${latest.revenue} 亿元，归母净利 ${latest.net_profit_parent} 亿元`, `综合毛利率 ${(latest.gross_margin * 100).toFixed(2)}%，经营现金流 ${latest.ocf} 亿元`],
        catalysts: ["下期定期报告业绩兑现", "行业板块景气度与估值修复"],
        bear_risks: ["WACC 上行与盈利增速低于预期风险", "静态网页端建档不含资产负债表净现金桥接，完整 Excel/PPT/PDF 请在本地版生成"],
      },
      comps: {
        peer_count: 0,
        rows: [{ ticker: tk, company_name: cleaned.company_name, is_target: true, pe_ttm: bm.quote.pe_ttm_spot || "N/A", pb: bm.quote.pb_spot || "N/A", ps: "N/A", ev_ebitda: "N/A", gross_margin: latest.gross_margin }],
        peer_median: { pe_ttm: "N/A", pb: "N/A", ps: "N/A", ev_ebitda: "N/A", gross_margin: "N/A" },
      },
      redflags: { flags: [{ severity: "PASS", code: "live_browser_fetch", message: "实时行情、K线与多年年报已通过浏览器直连东方财富完成拉取。" }] },
      assumption_ledger: [{ label: "Y1 营收增速", target_period: `FY${latest.year + 1}`, predicted: dcf.assumptions.rev_growth_y1, unit: "%", status: "PENDING" }],
    };

    state.companies[tk] = { ticker: tk, versions: ["v1"], latest_version: "v1", data: { v1: { metrics, run_state: { status: "AWAITING_HUMAN_APPROVAL" }, deliverables: [], charts: [], preview_url: null } } };
    state.marketCache[tk] = bm;
    state.overview.companies.unshift({
      ticker: tk, company_name: cleaned.company_name, latest_version: "v1", filing_period: latest.period,
      close_price: cleaned.close_price, dcf_implied_price: dcf.implied_price, dcf_bear_price: dcf.bear_price,
      dcf_bull_price: dcf.bull_price, upside_pct: upside, stance: "Initial", run_status: "AWAITING_HUMAN_APPROVAL",
    });
    state.overview.summary.covered_count = state.overview.companies.length;
    toast(`拉取成功：${cleaned.company_name} (${tk})，目标价 ¥${fmtNum(dcf.implied_price)}`);
    state.activeTicker = tk;
    state.activeVersion = "v1";
    switchView("company");
  } catch (err) {
    toast(err.message, true);
  }
}

// =========================================================================
// VIEW 1: OVERVIEW
// =========================================================================
function renderOverview() {
  const data = state.overview;
  if (!data) return;
  const s = data.summary;
  const pendingCount = data.companies.filter(c => c.run_status === "AWAITING_HUMAN_APPROVAL").length;
  $("sidebar-release-ver").textContent = `v${state.evo?.active_release?.active_version || s.active_version}`;

  $("role-overview-banner").innerHTML = state.role === "pm"
    ? `<div class="role-banner pm-desk"><div><strong>基金经理工作台 · 组合风控与研报签发</strong><p>聚焦组合整体估值空间、待审批研报一键签发、DCF 压力测试与规则版本决策。</p></div><span class="badge badge-amber">待签发 ${pendingCount} 份</span></div>`
    : `<div class="role-banner analyst-desk"><div><strong>研究员工作台 · 深度建档与实时跟踪</strong><p>输入任意 6 位 A 股代码即可直连东方财富拉取实时行情、K 线、年报与公告，并实时试算 DCF 估值。</p></div><span class="badge badge-teal">已跟踪 ${data.companies.length} 家</span></div>`;

  $("overview-kpis").innerHTML = `
    <div class="kpi-card"><div class="k-lbl">覆盖标的</div><div class="k-val">${data.companies.length}</div><div class="k-sub">支持全 A 股代码</div></div>
    <div class="kpi-card"><div class="k-lbl">平均隐含空间</div><div class="k-val">${s.avg_upside_pct !== null ? fmtPct(s.avg_upside_pct) : "N/A"}</div><div class="k-sub">5 年 FCFF 估值</div></div>
    <div class="kpi-card"><div class="k-lbl">待审批研报</div><div class="k-val">${pendingCount}</div><div class="k-sub">基金经理签发</div></div>
    <div class="kpi-card"><div class="k-lbl">排雷规则版本</div><div class="k-val">v${state.evo?.active_release?.active_version || s.active_version}</div><div class="k-sub">当前生效</div></div>
  `;

  if (state.role === "pm") {
    renderPmPortfolioStress(data.companies);
    const pendingList = data.companies.filter(c => c.run_status === "AWAITING_HUMAN_APPROVAL");
    $("pm-approval-queue").innerHTML = pendingList.length ? pendingList.map(c => `
      <div class="pm-queue-item">
        <div><strong>${c.company_name} (${c.ticker})</strong> ${badge(c.latest_version, "blue")} ${badge(statusLabel(c.stance), statusKind(c.stance))} <span class="muted" style="margin-left:6px;">目标价 ¥${fmtNum(c.dcf_implied_price)}</span></div>
        <div class="header-actions">
          <button class="btn btn-outline btn-xs btn-pm-open" data-tk="${c.ticker}">投委会审阅</button>
          <button class="btn btn-primary btn-xs btn-pm-approve" data-tk="${c.ticker}">批准发布</button>
        </div>
      </div>
    `).join("") : `<p class="muted">当前所有研报均已签发，无待审批项。</p>`;
    document.querySelectorAll(".btn-pm-open").forEach(b => b.addEventListener("click", () => { state.activeTicker = b.dataset.tk; state.activeVersion = null; switchView("company"); }));
    document.querySelectorAll(".btn-pm-approve").forEach(b => b.addEventListener("click", () => {
      const item = data.companies.find(x => x.ticker === b.dataset.tk);
      if (item) item.run_status = "DELIVERED";
      toast(`已批准发布 ${b.dataset.tk}`);
      renderOverview();
    }));
  }

  $("overview-table-wrap").innerHTML = `
    <table>
      <thead><tr><th>代码</th><th>名称</th><th>最新报告期</th><th>参考价</th><th>DCF 目标价（区间）</th><th>空间</th><th>逻辑方向</th><th>状态</th><th>操作</th></tr></thead>
      <tbody>
        ${data.companies.map(c => `
          <tr class="clickable" data-open-ticker="${c.ticker}">
            <td><strong>${c.ticker}</strong></td><td><strong>${c.company_name}</strong></td>
            <td>${badge(c.latest_version, "blue")} · ${c.filing_period}</td>
            <td>¥${fmtNum(c.close_price)}</td>
            <td><strong>¥${fmtNum(c.dcf_implied_price)}</strong> <span class="muted">(¥${fmtNum(c.dcf_bear_price)}–${fmtNum(c.dcf_bull_price)})</span></td>
            <td>${c.upside_pct !== null ? badge(fmtPct(c.upside_pct), c.upside_pct >= 0 ? "teal" : "red") : "N/A"}</td>
            <td>${badge(statusLabel(c.stance), statusKind(c.stance))}</td>
            <td>${badge(statusLabel(c.run_status), statusKind(c.run_status))}</td>
            <td><button class="btn btn-outline btn-xs">进入建模</button></td>
          </tr>
        `).join("")}
      </tbody>
    </table>
  `;
  document.querySelectorAll("[data-open-ticker]").forEach(tr => tr.addEventListener("click", () => {
    state.activeTicker = tr.dataset.openTicker; state.activeVersion = null; switchView("company");
  }));
  $("comp-ticker-select").innerHTML = data.companies.map(c => `<option value="${c.ticker}" ${c.ticker === state.activeTicker ? "selected" : ""}>${c.ticker} · ${c.company_name}</option>`).join("");
}

const PM_STRESS_CONFIGS = {
  base: { label: "基准情景 (Base)", mult: 1.0, desc: "基准 WACC 与盈利预测" },
  hawkish: { label: "利率上行 (WACC +100bps)", mult: null, useBear: true, desc: "折现率 +100bps 且永续增速 -50bps" },
  bear: { label: "盈利下修承压 (Bear)", mult: 0.82, desc: "Y1 营收增速 -10pct 且折现率 +100bps" },
  bull: { label: "景气超预期 (Bull)", mult: null, useBull: true, desc: "Y1 营收增速 +8pct 且折现率 -75bps" },
};

function renderPmPortfolioStress(companies) {
  const wrap = $("pm-portfolio-table-wrap"), sumEl = $("pm-stress-summary");
  if (!wrap || !sumEl || !companies.length) return;
  const defW = Number((100 / companies.length).toFixed(1));
  companies.forEach(c => { if (state.pmWeights[c.ticker] === undefined) state.pmWeights[c.ticker] = defW; });
  const cfg = PM_STRESS_CONFIGS[state.pmStressScenario] || PM_STRESS_CONFIGS.base;
  let totalW = 0, weightedUp = 0, worst = null;
  const computed = companies.map(c => {
    const w = Math.max(0, Number(state.pmWeights[c.ticker] || 0));
    totalW += w;
    let stressedTp = c.dcf_implied_price;
    if (cfg.useBear && c.dcf_bear_price) stressedTp = c.dcf_bear_price;
    else if (cfg.useBull && c.dcf_bull_price) stressedTp = c.dcf_bull_price;
    else if (cfg.mult) stressedTp = Number((c.dcf_implied_price * cfg.mult).toFixed(2));
    const stressedUp = c.close_price ? (stressedTp / c.close_price - 1) : (c.upside_pct || 0);
    const action = stressedUp >= 0.20 ? "建议超配" : (stressedUp >= 0.08 ? "标配增持" : (stressedUp >= -0.05 ? "持有观望" : "提示减仓"));
    const actKind = stressedUp >= 0.20 ? "teal" : (stressedUp >= 0.08 ? "blue" : (stressedUp >= -0.05 ? "amber" : "red"));
    if (!worst || stressedUp < worst.up) worst = { name: c.company_name, up: stressedUp };
    return { ...c, w, stressedTp, stressedUp, action, actKind };
  });
  const den = totalW > 0 ? totalW : 1;
  computed.forEach(r => { weightedUp += (r.w / den) * r.stressedUp; });

  sumEl.innerHTML = `
    <div class="pm-stress-box"><div class="ps-lbl">当前压力情景</div><div class="ps-val" style="font-size:15px;">${cfg.label}</div><div class="muted">${cfg.desc}</div></div>
    <div class="pm-stress-box"><div class="ps-lbl">组合加权预期空间</div><div class="ps-val ${weightedUp >= 0 ? "chg-up" : "chg-down"}">${fmtPct(weightedUp)}</div><div class="muted">按当前模拟仓位加权（合计 ${totalW.toFixed(0)}%）</div></div>
    <div class="pm-stress-box"><div class="ps-lbl">情景下最脆弱标的</div><div class="ps-val" style="font-size:16px;">${worst ? `${worst.name} (${fmtPct(worst.up)})` : "—"}</div><div class="muted">风控下行底线监控</div></div>
  `;
  wrap.innerHTML = `
    <table>
      <thead><tr><th>标的</th><th>模拟权重 (%)</th><th>现价</th><th>基准目标价</th><th>压力目标价</th><th>情景空间</th><th>PM 配置建议</th><th>状态</th><th>操作</th></tr></thead>
      <tbody>
        ${computed.map(r => `<tr>
          <td><strong>${r.company_name}</strong> <span class="muted">${r.ticker}</span></td>
          <td><input type="number" class="weight-input pm-w-inp" data-tk="${r.ticker}" min="0" max="100" step="5" value="${r.w}"></td>
          <td>¥${fmtNum(r.close_price)}</td><td>¥${fmtNum(r.dcf_implied_price)}</td><td><strong>¥${fmtNum(r.stressedTp)}</strong></td>
          <td>${badge(fmtPct(r.stressedUp), r.stressedUp >= 0 ? "teal" : "red")}</td>
          <td>${badge(r.action, r.actKind)}</td><td>${badge(statusLabel(r.run_status), statusKind(r.run_status))}</td>
          <td><button class="btn btn-outline btn-xs btn-pm-ic-go" data-tk="${r.ticker}">投委会审阅</button></td>
        </tr>`).join("")}
      </tbody>
    </table>
  `;
  wrap.querySelectorAll(".pm-w-inp").forEach(inp => inp.addEventListener("change", () => { state.pmWeights[inp.dataset.tk] = Math.max(0, Number(inp.value) || 0); renderPmPortfolioStress(companies); }));
  wrap.querySelectorAll(".btn-pm-ic-go").forEach(b => b.addEventListener("click", () => { state.activeTicker = b.dataset.tk; state.activeVersion = null; switchView("company"); }));
}

// =========================================================================
// VIEW 2: SECTORS & NEWS (100% Live Browser JSONP!)
// =========================================================================
const SECTOR_BASKETS = [
  { name: "光通信与算力", key: "optical_ai", codes: ["sz300308", "sz300502", "sz300394", "sz002281", "sz000988", "sh603083", "sh601138", "sh603019"] },
  { name: "半导体与芯片", key: "semiconductor", codes: ["sh688981", "sz002371", "sh688041", "sh688256", "sh603501", "sh688012", "sz002049", "sh688008"] },
  { name: "新能源电池", key: "battery_ev", codes: ["sz300750", "sz002594", "sz300014", "sz002074", "sz300274", "sz002709", "sz300450", "sh603799"] },
  { name: "消费电子", key: "semiconductor", codes: ["sz002475", "sz002241", "sz300433", "sz002938", "sz002600", "sz000050", "sz300136", "sz002273"] },
  { name: "券商与金融科技", key: "general_ashare", codes: ["sz300059", "sh600030", "sz300033", "sh601211", "sh601688", "sh601995", "sh600570", "sh601066"] },
  { name: "白酒与消费", key: "consumer", codes: ["sh600519", "sz000858", "sz000568", "sh600809", "sz002304", "sh600887", "sh603288", "sh603369"] },
  { name: "医药与医疗器械", key: "healthcare", codes: ["sz300760", "sh600276", "sh603259", "sh688271", "sz300015", "sh600436", "sz000538", "sh600196"] },
  { name: "AI 软件与应用", key: "general_ashare", codes: ["sh688111", "sz002230", "sz300496", "sh600588", "sz300454", "sz002410", "sz300624", "sz300229"] },
  { name: "电力与公用事业", key: "general_ashare", codes: ["sh600900", "sh601985", "sh600011", "sh600025", "sh600795", "sh600886", "sz003816", "sh600674"] },
  { name: "银行", key: "general_ashare", codes: ["sh600036", "sh601398", "sh601939", "sh601288", "sh601166", "sz002142", "sh600919", "sh601328"] },
  { name: "汽车与机器人", key: "general_ashare", codes: ["sh601127", "sh600104", "sz000625", "sh601633", "sz002050", "sh601689", "sz300124", "sh688017"] },
  { name: "有色与贵金属", key: "general_ashare", codes: ["sh601899", "sh600547", "sh603993", "sh601600", "sz002460", "sh600489", "sz000807", "sh600362"] },
];

function qqCodeToAsh(qq) {
  const num = qq.slice(2);
  if (qq.startsWith("sh")) return `${num}.SH`;
  if (qq.startsWith("bj")) return `${num}.BJ`;
  return `${num}.SZ`;
}

async function computeLiveBasketSectors() {
  const allCodes = [...new Set(SECTOR_BASKETS.flatMap(b => b.codes))];
  // Fetch in two chunks (~48 tickers each) so URL stays compact & ultra-fast
  const mid = Math.ceil(allCodes.length / 2);
  const [q1, q2] = await Promise.all([
    fetchTencentQuotes(allCodes.slice(0, mid)),
    fetchTencentQuotes(allCodes.slice(mid)),
  ]);
  const qMap = { ...q1, ...q2 };
  const secs = [];
  for (const b of SECTOR_BASKETS) {
    const members = b.codes.map(c => ({ qq: c, ...qMap[c] })).filter(x => x.close_price != null && x.change_pct != null);
    if (!members.length) continue;
    members.sort((a, z) => z.change_pct - a.change_pct);
    const top = members[0]; // True #1 highest-gaining stock in this sector!
    const avgChg = members.reduce((acc, m) => acc + m.change_pct, 0) / members.length;
    const sumAmt = members.reduce((acc, m) => acc + (m.amount_yi || 0), 0);
    const upCnt = members.filter(m => m.change_pct > 0).length;
    const dnCnt = members.filter(m => m.change_pct < 0).length;
    secs.push({
      code: b.key,
      name: b.name,
      change_pct: Number(avgChg.toFixed(2)),
      turnover_yi: Number(sumAmt.toFixed(1)),
      net_inflow_yi: null,
      up_count: upCnt,
      down_count: dnCnt,
      leader_name: top.name,
      leader_ticker: qqCodeToAsh(top.qq),
      leader_chg_pct: top.change_pct,
      sector_key: b.key,
    });
  }
  secs.sort((a, z) => z.change_pct - a.change_pct);
  return secs;
}

async function fetchLiveFastNews() {
  try {
    const js = await fetchJsonp("https://np-weblist.eastmoney.com/comm/web/getFastNewsList?client=web&biz=web_724&fastColumn=102&sortEnd=&pageSize=8&req_trace=1", "callback", 4500);
    const items = js?.data?.fastNewsList || [];
    if (!items.length) return null;
    return items.map(it => {
      const title = it.title || it.digest || "";
      const sent = /大涨|涨停|超预期|突破|利好|增长|上调|获批|中标/.test(title) ? "利好" : (/大跌|跌停|下滑|减持|风险|预警|立案/.test(title) ? "关注" : "中性");
      return {
        sector: "实时快讯",
        sentiment: sent,
        published_at: String(it.showTime || "").slice(5, 16) || fmtBjTime(),
        title,
        source: "东方财富 7×24 实时快讯",
        url: it.code ? `https://finance.eastmoney.com/a/${it.code}.html` : "https://kuaixun.eastmoney.com/",
      };
    });
  } catch (_) { return null; }
}

async function loadSectorsLive(silent = false) {
  if (!silent) $("sector-mode-badge").textContent = "拉取实时行情...";
  const payload = state.sectorsPayload;
  try {
    const idxCodes = ["sh000001", "sz399001", "sz399006", "sh000300", "sh000688"];
    const [qqIdxRes, brdRes, newsRes] = await Promise.allSettled([
      fetchTencentQuotes(idxCodes),
      fetchJsonp("https://push2.eastmoney.com/api/qt/clist/get?pn=1&pz=16&po=1&np=1&fltt=2&invt=2&fid=f3&fs=m:90+t:2+f:!50&fields=f12,f14,f3,f6,f62,f104,f105,f128,f140,f136", "cb", 3000),
      fetchLiveFastNews(),
    ]);
    if (newsRes.status === "fulfilled" && newsRes.value?.length) {
      payload.news = newsRes.value;
      payload.news_source = "东方财富 7×24 实时快讯（浏览器直连）";
    }
    if (qqIdxRes.status === "fulfilled" && qqIdxRes.value) {
      const idxList = idxCodes.map(c => qqIdxRes.value[c]).filter(Boolean).map(q => ({
        code: q.code, name: q.name, price: q.close_price, change_pct: q.change_pct, amount_yi: q.amount_yi,
      }));
      if (idxList.length) {
        payload.indices = idxList;
        payload.mode = "live";
        payload.updated_at = new Date().toISOString().slice(0, 19) + "Z";
      }
    }
    if (brdRes.status === "fulfilled" && brdRes.value?.data?.diff?.length) {
      const secs = brdRes.value.data.diff.map(d => {
        const lcode = String(d.f140 || "");
        const lsuf = lcode.startsWith("6") ? ".SH" : (lcode ? ".SZ" : "");
        return {
          code: d.f12, name: d.f14, change_pct: Number(d.f3 || 0),
          turnover_yi: d.f6 != null ? Number((d.f6 / 1e8).toFixed(1)) : null,
          net_inflow_yi: d.f62 != null ? Number((d.f62 / 1e8).toFixed(1)) : null,
          up_count: Number(d.f104 || 0), down_count: Number(d.f105 || 0),
          leader_name: d.f128 || "—", leader_ticker: lcode ? `${lcode}${lsuf}` : "",
          leader_chg_pct: d.f136 != null ? Number(d.f136) : null,
        };
      });
      payload.sectors = secs;
      payload.mode = "live";
      payload.sector_source = "东方财富全市场实时板块";
      payload.updated_at = new Date().toISOString().slice(0, 19) + "Z";
      payload.summary = {
        tracked_sectors: secs.length,
        advancing_sectors: secs.filter(s => s.change_pct > 0).length,
        declining_sectors: secs.filter(s => s.change_pct < 0).length,
        total_turnover_yi: Number(secs.reduce((a, s) => a + (s.turnover_yi || 0), 0).toFixed(0)),
        top_sector_name: secs[0]?.name || "—", top_sector_chg: secs[0]?.change_pct ?? 0,
      };
    } else {
      // Dynamically compute live sector avg change & true #1 top-gaining leader across 96 real constituents!
      const liveSecs = await computeLiveBasketSectors();
      if (liveSecs.length) {
        payload.sectors = liveSecs;
        payload.mode = "live";
        payload.sector_source = "腾讯财经实时成分股（每板块动态选涨幅第一）";
        payload.updated_at = new Date().toISOString().slice(0, 19) + "Z";
        payload.summary = {
          tracked_sectors: liveSecs.length,
          advancing_sectors: liveSecs.filter(s => s.change_pct > 0).length,
          declining_sectors: liveSecs.filter(s => s.change_pct < 0).length,
          total_turnover_yi: Number(liveSecs.reduce((a, s) => a + (s.turnover_yi || 0), 0).toFixed(0)),
          top_sector_name: liveSecs[0]?.name || "—", top_sector_chg: liveSecs[0]?.change_pct ?? 0,
        };
      }
    }
  } catch (_) {}
  renderSectors();
}

function renderSectors() {
  const data = state.sectorsPayload;
  if (!data) return;
  const isLive = data.mode === "live";
  $("sector-mode-badge").innerHTML = `${isLive ? '<span class="live-dot"></span>实时行情' : "参考快照"} · 北京时间 ${fmtBjTime()}`;
  $("sector-mode-badge").className = `badge badge-${isLive ? "teal" : "amber"}`;
  $("sector-indices-strip").innerHTML = (data.indices || []).map(idx => {
    const cls = idx.change_pct > 0 ? "chg-up" : (idx.change_pct < 0 ? "chg-down" : "chg-flat");
    return `<div class="idx-card"><div class="idx-top"><span>${idx.name}</span><span class="${cls}">${fmtSignedPctPoint(idx.change_pct)}</span></div><div class="idx-price ${cls}">${fmtNum(idx.price)}</div><div class="idx-sub">成交 ${idx.amount_yi != null ? fmtNum(idx.amount_yi, 0) + " 亿" : "—"}</div></div>`;
  }).join("");
  const s = data.summary;
  $("sector-kpis").innerHTML = `
    <div class="kpi-card"><div class="k-lbl">监控板块</div><div class="k-val">${s.tracked_sectors}</div><div class="k-sub">${data.sector_source}</div></div>
    <div class="kpi-card"><div class="k-lbl">涨跌板块</div><div class="k-val"><span class="chg-up">${s.advancing_sectors}涨</span> / <span class="chg-down">${s.declining_sectors}跌</span></div><div class="k-sub">红涨绿跌</div></div>
    <div class="kpi-card"><div class="k-lbl">板块成交合计</div><div class="k-val">${fmtNum(s.total_turnover_yi, 0)} 亿</div><div class="k-sub">交投活跃度</div></div>
    <div class="kpi-card"><div class="k-lbl">当日领涨板块</div><div class="k-val" style="font-size:19px;">${s.top_sector_name}</div><div class="k-sub chg-up">${fmtSignedPctPoint(s.top_sector_chg)}</div></div>
  `;
  $("news-source-meta").textContent = data.news_source || "";
  renderSectorTable($("sector-search").value.trim());
  $("sector-news-feed").innerHTML = (data.news || []).map(n => `
    <div class="news-item">
      <div>
        <div class="news-meta"><div class="news-badges">${badge(n.sector, "blue")} ${badge(n.sentiment, statusKind(n.sentiment))}</div><span>${n.published_at}</span></div>
        <a class="news-title" href="${n.url || "#"}" target="_blank" rel="noopener noreferrer">${n.title}</a>
      </div>
      <div class="news-src">${n.source}</div>
    </div>
  `).join("");
}

function renderSectorTable(q = "") {
  const sectors = (state.sectorsPayload?.sectors || []).filter(sec => !q || (sec.name + sec.leader_name + sec.leader_ticker).toLowerCase().includes(q.toLowerCase()));
  $("sector-table-wrap").innerHTML = `
    <table>
      <thead><tr><th>板块</th><th>涨跌幅</th><th>成交额 (亿)</th><th>主力净流入 (亿)</th><th>涨 / 跌</th><th>领涨龙头</th><th>操作</th></tr></thead>
      <tbody>
        ${sectors.map(sec => {
          const c1 = sec.change_pct > 0 ? "chg-up" : (sec.change_pct < 0 ? "chg-down" : "chg-flat");
          const c2 = (sec.net_inflow_yi || 0) > 0 ? "chg-up" : ((sec.net_inflow_yi || 0) < 0 ? "chg-down" : "chg-flat");
          const c3 = (sec.leader_chg_pct || 0) > 0 ? "chg-up" : ((sec.leader_chg_pct || 0) < 0 ? "chg-down" : "chg-flat");
          return `<tr>
            <td><strong>${sec.name}</strong></td><td class="${c1}">${fmtSignedPctPoint(sec.change_pct)}</td>
            <td>${sec.turnover_yi != null ? fmtNum(sec.turnover_yi, 1) : "—"}</td>
            <td class="${c2}">${sec.net_inflow_yi != null ? ((sec.net_inflow_yi >= 0 ? "+" : "") + fmtNum(sec.net_inflow_yi, 1)) : "—"}</td>
            <td><span class="chg-up">${sec.up_count}</span> / <span class="chg-down">${sec.down_count}</span></td>
            <td><strong>${sec.leader_name}</strong> <span class="muted">${sec.leader_ticker}</span> ${sec.leader_chg_pct != null ? `<span class="${c3}">${fmtSignedPctPoint(sec.leader_chg_pct)}</span>` : ""}</td>
            <td><button class="btn btn-outline btn-xs btn-sec-go" data-tk="${sec.leader_ticker}">一键分析</button></td>
          </tr>`;
        }).join("")}
      </tbody>
    </table>
  `;
  document.querySelectorAll(".btn-sec-go").forEach(b => b.addEventListener("click", () => quickAnalyzeTicker(b.dataset.tk)));
}

// =========================================================================
// VIEW 3: COMPANY RESEARCH WORKBENCH
// =========================================================================
function openCompany(ticker, preferredVer = null) {
  const payload = state.companies[ticker];
  if (!payload) return;
  state.activeTicker = ticker;
  state.activeVersion = (preferredVer && payload.versions.includes(preferredVer)) ? preferredVer : payload.latest_version;
  renderCompany();
  loadCompanyMarketLive(ticker, false);
}

async function loadCompanyMarketLive(ticker, force = false) {
  if (!force && state.marketCache[ticker]?.quote?.close_price && state.marketCache[ticker]?.technicals?.available) {
    renderMarketPanel(state.marketCache[ticker]);
    return;
  }
  $("mkt-updated-at").textContent = "正在拉取实时行情、K 线与公告...";
  const base = state.marketCache[ticker] || { quote: {}, technicals: { available: false, recent_klines: [] }, announcements: [] };
  try {
    const live = await fetchBrowserCompanyMarket(ticker);
    const merged = {
      ...base, ...live,
      quote: { ...(base.quote || {}), ...(live.quote || {}) },
      technicals: live.technicals?.available ? live.technicals : (base.technicals || { available: false, recent_klines: [] }),
      announcements: (live.announcements && live.announcements.length) ? live.announcements : (base.announcements || []),
    };
    state.marketCache[ticker] = merged;
    renderMarketPanel(merged);
  } catch (_) {
    renderMarketPanel(base);
  }
}

function renderMarketPanel(mkt) {
  const q = mkt.quote || {}, t = mkt.technicals || {};
  const chgCls = (q.change_pct || 0) > 0 ? "chg-up" : ((q.change_pct || 0) < 0 ? "chg-down" : "chg-flat");
  $("mkt-updated-at").innerHTML = q.close_price != null
    ? `<span class="live-dot${state.autoRefresh ? "" : " paused"}"></span>${q.industry_name ? `行业：${q.industry_name} · ` : ""}腾讯财经实时 · 北京时间 ${fmtBjTime()}`
    : `更新于 北京时间 ${fmtBjTime()}`;
  $("comp-market-kpis").innerHTML = `
    <div class="mk-tile"><div class="t-lbl">实时股价 / 涨跌</div><div class="t-val ${chgCls}">${q.close_price != null ? "¥" + fmtNum(q.close_price) : "—"}</div><div class="t-sub ${chgCls}">${q.change_pct != null ? fmtSignedPctPoint(q.change_pct) : "—"}</div></div>
    <div class="mk-tile"><div class="t-lbl">总市值 / 流通市值</div><div class="t-val">${q.market_cap_yi != null ? fmtNum(q.market_cap_yi, 1) + " 亿" : "—"}</div><div class="t-sub">流通 ${q.float_cap_yi != null ? fmtNum(q.float_cap_yi, 1) + " 亿" : "—"}</div></div>
    <div class="mk-tile"><div class="t-lbl">动态 PE / 市净率 PB</div><div class="t-val">${q.pe_ttm_spot != null ? fmtNum(q.pe_ttm_spot, 1) + "x" : "—"}</div><div class="t-sub">PB ${q.pb_spot != null ? fmtNum(q.pb_spot, 2) + "x" : "—"}</div></div>
    <div class="mk-tile"><div class="t-lbl">换手率 / 量比 / 成交</div><div class="t-val">${q.turnover_rate_pct != null ? fmtNum(q.turnover_rate_pct, 2) + "%" : "—"}</div><div class="t-sub">量比 ${q.volume_ratio != null ? fmtNum(q.volume_ratio, 2) : "—"} · ${q.amount_yi != null ? fmtNum(q.amount_yi, 1) + "亿" : "—"}</div></div>
    <div class="mk-tile"><div class="t-lbl">均线趋势 / RSI(14)</div><div class="t-val">${t.trend_regime ? badge(t.trend_regime, statusKind(t.trend_regime)) : "—"}</div><div class="t-sub">RSI ${t.rsi14 != null ? t.rsi14 : "—"} · MA20 ${t.ma20 != null ? "¥" + t.ma20 : "—"}</div></div>
    <div class="mk-tile"><div class="t-lbl">52周区间 / 回撤</div><div class="t-val">${t.drawdown_from_high_pct != null ? fmtSignedPctPoint(t.drawdown_from_high_pct, 1) : "—"}</div><div class="t-sub">${t.low_52w != null ? "¥" + t.low_52w + "–" + t.high_52w : "—"}</div></div>
  `;
  const intr = mkt.latest_interim;
  if (intr && intr.report_date) {
    $("comp-interim-strip").hidden = false;
    $("comp-interim-strip").innerHTML = `<strong>最新财报速览（${intr.report_date}，公告日 ${intr.notice_date || "—"}）：</strong>营收 <strong>${fmtNum(intr.revenue_yi)} 亿</strong>（同比 ${fmtSignedPctPoint(intr.rev_yoy_pct, 1)}）· 归母净利 <strong>${fmtNum(intr.net_profit_yi)} 亿</strong>（同比 ${fmtSignedPctPoint(intr.np_yoy_pct, 1)}）· 毛利率 ${fmtNum(intr.gross_margin_pct, 2)}% · ROE ${fmtNum(intr.roe_pct, 2)}% · EPS ¥${fmtNum(intr.eps)}`;
  } else $("comp-interim-strip").hidden = true;
  $("kline-tech-summary").textContent = t.available ? `20日 ${fmtSignedPctPoint(t.ret_20d_pct, 1)} · 60日 ${fmtSignedPctPoint(t.ret_60d_pct, 1)} · MA60 ${t.ma60 ? "¥" + t.ma60 : "—"}` : "暂无日线数据";
  drawKlineCanvas(t.recent_klines || []);
  const anns = mkt.announcements || [];
  $("comp-announcements").innerHTML = anns.length ? anns.map(a => `<div class="ann-item"><a href="${a.url || "#"}" target="_blank" rel="noopener noreferrer">${a.title} ↗</a></div>`).join("") : `<p class="muted">暂无公告。</p>`;
}

function drawKlineCanvas(bars) {
  const canvas = $("kline-canvas");
  if (!canvas) return;
  const ctx = canvas.getContext("2d"), dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || 560, h = 210;
  canvas.width = w * dpr; canvas.height = h * dpr; ctx.scale(dpr, dpr); ctx.clearRect(0, 0, w, h);
  if (!bars.length) { ctx.fillStyle = "#94a3b8"; ctx.font = "13px Microsoft YaHei, sans-serif"; ctx.fillText("暂无日线行情数据", 20, 105); return; }
  const pad = { l: 48, r: 14, t: 14, b: 24 }, pw = w - pad.l - pad.r, ph = h - pad.t - pad.b;
  const vals = bars.flatMap(b => [b.low, b.high, b.ma20].filter(v => v != null));
  const minV = Math.min(...vals) * 0.985, maxV = Math.max(...vals) * 1.015, span = Math.max(maxV - minV, 0.01);
  const xOf = (i) => pad.l + (bars.length === 1 ? pw / 2 : (i / (bars.length - 1)) * pw);
  const yOf = (v) => pad.t + ph - ((v - minV) / span) * ph;
  ctx.strokeStyle = "#e2e8f0"; ctx.lineWidth = 1; ctx.font = "11px Consolas, monospace"; ctx.fillStyle = "#64748b";
  for (let i = 0; i <= 3; i++) {
    const gv = minV + (span * i) / 3, gy = yOf(gv);
    ctx.beginPath(); ctx.moveTo(pad.l, gy); ctx.lineTo(w - pad.r, gy); ctx.stroke();
    ctx.fillText(gv.toFixed(1), 4, gy + 4);
  }
  ctx.beginPath();
  bars.forEach((b, i) => { const x = xOf(i), y = yOf(b.close); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
  ctx.lineTo(xOf(bars.length - 1), pad.t + ph); ctx.lineTo(xOf(0), pad.t + ph); ctx.closePath();
  const grad = ctx.createLinearGradient(0, pad.t, 0, pad.t + ph);
  grad.addColorStop(0, "rgba(13,148,136,0.22)"); grad.addColorStop(1, "rgba(13,148,136,0.01)");
  ctx.fillStyle = grad; ctx.fill();
  ctx.beginPath(); ctx.strokeStyle = "#0f766e"; ctx.lineWidth = 2;
  bars.forEach((b, i) => { const x = xOf(i), y = yOf(b.close); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
  ctx.stroke();
  ctx.beginPath(); ctx.strokeStyle = "#d97706"; ctx.lineWidth = 1.6;
  let started = false;
  bars.forEach((b, i) => { if (b.ma20 == null) return; const x = xOf(i), y = yOf(b.ma20); if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y); });
  ctx.stroke();
  ctx.fillStyle = "#64748b";
  [0, Math.floor(bars.length / 2), bars.length - 1].forEach(idx => { if (bars[idx]) ctx.fillText(bars[idx].date.slice(5), Math.min(Math.max(xOf(idx) - 24, pad.l), w - 64), h - 6); });
}

function renderCompany() {
  const payload = state.companies[state.activeTicker];
  const ver = state.activeVersion, bundle = payload.data[ver], m = bundle.metrics, rs = bundle.run_state;
  $("comp-title").textContent = `${m.company_name} (${m.ticker})`;
  $("comp-eyebrow").textContent = `基准财报：${m.filing_period} · 披露日 ${m.provenance.filing_date} · 数据源：${m.provenance.source}`;
  $("comp-ticker-select").value = m.ticker;
  $("comp-version-pills").innerHTML = payload.versions.map(v => `<button class="ver-pill ${v === ver ? "active" : ""}" data-ver="${v}">${v}</button>`).join("");
  document.querySelectorAll(".ver-pill[data-ver]").forEach(b => b.addEventListener("click", () => { state.activeVersion = b.dataset.ver; renderCompany(); }));

  $("btn-preview-report").hidden = !bundle.preview_url;
  $("btn-approve-delivery").hidden = !(state.role === "pm" && rs && rs.status === "AWAITING_HUMAN_APPROVAL");
  $("comp-status-mini").innerHTML = badge(statusLabel(rs?.status || "DELIVERED"), statusKind(rs?.status || "DELIVERED"));

  const fund = m.fundamentals || {}, hl = m.headline || {}, rEn = fund.rating_en || "COVERAGE";
  const rCls = rEn === "HOLD" ? "hold" : (rEn === "UNDERPERFORM" ? "underperform" : "");
  $("comp-rating-hero").innerHTML = `
    <div class="rh-left">
      <span class="rh-badge ${rCls}">参考评级：${fund.rating_cn || "跟踪"} (${rEn})</span>
      <div class="rh-tp">¥${fmtNum(hl.dcf_implied_price)}</div>
      <div class="rh-sub">参考价 ¥${fmtNum(hl.close_price)} · 空间 <strong>${hl.upside_pct != null ? fmtPct(hl.upside_pct) : "N/A"}</strong></div>
      <div class="rh-sub">区间 ¥${fmtNum(hl.dcf_bear_price)} – ¥${fmtNum(hl.dcf_bull_price)}</div>
    </div>
    <div><div class="rh-thesis-label">核心投资结论</div><p class="rh-thesis-text">${fund.executive_thesis || ""}</p></div>
  `;

  // PM vs Analyst distinct Company View
  const isPM = state.role === "pm";
  if (isPM) {
    const up = hl.upside_pct ?? 0;
    const recAction = up >= 0.20 ? "建议超配 / 重点建仓" : (up >= 0.08 ? "建议标配 / 逢低增持" : (up >= -0.05 ? "建议中性持有" : "建议谨慎规避 / 减仓"));
    const highFlags = (m.redflags?.flags || []).filter(f => f.severity === "HIGH" || f.severity === "WARN");
    $("pm-ic-decision-bar").innerHTML = `
      <div>
        <strong>投委会决策签发栏 · ${recAction}</strong>
        <p>基金经理精简审阅模式：已聚焦核心逻辑、预期差、排雷红黄灯与估值安全边际，默认收起研究员建模底稿。</p>
      </div>
      <div class="header-actions">
        <button id="btn-pm-toggle-detail" class="btn btn-ghost-dark">${state.pmShowAnalystDetail ? "收起研究员底稿" : "展开查看 DCF / 三表底稿"}</button>
      </div>
    `;
    $("btn-pm-toggle-detail").addEventListener("click", () => {
      state.pmShowAnalystDetail = !state.pmShowAnalystDetail;
      $("comp-fundamentals-card").hidden = !state.pmShowAnalystDetail;
      $("comp-dcf-card").hidden = !state.pmShowAnalystDetail;
      $("btn-pm-toggle-detail").textContent = state.pmShowAnalystDetail ? "收起研究员底稿" : "展开查看 DCF / 三表底稿";
    });
    $("pm-ic-brief-grid").innerHTML = `
      <div class="ic-brief-card"><h3>核心投资逻辑与催化</h3><ul>${(fund.bull_case || []).slice(0, 3).map(x => `<li>${x}</li>`).join("")}</ul></div>
      <div class="ic-brief-card diff"><h3>我们与市场的最大不同</h3><p style="font-size:12.6px;color:#334155;">${fund.variant_perception || fund.executive_thesis || ""}</p></div>
      <div class="ic-brief-card risk"><h3>风控排雷与下行底线</h3><ul>
        <li>悲观情景（WACC +100bps）底线：<strong>¥${fmtNum(hl.dcf_bear_price)}</strong></li>
        <li>财务排雷警报：<strong>${highFlags.length ? highFlags.length + " 项需关注" : "0 项高风险（已通过）"}</strong></li>
        ${(fund.bear_risks || []).slice(0, 1).map(x => `<li>${x}</li>`).join("")}
      </ul></div>
    `;
    $("comp-fundamentals-card").hidden = !state.pmShowAnalystDetail;
    $("comp-dcf-card").hidden = !state.pmShowAnalystDetail;
  } else {
    $("comp-fundamentals-card").hidden = false;
    $("comp-dcf-card").hidden = false;
  }

  const labelMap = { ".xlsx": "📊 估值模型 (Excel)", ".pptx": "📽️ 路演材料 (10页 PPT)", ".pdf": "📄 深度研报 (4页 PDF)", ".html": "🌐 网页版研报 (HTML)", ".tex": "📝 LaTeX 源码" };
  const dls = (bundle.deliverables || []).filter(d => !d.name.endsWith(".json"));
  $("comp-downloads-card").hidden = !dls.length;
  $("comp-downloads").innerHTML = dls.map(d => {
    const ext = Object.keys(labelMap).find(k => d.name.endsWith(k));
    return `<a class="dl-chip" href="${d.url}" download>${ext ? labelMap[ext] : d.name}</a>`;
  }).join("");

  const td = m.thesis_diff;
  $("comp-diff-card").hidden = !td.is_update;
  if (td.is_update) {
    $("comp-stance-badge").textContent = statusLabel(td.stance_shift);
    $("comp-stance-badge").className = `badge badge-${statusKind(td.stance_shift)}`;
    $("comp-diff-summary").textContent = td.summary;
    $("comp-diff-table").innerHTML = `<table><thead><tr><th>核心指标</th><th>上期 (${td.parent_version})</th><th>本期 (${m.version})</th><th>变化</th></tr></thead><tbody>${td.deltas.map(d => `<tr><td><strong>${d.label}</strong></td><td>${d.unit === "%" ? fmtPct(d.previous) : fmtNum(d.previous)}</td><td><strong>${d.unit === "%" ? fmtPct(d.current) : fmtNum(d.current)}</strong></td><td>${d.delta != null ? badge(d.unit === "%" ? ((d.delta >= 0 ? "+" : "") + (d.delta * 100).toFixed(2) + "pct") : ((d.delta >= 0 ? "+" : "") + fmtNum(d.delta)), d.delta >= 0 ? "teal" : "red") : "N/A"}</td></tr>`).join("")}</tbody></table>`;
  }

  // Fundamentals
  const gm = fund.growth_metrics || {}, qm = fund.quality_metrics || {}, dp = fund.dupont || { latest: {}, series: [] };
  const latest = m.cleaned.latest, series = m.cleaned.series;
  $("comp-fund-kpis").innerHTML = `
    <div class="mini-kpi"><div class="mk-lbl">营收成长</div><div class="mk-val">${fmtPct(gm.revenue_cagr)}</div><div class="mk-sub">当期同比 ${fmtPct(gm.latest_rev_yoy)} · 营收 ${fmtNum(latest.revenue)} 亿</div></div>
    <div class="mini-kpi"><div class="mk-lbl">净利成长 / 经营杠杆</div><div class="mk-val">${fmtPct(gm.net_profit_cagr)}</div><div class="mk-sub">净利 ${fmtNum(latest.net_profit_parent)} 亿</div></div>
    <div class="mini-kpi"><div class="mk-lbl">现金转化 (OCF/净利)</div><div class="mk-val">${qm.ocf_to_np != null ? fmtNum(qm.ocf_to_np) + "x" : "N/A"}</div><div class="mk-sub">扣非占比 ${fmtPct(qm.non_gaap_share)}</div></div>
    <div class="mini-kpi"><div class="mk-lbl">当期 ROE / 负债率</div><div class="mk-val">${fmtPct(dp.latest?.roe)}</div><div class="mk-sub">负债率 ${fmtPct(qm.debt_to_asset)}</div></div>
  `;
  $("comp-history-table").innerHTML = `<table><thead><tr><th>报告期</th><th>营收</th><th>营收同比</th><th>毛利率</th><th>归母净利</th><th>净利同比</th><th>净利率</th><th>经营现金流</th><th>OCF/净利</th></tr></thead><tbody>${series.map((r, i) => `<tr class="${i === series.length - 1 ? "highlight-row" : ""}"><td><strong>${r.period}</strong></td><td>${fmtNum(r.revenue)}</td><td>${fmtPct(r.rev_yoy)}</td><td>${fmtPct(r.gross_margin, 2)}</td><td><strong>${fmtNum(r.net_profit_parent)}</strong></td><td>${fmtPct(r.np_yoy)}</td><td>${fmtPct(r.net_margin, 2)}</td><td>${fmtNum(r.ocf)}</td><td>${r.ocf_to_np != null ? fmtNum(r.ocf_to_np) + "x" : "N/A"}</td></tr>`).join("")}</tbody></table>`;
  $("comp-dupont-table").innerHTML = `<table><thead><tr><th>报告期</th><th>ROE</th><th>销售净利率</th><th>总资产周转率</th><th>权益乘数</th></tr></thead><tbody>${(dp.series || []).map((r, i) => `<tr class="${i === dp.series.length - 1 ? "highlight-row" : ""}"><td><strong>${r.period}</strong></td><td><strong>${fmtPct(r.roe)}</strong></td><td>${fmtPct(r.net_margin, 2)}</td><td>${r.asset_turnover != null ? fmtNum(r.asset_turnover) + "x" : "N/A"}</td><td>${r.equity_multiplier != null ? fmtNum(r.equity_multiplier) + "x" : "N/A"}</td></tr>`).join("")}</tbody></table>`;
  $("comp-thesis-3col").innerHTML = `
    <div class="thesis-box bull"><h3>核心看多逻辑</h3><ul>${(fund.bull_case || []).map(p => `<li>${p}</li>`).join("")}</ul></div>
    <div class="thesis-box cat"><h3>近期跟踪催化</h3><ul>${(fund.catalysts || []).map(p => `<li>${p}</li>`).join("")}</ul></div>
    <div class="thesis-box bear"><h3>主要风险提示</h3><ul>${(fund.bear_risks || []).map(p => `<li>${p}</li>`).join("")}</ul></div>
  `;

  // DCF Sliders
  const a = m.dcf.assumptions;
  $("sl-g1").value = a.rev_growth_y1; $("sl-ebit").value = a.target_ebit_margin;
  $("sl-wacc").value = a.wacc; $("sl-gterm").value = a.terminal_growth; $("sl-exit").value = a.exit_ebitda_multiple;
  updateSliderLabels();
  renderDcfSim(m.dcf);

  // Charts
  $("comp-charts-card").hidden = !(bundle.charts && bundle.charts.length);
  $("comp-charts-grid").innerHTML = (bundle.charts || []).map(c => `<img src="${c.url}" alt="${c.key}" loading="lazy">`).join("");

  // Peer Comps
  const c = m.comps;
  $("comp-comps-table").innerHTML = `<table><thead><tr><th>公司</th><th>代码</th><th>P/E</th><th>P/B</th><th>P/S</th><th>EV/EBITDA</th><th>毛利率</th></tr></thead><tbody>${c.rows.map(r => `<tr class="${r.is_target ? "highlight-row" : ""}"><td>${r.company_name}</td><td>${r.ticker}</td><td>${renderMult(r.pe_ttm)}</td><td>${renderMult(r.pb)}</td><td>${renderMult(r.ps)}</td><td>${renderMult(r.ev_ebitda)}</td><td>${fmtPct(r.gross_margin)}</td></tr>`).join("")}<tr class="highlight-row"><td colspan="2">同行中位数 (${c.peer_count} 家)</td><td>${renderMult(c.peer_median.pe_ttm)}</td><td>${renderMult(c.peer_median.pb)}</td><td>${renderMult(c.peer_median.ps)}</td><td>${renderMult(c.peer_median.ev_ebitda)}</td><td>${fmtPct(c.peer_median.gross_margin)}</td></tr></tbody></table>`;

  $("comp-redflags-list").innerHTML = m.redflags.flags.map(f => `<div class="flag-item">${badge(f.severity, statusKind(f.severity))} <strong>${f.code}</strong><div class="muted" style="margin-top:4px;">${f.message}</div></div>`).join("");
  $("comp-ledger-table").innerHTML = `<table><thead><tr><th>假设指标</th><th>目标期</th><th>预测值</th><th>状态</th></tr></thead><tbody>${m.assumption_ledger.map(item => `<tr><td>${item.label}</td><td>${item.target_period}</td><td><strong>${item.unit === "%" ? fmtPct(item.predicted) : fmtNum(item.predicted) + " " + item.unit}</strong></td><td>${badge(item.status, statusKind(item.status))}</td></tr>`).join("")}</tbody></table>`;
}

function updateSliderLabels() {
  $("lbl-g1").textContent = (Number($("sl-g1").value) * 100).toFixed(1) + "%";
  $("lbl-ebit").textContent = (Number($("sl-ebit").value) * 100).toFixed(1) + "%";
  $("lbl-wacc").textContent = (Number($("sl-wacc").value) * 100).toFixed(2) + "%";
  $("lbl-gterm").textContent = (Number($("sl-gterm").value) * 100).toFixed(2) + "%";
  $("lbl-exit").textContent = Number($("sl-exit").value).toFixed(1) + "x";
}

function renderDcfSim(dcf) {
  $("sim-price").textContent = `¥${fmtNum(dcf.implied_price)}`;
  $("sim-upside").textContent = `区间 ¥${fmtNum(dcf.bear_price)}–¥${fmtNum(dcf.bull_price)} · 空间 ${fmtPct(dcf.upside_pct)}`;
  const s = dcf.sensitivity, close = dcf.close_price;
  $("sim-sensitivity-wrap").innerHTML = `<table><thead><tr><th>WACC \\ g</th>${s.g_axis.map(g => `<th>${(g * 100).toFixed(2)}%</th>`).join("")}</tr></thead><tbody>${s.wacc_axis.map((w, i) => `<tr><td><strong>${(w * 100).toFixed(2)}%</strong></td>${s.matrix[i].map((val, j) => { let cls = ""; if (val != null && close) cls = val >= close * 1.1 ? "hm-cell-hi" : (val <= close * 0.9 ? "hm-cell-lo" : "hm-cell-mid"); if (i === 2 && j === 2) cls = "hm-cell-hi"; return `<td class="${cls}">${val != null ? "¥" + fmtNum(val) : "N/M"}</td>`; }).join("")}</tr>`).join("")}</tbody></table>`;
}

// =========================================================================
// VIEW 4: GOVERNANCE & EVO
// =========================================================================
function switchGovSubTab(tab) {
  state.govSubTab = tab;
  document.querySelectorAll("[data-gov-tab]").forEach(b => b.classList.toggle("active", b.dataset.govTab === tab));
  $("gov-pane-audit").hidden = tab !== "audit";
  $("gov-pane-evo").hidden = tab !== "evo";
  if (tab === "audit") renderWorkflows();
  if (tab === "evo") renderEvo();
}

function renderWorkflows() {
  const runs = state.workflows || [];
  $("wf-runs-table").innerHTML = `<table><thead><tr><th>任务 ID</th><th>标的</th><th>版本</th><th>状态</th><th>轮次</th><th>规则版本</th><th>更新时间</th></tr></thead><tbody>${runs.map(r => `<tr class="clickable ${r.run_id === state.selectedRunId ? "highlight-row" : ""}" data-run-id="${r.run_id}"><td><code>${r.run_id}</code></td><td><strong>${r.ticker}</strong></td><td>${badge(r.version, "blue")}</td><td>${badge(statusLabel(r.status), statusKind(r.status))}</td><td>${r.round} / ${r.budgets.max_rounds}</td><td><code>v${r.package_version}</code></td><td>${r.updated_at}</td></tr>`).join("")}</tbody></table>`;
  document.querySelectorAll("[data-run-id]").forEach(tr => tr.addEventListener("click", () => { state.selectedRunId = tr.dataset.runId; renderWorkflowDetail(); }));
  if (!state.selectedRunId && runs.length) state.selectedRunId = runs[0].run_id;
  renderWorkflowDetail();
}

function renderWorkflowDetail() {
  const run = state.workflows.find(r => r.run_id === state.selectedRunId);
  $("wf-detail-card").hidden = !run;
  if (!run) return;
  $("wf-detail-title").textContent = `${run.ticker} ${run.version} (${run.run_id})`;
  const steps = ["INIT", "DATA_READY", "MODEL_BUILT", "CRITIC_REVIEW", "GATES_PASSED", "AWAITING_HUMAN_APPROVAL", "DELIVERED"];
  const idx = steps.indexOf(run.status);
  $("wf-stepper").innerHTML = steps.map((st, i) => `<span class="step-node ${st === run.status ? "curr" : (idx > i ? "done" : "")}">${st}</span>`).join("");
  $("wf-gates-grid").innerHTML = (run.gates || []).map(g => `<div class="gate-card ${g.status === "PASS" ? "pass" : "fail"}"><div>${badge(g.status, statusKind(g.status))} <strong>${g.gate}</strong></div><div class="muted" style="margin-top:6px;">${g.detail}</div></div>`).join("");
  $("wf-trace-table").innerHTML = `<table><thead><tr><th>时间</th><th>修订</th><th>事件</th><th>状态</th></tr></thead><tbody>${(run.trace || []).slice().reverse().map(t => `<tr><td>${t.at}</td><td>#${t.revision}</td><td><code>${t.event}</code></td><td>${badge(statusLabel(t.status), statusKind(t.status))}</td></tr>`).join("")}</tbody></table>`;
}

function renderEvo() {
  const data = state.evo;
  if (!data) return;
  const active = data.active_release;
  $("sidebar-release-ver").textContent = `v${active.active_version}`;
  $("evo-release-box").innerHTML = `<p><strong>当前版本：</strong> ${badge("v" + active.active_version, "teal")} · 操作人 <strong>${active.updated_by}</strong></p><p class="muted" style="margin-top:6px;">变更说明：${active.reason} (${active.updated_at})</p>`;
  const ev = data.latest_evaluation;
  if (ev) {
    $("evo-diff-table").innerHTML = `<table><thead><tr><th>规则参数</th><th>v${ev.baseline_version}</th><th>v${ev.candidate_version}</th></tr></thead><tbody>${Object.entries(ev.rule_diff).map(([k, v]) => `<tr><td><code>${k}</code></td><td>${v.old}</td><td><strong>${v.new}</strong></td></tr>`).join("")}</tbody></table>`;
    $("evo-eval-table").innerHTML = `<table><thead><tr><th>测试集</th><th>v${ev.baseline_version}</th><th>v${ev.candidate_version}</th><th>变化</th></tr></thead><tbody>${Object.entries(ev.splits).map(([k, sp]) => `<tr><td><strong>${k.toUpperCase()}</strong></td><td>${sp.baseline.passed} / ${sp.baseline.total} (${fmtPct(sp.baseline.pass_rate, 0)})</td><td><strong>${sp.candidate.passed} / ${sp.candidate.total} (${fmtPct(sp.candidate.pass_rate, 0)})</strong></td><td>${badge((sp.delta_passed >= 0 ? "+" : "") + sp.delta_passed, sp.delta_passed > 0 ? "teal" : "slate")}</td></tr>`).join("")}</tbody></table>`;
    $("evo-eval-summary").textContent = ev.decision_summary;
  }
  $("evo-postmortems").innerHTML = (data.postmortems || []).map(pm => `
    <div class="flag-item" style="margin-bottom:12px;">
      <div class="card-head"><strong>${pm.ticker} ${pm.version} — 预测偏差复盘</strong><span class="muted">规则版本 v${pm.package_version}</span></div>
      <table><thead><tr><th>指标</th><th>目标期</th><th>事前预测</th><th>实际披露</th><th>偏差</th><th>结果</th></tr></thead><tbody>${pm.assumption_checks.map(c => `<tr><td>${c.label}</td><td>${c.target_period}</td><td>${c.unit === "%" ? fmtPct(c.predicted) : fmtNum(c.predicted)}</td><td><strong>${c.unit === "%" ? fmtPct(c.actual) : fmtNum(c.actual)}</strong></td><td>${c.unit === "%" ? ((c.error >= 0 ? "+" : "") + (c.error * 100).toFixed(2) + "pct") : ((c.error >= 0 ? "+" : "") + fmtNum(c.error))}</td><td>${badge(c.status, statusKind(c.status))}</td></tr>`).join("")}</tbody></table>
      ${pm.profit_bridge ? `<p class="muted" style="margin-top:8px;"><strong>净利偏差归因：</strong>总偏差 <strong>${fmtNum(pm.profit_bridge.total_profit_error)} 亿</strong> = 收入规模 <strong>${fmtNum(pm.profit_bridge.revenue_scale_effect)} 亿</strong> + 利润率/结构 <strong>${fmtNum(pm.profit_bridge.margin_mix_effect)} 亿</strong></p>` : ""}
    </div>
  `).join("");
}

// =========================================================================
// WIRE EVENTS
// =========================================================================
document.querySelectorAll("[data-enter-role]").forEach(btn => btn.addEventListener("click", () => enterWithRole(btn.dataset.enterRole)));
document.querySelectorAll("[data-stress]").forEach(btn => btn.addEventListener("click", () => {
  state.pmStressScenario = btn.dataset.stress;
  document.querySelectorAll("[data-stress]").forEach(b => b.classList.toggle("active", b === btn));
  if (state.overview?.companies) renderPmPortfolioStress(state.overview.companies);
}));
document.querySelectorAll(".nav-item").forEach(btn => btn.addEventListener("click", () => switchView(btn.dataset.view)));
document.querySelectorAll("[data-gov-tab]").forEach(btn => btn.addEventListener("click", () => switchGovSubTab(btn.dataset.govTab)));
$("btn-switch-role").addEventListener("click", () => enterWithRole(state.role === "pm" ? "analyst" : "pm"));
$("btn-logout").addEventListener("click", () => {
  sessionStorage.removeItem("dd_role"); state.role = null;
  $("app-shell").hidden = true; $("login-screen").hidden = false; $("root-body").className = "login-body";
});
$("sidebar-quick-form").addEventListener("submit", e => { e.preventDefault(); quickAnalyzeTicker($("sidebar-quick-ticker").value); $("sidebar-quick-ticker").value = ""; });
$("overview-quick-form").addEventListener("submit", e => { e.preventDefault(); quickAnalyzeTicker($("overview-quick-ticker").value); $("overview-quick-ticker").value = ""; });
$("btn-pm-goto-evo").addEventListener("click", () => { state.govSubTab = "evo"; switchView("governance"); });
$("btn-refresh-sectors-live").addEventListener("click", () => loadSectorsLive(false));
["btn-toggle-autorefresh-sec", "btn-toggle-autorefresh-mkt"].forEach(id => {
  $(id)?.addEventListener("click", () => {
    state.autoRefresh = !state.autoRefresh;
    updateAutoRefreshButtons();
    toast(state.autoRefresh ? "已开启 5 秒实时行情自动刷新" : "已暂停自动刷新");
  });
});

setInterval(async () => {
  if (!state.autoRefresh || document.hidden || state.refreshBusy || !state.role) return;
  state.refreshBusy = true;
  try {
    if (state.currentView === "sectors") {
      await loadSectorsLive(true);
    } else if (state.currentView === "company" && state.activeTicker) {
      const qqCode = tickerToQqCode(state.activeTicker);
      const qMap = await fetchTencentQuotes([qqCode]);
      const q = qMap?.[qqCode];
      if (q && q.close_price != null) {
        const cur = state.marketCache[state.activeTicker] || { quote: {}, technicals: { available: false, recent_klines: [] }, announcements: [] };
        cur.quote = { ...(cur.quote || {}), ...q };
        const bars = cur.technicals?.recent_klines;
        if (bars && bars.length) bars[bars.length - 1].close = q.close_price;
        state.marketCache[state.activeTicker] = cur;
        renderMarketPanel(cur);
      }
    }
  } catch (_) {}
  finally { state.refreshBusy = false; }
}, 5000);
updateAutoRefreshButtons();
$("sector-search").addEventListener("input", e => renderSectorTable(e.target.value.trim()));
$("btn-load-market").addEventListener("click", () => loadCompanyMarketLive(state.activeTicker, true));
$("comp-ticker-select").addEventListener("change", e => openCompany(e.target.value));
$("btn-preview-report").addEventListener("click", () => {
  const b = state.companies[state.activeTicker]?.data?.[state.activeVersion];
  if (!b?.preview_url) return;
  $("preview-title").textContent = `${state.activeTicker} (${state.activeVersion}) 研报在线预览`;
  $("preview-pdf-link").href = `files/${state.activeTicker}/${state.activeVersion}/${state.activeTicker}_${state.activeVersion}_report.pdf`;
  $("preview-frame").src = b.preview_url;
  $("preview-backdrop").hidden = false;
});
$("btn-close-preview").addEventListener("click", () => { $("preview-backdrop").hidden = true; $("preview-frame").src = "about:blank"; });
$("btn-approve-delivery").addEventListener("click", () => {
  const b = state.companies[state.activeTicker]?.data?.[state.activeVersion];
  if (b?.run_state) b.run_state.status = "DELIVERED";
  const ovItem = state.overview.companies.find(c => c.ticker === state.activeTicker);
  if (ovItem) ovItem.run_status = "DELIVERED";
  toast(`已批准发布 ${state.activeTicker} ${state.activeVersion}`);
  renderCompany();
});
$("btn-evo-adopt").addEventListener("click", () => {
  state.evo.active_release.active_version = "0.2.0"; state.evo.active_release.updated_by = "pm";
  toast("已批准升级至规则 v0.2.0"); renderEvo();
});
$("btn-evo-rollback").addEventListener("click", () => {
  state.evo.active_release.active_version = "0.1.0"; state.evo.active_release.updated_by = "pm";
  toast("已回滚至规则 v0.1.0"); renderEvo();
});
["sl-g1", "sl-ebit", "sl-wacc", "sl-gterm", "sl-exit"].forEach(id => {
  $(id).addEventListener("input", () => {
    updateSliderLabels();
    const m = state.companies[state.activeTicker]?.data?.[state.activeVersion]?.metrics;
    if (!m) return;
    const sim = runClientDcf(m.cleaned, {
      ...m.dcf.assumptions,
      rev_growth_y1: Number($("sl-g1").value),
      target_ebit_margin: Number($("sl-ebit").value),
      wacc: Number($("sl-wacc").value),
      terminal_growth: Number($("sl-gterm").value),
      exit_ebitda_multiple: Number($("sl-exit").value),
    });
    renderDcfSim(sim);
  });
});

// Boot if already selected a role in this tab
if (state.role) enterWithRole(state.role);
