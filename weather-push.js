/**
 * 天气推送（Open-Meteo 免 token 版，多地区）
 * 用法（Loon [Script]）：
 *   cron "50 7 * * *" script-path=<本文件链接>, argument="morning", tag=天气晨报, timeout=90
 *   cron "0 8-22 * * *" script-path=<本文件链接>, argument="rain", tag=降雨提醒, timeout=90
 * morning：每天推一条晨报，含下面所有地区（今日气温区间、天气、降雨概率、风、空气质量、明日简报）
 * rain：每小时查一次所有地区，某地区未来 3 小时降雨概率 >=50% 或有降水时单独推一条，否则静默；
 *       同一地区同一场雨 3 小时内只提醒一次（按地区分别去重）
 * 改地区：增删下面 LOCATIONS 数组即可（name 显示名，lat 纬度，lon 经度）
 */

const LOCATIONS = [
  { name: "广州白云", lat: 23.16, lon: 113.27 },
  { name: "深圳龙华", lat: 22.65, lon: 114.03 }
];

const mode = (typeof $argument !== "undefined" && $argument) ? String($argument) : "morning";

const WMO = {
  0: "晴", 1: "大部晴朗", 2: "多云", 3: "阴",
  45: "雾", 48: "雾凇",
  51: "毛毛雨", 53: "毛毛雨", 55: "毛毛雨",
  56: "冻毛毛雨", 57: "冻毛毛雨",
  61: "小雨", 63: "中雨", 65: "大雨",
  66: "冻雨", 67: "冻雨",
  71: "小雪", 73: "中雪", 75: "大雪", 77: "雪粒",
  80: "阵雨", 81: "阵雨", 82: "暴雨",
  85: "阵雪", 86: "阵雪",
  95: "雷阵雨", 96: "雷阵雨伴冰雹", 99: "雷阵雨伴冰雹"
};

function desc(code) { return WMO[code] || ("天气代码" + code); }

function windDesc(kmh) {
  if (kmh < 1) return "无风";
  if (kmh <= 5) return "1级";
  if (kmh <= 11) return "2级";
  if (kmh <= 19) return "3级";
  if (kmh <= 28) return "4级";
  if (kmh <= 38) return "5级";
  if (kmh <= 49) return "6级";
  if (kmh <= 61) return "7级";
  if (kmh <= 74) return "8级";
  return "9级以上";
}

function getJSON(url) {
  return new Promise((resolve, reject) => {
    $httpClient.get({ url: url, timeout: 20000 }, (err, resp, body) => {
      if (err) return reject(err);
      try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
    });
  });
}

function hourIndex(times) {
  const now = new Date();
  const pad = (n) => (n < 10 ? "0" : "") + n;
  const cur = now.getFullYear() + "-" + pad(now.getMonth() + 1) + "-" + pad(now.getDate()) + "T" + pad(now.getHours()) + ":00";
  let idx = times.indexOf(cur);
  if (idx < 0) idx = 0;
  return idx;
}

async function fetchLocation(loc) {
  const fcUrl = "https://api.open-meteo.com/v1/forecast?latitude=" + loc.lat + "&longitude=" + loc.lon +
    "&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m" +
    "&hourly=temperature_2m,precipitation_probability,precipitation,weather_code" +
    "&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code,sunrise,sunset" +
    "&timezone=Asia%2FShanghai&forecast_days=2";
  const aqUrl = "https://air-quality-api.open-meteo.com/v1/air-quality?latitude=" + loc.lat + "&longitude=" + loc.lon +
    "&hourly=pm2_5&timezone=Asia%2FShanghai&forecast_days=1";

  const fc = await getJSON(fcUrl);
  if (!fc || fc.error || !fc.hourly || !fc.daily || !fc.current) {
    throw new Error(loc.name + "天气接口暂时不可用" + (fc && fc.reason ? "（" + fc.reason + "）" : "（返回数据不完整）"));
  }
  let pm25 = null;
  try {
    const aq = await getJSON(aqUrl);
    const ai = hourIndex(aq.hourly.time);
    pm25 = aq.hourly.pm2_5[ai];
  } catch (e) { /* 空气质量取不到不影响主推送 */ }
  return { loc: loc, fc: fc, pm25: pm25 };
}

function morningSection(r) {
  const cur = r.fc.current;
  const today = r.fc.daily;
  let s = "【" + r.loc.name + "】今日 " + desc(today.weather_code[0]) + "，" + today.temperature_2m_min[0] + "℃ ~ " + today.temperature_2m_max[0] + "℃";
  s += "\n当前 " + cur.temperature_2m + "℃，" + desc(cur.weather_code) + "，湿度 " + cur.relative_humidity_2m + "%，" + windDesc(cur.wind_speed_10m) + "风";
  s += "\n降雨概率最高 " + today.precipitation_probability_max[0] + "%";
  if (r.pm25 !== null && r.pm25 !== undefined) {
    const aqDesc = r.pm25 <= 35 ? "优" : r.pm25 <= 75 ? "良" : r.pm25 <= 115 ? "轻度污染" : r.pm25 <= 150 ? "中度污染" : "重度污染";
    s += "\nPM2.5 " + Math.round(r.pm25) + "（" + aqDesc + "）";
  }
  s += "\n日出 " + (today.sunrise[0] || "").slice(11, 16) + "，日落 " + (today.sunset[0] || "").slice(11, 16);
  s += "\n明日 " + desc(today.weather_code[1]) + "，" + today.temperature_2m_min[1] + "℃ ~ " + today.temperature_2m_max[1] + "℃，降雨概率 " + today.precipitation_probability_max[1] + "%";
  return s;
}

function rainCheck(r) {
  const fc = r.fc;
  const hi = hourIndex(fc.hourly.time);
  let maxProb = 0, totalPrecip = 0, worstCode = null;
  for (let i = hi; i < Math.min(hi + 3, fc.hourly.time.length); i++) {
    const p = fc.hourly.precipitation_probability[i] || 0;
    const mm = fc.hourly.precipitation[i] || 0;
    if (p > maxProb) maxProb = p;
    totalPrecip += mm;
    if (mm > 0 && worstCode === null) worstCode = fc.hourly.weather_code[i];
  }
  if (maxProb < 50 && totalPrecip <= 0) return;
  // 同一地区同一场雨 3 小时内只提醒一次（每小时检查时避免连推）
  const key = "weather_rain_last_" + r.loc.name;
  const last = Number($persistentStore.read(key) || 0);
  if (Date.now() - last < 3 * 3600 * 1000) return;
  $persistentStore.write(String(Date.now()), key);
  $notification.post(
    "🌧 " + r.loc.name + "降雨提醒",
    "未来3小时降雨概率最高 " + maxProb + "%",
    "预计降水约 " + totalPrecip.toFixed(1) + "mm" + (worstCode !== null ? "（" + desc(worstCode) + "）" : "") + "，出门记得带伞。当前 " + fc.current.temperature_2m + "℃，" + desc(fc.current.weather_code) + "。"
  );
}

async function main() {
  const results = [];
  const errors = [];
  for (const loc of LOCATIONS) {
    try {
      results.push(await fetchLocation(loc));
    } catch (e) {
      errors.push(String(e && e.message ? e.message : e));
    }
  }
  if (results.length === 0) {
    throw new Error(errors.join("；") || "所有地区天气接口都不可用");
  }

  if (mode === "rain") {
    results.forEach(rainCheck);
    return;
  }

  // morning 晨报：所有地区合成一条
  const first = results[0];
  const subtitle = results.map(r => r.loc.name + " " + r.fc.current.temperature_2m + "℃").join(" · ");
  let body = results.map(morningSection).join("\n\n");
  if (errors.length > 0) body += "\n\n（" + errors.join("；") + "）";
  $notification.post("🌤 天气晨报", subtitle, body);
}

main().catch((e) => {
  const msg = String(e && e.message ? e.message : e);
  if (mode === "rain") {
    // 降雨检查每小时跑，失败时静默，避免每小时弹一条失败通知
    console.log("降雨检查失败（静默）: " + msg);
  } else {
    $notification.post("天气推送失败", "", msg);
  }
}).finally(() => $done({}));
