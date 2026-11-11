"use client";
import { SourceCheck } from "./source-check";
export function WeatherSettings({ csrfToken }: { csrfToken: string }) {
  return <section id="weather-settings" className="dashboard-card" aria-label="天气服务设置">
    <h2>天气</h2>
    <SourceCheck source="weather" name="Open-Meteo · 天气" csrfToken={csrfToken}/>
    <div className="source-capsules"><span>未来 16 天</span><span>逐日预报</span><span>北京时间</span></div>
    <p className="settings-help mt-3">沿着旅途查看晴雨与温度，为下一程留好晴天。</p>
    <details className="source-details settings-advanced"><summary>预报范围与时效</summary><p>按活动地区查询，预报最长覆盖未来 16 天；出行当天可刷新查看最新天气。</p><a href="https://open-meteo.com/en/docs" target="_blank" rel="noreferrer" className="settings-links">服务说明</a></details>
  </section>;
}
