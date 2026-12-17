"use client";

import { useEffect, useState } from "react";
import { RefreshCw, Search, X } from "lucide-react";
import {
  RUNTIME_LOG_PAGE_SIZE, RUNTIME_LOG_MAX_OFFSET, runtimeStageLabel, runtimeResultLabel,
  formatRuntimeDuration, formatRuntimeTime, runtimeLogSummary,
  type RuntimeLogEvent, type RuntimeLogLevel, type RuntimeLogActor, type RuntimeLogResult,
} from "@/lib/runtime-log-types";
import styles from "./runtime-logs.module.css";

const levels: { value: RuntimeLogLevel | "all"; label: string }[] = [
  { value: "all", label: "全部" }, { value: "success", label: "成功" }, { value: "warn", label: "警告" },
  { value: "error", label: "错误" }, { value: "info", label: "过程" },
];
const actors: { value: RuntimeLogActor | "all"; label: string }[] = [
  { value: "all", label: "全部" }, { value: "user", label: "用户操作" }, { value: "system", label: "系统自动" },
];
type Filters = { date: string; level: RuntimeLogLevel | "all"; actor: RuntimeLogActor | "all"; q: string; traceId: string; offset: number };
const initialFilters: Filters = { date: "", level: "all", actor: "all", q: "", traceId: "", offset: 0 };
export function LogRow({ entry, onTrace }: { entry: RuntimeLogEvent; onTrace: (traceId: string) => void }) {
  const [copyStatus, setCopyStatus] = useState("");
  async function copyDiagnostics() {
    try {
      await navigator.clipboard.writeText(entry.rawJson);
      setCopyStatus("已复制排查信息");
    } catch {
      setCopyStatus("复制未成功，请展开技术明细并选中文字复制。");
    }
  }
  return <li className={styles.entry} data-level={entry.level}>
    <div className={styles.meta}>
      <time dateTime={entry.timestamp}>{formatRuntimeTime(entry.timestamp)}</time>
      <span className={styles.level} data-level={entry.level}>{levels.find(level => level.value === entry.level)?.label}</span>
      <span className={styles.actor}>{entry.actor === "user" ? "用户操作" : "系统自动"}</span>
    </div>
    <div className={styles.stage}><strong>{runtimeStageLabel(entry.stage)}</strong><span className={styles.trip}>{entry.tripTitle}</span></div>
    <dl className={styles.metrics}>
      <div><dt>耗时</dt><dd>{formatRuntimeDuration(entry.elapsedMs)}</dd></div>
      <div><dt>结果</dt><dd>{runtimeResultLabel(entry)}</dd></div>
    </dl>
    {entry.traceId && <button type="button" className={styles.trace} onClick={() => onTrace(entry.traceId!)}>查看本次完整过程</button>}
    <details className={styles.details}>
      <summary>查看详情</summary>
      <dl className={styles.summary}>
        {runtimeLogSummary(entry).map(row => <div key={row.label}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}
      </dl>
      <div className={styles.diagnostics}>
        <button type="button" className="settings-btn" data-variant="secondary" onClick={() => void copyDiagnostics()}>复制排查信息</button>
        <span role="status" aria-live="polite">{copyStatus}</span>
      </div>
      <details className={styles.technical}>
        <summary>技术明细（供排查/Agent 使用）</summary>
        <pre aria-label="已脱敏的原始日志">{entry.rawJson}</pre>
      </details>
    </details>
  </li>;
}

export function RuntimeLogs() {
  const [filters, setFilters] = useState<Filters>(initialFilters);
  const [hideProcess, setHideProcess] = useState(false);
  const [search, setSearch] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [state, setState] = useState<{ data: RuntimeLogResult | null; loading: boolean; error: string }>({ data: null, loading: true, error: "" });
  useEffect(() => {
    const controller = new AbortController();
    setState(current => ({ ...current, loading: true, error: "" }));
    const params = new URLSearchParams({ level: filters.level, actor: filters.actor, limit: String(RUNTIME_LOG_PAGE_SIZE), offset: String(filters.offset) });
    for (const key of ["date", "q", "traceId"] as const) if (filters[key]) params.set(key, filters[key]);
    void (async () => {
      try {
        const response = await fetch(`/api/settings/logs?${params}`, { signal: controller.signal, cache: "no-store" });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error ?? "读取运行日志失败，请稍后刷新。");
        if (!controller.signal.aborted) setState({ data: payload as RuntimeLogResult, loading: false, error: "" });
      } catch {
        if (!controller.signal.aborted) setState(current => ({ ...current, loading: false,
          error: "读取运行日志失败，请稍后刷新。" }));
      }
    })();
    return () => controller.abort();
  }, [filters, refresh]);
  const { data, loading, error } = state;
  const visibleEntries = data?.entries
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => !hideProcess || entry.level !== "info") ?? [];
  const hiddenProcessCount = (data?.entries.length ?? 0) - visibleEntries.length;
  function update(patch: Partial<Filters>) { setFilters(current => ({ ...current, ...patch, offset: 0 })); }
  function selectTrace(traceId: string) {
    setSearch("");
    // Reset narrowing filters so all actors and stages of this date's trace appear.
    update({ traceId, level: "all", actor: "all", q: "", date: data?.date ?? filters.date });
  }
  return <section className={`dashboard-card ${styles.board}`} data-review="runtime-logs" data-review-loading={loading ? "runtime-logs" : undefined} aria-label="运行日志查看器" aria-busy={loading}>
    <div className="settings-card-head"><h3>运行记录</h3><span className="settings-chip">只读</span></div>
    <p className="settings-help">查看旅程操作的进展与结果，记录时间按你所在时区显示。遇到问题时，可在详情中复制排查信息。</p>
    <form className={styles.toolbar} onSubmit={event => { event.preventDefault(); update({ q: search.trim() }); }}>
      <label className="settings-field">日志日期
        <select className="settings-input" value={filters.date || data?.date || ""} disabled={!data?.dates.length}
          onChange={event => update({ date: event.target.value })}>
          {!data?.dates.length && <option value="">暂无日志日期</option>}
          {data?.dates.map(date => <option key={date} value={date}>{date}</option>)}
        </select>
      </label>
      <label className={`settings-field ${styles.search}`}>搜索日志
        <input type="search" className="settings-input" placeholder="搜索旅程名称、操作或关键词" maxLength={500}
          value={search} onChange={event => setSearch(event.target.value)} />
      </label>
      <button type="submit" className="settings-btn" data-variant="secondary"><Search aria-hidden="true" />搜索</button>
      <button type="button" className="settings-btn" data-variant="secondary" disabled={loading}
        onClick={() => { update({}); setRefresh(value => value + 1); }}><RefreshCw aria-hidden="true" />刷新</button>
    </form>
    <fieldset className={styles.filters}><legend>状态等级</legend><div>
      {levels.map(level => <button key={level.value} type="button" aria-pressed={filters.level === level.value}
        onClick={() => update({ level: level.value })}>{level.label}<span>{data ? level.value === "all" ? data.total : data.counts[level.value] : "—"}</span></button>)}
    </div></fieldset>
    <fieldset className={`${styles.filters} ${styles.processFilter}`}><legend>记录显示</legend><div>
      <button type="button" aria-pressed={hideProcess} onClick={() => setHideProcess(value => !value)}>
        {hideProcess ? "显示过程记录" : "隐藏过程记录（仅看结果与异常）"}
      </button>
    </div></fieldset>
    <fieldset className={styles.filters}><legend>操作来源</legend><div>
      {actors.map(actor => <button key={actor.value} type="button" aria-pressed={filters.actor === actor.value}
        onClick={() => update({ actor: actor.value })}>{actor.label}</button>)}
    </div></fieldset>
    {filters.traceId && <div className={styles.activeTrace} role="status"><span>正在查看本次操作的完整记录<span className={styles.traceHint}>显示所选日期内的过程；跨日操作可切换日期继续查看。</span></span>
      <button type="button" className="settings-btn" data-variant="text" onClick={() => {
        setSearch(""); update({ traceId: "", level: "all", actor: "all", q: "" });
      }}><X aria-hidden="true" />返回全部记录</button></div>}
    <div role="status" aria-live="polite" className={`settings-help ${styles.status}`}>
      {loading ? "正在读取运行日志…" : error ? "" : data && `当前日期 ${data.total} 条 · 匹配 ${data.matched} 条${data.entries.length ? hideProcess
        ? ` · 本页显示 ${visibleEntries.length} 条${hiddenProcessCount ? `（隐藏过程记录 ${hiddenProcessCount} 条）` : ""}`
        : ` · 显示 ${data.offset + 1}–${data.offset + data.entries.length} 条`
        : ""}`}
    </div>
    {!loading && error && <p className="settings-feedback" data-tone="error" role="alert">{error}</p>}
    {!loading && !error && data && <>
      {data.skippedLines > 0 && <p className="settings-feedback" data-tone="warning">有 {data.skippedLines} 条记录暂时无法显示，其余记录可正常查看。</p>}
      {visibleEntries.length ? <ol className={styles.list}>{visibleEntries.map(({ entry, index }) =>
        <LogRow key={`${data.date}:${data.offset + index}:${entry.timestamp}`} entry={entry} onTrace={selectTrace} />)}</ol>
        : <p className={styles.empty}>{hideProcess && data.entries.length ? "当前结果中只有过程记录，已按你的选择隐藏。可点击上方按钮重新显示。" : data.status === "no-logs" ? "还没有运行日志。产生新的操作记录后，可点击刷新查看。"
          : data.status === "date-missing" ? "所选日期的记录已不可用，请选择其他日期。"
            : data.total === 0 ? "此日期暂无可读取的运行记录。" : "没有符合当前筛选条件的日志。"}</p>}
      {(data.offset > 0 || data.hasMore) && <nav className={styles.pagination} aria-label="日志分页">
        <button type="button" className="settings-btn" data-variant="secondary" disabled={data.offset === 0}
          onClick={() => setFilters(current => ({ ...current, date: data.date ?? "", offset: Math.max(0, data.offset - data.limit) }))}>上一页</button>
        <span className="settings-help">第 {Math.floor(data.offset / data.limit) + 1} 页</span>
        <button type="button" className="settings-btn" data-variant="secondary" disabled={!data.hasMore || data.offset + data.limit > RUNTIME_LOG_MAX_OFFSET}
          onClick={() => setFilters(current => ({ ...current, date: data.date ?? "", offset: data.offset + data.limit }))}>下一页</button>
      </nav>}
      {data.hasMore && data.offset + data.limit > RUNTIME_LOG_MAX_OFFSET && <p className="settings-help">已达到浏览上限，请选择一次操作或输入关键词缩小范围。</p>}
    </>}
  </section>;
}
