export const metadata = { title: "运行状态 · Serendipity" };
import Link from "next/link";
import { CircleCheck, HardDrive, Laptop, RefreshCw, Smartphone } from "lucide-react";
import { requirePageAppAccess } from "@/lib/page-access";
import { getRuntimeInfo } from "@/lib/runtime-info";
import { pageCoverPhoto } from "@/lib/cover-destination";
import { EditorialCover } from "@/app/components/editorial-cover";

export const dynamic = "force-dynamic";

const CARD = "runtime-card";
const CARD_HEAD = "runtime-card-head";
const ROW = "runtime-row";

export default async function RuntimePage() {
  await requirePageAppAccess();
  const info = getRuntimeInfo();
  const address = info.localOnly ? `http://127.0.0.1:${info.port}` : "维护者提供的当前地址";
  const startedAt = info.startedAt
    ? new Date(info.startedAt).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })
    : "手动启动，未记录";
  const health = [
    { label: "运行状态", value: info.restoreActive ? "恢复处理中" : "运行正常", tone: info.restoreActive ? "warn" : "ok" },
    { label: "访问范围", value: info.localOnly ? "仅本机可访问" : "外部地址", tone: "ok" },
    { label: "启动方式", value: info.managed ? "桌面入口托管" : "手动启动", tone: info.managed ? "ok" : "warn" },
    { label: "数据写入", value: info.restoreActive ? "暂时暂停" : "正常写入", tone: info.restoreActive ? "warn" : "ok" },
  ];
  return (
    <main className="runtime-page">
      {/* The same 220-260px photographic cover the other inner pages open with:
          the masthead row and the heading live inside the band, and its bottom
          edge meets the warm-white work surface flat. */}
      <EditorialCover
        photo={pageCoverPhoto("runtime")}
        nav={
          <>
            <Link className="inline-flex items-center gap-2 rounded-full bg-white/12 px-4 py-1.5 text-sm font-medium text-white transition hover:bg-white/20" href="/">
              ← 返回首页
            </Link>
            <span className="font-serif text-sm tracking-wide text-white/75">Serendipity · 个人旅行规划工作室</span>
          </>
        }
        title="运行状态与数据"
        note="旅途从容展开，每一程都有迹可循。"
        tags={[`● ${info.localOnly ? "本机实例" : "外网实例"}`, info.restoreActive ? "恢复处理中" : "运行正常"]}
        actions={<Link className="inline-flex items-center gap-2 rounded-full bg-white/12 px-4 py-1.5 text-sm font-medium text-white transition hover:bg-white/20" href="/settings">个人设置 ↗</Link>}
      />

      <div className="runtime-container runtime-shell">
        <div className={`${ROW} ${ROW}-top`}>
          <section className={CARD} aria-label="实例运行状态">
            <div className={CARD_HEAD}>
              <h2><CircleCheck aria-hidden="true" className="size-5" />实例运行状态</h2>
              <a href="/runtime" className="runtime-refresh"><RefreshCw aria-hidden="true" className="size-3.5" />刷新状态</a>
            </div>
            <p className="runtime-lead">
              {info.restoreActive ? "应用正在接续恢复，旅行写入暂时暂停。" : "应用运行正常，下一程随时启程。"}

            </p>
            <ul className="runtime-health">
              {health.map((item) => (
                <li key={item.label} data-tone={item.tone}>
                  <span className="runtime-health-dot" aria-hidden="true" />
                  <span className="runtime-health-label">{item.label}</span>
                  <strong>{item.value}</strong>
                </li>
              ))}
            </ul>
            <dl className="runtime-facts">
              <dt>本次访问地址</dt><dd className="select-all break-all">{address}</dd>
              <dt>启动时间</dt><dd>{startedAt}{info.startedAt ? "（北京时间）" : ""}</dd>
            </dl>
            {info.restoreActive ? <p className="runtime-note">旅行写入暂时暂停，请进入数据管理查看恢复进度或接续处理。</p> : null}
          </section>

          <section className={CARD} aria-label="数据存储路径与备份">
            <div className={CARD_HEAD}>
              <h2><HardDrive aria-hidden="true" className="size-5" />数据存储路径与备份</h2>
              <Link href="/settings#data-management" className="runtime-refresh">备份与恢复 ↗</Link>
            </div>
            <p className="runtime-lead">收藏每段旅途，为下一次启程留好备份。</p>
            <ul className="runtime-health" aria-label="数据与备份状态">
              <li data-tone={info.restoreActive ? "warn" : "ok"}><span className="runtime-health-dot" aria-hidden="true" /><span className="runtime-health-label">数据状态</span><strong>{info.restoreActive ? "恢复处理中" : "正常挂载"}</strong></li>
              <li data-tone="ok"><span className="runtime-health-dot" aria-hidden="true" /><span className="runtime-health-label">备份格式</span><strong>JSON 完整快照</strong></li>
            </ul>
            <dl className="runtime-facts">
              <dt>实际数据目录</dt><dd className="select-all break-all">{info.dataDirectory}</dd>
              <dt>旅行数据库</dt><dd className="select-all break-all">{info.databasePath}</dd>
            </dl>
            <p className="runtime-note">在个人设置中导出 JSON 备份，随时恢复你的旅行收藏。</p>
          </section>
        </div>

        <div className={`${ROW} ${ROW}-bottom`}>
          <section className={CARD}>
            <div className={CARD_HEAD}><h2><Laptop aria-hidden="true" className="size-5" />桌面启动指南</h2></div>
            <ol className="runtime-steps">
              <li>在桌面打开“Serendipity 日常使用”，双击“启动旅行助手”，等待网页打开。</li>
              <li>重复点击会复用已运行的应用；端口被占时会自动选择空闲地址。</li>
              <li>先保存正在编辑的内容，再双击“停止旅行助手”。重启电脑后再次点击启动即可，无需命令。</li>
            </ol>
            <p className="runtime-note">打不开时，点击同一文件夹的“运行状态”查看原因和数据位置。电脑重启后不会自动启动后台服务。</p>
          </section>

          <section className={CARD}>
            <div className={CARD_HEAD}><h2><Smartphone aria-hidden="true" className="size-5" />手机随身使用指南</h2></div>
            <ol className="runtime-steps">
              <li>出发前将文字、长图或 PDF 保存到手机，离线资料保留导出时的内容。</li>
              <li>离线资料不会实时更新地图、天气或 AI 规划。</li>
              <li>将旅行长图与 PDF 加入手机收藏，路上随时翻阅。</li>
            </ol>
          </section>
        </div>

        <details className="runtime-maintenance">
          <summary>维护信息</summary>
          <p>运行版本：{info.buildDirectory} · 进程：{info.pid}</p>
          <p>状态为打开此页时的检查结果。应用停止后，请用桌面入口重新启动。</p>
        </details>

        <footer className="runtime-footer"><span>Serendipity</span><span>山水之间，自有方向。</span></footer>
      </div>
    </main>
  );
}
