/**
 * 天气推送（Open-Meteo 免 token 版）
 * 用法（Loon [Script]）：
 *   cron "30 7 * * *" script-path=weather-push.js, argument="morning", tag=临汾天气晨报, timeout=60
 *   cron "0 8-22 * * *" script-path=weather-push.js, argument="rain", tag=降雨提醒, timeout=60
 * morning：每天推一次晨报（今日气温区间、天气、降雨概率、风、空气质量）
 * rain：每小时查一次，未来 3 小时降雨概率 >=50% 或有降水时才推，否则静默；同一场雨 3 小时内只提醒一次，避免重复推送
 * 坐标改下面 LAT/LON/CITY 三行即可（当前为临汾市区大致坐标）
 */

const LAT = 36.09;
const LON = 111.52;
const CITY = "临汾";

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

async function main() {
  const fcUrl = "https://api.open-meteo.com/v1/forecast?latitude=" + LAT + "&longitude=" + LON +
    "&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m" +
    "&hourly=temperature_2m,precipitation_probability,precipitation,weather_code" +
    "&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code,sunrise,sunset" +
    "&timezone=Asia%2FShanghai&forecast_days=2";
  const aqUrl = "https://air-quality-api.open-meteo.com/v1/air-quality?latitude=" + LAT + "&longitude=" + LON +
    "&hourly=pm2_5&timezone=Asia%2FShanghai&forecast_days=1";

  const fc = await getJSON(fcUrl);
  if (!fc || fc.error || !fc.hourly || !fc.daily || !fc.current) {
    throw new Error("天气接口暂时不可用" + (fc && fc.reason ? "（" + fc.reason + "）" : "（返回数据不完整）"));
  }
  let pm25 = null;
  try {
    const aq = await getJSON(aqUrl);
    const ai = hourIndex(aq.hourly.time);
    pm25 = aq.hourly.pm2_5[ai];
  } catch (e) { /* 空气质量取不到不影响主推送 */ }

  const cur = fc.current;
  const today = fc.daily;
  const hi = hourIndex(fc.hourly.time);

  if (mode === "rain") {
    let maxProb = 0, totalPrecip = 0, worstCode = null;
    for (let i = hi; i < Math.min(hi + 3, fc.hourly.time.length); i++) {
      const p = fc.hourly.precipitation_probability[i] || 0;
      const mm = fc.hourly.precipitation[i] || 0;
      if (p > maxProb) maxProb = p;
      totalPrecip += mm;
      if (mm > 0 && worstCode === null) worstCode = fc.hourly.weather_code[i];
    }
    if (maxProb >= 50 || totalPrecip > 0) {
      // 同一场雨 3 小时内只提醒一次（每小时检查时避免连推）
      const last = Number($persistentStore.read("weather_rain_last") || 0);
      if (Date.now() - last < 3 * 3600 * 1000) return;
      $persistentStore.write(String(Date.now()), "weather_rain_last");
      $notification.post(
        "🌧 " + CITY + "降雨提醒",
        "未来3小时降雨概率最高 " + maxProb + "%",
        "预计降水约 " + totalPrecip.toFixed(1) + "mm" + (worstCode !== null ? "（" + desc(worstCode) + "）" : "") + "，出门记得带伞。当前 " + cur.temperature_2m + "℃，" + desc(cur.weather_code) + "。"
      );
    }
    return;
  }

  // morning 晨报
  const tMax = today.temperature_2m_max[0];
  const tMin = today.temperature_2m_min[0];
  const pMax = today.precipitation_probability_max[0];
  const sunrise = (today.sunrise[0] || "").slice(11, 16);
  const sunset = (today.sunset[0] || "").slice(11, 16);
  let body = "今日 " + desc(today.weather_code[0]) + "，" + tMin + "℃ ~ " + tMax + "℃";
  body += "\n当前 " + cur.temperature_2m + "℃，" + desc(cur.weather_code) + "，湿度 " + cur.relative_humidity_2m + "%，" + windDesc(cur.wind_speed_10m) + "风";
  body += "\n降雨概率最高 " + pMax + "%";
  if (pm25 !== null && pm25 !== undefined) {
    const aqDesc = pm25 <= 35 ? "优" : pm25 <= 75 ? "良" : pm25 <= 115 ? "轻度污染" : pm25 <= 150 ? "中度污染" : "重度污染";
    body += "\nPM2.5 " + Math.round(pm25) + "（" + aqDesc + "）";
  }
  body += "\n日出 " + sunrise + "，日落 " + sunset;
  // 明日简报
  body += "\n明日 " + desc(today.weather_code[1]) + "，" + today.temperature_2m_min[1] + "℃ ~ " + today.temperature_2m_max[1] + "℃，降雨概率 " + today.precipitation_probability_max[1] + "%";
  $notification.post("🌤 " + CITY + "天气晨报", desc(cur.weather_code) + " " + cur.temperature_2m + "℃", body);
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
