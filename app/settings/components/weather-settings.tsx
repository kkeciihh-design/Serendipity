"use client";
import { SourceCheck } from "./source-check";
import type { SafeWeatherSettings } from "@/lib/weather-settings";
export function WeatherSettings({ csrfToken }: { csrfToken: string; initial?: SafeWeatherSettings }) {
  return <section id="weather-settings" aria-label="天气服务设置" className="rounded-lg border border-sand bg-white p-5 sm:p-6">
    <h2 className="text-xl font-semibold text-charcoal">天气</h2>
    <SourceCheck source="weather" name="Open-Meteo · 天气" csrfToken={csrfToken}/>
    <div className="source-capsules"><span>未来 16 天</span><span>逐日预报</span><span>北京时间</span></div>
    <p className="mt-3 text-sm leading-6 text-graphite">沿着旅途查看晴雨与温度，为下一程留好晴天。</p>
    <details className="source-details"><summary>预报范围与时效</summary><p>按活动地区查询，预报最长覆盖未来 16 天；出行当天可刷新查看最新天气。</p><a href="https://open-meteo.com/en/docs" target="_blank" rel="noreferrer" className="text-sage underline">服务说明</a></details>
  </section>;
}
