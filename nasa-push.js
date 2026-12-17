/**
 * NASA 每日一图（免 BoxJS 版，中文翻译）
 * 用法（Loon [Script]，script-path 可填本文件的远程 raw 链接或本地文件名）：
 *   cron "0 30 13 * * *" script-path=<本文件链接>, argument="在这里填你的NASAkey", tag=NASA每日一图, timeout=120
 * 注意：key 只写在你自己配置的 argument 里，不要把填了 key 的配置发到公开仓库。
 * key 填法（三选一，按顺序取）：
 *   1. 上面 argument 里填的 key（在 Loon 的脚本设置里改 argument 即可，不用碰 BoxJS）
 *   2. BoxJS 里已填的 key（$persistentStore 的 NASA 缓存，兼容 evilbutcher 版）
 *   3. 都没有时用 NASA 官方 DEMO_KEY 试运行（限额低，可能被限流；填自己的 key 更稳）
 * 翻译：先试 translate.googleapis.com，失败再试 translate.google.cn（原作者用的），都失败则推英文原文并注明。
 * 说明：北京时间 08:00-13:00 是 NASA 更新时段，可能暂时无图，所以定时放在 13:30。
 */

const ARG_RAW = (typeof $argument !== "undefined" && $argument) ? String($argument).trim() : "";

function boxjsCache() {
  try {
    const raw = $persistentStore.read("NASA");
    if (!raw) return {};
    return JSON.parse(raw) || {};
  } catch (e) { return {}; }
}

function keyCandidates() {
  const list = [];
  // argument 可填多个 key，用 | 分隔，逐个试（被限流/无效自动换下一个）
  ARG_RAW.split("|").map(s => s.trim()).filter(s => s && s.indexOf("填") === -1 && s.length >= 20)
    .forEach((k, i) => list.push({ key: k, src: "key" + (i + 1) }));
  const c = boxjsCache();
  if (c.nasaapi) list.push({ key: String(c.nasaapi).trim(), src: "BoxJS" });
  list.push({ key: "DEMO_KEY", src: "DEMO_KEY（试运行）" });
  return list;
}

function get(url) {
  return new Promise((resolve, reject) => {
    $httpClient.get({ url: url, timeout: 30000, headers: { "User-Agent": "Loon-NASA-Push/1.0" } }, (err, resp, body) => {
      if (err) return reject(err);
      resolve({ status: resp && (resp.status || resp.statusCode), body: body });
    });
  });
}

async function getJSON(url) {
  const r = await get(url);
  if (r.status !== 200) {
    const e = new Error("HTTP " + r.status);
    e.status = r.status;
    throw e;
  }
  return JSON.parse(r.body);
}

async function translateOne(text) {
  const q = encodeURIComponent(text);
  const urls = [
    "https://translate.googleapis.com/translate_a/single?client=gtx&dt=t&dj=1&ie=UTF-8&sl=en&tl=zh-CN&q=" + q,
    "http://translate.google.cn/translate_a/single?client=gtx&dt=t&dj=1&ie=UTF-8&sl=auto&tl=zh_cn&q=" + q
  ];
  for (const u of urls) {
    try {
      const r = await get(u);
      if (r.status !== 200) continue;
      const j = JSON.parse(r.body);
      if (j && j.sentences) {
        const t = j.sentences.map(s => s.trans || "").join("");
        if (t) return t;
      }
      if (Array.isArray(j) && Array.isArray(j[0])) {
        const t = j[0].map(s => (s && s[0]) || "").join("");
        if (t) return t;
      }
    } catch (e) { /* 试下一个端点 */ }
  }
  return null;
}

async function translateText(text) {
  if (!text) return { text: text, ok: false };
  // 按句切分逐句翻译，避免单次请求过长
  const parts = text.match(/[^.!?]+[.!?]+["')\]]*\s*/g) || [text];
  let out = "";
  let anyOk = false;
  for (const p of parts) {
    const t = await translateOne(p.trim());
    if (t) { out += t; anyOk = true; } else { out += p; }
  }
  return { text: out.trim(), ok: anyOk };
}

function stripTags(html) {
  return html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
}

// API 故障时的备用源：直接抓 NASA 官网 APOD 页面解析今日图
async function fetchApodPage() {
  const r = await get("https://science.nasa.gov/apod/");
  if (r.status !== 200 || !r.body) throw new Error("APOD 页面 HTTP " + r.status);
  const html = r.body;
  const text = stripTags(html);

  let title = "";
  const h2s = [];
  const h2re = /<h2[^>]*>([\s\S]*?)<\/h2>/gi;
  let m;
  while ((m = h2re.exec(html)) !== null) {
    const t = stripTags(m[1]);
    if (t && t !== "Suggested Searches" && t.length > 5) h2s.push(t);
  }
  if (h2s.length > 0) title = h2s[0];

  let image = "";
  const imgRe = /<img[^>]*>/gi;
  let bestW = -1;
  while ((m = imgRe.exec(html)) !== null) {
    const tag = m[0];
    const srcM = tag.match(/src="([^"]+)"/i);
    if (!srcM) continue;
    const src = srcM[1].replace(/&amp;/g, "&");
    if (src.indexOf("/apod/") < 0) continue;
    const wM = tag.match(/width="(\d+)"/i);
    const w = wM ? Number(wM[1]) : 0;
    if (w > bestW) { bestW = w; image = src; }
  }

  let explanation = "";
  const ei = text.indexOf("Explanation:");
  if (ei >= 0) {
    explanation = text.slice(ei + "Explanation:".length).trim();
    const cut = explanation.search(/Tomorrow|Discover the cosmos|NASA Official/i);
    if (cut > 0) explanation = explanation.slice(0, cut).trim();
    if (explanation.length > 1200) explanation = explanation.slice(0, 1200).trim();
  }

  let date = "", copyright = "NASA";
  const dm = text.match(/Date\s+([A-Z][a-z]+ \d{1,2}, \d{4})/);
  if (dm) date = dm[1];
  const cm = text.match(/Credit & Copyright\s+(.+?)\s+Authors/);
  if (cm) copyright = cm[1].trim();

  if (!title && !explanation) throw new Error("APOD 页面解析失败");
  return {
    title: title || "NASA APOD",
    explanation: explanation,
    date: date,
    copyright: copyright,
    media_type: "image",
    url: image,
    hdurl: image || "https://science.nasa.gov/apod/"
  };
}

async function main() {
  const candidates = keyCandidates();
  let data = null, src = "", lastErr = null, saw5xx = false, sawKeyErr = false;
  for (const cand of candidates) {
    const url = "https://api.nasa.gov/planetary/apod?api_key=" + encodeURIComponent(cand.key) + "&thumbs=true";
    try {
      data = await getJSON(url);
      src = cand.src;
      break;
    } catch (e) {
      lastErr = e;
      if (e.status === 404) {
        $notification.post("NASA 每日一图", "暂无图片", "NASA 正在更新（北京时间 08:00-13:00 为更新时段），稍后再看。");
        return;
      }
      if (e.status === 429 || e.status === 403 || e.status === 401) { sawKeyErr = true; continue; } // 换下一个 key
      if (e.status >= 500) { saw5xx = true; continue; } // NASA 上游故障，换 key 也试一遍，最后单独提示
      throw e;
    }
  }
  if (!data) {
    // API 不可用时改抓官网 APOD 页面，保证推送不断
    try {
      data = await fetchApodPage();
      src = "官网页面备用源";
    } catch (e) { /* 下面按原错误提示 */ }
  }
  if (!data) {
    if (saw5xx && !sawKeyErr) {
      $notification.post("NASA 每日一图", "NASA 接口暂时不可用", "NASA 服务器返回 5xx（上游故障），不是 key 的问题，通常过一会儿自动恢复。明天 14:00 会再自动推送。");
    } else {
      $notification.post("NASA 每日一图", "所有 key 都被限流或无效", "已逐个试过 " + candidates.map(c => c.src).join("、") + "。把这条通知截图发我，我帮你看是 key 的问题还是网络问题。");
    }
    return;
  }

  const titleEn = data.title || "NASA APOD";
  const expEn = data.explanation || "";
  const date = data.date || "";
  const copyright = data.copyright || "NASA";
  const isVideo = data.media_type === "video";
  const mediaUrl = isVideo ? (data.thumbnail_url || "") : (data.url || "");
  const openUrl = data.hdurl || data.url || "https://apod.nasa.gov/apod/astropix.html";

  const tTitle = await translateText(titleEn);
  const tExp = await translateText(expEn);

  let body = "© " + copyright + " · " + date + "\n" + tExp.text;
  if (!tExp.ok) body += "\n（翻译接口暂时不可用，以上为英文原文；点开通知看大图）";
  if (isVideo) body += "\n今天是视频，点开通知观看。";
  if (src.indexOf("DEMO_KEY") === 0) body += "\n（本次用 DEMO_KEY 试运行，填自己的 key 更稳）";
  if (src === "官网页面备用源") body += "\n（NASA 接口暂时故障，本次改从官网页面获取）";

  const opts = { openUrl: openUrl };
  if (mediaUrl) opts.mediaUrl = mediaUrl;
  $notification.post("NASA 每日一图", tTitle.text, body, opts);
}

main().catch((e) => {
  $notification.post("NASA 每日一图", "推送失败", String(e && e.message ? e.message : e) + "。把 Loon 脚本日志截图发我看。");
}).finally(() => $done({}));
